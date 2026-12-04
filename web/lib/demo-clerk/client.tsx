"use client";

// Stand-in for @clerk/nextjs in the demo deployment (next.config.ts aliases it when NEXT_PUBLIC_DEMO=1):
// one signed-in customer, no Clerk keys, no network.
import type { ReactNode } from "react";

const user = { id: "demo", firstName: "Demo", fullName: "Demo", primaryEmailAddress: null, imageUrl: "" };

export const ClerkProvider = ({ children }: { children: ReactNode; [key: string]: unknown }) => <>{children}</>;
export const useUser = () => ({ isLoaded: true, isSignedIn: true, user });
export const useAuth = () => ({ isLoaded: true, isSignedIn: true, userId: user.id, getToken: async () => null });
export const useClerk = () => ({ signOut: async () => {}, openUserProfile: () => {}, session: null });
export const UserButton = () => (
  <span aria-hidden style={{ display: "inline-block", width: 28, height: 28, borderRadius: "50%", background: "currentColor", opacity: 0.25 }} />
);
export const SignIn = () => null;
