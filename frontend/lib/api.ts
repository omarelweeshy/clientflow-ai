let csrf = "";
export function setCsrf(value: string) {
  csrf = value;
}
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
const fields: Record<string, string> = {
  name: "Name",
  email: "Email",
  phone: "Phone",
  company: "Company",
  website: "Website",
  enquiry: "Project description",
  deadline: "Deadline",
  country: "Country",
  consent: "Permission to contact you",
  subject: "Subject",
  content: "Reply",
  booking_url: "Booking link",
  followup_days: "Follow-up days",
  supported_services: "Services",
  allowed_countries: "Countries",
};
/** Turns the API's answer into one sentence a person can act on. */
export function problem(detail: unknown) {
  if (typeof detail === "string" && detail) return detail;
  if (!Array.isArray(detail) || !detail.length)
    return "Something went wrong on the server. Please try again.";
  return detail
    .map(({ field, message }: { field: string; message: string }) => {
      const key = field.split(".").find((x) => x !== "body") ?? "";
      const name = fields[key] ?? key.replaceAll("_", " ");
      return `${name}: ${message.replace(/^Value error, /, "")}.`.replace(
        /\.\.$/,
        ".",
      );
    })
    .join(" ");
}
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  extra?: Record<string, string>,
): Promise<T> {
  if (process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
    const { demoApi } = await import("./demo-api");
    return demoApi<T>(path, method, body, extra);
  }
  const response = await fetch(`/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrf,
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  // A crash answers in plain text, not JSON.
  const value = await response.json().catch(() => null);
  if (!response.ok)
    throw new ApiError(
      response.status === 401 && path.startsWith("/admin")
        ? "Session expired. Please sign in again."
        : problem(value?.detail),
      response.status,
    );
  return value as T;
}
