/**
 * The scoring rules and reply templates, for the browser demo.
 * The real app has the same ones in backend/app/service.py. Both are tested
 * against examples/scoring-cases.json, so a change in one needs the other.
 */
import type { Detail, Lead, Rules } from "./types";

export const BUDGETS: Record<string, string> = {
  unspecified: "Not given",
  "under-500": "Under $500",
  "500-2000": "$500 to $2,000",
  "2000-5000": "$2,000 to $5,000",
  "5000-plus": "$5,000 or more",
};
export const CLOSED = ["BOOKED", "WON", "LOST", "DISQUALIFIED"];

const budgetFit: Record<string, number> = {
  unspecified: 0,
  "under-500": 0.1,
  "500-2000": 0.6,
  "2000-5000": 1,
  "5000-plus": 1,
};
const spamPhrases = [
  "buy followers",
  "crypto giveaway",
  "guaranteed profit",
  "click here to win",
];
const urgentWords = [
  "urgent",
  "asap",
  "tomorrow",
  "عاجل",
  "مستعجل",
  "ضروري",
  "بكرة",
  "بكره",
  "غدا",
  "غدًا",
  "أسرع وقت",
  "اسرع وقت",
];
const arabicServices: Record<string, string> = {
  "AI automation": "الأتمتة بالذكاء الاصطناعي",
  "Workflow integration": "ربط الأنظمة",
  "Dashboard development": "لوحة التحكم",
  "Document intelligence": "البحث في المستندات",
  "Custom internal tool": "الأداة الداخلية",
};
/** "Abdel Rahman" and "Dr Mona" are not "Abdel" and "Dr". */
const nameStarts = new Set(
  "abd abdel abdul abdal abu abo al el dr mr mrs ms eng prof عبد أبو ابو أم ام د م أ دكتور دكتورة مهندس مهندسة أستاذ استاذ أستاذة استاذة".split(
    " ",
  ),
);

const halfUp = (value: number, digits = 0) => {
  const scale = 10 ** digits;
  return Math.floor(value * scale + 0.5 + 1e-9) / scale;
};
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

export function countryOk(lead: Lead, rules: Rules) {
  return (
    !rules.allowed_countries.length ||
    rules.allowed_countries.some(
      (x) => x.toLowerCase() === lead.country.toLowerCase(),
    )
  );
}

/** Reads the enquiry and scores it. Changes the lead it is given. */
export function qualify(lead: Lead, rules: Rules) {
  const text = lead.enquiry.toLowerCase();
  lead.missing = [
    lead.budget === "unspecified" && "Budget range",
    !lead.deadline && "Desired deadline",
    !lead.company && "Company or business context",
  ].filter((x): x is string => !!x);
  lead.urgency = urgentWords.some((x) => text.includes(x))
    ? "urgent"
    : "normal";
  lead.requirements = {
    summary: lead.enquiry.slice(0, 900),
    deliverables: [lead.service],
    suggestions: ["Agree on the scope before you give a price."],
  };
  const known = rules.supported_services.includes(lead.service);
  const unknown = "Not given";
  const factors: [string, number, number, string][] = [
    [
      "Budget fit",
      rules.budget_weight,
      budgetFit[lead.budget],
      BUDGETS[lead.budget],
    ],
    ["Requested service", rules.service_weight, known ? 1 : 0, lead.service],
    [
      "Completeness",
      rules.completeness_weight,
      Math.max(0, 1 - lead.missing.length / 3),
      lead.missing.length
        ? `${lead.missing.length} missing`
        : "Nothing missing",
    ],
    [
      "Timeline",
      rules.timeline_weight,
      lead.urgency === "urgent" ? 0.5 : lead.deadline ? 1 : 0,
      lead.deadline || unknown,
    ],
    [
      "Business context",
      rules.business_weight,
      lead.company ? 1 : 0,
      lead.company || unknown,
    ],
    [
      "Geographic availability",
      rules.geography_weight,
      countryOk(lead, rules) ? 1 : 0,
      lead.country || unknown,
    ],
  ];
  const share = 100 / (sum(factors.map(([, weight]) => weight)) || 1);
  lead.scoring = factors.map(([rule, weight, ratio, reason]) => ({
    rule,
    weight: halfUp(weight * share, 1),
    points: halfUp(weight * ratio * share, 1),
    reason,
  }));
  let score = halfUp(
    sum(factors.map(([, weight, ratio]) => weight * ratio * share)),
  );
  if (lead.budget === "under-500" && score > rules.low_budget_cap) {
    lead.scoring.push({
      rule: "Low-budget cap",
      weight: 0,
      points: rules.low_budget_cap - score,
      reason: `Budgets under $500 stop at ${rules.low_budget_cap}`,
    });
    score = rules.low_budget_cap;
  }
  const spam = spamPhrases.some((x) => text.includes(x));
  if (spam) {
    score -= rules.spam_penalty;
    lead.scoring.push({
      rule: "Spam indicators",
      weight: rules.spam_penalty,
      points: -rules.spam_penalty,
      reason: "Uses a phrase common in spam",
    });
  }
  lead.score = Math.max(0, Math.min(100, score));
  lead.review_reasons = [
    !known && "Service not on your list",
    lead.probable_duplicate && "Possible duplicate, check the earlier enquiry",
    lead.urgency === "urgent" &&
      rules.review_urgent &&
      "Urgent, check you have time",
    lead.missing.length > 0 && "Some details are missing",
    !countryOk(lead, rules) &&
      (lead.country ? "Country not on your list" : "Country not given"),
  ].filter((x): x is string => !!x);
  lead.category = lead.review_reasons.length
    ? "manual review"
    : lead.score >= rules.high_threshold
      ? "high"
      : lead.score >= rules.medium_threshold
        ? "medium"
        : "low";
  lead.status = spam
    ? "DISQUALIFIED"
    : lead.review_reasons.length
      ? "NEEDS_REVIEW"
      : lead.category === "high"
        ? "QUALIFIED"
        : "NURTURE";
}

function wroteInArabic(text: string) {
  const letters = text.match(/\p{L}/gu) ?? [];
  return (
    letters.filter((x) => /[\u0621-\u064A]/.test(x)).length * 2 > letters.length
  );
}
function firstName(name: string) {
  const words = name.split(/\s+/).filter(Boolean);
  let count = 1;
  while (
    count < words.length &&
    nameStarts.has(words[count - 1].toLowerCase().replace(/^[./]+|[./]+$/g, ""))
  )
    count++;
  return words.slice(0, count).join(" ");
}
function askedFor(missing: string[], arabic: boolean) {
  const words = [
    ...new Set(
      missing.map((field) => {
        const name = field.toLowerCase();
        if (name.includes("budget")) return arabic ? "الميزانية" : "budget";
        if (name.includes("deadline"))
          return arabic ? "الموعد المطلوب" : "deadline";
        if (/company|business/.test(name))
          return arabic ? "اسم الشركة" : "company name";
        return arabic ? "باقي التفاصيل" : name;
      }),
    ),
  ];
  if (arabic) return words.join(" و");
  return words.length > 1
    ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`
    : words.join("");
}

/** Replies in the language the person wrote in. */
export function draftText(lead: Lead, rules: Rules, kind = "initial") {
  const name = firstName(lead.name);
  const booking = lead.category === "high" ? rules.booking_url : "";
  if (wroteInArabic(lead.enquiry)) {
    const service = arabicServices[lead.service];
    const about = service ? ` بخصوص ${service}` : "";
    if (kind !== "initial")
      return {
        subject: `متابعة لطلبك${about}`,
        content: `أهلًا ${name}،\n\nأتابع معك طلبك${about}. هل ما زلت مهتمًا بالمشروع؟\n\nلو لم يعد مناسبًا، لا داعي للرد.\n\nعمر`,
      };
    const step = lead.missing.length
      ? `ممكن توضح لي ${askedFor(lead.missing, true)}؟ بعدها أرسل لك تقديرًا للتكلفة.`
      : "الخطوة التالية مكالمة قصيرة نتفق فيها على المطلوب، ثم أرسل لك تقديرًا للتكلفة.";
    return {
      subject: `طلبك${about}`,
      content: `أهلًا ${name}،\n\nشكرًا على رسالتك${about}.\n\n${step}${booking ? `\n\nيمكنك اختيار الموعد من هنا: ${booking}` : ""}\n\nعمر`,
    };
  }
  const about =
    lead.service === "Other" ? "enquiry" : `${lead.service} enquiry`;
  if (kind !== "initial")
    return {
      subject: `Following up on your ${about}`,
      content: `Hi ${name},\n\nI am following up on your ${about}. Are you still interested in this project?\n\nIf not, there is no need to reply.\n\nOmar`,
    };
  const step = lead.missing.length
    ? `Could you tell me your ${askedFor(lead.missing, false)}? Then I can send an estimate.`
    : "The next step is a short call to agree on the scope, then I can send an estimate.";
  return {
    subject: `Your ${about}`,
    content: `Hi ${name},\n\nThank you for your ${about}.\n\n${step}${booking ? `\n\nYou can pick a time here: ${booking}` : ""}\n\nOmar`,
  };
}

/** Why nothing may be sent to this lead, or null. */
export function stopReason(lead: Lead) {
  if (lead.opted_out || !lead.consent) return "opted_out";
  if (lead.replied) return "replied";
  if (lead.paused) return "paused";
  return CLOSED.includes(lead.status) ? lead.status.toLowerCase() : null;
}

/** Drafts someone can act on. One for a closed lead or a spammer cannot be sent. */
export function waiting(detail: Detail, ...approvals: string[]) {
  return stopReason(detail.lead)
    ? []
    : detail.messages.filter(
        (x) =>
          approvals.includes(x.approval) &&
          ["draft", "failed"].includes(x.state),
      );
}
