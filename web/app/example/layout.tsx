import type { Metadata } from "next";
import Shell from "@/components/dashboard/Shell";
import "../dashboard/dashboard.css";
import "../admin/report.css";

export const metadata: Metadata = {
  title: "Sourcery · Example control center",
  description: "The Sourcery control center with example data and fictional customers.",
  robots: { index: false, follow: false },
};

// The public example of the control center: fictional orders, nothing real, no admin links.
export default function ExampleLayout({ children }: { children: React.ReactNode }) {
  return <Shell source="example">{children}</Shell>;
}
