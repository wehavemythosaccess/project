import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import { IBM_Plex_Sans, Inter } from "next/font/google";
import "./globals.css";

// Variable Inter with the optical-size axis: large type switches to the display cut.
const font = Inter({ subsets: ["latin"], axes: ["opsz"] });
// Used below the hero and in the control center.
const plex = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-plex" });

export const metadata: Metadata = {
  title: "Sourcery · Hardware shipped like software",
  description:
    "Upload a board, watch every part get sourced in 3D, and order the whole bill of materials with one click.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={`${font.className} ${plex.variable}`}>
        <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-in" afterSignOutUrl="/">
          {children}
        </ClerkProvider>
      </body>
    </html>
  );
}
