type Row = readonly [topic: string, without: string, withUs: string, state: string];

// `state` says how real each feature is today.
const ROWS: Row[] = [
  ["Ordering", "A cart per distributor, filled part by part", "The whole board in one order", "In demo"],
  ["Price or speed", "Compare tabs and shipping tables by hand", "Cheapest, best or fastest, per order", "In demo"],
  ["Supply risk", "You find out when a part is out of stock", "A reliability index per component, built on Keenable", "Simulated"],
  ["Tracking", "One tracking page per parcel", "One list, each line on track or late", "In demo"],
  ["Late parts", "The build waits", "Rescue order by express before it stalls", "In demo"],
  ["Guarantee", "None", "Money back when a part misses its date", "Planned"],
];

/** The comparison table: buying parts yourself against ordering through Sourcery. */
export default function Compare() {
  return (
    <>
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
        {ROWS.map(([topic, alone, withUs, state], i) => (
          <div key={topic} className="compare-row swap" role="row" style={{ "--i": i } as React.CSSProperties}>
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
    </>
  );
}
