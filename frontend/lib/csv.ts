import type { Lead } from "./types";

const columns: [string, (lead: Lead) => string | number][] = [
  ["Name", (x) => x.name],
  ["Email", (x) => x.email],
  ["Phone", (x) => x.phone],
  ["Company", (x) => x.company],
  ["Service", (x) => x.service],
  ["Budget", (x) => x.budget],
  ["Deadline", (x) => x.deadline],
  ["Score", (x) => x.score],
  ["Category", (x) => x.category],
  ["Status", (x) => x.status],
  ["Source", (x) => x.source],
  ["Received", (x) => x.created_at],
  ["Enquiry", (x) => x.enquiry],
];

/** Text from a visitor could start a formula in Excel, so those cells get a quote in front. */
function cell(value: string | number | null | undefined) {
  const text = String(value ?? "");
  const safe =
    typeof value !== "number" && /^(?:[\t\r]|\s*[=+\-@＝＋－＠])/.test(text)
      ? `'${text}`
      : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** The first character tells Excel the file is UTF-8, so Arabic names open correctly. */
export function leadsCsv(leads: Lead[]) {
  return `\uFEFF${[
    columns.map(([title]) => title).join(","),
    ...leads.map((lead) =>
      columns.map(([, read]) => cell(read(lead))).join(","),
    ),
  ].join("\r\n")}\r\n`;
}
