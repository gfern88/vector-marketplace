import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type Attempt = { operationKey: string; fence: string; leaseExpiresAt: number };
export type AttemptEvidence = {
  kind: 'observed_offer' | 'observed_reply' | 'observed_listing';
  reference: string;
};

type Fence = Pick<Attempt, 'operationKey' | 'fence'>;
type AttemptRecord = Attempt & {
  state: 'claimed' | 'dispatched' | 'needs_you' | 'settled';
  dispatchedAt: number | null;
  reviewAt: number | null;
  accountedAt: number | null;
  evidenceKind: AttemptEvidence['kind'] | null;
  evidenceReference: string | null;
};

const evidenceKinds = new Set(['observed_offer', 'observed_reply', 'observed_listing']);

function validateTime(now: number) {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid attempt timestamp.');
}

/**
 * Attach the attempt ledger to the workspace database. Only a current claim may permit
 * dispatch. Once recorded, a dispatch is never reclaimed or retried by the ledger.
 */
export function createAttemptLedger(database: DatabaseSync) {
  database.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS job_attempts (
      operation_key TEXT PRIMARY KEY NOT NULL,
      fence TEXT NOT NULL,
      lease_expires_at INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('claimed', 'dispatched', 'needs_you', 'settled')),
      dispatched_at INTEGER,
      review_at INTEGER,
      accounted_at INTEGER,
      evidence_kind TEXT,
      evidence_reference TEXT
    ) STRICT;
  `);

  const claim = database.prepare(`
    INSERT INTO job_attempts (operation_key, fence, lease_expires_at, state)
    VALUES (?, ?, ?, 'claimed')
    ON CONFLICT(operation_key) DO UPDATE SET
      fence = excluded.fence,
      lease_expires_at = excluded.lease_expires_at
    WHERE job_attempts.state = 'claimed' AND job_attempts.lease_expires_at <= ?
  `);
  const dispatch = database.prepare(`
    UPDATE job_attempts SET state = 'dispatched', dispatched_at = ?
    WHERE operation_key = ? AND fence = ? AND state = 'claimed' AND lease_expires_at > ?
  `);
  const hold = database.prepare(`
    UPDATE job_attempts SET state = 'needs_you', review_at = ?
    WHERE operation_key = ? AND fence = ? AND state = 'dispatched'
  `);
  const recover = database.prepare(`
    UPDATE job_attempts SET state = 'needs_you', review_at = ?
    WHERE state = 'dispatched' AND lease_expires_at <= ?
    RETURNING operation_key AS operationKey
  `);
  const settle = database.prepare(`
    UPDATE job_attempts SET state = 'settled', accounted_at = ?, evidence_kind = ?, evidence_reference = ?
    WHERE operation_key = ? AND fence = ? AND state IN ('dispatched', 'needs_you')
  `);
  const get = database.prepare(`
    SELECT operation_key AS operationKey, fence, lease_expires_at AS leaseExpiresAt, state,
      dispatched_at AS dispatchedAt, review_at AS reviewAt, accounted_at AS accountedAt,
      evidence_kind AS evidenceKind, evidence_reference AS evidenceReference
    FROM job_attempts WHERE operation_key = ?
  `);

  return {
    claim(operationKey: string, leaseMs: number, now = Date.now()): Attempt | null {
      validateTime(now);
      const leaseExpiresAt = now + leaseMs;
      if (!operationKey.trim() || operationKey.length > 512 ||
          !Number.isSafeInteger(leaseMs) || leaseMs <= 0 || !Number.isSafeInteger(leaseExpiresAt)) {
        throw new Error('Invalid operation key or lease duration.');
      }
      const fence = randomUUID();
      return claim.run(operationKey, fence, leaseExpiresAt, now).changes
        ? { operationKey, fence, leaseExpiresAt }
        : null;
    },

    /** Call immediately before the external action. A false result grants no permission. */
    markDispatched(attempt: Fence, now = Date.now()): boolean {
      validateTime(now);
      return Boolean(dispatch.run(now, attempt.operationKey, attempt.fence, now).changes);
    },

    markNeedsReview(attempt: Fence, now = Date.now()): boolean {
      validateTime(now);
      return Boolean(hold.run(now, attempt.operationKey, attempt.fence).changes);
    },

    /** Safe at startup and while other workers have unexpired leases. */
    recoverExpired(now = Date.now()): string[] {
      validateTime(now);
      return recover.all(now, now).map(row => String(row.operationKey));
    },

    /**
     * The caller verifies effect-specific evidence before submitting it. Apply accounting
     * synchronously through this database so evidence, the marker, and domain state commit together.
     */
    settleFromEvidence(
      attempt: Fence,
      evidence: AttemptEvidence,
      applyAccounting: (database: DatabaseSync) => undefined,
      now = Date.now(),
    ): boolean {
      validateTime(now);
      if (!evidenceKinds.has(evidence.kind) || typeof evidence.reference !== 'string' ||
          !evidence.reference.trim() || evidence.reference.length > 1024) {
        throw new Error('Verified effect evidence is required.');
      }
      database.exec('BEGIN IMMEDIATE');
      try {
        const changed = Boolean(settle.run(
          now, evidence.kind, evidence.reference, attempt.operationKey, attempt.fence,
        ).changes);
        if (changed && applyAccounting(database) !== undefined) {
          throw new Error('Attempt accounting must be synchronous.');
        }
        database.exec('COMMIT');
        return changed;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },

    get(operationKey: string): AttemptRecord | null {
      return (get.get(operationKey) as AttemptRecord | undefined) ?? null;
    },
  };
}
