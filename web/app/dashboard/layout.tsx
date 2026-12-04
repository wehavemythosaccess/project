import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import UserShell from "@/components/workspace/UserShell";
import { getCustomer, isTeam } from "@/lib/account";
import { DEMO } from "@/lib/demo";
import { grantSignupCredits } from "@/lib/creditPurchase";
import { backendConfigured, getCredits } from "@/lib/sourcer/server";
import "./dashboard.css";
import "./workspace.css";

export const metadata: Metadata = {
  title: "Sourcery · Workspace",
  robots: { index: false },
};

// The signed-in customer's workspace. proxy.ts already sends signed-out visitors to the sign-in page;
// this is the second check, on the server. It also reads the customer's run credits.
// The session is request data, so the check streams inside Suspense (Cache Components).
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<div className="app ws" />}>
      <Workspace>{children}</Workspace>
    </Suspense>
  );
}

async function Workspace({ children }: { children: React.ReactNode }) {
  // The demo deployment (lib/demo.ts) has no sign-in; its pages read the recorded account in the browser.
  if (DEMO) return <UserShell isAdmin={false} credits={null}>{children}</UserShell>;
  const customer = await getCustomer();
  if (!customer) redirect("/sign-in?redirect_url=/dashboard");
  // The run credits (null when the backend cannot say): without one, most pages show the credits offer
  // instead (UserShell). The backend charges every run itself; this is only the front door.
  // A new account gets its free signup credits here, on its first visit.
  const credits = backendConfigured()
    ? await getCredits(customer.id)
        .then((c) => grantSignupCredits(customer.id, c))
        .then((c) => c.balance)
        .catch(() => null)
    : null;
  return (
    <UserShell isAdmin={isTeam(customer)} credits={credits}>
      {children}
    </UserShell>
  );
}
