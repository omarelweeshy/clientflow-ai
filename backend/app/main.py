import os
import uuid
from datetime import datetime
from html import escape
from urllib.parse import parse_qs
from fastapi import FastAPI, Depends, Request, Response, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse
from itsdangerous import BadSignature, URLSafeTimedSerializer
from pydantic import BaseModel, Field, ConfigDict
from sqlalchemy import case, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from . import config, providers, service, security, startup
from .observability import RequestContext, configure_logging, get_logger, log, log_exception
from .db import get_db
from .models import AuditEntry, Lead, Event, Message, FollowUp, Opportunity, Run, Setting, now
from .schemas import CleanText, Intake, SettingsBody, STATUSES

configure_logging()
logger = get_logger("clientflow.api")
# Refuse to serve traffic with invalid configuration rather than failing later,
# per request, in a path that swallows the error.
startup.check()

app = FastAPI(
    title="ClientFlow AI",
    version="1.0.0",
    description="Single-organization lead automation. Public intake, administrator and shared-secret automation boundaries.",
)

# Outermost middleware, so a correlation id is bound before anything else runs
# and every log line from a request carries it.
app.add_middleware(RequestContext)


@app.middleware("http")
async def guard(request, call_next):
    try:
        length = int(request.headers.get("content-length", "0") or "0")
    except ValueError:
        return JSONResponse({"detail": "Invalid content length"}, status_code=400)
    if length > 20000:
        return JSONResponse({"detail": "Payload too large"}, status_code=413)
    # Also enforce on streamed/chunked payloads.
    if request.method in ["POST", "PATCH", "PUT"]:
        chunks, total = [], 0
        async for chunk in request.stream():
            total += len(chunk)
            if total > 20000:
                return JSONResponse({"detail": "Payload too large"}, status_code=413)
            chunks.append(chunk)
        request._body = b"".join(chunks)  # Starlette cached-body replay for downstream validation.
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(RequestValidationError)
async def validation_error(request, exc):
    # Do not echo submitted input, credentials or Pydantic exception contexts.
    return JSONResponse({"detail": [{"field": ".".join(map(str, x["loc"])), "message": x["msg"]} for x in exc.errors()]}, status_code=422)


@app.get("/health")
def health():
    # Liveness only. Reachable without authentication through the public proxy,
    # so it must not touch the database.
    return {"status": "ok", "version": app.version}


@app.get("/health/ready")
def ready(db: Session = Depends(get_db)):
    db.execute(text("SELECT 1"))
    return {"status": "ready"}


class Login(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: str = Field(max_length=300)


@app.post("/auth/login")
def login(body: Login, request: Request, response: Response):
    # Strict per address when a trusted proxy supplies it, plus a global
    # backstop. A shared 10-per-15-minutes bucket would let any caller lock the
    # administrator out of the dashboard.
    security.limit_client(request, "login", per_client=10, backstop=200, window=900)
    if request.headers.get("origin") != config.PUBLIC_ORIGIN:
        raise HTTPException(403, "Origin verification failed")
    if not security.check_password(body.password):
        raise HTTPException(401, "Invalid password")
    token = security.session_value()
    response.set_cookie("cf_session", token, httponly=True, secure=config.COOKIE_SECURE, samesite="strict", max_age=28800, path="/")
    return {"csrf": security.serializer().loads(token)["csrf"]}


@app.get("/auth/session")
def session(user=Depends(security.admin)):
    return {"actor": user["actor"], "csrf": user["csrf"]}


@app.post("/auth/logout")
def logout(response: Response, user=Depends(security.admin)):
    response.delete_cookie("cf_session", path="/")
    return {"ok": True}


@app.get("/public/config")
def public_config(db: Session = Depends(get_db)):
    return {
        "services": list(dict.fromkeys(service.settings(db)["supported_services"] + ["Other"])),
        "budgets": ["unspecified", "under-500", "500-2000", "2000-5000", "5000-plus"],
    }


@app.post("/public/intake", status_code=201)
def intake(body: Intake, request: Request, db: Session = Depends(get_db)):
    security.limit_client(request, "intake", per_client=60, backstop=2000, window=3600)
    security.rate_limit("email:" + str(body.email).lower(), 10, 3600)
    if body.honeypot:
        raise HTTPException(422, "We could not accept this enquiry")
    if body.service not in service.settings(db)["supported_services"] + ["Other"]:
        raise HTTPException(422, "Choose a service")
    if body.contact_method == "phone" and len(body.phone) < 7:
        raise HTTPException(422, "Add a phone number so we can call")
    key = request.headers.get("idempotency-key", "")
    if not 8 <= len(key) <= 100:
        raise HTTPException(400, "Provide an Idempotency-Key between 8 and 100 characters")
    try:
        correlation = str(uuid.UUID(request.headers.get("x-correlation-id", str(uuid.uuid4()))))
    except ValueError:
        raise HTTPException(400, "Invalid correlation ID") from None
    try:
        lead, duplicate = service.ingest(db, body, key, correlation)
    except IntegrityError:
        db.rollback()
        lead, duplicate = service.ingest(db, body, key, correlation)
    if not duplicate and config.ORCHESTRATION_MODE == "app":
        service.process(db, lead.id)
    # Uniform receipt avoids exposing someone else's lead identifier or duplicate state.
    return {"received": True, "correlation_id": correlation, "message": "We received your enquiry and will reply soon."}


def serialize(row):
    if row is None:
        return None
    result = {}
    for column in row.__table__.columns:
        if column.name in ["fingerprint", "payload_hash"]:
            continue
        value = getattr(row, column.name)
        result[column.name] = value.isoformat() if isinstance(value, datetime) else value
    return result


@app.get("/admin/leads", dependencies=[Depends(security.admin)])
def leads(db: Session = Depends(get_db)):
    rows = db.scalars(select(Lead).order_by(Lead.created_at.desc()).limit(1000)).all()
    return [serialize(lead) for lead in rows]


@app.get("/admin/leads/{lead_id}", dependencies=[Depends(security.admin)])
def detail(lead_id: str, db: Session = Depends(get_db)):
    lead = db.get(Lead, lead_id)
    if not lead:
        raise HTTPException(404, "Lead not found")
    return {
        "lead": serialize(lead),
        "events": [serialize(x) for x in db.scalars(select(Event).where(Event.lead_id == lead_id).order_by(Event.created_at))],
        "messages": [serialize(x) for x in db.scalars(select(Message).where(Message.lead_id == lead_id).order_by(Message.created_at))],
        "followups": [serialize(x) for x in db.scalars(select(FollowUp).where(FollowUp.lead_id == lead_id).order_by(FollowUp.position))],
        "crm": serialize(db.scalar(select(Opportunity).where(Opportunity.lead_id == lead_id))),
    }


def tally(column, **conditions):
    """COUNT of rows matching each condition, in one pass over the table."""
    return [func.count(case((condition, 1))).label(name) for name, condition in conditions.items()] + [func.count(column).label("total")]


@app.get("/admin/overview", dependencies=[Depends(security.admin)])
def overview(db: Session = Depends(get_db)):
    # Aggregated in the database. Loading every lead and run into Python stopped
    # being viable well before the table sizes a real pipeline reaches.
    leads = db.execute(
        select(
            *tally(
                Lead.id,
                new=Lead.status == "NEW",
                qualified=Lead.category == "high",
                review=Lead.status == "NEEDS_REVIEW",
                bookings=Lead.status == "BOOKED",
                won=Lead.status == "WON",
            )
        )
    ).one()
    failed_runs = db.scalar(select(func.count(Run.id)).where(Run.status == "failed", Run.retry_state != "resolved"))
    approval_pending = db.scalar(select(func.count(Message.id)).join(Lead, Lead.id == Message.lead_id).where(service.waiting("pending")))
    return {
        "total": leads.total,
        "new": leads.new,
        "qualified": leads.qualified,
        "review": leads.review,
        "bookings": leads.bookings,
        "conversion": round(leads.won / max(1, leads.total) * 100, 1),
        "failed_runs": failed_runs,
        "average_processing_seconds": round(float(service.processing_duration_seconds(db)), 2),
        "estimated_ai_cost": 0 if config.LLM_PROVIDER == "mock" else None,
        "approval_pending": approval_pending,
        "automatic_first_reply": service.settings(db)["safe_automation"],
    }


class LeadUpdate(CleanText):
    model_config = ConfigDict(extra="forbid")
    status: str | None = None
    replied: bool | None = None
    opted_out: bool | None = None
    paused: bool | None = None
    owner: str | None = Field(default=None, max_length=100)


@app.patch("/admin/leads/{lead_id}", dependencies=[Depends(security.admin)])
def update_lead(lead_id: str, body: LeadUpdate, db: Session = Depends(get_db)):
    lead = service.locked_lead(db, lead_id)
    if body.status and body.status not in STATUSES:
        raise HTTPException(422, "Unsupported pipeline status")
    updates = body.model_dump(exclude_none=True)
    for key, value in updates.items():
        setattr(lead, key, value)
    service.event(db, lead, "booking_recorded" if body.status == "BOOKED" else "status_changed", updates, "admin")
    service.cancel_followups(db, lead)
    if body.paused is False or body.replied is False:
        service.resume_followups(db, lead)
    db.commit()
    return serialize(lead)


@app.post("/admin/leads/{lead_id}/retry", dependencies=[Depends(security.admin)])
def retry_lead(lead_id: str, db: Session = Depends(get_db)):
    lead = service.locked_lead(db, lead_id)
    service.event(db, lead, "manual_retry_requested", {}, "admin")
    db.commit()
    service.process(db, lead_id, "manual_retry")
    return {"ok": True}


@app.get("/admin/messages", dependencies=[Depends(security.admin)])
def messages(db: Session = Depends(get_db)):
    rows = db.execute(select(Message, Lead).join(Lead, Lead.id == Message.lead_id).where(service.waiting("pending", "approved")).order_by(Message.created_at))
    return [{**serialize(msg), "lead": serialize(lead)} for msg, lead in rows]


class EditMessage(CleanText):
    model_config = ConfigDict(extra="forbid")
    content: str = Field(min_length=10, max_length=8000)
    subject: str = Field(min_length=1, max_length=200, pattern=r"^[^\r\n]+$")


@app.patch("/admin/messages/{message_id}", dependencies=[Depends(security.admin)])
def edit_message(message_id: str, body: EditMessage, db: Session = Depends(get_db)):
    ref = db.get(Message, message_id)
    if not ref:
        raise HTTPException(404, "Message not found")
    lead = service.locked_lead(db, ref.lead_id)
    msg = db.scalar(select(Message).where(Message.id == message_id).with_for_update().execution_options(populate_existing=True))
    if msg.state in ["sent", "unknown", "sending"]:
        raise HTTPException(409, "A sent message cannot be edited")
    msg.revisions = msg.revisions + [{"content": msg.content, "subject": msg.subject, "at": now().isoformat(), "actor": "admin"}]
    msg.content, msg.subject = body.content, body.subject
    msg.approval, msg.approved_by = "pending", None
    service.event(db, lead, "response_edited", {"message_id": msg.id, "revision": len(msg.revisions)}, "admin")
    db.commit()
    return serialize(msg)


class Reconcile(CleanText):
    model_config = ConfigDict(extra="forbid")
    outcome: str
    provider_id: str | None = Field(default=None, max_length=200)
    note: str = Field(default="", max_length=500)


@app.get("/admin/messages/unresolved", dependencies=[Depends(security.admin)])
def unresolved(db: Session = Depends(get_db)):
    return [{**serialize(msg), "lead": serialize(db.get(Lead, msg.lead_id))} for msg in service.unresolved_messages(db)]


@app.post("/admin/messages/{message_id}/reconcile", dependencies=[Depends(security.admin)])
def reconcile_message(message_id: str, body: Reconcile, db: Session = Depends(get_db)):
    # Registered before the generic action route so "reconcile" is not read as an action.
    return serialize(service.reconcile(db, message_id, body.outcome, "admin", body.provider_id, body.note))


@app.post("/admin/messages/{message_id}/{action}", dependencies=[Depends(security.admin)])
def message_action(message_id: str, action: str, db: Session = Depends(get_db)):
    ref = db.get(Message, message_id)
    if not ref:
        raise HTTPException(404, "Message not found")
    lead = service.locked_lead(db, ref.lead_id)
    msg = db.scalar(select(Message).where(Message.id == message_id).with_for_update().execution_options(populate_existing=True))
    if action == "send":
        return serialize(service.send(db, msg.id))
    if action not in ["approve", "reject"]:
        raise HTTPException(404, "Unknown action")
    if msg.state in ["sent", "sending", "unknown"]:
        raise HTTPException(409, "Delivery is final or requires reconciliation")
    if action == "approve" and service.stop_reason(lead):
        raise HTTPException(409, "Lead is not eligible for delivery")
    msg.approval = "approved" if action == "approve" else "rejected"
    msg.approved_by = "admin" if action == "approve" else None
    service.event(db, lead, "response_approved" if action == "approve" else "response_rejected", {"message_id": msg.id}, "admin")
    db.commit()
    return serialize(msg)


@app.get("/admin/runs", dependencies=[Depends(security.admin)])
def runs(db: Session = Depends(get_db)):
    return [serialize(x) for x in db.scalars(select(Run).order_by(Run.started_at.desc()).limit(1000))]


@app.post("/admin/runs/{run_id}/retry", dependencies=[Depends(security.admin)])
def retry_run(run_id: str, db: Session = Depends(get_db)):
    service.retry_run(db, run_id)
    return {"ok": True}


@app.get("/admin/settings", dependencies=[Depends(security.admin)])
def get_settings(db: Session = Depends(get_db)):
    return {
        "rules": service.settings(db),
        "providers": {
            "llm": config.LLM_PROVIDER,
            "crm": config.CRM_PROVIDER,
            "email": config.EMAIL_PROVIDER,
            "slack_configured": bool(os.getenv("SLACK_WEBHOOK_URL")),
            "orchestration": config.ORCHESTRATION_MODE,
        },
        "demo_defaults": True,
    }


@app.put("/admin/settings", dependencies=[Depends(security.admin)])
def put_settings(body: SettingsBody, db: Session = Depends(get_db)):
    if body.medium_threshold >= body.high_threshold:
        raise HTTPException(422, "The medium score must be below the high score")
    value = body.model_dump()
    detail = {"safe_automation": body.safe_automation}
    row = db.get(Setting, "business")
    if row:
        row.value = value
        service.audit(db, "settings_changed", detail, "admin")
        db.commit()
        return {"ok": True}
    try:
        db.add(Setting(key="business", value=value))
        service.audit(db, "settings_changed", detail, "admin")
        db.commit()
    except IntegrityError:
        # Another writer inserted the row first. Take it under a row lock and
        # apply this change as an update rather than returning a 500.
        db.rollback()
        row = db.scalar(select(Setting).where(Setting.key == "business").with_for_update().execution_options(populate_existing=True))
        row.value = value
        service.audit(db, "settings_changed", detail, "admin")
        db.commit()
    return {"ok": True}


@app.get("/admin/audit", dependencies=[Depends(security.admin)])
def audit_log(db: Session = Depends(get_db)):
    return [serialize(row) for row in db.scalars(select(AuditEntry).order_by(AuditEntry.created_at.desc()).limit(500))]


@app.post("/admin/followups/tick", dependencies=[Depends(security.admin)])
def admin_tick(db: Session = Depends(get_db)):
    return {"prepared": service.due_followups(db)}


@app.get("/automation/pending", dependencies=[Depends(security.automation)])
def pending(db: Session = Depends(get_db)):
    return {
        "leads": [
            {"id": x.id, "correlation_id": x.correlation_id} for x in db.scalars(select(Lead).where(Lead.processed.is_(False), Lead.status == "NEW").limit(50))
        ]
    }


@app.post("/automation/leads/{lead_id}/process", dependencies=[Depends(security.automation)])
def automation_process(lead_id: str, db: Session = Depends(get_db)):
    lead = service.process(db, lead_id, "n8n")
    return {"lead_id": lead.id, "status": lead.status}


@app.post("/automation/crm/tick", dependencies=[Depends(security.automation)])
def crm_tick(db: Session = Depends(get_db)):
    count = 0
    for lead_id in db.scalars(select(Opportunity.lead_id).where(Opportunity.state == "pending").limit(50)).all():
        service.sync_crm(db, service.locked_lead(db, lead_id), "n8n")
        db.commit()
        count += 1
    return {"processed": count}


@app.post("/automation/email/tick", dependencies=[Depends(security.automation)])
def email_tick(db: Session = Depends(get_db)):
    ids = db.scalars(select(Message.id).where(Message.approval == "approved", Message.state == "draft").limit(50)).all()
    count, skipped = 0, 0
    for message_id in ids:
        try:
            msg = service.send(db, message_id, "n8n")
            count += msg.state == "sent"
        except HTTPException as exc:
            # Expected when a stop condition or a concurrent send wins the race.
            db.rollback()
            skipped += 1
            log(logger, 20, "email tick skipped a message", message_id=message_id, status_code=exc.status_code)
    return {"sent": count, "skipped": skipped}


@app.post("/automation/followups/tick", dependencies=[Depends(security.automation)])
def followup_tick(db: Session = Depends(get_db)):
    return {"prepared": service.due_followups(db)}


@app.get("/automation/failures", dependencies=[Depends(security.automation)])
def failures(db: Session = Depends(get_db)):
    return {"runs": [serialize(x) for x in db.scalars(select(Run).where(Run.status == "failed", Run.retry_state == "available").limit(50))]}


@app.post("/automation/maintenance/tick", dependencies=[Depends(security.automation)])
def maintenance_tick(db: Session = Depends(get_db)):
    aged = service.reap_stuck_sending(db)
    removed = security.prune_buckets(db)
    db.commit()
    log(logger, 20, "maintenance tick completed", rate_buckets_removed=removed, deliveries_aged=aged)
    return {"rate_buckets_removed": removed, "deliveries_aged": aged}


@app.post("/automation/failures/notify", dependencies=[Depends(security.automation)])
def notify_failures(db: Session = Depends(get_db)):
    if not service.settings(db)["notifications_enabled"]:
        return {"notified": 0, "reason": "notifications disabled"}
    count = 0
    for run in db.scalars(select(Run).where(Run.status == "failed", Run.retry_state == "available").limit(50)):
        try:
            providers.slack_failure(run)
            run.retry_state = "notified"
            count += 1
        except Exception:
            log_exception(logger, "failure notification could not be delivered", run_id=run.id, lead_id=run.lead_id)
            continue
    db.commit()
    return {"notified": count}


STOP_PAGES = {
    "en": {
        "title": "Stop project follow-ups",
        "ask": "We will not send you more messages about this enquiry.",
        "button": "Stop the messages",
        "done": "You have opted out. We will not send more follow-ups.",
        "bad": "This link is not valid or has expired. Reply to the email and we will stop.",
    },
    "ar": {
        "title": "إيقاف رسائل المتابعة",
        "ask": "لن نرسل لك رسائل أخرى بخصوص هذا الطلب.",
        "button": "إيقاف الرسائل",
        "done": "تم الإيقاف. لن نرسل لك رسائل متابعة أخرى.",
        "bad": "هذا الرابط غير صالح أو انتهت مدته. اكتب لنا ردًا على الرسالة وسنوقف الرسائل.",
    },
}


def stop_page(language, text, token="", status=200):
    words = STOP_PAGES[language]
    form = f'<form method="post"><input type="hidden" name="token" value="{escape(token, quote=True)}"><button>{words["button"]}</button></form>' if token else ""
    return HTMLResponse(
        f'<!doctype html><html lang="{language}" dir="{"rtl" if language == "ar" else "ltr"}"><head><meta charset="utf-8">'
        f'<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>{words["title"]}</title>'
        "<style>body{font:18px/1.6 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#17322d}"
        "button{font:inherit;padding:.7rem 1.4rem;border:0;border-radius:8px;background:#0d6b5c;color:#fff;cursor:pointer}</style></head>"
        f"<body><main><h1>{words['title']}</h1><p>{words[text]}</p>{form}</main></body></html>",
        status_code=status,
    )


def stop_token_lead(db, token):
    """The lead a stop link belongs to, or None when the link is wrong or old."""
    try:
        return db.get(Lead, URLSafeTimedSerializer(config.SESSION_SECRET, salt="opt-out").loads(token, max_age=31536000))
    except BadSignature:
        return None


def stop_language(lead):
    return "ar" if service.wrote_in_arabic(lead.enquiry) else "en"


@app.get("/public/opt-out")
def opt_out_page(token: str = "", db: Session = Depends(get_db)):
    # GET does not mutate consent, avoiding automated link-scanner opt-outs.
    lead = stop_token_lead(db, token)
    return stop_page(stop_language(lead), "ask", token) if lead else stop_page("en", "bad", status=400)


@app.post("/public/opt-out")
async def opt_out(request: Request, db: Session = Depends(get_db)):
    token = parse_qs((await request.body()).decode(errors="replace")).get("token", [""])[0]
    found = stop_token_lead(db, token)
    if not found:
        return stop_page("en", "bad", status=400)
    lead = service.locked_lead(db, found.id)
    lead.opted_out = True
    service.event(db, lead, "status_changed", {"opted_out": True}, "prospect")
    service.cancel_followups(db, lead)
    db.commit()
    return stop_page(stop_language(lead), "done")
