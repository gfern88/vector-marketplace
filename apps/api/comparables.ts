import type { DatabaseSync } from 'node:sqlite';
export type Comparable = { title: string; priceCents: number; url: string };
export type Listing = {
  title: string;
  url: string;
  priceCents?: number;
  previousCents?: number;
  description?: string;
  photo?: string;
  comparables?: Comparable[];
  medianCents?: number;
};
function words(text: string) {
  return new Set(
    text
      .toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.filter(
        (w) =>
          w.length > 1 &&
          !['australia', 'used', 'for', 'sale', 'the', 'and', 'with', 'good', 'condition', 'new'].includes(w),
      ),
  );
}
export function compareListings(db: DatabaseSync, items: Listing[], query: string, area: string | null) {
  const now = Date.now();
  const group = JSON.stringify([query.toLowerCase(), area]);
  const upsert = db.prepare(
    'INSERT INTO local_asks(scope,url,title,price,seen) VALUES(?,?,?,?,?) ON CONFLICT(scope,url) DO UPDATE SET title=excluded.title,price=excluded.price,seen=excluded.seen',
  );
  for (const item of items) upsert.run(group, item.url, item.title, item.priceCents ?? null, now);
  db.prepare('DELETE FROM local_asks WHERE seen<?').run(now - 30 * 86400000);
  const asks = db
    .prepare(
      'SELECT title,url,price AS priceCents FROM local_asks WHERE scope=? AND price>0 ORDER BY seen DESC LIMIT 250',
    )
    .all(group) as Comparable[];
  const candidates = asks.map((a) => ({ a, terms: words(a.title) }));
  for (const item of items) {
    const terms = words(item.title);
    if (!terms.size) continue;
    const matches = candidates
      .filter(({ a }) => a.url !== item.url)
      .map(({ a, terms: other }) => {
        const same = [...terms].filter((w) => other.has(w)).length;
        return { a, score: same / Math.max(terms.size, other.size) };
      })
      .filter((x) => x.score >= 0.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((x) => x.a)
      .sort((a, b) => a.priceCents - b.priceCents);
    if (matches.length) item.comparables = matches;
    if (matches.length >= 2) {
      const middle = Math.floor(matches.length / 2);
      item.medianCents = Math.round(
        (matches[middle].priceCents + matches[Math.floor((matches.length - 1) / 2)].priceCents) / 2,
      );
    }
  }
}
