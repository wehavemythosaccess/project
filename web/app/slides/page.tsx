import type { Metadata } from "next";
import { IBM_Plex_Mono, Inter } from "next/font/google";
import Deck from "./Deck";
import "./slides.css";

// The deck's display face; the layout loads Inter without a CSS variable.
const display = Inter({ subsets: ["latin"], axes: ["opsz"], variable: "--font-display" });
const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: "500", variable: "--font-mono" });

export const metadata: Metadata = { title: "Sourcery · Pitch" };

export default function SlidesPage() {
  return (
    <div className={`${display.variable} ${mono.variable}`}>
      <Deck />
    </div>
  );
}
