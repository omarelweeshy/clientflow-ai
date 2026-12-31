import { test } from "node:test";
import assert from "node:assert/strict";
import { extractEnquiry } from "../lib/extract.ts";
import { leadsCsv } from "../lib/csv.ts";
import { createDemoState } from "../lib/demo-api.ts";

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
const everyday = [
  [
    "Hello, I'm Sorry for the delay. We need an automation for our shop.",
    { service: "AI automation" },
  ],
  [
    "Hi! This is Great. I need a chatbot. My number is +20 100 123 4567.",
    { phone: "+20 100 123 4567", service: "AI automation" },
  ],
  [
    "Hello,\nI run Bright Dental in Cairo. Our budget is around $1.5k and we need it by March 3rd.\nBest regards,\nDr. Mona Adel\nmona@example.com",
    {
      name: "Dr. Mona Adel",
      email: "mona@example.com",
      company: "Bright Dental",
      budget: "500-2000",
      deadline: "2027-03-03",
    },
  ],
  [
    "I want something for less than $400. Your invoice number is 1234567890123.",
    { budget: "under-500" },
  ],
  [
    "We need it by the end of January 2027. Up to 2,500 dollars.",
    { budget: "2000-5000", deadline: "2027-01-31" },
  ],
  [
    "We need it next month. Thanks, Peter",
    { name: "Peter", deadline: "2027-01-22" },
  ],
  [
    "السلام عليكم، أنا أحمد سعيد من شركة النور للتجارة، محتاجين سيستم مخازن. رقمي ٠١٠٠١٢٣٤٥٦٧",
    {
      name: "أحمد سعيد",
      phone: "01001234567",
      company: "النور للتجارة",
      service: "Custom internal tool",
    },
  ],
  [
    "اسمي محمود عبد الله وعايز اعمل ربط بين المتجر وشركة الشحن في خلال ٣ أسابيع",
    {
      name: "محمود عبد الله",
      service: "Workflow integration",
      deadline: "2027-01-13",
    },
  ],
  [
    "محتاج بوت للواتساب. معاك سارة من عيادة الشفاء.",
    { name: "سارة", service: "AI automation" },
  ],
  [
    "أنا عايز بوت للواتساب، اسمي أحمد وائل",
    { name: "أحمد وائل", service: "AI automation" },
  ],
  [
    "أنا مهتم بداشبورد للمبيعات وعندي متجر",
    { service: "Dashboard development" },
  ],
];
for (const [message, expected] of everyday)
  test(`everyday message: ${message.slice(0, 40)}`, () =>
    assert.deepEqual(read(message), expected));

test("lead list exports as CSV that Excel opens safely", () => {
  const [detail] = createDemoState().details;
  const csv = leadsCsv([
    {
      ...detail.lead,
      name: "كريم",
      company: '=HYPERLINK("x")',
      phone: "+20 100",
    },
  ]);
  assert.ok(csv.startsWith("\uFEFFName,Email,"));
  assert.match(csv, /كريم/);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv, /'\+20 100/);
  assert.match(leadsCsv([{ name: "  =1+1" }]), /'  =1\+1/);
  assert.equal(csv.trimEnd().split("\r\n").length, 2);
});
