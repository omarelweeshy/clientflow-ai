"use client";
import { useRef, useState, useEffect } from "react";
import Link from "next/link";
import { ArrowRight, Check, Workflow, LockKeyhole } from "lucide-react";
import { api } from "@/lib/api";
import { extractEnquiry, type Extracted } from "@/lib/extract";
const publicDemo = process.env.NEXT_PUBLIC_DEMO_MODE === "true";
const defaultServices = [
  "AI automation",
  "Workflow integration",
  "Dashboard development",
  "Document intelligence",
  "Custom internal tool",
  "Other",
];
const fieldNames: [keyof Extracted, string][] = [
  ["name", "name"],
  ["email", "email"],
  ["company", "company"],
  ["website", "website"],
  ["service", "service"],
  ["budget", "budget"],
  ["deadline", "deadline"],
  ["phone", "phone"],
];
export default function Intake() {
  const [services, setServices] = useState(defaultServices);
  useEffect(() => {
    api<{ services: string[] }>("/public/config")
      .then((data) => setServices(data.services))
      .catch(() => {});
  }, []);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [receipt, setReceipt] = useState("");
  const [pasted, setPasted] = useState(""),
    [filled, setFilled] = useState("");
  const form = useRef<HTMLFormElement>(null);
  function fill() {
    const found = extractEnquiry(pasted, services);
    const set = (name: string, value: string) => {
      const field = form.current?.elements.namedItem(name);
      if (
        field instanceof HTMLInputElement ||
        field instanceof HTMLSelectElement ||
        field instanceof HTMLTextAreaElement
      )
        field.value = value;
    };
    set("enquiry", found.enquiry);
    const names = fieldNames.filter(([key]) => found[key]);
    for (const [key] of names) set(key, String(found[key]));
    setFilled(
      names.length
        ? `Filled in: ${names.map(([, label]) => label).join(", ")}. Check it before you send.`
        : "Only the project description was filled in. Add the rest below.",
    );
  }
  const submission = useRef<{
    key: string;
    correlation: string;
    payload: string;
  } | null>(null);
  return (
    <main id="main" className="intake-page">
      <header className="public-header">
        <Link className="brand dark" href="/intake">
          <Workflow /> ClientFlow <span>AI</span>
        </Link>
        <Link href="/login">
          Workspace <ArrowRight size={16} />
        </Link>
      </header>
      <div className="intake-grid">
        <section className="intake-story">
          <h1>
            Tell us about
            <br /> <em>your project.</em>
          </h1>
          <p>
            {publicDemo
              ? "This is a demo, so use made-up details. Your enquiry appears in the demo workspace and nobody will contact you."
              : "Tell us what you want to build or improve. We will read it and reply."}
          </p>
          <div className="intake-steps">
            <div>
              <span>01</span>
              <p>
                <b>Send your enquiry</b>
                <small>Your goals, budget and deadline.</small>
              </p>
            </div>
            <div>
              <span>02</span>
              <p>
                <b>We read it</b>
                <small>What you need, and what is still missing.</small>
              </p>
            </div>
            <div>
              <span>03</span>
              <p>
                <b>We reply</b>
                <small>With questions, or a time to talk.</small>
              </p>
            </div>
          </div>
          <p className="privacy">
            <LockKeyhole size={16} />{" "}
            {publicDemo
              ? "Stored only in this browser. Reset the demo to delete it."
              : "Used only to answer your enquiry."}
          </p>
        </section>
        <section className="intake-card">
          {receipt ? (
            <div className="success-state">
              <span className="success-icon">
                <Check size={32} />
              </span>
              <h2>{publicDemo ? "Demo enquiry created" : "Thank you"}</h2>
              <p>
                {publicDemo
                  ? "Open the workspace to see its score and the draft reply. Nothing left your browser."
                  : "We received your enquiry and will reply soon."}
              </p>
              <small>Reference: {receipt}</small>
              {publicDemo && (
                <Link className="button primary" href="/dashboard/pipeline">
                  Open demo enquiry <ArrowRight size={16} />
                </Link>
              )}
              <button
                className="button"
                onClick={() => {
                  setReceipt("");
                  submission.current = null;
                }}
              >
                Start another enquiry
              </button>
            </div>
          ) : (
            <form
              ref={form}
              onSubmit={async (e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const payload = {
                  name: data.get("name"),
                  email: data.get("email"),
                  company: data.get("company"),
                  website: data.get("website"),
                  service: data.get("service"),
                  enquiry: data.get("enquiry"),
                  budget: data.get("budget"),
                  deadline: data.get("deadline"),
                  contact_method: data.get("contact_method"),
                  phone: data.get("phone"),
                  country: data.get("country"),
                  consent: data.get("consent") === "on",
                  honeypot: data.get("honeypot"),
                };
                const encoded = JSON.stringify(payload);
                if (
                  !submission.current ||
                  submission.current.payload !== encoded
                )
                  submission.current = {
                    key: crypto.randomUUID(),
                    correlation: crypto.randomUUID(),
                    payload: encoded,
                  };
                setBusy(true);
                setError("");
                try {
                  const result = await api<{ correlation_id: string }>(
                    "/public/intake",
                    "POST",
                    payload,
                    {
                      "Idempotency-Key": submission.current.key,
                      "X-Correlation-ID": submission.current.correlation,
                    },
                  );
                  setReceipt(result.correlation_id);
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <div className="section-heading">
                <div>
                  <h2>Your details</h2>
                  <p className="muted">It takes about 3 minutes.</p>
                </div>
              </div>
              <details className="paste-box">
                <summary>Have an email or chat message? Paste it</summary>
                <label>
                  Message, in English or Arabic
                  <textarea
                    rows={5}
                    dir="auto"
                    maxLength={5000}
                    value={pasted}
                    onChange={(e) => setPasted(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="button"
                  disabled={!pasted.trim()}
                  onClick={fill}
                >
                  Fill the form
                </button>
                <p className="form-note" role="status">
                  {filled}
                </p>
              </details>
              <div className="form-grid">
                <label>
                  Full name <span>*</span>
                  <input
                    name="name"
                    autoComplete="name"
                    placeholder="Your name"
                    minLength={2}
                    maxLength={120}
                    required
                  />
                </label>
                <label>
                  Email <span>*</span>
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@company.com"
                    required
                  />
                </label>
                <label>
                  Company
                  <input
                    name="company"
                    autoComplete="organization"
                    placeholder="Company or organization"
                    maxLength={160}
                  />
                </label>
                <label>
                  Website
                  <input
                    name="website"
                    type="url"
                    placeholder="https://"
                    maxLength={500}
                  />
                </label>
                <label>
                  Country
                  <input
                    name="country"
                    autoComplete="country-name"
                    placeholder="Where you are based"
                    maxLength={80}
                  />
                </label>
                <label>
                  What can we help with? <span>*</span>
                  <select name="service" required>
                    <option value="">Select a service</option>
                    {services.map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </label>
                <label className="span-2">
                  Describe your project <span>*</span>
                  <textarea
                    name="enquiry"
                    dir="auto"
                    rows={5}
                    placeholder="What do you want to achieve?"
                    minLength={20}
                    maxLength={5000}
                    required
                  />
                </label>
                <label>
                  Budget range
                  <select name="budget">
                    <option value="unspecified">Not sure yet</option>
                    <option value="under-500">Under $500</option>
                    <option value="500-2000">$500 – $2,000</option>
                    <option value="2000-5000">$2,000 – $5,000</option>
                    <option value="5000-plus">$5,000+</option>
                  </select>
                </label>
                <label>
                  Desired deadline
                  <input name="deadline" type="date" />
                </label>
                <label>
                  Preferred contact
                  <select name="contact_method">
                    <option value="email">Email</option>
                    <option value="phone">Phone</option>
                  </select>
                </label>
                <label>
                  Phone
                  <input
                    name="phone"
                    type="tel"
                    autoComplete="tel"
                    maxLength={40}
                    placeholder="For a call"
                  />
                </label>
              </div>
              <div className="honeypot" aria-hidden="true">
                <label>
                  Leave empty
                  <input name="honeypot" tabIndex={-1} autoComplete="off" />
                </label>
              </div>
              <label className="check-label">
                <input name="consent" type="checkbox" required />{" "}
                <span>
                  You may contact me about this enquiry. I can opt out at any
                  time.
                </span>
              </label>
              {error && (
                <p className="alert error" role="alert">
                  {error}
                </p>
              )}
              <button className="button primary full" disabled={busy}>
                {busy ? "Sending…" : "Send enquiry"}
                <ArrowRight size={18} />
              </button>
              <p className="form-note">You can stop follow-ups at any time.</p>
            </form>
          )}
        </section>
      </div>
      <footer className="public-footer">
        ClientFlow AI · Independent project
      </footer>
    </main>
  );
}
