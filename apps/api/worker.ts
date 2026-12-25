import type { Area } from './australia.ts';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { compareListings, type Listing as Item } from './comparables.ts';
type Result = { state: 'completed' | 'offline' | 'challenge' | 'location' | 'failed'; items?: Item[] };
type Job = {
  id: string;
  query: string;
  state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  dueAt: number;
  items: string;
  review: string | null;
  area: string | null;
};

const retryDelay = 30_000;

function searchItems(items: Item[] | undefined): Item[] {
  if (!Array.isArray(items)) return [];
  const found = new Map<string, Item>();
  for (const item of items) {
    if (!item || typeof item.title !== 'string' || typeof item.url !== 'string') continue;
    try {
      const url = new URL(item.url);
      if (
        url.protocol !== 'https:' ||
        url.origin !== 'https://www.facebook.com' ||
        !/^\/marketplace\/item\/\d+\/?$/.test(url.pathname)
      )
        continue;
      const title = item.title.trim().slice(0, 240);
      const address = url.origin + url.pathname.replace(/\/$/, '') + '/';
      const price = item.priceCents;
      const description =
        typeof item.description === 'string'
          ? item.description
              .slice(0, 360)
              .replace(/https?:\/\/\S+/gi, '')
              .trim()
          : '';
      if (title)
        found.set(address, {
          title,
          url: address,
          ...(description ? { description } : {}),
          ...(typeof price === 'number' && Number.isSafeInteger(price) && price >= 0 && price <= 10000000000
            ? { priceCents: price }
            : {}),
        });
      if (found.size === 50) break;
    } catch {
      continue;
    }
  }
  return [...found.values()];
}

/**
 * One worker owns a workspace DB for its server lifetime. Construct only after
 * the previous owner exits. Interrupted read-only searches can safely requeue.
 * Commands return the current snapshot. Invalid commands throw.
 */
export function createWorker(
  db: DatabaseSync,
  execute: (query: string, area: Area | null, enhanced: boolean) => Promise<Result>,
  permitted: () => Promise<boolean>,
  area?: () => Area | null,
  review?: (
    requestId: string,
    titles: string[],
    details?: { context: string; photos: string[] },
  ) => Promise<unknown>,
  notify?: (alert: { fresh: number; drops: number }) => Promise<void>,
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_asks(scope TEXT,url TEXT,title TEXT,price INTEGER,seen INTEGER,PRIMARY KEY(scope,url));
    CREATE INDEX IF NOT EXISTS local_asks_seen ON local_asks(seen);
    CREATE TABLE IF NOT EXISTS search_schedules(
      id TEXT PRIMARY KEY,query TEXT NOT NULL,query_key TEXT UNIQUE NOT NULL,
      minutes INTEGER NOT NULL CHECK(minutes>=60), next_at INTEGER NOT NULL,
      area TEXT,review TEXT,enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS listing_prices(url TEXT PRIMARY KEY, price INTEGER);
    CREATE TABLE IF NOT EXISTS search_worker_control (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
      paused INTEGER NOT NULL,
      reason TEXT NOT NULL
    );
    INSERT OR IGNORE INTO search_worker_control VALUES(1, 0, '');
    CREATE TABLE IF NOT EXISTS search_worker_jobs (
      id TEXT PRIMARY KEY,
      query TEXT NOT NULL,
      query_key TEXT NOT NULL,
      state TEXT NOT NULL,
      due_at INTEGER NOT NULL,
      items TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS search_worker_schedule ON search_worker_jobs(state,due_at);
    CREATE UNIQUE INDEX IF NOT EXISTS search_worker_active_query
      ON search_worker_jobs(query_key) WHERE state IN ('queued', 'running');
    CREATE UNIQUE INDEX IF NOT EXISTS search_worker_single_running
      ON search_worker_jobs(state) WHERE state = 'running';
    UPDATE search_worker_jobs SET state = 'queued' WHERE state = 'running';
  `);

  if (
    !db
      .prepare('PRAGMA table_info(search_worker_jobs)')
      .all()
      .some((c) => c.name === 'area')
  ) {
    db.exec('ALTER TABLE search_worker_jobs ADD COLUMN area TEXT');
  }
  if (
    !db
      .prepare('PRAGMA table_info(search_worker_jobs)')
      .all()
      .some((c) => c.name === 'review')
  ) {
    db.exec('ALTER TABLE search_worker_jobs ADD COLUMN review TEXT');
  }
  if (
    !db
      .prepare('PRAGMA table_info(search_worker_jobs)')
      .all()
      .some((c) => c.name === 'schedule_id')
  )
    db.exec('ALTER TABLE search_worker_jobs ADD COLUMN schedule_id TEXT');
  // Never re-run a browser search or resubmit a charge on ambiguous shutdown.
  db.prepare(
    "UPDATE search_worker_jobs SET review=? WHERE state='completed' AND review IS NOT NULL AND json_extract(review,'$.status') IN ('pending','running')",
  ).run(JSON.stringify({ status: 'paused', reason: 'dispatch_uncertain' }));
  const control = db.prepare('SELECT paused,reason FROM search_worker_control WHERE singleton=1');
  const updateControl = db.prepare('UPDATE search_worker_control SET paused=?,reason=? WHERE singleton=1');
  const readJobs = db.prepare(
    `SELECT id,query,state,due_at AS dueAt,items,area,review,schedule_id AS scheduleId FROM search_worker_jobs
     WHERE state IN ('queued','running') OR rowid IN (
       SELECT rowid FROM search_worker_jobs WHERE state NOT IN ('queued','running') ORDER BY rowid DESC LIMIT 50
     ) ORDER BY rowid`,
  );
  const insert = db.prepare(`
    INSERT INTO search_worker_jobs(id,query,query_key,state,due_at,area,review,schedule_id)
    VALUES (?,?,?,'queued',?,?,?,?) ON CONFLICT DO NOTHING
  `);
  const nextSchedules = db.prepare('SELECT * FROM search_schedules WHERE enabled=1 AND next_at<=?');
  function enqueueDue(now: number) {
    const rows = nextSchedules.all(now);
    if (!rows.length) return;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        // One overdue run at most. Missed intervals never build up a backlog.
        const step = Number(row.minutes) * 60000;
        const next = Number(row.next_at) + (1 + Math.floor((now - Number(row.next_at)) / step)) * step;
        insert.run(randomUUID(), row.query, row.query_key, now, row.area, row.review, row.id);
        db.prepare('UPDATE search_schedules SET next_at=? WHERE id=?').run(next, row.id);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const cancel = db.prepare(
    "UPDATE search_worker_jobs SET state='cancelled' WHERE id=? AND state IN ('queued','running')",
  );
  const claim = db.prepare(`
    UPDATE search_worker_jobs SET state='running'
    WHERE id = (SELECT id FROM search_worker_jobs WHERE state='queued' AND due_at<=? ORDER BY due_at,rowid LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM search_worker_jobs WHERE state='running')
      AND (SELECT paused FROM search_worker_control WHERE singleton=1)=0
    RETURNING id,query,area,review
  `);
  const due = db.prepare("SELECT 1 FROM search_worker_jobs WHERE state='queued' AND due_at<=? LIMIT 1");
  const saveResult = db.prepare(
    "UPDATE search_worker_jobs SET state=?,due_at=?,items=? WHERE id=? AND state='running'",
  );
  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  // The dashboard only needs totals. Avoid reading listing content or invoking the browser.
  const counts = db.prepare(`
    SELECT count(*) FILTER (WHERE state='queued') AS queued,
           count(*) FILTER (WHERE state='running') AS running
    FROM search_worker_jobs WHERE state IN ('queued','running')`);
  function summary() {
    const { paused, reason } = control.get() as { paused: number; reason: string };
    return { paused: Boolean(paused), reason, ...counts.get() };
  }
  function status() {
    const { paused, reason } = control.get() as { paused: number; reason: string };
    const jobs = (readJobs.all() as Job[]).map((job) => ({
      ...job,
      ...(job.review ? { review: JSON.parse(job.review) } : {}),
      area: job.area ? (JSON.parse(job.area) as Area) : null,
      items: JSON.parse(job.items) as Item[],
    }));
    const schedules = db
      .prepare(
        'SELECT id,query,minutes,next_at AS nextAt,area,enabled,review FROM search_schedules ORDER BY next_at',
      )
      .all()
      .map((row) => ({
        ...row,
        area: row.area ? JSON.parse(String(row.area)) : null,
        review: !!row.review,
        enhanced: row.review ? !!JSON.parse(String(row.review)).enhanced : false,
      }));
    return { paused: Boolean(paused), reason, jobs, schedules };
  }

  function command(args: unknown) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid search command.');
    const input = args as Record<string, unknown>;
    switch (input.action) {
      case 'status':
        break;
      case 'enqueue': {
        if (input.permission !== 'find_only') throw new Error('Explicit find-only permission is required.');
        if (typeof input.query !== 'string') throw new Error('Enter a search query.');
        const query = input.query.trim().replace(/\s+/g, ' ');
        if (!query || query.length > 120) throw new Error('Use a search query of 1 to 120 characters.');
        const delay = input.delayMinutes ?? 0;
        if (typeof delay !== 'number' || !Number.isInteger(delay) || delay < 0 || delay > 10_080) {
          throw new Error('Choose a delay of 0 to 10080 minutes.');
        }
        const minutes = input.repeatMinutes ?? 0,
          now = Date.now();
        const start = input.startAt ?? now + delay * 60000;
        if (
          typeof start !== 'number' ||
          !Number.isSafeInteger(start) ||
          start < now - 60000 ||
          start > now + 366 * 86400000
        )
          throw Error('Choose a future start date.');
        if (typeof minutes !== 'number' || ![0, 60, 180, 360, 720, 1440, 10080].includes(minutes))
          throw Error('Invalid interval.');
        const place = area ? JSON.stringify(area()) : null;
        const assessment =
          input.review === true && review
            ? JSON.stringify({ status: 'pending', enhanced: input.enhanced === true })
            : null;
        const key = query.toLowerCase();
        if (minutes) {
          if (input.repeatConsent !== true) throw Error('Confirm recurring searches.');
          db.prepare(
            'INSERT INTO search_schedules(id,query,query_key,minutes,next_at,area,review) VALUES(?,?,?,?,?,?,?)',
          ).run(randomUUID(), query, key, minutes, start, place, assessment);
          if (!control.get()?.paused) enqueueDue(now);
        } else insert.run(randomUUID(), query, key, start, place, assessment, null);
        break;
      }
      case 'schedule': {
        if (typeof input.id !== 'string' || !['pause', 'resume', 'remove'].includes(String(input.mode)))
          throw Error('Invalid schedule');
        if (input.mode === 'resume') {
          db.prepare('UPDATE search_schedules SET enabled=1 WHERE id=?').run(input.id);
        } else {
          db.exec('BEGIN IMMEDIATE');
          try {
            db.prepare(
              input.mode === 'remove'
                ? 'DELETE FROM search_schedules WHERE id=?'
                : 'UPDATE search_schedules SET enabled=0 WHERE id=?',
            ).run(input.id);
            db.prepare(
              "UPDATE search_worker_jobs SET state='cancelled' WHERE schedule_id=? AND state IN ('queued','running')",
            ).run(input.id);
            db.exec('COMMIT');
          } catch (error) {
            db.exec('ROLLBACK');
            throw error;
          }
        }
        break;
      }
      case 'cancel':
        if (typeof input.id !== 'string' || !input.id) throw new Error('Choose a search to cancel.');
        cancel.run(input.id);
        if (!due.get(Number.MAX_SAFE_INTEGER) && control.get()?.reason === 'offline')
          updateControl.run(0, '');
        break;
      case 'pause':
        updateControl.run(1, 'paused');
        break;
      case 'resume':
        updateControl.run(0, '');
        break;
      default:
        throw new Error('Unknown search command.');
    }
    return status();
  }

  async function run() {
    if (closed || control.get()?.paused) return;
    enqueueDue(Date.now());
    if (!due.get(Date.now())) return;
    const allowed = await Promise.resolve()
      .then(permitted)
      .catch(() => false);
    if (closed || control.get()?.paused || !due.get(Date.now())) return;
    if (!allowed) return;
    const job = claim.get(Date.now()) as
      { id: string; query: string; area: string | null; review: string | null } | undefined;
    if (!job) return;
    const enhanced = !!job.review && JSON.parse(job.review).enhanced === true;
    const result = await Promise.resolve()
      .then(() => execute(job.query, job.area ? JSON.parse(job.area) : null, enhanced))
      .catch((): Result => ({ state: 'failed' }));
    const items = searchItems(result.items);
    const alert = { fresh: 0, drops: 0 };
    let analyse = false;
    const finished = result.state === 'completed' || result.state === 'failed';
    const next = result.state === 'offline' ? Date.now() + retryDelay : Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (
        result.state === 'completed' &&
        db.prepare("SELECT 1 FROM search_worker_jobs WHERE id=? AND state='running'").get(job.id)
      ) {
        compareListings(db, items, job.query, job.area);
        const read = db.prepare('SELECT price FROM listing_prices WHERE url=?');
        const write = db.prepare(
          'INSERT INTO listing_prices VALUES(?,?) ON CONFLICT(url) DO UPDATE SET price=COALESCE(excluded.price,listing_prices.price)',
        );
        for (const item of items) {
          const old = read.get(item.url);
          if (!old) alert.fresh++;
          else if (typeof old.price === 'number' && item.priceCents != null && item.priceCents < old.price) {
            alert.drops++;
            item.previousCents = old.price;
          }
          write.run(item.url, item.priceCents ?? null);
        }
      }
      const saved = saveResult.run(finished ? result.state : 'queued', next, JSON.stringify(items), job.id);
      analyse = Boolean(saved.changes && result.state === 'completed' && job.review && review);
      if ((result.state === 'challenge' || result.state === 'location') && control.get()?.reason !== 'manual')
        updateControl.run(1, result.state);
      else if (saved.changes && !control.get()?.paused)
        updateControl.run(0, result.state === 'offline' ? 'offline' : '');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    if (notify && (alert.fresh || alert.drops))
      void notify(alert).catch(() => console.warn('Alert unavailable.'));
    if (analyse && review) {
      const update = db.prepare("UPDATE search_worker_jobs SET review=? WHERE id=? AND state='completed'");
      if (!items.length || closed || control.get()?.paused) {
        update.run(
          JSON.stringify({ status: 'paused', reason: items.length ? 'worker_paused' : 'no_listings' }),
          job.id,
        );
        return;
      }
      update.run(JSON.stringify({ status: 'running' }), job.id);
      // Browser control can resume while an already dispatched AI request finishes.
      const photos: string[] = [];
      const context = enhanced
        ? items.slice(0, 10).map((item, index) => {
            const photo = index < 3 ? result.items?.find((x) => x.url === item.url)?.photo : null;
            if (
              typeof photo === 'string' &&
              photo.length <= 85000 &&
              /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(photo)
            )
              photos.push(photo);
            return {
              listing: index + 1,
              askAUD: item.priceCents == null ? null : item.priceCents / 100,
              visibleText: item.description?.slice(0, 180),
              photo: photos.length && photos.at(-1) === photo ? photos.length : null,
              similarAsksAUD: item.comparables?.map((x) => x.priceCents / 100),
            };
          })
        : [];
      const task = Promise.resolve()
        .then(() =>
          review(
            job.id,
            items.slice(0, 10).map((item) => item.title),
            enhanced ? { context: JSON.stringify(context), photos } : undefined,
          ),
        )
        .catch(() => ({ status: 'paused', reason: 'dispatch_uncertain' }))
        .then((outcome) => {
          if (!closed)
            update.run(
              JSON.stringify(enhanced ? { ...(outcome as object), photoCount: photos.length } : outcome),
              job.id,
            );
        });
      task.catch(() => console.warn('Unable to record AI review.'));
    }
  }

  function tick(): Promise<void> {
    if (closed) return Promise.resolve();
    if (!active)
      active = run().finally(() => {
        active = undefined;
      });
    return active;
  }

  return {
    command,
    summary,
    tick,
    start() {
      if (closed || timer) return;
      const check = () => {
        void tick().catch(() => console.warn('Scheduled Marketplace search failed.'));
      };
      timer = setInterval(check, 1000);
      timer.unref();
      check();
    },
    async takeover() {
      updateControl.run(1, 'manual');
      await active;
    },
    async close() {
      closed = true;
      clearInterval(timer);
      await active;
    },
  };
}
