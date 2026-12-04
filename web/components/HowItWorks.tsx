"use client";

import { usePinnedSteps } from "./usePinnedSteps";

interface Step {
  title: string;
  who: "You" | "Sourcery";
  text: string;
  /** The partner whose service does this step, and what it does there. */
  partner?: {
    name: string;
    does: string;
    href: string;
    logo: string;
    /** The logo spells the name, so it replaces the written name instead of sitting next to it. */
    wordmark?: boolean;
  };
  /** Example screen shown next to the step. */
  card: { kicker: string; title: string; tag: string; rows: [string, string][]; action?: string };
}

const STEPS: Step[] = [
  {
    title: "Upload",
    who: "You",
    text: "Drop a board export: a placement file or a zip from your PCB design tool. Any KiCad project works.",
    partner: {
      name: "Verda",
      does: "runs the servers that build the 3D model of your board and do the sourcing.",
      href: "https://verda.com",
      logo: "/partners/verda.svg",
      wordmark: true,
    },
    card: {
      kicker: "Board upload",
      title: "udriver-v3.zip",
      tag: "Draft",
      rows: [
        ["Placements", "omodri_laas-all-pos.csv"],
        ["Bill of materials", "67 lines"],
        ["Deliver to", "Zurich, CH"],
      ],
      action: "Source this board",
    },
  },
  {
    title: "Source",
    who: "Sourcery",
    text: "Every part on the board is matched to sellers while you watch it appear in 3D.",
    partner: {
      name: "Keenable",
      does: "searches the web and reads the seller pages for each part: stock, price breaks and delivery dates.",
      href: "https://keenable.ai",
      logo: "/partners/keenable.png",
    },
    card: {
      kicker: "Sourcing",
      title: "41 of 67 lines found",
      tag: "Running",
      rows: [
        ["100nF 0402 × 38", "LCSC"],
        ["DRV8323RS × 2", "Mouser"],
        ["22uF 1210 × 6", "TME"],
      ],
    },
  },
  {
    title: "Choose",
    who: "You",
    text: "Cheapest, best or fastest. One switch reprices the whole bill of materials.",
    card: {
      kicker: "Priority",
      title: "Best",
      tag: "Selected",
      rows: [
        ["Cheapest", "€104.81"],
        ["Best", "€169.04"],
        ["Fastest", "€233.28"],
      ],
    },
  },
  {
    title: "Pay",
    who: "Sourcery",
    text: "One checkout for every part on the board, instead of a cart per distributor.",
    partner: {
      name: "Creem",
      does: "runs the checkout: one payment covers every part and every supplier on the board.",
      href: "https://www.creem.io",
      logo: "/partners/creem.svg",
      wordmark: true,
    },
    card: {
      kicker: "Checkout",
      title: "€169.04",
      tag: "Creem",
      rows: [
        ["Lines", "67"],
        ["Suppliers", "4"],
        ["Payments", "1"],
      ],
      action: "Order everything",
    },
  },
  {
    title: "Track",
    who: "Sourcery",
    text: "Each line shows whether it is on track. Late parts are reordered by express before they stall the build.",
    card: {
      kicker: "Tracking",
      title: "65 of 67 on track",
      tag: "2 late",
      rows: [
        ["74LVC2G17 × 4", "Late, +5 days"],
        ["Rescue order", "Mouser · DHL Express"],
        ["New arrival", "Tomorrow"],
      ],
      action: "Rescue late parts",
    },
  },
];

/** Pinned while scrolling: the steps advance and the example screen on the left follows. */
export default function HowItWorks() {
  const { track, active, go } = usePinnedSteps(STEPS.length);
  const { card, partner } = STEPS[active];

  return (
    <div className="pin-track" ref={track} style={{ "--steps": STEPS.length } as React.CSSProperties}>
      <div className="pin">
        <p className="eyebrow">How it works</p>
        <h2>From board file to your bench.</h2>
        <div className="how">
          <div className="how-media">
            <span className="media-note">Example data</span>
            <div className="mock" key={active}>
              <div className="mock-head">
                <div>
                  <p className="mock-kicker">{card.kicker}</p>
                  <p className="mock-title">{card.title}</p>
                </div>
                <span className="mock-tag">{card.tag}</span>
              </div>
              <dl>
                {card.rows.map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              {card.action && <span className="mock-action">{card.action}</span>}
            </div>
            {partner && (
              <a className="partner" href={partner.href} target="_blank" rel="noreferrer">
                <span>Powered by</span>
                <span className="partner-logo">
                  <img src={partner.logo} alt={partner.wordmark ? partner.name : ""} height={16} />
                </span>
                {partner.wordmark ? <span /> : <strong>{partner.name}</strong>}
                <span>{partner.name} {partner.does}</span>
              </a>
            )}
          </div>
          <ol className="how-steps">
            {STEPS.map((step, i) => (
              <li
                key={step.title}
                className={i === active ? "on" : i < active ? "done" : undefined}
              >
                <button onClick={() => go(i)} aria-current={i === active ? "step" : undefined}>
                  <span className="step-no">{String(i + 1).padStart(2, "0")}</span>
                  <span className="step-main">
                    <span className="step-title">{step.title}</span>
                    <span className="step-text">{step.text}</span>
                  </span>
                  <span className={`who${step.who === "You" ? " you" : ""}`}>
                    {step.who}
                    {step.partner && (
                      <b>
                        {" + "}
                        <img src={step.partner.logo} alt={step.partner.wordmark ? step.partner.name : ""} height={12} />
                        {!step.partner.wordmark && ` ${step.partner.name}`}
                      </b>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
