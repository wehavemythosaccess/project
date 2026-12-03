import type { Metadata } from "next";
import Shell from "@/components/dashboard/Shell";
import "./dashboard.css";

export const metadata: Metadata = {
  title: "Sourcery · Control center",
  robots: { index: false },
};

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return <Shell>{children}</Shell>;
}
