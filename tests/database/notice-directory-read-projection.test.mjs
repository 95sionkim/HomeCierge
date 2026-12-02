// 합성 공고 두 피드의 원래 RPC 결과를 이관·재발행·권한 변경 뒤 같은 사용자 응답과 대조한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createBe03Db } from './helpers/be03-db.mjs';

const migration = '20261202082000_notice_directory_read_projection.sql';
const schema = new URL('../../supabase/migrations/' + migration, import.meta.url);
const feeds = ['applyhome_apt', 'applyhome_remainder'];
const modelSources = feeds.map(feed => feed + '_model');
const regionSource = 'mois_legal_region_codes';
const regions = { '99999': '합성 가람구' };

function publication(observedAt, title = '합성 재공급') {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(observedAt);
  const base = {
    houseManageNo: '9900000002', noticeNo: '9900000001', edition: today, title, regionCode: '99999',
    kind: 'resupply', application: { start: today, end: today }, moveIn: { start: '2030-01', end: '2030-01' },
    inventoryComplete: false,
    models: [
      { modelNo: '01', houseType: '066.8113', apiTopPriceWon: '510000000', supplyAreaM2: null, areaEvidence: [], rooms: [] },
      { modelNo: '02', houseType: '068.9883', supplyAreaM2: null, areaEvidence: [], rooms: [] },
    ],
    reasonCodes: ['inventory_unverified', 'detail_collection_incomplete', 'application_unverified'],
    sourceIds: [feeds[1], modelSources[1]],
  };
  return {
    contractVersion: 'notice-search-index/v1', dataOrigin: 'collected', observedAt: observedAt.toISOString(),
    publicationScope: 'all_available', publicationWindow: { start: '2020-01-01', end: today }, regionCodes: Object.keys(regions),
    coverage: { status: 'complete', sources: feeds.map(source => ({ source, status: 'complete' })) },
    notices: [base, { ...base, houseManageNo: '9900000003', sourceIds: [feeds[0], modelSources[0]] },
      { ...base, houseManageNo: '9900000004', sourceIds: [...feeds,...modelSources] }],
  };
}

test('publishing prepares only permitted directory output and permission changes, rollback and legacy sources preserve the original contract', async t => {
  const db = await createBe03Db({ beforeMigration: migration });
  t.after(() => db.close());
  const owner = randomUUID();
  const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
  async function as(role) { await db.exec('reset role; set role ' + role); }
  async function read() { await as('authenticated'); return scalar('select public.read_notice_directory_index()'); }
  async function publish(index) { await as('service_role'); return db.query('select public.publish_notice_directory($1,$2)',
    [JSON.stringify(index),JSON.stringify(regions)]); }
  async function size() { await db.exec('reset role'); return scalar('select count(*)::int from private.notice_directory_read_projection'); }
  async function permission(id, value) { await db.exec('reset role'); await db.query('update public.source_registry set display_permission=$2 where id=$1',[id,value]); }
  const sql = await readFile(schema, 'utf8');
  await db.exec(`alter table auth.users add column confirmed_at timestamptz, add column is_anonymous boolean not null default false,
    add column banned_until timestamptz, add column deleted_at timestamptz`);
  await db.query('insert into auth.users(id,confirmed_at) values($1,now())',[owner]);
  await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
    [owner,JSON.stringify({ sub: owner, is_anonymous: false })]);
  await db.query(`insert into public.source_registry(id,display_name,storage_permission,reuse_permission,display_permission)
    select id,'합성 출처','allowed','allowed','allowed' from unnest($1::text[]) s(id)`,
    [[...feeds,...modelSources,regionSource,'applyhome_notice_pdf']]);
  const older = publication(new Date(Date.now() - 3000));
  const newer = publication(new Date(), '합성 새 게시');
  const legacy = structuredClone(older);
  delete legacy.publicationScope;
  legacy.publicationWindow.start = legacy.publicationWindow.end;
  legacy.coverage.sources[0].status = 'empty';
  legacy.notices = legacy.notices.slice(0, 1);
  const fallbackNotice = legacy.notices[0];
  fallbackNotice.sourceIds.push('applyhome_notice_pdf');
  const ref = { document: `applyhome:${fallbackNotice.houseManageNo}:${fallbackNotice.noticeNo}:1:1`,
    version: `sha256:${'a'.repeat(64)}`, page: 2 };
  Object.assign(fallbackNotice.models[0], { supplyAreaM2: '110.1234', areaEvidence: [ref],
    rooms: [{ room: '합성 101호', subtotalWon: '720000000', priceEvidence: [ref] }] });
  await as('service_role');
  await db.query('select public.publish_notice_search_index($1)',[JSON.stringify(legacy)]);
  const expectedLegacy = await read();
  assert.doesNotMatch(JSON.stringify(expectedLegacy), /sha256|합성 101호|720000000|110\.1234/u);
  await publish(older);
  const expected = await read();
  assert.equal(expected.notices[0].moveIn, null);
  assert.deepEqual(expected.notices[0].reasonCodes, ['application_unverified','detail_collection_incomplete']);
  assert.equal(expected.notices[0].models[0].apiTopPriceWon, '510000000');
  assert.equal('apiTopPriceWon' in expected.notices[0].models[1], false);
  await permission(modelSources[1], 'denied');
  const restricted = await read();
  assert.deepEqual(restricted.notices.map(n => n.models.length), [0,2,0]);
  await db.exec('reset role; begin');
  await db.exec(sql);
  assert.equal(await size(), 0);
  assert.deepEqual(await read(), restricted);
  await db.exec('rollback');
  await permission(modelSources[1], 'allowed');
  await db.exec(sql);
  assert.equal(await size(), 1);
  assert.deepEqual(await read(), expected);
  await db.exec('reset role; begin');
  await db.query('update auth.users set banned_until=now()+interval \'1 hour\' where id=$1',[owner]);
  await assert.rejects(read(),{ code:'42501' });
  await db.exec('rollback');
  // 캐시가 물리적으로 남아 있는 경우에도 조회 시 모델·필수 출처의 실제 권한을 확인한다.
  await db.exec('reset role; begin; alter table public.source_registry disable trigger expire_notice_directory_source_change');
  await permission(modelSources[1], 'denied');
  assert.equal(await size(), 1);
  assert.deepEqual(await read(), restricted);
  await permission(regionSource, 'denied');
  await assert.rejects(read(),{ code:'PT403' });
  await db.exec('rollback');
  await db.exec('reset role; begin');
  await db.exec(`create or replace function private.project_notice_directory(published jsonb,names jsonb,allowed_models text[])
    returns jsonb language plpgsql immutable set search_path='' as $$ begin raise exception 'SYNTHETIC_DIRECTORY_RAW_READ'; end $$`);
  assert.deepEqual(await read(), expected);
  await db.exec('rollback');

  // 동일 시각의 재전송과 미완료 트랜잭션은 공개된 이전 응답을 변경하지 않는다.
  await publish(older);
  await assert.rejects(publish({ ...older, notices: older.notices.slice(1) }),{ code:'PT409' });
  assert.deepEqual(await read(), expected);
  await db.exec('reset role; begin');
  await publish(newer);
  assert.equal((await read()).notices[0].title, '합성 새 게시');
  await db.exec('rollback');
  assert.deepEqual(await read(), expected);
  await permission(modelSources[1], 'denied');
  assert.equal(await size(), 0);
  assert.deepEqual(await read(), restricted);
  await permission(modelSources[1], 'allowed');
  await publish(newer);
  assert.equal(await size(), 1);
  assert.equal((await read()).notices[0].title, '합성 새 게시');
  await assert.rejects(publish(older),{ code:'PT409' });
  assert.equal((await read()).notices[0].title, '합성 새 게시');
  await permission('applyhome_notice_pdf','denied');
  assert.equal(await size(), 1);
  await db.exec('reset role');
  await db.query('update public.source_registry set retention_days=7 where id=$1',[regionSource]);
  assert.equal(await size(), 0);
  await assert.rejects(read(),{ code:'PT403' });
  await db.exec('reset role');
  await db.query('update public.source_registry set retention_days=null where id=$1',[regionSource]);
  assert.equal((await read()).notices[0].title, '합성 새 게시');
  for (const role of ['anon','authenticated','service_role']) {
    await as(role);
    await assert.rejects(db.query('select response from private.notice_directory_read_projection'),{ code:'42501' });
    await assert.rejects(db.query('delete from private.notice_directory_read_projection'),{ code:'42501' });
    await assert.rejects(db.query("select private.store_notice_directory_projection('{}','{}')"),{ code:'42501' });
    await assert.rejects(db.query("select private.project_notice_directory('{}','{}','{}')"),{ code:'42501' });
  }
  await db.exec('reset role');
  await db.query('delete from private.notice_directory_publication');
  assert.equal(await size(), 0);
  assert.deepEqual(await read(), expectedLegacy);
});
