import Chrome from "@/components/Chrome";
import Demo from "@/components/Demo";
import ShaderBackground from "@/components/ShaderBackground";

const NAV = [
  ["Intro", "#intro"],
  ["About", "#about"],
  ["Demo", "#demo"],
  ["Features", "#features"],
  ["Contact", "#contact"],
  ["Dashboard", "/dashboard"],
] as const;

const FEATURES = [
  ["One-click BOM", "Every part of the project in one order, paid through Creem.", "In demo"],
  ["Cheapest / Best / Fastest", "Trade money against time, per order.", "In demo"],
  ["Supply chain risk", "A reliability index per component, built on Keenable Time Machine.", "Mocked"],
  ["Live tracking", "One list, each line on track or not.", "In demo"],
  ["Rescue orders", "Late parts reordered by express before they stall the build.", "In demo"],
  ["Guaranteed delivery", "Money back when a part misses its date.", "Planned"],
] as const;

export default function Page() {
  return (
    <>
      <ShaderBackground />
      <Chrome />
      <header className="header label">
        <a href="#intro" className="brand">
          Mnemos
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
              procurement
            </p>
            <p>
              Upload a board.
              <br />
              Order every part with one click.
            </p>
          </div>
          <h1 className="enter">
            <span className="wordmark ink">Mnemos</span>
          </h1>
          <div className="hero-bottom label enter">
            <span>(Scroll)</span>
            <span>/01</span>
          </div>
        </section>

        <section id="about" className="section">
          <p className="index label">/02</p>
          <div className="reveal">
            <p className="statement rough-md">
              Mnemos turns a board file into a complete order. Upload your design, watch every
              part get sourced in 3D, choose between cheap and fast, and pay for the whole bill of
              materials with one click.
            </p>
          </div>
          <div className="aside label reveal">
            <p>The problem</p>
            <p className="dim">
              Software is soft. What stalls a hardware project is the one part that stops being
              available, or arrives two weeks late.
            </p>
          </div>
        </section>

        <section id="demo" className="section">
          <p className="index label">/03</p>
          <div className="reveal">
            <h2 className="display rough-lg">The MVP</h2>
          </div>
          <Demo />
        </section>

        <section id="features" className="section">
          <p className="index label">/04</p>
          <p className="label dim">What it does</p>
          <ul className="features">
            {FEATURES.map(([title, text, state]) => (
              <li key={title} className="reveal">
                <h3 className="display-m rough-md">{title}</h3>
                <p className="label">{text}</p>
                <p className="label dim">{state}</p>
              </li>
            ))}
          </ul>
        </section>

        <section id="contact" className="section contact">
          <p className="index label">/05</p>
          <div className="reveal">
            <p className="statement rough-md">
              Building hardware?
              <br />
              Get every part on time.
            </p>
          </div>
          <a className="btn big" href="#demo">
            Try the demo
          </a>
          <div className="outro" aria-hidden>
            <p className="wordmark ink">Mnemos</p>
          </div>
          <footer className="footer label dim">
            <span>©Mnemos 2026</span>
            <span>Sample board: ODRI uDriver v3, BSD-3-Clause</span>
            <a href="https://github.com/wehavemythosaccess/project">GitHub</a>
            <a href="#intro">Back to top</a>
          </footer>
        </section>
      </main>
    </>
  );
}
