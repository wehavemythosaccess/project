"use client";

import { useClerk } from "@clerk/nextjs";
import { useEffect, useState } from "react";
import { Card, PageHead, Pending, Tag, send, useApi, type TagKind } from "@/components/workspace/ui";
import type { Plan, Profile } from "@/lib/account";
import {
  EMPTY_ADDRESS,
  MAX,
  checkAddress,
  checkCompany,
  hasErrors,
  type Address,
  type AddressField,
  type AddressInput,
  type Company,
  type Errors,
} from "@/lib/address";
import { COUNTRIES, EU, countryName } from "@/lib/countries";
import { cents, day } from "@/lib/format";
import { PLAN } from "@/lib/plan";
import { usePageRestore } from "@/lib/usePageRestore";

// Account & billing: company, saved delivery addresses, the monitoring plan (Creem subscription), data
// export and deleting the account.

interface Account {
  customer: { name: string; email: string };
  profile: Profile;
  addresses: Address[];
  plan: Plan;
}

const PLAN_STATUS: Record<string, [TagKind, string]> = {
  none: ["off", "Not subscribed"],
  trialing: ["on_track", "Free trial"],
  active: ["on", "Active"],
  past_due: ["fix", "Payment due"],
  cancelled: ["off", "Cancelled"],
  canceled: ["off", "Cancelled"],
  expired: ["off", "Expired"],
};
const LIVE = ["trialing", "active", "past_due"];

const COUNTRY_OPTIONS = Object.entries(COUNTRIES).sort((a, b) => a[1].localeCompare(b[1]));

/** One input on the 6-column form grid, with its hint or error underneath. */
function Input({
  label,
  span,
  value,
  onChange,
  max,
  error,
  hint,
  required,
  auto = "off",
  placeholder,
}: {
  label: string;
  span: number;
  value: string;
  onChange: (v: string) => void;
  max: number;
  error?: string;
  hint?: string;
  required?: boolean;
  auto?: string;
  placeholder?: string;
}) {
  return (
    <label style={{ gridColumn: `span ${span}` }} className={error ? "invalid" : undefined}>
      <span className="ws-label">
        {label}
        {required && <i aria-hidden> *</i>}
      </span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={max}
        required={required}
        aria-invalid={Boolean(error)}
        autoComplete={auto}
        placeholder={placeholder}
      />
      {error ? <span className="ws-field-error">{error}</span> : hint && <span>{hint}</span>}
    </label>
  );
}

function CompanyForm({ initial }: { initial: Profile }) {
  const [company, setCompany] = useState<Company>({ company: initial.company, vatId: initial.vatId });
  const [errors, setErrors] = useState<Errors<keyof Company>>({});
  const [state, setState] = useState<"" | "saving" | "saved">("");
  const [error, setError] = useState("");
  const set = (key: keyof Company) => (v: string) => {
    setCompany((c) => ({ ...c, [key]: v }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    setState("");
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const checked = checkCompany(company);
    setErrors(checked.errors);
    setError("");
    if (hasErrors(checked.errors)) return;
    setState("saving");
    const r = await send<{ profile: Profile; fields?: Errors<keyof Company> }>("/api/account", "PATCH", { profile: checked.company });
    if (r.ok && r.body?.profile) {
      setCompany({ company: r.body.profile.company, vatId: r.body.profile.vatId });
      setState("saved");
    } else {
      setErrors(r.body?.fields ?? {});
      setError(r.body?.error ?? "The company could not be saved.");
      setState("");
    }
  };

  return (
    <form className="ws-form" onSubmit={save} noValidate>
      <div className="ws-address">
        <Input label="Company" span={4} value={company.company} onChange={set("company")} max={MAX.company} error={errors.company} auto="organization" hint="Leave empty if you order as a person" />
        <Input label="VAT id" span={2} value={company.vatId} onChange={set("vatId")} max={MAX.vatId + 8} error={errors.vatId} hint="For invoices to a company" placeholder="DE123456789" />
      </div>
      <div className="ws-actions">
        <button className="btn" disabled={state === "saving"} aria-busy={state === "saving"}>
          {state === "saving" ? "Saving…" : "Save company"}
        </button>
        {state === "saved" && <span className="muted small">Saved.</span>}
        {error && <span className="ws-error small">{error}</span>}
      </div>
    </form>
  );
}

function AddressForm({
  initial,
  id,
  onDone,
  onCancel,
}: {
  initial: AddressInput;
  id?: string;
  onDone: (addresses: Address[]) => void;
  onCancel?: () => void;
}) {
  const [address, setAddress] = useState<AddressInput>(initial);
  const [errors, setErrors] = useState<Errors<AddressField>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key: AddressField) => (v: string) => {
    setAddress((a) => ({ ...a, [key]: v }));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };
  const field = (key: AddressField, label: string, span: number, more: Partial<Parameters<typeof Input>[0]> = {}) => (
    <Input label={label} span={span} value={address[key]} onChange={set(key)} max={MAX[key]} error={errors[key]} {...more} />
  );

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const checked = checkAddress(address);
    setErrors(checked.errors);
    setError("");
    if (hasErrors(checked.errors)) return;
    setBusy(true);
    const r = id
      ? await send<{ addresses: Address[]; fields?: Errors<AddressField> }>(`/api/account/addresses/${id}`, "PATCH", { address: checked.address })
      : await send<{ addresses: Address[]; fields?: Errors<AddressField> }>("/api/account/addresses", "POST", { address: checked.address });
    setBusy(false);
    if (r.ok && r.body?.addresses) return onDone(r.body.addresses);
    setErrors(r.body?.fields ?? {});
    setError(r.body?.error ?? "The address could not be saved.");
  };

  return (
    <form className="ws-form ws-addr-form" onSubmit={save} noValidate>
      <div className="ws-address">
        {field("label", "Name", 2, { hint: "Optional, e.g. Lab", placeholder: "Office" })}
        {field("contact", "Recipient", 4, { required: true, auto: "name" })}
        {field("address1", "Street and number", 6, { required: true, auto: "address-line1" })}
        {field("address2", "Address line 2", 6, { hint: "Floor, building, c/o", auto: "address-line2" })}
        {field("postalCode", "Postal code", 2, { required: true, auto: "postal-code" })}
        {field("city", "City", 4, { required: true, auto: "address-level2" })}
        <label style={{ gridColumn: "span 3" }} className={errors.country ? "invalid" : undefined}>
          <span className="ws-label">
            Country<i aria-hidden> *</i>
          </span>
          <select value={address.country} onChange={(e) => set("country")(e.target.value)} autoComplete="country">
            {COUNTRY_OPTIONS.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
          {errors.country ? (
            <span className="ws-field-error">{errors.country}</span>
          ) : (
            !EU.has(address.country) && (
              <span className="ws-warn">Outside the EU, delivery times and prices leave out customs clearance, duty and import VAT.</span>
            )
          )}
        </label>
        {field("phone", "Phone", 3, { hint: "For the carrier", auto: "tel", placeholder: "+49 30 1234567" })}
      </div>
      <div className="ws-actions">
        <button className="btn" disabled={busy} aria-busy={busy}>
          {busy ? "Saving…" : id ? "Save address" : "Add address"}
        </button>
        {onCancel && (
          <button type="button" className="btn-s" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
        {error && <span className="ws-error small">{error}</span>}
      </div>
    </form>
  );
}

function AddressCard({ a, onEdit, onChange }: { a: Address; onEdit: () => void; onChange: (addresses: Address[]) => void }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const act = async (action: "default" | "delete") => {
    if (action === "delete" && !window.confirm(`Delete ${a.label || a.address1}?`)) return;
    setBusy(action);
    setError("");
    const r =
      action === "default"
        ? await send<{ addresses: Address[] }>(`/api/account/addresses/${a.id}`, "PATCH", { default: true })
        : await send<{ addresses: Address[] }>(`/api/account/addresses/${a.id}`, "DELETE", null);
    setBusy("");
    if (r.ok && r.body?.addresses) onChange(r.body.addresses);
    else setError(r.body?.error ?? "That did not work. Try again.");
  };

  return (
    <li className={`ws-addr${a.isDefault ? " default" : ""}`}>
      <div className="ws-addr-head">
        <strong>{a.label || a.city || "Address"}</strong>
        {a.isDefault && <Tag kind="on">Default</Tag>}
      </div>
      <address>
        {a.contact}
        <br />
        {a.address1}
        {a.address2 && (
          <>
            <br />
            {a.address2}
          </>
        )}
        <br />
        {a.postalCode} {a.city}
        <br />
        {countryName(a.country)}
        {a.phone && <span className="muted"> · {a.phone}</span>}
      </address>
      {!EU.has(a.country) && <p className="ws-warn small">Customs, duty and import VAT not included in prices.</p>}
      <div className="ws-actions">
        <button className="btn-s" onClick={onEdit} disabled={busy !== ""}>
          Edit
        </button>
        {!a.isDefault && (
          <button className="btn-s" onClick={() => act("default")} disabled={busy !== ""} aria-busy={busy === "default"}>
            {busy === "default" ? "Saving…" : "Make default"}
          </button>
        )}
        <button className="btn-s danger" onClick={() => act("delete")} disabled={busy !== ""} aria-busy={busy === "delete"}>
          {busy === "delete" ? "Deleting…" : "Delete"}
        </button>
      </div>
      {error && <p className="ws-error small">{error}</p>}
    </li>
  );
}

function Addresses({ initial }: { initial: Address[] }) {
  const [addresses, setAddresses] = useState(initial);
  // "new" while adding, an address id while editing it.
  const [open, setOpen] = useState<string | null>(initial.length === 0 ? "new" : null);
  const done = (next: Address[]) => {
    setAddresses(next);
    setOpen(null);
  };

  return (
    <Card
      title="Delivery addresses"
      note="Orders ship to the default address, and every sourcing run, including runs your agents start, prices delivery to its country"
      action={
        open !== "new" && (
          <button className="btn-s" onClick={() => setOpen("new")}>
            + Add address
          </button>
        )
      }
    >
      {addresses.length === 0 && open !== "new" && <p className="muted">No address yet. Add one to order.</p>}
      <ul className="ws-addr-list">
        {addresses.map((a) =>
          open === a.id ? (
            <li key={a.id} className="ws-addr editing">
              <AddressForm id={a.id} initial={a} onDone={done} onCancel={() => setOpen(null)} />
            </li>
          ) : (
            <AddressCard key={a.id} a={a} onEdit={() => setOpen(a.id)} onChange={setAddresses} />
          ),
        )}
        {open === "new" && (
          <li className="ws-addr editing">
            <p className="ws-address-title">{addresses.length === 0 ? "Your delivery address" : "New address"}</p>
            <AddressForm initial={EMPTY_ADDRESS} onDone={done} onCancel={addresses.length > 0 ? () => setOpen(null) : undefined} />
          </li>
        )}
      </ul>
    </Card>
  );
}

function PlanCard({ plan, reload }: { plan: Plan; reload: () => void }) {
  const [busy, setBusy] = useState("");
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState("");
  usePageRestore(() => {
    setBusy("");
    setRedirecting(false);
  });
  const [kind, label] = PLAN_STATUS[plan.status] ?? ["off", plan.status];
  const live = LIVE.includes(plan.status);

  const act = async (action: "subscribe" | "portal" | "cancel") => {
    if (action === "cancel" && !window.confirm(`Cancel ${PLAN.name}? It stays on until the end of the current period.`)) return;
    setBusy(action);
    setError("");
    const r = await send<{ url?: string; status?: string }>("/api/account/plan", "POST", { action });
    if (r.ok && r.body?.url) {
      setRedirecting(true);
      window.location.assign(r.body.url);
      return;
    }
    if (r.ok) reload();
    else if (r.status === 503) setError("Payments are not configured on this deployment.");
    else if (r.status === 404) setError(action === "portal" ? "Creem has no receipts for this account yet." : "This account has no subscription.");
    else setError(r.body?.error ?? "Creem could not be reached.");
    setBusy("");
  };

  return (
    <Card title={PLAN.name} action={<Tag kind={kind}>{label}</Tag>}>
      <div className="ws-form">
        <p>{PLAN.description}</p>
        <p>
          <span className="ws-price">{cents(PLAN.priceCents)}</span> <span className="muted">per month</span>
          {!live && PLAN.trialDays > 0 && <span className="muted"> · first {PLAN.trialDays} days free</span>}
        </p>
        {plan.currentPeriodEnd && (
          <p className="muted small">
            {plan.status === "cancelled" || plan.status === "canceled" ? "Ends" : "Renews"} on {day(Date.parse(plan.currentPeriodEnd))}
          </p>
        )}
        <div className="ws-actions">
          {!live && (
            <button className="btn" onClick={() => act("subscribe")} disabled={busy !== ""} aria-busy={busy === "subscribe"}>
              {busy === "subscribe" ? (redirecting ? "Redirecting to Creem…" : "Opening Creem…") : plan.status === "none" ? "Start the free trial" : "Subscribe again"}
            </button>
          )}
          {plan.creemCustomerId && (
            <button className="btn-s" onClick={() => act("portal")} disabled={busy !== ""} aria-busy={busy === "portal"}>
              {busy === "portal" ? (redirecting ? "Redirecting to Creem…" : "Opening Creem…") : live ? "Manage plan and receipts" : "Receipts and payment methods"}
            </button>
          )}
          {live && plan.creemSubscriptionId && (
            <button className="btn-s danger" onClick={() => act("cancel")} disabled={busy !== ""} aria-busy={busy === "cancel"}>
              {busy === "cancel" ? "Cancelling…" : "Cancel plan"}
            </button>
          )}
        </div>
        {error && <p className="ws-error small">{error}</p>}
      </div>
    </Card>
  );
}

function DeleteAccount({ email }: { email: string }) {
  const { signOut } = useClerk();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const matches = email !== "" && typed.trim().toLowerCase() === email.toLowerCase();

  const remove = async () => {
    setBusy(true);
    setError("");
    const r = await send("/api/account", "DELETE", { confirm: typed.trim() });
    if (r.ok) {
      await signOut({ redirectUrl: "/" }).catch(() => window.location.assign("/"));
      return;
    }
    setError(r.body?.error ?? "The account could not be deleted.");
    setBusy(false);
  };

  return (
    <Card title="Delete the account">
      <div className="ws-form">
        <p className="muted">
          Deletes your saved boards, address, plan, sourcing runs and API keys, and signs you out. Orders stay in our books
          without your name. A running plan is cancelled. This cannot be undone.
        </p>
        <label className="ws-inline">
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={email} aria-label="Type your email to confirm" autoComplete="off" />
          <button className="btn-s danger" onClick={remove} disabled={!matches || busy} aria-busy={busy}>
            {busy ? "Deleting…" : "Delete my account"}
          </button>
        </label>
        <p className="muted small">Type {email} to confirm.</p>
        {error && <p className="ws-error small">{error}</p>}
      </div>
    </Card>
  );
}

export default function AccountPage() {
  const [account, reload] = useApi<Account>("/api/account");
  const [planStarted, setPlanStarted] = useState(false);

  // Back from the plan checkout (?plan=started): Creem confirms the subscription by webhook.
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.get("plan") === "started") {
      setPlanStarted(true);
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  return (
    <>
      <PageHead
        title="Account & billing"
        note={account.state === "ok" ? `${account.data.customer.name} · ${account.data.customer.email}` : undefined}
      />
      {planStarted && (
        <div className="ws-notice">
          Thanks. Your plan starts as soon as Creem confirms the subscription.
          <button className="btn-s ws-notice-action" onClick={reload}>
            Check again
          </button>
        </div>
      )}
      <Pending loaded={account} />
      {account.state === "ok" && (
        <>
          <Card title="Company" note="Printed on your invoices">
            <CompanyForm initial={account.data.profile} />
          </Card>
          <Addresses initial={account.data.addresses ?? []} />
          <PlanCard plan={account.data.plan} reload={reload} />
          <Card title="Your data">
            <div className="ws-form">
              <p className="muted">Download everything Sourcery stores for your account as one JSON file.</p>
              <div className="ws-actions">
                <a className="btn-s" href="/api/account/export" download>
                  Download my data
                </a>
              </div>
            </div>
          </Card>
          <DeleteAccount email={account.data.customer.email} />
        </>
      )}
    </>
  );
}
