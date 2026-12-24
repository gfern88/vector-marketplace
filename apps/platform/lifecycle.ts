import { request } from 'node:http';
import type { Pool } from 'pg';

type Action = 'start' | 'stop' | 'archive' | 'status';
type State = 'absent' | 'running' | 'stopped' | 'failed' | 'starting';
export type Provisioner = (id: string, action: Action) => Promise<State>;
export const validId = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);

export const provision: Provisioner = (id, action) =>
  new Promise((resolve, reject) => {
    if (!validId(id)) return reject(new Error('Invalid workspace'));
    const req = request(
      {
        socketPath: '/run/control/provision.sock',
        method: 'PUT',
        path: '/workspaces/' + id,
        headers: { 'content-type': 'application/json' },
      },
      (res) => {
        let data = '';
        res.on('data', (part) => {
          data += part;
        });
        res.on('error', reject);
        res.on('end', () => {
          try {
            const { state } = JSON.parse(data);
            if (
              res.statusCode !== 200 ||
              !['running', 'stopped', 'failed', 'absent', 'starting'].includes(state)
            )
              throw new Error('Failed to provision workspace');
            resolve(state);
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(180000, () => req.destroy(new Error('Provisioning timeout')));
    req.end(JSON.stringify({ action }));
  });

export async function lifecycle(pool: Pool, perform: Provisioner, disconnect: (id: string) => void) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS workspaces (
      user_id uuid PRIMARY KEY REFERENCES users(id),
      enabled boolean NOT NULL DEFAULT true,
      state text NOT NULL DEFAULT 'starting',
      revision bigint NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS workspace_audit (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      actor uuid NOT NULL REFERENCES users(id),
      target uuid NOT NULL REFERENCES users(id),
      action text NOT NULL, happened_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const running = new Map<string, Promise<void>>();
  let closed = false;
  async function reconcile(id: string, probe = false) {
    // A newer suspension increments the revision and queues the next operation.
    if (!closed) {
      const {
        rows: [row],
      } = await pool.query(
        'SELECT w.*, u.status FROM workspaces w JOIN users u ON u.id=w.user_id WHERE u.id=$1',
        [id],
      );
      if (!row) return;
      const action =
        row.status === 'archived' ? 'archive' : row.status !== 'active' || !row.enabled ? 'stop' : 'start';
      let state: State = 'failed';
      try {
        if (probe && row.state !== 'starting') {
          const actual = await perform(id, 'status');
          if (
            (actual === 'running' && row.state === 'running' && action === 'start') ||
            (['absent', 'stopped'].includes(actual) && row.state === 'stopped' && action !== 'start')
          )
            return;
          if (row.state === 'failed' && action === 'start') return;
        }
        const actual = await perform(id, action);
        if (action === 'start' && actual === 'running') state = 'running';
        if (action !== 'start' && ['absent', 'stopped'].includes(actual)) state = 'stopped';
      } catch {
        console.warn('Workspace operation failed', id, action);
      }
      if (state !== 'running') disconnect(id);
      await pool.query('UPDATE workspaces SET state=$2 WHERE user_id=$1 AND revision=$3', [
        id,
        state,
        row.revision,
      ]);
    }
  }

  function schedule(id: string, probe = false) {
    if (closed || !validId(id)) return;
    const previous = running.get(id);
    if (previous && probe) return;
    const task = (previous || Promise.resolve())
      .then(() => reconcile(id, probe))
      .catch(() => console.warn('Workspace reconciliation failed', id))
      .finally(() => {
        if (running.get(id) === task) running.delete(id);
      });
    running.set(id, task);
  }

  async function scan(initial = false) {
    // Also covers an invitation accepted immediately before a gateway crash.
    const created = await pool.query(`INSERT INTO workspaces(user_id)
      SELECT id FROM users WHERE role='user' AND status='active'
      ON CONFLICT DO NOTHING RETURNING user_id`);
    if (!initial) for (const row of created.rows) schedule(row.user_id);
    if (initial) {
      const rows = await pool.query(
        "UPDATE workspaces SET state='starting', revision=revision+1 WHERE (state<>'failed' OR NOT enabled) AND NOT (state='stopped' AND NOT enabled) RETURNING user_id",
      );
      for (const row of rows.rows) schedule(row.user_id);
    }
  }
  await scan(true);
  const monitor = setInterval(async () => {
    try {
      await scan();
      const { rows } = await pool.query(
        "SELECT w.user_id FROM workspaces w JOIN users u ON u.id=w.user_id WHERE NOT (w.state='stopped' AND u.status='archived')",
      );
      for (const row of rows) schedule(row.user_id, true);
    } catch {
      console.warn('Workspace health check unavailable');
    }
  }, 30000);
  monitor.unref();

  async function state(id: string): Promise<State> {
    const {
      rows: [row],
    } = await pool.query('SELECT state,enabled FROM workspaces WHERE user_id=$1', [id]);
    if (!row) {
      await scan();
      return 'starting';
    }
    return row.enabled ? row.state : 'stopped';
  }

  async function change(actor: string, id: string, action: string) {
    if (!validId(id) || !['start', 'stop', 'retry', 'suspend', 'resume', 'archive'].includes(action))
      return false;
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const {
        rows: [target],
      } = await db.query("SELECT status FROM users WHERE id=$1 AND role='user' FOR UPDATE", [id]);
      if (
        !target ||
        target.status === 'archived' ||
        (target.status === 'suspended' && !['resume', 'archive'].includes(action))
      ) {
        await db.query('ROLLBACK');
        return false;
      }
      if ((action === 'resume' && target.status !== 'suspended') || (actor === id && action !== 'retry')) {
        await db.query('ROLLBACK');
        return false;
      }
      if (action === 'retry' || action === 'start') {
        const {
          rows: [w],
        } = await db.query('SELECT state,enabled FROM workspaces WHERE user_id=$1 FOR UPDATE', [id]);
        if (action === 'retry' ? !w?.enabled || w.state !== 'failed' : w?.enabled) {
          await db.query('ROLLBACK');
          return false;
        }
      }
      const status = action === 'archive' ? 'archived' : action === 'suspend' ? 'suspended' : 'active';
      const enabled = status === 'active' && action !== 'stop';
      await db.query('UPDATE users SET status=$2 WHERE id=$1', [id, status]);
      if (status !== 'active') await db.query('DELETE FROM sessions WHERE user_id=$1', [id]);
      await db.query(
        `INSERT INTO workspaces(user_id,enabled) VALUES($1,$2)
        ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled,state='starting',revision=workspaces.revision+1`,
        [id, enabled],
      );
      await db.query('INSERT INTO workspace_audit(actor,target,action) VALUES($1,$2,$3)', [
        actor,
        id,
        action,
      ]);
      await db.query('COMMIT');
      disconnect(id);
      schedule(id);
      return true;
    } catch (err) {
      await db.query('ROLLBACK');
      throw err;
    } finally {
      db.release();
    }
  }
  return {
    state,
    change,
    scan,
    async close() {
      clearInterval(monitor);
      closed = true;
      await Promise.all(running.values());
    },
  };
}
