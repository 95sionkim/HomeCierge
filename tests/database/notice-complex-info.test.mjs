// 합성 자료로 공고 PDF 핵심 정보(Q-54) 카탈로그 키의 저장 검증을 PGlite에서 확인한다.
// catalog.complexInfo(단지 주요정보), rooms[].salePrice/requiredOptions.components(구성 금액),
// rooms[].subtotal.crosscheck(공고 '분양가 총액'과 일치한 쪽)는 선택 키이며,
// 엄격한 형태만 받고 이전 카탈로그(키 없음)는 그대로 저장된다. 실제 공고·API·PDF 응답이 아닌 합성 테스트 데이터다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBe03Db } from './helpers/be03-db.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const bundle = JSON.parse(readFileSync(new URL('../fixtures/ingestion-v0.json', import.meta.url), 'utf8'));
const baseInput = bundle.request;
const baseResult = JSON.parse(execFileSync('python3', ['scripts/replay_ingestion.py', 'tests/fixtures/ingestion-v0.json'], {
  cwd: root,
  encoding: 'utf8',
}));

const doc = { document: 'synthetic-notice-pdf', version: 'synthetic-v1', page: 1 };
const complexInfo = {
  status: 'confirmed',
  evidence: doc,
  fields: [
    { key: 'housing_kind', label: '주택유형', value: '민영' },
    { key: 'resale_restriction', label: '전매제한', value: '최초 당첨자 발표일(2025.01.10.)로부터 합성 기간' },
    { key: 'other', label: '합성 항목', value: '합성 값' },
  ],
  schedule: [
    { key: 'notice_date', label: '입주자모집공고일', value: '2026.10.05.(월)', date: '2026-10-05' },
    { key: 'document_submission', label: '서류접수', value: '2026.10.22.(목)~2026.10.23.(금)', date: null },
  ],
  inquiry: { label: '분양문의', value: '02-0000-0000' },
};
const saleComponents = {
  basis: 'land_building',
  items: [{ key: 'land', won: '300000000' }, { key: 'building', won: '400000000' }],
};
const optionComponents = {
  basis: 'succession_required',
  items: [
    { key: 'balcony_extension', label: '발코니확장비', won: '9000000' },
    { key: 'selected_item', label: '선택품목-합성 쿡탑', won: '1000000' },
  ],
};

let db;
let owner;

async function one(sql, params = []) {
  return (await db.query(sql, params)).rows[0];
}

async function setRole(role) {
  await db.exec('reset role');
  await db.exec(`set role ${role}`);
}

async function createOwner() {
  await db.exec('reset role');
  const userId = randomUUID();
  await db.query('insert into auth.users(id) values ($1)', [userId]);
  const chat = await one('insert into public.chats(user_id, title) values ($1, $2) returning id', [userId, '합성 핵심 정보']);
  const analysis = await one(
    `insert into public.analyses(user_id, chat_id, conditions_snapshot, rules_version)
     values ($1, $2, '{}'::jsonb, 'synthetic-rules-1') returning id`,
    [userId, chat.id],
  );
  return { userId, analysisId: analysis.id };
}

function withCatalog(mutator) {
  const copy = structuredClone(baseResult);
  mutator(copy.catalog);
  return copy;
}

async function save(snapshot) {
  await setRole('service_role');
  return (await one(
    'select public.save_ingestion_snapshot($1, $2, $3, $4, $5) as id',
    [owner.userId, owner.analysisId, randomUUID(), JSON.stringify(baseInput), JSON.stringify(snapshot)],
  )).id;
}

async function stored(id) {
  await setRole('service_role');
  return (await one('select result_snapshot from public.analysis_input_snapshots where id = $1', [id])).result_snapshot;
}

before(async () => {
  db = await createBe03Db();
  owner = await createOwner();
});

after(async () => {
  await db?.close();
});

test('previous catalogs without the new keys are still valid', async () => {
  assert.equal('complexInfo' in baseResult.catalog, false);
  assert.ok(await save(baseResult));
});

test('complex info and price components are stored in their strict shape', async () => {
  const snapshot = withCatalog(catalog => {
    catalog.complexInfo = complexInfo;
    catalog.rooms[0].salePrice.components = saleComponents;
    catalog.rooms[0].requiredOptions.components = optionComponents;
  });
  const saved = await stored(await save(snapshot));
  assert.deepEqual(saved.catalog.complexInfo, complexInfo);
  assert.deepEqual(saved.catalog.rooms[0].salePrice.components, saleComponents);
  assert.deepEqual(saved.catalog.rooms[0].requiredOptions.components, optionComponents);

  const notFound = { status: 'not_found', evidence: null, fields: [], schedule: [], inquiry: null };
  assert.ok(await save(withCatalog(catalog => { catalog.complexInfo = notFound; })));
  const partial = { ...complexInfo, status: 'partial', schedule: [], inquiry: null };
  assert.ok(await save(withCatalog(catalog => { catalog.complexInfo = partial; })));

  // 재공급 서식: 대지비+건축비 = 공급금액(A), A + 재분양비(B) = 분양가.
  const resupply = withCatalog(catalog => {
    const room = catalog.rooms[0];
    room.salePrice.components = {
      basis: 'resupply_base_plus_resale',
      items: [
        { key: 'land', won: '300000000' }, { key: 'building', won: '390000000' },
        { key: 'base_price', won: '690000000' }, { key: 'resale_cost', won: '10000000' },
      ],
    };
  });
  assert.ok(await save(resupply));
});

test('malformed complex info is rejected with invalid_ingestion_complex_info', async () => {
  const cases = [
    ['extra key', info => { info.note = 'x'; }],
    ['unknown status', info => { info.status = 'guessed'; }],
    ['unknown field key', info => { info.fields[0].key = 'housing'; }],
    ['control character in value', info => { info.fields[0].value = '민영\u0007'; }],
    ['line separator in label', info => { info.fields[0].label = '주택\u2028유형'; }],
    ['leading space in value', info => { info.fields[0].value = ' 민영'; }],
    ['value over 400 characters', info => { info.fields[0].value = '가'.repeat(401); }],
    ['label over 80 characters', info => { info.fields[0].label = '가'.repeat(81); }],
    ['more than 40 fields', info => { info.fields = Array.from({ length: 41 }, () => ({ ...complexInfo.fields[0] })); }],
    ['impossible schedule date', info => { info.schedule[0].date = '2026-02-30'; }],
    ['non ISO schedule date', info => { info.schedule[0].date = '2026.10.05'; }],
    ['missing date key', info => { delete info.schedule[1].date; }],
    ['unknown schedule key', info => { info.schedule[0].key = 'notice'; }],
    ['inquiry too long', info => { info.inquiry.value = '0'.repeat(41); }],
    ['inquiry extra key', info => { info.inquiry.url = 'https://example.invalid'; }],
    ['evidence document not in catalog', info => { info.evidence = { ...doc, document: 'other-doc' }; }],
    ['evidence page zero', info => { info.evidence = { ...doc, page: 0 }; }],
    ['confirmed without evidence', info => { info.evidence = null; }],
    ['partial without any value', info => { info.status = 'partial'; info.fields = []; info.schedule = []; }],
    ['not_found with values', info => { info.status = 'not_found'; }],
    ['fields not an array', info => { info.fields = {}; }],
  ];
  for (const [label, mutate] of cases) {
    const snapshot = withCatalog(catalog => {
      catalog.complexInfo = structuredClone(complexInfo);
      mutate(catalog.complexInfo);
    });
    await assert.rejects(save(snapshot), err => err.code === '22023' && err.message === 'invalid_ingestion_complex_info',
      `complex info case "${label}"`);
  }
  // 출처를 확인하지 못한 판본을 근거로 둘 수 없다.
  const unverified = withCatalog(catalog => {
    catalog.documents.push({ ...catalog.documents[0], version: 'synthetic-v2', originCheck: 'unverified', status: 'held',
      reasons: ['document_origin_unverified'], records: 0 });
    catalog.complexInfo = { ...structuredClone(complexInfo), evidence: { ...doc, version: 'synthetic-v2' } };
  });
  await assert.rejects(save(unverified), { code: '22023', message: 'invalid_ingestion_complex_info' });
  await assert.rejects(save(withCatalog(catalog => { catalog.complexInfo = 'confirmed'; })),
    { code: '22023', message: 'invalid_ingestion_complex_info' });
});

test('malformed price components are rejected with invalid_ingestion_room_price', async () => {
  const cases = [
    ['unknown basis', room => { room.salePrice.components = { ...saleComponents, basis: 'guess' }; }],
    ['extra key', room => { room.salePrice.components = { ...saleComponents, note: 'x' }; }],
    ['items do not add up', room => {
      room.salePrice.components = { ...saleComponents, items: [{ key: 'land', won: '300000000' }, { key: 'building', won: '400000001' }] };
    }],
    ['missing building', room => { room.salePrice.components = { ...saleComponents, items: [{ key: 'land', won: '700000000' }] }; }],
    ['duplicate key', room => {
      room.salePrice.components = { ...saleComponents, items: [
        { key: 'land', won: '300000000' }, { key: 'land', won: '0' }, { key: 'building', won: '400000000' }] };
    }],
    ['non won amount', room => {
      room.salePrice.components = { ...saleComponents, items: [{ key: 'land', won: '3e8' }, { key: 'building', won: '400000000' }] };
    }],
    ['resupply base mismatch', room => {
      room.salePrice.components = { basis: 'resupply_base_plus_resale', items: [
        { key: 'land', won: '300000000' }, { key: 'building', won: '390000000' },
        { key: 'base_price', won: '690000001' }, { key: 'resale_cost', won: '9999999' }] };
    }],
    ['components on held price', room => {
      room.salePrice = { ...room.salePrice, status: 'unverified', won: null, components: saleComponents };
      room.status = 'held';
      room.subtotal = { ...room.subtotal, status: 'held', won: null, documents: [], reasons: ['sale_price_unverified'] };
    }],
    ['option without label', room => {
      room.requiredOptions.components = { ...optionComponents, items: [{ key: 'balcony_extension', won: '10000000' }] };
    }],
    ['option sum mismatch', room => {
      room.requiredOptions.components = { ...optionComponents, items: [{ ...optionComponents.items[0], won: '9000001' },
        optionComponents.items[1]] };
    }],
    ['option label with newline', room => {
      room.requiredOptions.components = { ...optionComponents, items: [{ ...optionComponents.items[0], label: '발코니\n확장' },
        optionComponents.items[1]] };
    }],
    ['sale basis on options', room => { room.requiredOptions.components = { ...optionComponents, basis: 'land_building' }; }],
  ];
  for (const [label, mutate] of cases) {
    const snapshot = withCatalog(catalog => mutate(catalog.rooms[0]));
    await assert.rejects(save(snapshot), err => err.code === '22023' && err.message === 'invalid_ingestion_room_price',
      `components case "${label}"`);
  }
});

function crosscheckFor(room) {
  const ref = room.subtotal.documents[0];
  return { kind: 'notice_grand_total', evidence: [{ document: ref.id, version: ref.version, page: 3 }] };
}

test('subtotal crosscheck with the notice grand total is stored only in its strict shape', async () => {
  const confirmedIndex = baseResult.catalog.rooms.findIndex(room => room.subtotal.status === 'confirmed');
  assert.ok(confirmedIndex >= 0);
  const valid = withCatalog(catalog => {
    const room = catalog.rooms[confirmedIndex];
    room.subtotal.crosscheck = crosscheckFor(room);
  });
  const saved = await stored(await save(valid));
  assert.deepEqual(saved.catalog.rooms[confirmedIndex].subtotal.crosscheck, crosscheckFor(baseResult.catalog.rooms[confirmedIndex]));

  const cases = [
    ['unknown kind', check => { check.kind = 'guess'; }],
    ['extra key', check => { check.note = 'x'; }],
    ['empty evidence', check => { check.evidence = []; }],
    ['page zero', check => { check.evidence[0].page = 0; }],
    ['document outside subtotal documents', check => { check.evidence[0].document = 'other-doc'; }],
    ['duplicate evidence', check => { check.evidence.push({ ...check.evidence[0] }); }],
    ['evidence extra key', check => { check.evidence[0].won = '1'; }],
    ['more than 8 pages', check => {
      check.evidence = Array.from({ length: 9 }, (_, i) => ({ ...check.evidence[0], page: i + 1 }));
    }],
  ];
  for (const [label, mutate] of cases) {
    const snapshot = withCatalog(catalog => {
      const room = catalog.rooms[confirmedIndex];
      room.subtotal.crosscheck = crosscheckFor(room);
      mutate(room.subtotal.crosscheck);
    });
    await assert.rejects(save(snapshot), err => err.code === '22023' && err.message === 'invalid_ingestion_room_subtotal',
      `crosscheck case "${label}"`);
  }
  // 보류된 소계에는 교차 근거를 둘 수 없다.
  const held = withCatalog(catalog => {
    const room = catalog.rooms[confirmedIndex];
    const check = crosscheckFor(room);
    room.status = 'held';
    room.subtotal = { ...room.subtotal, status: 'held', won: null, documents: [], reasons: ['room_subtotal_unverified'],
      crosscheck: check };
  });
  await assert.rejects(save(held), { code: '22023', message: 'invalid_ingestion_room_subtotal' });
});

test('the Python catalog of a synthetic resupply notice passes the SQL catalog validator as is', async () => {
  // 합성 재공급 공고(단지 주요정보·A+B 공급금액표·승계 옵션표·분양가 총액)를 Python 문서 점검으로 읽은 카탈로그다.
  const script = [
    'import json',
    'from test_notice_key_info import _inspect, key_info_spec',
    'result, merged = _inspect(key_info_spec())',
    "merged['complexInfo'] = result['complexInfo']",
    'print(json.dumps(merged, ensure_ascii=False))',
  ].join('\n');
  const catalog = JSON.parse(execFileSync('python3', ['-c', script], { cwd: root + 'scripts', encoding: 'utf8' }));
  assert.equal(catalog.complexInfo.status, 'confirmed');
  assert.ok(catalog.rooms.every(room => room.subtotal.crosscheck && room.salePrice.components && room.requiredOptions.components));
  await setRole('service_role');
  const sources = (await one('select private.check_ingestion_v0_catalog($1, $2, $3) as sources',
    [JSON.stringify(catalog), JSON.stringify(catalog.target), catalog.notice.source])).sources;
  assert.deepEqual(sources, ['applyhome_notice_pdf']);
  const broken = structuredClone(catalog);
  broken.rooms[0].subtotal.crosscheck.evidence[0].document = 'other-doc';
  await assert.rejects(one('select private.check_ingestion_v0_catalog($1, $2, $3) as sources',
    [JSON.stringify(broken), JSON.stringify(broken.target), broken.notice.source]),
  { code: '22023', message: 'invalid_ingestion_room_subtotal' });
});

test('new validator helpers stay private to service_role', async () => {
  await db.exec('reset role');
  const rows = (await db.query(`
    select p.proname, has_function_privilege('authenticated', p.oid, 'execute') as auth_exec,
           has_function_privilege('anon', p.oid, 'execute') as anon_exec,
           has_function_privilege('service_role', p.oid, 'execute') as service_exec
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname in
      ('ingestion_v0_text','ingestion_v0_iso_date','ingestion_v0_complex_info','ingestion_v0_price_components',
       'ingestion_v0_subtotal_crosscheck','check_ingestion_v0_catalog')
    order by p.proname`)).rows;
  assert.equal(rows.length, 6);
  for (const row of rows) {
    assert.deepEqual([row.auth_exec, row.anon_exec, row.service_exec], [false, false, true], row.proname);
  }
});
