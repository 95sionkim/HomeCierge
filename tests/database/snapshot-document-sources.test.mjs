// 합성 스냅샷으로 기존 문서 판정·부분 이관·트리거 원자성·접근 경계를 검사한다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createBe03Db } from './helpers/be03-db.mjs';

const root = new URL('../../', import.meta.url);
const migration = '20261202074000_snapshot_document_source_index.sql';

function syntheticCapture(documentSource, fixture) {
  const edited = structuredClone(fixture);
  if (documentSource) {
    for (const row of edited.evidence) row.document.source = documentSource;
  } else {
    edited.evidence = [];
  }
  const result = JSON.parse(execFileSync('python3', ['-B', '-c', [
    'import json, sys',
    'sys.path.insert(0, "scripts")',
    'from replay_ingestion import loads_source_json, replay',
    'print(json.dumps(replay(loads_source_json(sys.stdin.read())), ensure_ascii=False))',
  ].join('\n')], { cwd: root, encoding: 'utf8', input: JSON.stringify(edited) }));
  return { request: edited.request, result };
}

test('document source migration preserves legacy decisions, batches backfill, and tracks writes and deletes atomically', async t => {
  const db = await createBe03Db({ beforeMigration: migration });
  t.after(() => db.close());

  const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
  const userId = randomUUID();
  await db.query('insert into auth.users(id) values ($1)', [userId]);
  const chat = await one('insert into public.chats(user_id) values ($1) returning id', [userId]);
  const analysis = await one(`insert into public.analyses(user_id, chat_id, conditions_snapshot)
    values ($1, $2, '{}'::jsonb) returning id`, [userId, chat.id]);

  const fixture = JSON.parse(await readFile(new URL('../fixtures/ingestion-v0.json', import.meta.url), 'utf8'));
  const cases = ['official', 'upload', null].map(source => syntheticCapture(source, fixture));
  const save = async capture => {
    await db.exec('set role service_role');
    const saved = await one('select public.save_ingestion_snapshot($1, $2, $3, $4, $5) as id',
      [userId, analysis.id, randomUUID(), JSON.stringify(capture.request), JSON.stringify(capture.result)]);
    await db.exec('reset role');
    return saved.id;
  };
  const rights = async id => {
    const row = await one(`select private.comparison_sources($1, $2) as sources,
      private.snapshot_bound_uploads_active($1) as uploads_active`, [id, ['synthetic_external', 'synthetic_external', null]]);
    return { ...row, sources: row.sources.slice().sort() };
  };
  const count = async () => (await one('select count(*)::int as n from private.snapshot_document_sources')).n;

  const legacy = [];
  for (let i = 0; i < 9; i++) {
    const id = await save(cases[i % cases.length]);
    legacy.push({ id, decision: await rights(id) });
  }
  assert.ok(legacy[0].decision.sources.includes('applyhome_notice_pdf'));
  assert.ok(legacy[1].decision.sources.includes('user_upload'));
  assert.equal(legacy[1].decision.uploads_active, false);
  assert.ok(!legacy[2].decision.sources.includes('applyhome_notice_pdf'));

  await db.exec(await readFile(new URL(migration, new URL('supabase/migrations/', root)), 'utf8'));
  assert.equal(await count(), 8);
  for (const { id, decision } of legacy) assert.deepEqual(await rights(id), decision);

  assert.equal((await one('select private.backfill_snapshot_document_sources(1) as filled')).filled, 1);
  assert.equal((await one('select private.backfill_snapshot_document_sources(32) as filled')).filled, 0);
  await assert.rejects(one('select private.backfill_snapshot_document_sources(33)'), { code: '22023' });
  assert.equal(await count(), 9);

  await db.exec('begin');
  const rolledBack = await save(cases[0]);
  assert.equal(await count(), 10);
  await db.exec('rollback');
  assert.equal(await count(), 9);
  assert.equal(await one('select id from public.analysis_input_snapshots where id = $1', [rolledBack]), undefined);

  const committed = await save(cases[0]);
  const expectedEmpty = { has_official_pdf: false, upload_document_ids: [] };
  const facts = () => one(`select has_official_pdf, upload_document_ids
    from private.snapshot_document_sources where snapshot_id = $1`, [committed]);
  assert.deepEqual(await facts(), { ...expectedEmpty, has_official_pdf: true });
  await db.query(`update public.analysis_input_snapshots
    set result_snapshot = jsonb_set(result_snapshot, '{catalog,documents}', '[]'::jsonb)
    where id = $1`, [committed]);
  assert.deepEqual(await facts(), expectedEmpty);
  assert.ok(!(await rights(committed)).sources.includes('applyhome_notice_pdf'));

  for (const role of ['anon', 'authenticated', 'service_role']) {
    await db.exec(`set role ${role}`);
    await assert.rejects(one('select * from private.snapshot_document_sources'), { code: '42501' });
    await assert.rejects(one('select private.backfill_snapshot_document_sources(1)'), { code: '42501' });
    await assert.rejects(one('select private.read_snapshot_document_sources($1)', [committed]), { code: '42501' });
    await db.exec('reset role');
  }
  await db.query('delete from public.analyses where id = $1', [analysis.id]);
  assert.equal(await count(), 0);
});
