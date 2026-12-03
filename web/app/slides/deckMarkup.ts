// Slides 2 to 4 of the pitch deck as static markup. Slide 1 is the landing hero, rendered by Deck.tsx.
// Builds: elements with data-step appear one click at a time; .draw strokes draw on with their slide.
export const DECK_MARKUP = `
<!-- ============ 0 TITLE: the landing hero renders behind this slide; this copy only shows in the overview ============ -->
<section class="slide dark" id="s0" data-section="-1">
  <svg width="0" height="0" style="position:absolute" aria-hidden="true">
    <filter id="deck-goo" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.5"/><feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 26 -11"/></filter>
  </svg>
  <div class="thumb-title">
    <div class="hero-top-t">Hardware<br>shipped like software</div>
    <div class="wm">
      <svg viewBox="6 12 52 40" aria-hidden="true"><g filter="url(#deck-goo)" fill="none" stroke="#f1f1f1" stroke-linecap="round" stroke-width="8.5"><path d="M12 25c7-10 14-10 20 0s13 10 20 0"/><path d="M12 39c7-10 14-10 20 0s13 10 20 0"/></g></svg>
      <span>Sourcery</span>
    </div>
  </div>
</section>

<!-- ============ 2 PROBLEM ============ -->
<section class="slide light" id="s2" data-section="0">
  <div class="sheet">
    <div class="topbar"><div class="brand">Sourcery</div><div class="track"><span>Problem</span><span>Solution</span><span>Team</span></div></div>
    <div class="head">
      <div class="kicker" style="color:var(--late)">Problem</div>
      <h1>One PCB.<br>1,000 parts.<br>Weeks.</h1>
    </div>

    <!-- Market: Fortune Business Insights, PCB market — USD 74.12B (2025) to USD 126.93B (2034), 6.4% CAGR.
         https://www.fortunebusinessinsights.com/printed-circuit-board-market-104947
         Constant 5% share: 3.71B (2025) -> 6.35B (2034). -->
    <div class="market b" data-step="8">
      <div class="kicker">PCB market</div>
      <div class="mrow">
        <div><div class="big"><span data-count="74">$74B</span></div><div class="yr">2025</div></div>
        <div class="arr">→</div>
        <div><div class="big"><span data-count="127">$127B</span></div><div class="yr">2034</div></div>
      </div>
      <div class="mbar"><i></i></div>
      <div class="mshare">5% = $3.7B → $6.3B</div>
    </div>

    <svg viewBox="0 0 1250 960" aria-label="One board ordered from six distributors, with delays, missing stock, old parts, obsolete parts and partial supply">
      <!-- edges from board (center-left) to suppliers (right column) -->
      <g id="edges">
        <path class="edge draw" d="M330 480 C 560 480, 560 110, 760 110"/>
        <path class="edge draw" d="M330 480 C 560 480, 560 260, 760 260"/>
        <path class="edge draw" d="M330 480 C 560 480, 560 410, 760 410"/>
        <path class="edge draw hot" d="M330 480 C 560 480, 560 560, 760 560"/>
        <path class="edge draw hot" d="M330 480 C 560 480, 560 710, 760 710"/>
        <path class="edge draw" d="M330 480 C 560 480, 560 860, 760 860"/>
      </g>

      <!-- the board -->
      <g transform="translate(40 330)">
        <rect width="300" height="300" rx="22" fill="#0f5132"/>
        <rect x="14" y="14" width="272" height="272" rx="14" fill="none" stroke="#2f7a52" stroke-width="3"/>
        <g stroke="#c8a85a" stroke-width="4" fill="none" opacity=".9">
          <path d="M60 70 H140 V120"/><path d="M60 230 H120 V180"/><path d="M240 60 V110 H190"/>
          <path d="M240 240 H200 V190"/><path d="M150 250 V200"/><path d="M40 150 H105"/>
        </g>
        <rect x="105" y="110" width="90" height="90" rx="6" fill="#14161b"/>
        <g fill="#c8a85a">
          <circle cx="60" cy="70" r="8"/><circle cx="60" cy="230" r="8"/><circle cx="240" cy="60" r="8"/>
          <circle cx="240" cy="240" r="8"/><circle cx="150" cy="250" r="8"/><circle cx="40" cy="150" r="8"/>
        </g>
        <rect x="215" y="135" width="40" height="22" rx="3" fill="#2b2f36"/>
        <rect x="35" y="190" width="40" height="22" rx="3" fill="#2b2f36"/>
      </g>

      <!-- suppliers -->
      <g class="b" data-step="1">
        <g transform="translate(760 70)"><rect class="node" width="230" height="80" rx="18"/><text class="sup" x="28" y="52">DigiKey</text></g>
        <g transform="translate(760 220)"><rect class="node" width="230" height="80" rx="18"/><text class="sup" x="28" y="52">Mouser</text></g>
        <g transform="translate(760 370)"><rect class="node" width="230" height="80" rx="18"/><text class="sup" x="28" y="52">LCSC</text></g>
        <g transform="translate(760 520)"><rect class="node" width="230" height="80" rx="18"/><text class="sup" x="28" y="52">Farnell</text></g>
        <g transform="translate(760 670)"><rect class="node" width="230" height="80" rx="18"/><text class="sup" x="28" y="52">TME</text></g>
        <g transform="translate(760 820)"><rect class="node" width="230" height="80" rx="18"/><text class="sup" x="28" y="52">Arrow</text></g>
      </g>

      <!-- issues, one per press -->
      <g class="b" data-step="2">
        <g transform="translate(1030 110)">
          <circle r="22" fill="none" stroke="var(--warn)" stroke-width="5"/>
          <path d="M0 -11 V0 L8 6" stroke="var(--warn)" stroke-width="5" fill="none" stroke-linecap="round"/>
          <text class="tag" x="40" y="11" fill="var(--warn)">+3 wk</text>
        </g>
      </g>
      <g class="b" data-step="3">
        <g transform="translate(1030 410)">
          <path d="M-16 -16 L16 16 M16 -16 L-16 16" stroke="var(--late)" stroke-width="6" stroke-linecap="round"/>
          <text class="tag" x="40" y="11" fill="var(--late)">0 stock</text>
        </g>
      </g>
      <!-- old part -->
      <g class="b hot" data-step="4">
        <g transform="translate(1030 560)">
          <path d="M-15 -22 H15 M-15 22 H15 M-12 -22 C-12 -4, 12 4, 12 22 M12 -22 C12 -4, -12 4, -12 22" stroke="var(--late)" stroke-width="5" fill="none" stroke-linecap="round"/>
          <text class="tag" x="40" y="11" fill="var(--late)">Old part</text>
        </g>
      </g>
      <!-- obsolete part -->
      <g class="b hot" data-step="5">
        <g transform="translate(1030 710)">
          <circle r="22" fill="none" stroke="var(--late)" stroke-width="5"/>
          <path d="M-15 15 L15 -15" stroke="var(--late)" stroke-width="5" stroke-linecap="round"/>
          <text class="tag" x="40" y="11" fill="var(--late)">Obsolete</text>
        </g>
      </g>
      <g class="b" data-step="6">
        <g transform="translate(1030 860)">
          <rect x="-22" y="-14" width="48" height="28" rx="6" fill="none" stroke="var(--late)" stroke-width="4"/>
          <rect x="-22" y="-14" width="19" height="28" rx="6" fill="var(--late)"/>
          <text class="tag" x="40" y="11" fill="var(--late)">40 / 100</text>
        </g>
      </g>
      <g class="b focus-step" data-step="7"></g>
    </svg>
  </div>
</section>

<!-- ============ 3 SOLUTION ============ -->
<section class="slide light" id="s3" data-section="1">
  <div class="sheet">
    <div class="topbar"><div class="brand">Sourcery</div><div class="track"><span>Problem</span><span>Solution</span><span>Team</span></div></div>
    <div class="head">
      <div class="kicker" style="color:var(--blue)">Solution</div>
      <h1 style="margin-top:20px">Upload the board. We handle the rest.</h1>
    </div>

    <div class="flow">
      <svg viewBox="0 0 1792 400" aria-label="Upload a board, Keenable searches all suppliers across five parallel accounts, choose cheapest, best or fastest, pay in one checkout through Creem">
        <!-- 1 upload -->
        <g class="b" data-step="1">
          <g transform="translate(0 60)">
            <rect width="280" height="280" rx="28" fill="#f4f5f7"/>
            <g transform="translate(90 46)">
              <path d="M0 0 H70 L100 30 V120 H0 Z" fill="#fff" stroke="var(--ink)" stroke-width="5" stroke-linejoin="round"/>
              <path d="M70 0 V30 H100" fill="none" stroke="var(--ink)" stroke-width="5" stroke-linejoin="round"/>
              <path d="M50 95 V50 M32 66 L50 48 L68 66" stroke="var(--blue)" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
            </g>
            <text class="step-lbl" x="140" y="226" text-anchor="middle">Upload design</text>
          </g>
        </g>

        <path class="edge draw" data-step="2" d="M296 200 H362" style="stroke:var(--ink)"/>
        <path class="b" data-step="2" d="M350 188 L366 200 L350 212" fill="none" stroke="var(--ink)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>

        <!-- 2 keenable search: 5 parallel lanes -->
        <g class="b" data-step="2">
          <g transform="translate(380 0)">
            <rect width="560" height="400" rx="28" fill="var(--black)"/>
            <image href="/slides/keenable-white.svg" x="44" y="30" width="245" height="44" aria-label="Keenable"/>
            <text x="44" y="118" font-size="26" fill="rgba(255,255,255,.6)">searches every supplier</text>
            <g transform="translate(44 150)">
              <g><rect width="472" height="26" rx="7" fill="rgba(255,255,255,.08)"/><rect class="lane" width="472" height="26" rx="7" fill="var(--blue)" style="--d:0s"/></g>
              <g transform="translate(0 36)"><rect width="472" height="26" rx="7" fill="rgba(255,255,255,.08)"/><rect class="lane" width="472" height="26" rx="7" fill="var(--blue)" style="--d:.12s"/></g>
              <g transform="translate(0 72)"><rect width="472" height="26" rx="7" fill="rgba(255,255,255,.08)"/><rect class="lane" width="472" height="26" rx="7" fill="var(--blue)" style="--d:.24s"/></g>
              <g transform="translate(0 108)"><rect width="472" height="26" rx="7" fill="rgba(255,255,255,.08)"/><rect class="lane" width="472" height="26" rx="7" fill="var(--blue)" style="--d:.36s"/></g>
              <g transform="translate(0 144)"><rect width="472" height="26" rx="7" fill="rgba(255,255,255,.08)"/><rect class="lane" width="472" height="26" rx="7" fill="var(--blue)" style="--d:.48s"/></g>
            </g>
            <text x="44" y="364" font-family="var(--display)" font-weight="700" font-size="30" fill="#fff">5 accounts in parallel</text>
          </g>
        </g>

        <path class="edge draw" data-step="3" d="M956 200 H1022" style="stroke:var(--ink)"/>
        <path class="b" data-step="3" d="M1010 188 L1026 200 L1010 212" fill="none" stroke="var(--ink)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>

        <!-- 3 three plans -->
        <g class="b" data-step="3">
          <g transform="translate(1040 0)">
            <g><rect width="330" height="120" rx="24" fill="#f4f5f7"/><text class="step-lbl" x="36" y="74" font-size="40">Cheapest</text></g>
            <g transform="translate(0 140)"><rect width="330" height="120" rx="24" fill="#f4f5f7"/><text class="step-lbl" x="36" y="74" font-size="40">Best</text></g>
            <g transform="translate(0 280)"><rect width="330" height="120" rx="24" fill="#f4f5f7"/><text class="step-lbl" x="36" y="74" font-size="40">Fastest</text></g>
          </g>
        </g>

        <path class="edge draw" data-step="4" d="M1386 200 H1452" style="stroke:var(--ink)"/>
        <path class="b" data-step="4" d="M1440 188 L1456 200 L1440 212" fill="none" stroke="var(--ink)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>

        <!-- 4 one checkout via Creem -->
        <g class="b" data-step="4">
          <g transform="translate(1470 0)">
            <rect width="322" height="400" rx="28" fill="var(--blue)"/>
            <g transform="translate(101 92)">
              <rect width="120" height="84" rx="12" fill="none" stroke="#fff" stroke-width="5"/>
              <rect y="20" width="120" height="16" fill="#fff"/>
              <rect x="16" y="56" width="34" height="10" rx="3" fill="#fff"/>
            </g>
            <text x="161" y="268" text-anchor="middle" font-family="var(--display)" font-weight="800" font-size="44" fill="#fff">1 checkout</text>
            <image href="/slides/creem-white.svg" x="71" y="300" width="180" height="39" aria-label="Creem"/>
          </g>
        </g>
      </svg>
    </div>

    <div class="bottom">
      <!-- guarantee: late line reordered by express -->
      <div class="card b" data-step="5">
        <h2>Late part?<br>Auto-reordered<br>by express.</h2>
        <svg viewBox="0 0 400 200" width="360" aria-hidden="true">
          <line x1="0" y1="190" x2="400" y2="190" stroke="#c9ced6" stroke-width="3"/>
          <line x1="300" y1="0" x2="300" y2="200" stroke="var(--ink)" stroke-width="3" stroke-dasharray="6 8"/>
          <rect x="0" y="34" width="380" height="40" rx="10" fill="var(--late)" opacity=".9"/>
          <rect class="grow" x="0" y="110" width="220" height="40" rx="10" fill="var(--good)"/>
        </svg>
      </div>
      <!-- supplier ranking -->
      <div class="card b" data-step="6">
        <h2>Suppliers ranked<br>by reliability.<br>Risk, visible.</h2>
        <svg viewBox="0 0 400 200" width="360" aria-hidden="true">
          <rect class="grow" x="0" y="0"   width="380" height="30" rx="8" fill="var(--ink)"/>
          <rect class="grow" x="0" y="42"  width="330" height="30" rx="8" fill="var(--ink)"/>
          <rect class="grow" x="0" y="84"  width="270" height="30" rx="8" fill="var(--ink)"/>
          <rect class="grow" x="0" y="126" width="190" height="30" rx="8" fill="var(--ink)"/>
          <rect class="grow" x="0" y="168" width="110" height="30" rx="8" fill="var(--late)"/>
        </svg>
      </div>
    </div>
  </div>
</section>

<!-- ============ 1 TEAM ============ -->
<section class="slide dark" id="s1" data-section="2">
  <div class="topbar"><div class="brand">Sourcery</div><div class="track"><span>Problem</span><span>Solution</span><span>Team</span></div></div>
  <div class="copy">
    <div class="kicker">ETH Zurich</div>
    <h1>We build<br>boards.</h1>
    <p class="lede">Students who design PCBs and wait on parts.</p>
  </div>
  <div class="photo"><img src="/slides/team.jpg" alt="The Sourcery team holding an opened laptop mainboard"></div>
</section>
`;
