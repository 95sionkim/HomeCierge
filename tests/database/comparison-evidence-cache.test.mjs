// 이관 전 12개 합성 완료 실행으로 이전 RPC와 캐시·미이관 응답을 비교한다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createBe03Db } from './helpers/be03-db.mjs';

const root = new URL('../../', import.meta.url);
const migration = '20261202075000_comparison_evidence_cache.sql';

test('historical projections backfill only permitted results, preserve responses, avoid raw reads and expire atomically', async t => {
  const db = await createBe03Db({ beforeMigration: migration });
  t.after(() => db.close());
  const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  const scalar = async (sql, args = []) => Object.values(await one(sql, args))[0];
  const owner = randomUUID(), other = randomUUID();
  async function as(role, uid = owner, anonymous = false) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)",
      [uid, JSON.stringify({ is_anonymous: anonymous })]);
    await db.exec('set role ' + role);
  }
  await db.query('insert into auth.users(id) values ($1), ($2)', [owner, other]);
  const chat = await scalar('insert into public.chats(user_id) values ($1) returning id', [owner]);
  const analysis = await scalar('insert into public.analyses(user_id,chat_id) values ($1,$2) returning id', [owner, chat]);
  const fixture = JSON.parse(await readFile(new URL('tests/fixtures/ingestion-v0.json', root), 'utf8'));
  const capture = JSON.parse(execFileSync('python3', ['-B', 'scripts/replay_ingestion.py', 'tests/fixtures/ingestion-v0.json'],
    { cwd: root, encoding: 'utf8' }));
  const comparison = JSON.parse(await readFile(new URL('public/app/assets/comparison-example.json', root), 'utf8'));
  const snapshot = await scalar('select public.save_ingestion_snapshot($1,$2,$3,$4,$5)', [
    owner, analysis, randomUUID(), JSON.stringify(fixture.request), JSON.stringify(capture),
  ]);
  const runs = Array.from({ length: 12 }, () => randomUUID());
  for (const [index, run] of runs.entries()) {
    await db.query(`insert into private.analysis_runs(id,analysis_id,user_id,idempotency_key,input,
      conditions_snapshot,rules_version,basis_date,status,attempt,submitted_at,finished_at,snapshot_id)
      values($1,$2,$3,$4,$5,'{}','prd-1.0',current_date,'finished',1,now(),now(),$6)`,
    [run, analysis, owner, randomUUID(), JSON.stringify({ kind: 'snapshot', snapshotId: snapshot }), snapshot]);
    await db.query('insert into private.comparison_results(run_id,result,source_ids) values ($1,$2,$3)',
      [run, JSON.stringify(comparison), index === runs.length - 1 ? ['SYNTHETIC_REVOKED'] : []]);
  }
  const read = run => scalar('select public.get_analysis_comparison_evidence($1,$2)', [analysis, run]);
  const warm = run => scalar('select public.warm_analysis_comparison_evidence($1)', [run]);
  const count = () => scalar('select count(*)::int from private.comparison_evidence_projections');
  const lockModes = async () => (await db.query("select mode from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()")).rows.map(r => r.mode);
  await as('authenticated');
  const expected = await read(runs[0]);
  await db.exec('reset role');
  await db.exec(await readFile(new URL('supabase/migrations/' + migration, root), 'utf8'));
  assert.equal(await count(), 0);

  await as('authenticated');
  await db.exec('begin');
  assert.deepEqual(await read(runs[0]), expected);
  assert.deepEqual(await lockModes(), ['ShareLock']);
  await db.exec('commit');
  await as('service_role');
  await db.exec('begin');
  assert.equal(await warm(runs[0]), 'ready');
  assert.deepEqual(await lockModes(), ['ExclusiveLock']);
  await db.exec('rollback');
  await db.exec('reset role');
  assert.equal(await count(), 0);

  // psql의 각 생성 문장을 독립 트랜잭션으로 실행하고 스크립트의 집계를 그대로 검증한다.
  const script = await readFile(new URL('scripts/backfill_comparison_evidence.sql', root), 'utf8');
  const [pendingQuery, summaryQuery] = script.slice(script.indexOf("select format(")).split('\\gexec');
  const pending = (await db.query(pendingQuery)).rows;
  assert.equal(pending.length, 11);
  for (const item of pending) assert.equal(await scalar(item.format), 'ready');
  assert.equal(await count(), 11);
  assert.deepEqual(await one(summaryQuery), { eligible_remaining_count: 0, restricted_count: 1, ready_count: 11 });
  assert.equal((await db.query(pendingQuery)).rows.length, 0);
  await as('service_role');
  assert.equal(await warm(runs.at(-1)), 'restricted');
  assert.equal(await warm(runs[0]), 'ready');

  // 원본을 펼치는 함수를 실패시키고도 hit이 성공한다. 미이관·다른 버전에서는 같은 함수로 폴백한다.
  await db.exec('reset role; begin');
  await db.exec(`create or replace function private.project_comparison_evidence(result jsonb,p_snapshot jsonb)
    returns jsonb language plpgsql immutable set search_path='' as $$ begin raise exception 'SYNTHETIC_RAW_READ'; end $$`);
  await as('authenticated');
  assert.deepEqual(await read(runs[0]), expected);
  assert.deepEqual(await lockModes(), []);
  await db.exec('reset role');
  await db.query('update private.comparison_evidence_projections set format_version = 2 where run_id = $1', [runs[0]]);
  await as('authenticated');
  await assert.rejects(read(runs[0]), { message: 'SYNTHETIC_RAW_READ' });
  await db.exec('rollback');

  for (const role of ['anon', 'authenticated', 'service_role']) {
    await as(role);
    await assert.rejects(db.query('select projection from private.comparison_evidence_projections'), { code: '42501' });
    await assert.rejects(db.exec('delete from private.comparison_evidence_projections'), { code: '42501' });
    await assert.rejects(db.query('select * from private.comparison_evidence_backfill_status()'), { code: '42501' });
    if (role !== 'service_role') {
      await assert.rejects(warm(runs[0]), { code: '42501' });
      await assert.rejects(scalar('select private.warm_comparison_evidence($1)', [runs[0]]), { code: '42501' });
    }
  }
  await as('authenticated', other);
  await assert.rejects(scalar('select projection from private.read_comparison_evidence_projection($1,$2)',
    [analysis, runs[0]]), { code: 'PT404' });
  await as('authenticated', owner, true);
  await assert.rejects(read(runs[0]), { code: '42501' });
  await as('authenticated');
  await assert.rejects(read(runs.at(-1)), { code: 'PT403' });

  // 스냅샷 RLS로 행이 숨겨지면 과거 RPC와 같은 null을 내보낸다.
  await db.exec("reset role; create policy synthetic_hide on public.analysis_input_snapshots as restrictive for select to authenticated using (false)");
  await as('authenticated');
  assert.equal((await read(runs[0])).snapshot, null);
  await db.exec('reset role; drop policy synthetic_hide on public.analysis_input_snapshots');
  await db.query('update private.comparison_results set result = result where run_id = $1', [runs[1]]);
  assert.equal(await count(), 10);
  await db.query('delete from private.analysis_runs where id = $1', [runs[2]]);
  assert.equal(await count(), 9);
  await db.query('update public.analysis_input_snapshots set result_snapshot = result_snapshot where id = $1', [snapshot]);
  assert.equal(await count(), 0);
  await as('authenticated');
  assert.deepEqual(await read(runs[0]), expected);
  await as('service_role');
  assert.equal(await warm(runs[0]), 'ready');
  await db.exec('reset role');
  await db.query('delete from public.analyses where id = $1', [analysis]);
  assert.equal(await count(), 0);
});
