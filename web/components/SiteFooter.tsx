import Link from "next/link";

/** The footer of the public pages. `top` is the id the "Back to top" link jumps to. */
export default function SiteFooter({ top, home = false }: { top: string; home?: boolean }) {
  return (
    <footer className="pro-footer">
      <span>© Sourcery 2026</span>
      {home && <span>Sample board: ODRI uDriver v3, BSD-3-Clause</span>}
      <a className="built-at" href="https://iterate.inc/arctic-express-hackathon" target="_blank" rel="noreferrer">
        Built at
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/arctic-express.png" alt="Arctic Express Hackathon" width={80} height={27} />
      </a>
      {home ? <Link href="/about">About us</Link> : <Link href="/">Home</Link>}
      <a href="https://github.com/wehavemythosaccess/project">GitHub</a>
      <a href={`#${top}`}>Back to top</a>
    </footer>
  );
}
