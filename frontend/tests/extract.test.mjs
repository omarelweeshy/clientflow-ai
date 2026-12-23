import { test } from "node:test";
import assert from "node:assert/strict";
import { extractEnquiry } from "../lib/extract.ts";
import { leadsCsv } from "../lib/csv.ts";
import { createDemoState, draftText } from "../lib/demo-api.ts";

const services = [
  "AI automation",
  "Workflow integration",
  "Dashboard development",
  "Document intelligence",
  "Custom internal tool",
  "Other",
];
const now = new Date(2026, 11, 23, 15, 30);
const read = (text) => {
  const { enquiry, ...rest } = extractEnquiry(text, services, now);
  assert.equal(typeof enquiry, "string");
  return rest;
};

test("reads an English email with a signature", () => {
  assert.deepEqual(
    read(`Hi team,

We run a small clinic and want a dashboard that shows bookings and no-shows.
Our budget is $2,000 to $4,500 and we need it by 15 February.
You can see us at www.cedarclinic.com.

Best regards,
Nadia Farouk
nadia@cedarclinic.com
+20 100 123 4567`),
    {
      name: "Nadia Farouk",
      email: "nadia@cedarclinic.com",
      phone: "+20 100 123 4567",
      website: "https://www.cedarclinic.com",
      service: "Dashboard development",
      budget: "2000-5000",
      deadline: "2027-02-15",
    },
  );
});
test("reads an Egyptian Arabic chat message", () => {
  assert.deepEqual(
    read(
      "السلام عليكم، معاك كريم حسن من شركة النور. عايزين شات بوت يرد على العملاء على واتساب. الميزانية حوالي ٣٠٠٠ دولار ومحتاجينه خلال ٣ أسابيع. رقمي ٠١٠٠١٢٣٤٥٦٧",
    ),
    {
      name: "كريم حسن",
      company: "النور",
      phone: "01001234567",
      service: "AI automation",
      budget: "2000-5000",
      deadline: "2027-01-13",
    },
  );
});
test("reads a one-line introduction with a company", () => {
  assert.deepEqual(
    read(
      "Hello, this is James Porter from Atlas Studio. Can you connect our forms to our CRM within two weeks? Budget 1.5k USD.",
    ),
    {
      name: "James Porter",
      company: "Atlas Studio",
      service: "Workflow integration",
      budget: "500-2000",
      deadline: "2027-01-06",
    },
  );
});
test("does not invent what the message does not say", () => {
  assert.deepEqual(read("I'm Looking for some help. What do you offer?"), {});
  // Pounds are not dollars, a past date is not a deadline.
  assert.deepEqual(
    read("We paid 50,000 EGP on 2026-01-05 for something like this."),
    {},
  );
  assert.deepEqual(read(""), {});
});
test("budget ranges match the form", () => {
  const budget = (text) => read(text).budget;
  assert.equal(budget("about $300"), "under-500");
  assert.equal(budget("$2,000"), "500-2000");
  assert.equal(budget("$2k-$6k"), "5000-plus");
  assert.equal(budget("12000 dollars"), "5000-plus");
});
test("stays fast on long and strange text", () => {
  const started = performance.now();
  for (const text of [
    "a".repeat(5000),
    "1 ".repeat(5000),
    "Aa ".repeat(4000),
    "من شركة ".repeat(2000),
    "a@".repeat(5000),
  ])
    extractEnquiry(text, services, now);
  assert.ok(performance.now() - started < 1000);
});
test("the first reply matches the language and asks only for what is missing", () => {
  const [{ lead }] = createDemoState().details;
  assert.equal(
    draftText({ ...lead, name: "Nadia Farouk", service: "AI automation", missing: ["budget", "deadline"] }, "initial").content,
    "Hi Nadia,\n\nThank you for your AI automation enquiry.\n\nCould you tell me your budget and deadline?\n\nOmar",
  );
  const arabic = { ...lead, name: "كريم حسن", service: "AI automation", enquiry: "عايزين شات بوت لواتساب" };
  assert.match(draftText({ ...arabic, missing: ["budget"] }, "initial").content, /^أهلًا كريم،[^]*ممكن توضح لي الميزانية؟/);
  assert.equal(draftText(arabic, "followup_1").subject, "متابعة لطلبك بخصوص الأتمتة بالذكاء الاصطناعي");
  assert.equal(draftText({ ...lead, service: "Other" }, "initial").subject, "Your enquiry");
});
test("lead list exports as CSV that Excel opens safely", () => {
  const [detail] = createDemoState().details;
  const csv = leadsCsv([
    { ...detail.lead, name: "كريم", company: '=HYPERLINK("x")', phone: "+20 100" },
  ]);
  assert.ok(csv.startsWith("\uFEFFName,Email,"));
  assert.match(csv, /كريم/);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv, /'\+20 100/);
  assert.match(leadsCsv([{ name: "  =1+1" }]), /'  =1\+1/);
  assert.equal(csv.trimEnd().split("\r\n").length, 2);
});
