"use client";

import { useEffect, useRef, useState } from "react";

interface Step {
  title: string;
  who: "You" | "Sourcery";
  text: string;
  /** Example screen shown next to the step. */
  card: { kicker: string; title: string; tag: string; rows: [string, string][]; action?: string };
}

const STEPS: Step[] = [
  {
    title: "Upload",
    who: "You",
    text: "Drop a board export: a placement file or a zip from your CAD tool. Any KiCad project works.",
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
    text: "Every part on the board is matched to suppliers while you watch it appear in 3D.",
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
        ["Cheapest", "€39.65"],
        ["Best", "€63.95"],
        ["Fastest", "€88.25"],
      ],
    },
  },
  {
    title: "Pay",
    who: "Sourcery",
    text: "One checkout for every part on the board, handled through Creem.",
    card: {
      kicker: "Checkout",
      title: "€63.95",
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

/** Steps on the right; the example screen on the left follows the step in view. */
export default function HowItWorks() {
  const [active, setActive] = useState(0);
  const items = useRef<(HTMLLIElement | null)[]>([]);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(Number((entry.target as HTMLElement).dataset.index));
        }
      },
      { rootMargin: "-45% 0px -45% 0px" },
    );
    items.current.forEach((el) => el && observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const { card } = STEPS[active];

  return (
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
      </div>
      <ol className="how-steps">
        {STEPS.map((step, i) => (
          <li
            key={step.title}
            data-index={i}
            ref={(el) => {
              items.current[i] = el;
            }}
            className={i === active ? "on" : undefined}
            onMouseEnter={() => setActive(i)}
          >
            <span className="step-no">{String(i + 1).padStart(2, "0")}</span>
            <div>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
            </div>
            <span className={`who${step.who === "You" ? " you" : ""}`}>{step.who}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
