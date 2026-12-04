// Sponsors of the Arctic Express Hackathon, in the order the event page lists them
// (the main sponsors come first). `h` is the drawn height in px, tuned per logo so
// tall marks and thin wordmarks carry the same visual weight.
const SPONSORS: { name: string; file: string; w: number; h: number; draw: number }[] = [
  { name: "Creem", file: "creem.png", w: 656, h: 120, draw: 24 },
  { name: "Keenable", file: "keenable.png", w: 656, h: 120, draw: 26 },
  { name: "Boat", file: "boat.png", w: 428, h: 120, draw: 30 },
  { name: "Verda", file: "verda.png", w: 283, h: 63, draw: 28 },
  { name: "Project A", file: "project-a.png", w: 164, h: 41, draw: 26 },
  { name: "Transition Ventures", file: "transition-ventures.png", w: 992, h: 120, draw: 16 },
  { name: "AWS", file: "aws.png", w: 201, h: 120, draw: 36 },
  { name: "Anthropic", file: "anthropic.svg", w: 1024, h: 115, draw: 16 },
  { name: "Lovable", file: "lovable.png", w: 407, h: 74, draw: 26 },
  { name: "Framer", file: "framer.png", w: 159, h: 43, draw: 24 },
  { name: "Startup Foundation", file: "startup-foundation.png", w: 193, h: 51, draw: 32 },
  { name: "Explore The North", file: "explore-the-north.png", w: 224, h: 65, draw: 36 },
];

function Logos({ hidden = false }: { hidden?: boolean }) {
  return (
    <ul aria-hidden={hidden || undefined}>
      {SPONSORS.map((s) => (
        <li key={s.name}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/sponsors/${s.file}`}
            alt={hidden ? "" : s.name}
            width={Math.round((s.w / s.h) * s.draw)}
            height={s.draw}
          />
        </li>
      ))}
    </ul>
  );
}

/** A strip of sponsor logos that scrolls right to left without stopping. */
export default function SponsorBand() {
  return (
    <section className="sponsor-band" aria-label="Sponsors of the Arctic Express Hackathon">
      <p>
        Built at the{" "}
        <a href="https://iterate.inc/arctic-express-hackathon" target="_blank" rel="noreferrer">
          Arctic Express Hackathon
        </a>
        , sponsored by
      </p>
      {/* The list is drawn twice; the track moves by exactly one list, so the loop has no seam. */}
      <div className="sponsor-view">
        <div className="sponsor-track">
          <Logos />
          <Logos hidden />
        </div>
      </div>
    </section>
  );
}
