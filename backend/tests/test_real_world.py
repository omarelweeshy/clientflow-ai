"""Cases that went wrong, or would have, with real enquiries and a real mail server."""

import smtplib
import ssl
import uuid
from contextlib import contextmanager
from datetime import timedelta
import pytest
from sqlalchemy import select
from app import config, providers, service
from app.db import SessionLocal
from app.models import FollowUp, Lead, Message, Run, now
from app.schemas import SettingsBody

ENQUIRY = "We need a workflow for triaging project enquiries and preparing replies for approval."
ARABIC = "عايزين شات بوت يرد على العملاء على واتساب ويحول الطلبات للفريق."


def submit(client, **overrides):
    body = {
        "name": "Nadia Farouk",
        "email": "nadia@example.com",
        "company": "Atlas",
        "service": "AI automation",
        "enquiry": ENQUIRY,
        "budget": "2000-5000",
        "deadline": "2027-12-15",
        "consent": True,
        **overrides,
    }
    return client.post("/public/intake", json=body, headers={"Idempotency-Key": str(uuid.uuid4())})


def row(model, **where):
    with SessionLocal() as db:
        return db.scalar(select(model).filter_by(**where))


def deliver(admin, message_id):
    admin.post(f"/admin/messages/{message_id}/approve")
    return admin.post(f"/admin/messages/{message_id}/send")


def rules(admin, **changes):
    assert admin.put("/admin/settings", json=SettingsBody(**changes).model_dump()).status_code == 200


# --- Intake -----------------------------------------------------------------


@pytest.mark.parametrize("field", ["name", "company", "enquiry", "country", "source"])
def test_characters_a_database_cannot_store_are_dropped(client, field):
    value = "Nadia\x00 Farouk\x07 and a long enough text"
    assert submit(client, **{field: value}).status_code == 201
    assert getattr(row(Lead), field) == "Nadia Farouk and a long enough text"


def test_a_call_needs_a_number_that_can_be_called(client):
    assert submit(client, contact_method="phone", phone="please call").status_code == 422
    assert submit(client, contact_method="phone", phone="").status_code == 422
    assert submit(client, contact_method="phone", phone="٠١٠ ٠١٢٣ ٤٥٦٧").status_code == 201
    assert row(Lead).phone == "01001234567"


def test_countries_you_accept(admin):
    rules(admin, allowed_countries=["Egypt", "UAE"])
    for email, country, reasons in [
        ("a@example.com", " egypt ", []),
        ("b@example.com", "France", ["Country not on your list"]),
        ("c@example.com", "", ["Country not given"]),
    ]:
        assert submit(admin, email=email, country=country).status_code == 201
        assert row(Lead, email=email).review_reasons == reasons


def test_urgent_in_arabic(client):
    submit(client, enquiry="محتاجين الموضوع ده ضروري جدا، عايزين شات بوت على واتساب للعملاء.")
    assert row(Lead).urgency == "urgent"


def test_the_rule_points_add_up_to_the_score(admin):
    rules(admin, budget_weight=10, service_weight=10, completeness_weight=0, timeline_weight=0, business_weight=0, geography_weight=10)
    submit(admin, budget="500-2000")
    lead = row(Lead)
    assert lead.score == 87
    assert round(sum(x["points"] for x in lead.scoring)) == 87
    assert round(sum(x["weight"] for x in lead.scoring)) == 100


# --- The reply --------------------------------------------------------------


def test_the_sample_booking_address_never_reaches_a_client(admin):
    submit(admin)
    assert "cal.com" not in row(Message).content
    rules(admin, booking_url="https://cal.com/")
    submit(admin, email="b@example.com")
    lead = row(Lead, email="b@example.com")
    assert "cal.com" not in row(Message, lead_id=lead.id).content
    rules(admin, booking_url="https://cal.com/nadia/intro")
    submit(admin, email="c@example.com")
    lead = row(Lead, email="c@example.com")
    assert "https://cal.com/nadia/intro" in row(Message, lead_id=lead.id).content


@pytest.mark.parametrize("enquiry", [ENQUIRY, ARABIC])
def test_the_stop_link_is_added_once(admin, monkeypatch, enquiry):
    submit(admin, enquiry=enquiry)
    message = row(Message)
    monkeypatch.setattr(config, "EMAIL_PROVIDER", "smtp")
    monkeypatch.setattr(providers, "smtp_send", lambda lead, msg: (_ for _ in ()).throw(TimeoutError()))
    assert deliver(admin, message.id).json()["state"] == "unknown"
    admin.post(f"/admin/messages/{message.id}/reconcile", json={"outcome": "not_delivered"})
    monkeypatch.setattr(providers, "smtp_send", lambda lead, msg: "accepted")
    assert admin.post(f"/admin/messages/{message.id}/send").json()["state"] == "sent"
    assert row(Message).content.count("/api/public/opt-out?token=") == 1


def test_drafts_that_cannot_be_sent_leave_the_approval_queue(admin):
    submit(admin)
    submit(admin, email="spam@example.com", enquiry="Buy followers and guaranteed profit with our crypto giveaway today.")
    queue = admin.get("/admin/messages").json()
    assert [x["lead"]["email"] for x in queue] == ["nadia@example.com"]
    assert admin.get("/admin/overview").json()["approval_pending"] == 1
    admin.patch(f"/admin/leads/{queue[0]['lead_id']}", json={"status": "LOST"})
    assert admin.get("/admin/messages").json() == []
    assert admin.get("/admin/overview").json()["approval_pending"] == 0


# --- Follow-ups -------------------------------------------------------------


@pytest.mark.parametrize("flag", ["paused", "replied"])
def test_follow_ups_come_back_when_a_pause_ends(admin, flag):
    submit(admin)
    message = row(Message)
    deliver(admin, message.id)
    with SessionLocal() as db:
        assert service.due_followups(db, now() + timedelta(days=4)) == 1
    path = f"/admin/leads/{message.lead_id}"
    admin.patch(path, json={flag: True})
    assert {x["state"] for x in admin.get(path).json()["followups"]} == {"cancelled"}
    admin.patch(path, json={flag: False})
    detail = admin.get(path).json()
    assert [x["state"] for x in detail["followups"]] == ["pending_approval", "scheduled"]
    first = next(x for x in detail["messages"] if x["kind"] == "followup_1")
    assert first["approval"] == "pending"
    assert deliver(admin, first["id"]).json()["state"] == "sent"


def test_an_opt_out_is_not_undone_by_a_pause(admin):
    submit(admin)
    message = row(Message)
    deliver(admin, message.id)
    path = f"/admin/leads/{message.lead_id}"
    admin.patch(path, json={"opted_out": True})
    admin.patch(path, json={"paused": True})
    admin.patch(path, json={"paused": False})
    assert {x["state"] for x in admin.get(path).json()["followups"]} == {"cancelled"}


def test_a_late_first_follow_up_moves_the_second(admin):
    submit(admin)
    message = row(Message)
    deliver(admin, message.id)
    with SessionLocal() as db:
        for step in db.scalars(select(FollowUp)):
            step.scheduled_at = now() - timedelta(days=5)
        db.commit()
        assert service.due_followups(db) == 1
    deliver(admin, row(Message, kind="followup_1").id)
    with SessionLocal() as db:
        # Four days apart in the settings (3 and 7), so not on the same day.
        assert service.due_followups(db) == 0
        assert service.due_followups(db, now() + timedelta(days=4, minutes=1)) == 1


def test_a_late_delivery_report_does_not_reopen_a_won_lead(admin, monkeypatch):
    submit(admin)
    message = row(Message)
    monkeypatch.setattr(config, "EMAIL_PROVIDER", "smtp")
    monkeypatch.setattr(providers, "smtp_send", lambda lead, msg: (_ for _ in ()).throw(TimeoutError()))
    deliver(admin, message.id)
    admin.patch(f"/admin/leads/{message.lead_id}", json={"status": "WON"})
    admin.post(f"/admin/messages/{message.id}/reconcile", json={"outcome": "delivered"})
    detail = admin.get(f"/admin/leads/{message.lead_id}").json()
    assert detail["lead"]["status"] == "WON"
    assert all(x["state"] == "cancelled" for x in detail["followups"])


# --- The mail server --------------------------------------------------------


class FakeMail:
    """Stands in for smtplib.SMTP. `fail` names the step that goes wrong."""

    log = []
    fail = None

    def __init__(self, host, port, timeout, **kwargs):
        self.step("connect", host=host, port=port, **kwargs)

    def step(self, name, **detail):
        FakeMail.log.append((name, detail))
        if FakeMail.fail and FakeMail.fail[0] == name:
            raise FakeMail.fail[1]

    def starttls(self, context=None):
        self.step("starttls", context=context)

    def login(self, user, password):
        self.step("login")

    def send_message(self, email):
        self.step("send", email=email)

    def quit(self):
        self.step("quit")

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.quit()


@pytest.fixture
def mail(monkeypatch):
    FakeMail.log, FakeMail.fail = [], None
    monkeypatch.setattr(smtplib, "SMTP", FakeMail)
    monkeypatch.setattr(smtplib, "SMTP_SSL", FakeMail)
    monkeypatch.setattr(config, "EMAIL_PROVIDER", "smtp")
    for name, value in {"SMTP_HOST": "mail.example.com", "SMTP_FROM": "omar@example.com", "SMTP_USER": "omar", "SMTP_PASSWORD": "test-password", "SMTP_PORT": "587"}.items():
        monkeypatch.setenv(name, value)
    return FakeMail


def test_mail_goes_out_over_a_checked_connection(admin, mail, monkeypatch):
    submit(admin)
    assert deliver(admin, row(Message).id).json()["state"] == "sent"
    steps = dict(mail.log)
    context = steps["starttls"]["context"]
    assert context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname
    assert steps["send"]["email"]["Date"]
    # Port 465 speaks TLS from the first byte.
    monkeypatch.setenv("SMTP_PORT", "465")
    mail.log = []
    submit(admin, email="b@example.com")
    lead = row(Lead, email="b@example.com")
    assert deliver(admin, row(Message, lead_id=lead.id).id).json()["state"] == "sent"
    steps = dict(mail.log)
    assert steps["connect"]["context"].verify_mode == ssl.CERT_REQUIRED and "starttls" not in steps


@pytest.mark.parametrize(
    "step, error",
    [
        ("connect", ConnectionRefusedError()),
        ("starttls", ssl.SSLCertVerificationError()),
        ("login", smtplib.SMTPAuthenticationError(535, b"no")),
        ("send", smtplib.SMTPRecipientsRefused({"nadia@example.com": (550, b"no such user")})),
        ("send", smtplib.SMTPDataError(554, b"spam")),
    ],
)
def test_an_email_that_certainly_failed_can_be_tried_again(admin, mail, step, error):
    submit(admin)
    message = row(Message)
    mail.fail = (step, error)
    assert deliver(admin, message.id).json()["state"] == "failed"
    mail.fail = None
    assert admin.post(f"/admin/runs/{row(Run, workflow='email_delivery').id}/retry").status_code == 200
    assert row(Message).state == "sent"


def test_a_lost_connection_during_the_message_stays_uncertain(admin, mail):
    submit(admin)
    mail.fail = ("send", smtplib.SMTPServerDisconnected("gone"))
    assert deliver(admin, row(Message).id).json()["state"] == "unknown"


def test_an_accepted_email_is_sent_even_if_the_goodbye_fails(admin, mail):
    submit(admin)
    mail.fail = ("quit", smtplib.SMTPResponseException(421, b"busy"))
    assert deliver(admin, row(Message).id).json()["state"] == "sent"


# --- Other ------------------------------------------------------------------


def test_a_failure_is_not_announced_as_a_good_lead(admin, monkeypatch):
    sent = []
    monkeypatch.setenv("SLACK_WEBHOOK_URL", "https://hooks.example.com/x")

    @contextmanager
    def slack(timeout):
        class Client:
            def post(self, url, json):
                sent.append(json["text"])
                return type("R", (), {"raise_for_status": lambda self: None})()

        yield Client()

    monkeypatch.setattr(providers.httpx, "Client", slack)
    rules(admin, notifications_enabled=True)
    monkeypatch.setattr(config, "CRM_PROVIDER", "broken")
    submit(admin, budget="under-500")
    result = admin.post("/automation/failures/notify", headers={"Authorization": "Bearer " + config.AUTOMATION_SECRET})
    assert result.json() == {"notified": 1}
    assert "failed" in sent[0] and "high-value" not in sent[0] and "score 0" not in sent[0]


def test_the_stop_page_speaks_the_language_of_the_enquiry(admin):
    from itsdangerous import URLSafeTimedSerializer

    submit(admin, enquiry=ARABIC)
    token = URLSafeTimedSerializer(config.SESSION_SECRET, salt="opt-out").dumps(row(Lead).id)
    page = admin.get("/public/opt-out", params={"token": token})
    assert page.text.startswith("<!doctype html>") and 'lang="ar" dir="rtl"' in page.text
    bad = admin.get("/public/opt-out", params={"token": "wrong"})
    assert bad.status_code == 400 and "text/html" in bad.headers["content-type"] and "<form" not in bad.text
