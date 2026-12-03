import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

// Variable Inter with the optical-size axis: large type switches to the display cut.
const font = Inter({ subsets: ["latin"], axes: ["opsz"] });

export const metadata: Metadata = {
  title: "Mnemos · One-click hardware procurement",
  description:
    "Upload a board, watch every part get sourced in 3D, and order the whole bill of materials with one click.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={font.className}>{children}</body>
    </html>
  );
}
