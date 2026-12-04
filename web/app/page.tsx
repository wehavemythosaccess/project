import Link from "next/link";
import Chrome from "@/components/Chrome";
import Compare from "@/components/Compare";
import ControlPreview from "@/components/ControlPreview";
import LandingDemo from "@/components/LandingDemo";
import HowItWorks from "@/components/HowItWorks";
import ShaderBackground from "@/components/ShaderBackground";
import SiteFooter from "@/components/SiteFooter";
import SiteHeader from "@/components/SiteHeader";
import SponsorBand from "@/components/SponsorBand";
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
          </div>
          <h1 className="enter">
            <span className="wordmark ink" data-mark>
              Sourcery
            </span>
          </h1>
          <a
            className="hero-credit label enter"
            href="https://iterate.inc/arctic-express-hackathon"
            target="_blank"
            rel="noreferrer"
          >
            Built at
            <img src="/arctic-express-hero.png" alt="Arctic Express Hackathon, by Aaltoes and Iterate" width={1085} height={362} />
          </a>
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

          <SponsorBand />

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
            <p className="eyebrow">Example · simulated prices</p>
            <h2>See a real board sourced.</h2>
            <p className="body">
              The sample is an open-source motor driver. Its parts are real; suppliers, prices and
              dates in this example are simulated. Sign in to source and order your own board.
            </p>
            <div id="demo">
              <LandingDemo />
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

          <section id="agents" className="pro-section agents">
            <div>
              <p className="eyebrow">For agents</p>
              <h2>Let your agent order the board.</h2>
              <p className="body">
                Sourcery is an MCP server. Codex, Claude Code or Cursor sign in once with your
                account, send the bill of materials, compare the plans and place the order. You
                confirm the plan and pay the checkout yourself.
              </p>
              <Link className="pro-btn" href="/dashboard/mcp">
                Connect your agent
              </Link>
            </div>
            <div className="agents-term" aria-label="An agent ordering a board through Sourcery">
              <p className="agents-cmd">
                <span>$</span> codex mcp add sourcery --url …/route/mcp
              </p>
              <p className="agents-you">Source the parts for my motor driver and order the cheapest plan.</p>
              <p className="agents-tool">source_bom · 67 lines</p>
              <p className="agents-tool">get_quote · ready</p>
              <p className="agents-bot">Cheapest €412, best €438, fastest €471. 2 lines unavailable. Order the cheapest?</p>
              <p className="agents-you">Yes.</p>
              <p className="agents-tool">place_order · checkout link sent</p>
            </div>
          </section>

          <section id="suppliers" className="pro-section">
            <p className="eyebrow">For suppliers</p>
            <h2>
              See where your orders get stuck.
            </h2>
            <p className="body">
              A distributor sees its own sales. We see every line of the board, who delivered it,
              when, and at what price. So we can show a supplier the regions where delivery takes
              too long, where customers pay too much, and where a supply center would win the
              region back.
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
            <SiteFooter top="intro" home />
          </section>
        </div>
      </main>
    </>
  );
}
