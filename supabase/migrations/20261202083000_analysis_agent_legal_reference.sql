-- 법령 근거 API와 임대된 분석 대화는 동일한 공고일·공식 판본 검증을 사용한다.
create function private.read_bound_analysis_legal_evidence(
  p_analysis_id uuid,p_snapshot_id uuid,caller_id uuid
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
  snapshot public.analysis_input_snapshots%rowtype;
  catalog jsonb;
  target jsonb;
  notice jsonb;
  date_field jsonb;
  raw_date text;
  notice_date date;
  evidence_status text;
  law_reference jsonb;
begin
  select s.* into snapshot from public.analysis_input_snapshots s
    where (s.id,s.analysis_id,s.user_id) = (p_snapshot_id,p_analysis_id,caller_id);
  if not found then
    raise exception 'analysis_snapshot_not_found' using errcode = 'PT404';
  end if;

  if snapshot.data_origin = 'synthetic' then
    evidence_status := 'synthetic_input';
  elsif not private.comparison_sources_permitted(array[snapshot.notice_source]) then
    evidence_status := 'source_restricted';
  else
    catalog := snapshot.result_snapshot->'catalog';
    notice := catalog->'notice';
    target := jsonb_build_object('houseManageNo',snapshot.house_manage_no,'noticeNo',snapshot.notice_no,'edition',snapshot.edition);
    -- 캡처 당시 명시한 공고 번호쌍·회차로 판정한다.
    if snapshot.target_binding_status <> 'matched' or snapshot.notice_id is not null or snapshot.housing_type_id is not null
      or snapshot.conditions_snapshot->'ingestion_target' is distinct from (target || jsonb_build_object('noticeSource',snapshot.notice_source))
      or catalog->'target' is distinct from target or notice->'source' is distinct from to_jsonb(snapshot.notice_source) then
      evidence_status := 'selection_unverified';
    else
      date_field := notice#>'{fields,RCRIT_PBLANC_DE}';
      if notice->>'status' = 'reported' and catalog#>>'{collections,notice,declaredStatus}' = 'complete'
        and catalog#>>'{collections,notice,status}' = 'complete'
        and jsonb_typeof(notice->'evidence') = 'array' and notice->'evidence' <> '[]'::jsonb
        and date_field->>'status' = 'reported' and jsonb_typeof(date_field->'value') = 'string' then
        raw_date := date_field->>'value';
        if raw_date ~ '\A[0-9]{8}\Z' then
          raw_date := left(raw_date,4) || '-' || substr(raw_date,5,2) || '-' || right(raw_date,2);
        elsif raw_date ~ '\A[0-9]{4}[.][0-9]{2}[.][0-9]{2}\Z' then
          raw_date := replace(raw_date,'.','-');
        end if;
        notice_date := private.law_reference_iso_date(raw_date);
      end if;
      if notice_date is null then
        evidence_status := 'notice_date_unverified';
      elsif not private.comparison_sources_permitted(array['law_eflaw']) then
        evidence_status := 'source_restricted';
      else
        select r.reference_value into law_reference from private.law_references r where r.as_of = notice_date;
        evidence_status := case when found then 'available' else 'version_unverified' end;
      end if;
    end if;
  end if;
  return jsonb_build_object('analysisId',p_analysis_id,'snapshotId',p_snapshot_id,'dataOrigin',snapshot.data_origin,
    'noticeDate',to_char(notice_date,'YYYY-MM-DD'),'noticeSource',snapshot.notice_source,
    'status',evidence_status,'reference',law_reference);
end;
$$;

create or replace function private.read_analysis_legal_evidence(p_analysis_id uuid,p_snapshot_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  caller_id uuid := auth.uid();
begin
  if caller_id is null or coalesce(auth.jwt()->'is_anonymous','false'::jsonb) <> 'false'::jsonb
    or not exists (select 1 from auth.users u where u.id = caller_id and u.confirmed_at is not null
      and u.is_anonymous is false and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= statement_timestamp())) then
    raise exception 'legal_authentication_required' using errcode = '42501';
  end if;
  return private.read_bound_analysis_legal_evidence(p_analysis_id,p_snapshot_id,caller_id);
end;
$$;


-- 기존 준비된 문맥과 임대 확인을 그대로 사용한다. 법령·조문 요청에만 작은 날짜·판본 표지를 덧붙인다.
alter function public.read_agent_reply_context(uuid,integer,uuid) set schema private;
alter function private.read_agent_reply_context(uuid,integer,uuid) rename to read_base_analysis_agent_reply_context;

create function public.read_agent_reply_context(
  p_reply_id uuid,p_generation integer,p_lease_token uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  context jsonb := private.read_base_analysis_agent_reply_context(p_reply_id,p_generation,p_lease_token);
  requested text := context->>'message';
  run_row record;
  evidence jsonb;
  notice_date date;
  current_date_kst date := (statement_timestamp() at time zone 'Asia/Seoul')::date;
  versions jsonb := '{}'::jsonb;
begin
  if not coalesce(
    requested ~ '(국가[[:space:]]*법령[[:space:]]*정보[[:space:]]*센터|청약[[:space:]]*규정)'
    or requested ~ '법[[:space:]]*제[[:space:]]*[0-9]+[[:space:]]*조'
    or (
      requested ~ '주택[[:space:]]*공급([[:space:]]*에[[:space:]]*관한)?[[:space:]]*규칙'
      and requested ~ '(국가[[:space:]]*법령[[:space:]]*정보[[:space:]]*센터|법령|원문|조문|조항|링크|출처|찾아|검색|정의|규정|어디|판본|부칙|시행|기준|무주택[[:space:]]*세대[[:space:]]*구성원|제[[:space:]]*[0-9]+[[:space:]]*조)'
    )
    or (
      requested ~ '(무주택[[:space:]]*세대[[:space:]]*구성원|법령|시행령|시행규칙|법률|주택[[:space:]]*법|건축[[:space:]]*법|특별법|보호법|관리법|세법|민법)'
      and requested ~ '(국가[[:space:]]*법령[[:space:]]*정보[[:space:]]*센터|법령|원문|조문|조항|링크|출처|찾아|검색|정의|규정|규칙|어디|판본|부칙|제[[:space:]]*[0-9]+[[:space:]]*조)'
    ),
    false
  ) then
    return context;
  end if;

  -- 질문이 어느 날짜를 적용하는지는 작업자가 판단한다. SQL에 날짜 질문의 자연어 분류를 중복하지 않는다.
  select r.analysis_id, r.user_id, r.snapshot_id
    into run_row
  from private.analysis_agent_replies reply
  join private.analysis_runs r on (r.id,r.analysis_id,r.user_id) = (reply.base_run_id,reply.analysis_id,reply.user_id)
  join public.analysis_input_snapshots s on (s.id,s.analysis_id,s.user_id) = (r.snapshot_id,r.analysis_id,r.user_id)
  where reply.id = p_reply_id and r.status = 'finished' and s.data_origin = 'collected'
    and (context#>'{llmSourcePolicy,allowedSources}') ? s.notice_source;
  if found then
    evidence := private.read_bound_analysis_legal_evidence(run_row.analysis_id,run_row.snapshot_id,run_row.user_id);
    notice_date := private.law_reference_iso_date(evidence->>'noticeDate');
  end if;

  if private.comparison_sources_permitted(array['law_eflaw']) then
    select coalesce(jsonb_object_agg(to_char(l.as_of,'YYYY-MM-DD'),
        jsonb_build_object(
          'title',v->'title',
          'asOf',v->'asOf',
          'mst',v->'mst',
          'lawId',v->'lawId',
          'promulgatedOn',v->'promulgatedOn',
          'effectiveOn',v->'effectiveOn'
        )), '{}'::jsonb)
      into versions
    from private.law_references l cross join lateral (select l.reference_value as v) reference
    where l.as_of in (notice_date,current_date_kst)
      or l.as_of in (
        select extracted.as_of
        from (
          select private.law_reference_iso_date(
            found.m[1] || '-' || lpad(found.m[2],2,'0') || '-' || lpad(found.m[3],2,'0')
          ) as as_of
          from (
            select m from regexp_matches(requested, '(?:^|[^0-9])([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})(?![0-9])', 'g') as f(m)
            union all
            select m from regexp_matches(requested, '(?:^|[^0-9])([0-9]{4})[.][[:space:]]*([0-9]{1,2})[.][[:space:]]*([0-9]{1,2})(?!(?:[0-9]|[.][0-9]))', 'g') as f(m)
            union all
            select m from regexp_matches(requested, '(?:^|[^0-9])([0-9]{4})[[:space:]]*년[[:space:]]*([0-9]{1,2})[[:space:]]*월[[:space:]]*([0-9]{1,2})[[:space:]]*일', 'g') as f(m)
          ) found
        ) extracted
        where extracted.as_of is not null
      );
  end if;

  return context || jsonb_build_object('lawBasis',
    jsonb_build_object(
      'noticeDate',to_char(notice_date,'YYYY-MM-DD'),
      'currentDate',to_char(current_date_kst,'YYYY-MM-DD'),
      'versions',versions
    ));
end;
$$;

revoke all on function private.read_bound_analysis_legal_evidence(uuid,uuid,uuid),
  private.read_base_analysis_agent_reply_context(uuid,integer,uuid),
  public.read_agent_reply_context(uuid,integer,uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_agent_reply_context(uuid,integer,uuid) to service_role;
