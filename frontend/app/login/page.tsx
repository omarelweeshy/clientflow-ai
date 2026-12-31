"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Workflow, ShieldCheck } from "lucide-react";
import { api, setCsrf } from "@/lib/api";
const publicDemo = process.env.NEXT_PUBLIC_DEMO_MODE === "true";
export default function Login() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <main id="main" className="auth-page">
      <div className="auth-story">
        <Link className="brand" href="/intake">
          <Workflow /> ClientFlow <span>AI</span>
        </Link>
        <div>
          <h1>
            Reply to every
            <br /> enquiry.
          </h1>
          <p>
            ClientFlow reads and scores each one,
            <br />
            then drafts a reply for you to approve.
          </p>
        </div>
        <small>Independent project</small>
      </div>
      <div className="auth-form">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              const data = await api<{ csrf: string }>("/auth/login", "POST", {
                password,
              });
              setCsrf(data.csrf);
              router.replace("/dashboard");
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <ShieldCheck className="auth-icon" />
          <h2>{publicDemo ? "Try the demo" : "Welcome back"}</h2>
          <p className="muted">
            {publicDemo
              ? "Made-up enquiries, no account and no real email."
              : "Sign in to your workspace."}
          </p>
          {!publicDemo && (
            <>
              <label htmlFor="password">Administrator password</label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </>
          )}
          {error && (
            <p role="alert" className="alert error">
              {error}
            </p>
          )}
          <button className="button primary full" disabled={busy}>
            {busy ? "Opening…" : publicDemo ? "Open demo" : "Open workspace"}
            <ArrowRight size={18} />
          </button>
          <Link href="/intake" className="text-link">
            See the enquiry form ↗
          </Link>
        </form>
      </div>
    </main>
  );
}
