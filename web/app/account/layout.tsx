import type { Metadata } from "next";
import "../dashboard/dashboard.css";
import "./account.css";

export const metadata: Metadata = {
  title: "Sourcery · My orders",
  robots: { index: false },
};

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return children;
}
