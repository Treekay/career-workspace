import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import Database from 'better-sqlite3';
import { readConfig } from '../config/runtime.js';
import { openDatabase } from '../server/db/client.js';
import { ApplicationRepository } from '../server/applications/repository.js';
import { ApplicationService } from '../server/applications/service.js';
// Input is a verified EasySeek records-key snapshot, never applications-only CSV.
// Missing records are unknown. Only exact platform IDs authorize reconciliation.
const input = process.argv[2];
if (!input) throw Error('Provide a verified EasySeek records JSON snapshot');
const apply = process.argv.includes('--apply');
const records = JSON.parse(readFileSync(resolve(input), 'utf8')).records;
if (!Array.isArray(records)) throw Error('Expected {records: [...]}');
const path = readConfig().databasePath;
let backup: string | null = null;
if (apply) {
  backup =
    path +
    '.before-screening-' +
    new Date().toISOString().replace(/[:.]/g, '-') +
    '.bak';
  const source = new Database(path, { readonly: true });
  await source.backup(backup);
  source.close();
  const verify = new Database(backup, { readonly: true });
  if (verify.pragma('integrity_check', { simple: true }) !== 'ok')
    throw Error('Backup integrity check failed');
  verify.close();
}
const storage = apply
  ? openDatabase(path)
  : { sqlite: new Database(path, { readonly: true }) };
const db = storage.sqlite;
const report: any = {
  apply,
  backup,
  before: db.prepare('select count(*) n from applications').get(),
  removed: { SKIP: 0, NONE: 0 },
  preservedHistory: 0,
  unresolved: [],
  conflicts: [],
  duplicates: db
    .prepare(
      'select source,source_job_id,count(*) n from applications where source_job_id is not null group by source,source_job_id having count(*)>1',
    )
    .all(),
  orphans: db.pragma('foreign_key_check'),
};
const service = apply
  ? new ApplicationService(
      new ApplicationRepository(
        (storage as ReturnType<typeof openDatabase>).db,
      ),
    )
  : null;
try {
  for (const row of db.prepare('select * from applications').all() as any[]) {
    const matched = records.filter(
      (r: any) =>
        (r.platform || 'seek') === row.source &&
        (
          r[row.source === 'linkedin' ? 'linkedinIds' : 'seekIds'] || []
        ).includes(row.source_job_id),
    );
    if (!matched.length) {
      report.unresolved.push({
        id: row.id,
        reason: 'No authoritative EasySeek record',
      });
      continue;
    }
    matched.sort(
      (a: any, b: any) => (b.markChangedAt ?? -1) - (a.markChangedAt ?? -1),
    );
    const latest = matched[0];
    if (
      matched.some(
        (r: any) =>
          r.markChangedAt === latest.markChangedAt && r.mark !== latest.mark,
      ) ||
      !['SAVED', 'SKIP', 'NONE'].includes(latest.mark) ||
      !Number.isFinite(latest.markChangedAt)
    ) {
      report.conflicts.push({
        id: row.id,
        reason: 'Ambiguous or undated mark',
      });
      continue;
    }
    if (
      report.duplicates.some(
        (d: any) =>
          d.source === row.source && d.source_job_id === row.source_job_id,
      ) ||
      row.deleted_at
    ) {
      report.conflicts.push({
        id: row.id,
        reason: 'Duplicate or archived identity',
      });
      continue;
    }
    const events = db
      .prepare('select stage from application_events where application_id=?')
      .all(row.id) as any[];
    const protectedHistory =
      !!row.applied_at ||
      !['SAVED', 'PREPARING'].includes(row.stage) ||
      events.some((e) => !['SAVED', 'PREPARING'].includes(e.stage)) ||
      (latest.applicationHistory || []).some((e: any) => e.stage !== 'NONE');
    if (!['SKIP', 'NONE'].includes(latest.mark)) continue;
    if (protectedHistory) report.preservedHistory++;
    else report.removed[latest.mark as 'SKIP' | 'NONE']++;
    if (service)
      service.import({
        source: row.source,
        sourceJobId: row.source_job_id,
        title: row.title,
        company: row.company,
        mark: latest.mark,
        requestedStage: latest.mark,
        markChangedAt: latest.markChangedAt,
        hasApplicationHistory: protectedHistory,
      });
  }
  report.after = db.prepare('select count(*) n from applications').get();
  report.orphansAfter = db.pragma('foreign_key_check');
  const reportPath = resolve(
    dirname(path),
    'screening-reconciliation-' + Date.now() + '.json',
  );
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify({
      ...report,
      unresolved: report.unresolved.length,
      conflicts: report.conflicts.length,
      reportPath,
    }),
  );
} finally {
  db.close();
}
