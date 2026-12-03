import Link from "next/link";
import "./about.css";

export const metadata = { title: "Sourcery · About us" };

// Who built it: GitHub handle and LinkedIn profile name.
const TEAM: { name: string; work: string; github: string; linkedin: string }[] = [
  { name: "Ryan Fuchs", work: "Website, demo and control center", github: "ryanfuchs", linkedin: "ryan-neil-fuchs" },
  { name: "Rufus Spyra", work: "Sourcing backend", github: "strau0106", linkedin: "rufus-spyra-37a764361" },
  { name: "Severin Weder", work: "Checkout and ordering", github: "seweder", linkedin: "severin-weder" },
  { name: "Lorin Urbantat", work: "3D board studio", github: "Bruol", linkedin: "bruol" },
];

export default function AboutPage() {
  return (
    <div className="about">
      <header className="about-top">
        <Link href="/" className="about-brand">
          Sourcery
        </Link>
        <Link href="/#demo" className="about-cta">
          Try the demo
        </Link>
      </header>

      <main>
        <h1>About us</h1>
        <p className="about-lead">
          Four of us built Sourcery at the Arctic Express Hackathon in Helsinki in December 2026.
          The idea: upload a board and get one order for every part on it.
        </p>

        <figure>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/team.jpg"
            alt="The four members of the Sourcery team pointing at an opened laptop that shows its circuit board"
            width={2000}
            height={1333}
          />
          <figcaption>
            Photo:{" "}
            <a href="https://www.linkedin.com/in/santeri-kalinen-0b6a83335/" target="_blank" rel="noreferrer">
              Santeri Kalinen
            </a>
          </figcaption>
        </figure>

        <h2>The team</h2>
        <ul className="about-team">
          {TEAM.map((person) => (
            <li key={person.github}>
              <strong>{person.name}</strong>
              <span>{person.work}</span>
              <span className="about-links">
                <a href={`https://github.com/${person.github}`} target="_blank" rel="noreferrer">
                  GitHub
                </a>
                <a href={`https://www.linkedin.com/in/${person.linkedin}/`} target="_blank" rel="noreferrer">
                  LinkedIn
                </a>
              </span>
            </li>
          ))}
        </ul>
      </main>

      <footer className="about-footer">
        <span>© Sourcery 2026</span>
        <a href="https://iterate.inc/arctic-express-hackathon" target="_blank" rel="noreferrer">
          Built at
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/arctic-express.png" alt="Arctic Express Hackathon" width={80} height={27} />
        </a>
        <a href="https://github.com/wehavemythosaccess/project">GitHub</a>
      </footer>
    </div>
  );
}
