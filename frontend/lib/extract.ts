/**
 * Reads a pasted email or chat message and finds the enquiry details in it.
 * Plain rules in English and Arabic: no AI, and nothing leaves the browser.
 * It only fills what the message says. A person checks the form before sending.
 */
export interface Extracted {
  name?: string;
  email?: string;
  phone?: string;
  company?: string;
  website?: string;
  service?: string;
  budget?: "under-500" | "500-2000" | "2000-5000" | "5000-plus";
  deadline?: string;
  enquiry: string;
}

const months = [
  ["jan", "يناير"],
  ["feb", "فبراير"],
  ["mar", "مارس"],
  ["apr", "ابريل"],
  ["may", "مايو"],
  ["jun", "يونيو"],
  ["jul", "يوليو"],
  ["aug", "اغسطس"],
  ["sep", "سبتمبر"],
  ["oct", "اكتوبر"],
  ["nov", "نوفمبر"],
  ["dec", "ديسمبر"],
];
const monthPattern = months.map(([en, ar]) => `${en}[a-z]*|${ar}`).join("|");

/** Checked in order, so the more exact ones come first. */
const serviceWords: [string, RegExp][] = [
  [
    "Document intelligence",
    /\b(documents?|pdfs?|contracts?|ocr|knowledge base)\b|مستندات|عقود|ملفات/i,
  ],
  [
    "Dashboard development",
    /\b(dashboards?|reports?|reporting|charts?|power bi|kpis?)\b|داشبورد|لوحة تحكم|تقارير/i,
  ],
  [
    "Workflow integration",
    /\b(integrat\w+|connect|sync\w*|crm|zapier|n8n|make\.com|api)\b|ربط|مزامنة/i,
  ],
  [
    "AI automation",
    /\b(ai|chat ?bots?|automat\w+|assistant|whatsapp bot)\b|ذكاء|شات ?بوت|[اأ]تمتة|بوت/i,
  ],
  [
    "Custom internal tool",
    /\b(internal tool|web ?app|system|portal|tool)\b|سيستم|نظام|برنامج/i,
  ],
];

const latinDigits = (text: string) =>
  text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
const tidy = (text: string) =>
  text.replace(/\s+/g, " ").replace(/^[\s,.;:،-]+|[\s,.;:،-]+$/g, "");
const iso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const latinName =
  "(?:(?:Dr|Mr|Mrs|Ms|Eng|Prof)\\.?[ \\t]+)?[A-Z][\\p{L}'’-]+(?:[ \\t]+(?:[A-Z][\\p{L}'’-]+|al|el|bin|van|de)){0,3}";
const companyName =
  "(?:[A-Z0-9](?:[\\p{L}0-9&'’-]|\\.(?=\\p{L}))*)(?:[ \\t]+(?:[A-Z0-9&](?:[\\p{L}0-9&'’-]|\\.(?=\\p{L}))*)){0,4}";
/** "I'm Looking for" and "This is Great" are not names. */
const notNames =
  /^(Looking|Interested|Writing|Reaching|Trying|The|A|An|Not|Based|Working|Building|Sorry|Great|Happy|Glad|Good|Sure|Excited|Just|Currently|Really|Very|Also|Still|Here|Your|Our|My|Hoping|Planning|Starting|Running|Using|Contacting|Asking|Thinking|Considering|Wondering|Curious|Ready|Available|Urgent|Important|About|Regarding|From|In|On|At|For|With|What|How|Why|When|Where|So|In|All|Too|It|We|You)\b/;

const arabicWord = "[\\u0621-\\u064A]+";
// JavaScript's \b does not know Arabic letters, so the end of a word is spelled out.
const wordEnd = "(?![\\u0621-\\u064A])";
/** Words that follow a name but are not part of it. A plain "و" can be: وليد, وائل. */
const notInName = `(?:(?:من|في|علي|عن|انا|احنا|مدير|مديرة|صاحب|صاحبة)${wordEnd}|و?(?:عايز|عاوز|محتاج|حابب|حابه|حابة|اريد|نريد|ارغب|عندي|عندنا|بدور|ابحث|بعمل|بشتغل|شغال)|و(?:انا|احنا|صاحب|مدير|شركت))`;
const namePart = `(?:(?:عبد|ابو|ام)\\s+)?${arabicWord}`;
const arabicName = `(?!${notInName}|(?:مهتم|طالب|كنت|مش|مسؤول|مسئول|اعمل|عايش|ساكن|بس|كمان|لسه))(?:(?:د|م|دكتور|دكتورة|مهندس|مهندسة)${wordEnd}\\.?\\s*)?${namePart}(?:\\s+(?!${notInName})${namePart})?`;

function findName(text: string) {
  const patterns = [
    new RegExp(`^\\s*(?:from|name)\\s*:\\s*"?(${latinName})`, "imu"),
    new RegExp(`(?:[Mm]y name is|[Mm]y name's)\\s+(${latinName})`, "u"),
    new RegExp(`(?:[Tt]his is|\\bI am|\\bI'm|\\bI’m)\\s+(${latinName})`, "u"),
    new RegExp(`(?:اسمي|معاك|معاكم|مع حضرتك|معك)\\s+(${arabicName})`),
    new RegExp(`(?:^|[\\s،,.:])انا\\s+(${arabicName})`),
    new RegExp(
      `(?:الاسم)\\s*:\\s*(${arabicWord}(?:[ \\t]+${arabicWord}){0,2})`,
    ),
    new RegExp(
      `(?:[Rr]egards|[Tt]hanks|[Tt]hank you|[Cc]heers|[Bb]est|[Ss]incerely)[,.!]?[ \\t]*\\r?\\n+[ \\t]*(${latinName})[ \\t]*(?:\\r?\\n|$)`,
      "u",
    ),
    new RegExp(
      `(?:[Rr]egards|[Tt]hanks|[Cc]heers|[Bb]est|[Ss]incerely),[ \\t]*(${latinName})\\s*$`,
      "u",
    ),
    new RegExp(
      `(?:شكرا|تحياتي|مع خالص التحية)[،,.]?[ \\t]*\\r?\\n+[ \\t]*(${arabicWord}(?:[ \\t]+${arabicWord}){0,2})[ \\t]*(?:\\r?\\n|$)`,
    ),
  ];
  for (const pattern of patterns) {
    const found = tidy(text.match(pattern)?.[1] ?? "");
    if (found.length >= 2 && !notNames.test(found)) return found;
  }
}

function findCompany(text: string) {
  const patterns = [
    /^\s*company\s*:\s*(.{2,80})$/im,
    /^\s*(?:ال)?شركة\s*:\s*(.{2,80})$/m,
    new RegExp(
      `(?:[Tt]his is|\\bI am|\\bI'm|\\bI’m|[Mm]y name is)\\s+${latinName}[, ]+(?:from|at|of|with)\\s+(${companyName})`,
      "u",
    ),
    new RegExp(
      `\\b(?:I|[Ww]e)\\s+(?:run|own|manage|work\\s+(?:at|for|with))\\s+(${companyName})`,
      "u",
    ),
    /\b(?:our company|my company|our agency|our studio|our clinic|our store),?\s+(?:is\s+|is called\s+)?((?:[A-Z0-9][\p{L}0-9&'’-]*)(?:[ \t]+[A-Z0-9&][\p{L}0-9&'’-]*){0,4})/u,
    /(?:^|\s)من شركة\s+([\u0621-\u064A]+(?:\s+(?!و|في(?![\u0621-\u064A])|عايز|عاوز|محتاج|نحتاج|نريد|بن)[\u0621-\u064A]+)?)/,
  ];
  for (const pattern of patterns) {
    const found = tidy(text.match(pattern)?.[1] ?? "");
    if (found.length >= 2) return found;
  }
}

/** The form's ranges are in dollars, so amounts in other money are left for the person to pick. */
function findBudget(text: string): Extracted["budget"] {
  const amounts: number[] = [];
  const amount = "(\\d[\\d,]*(?:\\.\\d+)?)\\s*(k\\b|ألف|الف)?";
  for (const pattern of [
    new RegExp(
      `(?:\\$|usd\\s*|us\\$)\\s*${amount}(?:\\s*(?:-|–|to)\\s*\\$?\\s*${amount})?`,
      "gi",
    ),
    new RegExp(`${amount}\\s*(?:\\$|usd\\b|dollars?\\b|دولار)`, "gi"),
  ])
    for (const match of text.matchAll(pattern))
      for (const at of [1, 3])
        if (match[at])
          amounts.push(
            Number(match[at].replace(/,/g, "")) * (match[at + 1] ? 1000 : 1),
          );
  if (!amounts.length) return undefined;
  const top = Math.max(...amounts);
  return top < 500
    ? "under-500"
    : top <= 2000
      ? "500-2000"
      : top <= 5000
        ? "2000-5000"
        : "5000-plus";
}

function findDeadline(text: string, today: Date) {
  const day = (year: number | undefined, month: number, date: number) => {
    let found = new Date(year ?? today.getFullYear(), month, date);
    if (found.getMonth() !== month) return undefined;
    // No year given means the next time that date comes.
    if (year === undefined && found < today)
      found = new Date(today.getFullYear() + 1, month, date);
    return found < today ? undefined : iso(found);
  };
  const month = (word: string) =>
    months.findIndex(
      ([en, ar]) => word.toLowerCase().startsWith(en) || word === ar,
    );
  let m = text.match(/\b(20\d\d)-(\d{1,2})-(\d{1,2})\b/);
  if (m) return day(+m[1], +m[2] - 1, +m[3]);
  m = text.match(
    new RegExp(
      `(?:\\bend of|(?:اخر|نهاية)(?: شهر)?)\\s+(${monthPattern})(?:\\s*,?\\s*(20\\d\\d))?`,
      "i",
    ),
  );
  if (m) {
    const at = month(m[1]);
    const last = (year: number) => new Date(year, at + 1, 0);
    const end = last(m[2] ? +m[2] : today.getFullYear());
    return end >= today
      ? iso(end)
      : m[2]
        ? undefined
        : iso(last(today.getFullYear() + 1));
  }
  m = text.match(
    new RegExp(
      `(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${monthPattern})(?:\\s*,?\\s*(20\\d\\d))?`,
      "i",
    ),
  );
  if (m) return day(m[3] ? +m[3] : undefined, month(m[2]), +m[1]);
  m = text.match(
    new RegExp(
      `\\b(${monthPattern})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:\\s*,?\\s*(20\\d\\d))?`,
      "i",
    ),
  );
  if (m) return day(m[3] ? +m[3] : undefined, month(m[1]), +m[2]);
  const numbers: Record<string, number> = {
    a: 1,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    six: 6,
    اسبوع: 7,
    اسبوعين: 14,
    شهر: 30,
    شهرين: 60,
  };
  const later = (days: number) => {
    const date = new Date(today);
    date.setDate(date.getDate() + days);
    return iso(date);
  };
  m =
    text.match(
      /\b(?:in|within|next)\s+(\d{1,3}|a|one|two|three|four|six)\s+(day|week|month)s?\b/i,
    ) ??
    text
      .replace(/\bnext (week|month)\b/i, "next a $1")
      .match(/\bnext (a) (week|month)\b/i);
  if (m)
    return later(
      (numbers[m[1].toLowerCase()] ?? +m[1]) *
        { day: 1, week: 7, month: 30 }[m[2].toLowerCase() as "day"],
    );
  m = text.match(
    /(?:خلال|بعد|في)\s+(\d{1,3})\s+(يوم|ايام|اسبوع|اسابيع|شهر|شهور|اشهر)/,
  );
  if (m)
    return later(
      +m[1] * (/يوم|ايام/.test(m[2]) ? 1 : /سب|ساب/.test(m[2]) ? 7 : 30),
    );
  m = text.match(/(?:خلال|بعد)\s+(اسبوعين|اسبوع|شهرين|شهر)/);
  if (m) return later(numbers[m[1]]);
}

/** The rules read a simplified copy (أ as ا, no vowel marks). Names go back to the original spelling. */
function asWritten(original: string, found?: string) {
  if (!found) return found;
  const letters = [...found].map((c) =>
    c === "ا"
      ? "[اأإآ]"
      : /\s/.test(c)
        ? "\\s+"
        : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  return (
    original
      .match(new RegExp(letters.join("[\\u064B-\\u0652\\u0640]*")))?.[0]
      .replace(/\s+/g, " ") ?? found
  );
}

export function extractEnquiry(
  message: string,
  services: string[],
  now = new Date(),
): Extracted {
  const enquiry = message.replace(/\r\n/g, "\n").trim().slice(0, 5000);
  const text = latinDigits(enquiry)
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا");
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const email = text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/)?.[0].toLowerCase();
  const phone = text
    .replace(/\b20\d\d-\d{1,2}-\d{1,2}\b/g, " ")
    // Without a country code, a longer number is an invoice or an account.
    .match(
      /(?<![\d$.,])(?:(?:\+|00)[\s(]*\d(?:[\s().-]{0,2}\d){8,13}|\(?\d(?:[\s().-]{0,2}\d){8,10})(?!\d)/,
    )?.[0];
  const site = text
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, " ")
    .match(
      /\bhttps?:\/\/[^\s<>()"'،]+|\bwww\.[^\s<>()"'،]+|(?<![\w.])[a-z0-9-]+\.(?:com|net|org|io|co|eg|shop|store|app)(?:\.[a-z]{2})?\b(?:\/[^\s<>()"'،]*)?/i,
    )?.[0]
    .replace(/[.,;:!?]+$/, "");
  const service = serviceWords.find(
    ([label, words]) => services.includes(label) && words.test(text),
  )?.[0];
  const found: Extracted = {
    enquiry,
    name: asWritten(enquiry, findName(text)),
    email,
    phone: phone && tidy(phone),
    company: asWritten(enquiry, findCompany(text)),
    website: site && (/^https?:/i.test(site) ? site : `https://${site}`),
    service,
    budget: findBudget(text),
    deadline: findDeadline(text, today),
  };
  for (const key of Object.keys(found) as (keyof Extracted)[])
    if (key !== "enquiry" && !found[key]) delete found[key];
  return found;
}
