import hashlib
import json
import logging
import math
import re
from datetime import timedelta, timezone
from sqlalchemy import and_, func, or_, select
from fastapi import HTTPException
from . import config, providers
from .observability import get_logger, log, log_exception
from .models import AuditEntry, Lead, IntakeKey, Event, Message, Opportunity, FollowUp, Run, Setting, Delivery, now, uid
from .schemas import SettingsBody, Extraction

logger = get_logger("clientflow.service")

# Stage -> (operator-safe run error, error category). The recorded cause must
# describe the step that actually failed, not the first step that was attempted.
STAGE_FAILURES = {
    "extraction": ("The AI could not read this enquiry.", "ai"),
    "qualification": ("The score could not be calculated. Check the details.", "qualification"),
    "crm_sync": ("The CRM update failed.", "crm"),
    "response_draft": ("The draft reply could not be created.", "draft"),
    "notification": ("Slack notification failed. Check its settings.", "notification"),
    "delivery": ("Sending failed after approval. Check the message.", "email"),
    "persist": ("Could not save. Retry the lead.", "database"),
}


def settings(db):
    row = db.get(Setting, "business")
    return SettingsBody.model_validate(row.value if row else {}).model_dump()


def audit(db, kind, detail=None, actor="admin"):
    """Append one sensitive-action record. Never rewrites earlier entries."""
    db.add(AuditEntry(kind=kind, actor=actor, detail=detail or {}))


def processing_duration_seconds(db):
    """Average completed-run duration, computed in the database.

    The epoch expression is dialect specific; there is no portable one. Both
    supported dialects are handled explicitly rather than pulling every run
    into Python.
    """
    dialect = db.get_bind().dialect.name
    if dialect == "postgresql":
        seconds = func.extract("epoch", Run.completed_at - Run.started_at)
    elif dialect == "sqlite":
        seconds = (func.julianday(Run.completed_at) - func.julianday(Run.started_at)) * 86400.0
    else:
        raise RuntimeError(f"No duration expression for dialect {dialect}")
    return db.scalar(select(func.avg(seconds)).where(Run.completed_at.is_not(None))) or 0


def event(db, lead, kind, detail=None, actor="system"):
    db.add(Event(lead_id=lead.id, kind=kind, detail=detail or {}, actor=actor))


def locked_lead(db, lead_id):
    lead = db.scalar(select(Lead).where(Lead.id == lead_id).with_for_update().execution_options(populate_existing=True))
    if not lead:
        raise HTTPException(404, "Lead not found")
    return lead


def make_run(db, lead, workflow, trigger="intake"):
    previous = db.scalars(select(Run).where(Run.lead_id == lead.id, Run.workflow == workflow)).all()
    run = Run(
        id=uid(),
        lead_id=lead.id,
        workflow=workflow,
        trigger=trigger,
        correlation_id=lead.correlation_id,
        attempts=len(previous) + 1,
        sanitized_input={"lead_id": lead.id},
    )
    db.add(run)
    db.flush()
    return run


def finish(run, error=None, category=None):
    run.status = "failed" if error else "success"
    run.completed_at = now()
    run.error = error
    run.error_category = category
    run.retry_state = "available" if error else "none"
    run.sanitized_output = {"completed": not bool(error)}


def resolve_previous(db, run):
    previous = db.scalars(select(Run).where(Run.lead_id == run.lead_id, Run.workflow == run.workflow, Run.status == "failed")).all()
    for old in previous:
        old.retry_state = "resolved"


def ingest(db, payload, key, correlation_id):
    data = payload.model_dump(exclude={"honeypot"})
    data["email"] = str(data["email"]).lower()
    data["name"] = " ".join(data["name"].split())
    data["company"] = " ".join(data["company"].split())
    data["website"] = data["website"].rstrip("/")
    digest = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
    existing_key = db.get(IntakeKey, key)
    if existing_key:
        if existing_key.payload_hash != digest:
            raise HTTPException(409, "Idempotency key was already used for a different request")
        return db.get(Lead, existing_key.lead_id), True
    fingerprint = hashlib.sha256((data["email"] + "|" + re.sub(r"\s+", " ", data["enquiry"].lower()) + "|" + data["service"]).encode()).hexdigest()
    duplicate = db.scalar(select(Lead).where(Lead.fingerprint == fingerprint).with_for_update())
    if duplicate:
        db.add(IntakeKey(key=key, payload_hash=digest, lead_id=duplicate.id))
        event(db, duplicate, "duplicate_detected", {"match": "exact", "correlation_id": correlation_id})
        db.commit()
        return duplicate, True
    candidates = [Lead.email == data["email"]]
    if data["phone"]:
        candidates.append(Lead.phone == data["phone"])
    if data["website"] and data["company"]:
        candidates.append((Lead.website == data["website"]) & (Lead.company == data["company"]))
    probable = db.scalar(select(Lead).where(or_(*candidates)).order_by(Lead.created_at.desc())) if settings(db)["probable_duplicates"] else None
    lead = Lead(id=uid(), **data, fingerprint=fingerprint, correlation_id=correlation_id, probable_duplicate=probable.id if probable else None)
    db.add(lead)
    db.flush()
    db.add(IntakeKey(key=key, payload_hash=digest, lead_id=lead.id))
    event(db, lead, "lead_received", {"source": lead.source, "correlation_id": correlation_id})
    event(db, lead, "validation_completed", {"result": "valid"})
    if probable:
        event(db, lead, "duplicate_detected", {"match": "probable", "lead_id": probable.id})
    db.commit()  # Original enquiry survives every downstream failure.
    return lead, False


BUDGETS = {"unspecified": "Not given", "under-500": "Under $500", "500-2000": "$500 to $2,000", "2000-5000": "$2,000 to $5,000", "5000-plus": "$5,000 or more"}


def country_ok(lead, rules):
    allowed = [c.lower() for c in rules["allowed_countries"]]
    return not allowed or lead.country.lower() in allowed


def half_up(value, digits=0):
    """Rounds like the browser demo does. Python's round() turns 2.5 into 2."""
    scale = 10**digits
    return math.floor(value * scale + 0.5 + 1e-9) / scale


def qualify(lead, rules):
    """Score a lead. frontend/lib/rules.ts does the same for the demo; examples/scoring-cases.json checks both."""
    spam = any(x in lead.enquiry.lower() for x in ["buy followers", "crypto giveaway", "guaranteed profit", "click here to win"])
    unknown = "Not given"
    factors = [
        ("Budget fit", rules["budget_weight"], {"unspecified": 0, "under-500": 0.1, "500-2000": 0.6, "2000-5000": 1, "5000-plus": 1}[lead.budget], BUDGETS[lead.budget]),
        ("Requested service", rules["service_weight"], int(lead.service in rules["supported_services"]), lead.service),
        ("Completeness", rules["completeness_weight"], max(0, 1 - len(lead.missing) / 3), f"{len(lead.missing)} missing" if lead.missing else "Nothing missing"),
        ("Timeline", rules["timeline_weight"], 0.5 if lead.urgency == "urgent" else int(bool(lead.deadline)), lead.deadline or unknown),
        ("Business context", rules["business_weight"], int(bool(lead.company)), lead.company or unknown),
        (
            "Geographic availability",
            rules["geography_weight"],
            int(country_ok(lead, rules)),
            lead.country or unknown,
        ),
    ]
    # Each weight is shown as its share of 100, so the points add up to the score
    # whatever the weights add up to.
    share = 100 / (sum(w for _, w, _, _ in factors) or 1)
    breakdown = [{"rule": name, "weight": half_up(weight * share, 1), "points": half_up(weight * ratio * share, 1), "reason": reason} for name, weight, ratio, reason in factors]
    score = int(half_up(sum(weight * ratio * share for _, weight, ratio, _ in factors)))
    if lead.budget == "under-500" and score > rules["low_budget_cap"]:
        breakdown.append(
            {
                "rule": "Low-budget cap",
                "weight": 0,
                "points": rules["low_budget_cap"] - score,
                "reason": f"Budgets under $500 stop at {rules['low_budget_cap']}",
            }
        )
        score = rules["low_budget_cap"]
    if spam:
        score -= rules["spam_penalty"]
        breakdown.append({"rule": "Spam indicators", "weight": rules["spam_penalty"], "points": -rules["spam_penalty"], "reason": "Uses a phrase common in spam"})
    review = []
    if lead.service not in rules["supported_services"]:
        review.append("Service not on your list")
    if lead.probable_duplicate:
        review.append("Possible duplicate, check the earlier enquiry")
    if lead.urgency == "urgent" and rules["review_urgent"]:
        review.append("Urgent, check you have time")
    if lead.missing:
        review.append("Some details are missing")
    if not country_ok(lead, rules):
        review.append("Country not on your list" if lead.country else "Country not given")
    score = max(0, min(100, score))
    category = "manual review" if review else "high" if score >= rules["high_threshold"] else "medium" if score >= rules["medium_threshold"] else "low"
    lead.score, lead.scoring, lead.category, lead.review_reasons = score, breakdown, category, review
    lead.status = "DISQUALIFIED" if spam else "NEEDS_REVIEW" if review else "QUALIFIED" if category == "high" else "NURTURE"


def sync_crm(db, lead, trigger="intake"):
    opp = db.scalar(select(Opportunity).where(Opportunity.lead_id == lead.id))
    if not opp:
        opp = Opportunity(lead_id=lead.id)
        db.add(opp)
        db.flush()
    if opp.state == "synced":
        return opp
    run = make_run(db, lead, "crm_sync", trigger)
    opp.attempts += 1
    try:
        if config.CRM_PROVIDER == "internal":
            opp.external_id = opp.id
        elif config.CRM_PROVIDER == "hubspot":
            opp.external_id = providers.hubspot_sync(lead)
        else:
            raise ValueError("Unknown CRM provider")
        opp.state, opp.error = "synced", None
        finish(run)
        resolve_previous(db, run)
        event(db, lead, "crm_synchronized", {"provider": config.CRM_PROVIDER})
    except Exception:
        log_exception(logger, "crm sync failed", lead_id=lead.id, provider=config.CRM_PROVIDER, run_id=run.id, trigger=trigger)
        opp.state, opp.error = "failed", "The CRM did not respond. Check its settings and retry."
        finish(run, opp.error, "crm")
        event(db, lead, "crm_failed", {"error": opp.error})
    return opp


ARABIC = {
    "AI automation": "الأتمتة بالذكاء الاصطناعي",
    "Workflow integration": "ربط الأنظمة",
    "Dashboard development": "لوحة التحكم",
    "Document intelligence": "البحث في المستندات",
    "Custom internal tool": "الأداة الداخلية",
}
# "Abdel Rahman" and "Dr Mona" are not "Abdel" and "Dr".
NAME_STARTS = {"abd", "abdel", "abdul", "abdal", "abu", "abo", "al", "el", "dr", "mr", "mrs", "ms", "eng", "prof"}
NAME_STARTS |= {"عبد", "أبو", "ابو", "أم", "ام", "د", "م", "أ", "دكتور", "دكتورة", "مهندس", "مهندسة", "أستاذ", "استاذ", "أستاذة", "استاذة"}


def wrote_in_arabic(text):
    letters = [c for c in text if c.isalpha()]
    return sum("\u0621" <= c <= "\u064a" for c in letters) * 2 > len(letters)


def first_name(name):
    words = name.split()
    count = 1
    while count < len(words) and words[count - 1].lower().strip("./") in NAME_STARTS:
        count += 1
    return " ".join(words[:count])


def asked_for(missing, arabic):
    """The missing details as words for a sentence. Names can come from a model, so match on a part of them."""
    words = []
    for field in missing:
        name = field.lower()
        if "budget" in name:
            words.append("الميزانية" if arabic else "budget")
        elif "deadline" in name:
            words.append("الموعد المطلوب" if arabic else "deadline")
        elif "company" in name or "business" in name:
            words.append("اسم الشركة" if arabic else "company name")
        else:
            words.append("باقي التفاصيل" if arabic else name)
    words = list(dict.fromkeys(words))
    if arabic:
        return " و".join(words)
    return " and ".join([", ".join(words[:-1]), words[-1]] if len(words) > 1 else words)


def draft_subject(lead, followup=False):
    if wrote_in_arabic(lead.enquiry):
        about = f" بخصوص {ARABIC[lead.service]}" if lead.service in ARABIC else ""
        return f"متابعة لطلبك{about}" if followup else f"طلبك{about}"
    about = "enquiry" if lead.service == "Other" else f"{lead.service} enquiry"
    return f"Following up on your {about}" if followup else f"Your {about}"


def draft_content(lead, rules, followup=False):
    """The reply a person edits and approves. frontend/lib/rules.ts writes the same one for the demo."""
    name = first_name(lead.name)
    booking = rules["booking_url"] if lead.category == "high" else ""
    if wrote_in_arabic(lead.enquiry):
        about = f" بخصوص {ARABIC[lead.service]}" if lead.service in ARABIC else ""
        if followup:
            return f"أهلًا {name}،\n\nأتابع معك طلبك{about}. هل ما زلت مهتمًا بالمشروع؟\n\nلو لم يعد مناسبًا، لا داعي للرد.\n\nعمر"
        if lead.missing:
            step = f"ممكن توضح لي {asked_for(lead.missing, True)}؟ بعدها أرسل لك تقديرًا للتكلفة."
        else:
            step = "الخطوة التالية مكالمة قصيرة نتفق فيها على المطلوب، ثم أرسل لك تقديرًا للتكلفة."
        if booking:
            step += f"\n\nيمكنك اختيار الموعد من هنا: {booking}"
        return f"أهلًا {name}،\n\nشكرًا على رسالتك{about}.\n\n{step}\n\nعمر"
    about = "enquiry" if lead.service == "Other" else f"{lead.service} enquiry"
    if followup:
        return f"Hi {name},\n\nI am following up on your {about}. Are you still interested in this project?\n\nIf not, there is no need to reply.\n\nOmar"
    if lead.missing:
        step = f"Could you tell me your {asked_for(lead.missing, False)}? Then I can send an estimate."
    else:
        step = "The next step is a short call to agree on the scope, then I can send an estimate."
    if booking:
        step += f"\n\nYou can pick a time here: {booking}"
    return f"Hi {name},\n\nThank you for your {about}.\n\n{step}\n\nOmar"


def process(db, lead_id, trigger="intake"):
    lead = locked_lead(db, lead_id)
    if lead.processed:
        return lead
    run = make_run(db, lead, "intake", trigger)
    lead.status = "PROCESSING"
    event(db, lead, "ai_extraction_attempted", {"provider": config.LLM_PROVIDER, "prompt_version": "extract-v1"})
    stage = "extraction"
    try:
        extraction = Extraction.model_validate(providers.extractor(config.LLM_PROVIDER).extract(lead).model_dump())
        # Deterministically enforce unknown budget/deadline/context even if a provider omits them.
        missing = list(dict.fromkeys(extraction.missing_information + providers.MockExtractor().extract(lead).missing_information))
        stage = "qualification"
        lead.requirements = extraction.model_dump()
        lead.missing, lead.urgency = missing, extraction.urgency
        qualify(lead, settings(db))
        event(db, lead, "ai_extraction_completed", {"provider": config.LLM_PROVIDER, "prompt_version": "extract-v1"})
        event(db, lead, "qualification_calculated", {"score": lead.score, "category": lead.category})
        stage = "crm_sync"
        sync_crm(db, lead, trigger)
        stage = "response_draft"
        message = db.scalar(select(Message).where(Message.lead_id == lead.id, Message.kind == "initial"))
        if not message:
            message = Message(lead_id=lead.id, subject=draft_subject(lead), content=draft_content(lead, settings(db)), provider="template")
            db.add(message)
            db.flush()
            event(db, lead, "response_generated", {"message_id": message.id, "prompt_version": message.prompt_version})
        lead.processed = True
        finish(run)
        resolve_previous(db, run)
        rules = settings(db)
        stage = "notification"
        if rules["notifications_enabled"] and lead.category == "high":
            notification = make_run(db, lead, "notification", trigger)
            try:
                providers.slack_notify(lead.id, lead.score, lead.correlation_id)
                finish(notification)
                resolve_previous(db, notification)
            except Exception:
                log_exception(logger, "slack notification failed", lead_id=lead.id, run_id=notification.id)
                finish(notification, "Slack notification failed. Check its settings.", "notification")
        stage = "delivery"
        if rules["safe_automation"] and lead.category == "high" and lead.consent and not lead.opted_out:
            message.approval, message.approved_by = "approved", "safe-automation"
            event(db, lead, "response_approved", {"message_id": message.id}, "safe-automation")
            db.commit()
            send(db, message.id, "safe-automation")
        else:
            stage = "persist"
            db.commit()
    except Exception:
        # The stack reaches the operator log; the stored cause stays operator-safe
        # and names the stage that actually failed rather than always blaming extraction.
        log_exception(logger, "lead processing failed", lead_id=lead_id, stage=stage, trigger=trigger, provider=config.LLM_PROVIDER)
        error, category = STAGE_FAILURES.get(stage, ("Processing failed at an unexpected step.", "unknown"))
        db.rollback()
        lead = locked_lead(db, lead_id)
        lead.status, lead.processed = "NEEDS_REVIEW", False
        lead.review_reasons = [f"{error} Retry or inspect the original enquiry."]
        run = make_run(db, lead, "intake", trigger)
        finish(run, error, category)
        event(db, lead, "ai_extraction_attempted", {"provider": config.LLM_PROVIDER, "prompt_version": "extract-v1"})
        event(db, lead, "processing_failed" if stage != "extraction" else "ai_extraction_failed", {"error": error, "stage": stage})
        db.commit()
    return lead


CLOSED = ["BOOKED", "WON", "LOST", "DISQUALIFIED"]


def can_receive():
    """stop_reason() as a database condition: leads that may still get a message."""
    return and_(Lead.consent, ~Lead.opted_out, ~Lead.replied, ~Lead.paused, Lead.status.not_in(CLOSED))


def waiting(*approvals):
    """Drafts someone can act on. One for a closed lead or a spammer cannot be sent."""
    return and_(Message.approval.in_(approvals), Message.state.in_(["draft", "failed"]), can_receive())


def stop_reason(lead):
    if lead.opted_out or not lead.consent:
        return "opted_out"
    if lead.replied:
        return "replied"
    if lead.paused:
        return "paused"
    if lead.status in CLOSED:
        return lead.status.lower()
    return None


def cancel_followups(db, lead):
    reason = stop_reason(lead)
    if reason:
        for followup in db.scalars(select(FollowUp).where(FollowUp.lead_id == lead.id, FollowUp.state.in_(["scheduled", "pending_approval"]))):
            followup.state, followup.stop_reason = "cancelled", reason
            event(db, lead, "followup_cancelled", {"position": followup.position, "reason": reason})
        for msg in db.scalars(select(Message).where(Message.lead_id == lead.id, Message.kind != "initial", Message.state != "sent")):
            msg.approval = "rejected"


def resume_followups(db, lead):
    """Undo cancel_followups when a pause, or a reply ticked by mistake, is taken back.

    An opt-out or a closed lead stays stopped: those are not pauses.
    """
    if stop_reason(lead):
        return
    for followup in db.scalars(
        select(FollowUp).where(FollowUp.lead_id == lead.id, FollowUp.state == "cancelled", FollowUp.stop_reason.in_(["paused", "replied"]))
    ):
        draft = db.scalar(select(Message).where(Message.lead_id == lead.id, Message.kind == f"followup_{followup.position}"))
        followup.state, followup.stop_reason = "pending_approval" if draft else "scheduled", None
        if draft:
            draft.approval, draft.approved_by = "pending", None
        event(db, lead, "followup_resumed", {"position": followup.position})


def mark_delivered(db, lead, msg, provider_id):
    """Record a confirmed delivery and advance whatever the message was driving."""
    msg.state, msg.error, msg.provider_id, msg.sent_at = "sent", None, provider_id, now()
    msg.sending_since = None
    if msg.kind == "initial":
        # The report can arrive late, after the lead was already won or lost.
        if lead.status not in CLOSED:
            lead.status = "CONTACTED"
        for position, days in enumerate(settings(db)["followup_days"], start=1):
            if not db.scalar(select(FollowUp).where(FollowUp.lead_id == lead.id, FollowUp.position == position)):
                db.add(FollowUp(lead_id=lead.id, position=position, scheduled_at=now() + timedelta(days=days)))
                event(db, lead, "followup_scheduled", {"position": position, "days": days})
        db.flush()
        cancel_followups(db, lead)
    else:
        position = int(msg.kind.split("_")[1])
        followup = db.scalar(select(FollowUp).where(FollowUp.lead_id == lead.id, FollowUp.position == position))
        if followup:
            followup.state, followup.error = "sent", None
        # Approved late? Keep the planned gap, or the final one would go out the same day.
        days = settings(db)["followup_days"]
        following = db.scalar(select(FollowUp).where(FollowUp.lead_id == lead.id, FollowUp.position == position + 1, FollowUp.state == "scheduled"))
        if following and position < len(days):
            following.scheduled_at = max(aware(following.scheduled_at), now() + timedelta(days=days[position] - days[position - 1]))


def unresolved_messages(db):
    """Messages whose delivery outcome is not known and which nothing else can move."""
    return db.scalars(select(Message).where(Message.state.in_(["sending", "unknown"])).order_by(Message.created_at)).all()


def reap_stuck_sending(db, older_than_seconds=300, at=None):
    """Age a durable send intent that no process ever finished into `unknown`.

    A crash between the send-intent commit and the provider response leaves a
    message in `sending`, which both send and the approval actions refuse to
    touch. Without this it stays there until someone edits the database by hand.
    """
    cutoff = (at or now()) - timedelta(seconds=older_than_seconds)
    moved = 0
    for message_id, lead_id in db.execute(
        select(Message.id, Message.lead_id).where(Message.state == "sending", Message.sending_since <= cutoff).order_by(Message.sending_since)
    ).all():
        # Lead first, then message, as everywhere else. The other order can deadlock.
        lead = locked_lead(db, lead_id)
        msg = db.scalar(select(Message).where(Message.id == message_id).with_for_update().execution_options(populate_existing=True))
        if msg.state != "sending":
            db.rollback()
            continue
        msg.state = "unknown"
        msg.error = "Not sure if this was sent. Check with your email provider."
        event(db, lead, "delivery_uncertain", {"message_id": msg.id, "reason": "sending_timed_out"})
        log(logger, logging.WARNING, "aged a stuck send intent into unknown", message_id=msg.id, lead_id=lead.id)
        moved += 1
        db.commit()
    return moved


def reconcile(db, message_id, outcome, actor="admin", provider_id=None, note=""):
    """Record the operator's finding about an uncertain delivery.

    This is the only way out of `sending` or `unknown`. It does not contact the
    provider: the operator checks the provider and states what they found.
    """
    if outcome not in ["delivered", "not_delivered"]:
        raise HTTPException(422, "Outcome must be delivered or not_delivered")
    ref = db.get(Message, message_id)
    if not ref:
        raise HTTPException(404, "Message not found")
    lead = locked_lead(db, ref.lead_id)
    msg = db.scalar(select(Message).where(Message.id == message_id).with_for_update().execution_options(populate_existing=True))
    if msg.state not in ["sending", "unknown"]:
        raise HTTPException(409, "This message does not need reconciliation")
    msg.reconciled_by = actor
    msg.sending_since = None
    if outcome == "delivered":
        resolved = provider_id or msg.provider_id or f"reconciled-{msg.id}"
        if not db.get(Delivery, msg.id):
            db.add(Delivery(message_id=msg.id, provider_id=resolved))
            db.flush()
        mark_delivered(db, lead, msg, resolved)
    else:
        msg.state = "failed"
        msg.error = "Reconciled as not delivered. Retry when the provider is healthy."
    for run in db.scalars(select(Run).where(Run.lead_id == lead.id, Run.workflow == "email_delivery", Run.status == "failed")):
        run.retry_state = "resolved" if outcome == "delivered" else "available"
    event(db, lead, "delivery_reconciled", {"message_id": msg.id, "outcome": outcome, "note": note[:200]}, actor)
    log(logger, logging.INFO, "delivery reconciled", message_id=msg.id, lead_id=lead.id, outcome=outcome, actor=actor)
    db.commit()
    return msg


def send(db, message_id, actor="admin"):
    ref = db.get(Message, message_id)
    if not ref:
        raise HTTPException(404, "Message not found")
    lead = locked_lead(db, ref.lead_id)
    msg = db.scalar(select(Message).where(Message.id == message_id).with_for_update().execution_options(populate_existing=True))
    if msg.state == "sent":
        return msg
    if msg.state in ["unknown", "sending"]:
        raise HTTPException(409, "This may have been sent already. Check with your email provider first.")
    if msg.approval != "approved":
        raise HTTPException(409, "Approve this message before sending")
    if stop_reason(lead):
        raise HTTPException(409, "Delivery blocked: " + stop_reason(lead))
    run = make_run(db, lead, "email_delivery", actor)
    run.sanitized_input = {"lead_id": lead.id, "message_id": msg.id}
    try:
        stop_link = f"{config.PUBLIC_ORIGIN}/api/public/opt-out?token="
        if stop_link not in msg.content:
            from itsdangerous import URLSafeTimedSerializer

            token = URLSafeTimedSerializer(config.SESSION_SECRET, salt="opt-out").dumps(lead.id)
            msg.content += f"\n\n{'لإيقاف رسائل المتابعة' if wrote_in_arabic(lead.enquiry) else 'Stop project follow-ups'}: {stop_link}{token}"
        if config.EMAIL_PROVIDER == "mock":
            provider_id = "mock-" + msg.id
            db.add(Delivery(message_id=msg.id, provider_id=provider_id))
            db.flush()
        elif config.EMAIL_PROVIDER == "smtp":
            msg.state, msg.sending_since = "sending", now()
            db.commit()  # Durable send intent prevents blind retries after a crash.
            provider_id = providers.smtp_send(lead, msg)
        else:
            raise ValueError("Unknown email provider")
        mark_delivered(db, lead, msg, provider_id)
        finish(run)
        resolve_previous(db, run)
        event(db, lead, "email_sent", {"message_id": msg.id, "provider": config.EMAIL_PROVIDER}, actor)
        db.commit()
    except Exception as error:
        log_exception(logger, "email delivery failed", lead_id=ref.lead_id, message_id=message_id, provider=config.EMAIL_PROVIDER, actor=actor)
        db.rollback()
        lead = locked_lead(db, ref.lead_id)
        msg = db.get(Message, message_id)
        msg.state = "unknown" if config.EMAIL_PROVIDER == "smtp" and not isinstance(error, providers.NotSent) else "failed"
        msg.sending_since = None if msg.state == "failed" else msg.sending_since
        msg.error = (
            "Not sure if this was sent. Check with your email provider first." if msg.state == "unknown" else "The email failed. Check its settings and retry."
        )
        run = db.get(Run, run.id) or make_run(db, lead, "email_delivery", actor)
        run.sanitized_input = {"lead_id": lead.id, "message_id": msg.id}
        finish(run, msg.error, "email")
        event(db, lead, "email_failed", {"message_id": msg.id, "error": msg.error}, actor)
        db.commit()
    return msg


def due_followups(db, at=None):
    at = at or now()
    count = 0
    # Ordered explicitly: without it PostgreSQL returns rows in whatever order it
    # likes, so a tick could consider position 2 before position 1 and the result
    # depended on the dialect.
    ids = db.scalars(
        select(FollowUp.id)
        .where(FollowUp.scheduled_at <= at, FollowUp.state.in_(["scheduled", "pending_approval"]))
        .order_by(FollowUp.lead_id, FollowUp.position)
    ).all()
    for followup_id in ids:
        try:
            count += prepare_followup(db, followup_id)
        except Exception:
            # One unprocessable row must not stop every later follow-up in the tick.
            log_exception(logger, "followup preparation failed", followup_id=followup_id)
            db.rollback()
    return count


def prepare_followup(db, followup_id):
    """Prepare one due follow-up. Returns 1 when a draft moved to pending approval."""
    ref = db.get(FollowUp, followup_id)
    lead = locked_lead(db, ref.lead_id)
    followup = db.scalar(select(FollowUp).where(FollowUp.id == followup_id).with_for_update().execution_options(populate_existing=True))
    prepared = 0
    if followup.state not in ["scheduled", "pending_approval"]:
        return 0
    if stop_reason(lead):
        cancel_followups(db, lead)
    elif followup.state == "scheduled":
        # Final follow-up is never prepared before the first is delivered.
        prior = db.scalar(select(FollowUp).where(FollowUp.lead_id == lead.id, FollowUp.position == followup.position - 1))
        if prior and prior.state != "sent":
            return 0
        run = make_run(db, lead, "followup", "scheduled_tick")
        followup.attempts += 1
        kind = f"followup_{followup.position}"
        if not db.scalar(select(Message).where(Message.lead_id == lead.id, Message.kind == kind)):
            db.add(Message(lead_id=lead.id, kind=kind, subject=draft_subject(lead, True), content=draft_content(lead, settings(db), True)))
            event(db, lead, "response_generated", {"type": kind})
        followup.state = "pending_approval"
        finish(run)
        prepared = 1
    db.commit()
    return prepared


def retry_run(db, run_id):
    run = db.get(Run, run_id)
    if not run:
        raise HTTPException(404, "Run not found")
    if run.status != "failed" or run.retry_state == "resolved":
        raise HTTPException(409, "This run does not need a retry")
    lead = locked_lead(db, run.lead_id)
    event(db, lead, "manual_retry_requested", {"run_id": run.id, "workflow": run.workflow}, "admin")
    if run.workflow == "intake":
        db.commit()
        process(db, lead.id, "manual_retry")
    elif run.workflow == "crm_sync":
        sync_crm(db, lead, "manual_retry")
        db.commit()
    elif run.workflow == "email_delivery":
        msg_id = run.sanitized_input.get("message_id") or next(
            (
                e.detail.get("message_id")
                for e in reversed(db.scalars(select(Event).where(Event.lead_id == lead.id, Event.kind == "email_failed").order_by(Event.created_at)).all())
            ),
            None,
        )
        db.commit()
        if not msg_id:
            raise HTTPException(409, "Inspect the message before retrying")
        send(db, msg_id, "manual_retry")
    elif run.workflow == "notification":
        new = make_run(db, lead, "notification", "manual_retry")
        try:
            providers.slack_notify(lead.id, lead.score, lead.correlation_id)
            finish(new)
            resolve_previous(db, new)
        except Exception:
            log_exception(logger, "slack notification retry failed", lead_id=lead.id, run_id=new.id)
            finish(new, "Slack notification failed. Check its settings.", "notification")
        db.commit()
    return lead


def aware(value):
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value
