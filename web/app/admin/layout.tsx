import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import Shell from "@/components/dashboard/Shell";
import { getCustomer, isTeam } from "@/lib/account";
import "../dashboard/dashboard.css";
import "./report.css";

export const metadata: Metadata = {
  title: "Sourcery · Admin",
  robots: { index: false, follow: false },
};

// The team's control center. Only accounts listed in ADMIN_EMAILS get in; the API routes it
// reads check the same list again.
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<div className="app" />}>
      <Gate>{children}</Gate>
    </Suspense>
  );
}

async function Gate({ children }: { children: React.ReactNode }) {
  const viewer = await getCustomer();
  if (!viewer) redirect("/sign-in?redirect_url=/admin");
  if (!isTeam(viewer)) {
    return (
      <div className="app gate">
        <main className="content">
          <section className="card">
            <div className="card-head">
              <h2>Not on the team list</h2>
            </div>
            <div className="card-body account-empty">
              <p className="muted">
                You are signed in as {viewer.email || viewer.name}, which is not a team account. The admin pages are for
                the Sourcery team only.
              </p>
              <Link className="btn" href="/dashboard">
                Go to your dashboard
              </Link>
            </div>
          </section>
        </main>
      </div>
    );
  }
  return <Shell source="admin">{children}</Shell>;
}
