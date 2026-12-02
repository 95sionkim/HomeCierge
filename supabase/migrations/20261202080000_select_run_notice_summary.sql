-- 관리 수집본에서 소재지가 검증된 원본 실행을 찾을 수 없을 때만 같은 회차의 주소 표시를 확인한다.
create function private.analysis_run_address_region(p_selection jsonb)
returns text language plpgsql stable set search_path = '' as $$
declare
  published jsonb;
  candidate jsonb;
  feed text := p_selection->>'noticeSource';
begin
  if p_selection is null or not coalesce(feed in ('applyhome_apt', 'applyhome_remainder'), false)
    or not private.comparison_sources_permitted(array['applyhome_apt', 'applyhome_remainder', 'mois_legal_region_codes']) then
    return null;
  end if;
  select p.index_value into published from private.notice_directory_publication p;
  if not coalesce(private.notice_search_is_fresh(private.notice_search_epoch(published->>'observedAt')), false) then
    return null;
  end if;
  candidate := jsonb_path_query_first(
    published,
    'strict $.notices[*] ? (@.houseManageNo == $houseManageNo && @.noticeNo == $noticeNo
      && @.edition == $edition && @.regionCode == null && @.sourceIds[*] == $noticeSource && exists(@.addressRegion))',
    jsonb_build_object('houseManageNo', p_selection->'houseManageNo', 'noticeNo', p_selection->'noticeNo',
      'edition', p_selection->'edition', 'noticeSource', feed)
  );
  if candidate is not null
    and not (candidate->'sourceIds' ? 'applyhome_apt' and candidate->'sourceIds' ? 'applyhome_remainder')
    and private.notice_search_label(candidate->'addressRegion', 120) then
    return candidate->>'addressRegion';
  end if;
  return null;
end;
$$;

-- 일반 공고 실행에서 접수 때 고정한 메타데이터와 지역 사전의 코드명만 읽는다.
create function private.analysis_run_selection_summary(p_job private.analysis_runs)
returns jsonb language sql stable set search_path = '' as $$
  with pinned as (
    select a.title,
      coalesce(p_job.input->>'noticeSource', s.notice_source) as notice_source,
      case when p_job.input->>'kind' in ('notice', 'upload_supplement') then p_job.input
        else coalesce(origin.input,
          case when s.data_origin = 'collected'
            then s.input_snapshot->'target' || jsonb_build_object('noticeSource', s.notice_source) end)
      end as notice_input,
      coalesce(
        p_job.input->>'modelNo', origin.input->>'modelNo',
        p_job.conditions_snapshot#>>'{comparison,modelNo}'
      ) as model_no,
      coalesce(p_job.notice_house_type, origin.notice_house_type, ht.label,
        case when s.data_origin = 'collected' and origin.id is null
          and private.comparison_sources_permitted(array[s.notice_source, s.notice_source || '_model'])
        then (
          select private.notice_run_house_type(m.val#>>'{houseType,value}')
          from jsonb_array_elements(s.result_snapshot#>'{catalog,housingTypes}') as m(val)
          where m.val->>'modelNo' = p_job.conditions_snapshot#>>'{comparison,modelNo}'
            and m.val->>'status' = 'linked'
            and m.val#>>'{houseType,status}' = 'reported'
            and jsonb_typeof(m.val#>'{houseType,value}') = 'string'
          limit 1
        ) end
      ) as house_type,
      coalesce(
        p_job.notice_request->'requestRegionCodes',
        origin.notice_request->'requestRegionCodes',
        s.input_snapshot->'requestRegionCodes'
      ) as region_codes
    from public.analyses a
    left join public.analysis_input_snapshots s
      on (s.id, s.analysis_id, s.user_id) = (
        case when p_job.input->>'kind' = 'snapshot' then (p_job.input->>'snapshotId')::uuid end,
        p_job.analysis_id, p_job.user_id
      ) and private.notice_run_snapshot_visible(s.id)
    left join private.analysis_runs origin
      on (origin.id, origin.analysis_id, origin.user_id) = (s.capture_key, s.analysis_id, s.user_id)
        and origin.input->>'kind' in ('notice', 'upload_supplement')
        and (origin.input->>'noticeSource', origin.input->>'houseManageNo', origin.input->>'noticeNo', origin.input->>'edition')
          = (s.notice_source, s.house_manage_no, s.notice_no, s.edition)
    left join public.housing_types ht on (ht.id, ht.notice_id) = (p_job.housing_type_id, p_job.notice_id)
    where (a.id, a.user_id) = (p_job.analysis_id, p_job.user_id)
  ), selected as (
    select p.*, case when jsonb_typeof(p.region_codes) = 'array' then
      case when jsonb_array_length(p.region_codes) = 1 and jsonb_typeof(p.region_codes->0) = 'string'
        then p.region_codes->>0 end
    end as region_code
    from pinned p
  ), region_origin as (
    select s.*, (
      s.notice_input->>'kind' = 'notice' or (
        s.notice_input->>'kind' = 'upload_supplement' and exists (
          -- 관리 수집본을 보완할 때 물려받는 요청 지역은 공고 소재지를 확인한 값이 아닐 수 있다.
          select 1 from private.analysis_runs r
          where (r.analysis_id, r.user_id) = (p_job.analysis_id, p_job.user_id)
            and r.submission_order < p_job.submission_order
            and r.input = jsonb_build_object(
              'kind', 'notice', 'noticeSource', s.notice_input->'noticeSource',
              'houseManageNo', s.notice_input->'houseManageNo', 'noticeNo', s.notice_input->'noticeNo',
              'edition', s.notice_input->'edition', 'modelNo', s.notice_input->'modelNo'
            )
            and r.notice_request->'requestRegionCodes' = s.region_codes
        )
      )
    ) is true as verified_notice
    from selected s
  ), displayed as materialized (
    select r.*, case when not r.verified_notice
      then private.analysis_run_address_region(r.notice_input) end as address_region
    from region_origin r
  )
  select jsonb_build_object(
    'title', s.title,
    'modelNo', s.model_no,
    'houseType', case when s.notice_source is null
      or private.comparison_sources_permitted(array[s.notice_source, s.notice_source || '_model'])
      then s.house_type end,
    'regionName', case when s.address_region is null and s.region_code ~ '^[0-9]{5}$'
      and private.comparison_sources_permitted(array[s.notice_source, 'mois_legal_region_codes'])
      then coalesce(
        case when s.verified_notice then coalesce(
          (select p.region_names->>s.region_code from private.notice_directory_publication p),
          (select r.name from private.profile_region_catalog r where r.code = s.region_code)
        ) end,
        '지역 코드 ' || s.region_code
      ) end,
    'addressRegion', s.address_region
  ) from displayed s;
$$;

revoke all on function private.analysis_run_address_region(jsonb), private.analysis_run_selection_summary(private.analysis_runs)
from public, anon, authenticated, service_role;

create or replace function private.read_analysis_run(p_analysis_id uuid,p_run_id uuid,p_cancel boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := private.analysis_run_owner();
  job private.analysis_runs%rowtype;
begin
  if p_analysis_id is null or p_run_id is null or p_cancel is null then
    raise exception 'invalid_analysis_run_lookup' using errcode = '22023';
  end if;
  if p_cancel then
    perform 1 from public.analyses a where (a.id,a.user_id) = (p_analysis_id,owner_id) for no key update;
    if not found then
      raise exception 'analysis_run_not_found' using errcode = 'PT404';
    end if;
  end if;
  select * into job from private.analysis_runs r where (r.id,r.analysis_id,r.user_id) = (p_run_id,p_analysis_id,owner_id);
  if not found then
    raise exception 'analysis_run_not_found' using errcode = 'PT404';
  end if;
  if not p_cancel and job.input->>'kind' in ('notice', 'snapshot', 'upload_supplement') then
    -- 새 선택 메타데이터는 공고 목록과 같은 확인 계정에만 제공한다.
    -- 기존 실행 상태·취소의 소유자 판정은 위 analysis_run_owner가 계속 담당한다.
    if exists (
      select 1 from auth.users u where u.id = owner_id and u.confirmed_at is not null
        and u.is_anonymous is false and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= statement_timestamp())
    ) then
      return private.analysis_run_operation(job) || jsonb_build_object(
        'selection', private.analysis_run_selection_summary(job)
      );
    end if;
  end if;
  if not p_cancel or job.status = 'cancelled' then
    return private.analysis_run_operation(job);
  end if;
  if job.status in ('finished','failed') then
    raise exception 'analysis_run_already_terminal' using errcode = 'PT409';
  end if;
  update private.analysis_runs set status = 'cancelled', finished_at = clock_timestamp(),
    next_claim_at = null, lease_token = null where id = job.id returning * into job;
  return private.analysis_run_operation(job);
end;
$$;
