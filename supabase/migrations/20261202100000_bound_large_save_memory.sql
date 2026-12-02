-- 큰 분석 결과(거래 수천~1만 건대, 압축 MB 단위 수집본) 저장의 DB 메모리 최고점을 낮춘다.
-- 2026-12-02 운영에서 6,507건 수집본을 finish_notice_with_evidence로 저장하던 중 인스턴스가 재시작됐다.
-- PGlite 합성 측정(6,500건, 요청 본문 약 18MB)에서 원인을 두 곳으로 확인했다.
--   1) PostgREST는 이름 인자를 json_to_record로 풀며 jsonb 인자마다 입력 변환을 한다. 그 중간 메모리(약 400MB)가
--      문장이 끝날 때까지 남아 저장 함수가 실행되는 내내 유지됐다.
--   2) 수집본 전체를 텍스트로 바꿔 정규식으로 원문 키를 미리 찾는 검사가 최고점을 약 130MB 더 올렸다
--      (12MB 텍스트와 정규식용 넓은 문자 배열).
-- 저장 검증의 규칙·오류 코드·원자성·임대·권한 확인은 바꾸지 않는다. 기존 RPC 3종도 그대로 둔다.

-- 1. 원문 키 검사: `strict $.** ? (객체 자신의 키만 보는 조건)` 형태의 경로를 최상위 키, 최상위 값,
-- 최상위 배열의 원소 단위로 나눠 실행한다. 전체 문서에 같은 경로를 실행한 결과와 같고,
-- 경로 실행의 중간 메모리는 가장 큰 단위(예: 거래 묶음 하나) 크기로 제한된다.
create or replace function private.raw_payload_key_exists(p_value jsonb, p_path jsonpath)
returns boolean language plpgsql immutable parallel safe set search_path = ''
set plan_cache_mode = force_generic_plan as $$
declare
  is_object boolean := jsonb_typeof(p_value) = 'object';
  member_path text[];
  member_selector text;
  member_type jsonb;
  member_count integer;
begin
  if p_value is null or p_path is null then
    return null;
  end if;
  if jsonb_typeof(p_value) not in ('object', 'array') then
    return false;
  end if;
  -- 최상위 객체 자신은 키만 남긴 사본으로 본다. 값은 아래에서 단위별로 본다.
  if is_object and jsonb_path_exists(
    coalesce((select jsonb_object_agg(k.key, null) from jsonb_object_keys(p_value) as k(key)), '{}'::jsonb),
    p_path
  ) then
    return true;
  end if;
  -- `#>` 경로 접근은 중간 값을 복사하지 않는다. 최상위 값이 배열이면 원소마다, 아니면 값 전체에 경로를 실행한다.
  for member_path in
    select array[k.key] from jsonb_object_keys(case when is_object then p_value else '{}'::jsonb end) as k(key)
    union all
    select array[(i - 1)::text] from generate_series(1, case when is_object then 0 else jsonb_array_length(p_value) end) as i
  loop
    -- 값의 형식과 길이는 경로 함수로 읽어 값 전체를 복사하지 않는다.
    member_selector := format(case when is_object then 'strict $.%s' else 'strict $[%s]' end,
      case when is_object then to_json(member_path[1])::text else member_path[1] end);
    member_type := jsonb_path_query_first(p_value, (member_selector || '.type()')::jsonpath);
    if member_type = '"array"'::jsonb then
      member_count := jsonb_path_query_first(p_value, (member_selector || '.size()')::jsonpath)::integer;
      for i in 0 .. member_count - 1 loop
        if jsonb_path_exists(p_value #> (member_path || i::text), p_path) then
          return true;
        end if;
      end loop;
    elsif jsonb_path_exists(p_value #> member_path, p_path) then
      return true;
    end if;
  end loop;
  return false;
end;
$$;
revoke all on function private.raw_payload_key_exists(jsonb, jsonpath) from public, anon, authenticated;
grant execute on function private.raw_payload_key_exists(jsonb, jsonpath) to service_role;

-- 직전 정의: 20261127150000_set_based_save_validation.sql. 결과(참/거짓/NULL)는 같다.
create or replace function private.comparison_contains_raw_payload(value jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select private.raw_payload_key_exists(value, 'strict $.** ? (@.type() == "object" &&
    (exists(@.body) || exists(@.response) || exists(@.payload) || exists(@.raw) || exists(@.rawBody) || exists(@.rawApi) ||
     exists(@.rawPdf) || exists(@.rawResponse) || exists(@.pdfBytes) || exists(@.pdfText) || exists(@.fileBytes)))');
$$;

-- 2. 스냅샷 저장 트리거: 전체 텍스트 정규식 사전 검사를 나눠 실행하는 경로 검사로 바꾼다. 나머지 검증은 같다.
-- 직전 정의: 20261127150000_set_based_save_validation.sql, 계획 설정: 20261202081000_bound_ingestion_validation_plan_memory.sql
create or replace function private.prepare_ingestion_snapshot()
returns trigger language plpgsql security invoker set search_path = ''
set plan_cache_mode = force_generic_plan as $$
declare
  input jsonb := new.input_snapshot;
  result jsonb := new.result_snapshot;
  target jsonb := input->'target';
  period jsonb := result->'period';
  catalog jsonb := result->'catalog';
  regions jsonb := input->'requestRegionCodes';
  kinds jsonb := input->'tradeKinds';
  months jsonb;
  period_months jsonb;
  scope jsonb;
  coverage jsonb;
  catalog_refs jsonb;
  batch jsonb;
  source_id text;
  month text;
  collection_kind text;
  requested_sources text[];
  document_sources text[];
  storage_sources text[];
  permitted_source_count bigint;
  retention_enforcement_required boolean;
  batch_count integer;
begin
  if not coalesce(private.ingestion_v0_object(input,array['noticeSource','target','asOf','start','end',
      'requestRegionCodes','tradeKinds','pageSize'])
    and private.ingestion_v0_object(target,array['houseManageNo','noticeNo','edition'])
    and target ?& array['houseManageNo','noticeNo','edition']
    and input->>'noticeSource' in ('applyhome_apt','applyhome_remainder')
    and input->>'asOf' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and pg_input_is_valid(input->>'asOf','date')
    and jsonb_typeof(regions) = 'array' and jsonb_typeof(kinds) = 'array'
    and (not input ? 'pageSize' or (jsonb_typeof(input->'pageSize') = 'number' and input->>'pageSize' ~ '^[1-9][0-9]*$')),
    false) then
    raise exception 'invalid_ingestion_request' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_each(target) as t(key,value)
      where jsonb_typeof(t.value) <> 'string' or t.value #>> '{}' = '' or t.value #>> '{}' <> btrim(t.value #>> '{}'))
    or jsonb_array_length(regions) = 0 or jsonb_array_length(kinds) = 0
    or exists (select 1 from jsonb_array_elements(regions) as r(value) where jsonb_typeof(r.value) <> 'string'
      or r.value #>> '{}' !~ '^[0-9]{5}$')
    or exists (select 1 from jsonb_array_elements(kinds) as k(value) where k.value not in ('"sale"'::jsonb,'"presale_right"'::jsonb,'"occupancy_right"'::jsonb))
    or (select count(distinct value) from jsonb_array_elements(regions)) <> jsonb_array_length(regions)
    or (select count(distinct value) from jsonb_array_elements(kinds)) <> jsonb_array_length(kinds) then
    raise exception 'invalid_ingestion_request_scope' using errcode = '22023';
  end if;

  if not coalesce(private.ingestion_v0_object(result,array['contractVersion','dataOrigin','target','asOf',
      'period','requestRegionCodes','tradeKinds','catalogCollections','catalog','tradeBatches'])
    and result->>'contractVersion' = 'ingestion/v0' and result->>'dataOrigin' in ('synthetic','collected')
    and result->'target' = target and result->'asOf' = input->'asOf'
    and result->'requestRegionCodes' = regions and result->'tradeKinds' = kinds
    and jsonb_typeof(result->'catalogCollections') = 'array' and jsonb_path_query_first(result, 'lax $.tradeBatches.type()') = '"array"'::jsonb
    and private.ingestion_v0_object(period,array['status','source','asOf','start','end','bounds','months','inProgressMonth','decision'])
    and period->'asOf' = input->'asOf' and period->>'bounds' = 'inclusive'
    and period->>'status' in ('confirmed','decision_required'), false)
    or private.raw_payload_key_exists(result, 'strict $.** ? (@.type() == "object" &&
      (exists(@.body) || exists(@.response) || exists(@.payload) || exists(@.rawBody) || exists(@.rawApi) ||
       exists(@.rawPdf) || exists(@.rawResponse) || exists(@.pdfBytes) || exists(@.pdfText) || exists(@.fileBytes)))') then
    raise exception 'invalid_ingestion_result' using errcode = '22023';
  end if;

  new.as_of := (input->>'asOf')::date;
  new.page_size := coalesce((input->>'pageSize')::numeric,100);
  new.notice_source := input->>'noticeSource';
  new.house_manage_no := target->>'houseManageNo';
  new.notice_no := target->>'noticeNo';
  new.edition := target->>'edition';
  new.contract_version := result->>'contractVersion';
  new.data_origin := result->>'dataOrigin';

  if new.as_of < date '0002-01-01'
    or ((input->>'start' is null) <> (input->>'end' is null))
    or period->>'source' is distinct from (case when input->>'start' is null then 'default_recent_year' else 'user_confirmed' end) then
    raise exception 'invalid_ingestion_date_scope' using errcode = '22023';
  end if;
  if period->>'status' = 'confirmed' then
    if not coalesce(period->>'start' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and pg_input_is_valid(period->>'start','date')
      and period->>'end' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and pg_input_is_valid(period->>'end','date')
      and (case when input->>'start' is not null then input->'start' = period->'start' and input->'end' = period->'end'
        else input->'asOf' = period->'end' end), false) then
      raise exception 'invalid_ingestion_period' using errcode = '22023';
    end if;
    new.period_start := (period->>'start')::date;
    new.period_end := (period->>'end')::date;
    if new.period_start > new.period_end or new.period_end > new.as_of then
      raise exception 'invalid_ingestion_period' using errcode = '22023';
    end if;
    select jsonb_agg(to_char(boundary,'YYYYMM') order by boundary) into period_months
      from generate_series(date_trunc('month',new.period_start::timestamp),
        date_trunc('month',new.period_end::timestamp),interval '1 month') as m(boundary);
    months := period->'months';
    if months is distinct from period_months then
      raise exception 'invalid_ingestion_period_months' using errcode = '22023';
    end if;
  else
    if input->>'start' is not null or period->'start' is distinct from 'null'::jsonb
      or period->'end' is distinct from 'null'::jsonb or period->'months' is distinct from 'null'::jsonb
      or period#>>'{decision,decisionId}' is distinct from 'D-02' then
      raise exception 'invalid_ingestion_undecided_period' using errcode = '22023';
    end if;
    months := '[]'::jsonb;
  end if;

  document_sources := private.check_ingestion_v0_catalog(catalog,target,new.notice_source);
  scope := jsonb_build_object('cond[HOUSE_MANAGE_NO::EQ]',new.house_manage_no,'cond[PBLANC_NO::EQ]',new.notice_no);
  if jsonb_array_length(result->'catalogCollections') <> 2
    or (select count(distinct value->>'source') from jsonb_array_elements(result->'catalogCollections')) <> 2 then
    raise exception 'invalid_ingestion_catalog_collections' using errcode = '22023';
  end if;
  for coverage in select value from jsonb_array_elements(result->'catalogCollections') loop
    source_id := coverage->>'source';
    collection_kind := case when source_id = new.notice_source then 'notice' else 'model' end;
    if not coalesce(private.ingestion_v0_object(coverage,array['source','scope','status','pagesExpected','missingPages',
        'reportedTotalCount','rowsReceived','totalCountChanged','collectedAt','error','reasons'])
      and source_id in (new.notice_source,new.notice_source || '_model') and coverage->'scope' = scope
      and catalog#>array['collections',collection_kind,'source'] = coverage->'source'
      and catalog#>array['collections',collection_kind,'declaredStatus'] = coverage->'status'
      and catalog#>array['collections',collection_kind,'observations'] = coverage->'rowsReceived', false) then
      raise exception 'invalid_ingestion_catalog_collection_scope' using errcode = '22023';
    end if;
    perform private.check_ingestion_v0_coverage(coverage,coverage->'reasons',new.page_size);
    if collection_kind = 'notice' then
      catalog_refs := catalog#>'{notice,evidence}';
    else
      select coalesce(jsonb_agg(ref.value),'[]'::jsonb) into catalog_refs
        from jsonb_array_elements(catalog->'housingTypes') as m(value)
        cross join lateral jsonb_array_elements(m.value->'evidence') as ref(value);
    end if;
    if jsonb_array_length(catalog_refs) > (coverage->>'rowsReceived')::bigint
      or exists (select 1 from jsonb_array_elements(catalog_refs) as ref(value)
        group by ref.value->'page',ref.value->'position' having count(*) > 1)
      or exists (select 1 from jsonb_array_elements(catalog_refs) as ref(value)
        where not coalesce(private.ingestion_v0_object(ref.value,array['collection','page','position'])
          and ref.value->>'collection' = collection_kind
          and private.ingestion_v0_count(ref.value->'page',1,coalesce((coverage->>'pagesExpected')::integer,1))
          and private.ingestion_v0_count(ref.value->'position',1,9223372036854775807)
          and not (coverage->'missingPages' @> jsonb_build_array(ref.value->'page')), false)) then
      raise exception 'invalid_ingestion_catalog_locations' using errcode = '22023';
    end if;
  end loop;

  -- 거래 묶음 배열 전체를 꺼내 복사하지 않는다. 묶음은 순서 번호로 `#>` 경로를 따라 하나씩 읽는다.
  batch_count := jsonb_path_query_first(result, 'strict $.tradeBatches.size()')::integer;
  requested_sources := array_remove(array[
    case when kinds ? 'sale' then 'apt_trade' end,
    case when kinds ?| array['presale_right','occupancy_right'] then 'apt_rights' end],null);
  if batch_count <> jsonb_array_length(regions)::bigint * jsonb_array_length(months) * cardinality(requested_sources)
    or exists (select 1 from generate_series(0, batch_count - 1) as b(ord)
      cross join lateral (select result #> array['tradeBatches', b.ord::text, 'record'] as record) as b_record
      group by b_record.record->>'source', b_record.record->>'requestRegionCode', b_record.record->>'month' having count(*) > 1)
    or exists (select 1 from generate_series(0, batch_count - 1) as b(ord)
      group by result #>> array['tradeBatches', b.ord::text, 'record', 'recordId'] having count(*) > 1) then
    raise exception 'invalid_ingestion_trade_batch_set' using errcode = '22023';
  end if;

  for batch_index in 0 .. batch_count - 1 loop
    batch := result #> array['tradeBatches', batch_index::text];
    coverage := batch->'record';
    source_id := coverage->>'source';
    month := coverage->>'month';
    if not coalesce(private.ingestion_v0_object(batch,array['record','reasons','trades'])
      and private.ingestion_v0_object(coverage,array['recordId','source','tradeKinds','requestRegionCode','month','status',
        'pagesExpected','missingPages','reportedTotalCount','rowsReceived','totalCountChanged','collectedAt','error'])
      and jsonb_typeof(coverage->'recordId') = 'string' and btrim(coverage->>'recordId') <> ''
      and source_id = any(requested_sources) and regions ? (coverage->>'requestRegionCode')
      and month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and months ? replace(month,'-','')
      and coverage->'tradeKinds' = (select jsonb_agg(value order by ordinality)
        from jsonb_array_elements(kinds) with ordinality
        where (source_id = 'apt_trade') = (value = '"sale"'::jsonb))
      and jsonb_typeof(batch->'trades') = 'array', false) then
      raise exception 'invalid_ingestion_trade_batch_scope' using errcode = '22023';
    end if;
    perform private.check_ingestion_v0_coverage(coverage,batch->'reasons',new.page_size);
    if to_jsonb(jsonb_array_length(batch->'trades')) <> coverage->'rowsReceived' then
      raise exception 'invalid_ingestion_trade_locations' using errcode = '22023';
    end if;
  end loop;

  if exists (
    select 1
    from generate_series(0, batch_count - 1) as b(ord)
    cross join lateral jsonb_array_elements(result #> array['tradeBatches', b.ord::text, 'trades']) as t(val)
    group by b.ord, t.val#>'{provenance,page}', t.val#>'{provenance,position}'
    having count(*) > 1
  ) then
    raise exception 'invalid_ingestion_trade_locations' using errcode = '22023';
  end if;

  if exists (
    with batches as (
      select
        b.val->'trades' as trades,
        b.val#>>'{record,source}' as source_id,
        jsonb_build_object(
          'LAWD_CD', b.val#>>'{record,requestRegionCode}',
          'DEAL_YMD', replace(b.val#>>'{record,month}', '-', '')
        ) as scope,
        coalesce((b.val#>>'{record,pagesExpected}')::integer, 1) as max_page,
        array(
          select m.val::integer
          from jsonb_array_elements_text(b.val#>'{record,missingPages}') as m(val)
        ) as missing_pages
      from generate_series(0, batch_count - 1) as g(ord)
      cross join lateral (select result #> array['tradeBatches', g.ord::text] as val offset 0) as b
    )
    select 1
    from batches b
    cross join lateral jsonb_array_elements(b.trades) as t(val)
    where not coalesce(
      (case when jsonb_typeof(t.val) = 'object'
        then (t.val - array['normalizerVersion','provenance','tradeKind',
          'tradeKindBasis','contractDate','amount','exclusiveArea','supplyArea','cancellation','identifiers','attributes',
          'withheldFields','checks','disposition','exclusionReason','exclusionReasons','issues','pendingReasons']) = '{}'::jsonb
        else false end)
      and t.val->>'normalizerVersion' = 'ingestion-trades/v0'
      and (case when jsonb_typeof(t.val->'provenance') = 'object'
        then ((t.val->'provenance') - array['source','request','page','position']) = '{}'::jsonb
        else false end)
      and t.val#>>'{provenance,source}' = b.source_id
      and t.val#>'{provenance,request}' = b.scope
      and (case
        when jsonb_typeof(t.val#>'{provenance,page}') = 'number'
          and (t.val#>>'{provenance,page}') ~ '^[0-9]+$'
        then (t.val#>>'{provenance,page}')::numeric between 1 and b.max_page
        else false end)
      and (case
        when jsonb_typeof(t.val#>'{provenance,position}') = 'number'
          and (t.val#>>'{provenance,position}') ~ '^[0-9]+$'
        then (t.val#>>'{provenance,position}')::numeric between 1 and 9223372036854775807
        else false end)
      and (case
        when b.missing_pages = '{}'::integer[] then true
        when jsonb_typeof(t.val#>'{provenance,page}') = 'number'
          and (t.val#>>'{provenance,page}') ~ '^[0-9]+$'
          and (t.val#>>'{provenance,page}')::numeric between 1 and b.max_page
        then not ((t.val#>>'{provenance,page}')::integer = any(b.missing_pages))
        else false end)
      and (case
        when b.source_id = 'apt_trade' then t.val->>'tradeKind' = 'sale'
        else t.val->'tradeKind' = 'null'::jsonb or t.val->>'tradeKind' in ('presale_right','occupancy_right') end)
      and t.val->>'disposition' in ('excluded','held','follow_up_required')
      and t.val#>>'{cancellation,status}' in ('cancelled','not_marked','unknown')
      and (case
        when t.val#>'{contractDate,date}' = 'null'::jsonb then true
        when jsonb_typeof(t.val#>'{contractDate,date}') = 'string'
          and t.val#>>'{contractDate,date}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        then pg_input_is_valid(t.val#>>'{contractDate,date}','date')
        else false end)
      and (t.val#>'{amount,won}' = 'null'::jsonb
        or (jsonb_typeof(t.val#>'{amount,won}') = 'string'
          and t.val#>>'{amount,won}' ~ '^[1-9][0-9]{0,19}$'))
      and t.val#>>'{exclusiveArea,basis}' = 'exclusive'
      and (t.val#>'{exclusiveArea,m2}' = 'null'::jsonb
        or (jsonb_typeof(t.val#>'{exclusiveArea,m2}') = 'string'
          and length(t.val#>>'{exclusiveArea,m2}') <= 24
          and t.val#>>'{exclusiveArea,m2}' ~ '^([1-9][0-9]*(\.[0-9]+)?|0\.[0-9]*[1-9][0-9]*)$'))
      and t.val#>>'{supplyArea,basis}' = 'supply'
      and t.val#>>'{supplyArea,status}' = 'unverified'
      and t.val#>'{supplyArea,m2}' = 'null'::jsonb,
      false
    )
  ) then
    raise exception 'invalid_ingestion_trade_observation' using errcode = '22023';
  end if;

  if exists (
    with batches as (
      select
        b.val->'trades' as trades,
        (b.val#>>'{record,reportedTotalCount}')::bigint as reported_total
      from generate_series(0, batch_count - 1) as g(ord)
      cross join lateral (select result #> array['tradeBatches', g.ord::text] as val offset 0) as b
      where b.val#>>'{record,status}' = 'complete'
    )
    select 1
    from batches b
    cross join lateral jsonb_array_elements(b.trades) as t(val)
    where (t.val#>>'{provenance,position}')::bigint > least(
      new.page_size,
      b.reported_total - ((t.val#>>'{provenance,page}')::integer - 1) * new.page_size
    )
  ) then
    raise exception 'invalid_ingestion_trade_position' using errcode = '22023';
  end if;

  select a.conditions_snapshot,a.rules_version,a.notice_id,a.housing_type_id
    into new.conditions_snapshot,new.rules_version,new.notice_id,new.housing_type_id
    from public.analyses a where (a.id,a.user_id) = (new.analysis_id,new.user_id) for share;
  if not found then
    raise exception 'ingestion_analysis_owner_mismatch' using errcode = '23503';
  end if;

  if new.conditions_snapshot ? 'ingestion_target' then
    if new.conditions_snapshot->'ingestion_target' is distinct from (target || jsonb_build_object('noticeSource',new.notice_source)) then
      raise exception 'ingestion_analysis_target_mismatch' using errcode = '22023';
    end if;
    new.target_binding_status := 'matched';
  elsif new.notice_id is not null then
    new.target_binding_status := 'unverified';
  else
    new.target_binding_status := 'unspecified';
  end if;

  if new.data_origin = 'collected' then
    if 'user_upload' = any(document_sources) then
      -- 소유자 등록 파일에 바인딩되지 않은 업로드는 계속 ingestion_upload_binding_required(42501)로 차단한다.
      perform private.verify_and_lock_snapshot_uploads(new.user_id, new.analysis_id, catalog->'documents');
    end if;
    storage_sources := array[new.notice_source,new.notice_source || '_model']
      || array(select src from unnest(document_sources) as s(src) where src is distinct from 'user_upload');
    if jsonb_array_length(months) > 0 then storage_sources := storage_sources || requested_sources; end if;
    select count(*),bool_or(permitted.retention_days is not null)
      into permitted_source_count,retention_enforcement_required
      from (select r.retention_days from public.source_registry r
        where r.id = any(storage_sources) and r.storage_permission = 'allowed' order by r.id for share) as permitted;
    if array_position(storage_sources,null) is not null
      or permitted_source_count <> (select count(distinct source) from unnest(storage_sources) as s(source)) then
      raise exception 'ingestion_storage_not_allowed' using errcode = '42501';
    end if;
    if retention_enforcement_required then
      raise exception 'ingestion_retention_enforcement_required' using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

-- 4. 큰 jsonb 인자·변수를 쓰는 저장 경로 함수는 맞춤 계획마다 값을 상수로 복사하지 않도록 일반 계획을 쓴다.
-- 직전 정의의 본문은 바꾸지 않는다(20261202081000과 같은 설정).
alter function public.save_ingestion_snapshot(uuid, uuid, uuid, jsonb, jsonb) set plan_cache_mode = force_generic_plan;
alter function private.save_funding_schedule_snapshot(uuid, uuid, uuid, jsonb, jsonb, jsonb) set plan_cache_mode = force_generic_plan;
alter function private.finish_analysis_run_core(uuid, integer, uuid, jsonb, jsonb, boolean) set plan_cache_mode = force_generic_plan;
alter function public.finish_analysis_comparison(uuid, integer, uuid, jsonb, jsonb, jsonb) set plan_cache_mode = force_generic_plan;
alter function private.finish_notice_with_funding(uuid, integer, uuid, jsonb, jsonb, jsonb, jsonb) set plan_cache_mode = force_generic_plan;
alter function private.finish_notice_with_evidence(uuid, integer, uuid, jsonb, jsonb, jsonb, jsonb, text[], jsonb, jsonb)
  set plan_cache_mode = force_generic_plan;
alter function private.validate_and_store_comparison_evidence(public.analysis_input_snapshots, jsonb, text[], jsonb)
  set plan_cache_mode = force_generic_plan;
alter function private.check_funding_schedules(public.analysis_input_snapshots, jsonb) set plan_cache_mode = force_generic_plan;
alter function private.check_approved_condition_comparison(private.analysis_runs, public.analysis_input_snapshots, private.analysis_chat_turns, jsonb)
  set plan_cache_mode = force_generic_plan;

-- 5. 공고 실행 비교 결과 대조: 수집본 전체 거래 묶음을 복사·전개하지 않고 묶음 기록만 대조한다. 규칙·오류는 같다.
-- 직전 정의: 20261126150000_auto_comparison_evidence.sql
create or replace function private.check_notice_run_comparison()
returns trigger language plpgsql set search_path = ''
set plan_cache_mode = force_generic_plan as $$
declare
  job private.analysis_runs%rowtype;
  capture_result jsonb;
  capture_period jsonb;
  capture_records jsonb;
  capture_batch_count integer;
  has_pinned_evidence boolean;
begin
  select * into job from private.analysis_runs r
    where r.id = new.run_id and r.input->>'kind' in ('notice', 'upload_supplement');
  if not found then
    return new;
  end if;
  select s.result_snapshot into capture_result from public.analysis_input_snapshots s
    where (s.id, s.analysis_id, s.user_id) = (job.snapshot_id, job.analysis_id, job.user_id);
  -- 수집본은 변수에 한 번만 풀고, 대조에 필요한 기간·묶음 기록만 남긴 뒤 바로 놓는다.
  capture_period := capture_result->'period';
  capture_batch_count := jsonb_path_query_first(capture_result, 'lax $.tradeBatches.size()')::integer;
  capture_records := jsonb_path_query_array(capture_result, 'lax $.tradeBatches[*].record');
  capture_result := null;
  has_pinned_evidence := (
    job.input->>'kind' in ('notice', 'upload_supplement')
    and job.comparison_evidence_pinned
    and exists (select 1 from private.comparison_evidence e where e.snapshot_id = job.snapshot_id)
  );

  if not coalesce(
    new.result->'target' @> (job.notice_request->'target')
    and new.result#>'{conditions,asOf}' = job.notice_request->'asOf'
    and new.result#>'{conditions,period}' = capture_period
    and (case when capture_period->>'status' = 'confirmed' then
      new.result#>'{target,modelNo}' = job.input->'modelNo'
      and jsonb_typeof(new.result#>'{target,houseType}') = 'string'
      and private.notice_run_house_type(new.result#>>'{target,houseType}') = job.notice_house_type
      and new.result#>'{conditions,tradeKinds}' = job.notice_request->'tradeKinds'
    else
      new.result#>'{target,modelNo}' = 'null'::jsonb
      and new.result#>'{target,houseType}' = 'null'::jsonb
      and new.result#>'{conditions,tradeKinds}' = '[]'::jsonb
    end)
    and (
      has_pinned_evidence
      or (
        new.result->>'completeness' <> 'complete'
        and new.result->'appliedScope' = 'null'::jsonb
        and new.result->'rankingComplete' = 'false'::jsonb
        and new.result->'comparables' = '[]'::jsonb
        and new.result->'targetReferences' = '[]'::jsonb
        and coalesce(new.result->'candidatePool', '[]'::jsonb) = '[]'::jsonb
        and new.result->'tradeKinds' = '{}'::jsonb
        and new.result->'exclusions' = '[]'::jsonb
        and new.result#>'{regionDecision,priority}' = 'null'::jsonb
        and new.result#>'{regionDecision,expansion}' = 'null'::jsonb
      )
    ),
    false
  )
    or jsonb_array_length(new.result->'collections') <> capture_batch_count
    or jsonb_array_length(capture_records) <> capture_batch_count
    or exists (
      select 1 from jsonb_array_elements(capture_records) as capture(record)
      where not exists (
        select 1 from jsonb_array_elements(new.result->'collections') as c(value)
        where (c.value->'source', c.value->'requestRegionCode', c.value->'month', c.value->'tradeKinds')
          = (capture.record->'source', capture.record->'requestRegionCode', capture.record->'month', capture.record->'tradeKinds')
          and (c.value->'status' = capture.record->'status'
            or (c.value->>'status' = 'partial' and capture.record->>'status' in ('complete', 'empty')))
      )
    ) then
    raise exception 'invalid_notice_comparison_result' using errcode = '22023';
  end if;
  return new;
end;
$$;

-- 3. 저장 RPC 본문 직접 전달: PostgREST는 이름 없는 json 인자 하나만 받는 함수에 요청 본문을 그대로 넘긴다.
-- 본문 키는 기존 RPC의 인자 이름과 같다. 큰 인자는 한 문장씩 jsonb로 바꿔 변환 중간 메모리를 문장마다 돌려준다.
-- JSON null과 생략한 선택 인자는 기존 RPC(json_to_record)와 같이 SQL NULL로 넘긴다.
create or replace function private.finish_analysis_payload(p_body json, p_rpc text)
returns jsonb language plpgsql set search_path = ''
set plan_cache_mode = force_generic_plan as $$
declare
  allowed text[] := case p_rpc
    when 'finish_analysis_comparison' then
      array['p_run_id','p_generation','p_lease_token','p_input','p_result','p_comparison']
    when 'finish_notice_with_funding' then
      array['p_run_id','p_generation','p_lease_token','p_input','p_result','p_comparison','p_schedules']
    when 'finish_notice_with_evidence' then
      array['p_run_id','p_generation','p_lease_token','p_input','p_result','p_comparison',
        'p_evidence','p_evidence_sources','p_evidence_metadata','p_schedules']
  end;
  required text[] := case p_rpc
    when 'finish_notice_with_evidence' then
      array['p_run_id','p_generation','p_lease_token','p_input','p_result','p_comparison','p_evidence','p_evidence_sources']
    else allowed
  end;
  seen text[] := '{}';
  field_keys text[];
  field_values json[];
  field_key text;
  field_value json;
  v_run_id uuid;
  v_generation integer;
  v_lease_token uuid;
  v_input jsonb;
  v_result jsonb;
  v_comparison jsonb;
  v_evidence jsonb;
  v_sources text[];
  v_metadata jsonb;
  v_schedules jsonb;
begin
  if allowed is null or json_typeof(p_body) is distinct from 'object' then
    raise exception 'invalid_analysis_finish_payload' using errcode = '22023';
  end if;
  -- 본문을 최상위 키 단위로 한 번만 나눈다. 나누는 문장과 jsonb 변환 문장을 분리해 중간 메모리가 겹치지 않게 한다.
  select coalesce(array_agg(e.key order by e.ordinality), '{}'), coalesce(array_agg(e.value order by e.ordinality), '{}')
    into field_keys, field_values
    from json_each(p_body) with ordinality as e;
  for i in 1 .. cardinality(field_keys) loop
    field_key := field_keys[i];
    if not field_key = any(allowed) or field_key = any(seen) then
      raise exception 'invalid_analysis_finish_payload' using errcode = '22023';
    end if;
    seen := seen || field_key;
    field_value := field_values[i];
    continue when json_typeof(field_value) = 'null';
    case field_key
      when 'p_run_id' then v_run_id := field_value #>> '{}';
      when 'p_generation' then v_generation := field_value #>> '{}';
      when 'p_lease_token' then v_lease_token := field_value #>> '{}';
      when 'p_input' then v_input := field_value::jsonb;
      when 'p_result' then v_result := field_value::jsonb;
      when 'p_comparison' then v_comparison := field_value::jsonb;
      when 'p_evidence' then v_evidence := field_value::jsonb;
      when 'p_evidence_sources' then
        if json_typeof(field_value) <> 'array' then
          raise exception 'invalid_analysis_finish_payload' using errcode = '22023';
        end if;
        v_sources := array(select json_array_elements_text(field_value));
      when 'p_evidence_metadata' then v_metadata := field_value::jsonb;
      when 'p_schedules' then v_schedules := field_value::jsonb;
    end case;
  end loop;
  field_values := null;
  field_value := null;
  if not required <@ seen then
    raise exception 'invalid_analysis_finish_payload' using errcode = '22023';
  end if;

  if p_rpc = 'finish_notice_with_evidence' then
    return private.finish_notice_with_evidence(v_run_id, v_generation, v_lease_token, v_input, v_result,
      v_comparison, v_evidence, v_sources, v_metadata, v_schedules);
  elsif p_rpc = 'finish_notice_with_funding' then
    return private.finish_notice_with_funding(v_run_id, v_generation, v_lease_token, v_input, v_result,
      v_comparison, v_schedules);
  end if;
  return public.finish_analysis_comparison(v_run_id, v_generation, v_lease_token, v_input, v_result, v_comparison);
end;
$$;
revoke all on function private.finish_analysis_payload(json, text) from public, anon, authenticated;
grant execute on function private.finish_analysis_payload(json, text) to service_role;

create or replace function public.finish_analysis_comparison_json(json)
returns jsonb language plpgsql set search_path = '' as $$
begin
  return private.finish_analysis_payload($1, 'finish_analysis_comparison');
end;
$$;
create or replace function public.finish_notice_with_funding_json(json)
returns jsonb language plpgsql set search_path = '' as $$
begin
  return private.finish_analysis_payload($1, 'finish_notice_with_funding');
end;
$$;
create or replace function public.finish_notice_with_evidence_json(json)
returns jsonb language plpgsql set search_path = '' as $$
begin
  return private.finish_analysis_payload($1, 'finish_notice_with_evidence');
end;
$$;
revoke all on function public.finish_analysis_comparison_json(json) from public, anon, authenticated;
revoke all on function public.finish_notice_with_funding_json(json) from public, anon, authenticated;
revoke all on function public.finish_notice_with_evidence_json(json) from public, anon, authenticated;
grant execute on function public.finish_analysis_comparison_json(json) to service_role;
grant execute on function public.finish_notice_with_funding_json(json) to service_role;
grant execute on function public.finish_notice_with_evidence_json(json) to service_role;

notify pgrst, 'reload schema';
