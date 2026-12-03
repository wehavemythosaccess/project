import Link from "next/link";
import Chrome from "@/components/Chrome";
import Compare from "@/components/Compare";
import ControlPreview from "@/components/ControlPreview";
import Demo from "@/components/Demo";
import HowItWorks from "@/components/HowItWorks";
import NetworkFlow from "@/components/NetworkFlow";
import ShaderBackground from "@/components/ShaderBackground";
import SiteHeader from "@/components/SiteHeader";
import SupplierInsights from "@/components/SupplierInsights";
import "./landing.css";

// What the demo below does with the sample board.
const FACTS = [
  ["1", "order", "for the whole board, instead of a cart per distributor"],
  ["67", "lines", "on the sample board, sourced in about ten seconds"],
  ["3", "priorities", "cheapest, best or fastest, switched with one click"],
  ["1", "checkout", "for every supplier, through Creem"],
] as const;

export default function Page() {
  return (
    <>
      <ShaderBackground />
      <Chrome />
      <SiteHeader />

      <main>
        <section id="intro" className="hero">
          <div className="hero-top label enter">
            <p>
              Hardware
              <br />
              shipped like software
            </p>
            <p>
              Upload a board.
              <br />
              Order every part with one click.
            </p>
          </div>
          <h1 className="enter">
            <span className="wordmark ink">Sourcery</span>
          </h1>
        </section>

        <div className="pro">
          <section className="pro-section pro-lead">
            <p className="lead reveal">
              Software ships in minutes. Hardware waits for the one part that went out of stock or
              arrived two weeks late. Sourcery turns a board file into one complete order, with one
              price, one checkout and one place to track it.
            </p>
            <p className="lead lead-second reveal">
              Every order teaches us what really arrives on time. Suppliers get that picture back,
              with advice on where to improve.
            </p>
          </section>

          <section id="how" className="pro-section pinned">
            <HowItWorks />
          </section>

          <section className="band statement">
            <div className="pro-section">
              <h2>
                You upload the board.
                <br />
                We handle everything after it.
              </h2>
            </div>
          </section>

          <section className="pro-section demo-section">
            <p className="eyebrow">Demo</p>
            <h2>Order a real board.</h2>
            <p className="body">
              The sample is an open-source motor driver. Prices, suppliers and delays are simulated.
            </p>
            <div id="demo">
              <Demo />
            </div>
          </section>

          <section className="pro-section results">
            <p className="eyebrow">In the demo</p>
            <h2>
              Same board.
              <br />
              Less work.
            </h2>
            <ul className="facts-grid">
              {FACTS.map(([value, unit, text]) => (
                <li key={unit}>
                  <p className="fact-value">
                    {value} <span>{unit}</span>
                  </p>
                  <p>{text}</p>
                </li>
              ))}
            </ul>
          </section>

          <section id="network" className="band network">
            <div className="pro-section">
              <p className="eyebrow">The network</p>
              <h2>Every order makes the next one safer.</h2>
              <p className="band-note">
                Order lines go out to suppliers, and what happened to them comes back: what arrived
                on time, what slipped, what had to be rescued. That record steers the next order
                and tells each supplier where they lose business.
              </p>
              <NetworkFlow />
            </div>
          </section>

          <section id="suppliers" className="pro-section">
            <p className="eyebrow">For suppliers</p>
            <h2>
              We see the whole order.
              <br />
              You get the part you were missing.
            </h2>
            <p className="body">
              A distributor sees its own sales. We see every line of the board, who delivered it and
              when. Suppliers who work with us get that view of their own performance, and our
              advice on what to change.
            </p>
            <SupplierInsights />
          </section>

          <section className="pro-section pinned">
            <ControlPreview />
          </section>

          <section id="why" className="pro-section">
            <Compare />
          </section>

          <section id="contact" className="band closing">
            <div className="pro-section">
              <h2>Send us your next board.</h2>
              <p className="band-note">Upload it in the demo and see the whole order in a minute.</p>
              <div className="closing-actions">
                <a className="pro-btn" href="#demo">
                  Try the demo
                </a>
                <Link className="pro-btn ghost" href="/dashboard/suppliers">
                  I supply parts: see a report
                </Link>
              </div>
            </div>
            <footer className="pro-footer">
              <span>© Sourcery 2026</span>
              <span>Sample board: ODRI uDriver v3, BSD-3-Clause</span>
              <a href="https://github.com/wehavemythosaccess/project">GitHub</a>
              <a href="#intro">Back to top</a>
            </footer>
          </section>
        </div>
      </main>
    </>
  );
}
