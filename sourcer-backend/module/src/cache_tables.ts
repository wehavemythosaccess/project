// Line cache: a BOM line that an earlier run sourced is replayed from that run's rows instead of
// being sent to Keenable again. Reducers (`plan_cache`, `replay_line`) are in index.ts.
import { table, t } from 'spacetimedb/server';

// Where the newest good result of a part is stored. Written when a run ends, for every line whose
// shard is done, whose stages all ended and whose verdict is not NO_DATA.
export const lineCache = table(
  { name: 'line_cache', public: true },
  {
    key: t.string().primaryKey(), // see cacheKey(): kind, part term, need quantity, destination
    runId: t.string().index('btree'), // run that holds the rows
    lineId: t.u32(),
    cachedAt: t.timestamp(), // when that run ended: the age of the offers
  }
);

// The lines of a run that are answered from the cache, written by `plan_cache` while the run is queued.
export const cachedLine = table(
  { name: 'cached_line', public: true },
  {
    id: t.string().primaryKey(), // `${runId}:${lineId}`
    runId: t.string().index('btree'),
    lineId: t.u32(),
    sourceRunId: t.string(),
    sourceLineId: t.u32(),
    cachedAt: t.timestamp(), // copied from line_cache
    replayed: t.bool(), // true once `replay_line` copied the rows
  }
);

export const cacheTables = { lineCache, cachedLine };

/** Lines with the same key have the same answer: offers are priced for the need quantity and the destination. */
export function cacheKey(kind: string, mpn: string, needQty: number, destination: string): string {
  const term = mpn.trim().toLowerCase().replace(/\s+/g, ' ');
  return `${kind === 'generic' ? 'generic' : 'mpn'}|${term}|${needQty}|${destination.trim().toUpperCase()}`;
}
