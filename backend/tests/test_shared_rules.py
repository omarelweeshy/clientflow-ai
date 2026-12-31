"""The demo on Vercel scores and replies in the browser, with its own copy of the rules.

examples/scoring-cases.json holds what this app answers for each case. This test and
frontend/tests/rules.test.mjs both check against it, so the two copies cannot drift apart.
After a deliberate change: UPDATE_CASES=1 pytest tests/test_shared_rules.py, then fix the demo.
"""

import json
import os
from pathlib import Path
from app import service
from app.models import Lead
from app.providers import MockExtractor
from app.schemas import Intake, SettingsBody

FILE = Path(__file__).resolve().parents[2] / "examples" / "scoring-cases.json"


def answer(case):
    body = Intake(email="case@example.com", consent=True, **case["lead"])
    lead = Lead(**body.model_dump(exclude={"honeypot"}), probable_duplicate="earlier" if case.get("duplicate") else None)
    rules = SettingsBody(**case.get("rules", {})).model_dump()
    extraction = MockExtractor().extract(lead)
    lead.missing, lead.urgency = extraction.missing_information, extraction.urgency
    service.qualify(lead, rules)
    return {
        "score": lead.score,
        "category": lead.category,
        "status": lead.status,
        "urgency": lead.urgency,
        "missing": lead.missing,
        "review_reasons": lead.review_reasons,
        "scoring": lead.scoring,
        "reply": [service.draft_subject(lead), service.draft_content(lead, rules)],
        "follow_up": [service.draft_subject(lead, True), service.draft_content(lead, rules, True)],
    }


def test_every_case_gives_the_recorded_answer():
    cases = json.loads(FILE.read_text(encoding="utf-8"))
    if os.getenv("UPDATE_CASES"):
        for case in cases:
            case["expected"] = answer(case)
        FILE.write_text(json.dumps(cases, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    for case in cases:
        assert answer(case) == case["expected"], case["name"]
