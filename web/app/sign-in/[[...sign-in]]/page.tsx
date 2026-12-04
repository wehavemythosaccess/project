import { SignIn } from "@clerk/nextjs";
import Link from "next/link";
import { Suspense } from "react";
import "./sign-in.css";

export const metadata = { title: "Sourcery · Sign in" };

export default function SignInPage() {
  return (
    <main className="sign-in">
      <Link href="/" className="sign-in-brand">
        Sourcery
      </Link>
      <p>Sign in to keep your boards and orders in one place.</p>
      {/* The form reads the URL, so it streams in after the static shell. */}
      <Suspense fallback={<p>Loading…</p>}>
        <SignIn fallbackRedirectUrl="/dashboard" signUpFallbackRedirectUrl="/dashboard" />
      </Suspense>
    </main>
  );
}
