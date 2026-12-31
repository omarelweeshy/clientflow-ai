import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { draftText, qualify } from "../lib/rules.ts";
import { createDemoState } from "../lib/demo-api.ts";

// The real app is tested against the same file: backend/tests/test_shared_rules.py
const cases = JSON.parse(
  await readFile(
    new URL("../../examples/scoring-cases.json", import.meta.url),
    "utf8",
  ),
);

for (const { name, lead: given, rules: changes, duplicate, expected } of cases)
  test(`the demo answers like the real app: ${name}`, () => {
    const state = createDemoState();
    const rules = { ...state.rules, booking_url: "", ...changes };
    const lead = {
      ...structuredClone(state.details[0].lead),
      company: "",
      deadline: "",
      budget: "unspecified",
      ...given,
      country: (given.country ?? "").trim(),
      probable_duplicate: duplicate ? "earlier" : null,
    };
    qualify(lead, rules);
    const reply = draftText(lead, rules);
    const followUp = draftText(lead, rules, "followup_1");
    assert.deepEqual(
      {
        score: lead.score,
        category: lead.category,
        status: lead.status,
        urgency: lead.urgency,
        missing: lead.missing,
        review_reasons: lead.review_reasons,
        scoring: lead.scoring,
        reply: [reply.subject, reply.content],
        follow_up: [followUp.subject, followUp.content],
      },
      expected,
    );
  });
