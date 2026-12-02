-- 사용자가 읽을 수 있는 완료 비교에서 O-4/O-5에 필요한 카탈로그와 인용 거래만 반환한다.
create function public.get_analysis_comparison_evidence(p_analysis_id uuid, p_run_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  comparison jsonb := public.get_analysis_comparison(p_analysis_id, p_run_id);
  result jsonb := comparison->'result';
  captured record;
  catalog jsonb;
  batches jsonb;
begin
  -- 기존 비교 RPC의 소유자·출처·업로드 검사를 통과한 뒤, 스냅샷에는 호출자 RLS를 적용한다.
  -- 큰 JSONB의 최상위 두 경로를 한 번에 꺼내고 원본은 PostgREST로 보내지 않는다.
  select s.id, s.analysis_id, s.data_origin, p.catalog, p."tradeBatches" as trades
    into captured
    from public.analysis_input_snapshots s
    cross join lateral jsonb_to_record(s.result_snapshot) as p(catalog jsonb, "tradeBatches" jsonb)
    where s.id = (comparison->>'snapshotId')::uuid and s.analysis_id = p_analysis_id;
  if not found then
    return jsonb_build_object('comparison', comparison, 'snapshot', null);
  end if;

  if jsonb_typeof(captured.catalog) = 'object' then
    select jsonb_build_object(
      'target', captured.catalog->'target',
      'notice', jsonb_build_object('link', captured.catalog#>'{notice,link}'),
      'complexInfo', captured.catalog->'complexInfo',
      'documents', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', d->'id', 'version', d->'version', 'source', d->'source',
          'originCheck', d->'originCheck', 'status', d->'status', 'reasons', d->'reasons',
          'houseManageNo', d->'houseManageNo', 'noticeNo', d->'noticeNo', 'edition', d->'edition'
        ) order by n)
        from jsonb_array_elements(case when jsonb_typeof(captured.catalog->'documents') = 'array'
          then captured.catalog->'documents' else '[]'::jsonb end) with ordinality docs(d,n)
        where jsonb_typeof(d) = 'object'
      ), '[]'::jsonb),
      'rooms', coalesce((
        select jsonb_agg(jsonb_build_object(
          'modelNo', r->'modelNo', 'houseType', r->'houseType', 'room', r->'room', 'status', r->'status',
          'salePrice', jsonb_build_object('status', r#>'{salePrice,status}', 'won', r#>'{salePrice,won}',
            'evidence', r#>'{salePrice,evidence}', 'components', r#>'{salePrice,components}'),
          'requiredOptions', jsonb_build_object('status', r#>'{requiredOptions,status}', 'won', r#>'{requiredOptions,won}',
            'evidence', r#>'{requiredOptions,evidence}', 'components', r#>'{requiredOptions,components}'),
          'subtotal', jsonb_build_object('status', r#>'{subtotal,status}', 'won', r#>'{subtotal,won}',
            'documents', r#>'{subtotal,documents}', 'crosscheck', r#>'{subtotal,crosscheck}')
        ) order by n)
        from jsonb_array_elements(case when jsonb_typeof(captured.catalog->'rooms') = 'array'
          then captured.catalog->'rooms' else '[]'::jsonb end) with ordinality rooms(r,n)
        where r->'modelNo' is not distinct from result#>'{target,modelNo}'
          and r->'houseType' is not distinct from result#>'{target,houseType}'
          and r->'room' in (select c->'room' from jsonb_array_elements(
            case when jsonb_typeof(result#>'{noticePrice,confirmedRooms}') = 'array'
              then result#>'{noticePrice,confirmedRooms}' else '[]'::jsonb end) confirmed(c))
      ), '[]'::jsonb)
    ) into catalog;
  end if;

  -- 인용 위치는 클라이언트 입력이 아니라 저장된 비교 결과의 네 경로에서 가져온다.
  -- 묶음별 page:position 사전을 만들면 같은 인용이 반복되어도 원거래 배열을 한 번만 순회한다.
  with holds as materialized (select h from jsonb_array_elements(result->'holds') rows(h)),
  citations(ref) as (
    select obs from jsonb_array_elements((result->'comparables') || (result->'targetReferences')) candidates(c)
    cross join lateral jsonb_each(case when jsonb_typeof(c->'tradeStats') = 'object'
      then c->'tradeStats' else '{}'::jsonb end) stats
    cross join lateral jsonb_array_elements(case when jsonb_typeof(stats.value->'observations') = 'array'
      then stats.value->'observations' else '[]'::jsonb end) observations(obs)
    union all select e->'reference' from jsonb_array_elements(result->'exclusions') rows(e)
    union all select h->'reference' from holds
    union all select ref from holds cross join lateral jsonb_array_elements(
      case when jsonb_typeof(h->'references') = 'array' then h->'references' else '[]'::jsonb end) refs(ref)
  ), locators as (
    select ref->>'recordId' as record_id, ref->>'source' as source,
      case when jsonb_typeof(ref->'page') = 'number' then (ref->'page')::numeric end as page,
      case when jsonb_typeof(ref->'position') = 'number' then (ref->'position')::numeric end as position
    from citations
    where jsonb_typeof(ref->'recordId') = 'string' and ref->>'recordId' <> ''
      and ref->>'source' in ('apt_trade','apt_rights')
  ), wanted as materialized (
    select record_id, source, jsonb_object_agg(trim_scale(page)::text || ':' || trim_scale(position)::text, true) as positions
    from locators
    where page between 1 and 9007199254740991 and page = trunc(page)
      and position between 1 and 9007199254740991 and position = trunc(position)
    group by record_id, source
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'record', jsonb_build_object('recordId', wanted.record_id, 'source', wanted.source),
    'trades', matched.trades
  ) order by batch_no), '[]'::jsonb) into batches
  from jsonb_array_elements(case when exists (select 1 from wanted) and jsonb_typeof(captured.trades) = 'array'
    then captured.trades else '[]'::jsonb end) with ordinality batches(b,batch_no)
  join wanted on b#>'{record,recordId}' = to_jsonb(wanted.record_id) and b#>'{record,source}' = to_jsonb(wanted.source)
  cross join lateral (
    select jsonb_agg(jsonb_build_object(
      'tradeKind', t->'tradeKind',
      'provenance', jsonb_build_object('page', t#>'{provenance,page}', 'position', t#>'{provenance,position}'),
      'contractDate', jsonb_build_object('status', t#>'{contractDate,status}', 'date', t#>'{contractDate,date}'),
      'amount', jsonb_build_object('status', t#>'{amount,status}', 'won', t#>'{amount,won}'),
      'exclusiveArea', jsonb_build_object('status', t#>'{exclusiveArea,status}', 'm2', t#>'{exclusiveArea,m2}'),
      'attributes', jsonb_build_object('floor', t#>'{attributes,floor}', 'buildYear', t#>'{attributes,buildYear}',
        'dealingGbn', t#>'{attributes,dealingGbn}'),
      'cancellation', jsonb_build_object('status', t#>'{cancellation,status}', 'cdealDay', jsonb_build_object(
        'state', t#>'{cancellation,cdealDay,state}', 'value', t#>'{cancellation,cdealDay,value}')),
      'identifiers', (select jsonb_object_agg(key,value) from jsonb_each(
        case when jsonb_typeof(t->'identifiers') = 'object' then t->'identifiers' else '{}'::jsonb end)
        where key in ('aptNm','aptSeq','aptDong','sggCd','sggNm','umdCd','umdNm',
          'jibun','bonbun','bubun','roadNm','roadNmBonbun','roadNmBubun'))
    ) order by trade_no) as trades
    from jsonb_array_elements(case when jsonb_typeof(b->'trades') = 'array'
      then b->'trades' else '[]'::jsonb end) with ordinality trades(t,trade_no)
    where wanted.positions ? (
      case when jsonb_typeof(t#>'{provenance,page}') = 'number' then trim_scale((t#>'{provenance,page}')::numeric)::text end
      || ':' ||
      case when jsonb_typeof(t#>'{provenance,position}') = 'number' then trim_scale((t#>'{provenance,position}')::numeric)::text end
    )
  ) matched
  where matched.trades is not null;

  return jsonb_build_object('comparison', comparison, 'snapshot', jsonb_build_object(
    'id', captured.id, 'analysis_id', captured.analysis_id, 'data_origin', captured.data_origin,
    'result_snapshot', jsonb_build_object('catalog', catalog, 'tradeBatches', batches)
  ));
end;
$$;

revoke all on function public.get_analysis_comparison_evidence(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_analysis_comparison_evidence(uuid,uuid) to authenticated;
