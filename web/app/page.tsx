import Link from "next/link";
import Chrome from "@/components/Chrome";
import Demo from "@/components/Demo";
import HowItWorks from "@/components/HowItWorks";
import ShaderBackground from "@/components/ShaderBackground";
import SiteHeader from "@/components/SiteHeader";
import "./landing.css";

// What the demo below does with the sample board.
const FACTS = [
  ["1", "order", "for the whole board, instead of a cart per distributor"],
  ["67", "lines", "on the sample board, sourced in about ten seconds"],
  ["3", "priorities", "cheapest, best or fastest, switched with one click"],
  ["1", "checkout", "for every supplier, through Creem"],
] as const;

// [topic, buying yourself, with Sourcery, state of the feature today]
const COMPARE = [
  ["Ordering", "A cart per distributor, filled part by part", "The whole board in one order", "In demo"],
  ["Price or speed", "Compare tabs and shipping tables by hand", "Cheapest, best or fastest, per order", "In demo"],
  ["Supply risk", "You find out when a part is out of stock", "A reliability index per component, built on Keenable", "Simulated"],
  ["Tracking", "One tracking page per parcel", "One list, each line on track or late", "In demo"],
  ["Late parts", "The build waits", "Rescue order by express before it stalls", "In demo"],
  ["Guarantee", "None", "Money back when a part misses its date", "Planned"],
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
          <div className="hero-bottom label enter">
            <span>(Scroll)</span>
            <span>Hardware shipped like software</span>
          </div>
        </section>

        <div className="pro">
          <section className="pro-section pro-lead">
            <p className="lead reveal">
              Software ships in minutes. Hardware waits for the one part that went out of stock or
              arrived two weeks late. Sourcery turns a board file into one complete order, with one
              price, one checkout and one place to track it.
            </p>
          </section>

          <section id="how" className="pro-section">
            <p className="eyebrow">How it works</p>
            <h2>From board file to your bench.</h2>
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

          <section id="demo" className="pro-section">
            <p className="eyebrow">Demo</p>
            <h2>Order a real board.</h2>
            <p className="body">
              The sample is an open-source motor driver. Prices, suppliers and delays are simulated.
            </p>
            <Demo />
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

          <section className="pro-section visibility">
            <p className="eyebrow">Visibility</p>
            <h2>Every order, in one view.</h2>
            <p className="body">
              Orders, late lines, spending and supplier performance in one place, with the rules
              that decide when a part gets rescued.
            </p>
            <Link className="frame" href="/dashboard" aria-label="Open the control center">
              <iframe src="/dashboard" title="Control center preview" loading="lazy" tabIndex={-1} />
            </Link>
            <p className="frame-note">Live preview on sample data. Click to open the control center.</p>
          </section>

          <section id="why" className="pro-section">
            <p className="eyebrow center">Why teams switch</p>
            <h2 className="center">One order for everything on the board.</h2>
            <div className="compare" role="table">
              <div className="compare-row compare-head" role="row">
                <span role="columnheader" />
                <span role="columnheader">Buying parts yourself</span>
                <span role="columnheader" className="with">
                  With Sourcery
                </span>
              </div>
              {COMPARE.map(([topic, alone, withUs, state]) => (
                <div key={topic} className="compare-row" role="row">
                  <strong role="rowheader">{topic}</strong>
                  <span role="cell" className="alone">
                    {alone}
                  </span>
                  <span role="cell" className="ours">
                    {withUs}
                    <em>{state}</em>
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section id="contact" className="band closing">
            <div className="pro-section">
              <h2>Send us your next board.</h2>
              <p className="band-note">Upload it in the demo and see the whole order in a minute.</p>
              <a className="pro-btn" href="#demo">
                Try the demo
              </a>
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
