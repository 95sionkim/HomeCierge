-- 2026-12-03 사용자 요청(Q-67): 분석 대화가 분석 수집 자료 전체를 검색(RAG)해 답한다.
-- 임대 중인 작업자에게 같은 분석 실행의 수집 자료(공고 API 필드, 주택형, 공식 공고문 구조화 자료 전체, 수집 실거래 행)를
-- 출처 권한으로 거른 뒤 돌려준다. 임베딩·벡터 저장소는 쓰지 않으며, 검색(키워드·구조화 필터)은 작업자가 한다.
-- 기존 read_agent_reply_context는 바꾸지 않는다. 운영 작업자(e2e1cab)는 이 함수를 부르지 않으므로 그대로 동작한다.
-- 규칙:
-- - 같은 임대(reply·generation·lease token)와 그 답변의 소유자·분석·기준 실행의 수집본만 읽는다. 다른 분석·사용자 자료는 읽지 않는다.
-- - 지역 뉴스·업로드는 어떤 경우에도 넣지 않는다. 각 묶음은 그 출처의 llm_permission = 'allowed'일 때만 넣는다.
-- - 업로드 해제·출처 표시/저장 권한 변경으로 비교 근거가 무효가 된 수집본은 아무것도 돌려주지 않는다(warm_comparison_evidence와 같은 기준).
-- - 공고문 자료는 같은 공고·회차의 공식 청약홈 첨부(source=official, accepted, 출처 확인) 판본 근거 값만 넣는다.
create function public.read_agent_reply_search_data(
  p_reply_id uuid, p_generation integer, p_lease_token uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  reply_row private.analysis_agent_replies%rowtype := private.lock_leased_agent_reply(p_reply_id, p_generation, p_lease_token);
  saved record;
  catalog jsonb;
  official jsonb;
  model_source text;
  trade_sources text[];
  result jsonb := jsonb_build_object('status', 'ok');
  section jsonb;
  complex_info jsonb;
  rooms jsonb;
  room_total integer;
  schedules jsonb;
  schedule_total integer;
  trade_rows jsonb;
  trade_total integer;
begin
  select r.snapshot_id, s.notice_source, s.result_snapshot->'catalog' as catalog,
         s.result_snapshot->'tradeBatches' as trades, c.source_ids
    into saved
  from private.analysis_runs r
  join public.analysis_input_snapshots s on (s.id, s.analysis_id, s.user_id) = (r.snapshot_id, r.analysis_id, r.user_id)
  join private.comparison_results c on c.run_id = r.id
  where (r.id, r.analysis_id, r.user_id) = (reply_row.base_run_id, reply_row.analysis_id, reply_row.user_id)
    and r.status = 'finished' and s.data_origin = 'collected';
  if not found then
    return jsonb_build_object('status', 'unavailable');
  end if;
  if not private.comparison_sources_permitted(private.comparison_sources(saved.snapshot_id, saved.source_ids))
     or not private.snapshot_bound_uploads_active(saved.snapshot_id) then
    return jsonb_build_object('status', 'restricted');
  end if;
  catalog := case when jsonb_typeof(saved.catalog) = 'object' then saved.catalog else '{}'::jsonb end;

  -- 1) 공고 API 필드(공고명·위치·공고일·접수일·입주 예정월)
  if saved.notice_source in ('applyhome_apt', 'applyhome_remainder')
     and private.source_llm_allowed(saved.notice_source)
     and catalog#>>'{notice,source}' = saved.notice_source then
    select coalesce(jsonb_object_agg(f.key, left(f.value->>'value', 240)), '{}'::jsonb) into section
    from jsonb_each(case when jsonb_typeof(catalog#>'{notice,fields}') = 'object'
      then catalog#>'{notice,fields}' else '{}'::jsonb end) as f(key, value)
    where f.key in ('HOUSE_NM', 'HSSPLY_ADRES', 'RCRIT_PBLANC_DE', 'RCEPT_BGNDE', 'RCEPT_ENDDE', 'SUBSCRPT_RCEPT_BGNDE',
                    'SUBSCRPT_RCEPT_ENDDE', 'GNRL_RCEPT_BGNDE', 'SPSPLY_RCEPT_BGNDE', 'MVN_PREARNGE_YM')
      and jsonb_typeof(f.value) = 'object' and f.value->>'status' = 'reported'
      and jsonb_typeof(f.value->'value') = 'string' and f.value->>'value' !~ '[[:cntrl:]]';
    result := result || jsonb_build_object('notice', jsonb_build_object(
      'source', saved.notice_source, 'status', catalog#>>'{notice,status}', 'fields', section));
  end if;

  -- 2) 주택형(API 보고 공급면적·최고 분양가). 공급면적은 공급 기준이며 전용면적과 섞지 않는다.
  model_source := saved.notice_source || '_model';
  if saved.notice_source in ('applyhome_apt', 'applyhome_remainder')
     and private.source_llm_allowed(model_source)
     and catalog#>>'{collections,model,source}' = model_source then
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'modelNo', h->'modelNo',
      'status', h->'status',
      'reasons', case when jsonb_typeof(h->'reasons') = 'array' then h->'reasons' end,
      'houseType', case when h#>>'{houseType,status}' = 'reported' then h#>'{houseType,value}' end,
      'supplyAreaM2', case when h#>>'{supplyArea,status}' = 'reported' then h#>'{supplyArea,m2}' end,
      'topAmountWon', case when h#>>'{topAmount,status}' = 'reported' then h#>'{topAmount,won}' end
    )) order by pos), '[]'::jsonb) into section
    from jsonb_array_elements(case when jsonb_typeof(catalog->'housingTypes') = 'array'
      then catalog->'housingTypes' else '[]'::jsonb end) with ordinality as types(h, pos)
    where jsonb_typeof(h->'modelNo') = 'string' and pos <= 100;
    result := result || jsonb_build_object('housingTypes', jsonb_build_object(
      'source', model_source, 'status', catalog->>'housingTypesStatus', 'items', section));
  end if;

  -- 3) 공식 공고문 구조화 자료 전체(단지 정보, 전체 주택형 호실 가격 구성, 납부 일정)
  if private.source_llm_allowed('applyhome_notice_pdf')
     and private.comparison_sources_permitted(array['applyhome_notice_pdf'])
     and jsonb_typeof(catalog->'target') = 'object' then
    select coalesce(jsonb_agg(jsonb_build_object('id', d->>'id', 'version', d->>'version')), '[]'::jsonb)
      into official
    from jsonb_array_elements(case when jsonb_typeof(catalog->'documents') = 'array' then catalog->'documents' else '[]'::jsonb end) as docs(d)
    where d->>'source' = 'official' and d->>'status' = 'accepted' and d->>'originCheck' = 'confirmed'
      and d->>'id' ~ '\Aapplyhome:[0-9]{1,20}:[0-9]{1,20}:[0-9]{1,20}:[0-9]{1,20}\Z'
      and d->>'version' ~ '\Asha256:[0-9a-f]{64}\Z'
      and d->'houseManageNo' = catalog#>'{target,houseManageNo}'
      and d->'noticeNo' = catalog#>'{target,noticeNo}'
      and d->'edition' = catalog#>'{target,edition}';
  end if;
  if jsonb_array_length(coalesce(official, '[]'::jsonb)) > 0 then
    if jsonb_typeof(catalog->'complexInfo') = 'object'
       and catalog#>>'{complexInfo,status}' in ('confirmed', 'partial')
       and jsonb_typeof(catalog#>'{complexInfo,evidence,document}') = 'string'
       and jsonb_typeof(catalog#>'{complexInfo,evidence,version}') = 'string'
       and official @> jsonb_build_array(jsonb_build_object(
         'id', catalog#>'{complexInfo,evidence,document}',
         'version', catalog#>'{complexInfo,evidence,version}')) then
      complex_info := jsonb_strip_nulls(jsonb_build_object(
        'status', catalog#>>'{complexInfo,status}',
        'page', case when jsonb_typeof(catalog#>'{complexInfo,evidence,page}') = 'number' then catalog#>'{complexInfo,evidence,page}' end,
        'fields', (
          select jsonb_agg(jsonb_build_object('label', left(f->>'label', 80), 'value', left(f->>'value', 400)) order by pos)
          from jsonb_array_elements(case when jsonb_typeof(catalog#>'{complexInfo,fields}') = 'array'
            then catalog#>'{complexInfo,fields}' else '[]'::jsonb end) with ordinality as fields(f, pos)
          where jsonb_typeof(f->'label') = 'string' and jsonb_typeof(f->'value') = 'string' and pos <= 60
        ),
        'schedule', (
          select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'label', left(e->>'label', 80), 'value', left(e->>'value', 120),
            'date', case when e->>'date' ~ '\A[0-9]{4}-[0-9]{2}-[0-9]{2}\Z' then e->'date' end)) order by pos)
          from jsonb_array_elements(case when jsonb_typeof(catalog#>'{complexInfo,schedule}') = 'array'
            then catalog#>'{complexInfo,schedule}' else '[]'::jsonb end) with ordinality as entries(e, pos)
          where jsonb_typeof(e->'label') = 'string' and jsonb_typeof(e->'value') = 'string' and pos <= 40
        ),
        'inquiry', case when jsonb_typeof(catalog#>'{complexInfo,inquiry,value}') = 'string' then jsonb_build_object(
          'label', left(catalog#>>'{complexInfo,inquiry,label}', 60), 'value', left(catalog#>>'{complexInfo,inquiry,value}', 120)) end
      ));
    end if;

    -- 호실: 가격 항목마다 근거가 모두 공식 판본이어야 그 값을 넣는다. 공식 근거가 하나도 없는 호실(업로드 전용 등)은 넣지 않는다.
    with room_rows as (
      select ord, r,
        (jsonb_typeof(r#>'{salePrice,evidence}') = 'array' and jsonb_array_length(r#>'{salePrice,evidence}') > 0
          and not exists (select 1 from jsonb_array_elements(r#>'{salePrice,evidence}') as ev(e)
            where jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'document') <> 'string' or jsonb_typeof(e->'version') <> 'string'
              or not (official @> jsonb_build_array(jsonb_build_object('id', e->'document', 'version', e->'version')))))
          as sale_ok,
        (jsonb_typeof(r#>'{requiredOptions,evidence}') = 'array' and jsonb_array_length(r#>'{requiredOptions,evidence}') > 0
          and not exists (select 1 from jsonb_array_elements(r#>'{requiredOptions,evidence}') as ev(e)
            where jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'document') <> 'string' or jsonb_typeof(e->'version') <> 'string'
              or not (official @> jsonb_build_array(jsonb_build_object('id', e->'document', 'version', e->'version')))))
          as options_ok
      from jsonb_array_elements(case when jsonb_typeof(catalog->'rooms') = 'array' then catalog->'rooms' else '[]'::jsonb end)
        with ordinality as room_list(r, ord)
      where jsonb_typeof(r->'room') = 'string'
    ), kept as (
      select ord, r, sale_ok, options_ok,
        (r->>'status' = 'confirmed' and sale_ok and options_ok) as confirmed,
        row_number() over (order by ord) as n
      from room_rows where sale_ok or options_ok
    )
    select count(*)::integer,
      jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'room', left(r->>'room', 60),
        'modelNo', case when jsonb_typeof(r->'modelNo') = 'string' then r->'modelNo' end,
        'houseType', case when jsonb_typeof(r->'houseType') = 'string' then r->'houseType' end,
        'status', case when confirmed then 'confirmed' else 'held' end,
        'reasons', case when not confirmed and jsonb_typeof(r#>'{subtotal,reasons}') = 'array' then r#>'{subtotal,reasons}' end,
        'salePriceWon', case when confirmed and r#>>'{salePrice,won}' ~ '\A[0-9]{1,15}\Z' then r#>'{salePrice,won}' end,
        'salePriceItems', case when confirmed then (
          select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', i->'key', 'label', i->'label', 'won', i->'won')) order by ipos)
          from jsonb_array_elements(case when jsonb_typeof(r#>'{salePrice,components,items}') = 'array'
            then r#>'{salePrice,components,items}' else '[]'::jsonb end) with ordinality as items(i, ipos)
          where i->>'won' ~ '\A[0-9]{1,15}\Z') end,
        'requiredOptionsWon', case when confirmed and r#>>'{requiredOptions,won}' ~ '\A[0-9]{1,15}\Z' then r#>'{requiredOptions,won}' end,
        'requiredOptionItems', case when confirmed then (
          select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', i->'key', 'label', i->'label', 'won', i->'won')) order by ipos)
          from jsonb_array_elements(case when jsonb_typeof(r#>'{requiredOptions,components,items}') = 'array'
            then r#>'{requiredOptions,components,items}' else '[]'::jsonb end) with ordinality as items(i, ipos)
          where i->>'won' ~ '\A[0-9]{1,15}\Z') end,
        'subtotalWon', case when confirmed and r#>>'{subtotal,status}' = 'confirmed' and r#>>'{subtotal,won}' ~ '\A[0-9]{1,15}\Z'
          then r#>'{subtotal,won}' end,
        'page', case when sale_ok and jsonb_typeof(r#>'{salePrice,evidence,0,page}') = 'number' then r#>'{salePrice,evidence,0,page}'
          when options_ok and jsonb_typeof(r#>'{requiredOptions,evidence,0,page}') = 'number' then r#>'{requiredOptions,evidence,0,page}' end,
        'buildings', case when jsonb_typeof(r#>'{unit,buildings}') = 'array' then r#>'{unit,buildings}' end
      )) order by ord) filter (where n <= 2000)
      into room_total, rooms
    from kept;

    -- 납부 일정: 모든 주택형·호실의 확인 일정 중 일정·회차 근거가 모두 공식 판본인 것
    with candidate as (
      select s.val, row_number() over (order by s.ord) as n
      from private.analysis_funding_schedule_snapshots f
      cross join lateral jsonb_array_elements(f.schedules) with ordinality as s(val, ord)
      where f.snapshot_id = saved.snapshot_id
        and s.val->>'status' = 'confirmed' and jsonb_typeof(s.val->'room') = 'string'
        and s.val->>'totalWon' ~ '\A[0-9]{1,15}\Z'
        and jsonb_typeof(s.val->'evidence') = 'array' and jsonb_array_length(s.val->'evidence') > 0
        and not exists (
          select 1 from jsonb_array_elements(s.val->'evidence') as ev(e)
          where jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'document') <> 'string' or jsonb_typeof(e->'version') <> 'string'
            or not (official @> jsonb_build_array(jsonb_build_object('id', e->'document', 'version', e->'version'))))
        and not exists (
          select 1
          from jsonb_array_elements(case when jsonb_typeof(s.val->'installments') = 'array'
            then s.val->'installments' else '[]'::jsonb end) as ins(inst)
          cross join lateral jsonb_array_elements(case when jsonb_typeof(inst#>'{timing,evidence}') = 'array'
            then inst#>'{timing,evidence}' else '[]'::jsonb end) as tev(e)
          where jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'document') <> 'string' or jsonb_typeof(e->'version') <> 'string'
            or not (official @> jsonb_build_array(jsonb_build_object('id', e->'document', 'version', e->'version'))))
    )
    select count(*)::integer,
      jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'room', left(val->>'room', 60),
        'modelNo', case when jsonb_typeof(val->'modelNo') = 'string' then val->'modelNo' end,
        'houseType', case when jsonb_typeof(val->'houseType') = 'string' then val->'houseType' end,
        'item', case when jsonb_typeof(val->'item') = 'string' then val->'item' end,
        'totalWon', val->'totalWon',
        'page', case when jsonb_typeof(val#>'{evidence,0,page}') = 'number' then val#>'{evidence,0,page}' end,
        'installments', (
          select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'stage', inst->'stage', 'won', case when inst->>'won' ~ '\A[0-9]{1,15}\Z' then inst->'won' end,
            'date', case when inst#>>'{timing,date}' ~ '\A[0-9]{4}-[0-9]{2}-[0-9]{2}\Z' then inst#>'{timing,date}' end,
            'trigger', inst#>'{timing,trigger}', 'dateStatus', inst#>'{timing,dateStatus}')) order by ipos)
          from jsonb_array_elements(case when jsonb_typeof(val->'installments') = 'array'
            then val->'installments' else '[]'::jsonb end) with ordinality as installments(inst, ipos)
        )
      )) order by n) filter (where n <= 600)
      into schedule_total, schedules
    from candidate;

    if complex_info is not null or room_total > 0 or schedule_total > 0 then
      result := result || jsonb_build_object('noticeDocument', jsonb_strip_nulls(jsonb_build_object(
        'source', 'applyhome_notice_pdf',
        'complexInfo', complex_info,
        'rooms', coalesce(rooms, '[]'::jsonb),
        'roomsTruncated', room_total > 2000,
        'paymentSchedules', coalesce(schedules, '[]'::jsonb),
        'paymentSchedulesTruncated', schedule_total > 600)));
    end if;
  end if;

  -- 4) 수집 실거래 행 전체(비교에 들지 않은 거래 포함). 비교 포함·제외 표시는 작업자가 비교 결과의 인용 위치로 붙인다.
  select coalesce(array_agg(src), '{}'::text[]) into trade_sources
  from unnest(array['apt_trade', 'apt_rights']) as sources(src)
  where private.source_llm_allowed(src) and private.comparison_sources_permitted(array[src]);
  if cardinality(trade_sources) > 0 and jsonb_typeof(saved.trades) = 'array' then
    with trade_list as (
      select b, t, row_number() over (order by bn, tn) as n
      from jsonb_array_elements(saved.trades) with ordinality as batches(b, bn)
      cross join lateral jsonb_array_elements(case when jsonb_typeof(b->'trades') = 'array'
        then b->'trades' else '[]'::jsonb end) with ordinality as trades(t, tn)
      where b#>>'{record,source}' = any(trade_sources) and jsonb_typeof(b#>'{record,recordId}') = 'string'
    )
    select count(*)::integer,
      jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'recordId', b#>'{record,recordId}', 'source', b#>'{record,source}',
        'page', case when jsonb_typeof(t#>'{provenance,page}') = 'number' then t#>'{provenance,page}' end,
        'position', case when jsonb_typeof(t#>'{provenance,position}') = 'number' then t#>'{provenance,position}' end,
        'tradeKind', t->'tradeKind',
        'contractDate', case when t#>>'{contractDate,status}' = 'parsed' then t#>'{contractDate,date}' end,
        'won', case when t#>>'{amount,status}' = 'parsed' then t#>'{amount,won}' end,
        'exclusiveAreaM2', case when t#>>'{exclusiveArea,status}' = 'parsed' then t#>'{exclusiveArea,m2}' end,
        'floor', case when jsonb_typeof(t#>'{attributes,floor}') = 'string' then t#>'{attributes,floor}' end,
        'buildYear', case when jsonb_typeof(t#>'{attributes,buildYear}') = 'string' then t#>'{attributes,buildYear}' end,
        'aptNm', case when jsonb_typeof(t#>'{identifiers,aptNm}') = 'string' then to_jsonb(left(t#>>'{identifiers,aptNm}', 60)) end,
        'aptDong', case when jsonb_typeof(t#>'{identifiers,aptDong}') = 'string' then to_jsonb(left(t#>>'{identifiers,aptDong}', 20)) end,
        'umdNm', case when jsonb_typeof(t#>'{identifiers,umdNm}') = 'string' then to_jsonb(left(t#>>'{identifiers,umdNm}', 30)) end,
        'sggCd', case when jsonb_typeof(t#>'{identifiers,sggCd}') = 'string' then t#>'{identifiers,sggCd}' end,
        'cancellation', case when jsonb_typeof(t#>'{cancellation,status}') = 'string' then t#>'{cancellation,status}' end
      )) order by n) filter (where n <= 10000)
      into trade_total, trade_rows
    from trade_list;

    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'recordId', b#>'{record,recordId}', 'source', b#>'{record,source}', 'month', b#>'{record,month}',
      'requestRegionCode', b#>'{record,requestRegionCode}', 'status', b#>'{record,status}',
      'rowsReceived', b#>'{record,rowsReceived}', 'reportedTotalCount', b#>'{record,reportedTotalCount}'
    )) order by bn), '[]'::jsonb) into section
    from jsonb_array_elements(saved.trades) with ordinality as batches(b, bn)
    where b#>>'{record,source}' = any(trade_sources) and jsonb_typeof(b#>'{record,recordId}') = 'string';

    result := result || jsonb_build_object('trades', jsonb_build_object(
      'collections', section, 'rows', coalesce(trade_rows, '[]'::jsonb),
      'truncated', trade_total > 10000, 'totalRows', trade_total));
  end if;
  return result;
end;
$$;

revoke all on function public.read_agent_reply_search_data(uuid, integer, uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_agent_reply_search_data(uuid, integer, uuid) to service_role;
