import type { Area } from './australia.ts';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

type Item = { title: string; url: string };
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
      if (title) found.set(address, { title, url: address });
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
  execute: (query: string, area: Area | null) => Promise<Result>,
  permitted: () => Promise<boolean>,
  area?: () => Area | null,
  review?: (requestId: string, titles: string[]) => Promise<unknown>,
) {
  db.exec(`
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
  // Never re-run a browser search or resubmit a charge on ambiguous shutdown.
  db.prepare(
    "UPDATE search_worker_jobs SET review=? WHERE state='completed' AND review IS NOT NULL AND json_extract(review,'$.status') IN ('pending','running')",
  ).run(JSON.stringify({ status: 'paused', reason: 'dispatch_uncertain' }));
  const control = db.prepare('SELECT paused,reason FROM search_worker_control WHERE singleton=1');
  const updateControl = db.prepare('UPDATE search_worker_control SET paused=?,reason=? WHERE singleton=1');
  const readJobs = db.prepare(
    `SELECT id,query,state,due_at AS dueAt,items,area,review FROM search_worker_jobs
     WHERE state IN ('queued','running') OR rowid IN (
       SELECT rowid FROM search_worker_jobs WHERE state NOT IN ('queued','running') ORDER BY rowid DESC LIMIT 50
     ) ORDER BY rowid`,
  );
  const insert = db.prepare(`
    INSERT INTO search_worker_jobs(id,query,query_key,state,due_at,area,review)
    VALUES (?,?,?,'queued',?,?,?) ON CONFLICT DO NOTHING
  `);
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
    return { paused: Boolean(paused), reason, jobs };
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
        insert.run(
          randomUUID(),
          query,
          query.toLowerCase(),
          Date.now() + delay * 60_000,
          area ? JSON.stringify(area()) : null,
          input.review === true && review ? JSON.stringify({ status: 'pending' }) : null,
        );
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
    if (closed || control.get()?.paused || !due.get(Date.now())) return;
    const allowed = await Promise.resolve()
      .then(permitted)
      .catch(() => false);
    if (closed || control.get()?.paused || !due.get(Date.now())) return;
    if (!allowed) return;
    const job = claim.get(Date.now()) as
      | { id: string; query: string; area: string | null; review: string | null }
      | undefined;
    if (!job) return;
    const result = await Promise.resolve()
      .then(() => execute(job.query, job.area ? JSON.parse(job.area) : null))
      .catch((): Result => ({ state: 'failed' }));
    const items = searchItems(result.items);
    let analyse = false;
    const finished = result.state === 'completed' || result.state === 'failed';
    const next = result.state === 'offline' ? Date.now() + retryDelay : Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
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
      const task = Promise.resolve()
        .then(() =>
          review(
            job.id,
            items.slice(0, 10).map((item) => item.title),
          ),
        )
        .catch(() => ({ status: 'paused', reason: 'dispatch_uncertain' }))
        .then((outcome) => {
          if (!closed) update.run(JSON.stringify(outcome), job.id);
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
