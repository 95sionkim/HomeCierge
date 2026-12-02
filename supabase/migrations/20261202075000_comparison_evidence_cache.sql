-- 완료 실행의 표시용 문서 및 인용 거래만 보관한다. 출처 권한과 업로드 등록 상태는 매번 조회한다.
create table private.comparison_evidence_projections (
  run_id uuid primary key references private.comparison_results(run_id) on delete cascade,
  snapshot_id uuid not null references public.analysis_input_snapshots(id) on delete cascade,
  format_version integer not null,
  source_ids text[] not null,
  projection jsonb not null check (jsonb_typeof(projection) = 'object'
    and projection ?& array['catalog','tradeBatches'] and projection - array['catalog','tradeBatches'] = '{}'::jsonb)
);
create index comparison_evidence_projections_by_snapshot on private.comparison_evidence_projections(snapshot_id);
alter table private.comparison_evidence_projections enable row level security;
revoke all on private.comparison_evidence_projections from public, anon, authenticated, service_role;

-- 073000의 투영을 과거 자료와 신규 실행에 공통 적용한다. 큰 비교 JSON에서 호실 기준은 한 번만 꺼낸다.
create function private.project_comparison_evidence(result jsonb, p_snapshot jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  target_model jsonb := result#>'{target,modelNo}';
  target_type jsonb := result#>'{target,houseType}';
  confirmed_rooms jsonb := result#>'{noticePrice,confirmedRooms}';
  captured record;
  catalog jsonb;
  batches jsonb;
begin
  select p.catalog, p."tradeBatches" as trades into captured
    from jsonb_to_record(p_snapshot) as p(catalog jsonb, "tradeBatches" jsonb);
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
        where r->'modelNo' is not distinct from target_model
          and r->'houseType' is not distinct from target_type
          and r->'room' in (select c->'room' from jsonb_array_elements(
            case when jsonb_typeof(confirmed_rooms) = 'array' then confirmed_rooms else '[]'::jsonb end) confirmed(c))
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
  ), locators as materialized (
    -- 뒤에서 검사하는 각 JSONB 인용 위치는 한 번만 추출한다.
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
    -- 거래가 있는 묶음만 남긴다. 집계 결과를 다시 필터링하면 인용 거래 객체를 중복 조립한다.
    having count(*) > 0
  ) matched;

  return jsonb_build_object('catalog', catalog, 'tradeBatches', batches);
end;
$$;

-- 완료 커밋 이후 서비스 작업자 또는 관리자가 실행 한 건을 준비한다. 캐시 행에서 권한을 판단하지 않는다.
create function private.warm_comparison_evidence(p_run_id uuid)
returns text language plpgsql security definer set search_path = '' set lock_timeout = '4s' as $$
declare
  saved record;
  sources text[];
begin
  begin
    perform pg_advisory_xact_lock(hashtextextended(p_run_id::text, 75000));
  exception when lock_not_available then return 'busy';
  end;
  select r.snapshot_id, s.data_origin, c.source_ids,
    private.is_notice_run_capture(s.capture_key,s.analysis_id,s.user_id) as notice_capture into saved
    from private.comparison_results c join private.analysis_runs r on r.id = c.run_id
    join public.analysis_input_snapshots s on (s.id,s.analysis_id,s.user_id) = (r.snapshot_id,r.analysis_id,r.user_id)
    where c.run_id = p_run_id and r.status = 'finished'
    for share of c,r,s;
  if not found then return 'unavailable'; end if;

  sources := saved.source_ids;
  if saved.data_origin = 'collected' then
    -- 업로드 삭제 접수, 바인딩 해제 및 출처 권한 변경은 복제가 끝날 때까지 직렬화한다.
    perform 1 from private.snapshot_upload_bindings b join public.analysis_uploads u
      on (u.id,u.analysis_id,u.user_id) = (b.upload_id,b.analysis_id,b.user_id)
      where b.snapshot_id = saved.snapshot_id order by u.id, b.document_id for share of b,u;
  end if;
  if saved.data_origin = 'collected' or saved.notice_capture then
    sources := private.comparison_sources(saved.snapshot_id, saved.source_ids);
  end if;
  perform 1 from public.source_registry r where r.id = any(sources) order by r.id for share;
  if not private.comparison_sources_permitted(sources)
    or (saved.data_origin = 'collected' and not private.snapshot_bound_uploads_active(saved.snapshot_id)) then
    delete from private.comparison_evidence_projections where run_id = p_run_id;
    return 'restricted';
  end if;
  if exists (select 1 from private.comparison_evidence_projections e
      where e.run_id = p_run_id and e.snapshot_id = saved.snapshot_id and e.format_version = 1) then
    return 'ready';
  end if;
  insert into private.comparison_evidence_projections(run_id,snapshot_id,format_version,source_ids,projection)
    select c.run_id, s.id, 1, sources, private.project_comparison_evidence(c.result, s.result_snapshot)
    from private.comparison_results c cross join public.analysis_input_snapshots s
    where c.run_id = p_run_id and s.id = saved.snapshot_id
    on conflict (run_id) do update set snapshot_id = excluded.snapshot_id, format_version = excluded.format_version,
      source_ids = excluded.source_ids, projection = excluded.projection;
  return 'ready';
end;
$$;

create function public.warm_analysis_comparison_evidence(p_run_id uuid)
returns text language sql security invoker set search_path = '' as $$
  select private.warm_comparison_evidence(p_run_id);
$$;

-- 관리자 점검 시점의 준비 대상·철회·완료 건수를 계산한다. 각 쓰기는 별도로 권한을 잠그고 다시 확인한다.
create function private.comparison_evidence_backfill_status()
returns table(run_id uuid, state text) language sql stable set search_path = '' as $$
  select r.id,
    case when not private.comparison_sources_permitted(case when s.data_origin = 'collected'
        or private.is_notice_run_capture(s.capture_key,s.analysis_id,s.user_id)
        then private.comparison_sources(s.id,c.source_ids) else c.source_ids end)
      or (s.data_origin = 'collected' and not private.snapshot_bound_uploads_active(s.id)) then 'restricted'
      when e.run_id is null then 'pending' else 'ready' end
  from private.comparison_results c join private.analysis_runs r on r.id = c.run_id
  join public.analysis_input_snapshots s on (s.id,s.analysis_id,s.user_id) = (r.snapshot_id,r.analysis_id,r.user_id)
  left join private.comparison_evidence_projections e on (e.run_id,e.snapshot_id,e.format_version) = (r.id,s.id,1)
  where r.status = 'finished';
$$;

-- 권한 철회 시 복제물도 지운다. source_ids는 원본 출처 식별자이며 권한 결정값은 포함하지 않는다.
create function private.expire_comparison_evidence_projection()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  case tg_table_name
    when 'source_registry' then
      delete from private.comparison_evidence_projections where old.id = any(source_ids);
    when 'analysis_uploads' then
      delete from private.comparison_evidence_projections e using private.snapshot_upload_bindings b
        where e.snapshot_id = b.snapshot_id and (b.upload_id,b.analysis_id,b.user_id) = (old.id,old.analysis_id,old.user_id);
    when 'snapshot_upload_bindings' then
      delete from private.comparison_evidence_projections where snapshot_id = old.snapshot_id;
    when 'analysis_input_snapshots' then
      delete from private.comparison_evidence_projections where snapshot_id = old.id;
    when 'comparison_results' then
      delete from private.comparison_evidence_projections where run_id = old.run_id;
    when 'analysis_runs' then
      delete from private.comparison_evidence_projections where run_id = old.id;
  end case;
  return null;
end;
$$;
create trigger expire_comparison_projection_source_change
  after update of id,storage_permission,reuse_permission,display_permission,retention_days on public.source_registry
  for each row when (old.id is distinct from new.id or new.storage_permission <> 'allowed' or new.reuse_permission <> 'allowed'
    or new.display_permission <> 'allowed' or new.retention_days is not null)
  execute function private.expire_comparison_evidence_projection();
create trigger expire_comparison_projection_source_removal after delete on public.source_registry
  for each row execute function private.expire_comparison_evidence_projection();
create trigger expire_comparison_projection_upload_change after update of status on public.analysis_uploads
  for each row when (new.status <> 'registered') execute function private.expire_comparison_evidence_projection();
create trigger expire_comparison_projection_binding after delete or update on private.snapshot_upload_bindings
  for each row execute function private.expire_comparison_evidence_projection();
create trigger expire_comparison_projection_snapshot
  after update of result_snapshot,data_origin,input_snapshot,capture_key,notice_source,period_start on public.analysis_input_snapshots
  for each row execute function private.expire_comparison_evidence_projection();
create trigger expire_comparison_projection_result after update of result,source_ids on private.comparison_results
  for each row execute function private.expire_comparison_evidence_projection();
create trigger expire_comparison_projection_run after update of snapshot_id,user_id,analysis_id,status on private.analysis_runs
  for each row when ((old.snapshot_id,old.user_id,old.analysis_id,old.status) is distinct from
    (new.snapshot_id,new.user_id,new.analysis_id,new.status)) execute function private.expire_comparison_evidence_projection();

-- 사용자가 private 함수를 직접 불러도 기존 비교 권한과 스냅샷 소유·표시 조건을 통과해야 한다.
create function private.read_comparison_evidence_projection(p_analysis_id uuid, p_run_id uuid)
returns table(comparison jsonb, projection jsonb) language plpgsql stable security definer set search_path = '' as $$
begin
  comparison := public.get_analysis_comparison(p_analysis_id, p_run_id);
  select e.projection into projection from private.comparison_evidence_projections e
    where e.run_id = p_run_id and e.snapshot_id = (comparison->>'snapshotId')::uuid and e.format_version = 1
      and private.notice_run_snapshot_visible(e.snapshot_id);
  return next;
end;
$$;

create or replace function public.get_analysis_comparison_evidence(p_analysis_id uuid, p_run_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  saved record;
  metadata record;
  parts jsonb;
begin
  select * into saved from private.read_comparison_evidence_projection(p_analysis_id,p_run_id);
  -- 호출자 RLS를 적용하는 이 SELECT는 큰 JSONB를 역직렬화하지 않는다.
  select s.id,s.analysis_id,s.data_origin into metadata from public.analysis_input_snapshots s
    where s.id = (saved.comparison->>'snapshotId')::uuid and s.analysis_id = p_analysis_id;
  if not found then return jsonb_build_object('comparison', saved.comparison, 'snapshot', null); end if;
  parts := saved.projection;
  if parts is null then
    -- 같은 실행을 준비하는 중에는 중복 투영 대신 API에서 새 트랜잭션으로 짧게 재조회한다.
    if not pg_try_advisory_xact_lock_shared(hashtextextended(p_run_id::text, 75000)) then
      raise exception 'comparison_evidence_warming' using errcode = 'PT503';
    end if;
    select private.project_comparison_evidence(saved.comparison->'result', s.result_snapshot) into parts
      from public.analysis_input_snapshots s where s.id = metadata.id and s.analysis_id = p_analysis_id;
  end if;
  return jsonb_build_object('comparison', saved.comparison, 'snapshot', jsonb_build_object(
    'id', metadata.id, 'analysis_id', metadata.analysis_id, 'data_origin', metadata.data_origin, 'result_snapshot', parts));
end;
$$;

revoke all on function private.project_comparison_evidence(jsonb,jsonb), private.warm_comparison_evidence(uuid),
  public.warm_analysis_comparison_evidence(uuid), private.comparison_evidence_backfill_status(), private.expire_comparison_evidence_projection(),
  private.read_comparison_evidence_projection(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.project_comparison_evidence(jsonb,jsonb), private.read_comparison_evidence_projection(uuid,uuid)
  to authenticated;
grant execute on function private.warm_comparison_evidence(uuid), public.warm_analysis_comparison_evidence(uuid)
  to service_role;
