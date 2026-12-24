import assert from 'node:assert/strict';
import test from 'node:test';
import { importLegacyMacWorkspace } from '../../packages/domain/import.ts';

function legacyWorkspace() {
  return {
    version: 1,
    rows: [{ id: 10, name: 'Test item', ask: 120.50, offer: 52, minimum: 80 }],
    maxPrice: 225,
    photos: { item: 'data:image/png;base64,AA==' },
    listingWork: {
      10: {
        enabled: true,
        leads: [{ id: 'synthetic buyer', sent: 1, last: 'Test message' }],
        conversationProgress: { censusComplete: true },
      },
    },
    auto: { mode: 'Auto-negotiate', budget: 447.21, sourcing: { targets: ['Test item'] } },
    intakePolicy: { mode: 'auto' },
    sellingRules: { discount: 15 },
    laneEnabled: { Buying: true, Selling: true },
    nativeState: {
      connected: true,
      scanning: true,
      runtimeRetryAt: 100,
      runtimeRetryDelay: 5,
      discoveryCheckpoint: { offset: 1 },
      sales: [{ revenue: 120.5, cost: 52 }],
      activity: [{ text: 'Synthetic sale' }],
      jobs: [
        { id: 'reply', kind: 'reply', itemId: 10, state: 'running', note: 'Waiting for result' },
        { id: 'offer', kind: 'offer', itemId: 10, state: 'queued', retryAt: 123 },
        { id: 'publish', kind: 'publish', itemId: 10, state: 'failed' },
        { id: 'poll', kind: 'poll', state: 'running', checkpoint: { page: 2 } },
        { id: 'old-read', kind: 'sync', itemId: 10, state: 'done' },
      ],
    },
  };
}

test('legacy import preserves CAD amounts and evidence without resuming any work', () => {
  const original = legacyWorkspace();
  const imported = importLegacyMacWorkspace(JSON.stringify(original));
  const runtime = imported.nativeState;
  const metadata = runtime.legacyImport;
  assert.equal(metadata.version, 1);
  assert.equal(metadata.paused, true);
  assert.deepEqual(metadata.currency, { source: 'CAD', review: 'required' });
  assert.equal(runtime.connected, false);
  assert.equal(runtime.scanning, false);
  assert.equal('runtimeRetryAt' in runtime, false);
  assert.equal('runtimeRetryDelay' in runtime, false);
  assert.deepEqual(imported.laneEnabled, { Buying: false, Selling: false });
  assert.equal(imported.intakePolicy.mode, 'store');
  assert.equal(imported.auto.mode, 'Find only');
  assert.equal(imported.listingWork['10'].enabled, false);
  assert.deepEqual(metadata.previousPermissions.enabledListings, ['10']);
  assert.equal(metadata.previousPermissions.buyingMode, 'Auto-negotiate');

  assert.deepEqual(runtime.jobs.map(job => job.state), ['needs_you', 'needs_you', 'needs_you', 'needs_you', 'done']);
  assert.deepEqual(runtime.jobs[0].legacyImportHold, { state: 'running', note: 'Waiting for result' });
  assert.equal('retryAt' in runtime.jobs[1], false);
  assert.deepEqual(runtime.jobs[3].checkpoint, { page: 2 });
  assert.deepEqual(runtime.jobs[4], original.nativeState.jobs[4]);

  assert.deepEqual(imported.rows, original.rows);
  assert.equal(imported.auto.budget, original.auto.budget);
  assert.equal(imported.maxPrice, original.maxPrice);
  assert.deepEqual(imported.photos, original.photos);
  assert.deepEqual(imported.listingWork['10'].leads, original.listingWork['10'].leads);
  assert.deepEqual(imported.listingWork['10'].conversationProgress, original.listingWork['10'].conversationProgress);
  assert.deepEqual(runtime.discoveryCheckpoint, original.nativeState.discoveryCheckpoint);
  assert.deepEqual(runtime.sales, original.nativeState.sales);
  assert.deepEqual(runtime.activity, original.nativeState.activity);
});

test('legacy import rejects unsupported currency, version, duplicate identities and invalid references', () => {
  const original = legacyWorkspace();
  assert.throws(() => importLegacyMacWorkspace('{'), /invalid or unsupported JSON/);
  assert.throws(() => importLegacyMacWorkspace('{"__proto__":{}}'), /invalid or unsupported JSON/);
  assert.throws(() => importLegacyMacWorkspace(JSON.stringify({ ...original, currency: 'AUD' })), /version 1/);
  assert.throws(() => importLegacyMacWorkspace(JSON.stringify({ ...original, version: 2 })), /version 1/);
  const duplicate = { ...original, rows: [...original.rows, original.rows[0]] };
  assert.throws(() => importLegacyMacWorkspace(JSON.stringify(duplicate)), /duplicate item IDs/);
  const missing = { ...original, rows: [] };
  assert.throws(() => importLegacyMacWorkspace(JSON.stringify(missing)), /job references/);
  const migrated = importLegacyMacWorkspace(JSON.stringify(original));
  assert.throws(() => importLegacyMacWorkspace(JSON.stringify(migrated)), /already been prepared/);
});
