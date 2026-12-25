type RecordValue = Record<string, unknown>;
type Job = RecordValue & { id: string; kind: string; state: string };

const jobKinds = new Set(['import', 'price', 'draft', 'publish', 'scan', 'offer', 'sync', 'poll', 'reply', 'manual']);
const jobStates = new Set(['queued', 'running', 'done', 'needs_you', 'failed', 'cancelled']);
const terminalStates = new Set(['done', 'cancelled']);
const blockedKeys = new Set(['__proto__', 'constructor', 'prototype']);

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isJob(value: unknown): value is Job {
  return isRecord(value) && typeof value.id === 'string' && value.id.length > 0 &&
    typeof value.kind === 'string' && jobKinds.has(value.kind) &&
    typeof value.state === 'string' && jobStates.has(value.state);
}

function parseBackup(text: string): unknown {
  try {
    return JSON.parse(text, (key, value: unknown) => {
      if (blockedKeys.has(key)) throw new Error('Unsupported backup field.');
      return value;
    });
  } catch {
    throw new Error('The legacy backup contains invalid or unsupported JSON.');
  }
}

/** Prepare a legacy Mac backup for review without persisting it or starting the workspace. */
export function importLegacyMacWorkspace(text: string) {
  const source = parseBackup(text);
  if (!isRecord(source) || source.version !== 1 ||
      (source.currency !== undefined && source.currency !== 'CAD') ||
      !Array.isArray(source.rows) || !isRecord(source.photos) || !isRecord(source.listingWork) ||
      !isRecord(source.auto) || !isRecord(source.intakePolicy) ||
      !isRecord(source.sellingRules) || !isRecord(source.laneEnabled) || !isRecord(source.nativeState)) {
    throw new Error('A supported version 1 Marketplace AI Mac backup is required.');
  }
  const { nativeState } = source;
  if (nativeState.legacyImport !== undefined) {
    throw new Error('This backup has already been prepared for legacy import.');
  }
  if (!Array.isArray(nativeState.jobs) || !nativeState.jobs.every(isJob) ||
      !Array.isArray(nativeState.activity) || !Array.isArray(nativeState.sales)) {
    throw new Error('The legacy backup contains invalid workspace records.');
  }

  const itemIds = new Set<number>();
  for (const row of source.rows) {
    if (!isRecord(row) || typeof row.id !== 'number' || !Number.isSafeInteger(row.id) ||
        row.id < 1 || itemIds.has(row.id)) {
      throw new Error('The legacy backup contains invalid or duplicate item IDs.');
    }
    itemIds.add(row.id);
  }

  const jobIds = new Set<string>();
  const jobs = nativeState.jobs.map((job: Job) => {
    if (jobIds.has(job.id) || (job.itemId != null &&
        (typeof job.itemId !== 'number' || !itemIds.has(job.itemId)))) {
      throw new Error('The legacy backup contains invalid job references.');
    }
    jobIds.add(job.id);
    if (terminalStates.has(job.state)) return job;
    const { state, note, retryAt: _retryAt, ...fields } = job;
    return {
      ...fields,
      state: 'needs_you',
      note: 'Imported from macOS. Review this job before starting new work.',
      legacyImportHold: { state, note },
    };
  });

  const enabledListings: string[] = [];
  const listingWork = Object.fromEntries(Object.entries(source.listingWork).map(([id, work]) => {
    if (!isRecord(work) || !Array.isArray(work.leads)) {
      throw new Error('The legacy backup contains invalid conversation records.');
    }
    if (work.enabled === true) enabledListings.push(id);
    return [id, { ...work, enabled: false }];
  }));

  const {
    runtimeRetryAt: _runtimeRetryAt,
    runtimeRetryDelay: _runtimeRetryDelay,
    ...state
  } = nativeState;
  return {
    ...source,
    listingWork,
    auto: { ...source.auto, mode: 'Find only' },
    intakePolicy: { ...source.intakePolicy, mode: 'store' },
    laneEnabled: { ...source.laneEnabled, Buying: false, Selling: false },
    nativeState: {
      ...state,
      connected: false,
      scanning: false,
      jobs,
      legacyImport: {
        version: 1,
        source: 'macos' as const,
        paused: true as const,
        currency: { source: 'CAD' as const, review: 'required' as const },
        previousPermissions: {
          scanning: nativeState.scanning === true,
          buying: source.laneEnabled.Buying === true,
          selling: source.laneEnabled.Selling === true,
          buyingMode: source.auto.mode,
          intakeMode: source.intakePolicy.mode,
          enabledListings,
        },
      },
    },
  };
}
