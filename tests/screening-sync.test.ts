import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db/client.js';
import { ApplicationRepository } from '../server/applications/repository.js';
import { ApplicationService } from '../server/applications/service.js';
const base = {
  source: 'seek',
  sourceJobId: '123',
  title: 'Engineer',
  company: 'Example',
  mark: 'SAVED',
  requestedStage: 'SAVED',
  markChangedAt: 1,
};
test('screening removal, restoration, stale replay and partial sync preserve identity and associations', () => {
  const c = openDatabase(':memory:');
  const r = new ApplicationRepository(c.db);
  const s = new ApplicationService(r);
  try {
    const first = s.import(base).application;
    s.update(first.id, { notes: 'Keep my notes' });
    s.addArtifact(first.id, { type: 'CV', path: 'cv.pdf' });
    const originalEvents = s.events(first.id);
    const other = s.create({
      source: 'other',
      title: 'Unknown',
      company: 'Other',
    });
    assert.equal(
      s.import({
        ...base,
        mark: 'SKIP',
        requestedStage: 'SKIP',
        markChangedAt: 2,
      }).outcome,
      'removed',
    );
    assert.equal(r.get(first.id), undefined);
    assert.equal(s.import(base).outcome, 'unchanged');
    assert.equal(r.get(first.id), undefined);
    assert.equal(
      s.import({
        ...base,
        mark: 'SKIP',
        requestedStage: 'SKIP',
        markChangedAt: 2,
      }).outcome,
      'unchanged',
    );
    const restored = s.import({ ...base, markChangedAt: 3 }).application;
    assert.equal(restored.id, first.id);
    assert.equal(r.get(first.id)?.notes, 'Keep my notes');
    assert.equal(r.artifacts(first.id)[0].path, 'cv.pdf');
    assert.deepEqual(r.events(first.id), originalEvents);
    s.import({
      ...base,
      mark: 'NONE',
      requestedStage: 'NONE',
      markChangedAt: 4,
    });
    assert.equal(r.get(first.id), undefined);
    s.import({ ...base, markChangedAt: 5 });
    s.import({ ...base, markChangedAt: 5 });
    assert.equal(s.list().filter((x) => x.source_job_id === '123').length, 1);
    assert.ok(r.get(other.id), 'partial sync never deletes absent jobs');
  } finally {
    c.sqlite.close();
  }
});
test('applied or source history survives Skip and None; repeated reconciliation is idempotent', () => {
  const c = openDatabase(':memory:');
  const r = new ApplicationRepository(c.db);
  const s = new ApplicationService(r);
  try {
    const first = s.import(base).application;
    s.import({ ...base, requestedStage: 'APPLIED', markChangedAt: 1 });
    const events = r.events(first.id);
    for (const [mark, at] of [
      ['SKIP', 2],
      ['NONE', 3],
    ] as const) {
      s.import({ ...base, mark, requestedStage: mark, markChangedAt: at });
      assert.equal(r.get(first.id)?.stage, 'APPLIED');
      assert.deepEqual(r.events(first.id), events);
    }
    const second = s.import({ ...base, sourceJobId: '456' }).application;
    s.import({
      ...base,
      sourceJobId: '456',
      mark: 'SKIP',
      requestedStage: 'SKIP',
      markChangedAt: 2,
      hasApplicationHistory: true,
    });
    assert.ok(r.get(second.id));
  } finally {
    c.sqlite.close();
  }
});
