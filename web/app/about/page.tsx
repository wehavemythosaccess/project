import Link from "next/link";
import SiteFooter from "@/components/SiteFooter";
import SiteHeader from "@/components/SiteHeader";
import "../landing.css";
import "./about.css";

export const metadata = { title: "Sourcery · About us" };

// Who built it: what each of us studies, GitHub handle and LinkedIn profile name.
const TEAM: { name: string; study: string; github: string; linkedin: string }[] = [
  { name: "Rufus Spyra", study: "Electrical Engineering, ETH Zurich", github: "strau0106", linkedin: "rufus-spyra-37a764361" },
  { name: "Severin Weder", study: "Mechanical Engineering, ETH Zurich", github: "seweder", linkedin: "severin-weder" },
  { name: "Lorin Urbantat", study: "Computer Science, ETH Zurich", github: "Bruol", linkedin: "bruol" },
  { name: "Ryan Fuchs", study: "Computer Science, ETH Zurich", github: "ryanfuchs", linkedin: "ryan-neil-fuchs" },
];

export default function AboutPage() {
  return (
    <>
      <SiteHeader standalone />

      <main id="top" className="pro about">
        <section className="pro-section about-intro">
          <p className="eyebrow">About us</p>
          <h2>We lived the problem.</h2>
          <p className="lead">
            As students at ETH Zurich we built boards, and then we waited. A cart at every
            distributor, one part out of stock, a project standing still.
          </p>
          <p className="body">
            Sourcery is the tool we wanted back then: upload a board, order every part with one
            click. The four of us built it at the Arctic Express Hackathon in Helsinki, December
            2026.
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
        </section>

        <section className="pro-section about-people">
          <p className="eyebrow">The team</p>
          <h2>Four people, one order.</h2>
          <ul className="about-team">
            {TEAM.map((person) => (
              <li key={person.github}>
                <strong>{person.name}</strong>
                <span>{person.study}</span>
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
        </section>

        <section className="band closing">
          <div className="pro-section">
            <h2>Send us your next board.</h2>
            <p className="band-note">Upload it on the order page and watch every part get a price.</p>
            <div className="closing-actions">
              <Link className="pro-btn" href="/dashboard/order">
                Upload a board
              </Link>
              <Link className="pro-btn ghost" href="/dashboard/suppliers">
                I supply parts: see a report
              </Link>
            </div>
          </div>
          <SiteFooter top="top" />
        </section>
      </main>
    </>
  );
}
