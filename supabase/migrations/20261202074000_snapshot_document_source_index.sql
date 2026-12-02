-- 스냅샷 권한 재검사에 필요한 문서 출처의 최소 정보만 보관한다.
create table private.snapshot_document_sources (
  snapshot_id uuid primary key references public.analysis_input_snapshots(id) on delete cascade,
  has_official_pdf boolean not null,
  upload_document_ids text[] not null
);

alter table private.snapshot_document_sources enable row level security;
revoke all on private.snapshot_document_sources from public, anon, authenticated, service_role;

create function private.project_snapshot_document_sources(p_documents jsonb)
returns table(has_official_pdf boolean, upload_document_ids text[])
language sql immutable set search_path = '' as $$
  select
    coalesce(bool_or(d.doc->>'source' = 'official'), false),
    coalesce(
      array_agg(distinct d.doc->>'id') filter (where d.doc->>'source' = 'upload'),
      '{}'::text[]
    )
  from jsonb_array_elements(p_documents) as d(doc);
$$;

create function private.store_snapshot_document_sources()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into private.snapshot_document_sources(snapshot_id, has_official_pdf, upload_document_ids)
    select new.id, d.has_official_pdf, d.upload_document_ids
    from private.project_snapshot_document_sources(new.result_snapshot#>'{catalog,documents}') d
    on conflict (snapshot_id) do update
      set has_official_pdf = excluded.has_official_pdf, upload_document_ids = excluded.upload_document_ids;
  return new;
end;
$$;

create trigger store_snapshot_document_sources
  after insert or update of result_snapshot on public.analysis_input_snapshots
  for each row execute function private.store_snapshot_document_sources();

-- 미이관 행에 한해 지정된 스냅샷 한 건의 기존 JSON 문서 경로를 읽는다.
create function private.read_snapshot_document_sources(p_snapshot_id uuid)
returns table(has_official_pdf boolean, upload_document_ids text[])
language sql stable set search_path = '' as $$
  select coalesce(m.has_official_pdf, legacy.has_official_pdf),
    coalesce(m.upload_document_ids, legacy.upload_document_ids)
  from public.analysis_input_snapshots s
  left join private.snapshot_document_sources m on m.snapshot_id = s.id
  left join lateral private.project_snapshot_document_sources(
    case when m.snapshot_id is null then s.result_snapshot#>'{catalog,documents}' end
  ) legacy on m.snapshot_id is null
  where s.id = p_snapshot_id;
$$;

-- 관리자 전용. 이관은 별도 트랜잭션에서 반복할 수 있으며 잠긴 스냅샷은 다음 호출에서 다시 확인한다.
create function private.backfill_snapshot_document_sources(p_limit integer)
returns integer language plpgsql set search_path = '' as $$
declare filled integer;
begin
  if p_limit is null or p_limit not between 1 and 32 then
    raise exception 'invalid_snapshot_document_source_batch_size' using errcode = '22023';
  end if;

  with pending as materialized (
    select s.id, s.result_snapshot
    from public.analysis_input_snapshots s
    where not exists (
      select 1 from private.snapshot_document_sources m where m.snapshot_id = s.id
    )
    order by s.id
    limit p_limit
    for share of s skip locked
  )
  insert into private.snapshot_document_sources(snapshot_id, has_official_pdf, upload_document_ids)
    select p.id, d.has_official_pdf, d.upload_document_ids
    from pending p
    cross join lateral private.project_snapshot_document_sources(p.result_snapshot#>'{catalog,documents}') d
    on conflict (snapshot_id) do nothing;
  get diagnostics filled = row_count;
  return filled;
end;
$$;

revoke all on function
  private.project_snapshot_document_sources(jsonb),
  private.store_snapshot_document_sources(),
  private.read_snapshot_document_sources(uuid),
  private.backfill_snapshot_document_sources(integer)
from public, anon, authenticated, service_role;

-- 최초 이관을 작은 배치로 제한하고, 이후 누락 행에는 위 조회 경로를 적용한다.
do $$ begin
  perform private.backfill_snapshot_document_sources(8);
end $$;

create or replace function private.snapshot_bound_uploads_active(p_snapshot_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (
    select 1
    from private.read_snapshot_document_sources(p_snapshot_id) s
    cross join lateral unnest(s.upload_document_ids) as document(id)
    where not private.snapshot_upload_doc_active(p_snapshot_id, document.id)
  );
$$;

create or replace function private.comparison_sources(p_snapshot_id uuid, p_evidence_sources text[])
returns text[] language sql stable set search_path = '' as $$
  with captured as materialized (
    select s.id, s.analysis_id, s.user_id, s.capture_key, s.notice_source, s.period_start,
      s.input_snapshot->'tradeKinds' as trade_kinds
    from public.analysis_input_snapshots s where s.id = p_snapshot_id
  ), documents as materialized (
    select d.*
    from captured s cross join lateral private.read_snapshot_document_sources(s.id) d
  )
  select array(
    -- 검증된 수집 요청에서 072000과 같은 공고·모델·거래·지역 출처를 도출한다.
    select source_id from captured s cross join lateral unnest(array[
      s.notice_source,
      s.notice_source || '_model',
      case when s.period_start is not null and s.trade_kinds ? 'sale' then 'apt_trade' end,
      case when s.period_start is not null and s.trade_kinds ?| array['presale_right','occupancy_right'] then 'apt_rights' end,
      case when private.is_notice_run_capture(s.capture_key, s.analysis_id, s.user_id) then 'mois_legal_region_codes' end
    ]) as source(source_id) where source_id is not null
    union
    select 'applyhome_notice_pdf' from documents d where d.has_official_pdf
    union
    select 'user_upload'
    from documents d cross join lateral unnest(d.upload_document_ids) as document(id)
    where not private.snapshot_upload_doc_active(p_snapshot_id, document.id)
    union
    select unnest(p_evidence_sources)
  );
$$;
