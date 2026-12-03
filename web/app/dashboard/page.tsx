import type { Metadata } from "next";
import Dashboard from "@/components/dashboard/Dashboard";

export const metadata: Metadata = {
  title: "Mnemos · Team dashboard",
  robots: { index: false },
};

export default function DashboardPage() {
  return (
    <>
      <div className="grain" aria-hidden />
      <header className="header label">
        <a href="/" className="brand">
          Mnemos
        </a>
        <nav>
          <a href="/#demo">Demo</a>
          <a href="/dashboard" aria-current="page">
            Dashboard
          </a>
        </nav>
        <a href="/#demo" className="cta">
          Place an order
        </a>
      </header>
      <main className="dash-page">
        <p className="label dim">Internal · Team</p>
        <h1 className="display">Dashboard</h1>
        <Dashboard />
      </main>
    </>
  );
}
