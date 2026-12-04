"use client";

import { useUser } from "@clerk/nextjs";
import Link from "next/link";
import { useEffect, useState } from "react";
import { buyable, CREDIT, CREDIT_PACKS, creditsText, LINE_COST, SIGNUP_CREDITS } from "@/lib/credits";
import { cents } from "@/lib/format";
import { usePageRestore } from "@/lib/usePageRestore";

const POPULAR = 2000;
const RETURN = `/sign-in?redirect_url=${encodeURIComponent("/onboarding?step=credits")}`;

// Steps: welcome, the account (skipped when signed in), then credits.
type Step = "welcome" | "account" | "credits";

export default function Onboarding() {
  const { isLoaded, isSignedIn, user } = useUser();
  const [step, setStep] = useState<Step>("welcome");
  const [dir, setDir] = useState<1 | -1>(1);

  // The return from sign-up (?step=credits).
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("step") === "credits") {
      setStep("credits");
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  const go = (to: Step, back = false) => {
    setDir(back ? -1 : 1);
    setStep(to);
    window.scrollTo({ top: 0 });
  };
  const start = () => go(isSignedIn ? "credits" : "account");

  return (
    <div className="ob">
      {/* The landing hero, small: the wordmark is painted by the shader behind the page. */}
      <div className="ob-hero" aria-hidden>
        <p className="label enter">
          Hardware
          <br />
          shipped like software
        </p>
        <p className="wordmark ink enter" data-mark>
          Sourcery
        </p>
      </div>

      <div className="ob-sheet">
        <header className="ob-top">
          <Link href="/" className="ob-brand">
            Sourcery
          </Link>
          {step === "account" ? (
            <ol className="ob-progress" aria-label="Step 1 of 2">
              <li className="done" />
              <li />
            </ol>
          ) : (
            <span />
          )}
          {step !== "credits" ? (
            <Link href={isSignedIn ? "/dashboard" : "/sign-in?redirect_url=/dashboard"} className="ob-skip">
              Skip
            </Link>
          ) : (
            <span />
          )}
        </header>

        <main className="ob-main">
          <section key={step} className={`ob-step ${dir > 0 ? "fwd" : "bwd"}`}>
            {step === "welcome" && (
              <div className="ob-welcome">
                <Board />
                <h1>Welcome to Sourcery</h1>
                <p className="ob-sub">
                  Upload a board, get every part priced at every supplier, order it all in one checkout.
                  Your first components are on us.
                </p>
                <button className="ob-btn" onClick={start} autoFocus>
                  Get started
                </button>
                <p className="ob-hint">
                  Takes under a minute. Already set up? <Link href="/dashboard">Go to your workspace</Link>
                </p>
              </div>
            )}

            {step === "account" && (
              <div className="ob-account">
                <p className="ob-eyebrow">Almost there</p>
                <h1>Create your account</h1>
                <p className="ob-sub">
                  Your boards, runs and orders stay in one place. New accounts start with{" "}
                  <strong>{creditsText(SIGNUP_CREDITS)} free</strong>.
                </p>
                <ul className="ob-perks">
                  <li>Every component priced at every supplier</li>
                  <li>Cheapest, best and fastest plan for each board</li>
                  <li>One checkout for the whole bill of materials</li>
                </ul>
                {isSignedIn ? (
                  <button className="ob-btn" onClick={() => go("credits")}>
                    Continue
                  </button>
                ) : (
                  <a className="ob-btn" href={RETURN}>
                    Continue with email or Google
                  </a>
                )}
                <button className="ob-back solo" onClick={() => go("welcome", true)}>
                  Back
                </button>
              </div>
            )}

            {step === "credits" && <Credits name={user?.firstName ?? ""} signedIn={Boolean(isSignedIn)} loaded={isLoaded} />}
          </section>
        </main>
      </div>
    </div>
  );
}

/** The last step: the free credits the account starts with, and packs to buy more through Creem. */
function Credits({ name, signedIn, loaded }: { name: string; signedIn: boolean; loaded: boolean }) {
  const [balance, setBalance] = useState<number | null>(null);
  const [busy, setBusy] = useState(0);
  const [selected, setSelected] = useState<number>(POPULAR);
  const [error, setError] = useState("");
  usePageRestore(() => setBusy(0));

  // Reading the balance also books the free signup credits of a new account.
  useEffect(() => {
    if (!signedIn) return;
    fetch("/api/account/credits")
      .then((r) => (r.ok ? r.json() : null))
      .then((c: { balance?: number } | null) => setBalance(typeof c?.balance === "number" ? c.balance : null))
      .catch(() => setBalance(null));
  }, [signedIn]);

  const buy = async (credits: number) => {
    if (!buyable(credits)) return;
    setBusy(credits);
    setError("");
    try {
      const r = await fetch("/api/account/credits", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ credits }) });
      const body = (await r.json().catch(() => null)) as { url?: string; error?: string } | null;
      if (r.ok && body?.url) {
        window.location.assign(body.url);
        return;
      }
      setError(r.status === 503 ? "Payments are not configured on this deployment." : (body?.error ?? "Creem could not be reached."));
    } catch {
      setError("The server could not be reached.");
    }
    setBusy(0);
  };

  if (loaded && !signedIn) {
    return (
      <div className="ob-account">
        <h1>Sign in to claim your credits</h1>
        <p className="ob-sub">Your free credits are waiting on your account.</p>
        <a className="ob-btn" href={RETURN}>
          Sign in
        </a>
      </div>
    );
  }

  const free = balance !== null && balance > SIGNUP_CREDITS ? balance : SIGNUP_CREDITS;

  return (
    <div className="ob-credits">
      <p className="ob-eyebrow">You are all set</p>
      <h1>{name ? `Welcome aboard, ${name}.` : "Welcome aboard."}</h1>
      <p className="ob-sub">Your first components are on us. Top up now so a whole board never waits on credits.</p>

      <div className="ob-gift">
        <div className="ob-gift-shine" aria-hidden />
        <p className="ob-gift-label">Free on us</p>
        <p className="ob-gift-value">
          {free.toLocaleString("en-US")} <span>credits</span>
        </p>
        <p className="ob-gift-note">
          Enough for {Math.floor(free / LINE_COST)} components. {balance !== null ? "Already in your account." : "Added to your account."}
        </p>
      </div>

      <div className="ob-packs" role="radiogroup" aria-label="Credit packs">
        {CREDIT_PACKS.map((n) => (
          <button key={n} role="radio" aria-checked={selected === n} className={`ob-pack${selected === n ? " on" : ""}`} onClick={() => setSelected(n)}>
            {n === POPULAR && <span className="ob-badge">Popular</span>}
            <span className="ob-pack-credits">{n.toLocaleString("en-US")}</span>
            <span className="ob-pack-unit">credits</span>
            <span className="ob-pack-price">{cents(n * CREDIT.priceCents)}</span>
            <span className="ob-pack-lines">{Math.floor(n / LINE_COST)} components</span>
          </button>
        ))}
      </div>

      <div className="ob-final">
        <button className="ob-btn" onClick={() => buy(selected)} disabled={busy !== 0}>
          {busy ? "Opening checkout…" : `Buy ${creditsText(selected)} · ${cents(selected * CREDIT.priceCents)}`}
        </button>
        <Link className="ob-ghost" href="/dashboard/order">
          Start with free credits
        </Link>
      </div>
      {error && <p className="ob-error">{error}</p>}
      <p className="ob-hint">
        {LINE_COST} credits per component searched. 1 credit is 1 cent. Credits never expire. Secure checkout by Creem, VAT included.
      </p>
    </div>
  );
}

/** A small board drawing for the welcome step: traces that draw themselves in. */
function Board() {
  return (
    <svg className="ob-board" viewBox="0 0 160 110" aria-hidden>
      <rect x="6" y="6" width="148" height="98" rx="10" className="pcb" />
      <path className="trace" d="M30 30h34v22h26M30 80h22V60h48v20h26M118 30v18h-28" />
      <rect x="62" y="40" width="32" height="24" rx="3" className="chip" />
      <rect x="20" y="24" width="12" height="12" rx="2" className="pad" />
      <rect x="20" y="74" width="12" height="12" rx="2" className="pad" />
      <rect x="112" y="22" width="12" height="12" rx="2" className="pad" />
      <rect x="124" y="74" width="12" height="12" rx="2" className="pad" />
      <circle cx="140" cy="20" r="3" className="hole" />
      <circle cx="20" cy="96" r="3" className="hole" />
    </svg>
  );
}
