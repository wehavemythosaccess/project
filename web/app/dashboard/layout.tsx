import type { Metadata } from "next";
import { redirect } from "next/navigation";
import UserShell from "@/components/workspace/UserShell";
import { getCustomer, isTeam } from "@/lib/account";
import "./dashboard.css";
import "./workspace.css";

export const metadata: Metadata = {
  title: "Sourcery · Workspace",
  robots: { index: false },
};

// The signed-in customer's workspace. proxy.ts already sends signed-out visitors to the sign-in page;
// this is the second check, on the server.
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const customer = await getCustomer();
  if (!customer) redirect("/sign-in?redirect_url=/dashboard");
  return <UserShell isAdmin={isTeam(customer)}>{children}</UserShell>;
}
