import type { Metadata } from "next";
import Chrome from "@/components/Chrome";
import ShaderBackground from "@/components/ShaderBackground";
import Onboarding from "./Onboarding";
import "./onboarding.css";

export const metadata: Metadata = {
  title: "Sourcery · Get started",
  description: "Set up Sourcery in a minute and start with free credits.",
};

// The "Get started" flow from the landing page: a few questions, an account, then free and paid credits.
// Signed-out visitors answer the questions first; the account step sends them through Clerk and back
// here (?step=credits). The answers stay in this browser.
export default function OnboardingPage() {
  return (
    <>
      {/* The landing page's shader and grain, seen behind the dark side of the page. */}
      <ShaderBackground />
      <Chrome />
      <Onboarding />
    </>
  );
}
