"use client";
import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { leadsCsv } from "@/lib/csv";
import { filterLeads } from "@/lib/filter";
import {
  Activity,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  CalendarDays,
  Check,
  CheckCheck,
  ChevronRight,
  CircleHelp,
  ClipboardCheck,
  Clock3,
  Download,
  ExternalLink,
  Filter,
  GitBranch,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  MoreHorizontal,
  Play,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Users,
  Workflow,
  X,
  AlertTriangle,
  Pause,
} from "lucide-react";
import { api, ApiError, setCsrf } from "@/lib/api";
import { BUDGETS, stopReason } from "@/lib/rules";
import type {
  Lead,
  Detail,
  Message,
  Overview,
  Run,
  Settings,
  Rules,
} from "@/lib/types";

const nav = [
  { path: "", name: "Overview", icon: LayoutDashboard },
  { path: "pipeline", name: "Lead pipeline", icon: Users },
  { path: "approvals", name: "Approval queue", icon: ClipboardCheck },
  { path: "runs", name: "Automation runs", icon: GitBranch },
  { path: "settings", name: "Settings", icon: Settings2 },
];
const publicDemo = process.env.NEXT_PUBLIC_DEMO_MODE === "true";
const statuses = [
  "NEW",
  "PROCESSING",
  "NEEDS_REVIEW",
  "QUALIFIED",
  "NURTURE",
  "DISQUALIFIED",
  "CONTACTED",
  "BOOKED",
  "WON",
  "LOST",
];
function human(value: string) {
  return value
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/^\w/, (x) => x.toUpperCase())
    .replace(/\b(crm|llm|ai)\b/gi, (x) => x.toUpperCase())
    .replace(/\bfollowup/i, "Follow-up")
    .replace(/ configured$/, "");
}
function date(value: string) {
  return new Date(
    value.endsWith("Z") || /[+-]\d\d:\d\d$/.test(value) ? value : value + "Z",
  ).toLocaleDateString("en", { month: "short", day: "numeric" });
}
function time(value: string) {
  return new Date(
    value.endsWith("Z") || /[+-]\d\d:\d\d$/.test(value) ? value : value + "Z",
  ).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" });
}
function Badge({ value }: { value: string }) {
  const tone = [
    "high",
    "QUALIFIED",
    "success",
    "synced",
    "approved",
    "sent",
    "WON",
  ].includes(value)
    ? "green"
    : ["failed", "DISQUALIFIED", "unknown"].includes(value)
      ? "red"
      : [
            "manual review",
            "NEEDS_REVIEW",
            "pending",
            "pending_approval",
          ].includes(value)
        ? "amber"
        : "neutral";
  return (
    <span className={`badge ${tone}`}>
      <i />
      {human(value)}
    </span>
  );
}
function Empty({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="empty">
      <CheckCheck size={30} />
      <p className="empty-title">
        <b>{title}</b>
      </p>
      <p>{detail}</p>
    </div>
  );
}

export default function Dashboard({ view }: { view: string[] }) {
  const section = view[0] || "",
    leadId = view[0] === "leads" ? view[1] : undefined;
  const router = useRouter();
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [mobile, setMobile] = useState(false);
  const [leads, setLeads] = useState<Lead[]>([]),
    [overview, setOverview] = useState<Overview | null>(null),
    [runs, setRuns] = useState<Run[]>([]),
    [drafts, setDrafts] = useState<Message[]>([]),
    [detail, setDetail] = useState<Detail | null>(null),
    [settings, setSettings] = useState<Settings | null>(null);
  const [search, setSearch] = useState(""),
    [status, setStatus] = useState("all"),
    [category, setCategory] = useState("all"),
    [source, setSource] = useState("all"),
    [failuresOnly, setFailuresOnly] = useState(false);
  const load = useCallback(async () => {
    try {
      const [ls, ov, rs, ds] = await Promise.all([
        api<Lead[]>("/admin/leads"),
        api<Overview>("/admin/overview"),
        api<Run[]>("/admin/runs"),
        api<Message[]>("/admin/messages"),
      ]);
      setLeads(ls);
      setOverview(ov);
      setRuns(rs);
      setDrafts(ds);
      if (leadId) setDetail(await api<Detail>(`/admin/leads/${leadId}`));
      if (section === "settings")
        setSettings(await api<Settings>("/admin/settings"));
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof ApiError && e.status === 401) router.replace("/login");
    } finally {
      setLoading(false);
    }
  }, [leadId, section, router]);
  useEffect(() => {
    api<{ csrf: string }>("/auth/session")
      .then(async (data) => {
        setCsrf(data.csrf);
        await load();
      })
      .catch((e) => {
        // Only a missing session needs the sign-in page. A server that is down does not.
        if (e instanceof ApiError && e.status !== 401) {
          setError(e.message);
          setLoading(false);
        } else router.replace("/login");
      });
  }, [load, router]);
  useEffect(() => {
    if (!mobile) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setMobile(false);
    addEventListener("keydown", close);
    return () => removeEventListener("keydown", close);
  }, [mobile]);
  async function action(
    path: string,
    method = "POST",
    body?: unknown,
    success = "Change saved.",
  ) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(path, method, body);
      await load();
      setNotice(success);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const failedLeadIds = new Set(
    runs
      .filter((x) => x.status === "failed" && x.retry_state !== "resolved")
      .map((x) => x.lead_id),
  );
  const pending = drafts.filter((x) => x.approval === "pending").length;
  const filtered = filterLeads(
    leads,
    { search, status, category, source, failuresOnly },
    failedLeadIds,
  );
  const title = leadId
    ? "Lead workspace"
    : nav.find((x) => x.path === section)?.name || "Overview";
  return (
    <div className="workspace">
      <aside className={`sidebar ${mobile ? "open" : ""}`}>
        <Link href="/dashboard" className="brand">
          <Workflow size={26} /> ClientFlow <span>AI</span>
        </Link>
        <div className="workspace-label">
          <span className="workspace-avatar">O</span>
          <div>
            {publicDemo ? "Demo workspace" : "Omar’s workspace"}
            <small>Freelance work</small>
          </div>
          <MoreHorizontal size={16} />
        </div>
        <p className="nav-caption">WORKSPACE</p>
        <nav>
          {nav.map((item) => (
            <Link
              key={item.path}
              href={`/dashboard${item.path ? "/" + item.path : ""}`}
              onClick={() => setMobile(false)}
              className={
                section === item.path || (leadId && item.path === "pipeline")
                  ? "active"
                  : ""
              }
            >
              <item.icon size={18} />
              {item.name}
              {item.path === "approvals" && !!pending && (
                <span className="nav-count">{pending}</span>
              )}
            </Link>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="control-note">
            <ShieldCheck size={19} />
            <b>You decide</b>
            <p>
              {overview?.automatic_first_reply
                ? "First replies to high scores go out on their own. The rest needs your approval."
                : "Nothing is sent without your approval."}
            </p>
            <span>
              <i />{" "}
              {overview?.automatic_first_reply
                ? "Automatic first reply is on"
                : "You approve every message"}
            </span>
          </div>
          <Link href="/intake" target="_blank">
            <ExternalLink size={17} />
            Enquiry form
          </Link>
          <button
            onClick={() =>
              void api("/auth/logout", "POST")
                .then(() => router.replace("/login"))
                .catch((e: Error) => setError(e.message))
            }
          >
            <LogOut size={17} />
            {publicDemo ? "Demo welcome" : "Sign out"}
          </button>
          <div className="profile">
            <span>OE</span>
            <div>
              {publicDemo ? "Visitor" : "Omar"}
              <small>{publicDemo ? "Demo operator" : "Administrator"}</small>
            </div>
            <span className="online-dot" />
          </div>
        </div>
      </aside>
      {mobile && (
        <button
          className="scrim"
          aria-label="Close navigation"
          onClick={() => setMobile(false)}
        />
      )}
      <div className="main-area">
        <header className="topbar">
          <div>
            <button
              className="icon-button mobile-menu"
              aria-label="Open navigation"
              aria-expanded={mobile}
              onClick={() => setMobile(true)}
            >
              <Menu />
            </button>
            <span className="breadcrumb">
              Workspace <ChevronRight size={14} />
            </span>
            <b>{title}</b>
          </div>
          <div>
            <span className={`live-pill ${overview || loading ? "" : "off"}`}>
              <i />{" "}
              {overview
                ? publicDemo
                  ? "Browser simulation"
                  : "API connected"
                : loading
                  ? "Connecting"
                  : "API unavailable"}
            </span>
            <button
              className="icon-button"
              aria-label="Open failures"
              onClick={() => router.push("/dashboard/runs")}
            >
              <Bell size={19} />
              {!!overview?.failed_runs && <i className="notification-dot" />}
            </button>
            <span className="top-avatar">OE</span>
          </div>
        </header>
        <main id="main">
          <div className="page-heading">
            <div>
              <h1>
                {leadId
                  ? detail?.lead.name || "Lead workspace"
                  : section === ""
                    ? "Overview"
                    : title}
              </h1>
              <p className="muted">
                {leadId
                  ? detail
                    ? `${detail.lead.company || "No company given"} · ${detail.lead.service}`
                    : loading
                      ? "Loading…"
                      : "This lead could not be opened."
                  : section === ""
                    ? "Your enquiries at a glance."
                    : section === "pipeline"
                      ? "All enquiries, with their score and stage."
                      : section === "approvals"
                        ? "Read, edit and approve drafts before they go out."
                        : section === "runs"
                          ? "See what ran, and retry what failed."
                          : "Change how leads are scored and followed up."}
              </p>
            </div>
            <div className="heading-actions">
              <button
                className="button"
                disabled={busy || loading}
                onClick={() => {
                  setError("");
                  void load();
                }}
              >
                <RefreshCw size={16} />
                Refresh
              </button>
              <Link className="button primary" href="/intake" target="_blank">
                Enquiry form <ArrowUpRight size={16} />
              </Link>
            </div>
          </div>
          {error && (
            <div className="alert error" role="alert">
              <AlertTriangle size={18} />
              {error}
              <button aria-label="Dismiss error" onClick={() => setError("")}>
                <X size={16} />
              </button>
            </div>
          )}
          {notice && (
            <div className="alert success" role="status">
              <Check size={18} />
              {notice}
              <button
                aria-label="Dismiss notification"
                onClick={() => setNotice("")}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {loading ? (
            <div className="loading">
              <span />
              Loading…
            </div>
          ) : (
            <>
              {section === "" && overview && (
                <>
                  <div className="metrics">
                    {[
                      {
                        label: "Total enquiries",
                        value: overview.total,
                        sub: `${overview.new} new`,
                        icon: ArrowDownLeft,
                        tone: "blue",
                      },
                      {
                        label: "Qualified leads",
                        value: overview.qualified,
                        sub: "High score",
                        icon: Sparkles,
                        tone: "green",
                      },
                      {
                        label: "Needs your review",
                        value: overview.review,
                        sub: `${overview.approval_pending} drafts to approve`,
                        icon: ClipboardCheck,
                        tone: "amber",
                      },
                      {
                        label: "Calls booked",
                        value: overview.bookings,
                        sub: `${overview.conversion}% won`,
                        icon: CalendarDays,
                        tone: "purple",
                      },
                    ].map((x) => (
                      <section className="metric-card" key={x.label}>
                        <div>
                          <span>{x.label}</span>
                          <x.icon className={x.tone} size={20} />
                        </div>
                        <b>{x.value.toString().padStart(2, "0")}</b>
                        <small>{x.sub}</small>
                      </section>
                    ))}
                  </div>
                  <section className="flow-strip">
                    <div className="flow-title">
                      <Workflow size={20} />
                      <div>
                        <b>How it works</b>
                        <small>From enquiry to follow-up.</small>
                      </div>
                    </div>
                    <div className="flow-steps">
                      {[
                        "Capture",
                        "Extract",
                        "Qualify",
                        "Approve",
                        "Deliver",
                        "Follow up",
                      ].map((x, i) => (
                        <div key={x}>
                          <span className={i === 3 ? "approval-step" : ""}>
                            {i === 3 ? (
                              <ShieldCheck size={14} />
                            ) : (
                              <Check size={14} />
                            )}
                          </span>
                          {x}
                          {i < 5 && <ChevronRight size={13} />}
                        </div>
                      ))}
                    </div>
                    <Link
                      href="/dashboard/runs"
                      aria-label="See automation runs"
                    >
                      <ArrowUpRight size={20} />
                    </Link>
                  </section>
                  <div className="overview-grid">
                    <section className="panel">
                      <div className="section-heading">
                        <div>
                          <h2>Recent enquiries</h2>
                        </div>
                        <Link className="text-link" href="/dashboard/pipeline">
                          View all <ArrowRight size={15} />
                        </Link>
                      </div>
                      <LeadTable
                        leads={leads.slice(0, 5)}
                        failedIds={failedLeadIds}
                      />
                    </section>
                    <section className="panel attention-panel">
                      <div className="section-heading">
                        <div>
                          <h2>To do</h2>
                        </div>
                        <span className="soft-icon">
                          <Activity size={20} />
                        </span>
                      </div>
                      <Link
                        href="/dashboard/approvals"
                        className="attention-item"
                      >
                        <span className="attention-icon amber">
                          <ClipboardCheck size={19} />
                        </span>
                        <div>
                          <b>{overview.approval_pending} drafts to review</b>
                          <small>Edit, approve or reject</small>
                        </div>
                        <ChevronRight size={17} />
                      </Link>
                      <Link href="/dashboard/runs" className="attention-item">
                        <span className="attention-icon red">
                          <AlertTriangle size={19} />
                        </span>
                        <div>
                          <b>{overview.failed_runs} failed runs</b>
                          <small>The enquiries are safe</small>
                        </div>
                        <ChevronRight size={17} />
                      </Link>
                      <div className="mini-pipeline">
                        <span>LEADS</span>
                        {[
                          [
                            "Qualified",
                            leads.filter((x) => x.category === "high").length,
                            "green",
                          ],
                          ["In review", overview.review, "amber"],
                          [
                            "Other stages",
                            leads.filter(
                              (x) =>
                                x.category !== "high" &&
                                x.status !== "NEEDS_REVIEW",
                            ).length,
                            "blue",
                          ],
                        ].map(([label, value, color]) => (
                          <div key={String(label)}>
                            <p>
                              {label}
                              <b>{value}</b>
                            </p>
                            <div className="bar-track">
                              <i
                                className={String(color)}
                                style={{
                                  width: `${(Number(value) / Math.max(1, leads.length)) * 100}%`,
                                }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="runtime">
                        <span>
                          <i />
                          Average run{" "}
                          <b>{overview.average_processing_seconds}s</b>
                        </span>
                        <span>
                          AI cost{" "}
                          <b>
                            {overview.estimated_ai_cost === null
                              ? "Unavailable"
                              : `$${overview.estimated_ai_cost.toFixed(2)}`}
                          </b>
                        </span>
                      </div>
                    </section>
                  </div>
                  <section className="panel activity-panel">
                    <div className="section-heading">
                      <div>
                        <h2>Recent activity</h2>
                      </div>
                      <Link href="/dashboard/runs" className="text-link">
                        All runs <ArrowRight size={15} />
                      </Link>
                    </div>
                    <div className="run-summary">
                      {runs.slice(0, 4).map((run) => (
                        <Link
                          href={`/dashboard/leads/${run.lead_id}`}
                          key={run.id}
                        >
                          <span
                            className={`activity-symbol ${run.status === "failed" ? "red" : "green"}`}
                          >
                            {run.status === "failed" ? (
                              <AlertTriangle size={17} />
                            ) : (
                              <Check size={17} />
                            )}
                          </span>
                          <div>
                            <b>{human(run.workflow)}</b>
                            <small>
                              {run.status === "failed" ? run.error : "Finished"}
                            </small>
                          </div>
                          <Badge value={run.status} />
                          <small>{time(run.started_at)}</small>
                        </Link>
                      ))}
                    </div>
                  </section>
                </>
              )}
              {section === "pipeline" && (
                <section className="panel">
                  <div className="filterbar">
                    <div className="search">
                      <Search size={17} />
                      <input
                        aria-label="Search leads"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search by name, company or service"
                      />
                    </div>
                    <Filter size={17} />
                    <select
                      aria-label="Pipeline status"
                      value={status}
                      onChange={(e) => setStatus(e.target.value)}
                    >
                      <option value="all">All statuses</option>
                      {statuses.map((x) => (
                        <option key={x} value={x}>
                          {human(x)}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Qualification category"
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                    >
                      <option value="all">All scores</option>
                      {["high", "medium", "low", "manual review"].map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                    <select
                      aria-label="Source filter"
                      value={source}
                      onChange={(e) => setSource(e.target.value)}
                    >
                      <option value="all">All sources</option>
                      {[...new Set(leads.map((x) => x.source))].map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                    <label className="check-label compact">
                      <input
                        type="checkbox"
                        checked={failuresOnly}
                        onChange={(e) => setFailuresOnly(e.target.checked)}
                      />
                      Failures
                    </label>
                  </div>
                  <div className="table-caption">
                    {filtered.length} {filtered.length === 1 ? "lead" : "leads"}
                    <button
                      className="button small"
                      disabled={!filtered.length}
                      onClick={() => downloadLeads(filtered)}
                    >
                      <Download size={15} />
                      Download CSV
                    </button>
                  </div>
                  <LeadTable leads={filtered} failedIds={failedLeadIds} />
                </section>
              )}
              {leadId &&
                (detail ? (
                  <LeadWorkspace detail={detail} busy={busy} action={action} />
                ) : (
                  <section className="panel">
                    <Empty
                      title="No lead here"
                      detail="It may have been removed, or the link is wrong."
                    />
                    <Link href="/dashboard/pipeline" className="text-link">
                      ← Back to pipeline
                    </Link>
                  </section>
                ))}
              {section === "approvals" && (
                <>
                  <div className="approval-banner">
                    <ShieldCheck size={23} />
                    <div>
                      <b>Check each draft before it goes out.</b>
                      <p>If you edit an approved draft, approve it again.</p>
                    </div>
                    <span className="badge green">{pending} pending</span>
                  </div>
                  {drafts.length ? (
                    <div className="approval-grid">
                      {drafts.map((msg) => (
                        <section className="panel" key={msg.id}>
                          <div className="section-heading">
                            <div>
                              <h2>{msg.lead?.name}</h2>
                              <p className="muted">
                                {[msg.lead?.company, msg.lead?.service]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            </div>
                            <Badge value={msg.lead?.category || "pending"} />
                          </div>
                          <p className="draft-context" dir="auto">
                            {msg.lead?.enquiry}
                          </p>
                          <MessageEditor
                            key={`${msg.id}-${msg.revisions.length}-${msg.approval}-${msg.state}`}
                            message={msg}
                            to={msg.lead?.email}
                            busy={busy}
                            action={action}
                          />
                          <Link
                            className="text-link"
                            href={`/dashboard/leads/${msg.lead_id}`}
                          >
                            View lead <ArrowRight size={15} />
                          </Link>
                        </section>
                      ))}
                    </div>
                  ) : (
                    <section className="panel">
                      <Empty
                        title="Nothing to approve"
                        detail="New drafts will appear here."
                      />
                    </section>
                  )}
                </>
              )}
              {section === "runs" && (
                <section className="panel">
                  <div className="section-heading">
                    <div>
                      <h2>All runs</h2>
                      <p className="muted">Failed runs can be retried.</p>
                    </div>
                    <label className="check-label compact">
                      <input
                        type="checkbox"
                        checked={failuresOnly}
                        onChange={(e) => setFailuresOnly(e.target.checked)}
                      />
                      Show failed only
                    </label>
                  </div>
                  <div className="table-scroll">
                    <table className="runs-table">
                      <thead>
                        <tr>
                          <th>Workflow</th>
                          <th>Started</th>
                          <th>Attempt</th>
                          <th>Status</th>
                          <th>Retry</th>
                          <th>
                            <span className="sr-only">Action</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {runs
                          .filter(
                            (x) =>
                              !failuresOnly ||
                              (x.status === "failed" &&
                                x.retry_state !== "resolved"),
                          )
                          .map((run) => (
                            <tr key={run.id}>
                              <td>
                                <Link href={`/dashboard/leads/${run.lead_id}`}>
                                  <b>{human(run.workflow)}</b>
                                </Link>
                                <small className="mono">
                                  {run.correlation_id.slice(0, 18)}…
                                </small>
                                {run.error && (
                                  <p className="run-error">{run.error}</p>
                                )}
                              </td>
                              <td>
                                {date(run.started_at)}
                                <small>{time(run.started_at)}</small>
                              </td>
                              <td className="attempt-cell">{run.attempts}</td>
                              <td className="stage-cell">
                                <Badge value={run.status} />
                              </td>
                              <td className="retry-state">
                                {human(run.retry_state)}
                              </td>
                              <td className="retry-cell">
                                {run.status === "failed" &&
                                  run.retry_state !== "resolved" && (
                                    <button
                                      disabled={busy}
                                      className="button small"
                                      onClick={() =>
                                        void action(
                                          `/admin/runs/${run.id}/retry`,
                                          "POST",
                                          undefined,
                                          "Retried. The new run is in the list.",
                                        )
                                      }
                                    >
                                      <RefreshCw size={14} />
                                      Retry
                                    </button>
                                  )}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                  {!runs.length && (
                    <Empty
                      title="No runs yet"
                      detail="Runs appear here after the first enquiry."
                    />
                  )}
                </section>
              )}
              {section === "settings" && settings && (
                <SettingsEditor
                  settings={settings}
                  busy={busy}
                  action={action}
                />
              )}
            </>
          )}
          <footer className="workspace-footer">
            <span>
              <Workflow size={14} /> ClientFlow AI
            </span>
            <span>Independent project</span>
            <Link href="/intake">
              <CircleHelp size={14} />
              Enquiry form
            </Link>
          </footer>
        </main>
      </div>
    </div>
  );
}

function downloadLeads(leads: Lead[]) {
  const url = URL.createObjectURL(
    new Blob([leadsCsv(leads)], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `leads-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  // Some browsers start the download a moment later.
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function LeadTable({
  leads,
  failedIds,
}: {
  leads: Lead[];
  failedIds: Set<string>;
}) {
  return (
    <div className="table-scroll">
      <table className="lead-table">
        <thead>
          <tr>
            <th>Prospect</th>
            <th>Project</th>
            <th>Score</th>
            <th>Stage</th>
            <th>Received</th>
            <th>
              <span className="sr-only">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {leads.map((lead, i) => (
            <tr key={lead.id}>
              <td>
                <Link href={`/dashboard/leads/${lead.id}`} className="prospect">
                  <span className={`avatar avatar-${i % 4}`}>
                    {lead.name
                      .split(/\s+/)
                      .map((x) => [...x][0])
                      .slice(0, 2)
                      .join("")}
                  </span>
                  <span>
                    <b>{lead.name}</b>
                    <small>{lead.company || lead.email}</small>
                  </span>
                </Link>
              </td>
              <td className="project-cell">
                <b className="service-name">{lead.service}</b>
                <small>
                  {lead.source}
                  {failedIds.has(lead.id) && (
                    <span className="failure-label"> · Failed</span>
                  )}
                </small>
              </td>
              <td className="score-cell">
                <span
                  className={`score-number ${lead.score >= 70 ? "green" : lead.score < 40 ? "muted" : "amber"}`}
                >
                  {lead.score}
                  <small>/100</small>
                </span>
              </td>
              <td className="stage-cell">
                <Badge value={lead.status} />
              </td>
              <td className="date-cell">{date(lead.created_at)}</td>
              <td className="open-cell">
                <Link
                  className="icon-button"
                  aria-label={`Open ${lead.name}`}
                  href={`/dashboard/leads/${lead.id}`}
                >
                  <ArrowUpRight size={17} />
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!leads.length && (
        <Empty
          title="No enquiries here yet."
          detail="Share the enquiry form or change your filters."
        />
      )}
    </div>
  );
}

type Action = (
  path: string,
  method?: string,
  body?: unknown,
  success?: string,
) => Promise<void>;
/** Why the reply cannot go out, next to the reply itself. */
const blocked: Record<string, string> = {
  opted_out: "They opted out, so nothing can be sent.",
  replied: "They replied, so answer them from your own email.",
  paused: "Paused. Untick the pause to send this.",
  booked: "The call is booked, so this will not be sent.",
  won: "This lead is won, so this will not be sent.",
  lost: "This lead is closed, so this will not be sent.",
  disqualified: "This lead is disqualified, so this will not be sent.",
};
function LeadWorkspace({
  detail,
  busy,
  action,
}: {
  detail: Detail;
  busy: boolean;
  action: Action;
}) {
  const lead = detail.lead;
  const [pendingFlags, setPendingFlags] = useState<Record<string, boolean>>({});
  return (
    <>
      <div className="lead-topline">
        <Link href="/dashboard/pipeline" className="text-link">
          ← Back to pipeline
        </Link>
        <Badge value={lead.status} />
        <Badge value={lead.category} />
      </div>
      <div className="detail-grid">
        <div className="detail-primary">
          <section className="panel">
            <div className="section-heading">
              <div>
                <h2>Enquiry</h2>
              </div>
              <span className="soft-icon">
                <ArrowDownLeft size={20} />
              </span>
            </div>
            <p className="original-enquiry" dir="auto">
              {lead.enquiry}
            </p>
            <div className="lead-facts">
              <div>
                <small>Email</small>
                <b>{lead.email}</b>
              </div>
              <div>
                <small>
                  Phone{lead.contact_method === "phone" && " (prefers a call)"}
                </small>
                <b>
                  {lead.phone ? (
                    <a href={`tel:${lead.phone}`} dir="ltr">
                      {lead.phone}
                    </a>
                  ) : (
                    "Not given"
                  )}
                </b>
              </div>
              <div>
                <small>Website</small>
                <b>
                  {/^https?:/i.test(lead.website) ? (
                    <a
                      href={lead.website}
                      target="_blank"
                      rel="noreferrer nofollow"
                    >
                      {lead.website.replace(/^https?:\/\/(www\.)?/i, "")}
                    </a>
                  ) : (
                    "Not given"
                  )}
                </b>
              </div>
              <div>
                <small>Country</small>
                <b>{lead.country || "Not given"}</b>
              </div>
              <div>
                <small>Budget</small>
                <b>{BUDGETS[lead.budget] ?? lead.budget}</b>
              </div>
              <div>
                <small>Deadline</small>
                <b>{lead.deadline || "Not given"}</b>
              </div>
              <div>
                <small>Owner</small>
                <b>{lead.owner}</b>
              </div>
            </div>
            {lead.probable_duplicate && (
              <p className="alert warning">
                Possible duplicate.{" "}
                <Link href={`/dashboard/leads/${lead.probable_duplicate}`}>
                  See the earlier enquiry ↗
                </Link>
              </p>
            )}
          </section>
          <section className="panel">
            <div className="section-heading">
              <div>
                <h2>Reply</h2>
              </div>
              <Send size={20} />
            </div>
            {detail.messages.length ? (
              detail.messages.map((msg) => (
                <MessageEditor
                  key={`${msg.id}-${msg.revisions.length}-${msg.approval}-${msg.state}`}
                  message={msg}
                  to={lead.email}
                  blocked={blocked[stopReason(lead) ?? ""]}
                  busy={busy}
                  action={action}
                />
              ))
            ) : (
              <Empty
                title="No draft yet"
                detail="Retry processing to create one."
              />
            )}
          </section>
          <section className="panel timeline-panel">
            <div className="section-heading">
              <div>
                <h2>Timeline</h2>
              </div>
              <span className="badge neutral">
                {detail.events.length} events
              </span>
            </div>
            <div className="timeline">
              {detail.events.map((event) => (
                <div className="timeline-item" key={event.id}>
                  <div
                    className={`timeline-dot ${event.kind.includes("failed") ? "failed" : event.kind.includes("approved") ? "approval" : ""}`}
                  >
                    {event.kind.includes("failed") ? (
                      <AlertTriangle size={14} />
                    ) : event.kind.includes("approved") ? (
                      <ShieldCheck size={14} />
                    ) : (
                      <Check size={14} />
                    )}
                  </div>
                  <div>
                    <div className="timeline-title">
                      <b>{human(event.kind)}</b>
                      <time>
                        {date(event.created_at)} · {time(event.created_at)}
                      </time>
                    </div>
                    <p>
                      {Object.entries(event.detail)
                        // Internal IDs mean nothing to a reader.
                        .filter(
                          ([k]) => k !== "simulated" && !k.endsWith("_id"),
                        )
                        .map(
                          ([k, v]) =>
                            `${human(k)}: ${typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "object" ? JSON.stringify(v) : String(v)}`,
                        )
                        .join(" · ") || "Saved."}
                    </p>
                    <span className="timeline-actor">{human(event.actor)}</span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
        <div className="detail-secondary">
          <section className="panel qualification">
            <h2>Score</h2>
            <div className="score-display">
              <b>
                {lead.score}
                <span>/100</span>
              </b>
              <Badge value={lead.category} />
            </div>
            <p className="muted">Scored by your rules, not by AI.</p>
            {lead.scoring.map((rule) => (
              <div className="rule-result" key={rule.rule}>
                <div>
                  <b>{rule.rule}</b>
                  <span>
                    {rule.points < 0
                      ? rule.points
                      : `${rule.points}/${rule.weight}`}
                  </span>
                </div>
                <div className="bar-track">
                  <i
                    style={{
                      width: `${(Math.max(0, rule.points) / Math.max(1, rule.weight)) * 100}%`,
                    }}
                  />
                </div>
                {rule.reason && (
                  <small>
                    <bdi>{rule.reason}</bdi>
                  </small>
                )}
              </div>
            ))}
            {lead.review_reasons.map((x) => (
              <p className="review-reason" key={x}>
                <AlertTriangle size={14} />
                {x}
              </p>
            ))}
            <div className="next-action">
              <Sparkles size={17} />
              <div>
                <b>Recommended next step</b>
                <p>
                  {lead.status === "DISQUALIFIED"
                    ? "Looks like spam. Check before you reply."
                    : lead.missing.length
                      ? "Ask for the missing details."
                      : "Review the draft."}
                </p>
              </div>
            </div>
          </section>
          <section className="panel">
            <h2>Details</h2>
            <p className="extracted-summary" dir="auto">
              {lead.requirements.summary || "Not processed yet."}
            </p>
            <h3>What they need</h3>
            {lead.requirements.deliverables?.map((x) => (
              <p className="fact-line" key={x}>
                <Check size={14} />
                {x}
              </p>
            ))}
            <h3>Missing details</h3>
            {lead.missing.length ? (
              lead.missing.map((x) => (
                <p className="fact-line amber" key={x}>
                  <CircleHelp size={14} />
                  {x}
                </p>
              ))
            ) : (
              <p className="muted">Nothing missing.</p>
            )}
            <h3>Suggestions</h3>
            {lead.requirements.suggestions?.map((x) => (
              <p className="muted" key={x}>
                {x}
              </p>
            ))}
          </section>
          <section className="panel">
            <div className="section-heading">
              <h2>Follow-up</h2>
              <Clock3 size={19} />
            </div>
            <div className="crm-state">
              <span>CRM record</span>
              <Badge value={detail.crm?.state || "pending"} />
            </div>
            {detail.crm?.error && (
              <p className="alert error">{detail.crm.error}</p>
            )}
            {detail.followups.length ? (
              detail.followups.map((f) => (
                <div className="followup-row" key={f.id}>
                  <span className="followup-number">0{f.position}</span>
                  <div>
                    <b>
                      {f.position === 1 ? "First follow-up" : "Final follow-up"}
                    </b>
                    <small>
                      {date(f.scheduled_at)} · {human(f.state)}
                      {f.stop_reason &&
                        `, ${human(f.stop_reason).toLowerCase()}`}
                    </small>
                  </div>
                </div>
              ))
            ) : (
              <p className="muted">Starts after the first reply is sent.</p>
            )}
            <button
              className="button small"
              disabled={busy}
              onClick={() =>
                void action(
                  "/admin/followups/tick",
                  "POST",
                  undefined,
                  "Checked. New drafts need your approval.",
                )
              }
            >
              <Play size={14} />
              Check due follow-ups
            </button>
          </section>
          <section className="panel lead-controls">
            <h2>Lead controls</h2>
            <label>
              Pipeline status
              <select
                value={lead.status}
                disabled={busy}
                onChange={(e) =>
                  void action(`/admin/leads/${lead.id}`, "PATCH", {
                    status: e.target.value,
                  })
                }
              >
                {statuses.map((x) => (
                  <option key={x} value={x}>
                    {human(x)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Assigned owner
              <input
                defaultValue={lead.owner}
                onBlur={(e) => {
                  if (e.target.value !== lead.owner)
                    void action(`/admin/leads/${lead.id}`, "PATCH", {
                      owner: e.target.value,
                    });
                }}
              />
            </label>
            {[
              { key: "replied", label: "Reply received", value: lead.replied },
              { key: "paused", label: "Pause follow-ups", value: lead.paused },
              { key: "opted_out", label: "Opted out", value: lead.opted_out },
            ].map((x) => (
              <label className="check-label" key={x.key}>
                <input
                  type="checkbox"
                  checked={pendingFlags[x.key] ?? x.value}
                  disabled={busy}
                  onChange={(e) => {
                    const desired = e.target.checked;
                    setPendingFlags({ ...pendingFlags, [x.key]: desired });
                    void action(`/admin/leads/${lead.id}`, "PATCH", {
                      [x.key]: desired,
                    }).finally(() =>
                      setPendingFlags((previous) => {
                        const next = { ...previous };
                        delete next[x.key];
                        return next;
                      }),
                    );
                  }}
                />
                {x.label}
              </label>
            ))}
            {!lead.processed && (
              <button
                className="button full"
                disabled={busy}
                onClick={() =>
                  void action(
                    `/admin/leads/${lead.id}/retry`,
                    "POST",
                    undefined,
                    "Done. See the timeline for the result.",
                  )
                }
              >
                <RefreshCw size={15} />
                Retry processing
              </button>
            )}
            <p className="muted small-text">
              <Pause size={13} /> Follow-ups stop after a reply, booking or
              opt-out. Untick a pause or a reply to bring them back.
            </p>
          </section>
        </div>
      </div>
    </>
  );
}

function MessageEditor({
  message,
  to,
  blocked,
  busy,
  action,
}: {
  message: Message;
  to?: string;
  blocked?: string;
  busy: boolean;
  action: Action;
}) {
  const [content, setContent] = useState(message.content),
    [subject, setSubject] = useState(message.subject),
    [revisions, setRevisions] = useState(false);
  const dirty = content !== message.content || subject !== message.subject;
  const locked = ["sent", "unknown", "sending"].includes(message.state);
  return (
    <div className="message-editor">
      <div className="message-meta">
        <b>{human(message.kind)} response</b>
        <Badge
          value={message.state === "draft" ? message.approval : message.state}
        />
      </div>
      <label>
        Subject
        <input
          value={subject}
          dir="auto"
          onChange={(e) => setSubject(e.target.value)}
          disabled={locked}
        />
      </label>
      <label>
        Reply
        <textarea
          rows={9}
          dir="auto"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          disabled={locked}
        />
      </label>
      {message.error && (
        <p role="alert" className="alert error">
          {message.error}
        </p>
      )}
      {["unknown", "sending"].includes(message.state) && (
        <div className="alert warning delivery-check">
          <p>
            Nobody knows yet if this email went out. Look in your email
            provider’s sent mail, then choose.
          </p>
          {[
            { outcome: "delivered", label: "It was sent" },
            { outcome: "not_delivered", label: "It was not sent" },
          ].map((x) => (
            <button
              key={x.outcome}
              className="button small"
              disabled={busy}
              onClick={() =>
                void action(
                  `/admin/messages/${message.id}/reconcile`,
                  "POST",
                  { outcome: x.outcome },
                  x.outcome === "delivered"
                    ? "Marked as sent."
                    : "Marked as not sent. You can send it again.",
                )
              }
            >
              {x.label}
            </button>
          ))}
        </div>
      )}
      {!locked && blocked && <p className="alert warning">{blocked}</p>}
      <div className="message-actions">
        {!locked && (
          <>
            <button
              className="button"
              disabled={busy || !dirty}
              onClick={() =>
                void action(
                  `/admin/messages/${message.id}`,
                  "PATCH",
                  { subject, content },
                  "Draft saved. Please approve it again.",
                )
              }
            >
              Save edit
            </button>
            <button
              className="button"
              disabled={busy || dirty}
              onClick={() =>
                void action(`/admin/messages/${message.id}/reject`)
              }
            >
              Reject
            </button>
            {message.approval !== "approved" ? (
              <button
                className="button primary"
                disabled={busy || dirty || !!blocked}
                onClick={() =>
                  void action(
                    `/admin/messages/${message.id}/approve`,
                    "POST",
                    undefined,
                    "Approved. Ready to send.",
                  )
                }
              >
                <Check size={16} />
                Approve
              </button>
            ) : (
              <button
                className="button primary"
                disabled={busy || dirty || !!blocked}
                onClick={() =>
                  void action(
                    `/admin/messages/${message.id}/send`,
                    "POST",
                    undefined,
                    "Done. See the timeline for the result.",
                  )
                }
              >
                <Send size={16} />
                Send approved
              </button>
            )}
            {/* The demo cannot send, so an approved reply can open in your own email app. */}
            {publicDemo && to && message.approval === "approved" && !dirty && (
              <a
                className="button"
                href={`mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(message.subject)}&body=${encodeURIComponent(message.content.replace(/\r?\n/g, "\r\n"))}`}
              >
                <Mail size={16} />
                Open in email
              </a>
            )}
          </>
        )}
      </div>
      <p className="draft-provenance">
        {message.revisions.length}{" "}
        {message.revisions.length === 1 ? "edit" : "edits"}{" "}
        <button className="text-link" onClick={() => setRevisions(!revisions)}>
          {revisions ? "Hide history" : "Revision history"}
        </button>
      </p>
      {revisions && (
        <div className="revision-list">
          {message.revisions.length ? (
            message.revisions.map((r, i) => (
              <details key={i}>
                <summary>
                  Revision {i + 1} · {date(r.at)}
                </summary>
                <pre>
                  {r.subject}
                  {"\n\n"}
                  {r.content}
                </pre>
              </details>
            ))
          ) : (
            <p className="muted">No edits yet.</p>
          )}
        </div>
      )}
    </div>
  );
}

function SettingsEditor({
  settings,
  busy,
  action,
}: {
  settings: Settings;
  busy: boolean;
  action: Action;
}) {
  const [rules, setRules] = useState<Rules>(settings.rules);
  // Kept as typed. Splitting on every key press ate the spaces and commas.
  const [services, setServices] = useState(
    settings.rules.supported_services.join(", "),
  );
  const [countries, setCountries] = useState(
    settings.rules.allowed_countries.join(", "),
  );
  const list = (text: string) =>
    text
      .split(/[,،\n]/)
      .map((x) => x.trim())
      .filter(Boolean);
  const weight = 50;
  const numeric: { key: keyof Rules; label: string; max?: number }[] = [
    { key: "budget_weight", label: "Budget fit", max: weight },
    { key: "service_weight", label: "Requested service", max: weight },
    { key: "completeness_weight", label: "Completeness", max: weight },
    { key: "timeline_weight", label: "Timeline", max: weight },
    { key: "business_weight", label: "Business context", max: weight },
    { key: "geography_weight", label: "Geographic availability", max: weight },
    { key: "spam_penalty", label: "Spam penalty" },
    { key: "low_budget_cap", label: "Low-budget score cap" },
    { key: "high_threshold", label: "High score threshold" },
    { key: "medium_threshold", label: "Medium score threshold" },
  ];
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void action(
          "/admin/settings",
          "PUT",
          {
            ...rules,
            supported_services: list(services),
            allowed_countries: list(countries),
          },
          "Saved. New leads will use these rules.",
        );
      }}
    >
      <div className="settings-grid">
        <section className="panel">
          <div className="section-heading">
            <div>
              <h2>Scoring rules</h2>
            </div>
            <Settings2 size={20} />
          </div>
          <p className="muted">
            Each weight counts as its share of 100. Spam lowers the score.
          </p>
          <div className="form-grid">
            {numeric.map((x) => (
              <label key={x.key}>
                {x.label}
                <input
                  type="number"
                  min={0}
                  max={x.max ?? 100}
                  value={rules[x.key] as number}
                  onChange={(e) =>
                    setRules({ ...rules, [x.key]: Number(e.target.value) })
                  }
                />
              </label>
            ))}
          </div>
          <label>
            Services, separated by commas
            <textarea
              rows={3}
              value={services}
              onChange={(e) => setServices(e.target.value)}
            />
          </label>
          <label>
            Countries (empty means all)
            <input
              value={countries}
              placeholder="Egypt, Saudi Arabia"
              onChange={(e) => setCountries(e.target.value)}
            />
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={rules.review_urgent}
              onChange={(e) =>
                setRules({ ...rules, review_urgent: e.target.checked })
              }
            />
            Always review urgent requests
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={rules.probable_duplicates}
              onChange={(e) =>
                setRules({ ...rules, probable_duplicates: e.target.checked })
              }
            />
            Check for duplicates by email, phone and website
          </label>
        </section>
        <div>
          <section className="panel">
            <h2>Booking & follow-ups</h2>
            <label>
              Booking link
              <input
                type="url"
                placeholder="https://cal.com/your-name"
                value={rules.booking_url}
                onChange={(e) =>
                  setRules({ ...rules, booking_url: e.target.value })
                }
              />
            </label>
            <div className="form-grid">
              {rules.followup_days.map((n, i) => (
                <label key={i}>
                  {i === 0 ? "First" : "Final"} follow-up (days)
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={n}
                    onChange={(e) =>
                      setRules({
                        ...rules,
                        followup_days: rules.followup_days.map((x, j) =>
                          i === j ? Number(e.target.value) : x,
                        ),
                      })
                    }
                  />
                </label>
              ))}
            </div>
            <label className="check-label">
              <input
                type="checkbox"
                checked={rules.notifications_enabled}
                disabled={publicDemo}
                onChange={(e) =>
                  setRules({
                    ...rules,
                    notifications_enabled: e.target.checked,
                  })
                }
              />
              Send Slack notifications
            </label>
            <div className="automation-setting">
              <ShieldCheck size={21} />
              <div>
                <b>Automatic first reply</b>
                <p>
                  When on, complete leads with a high score get the first reply
                  without approval. Follow-ups still need approval.
                </p>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={rules.safe_automation}
                    disabled={publicDemo}
                    onChange={(e) =>
                      setRules({ ...rules, safe_automation: e.target.checked })
                    }
                  />
                  Send the first reply automatically
                </label>
              </div>
            </div>
          </section>
          <section className="panel provider-panel">
            <h2>Connections</h2>
            {Object.entries(settings.providers).map(([key, value]) => (
              <div className="provider-row" key={key}>
                <span>{human(key)}</span>
                <b>
                  {typeof value === "boolean"
                    ? value
                      ? "Configured"
                      : "Not configured"
                    : value}
                </b>
              </div>
            ))}
            <p className="muted small-text">
              {publicDemo
                ? "The demo runs in your browser with nothing connected. The Docker version runs the real workflows."
                : "This shows what is configured, not whether it is online."}
            </p>
          </section>
        </div>
      </div>
      <div className="settings-save">
        <p className="muted">Changes apply to new leads only.</p>
        <button className="button primary" disabled={busy}>
          <Check size={17} />
          Save settings
        </button>
      </div>
    </form>
  );
}
