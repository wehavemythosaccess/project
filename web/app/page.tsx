import Link from "next/link";
import Chrome from "@/components/Chrome";
import Demo from "@/components/Demo";
import ShaderBackground from "@/components/ShaderBackground";
import "./landing.css";

const NAV = [
  ["How it works", "#how"],
  ["Demo", "#demo"],
  ["Why Sourcery", "#why"],
  ["Control center", "/dashboard"],
] as const;

const STEPS = [
  ["Upload", "You", "Drop a board export: placements or a zip from your CAD tool."],
  ["Source", "Sourcery", "Every part on the board is matched to suppliers while you watch it in 3D."],
  ["Choose", "You", "Cheapest, best or fastest. One switch reprices the whole bill of materials."],
  ["Pay", "Sourcery", "One checkout for every part, handled through Creem."],
  ["Track", "Sourcery", "Each line shows whether it is on track. Late parts are reordered by express."],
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
      <header className="header label">
        <a href="#intro" className="brand">
          Sourcery
        </a>
        <nav>
          {NAV.map(([text, href]) => (
            <a key={href} href={href}>
              {text}
            </a>
          ))}
        </nav>
        <a href="#demo" className="cta">
          Try the demo
        </a>
      </header>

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
            <ol className="steps">
              {STEPS.map(([title, who, text], i) => (
                <li key={title} className="reveal">
                  <span className="step-no">{String(i + 1).padStart(2, "0")}</span>
                  <h3>{title}</h3>
                  <span className={`who${who === "You" ? " you" : ""}`}>{who}</span>
                  <p>{text}</p>
                </li>
              ))}
            </ol>
          </section>

          <section id="demo" className="band">
            <div className="pro-section">
              <p className="eyebrow">Demo</p>
              <h2>Order a real board.</h2>
              <p className="band-note">
                The sample is an open-source motor driver. Prices, suppliers and delays are
                simulated.
              </p>
            </div>
            <div className="band-demo">
              <Demo />
            </div>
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

          <section className="pro-section split">
            <div>
              <p className="eyebrow">Control center</p>
              <h2>Every order, in one view.</h2>
              <p className="body">
                Orders, late lines, spending and supplier performance in one place, with the rules
                that decide when a part gets rescued. Runs on sample data today.
              </p>
              <Link className="pro-btn" href="/dashboard">
                Open the control center
              </Link>
            </div>
            <ul className="facts">
              <li>
                <strong>Orders</strong>
                <span>Every line with supplier, promised date and status</span>
              </li>
              <li>
                <strong>Tracking</strong>
                <span>Late lines and one-click rescue orders</span>
              </li>
              <li>
                <strong>Spending</strong>
                <span>Volume, margin and rescue costs</span>
              </li>
              <li>
                <strong>Suppliers</strong>
                <span>On-time share and advice to pass on</span>
              </li>
            </ul>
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
