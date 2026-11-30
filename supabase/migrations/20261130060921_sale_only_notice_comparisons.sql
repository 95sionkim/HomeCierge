-- Q-55. 새 공고와 업로드 보완은 아파트 매매만 수집한다. 완료된 수집본·비교·보고서는 갱신하지 않는다.

create or replace function private.notice_run_request(p_input jsonb,p_as_of date,p_region_code text)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('noticeSource',p_input->'noticeSource',
    'target',jsonb_build_object('houseManageNo',p_input->'houseManageNo','noticeNo',p_input->'noticeNo','edition',p_input->'edition'),
    'asOf',to_char(p_as_of,'YYYY-MM-DD'),'requestRegionCodes',jsonb_build_array(p_region_code),
    'tradeKinds','["sale"]'::jsonb);
$$;

-- 과거 접수분은 당시 고정한 요청의 출처 권한을 읽기·저장 시점에 다시 확인한다.
create function private.notice_run_capture_sources(p_notice_source text, p_trade_kinds jsonb)
returns text[] language sql immutable set search_path = '' as $$
  select array_remove(array[p_notice_source, p_notice_source || '_model', 'mois_legal_region_codes',
    case when p_trade_kinds ? 'sale' then 'apt_trade' end,
    case when p_trade_kinds ?| array['presale_right','occupancy_right'] then 'apt_rights' end], null);
$$;
revoke all on function private.notice_run_capture_sources(text, jsonb) from public, anon, authenticated;

create or replace function private.notice_run_capture_sources(p_notice_source text)
returns text[] language sql immutable set search_path = '' as $$
  select private.notice_run_capture_sources(p_notice_source, '["sale"]'::jsonb);
$$;

create or replace function private.notice_run_selection_sources(p_notice_source text)
returns text[] language sql immutable set search_path = '' as $$
  select array['applyhome_apt','applyhome_remainder','mois_legal_region_codes',
    p_notice_source || '_model','apt_trade'];
$$;

create or replace function public.read_comparison_work(p_run_id uuid, p_generation integer, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job private.analysis_runs%rowtype := private.lock_leased_analysis_run(p_run_id, p_generation, p_lease_token);
  synthetic_selection constant jsonb := '{"kind":"synthetic","fixture":"ingestion-v0"}';
  saved record;
  ingestion jsonb;
  evidence jsonb;
  notice_capture jsonb;
  official_revisions jsonb := '[]'::jsonb;
  approved_turn private.analysis_chat_turns%rowtype;
  comparison_period jsonb;
  comparison_conditions jsonb;
  eff_start date;
  eff_end date;
  snapshot_kinds jsonb;
  eff_kinds jsonb;
  payload jsonb;
  use_synthetic_fixture boolean := job.input = synthetic_selection;
  binding_issue text := case
    when job.notice_id is not null then 'target_identity_unverified'
    when job.housing_type_id is not null then 'housing_type_identity_unverified'
  end;
begin
  select * into approved_turn from private.analysis_chat_turns t
    where (t.result_run_id, t.analysis_id, t.user_id) = (job.id, job.analysis_id, job.user_id)
      and t.proposal_status = 'approved';

  if approved_turn.id is not null and job.input->>'kind' is distinct from 'snapshot' then
    raise exception 'invalid_analysis_chat_period' using errcode = '22023';
  end if;

  if job.input->>'kind' = 'notice' then
    perform private.require_unchanged_run_inputs(job);
    perform private.require_notice_run_sources(private.notice_run_capture_sources(job.input->>'noticeSource', job.notice_request->'tradeKinds'));
    notice_capture := jsonb_build_object('asOf', job.notice_request->'asOf',
      'tradeKinds', job.notice_request->'tradeKinds',
      'requestRegionCodes', job.notice_request->'requestRegionCodes',
      'allowOfficialPdf', private.comparison_sources_permitted(array['applyhome_notice_pdf']));
    official_revisions := private.official_notice_revisions(
      job.input->>'houseManageNo', job.input->>'noticeNo', job.input->>'edition'
    );
  elsif job.input->>'kind' = 'snapshot' then
    select s.id, s.data_origin, s.result_snapshot, s.period_start, s.period_end, e.evidence, e.source_ids,
      s.data_origin = 'synthetic' and exists (
        select 1 from private.analysis_runs original
        join private.comparison_results c on c.run_id = original.id
        where (original.id, original.snapshot_id, original.analysis_id, original.user_id) =
          (s.capture_key, s.id, s.analysis_id, s.user_id)
          and original.status = 'finished' and original.input = synthetic_selection
      ) as demo_capture into saved
      from public.analysis_input_snapshots s
      left join private.comparison_evidence e on job.comparison_evidence_pinned and e.snapshot_id = s.id
      where (s.id, s.analysis_id, s.user_id) = ((job.input->>'snapshotId')::uuid, job.analysis_id, job.user_id)
      for key share of s;
    if not found then
      raise exception 'analysis_run_snapshot_missing' using errcode = '22023';
    end if;
    if saved.data_origin = 'collected' then
      perform private.require_comparison_sources(private.comparison_sources(saved.id, saved.source_ids));
    end if;
    if approved_turn.id is not null then
      if saved.period_start is null or saved.period_end is null
        or saved.result_snapshot#>>'{period,status}' is distinct from 'confirmed' then
        raise exception 'invalid_analysis_chat_period' using errcode = '22023';
      end if;
      if approved_turn.intent = 'change_period' then
        if approved_turn.proposed_start < saved.period_start
          or approved_turn.proposed_end > saved.period_end
          or approved_turn.proposed_start > approved_turn.proposed_end then
          raise exception 'invalid_analysis_chat_period' using errcode = '22023';
        end if;
        comparison_period := jsonb_build_object(
          'start', to_char(approved_turn.proposed_start, 'YYYY-MM-DD'),
          'end', to_char(approved_turn.proposed_end, 'YYYY-MM-DD')
        );
        if approved_turn.effective_conditions is not null then
          comparison_conditions := approved_turn.effective_conditions;
        end if;
      elsif approved_turn.intent = 'change_conditions' then
        if approved_turn.effective_conditions is null
          or jsonb_typeof(approved_turn.effective_conditions) <> 'object'
          or approved_turn.effective_conditions = '{}'::jsonb then
          raise exception 'invalid_analysis_chat_condition' using errcode = '22023';
        end if;
        if approved_turn.effective_conditions ? 'period' then
          eff_start := private.law_reference_iso_date(approved_turn.effective_conditions#>>'{period,start}');
          eff_end := private.law_reference_iso_date(approved_turn.effective_conditions#>>'{period,end}');
          if eff_start is null or eff_end is null or eff_start > eff_end
            or eff_start < saved.period_start or eff_end > saved.period_end then
            raise exception 'invalid_analysis_chat_period' using errcode = '22023';
          end if;
          comparison_period := jsonb_build_object(
            'start', to_char(eff_start, 'YYYY-MM-DD'),
            'end', to_char(eff_end, 'YYYY-MM-DD')
          );
        end if;
        if approved_turn.effective_conditions ? 'areaTolerancePercent'
          and private.normalize_area_tolerance(approved_turn.effective_conditions->'areaTolerancePercent') is null then
          raise exception 'invalid_analysis_chat_condition' using errcode = '22023';
        end if;
        if approved_turn.effective_conditions ? 'tradeKinds' then
          snapshot_kinds := private.normalize_trade_kinds(saved.result_snapshot->'tradeKinds');
          eff_kinds := private.normalize_trade_kinds(approved_turn.effective_conditions->'tradeKinds');
          if snapshot_kinds is null or eff_kinds is null
            or exists (
              select 1 from jsonb_array_elements_text(eff_kinds) as req(kind)
              where not (snapshot_kinds ? req.kind)
            ) then
            raise exception 'invalid_analysis_chat_condition' using errcode = '22023';
          end if;
        end if;
        if approved_turn.effective_conditions ? 'replacements'
          and private.normalize_replacements(approved_turn.effective_conditions->'replacements') is null then
          raise exception 'invalid_analysis_chat_condition' using errcode = '22023';
        end if;
        comparison_conditions := approved_turn.effective_conditions;
      end if;
    end if;
    -- 승인 없이 저장한 실수집본을 다시 계산해도 이번 비교에는 매매만 사용한다.
    if saved.data_origin = 'collected' and approved_turn.id is null then
      comparison_conditions := jsonb_build_object('tradeKinds', jsonb_build_array('sale'));
    end if;
    ingestion := saved.result_snapshot;
    evidence := saved.evidence;
    use_synthetic_fixture := saved.demo_capture;
  end if;

  if job.next_claim_at <= clock_timestamp() then
    raise exception 'analysis_run_stale_lease' using errcode = 'PT409';
  end if;
  if notice_capture is not null then
    payload := jsonb_build_object('conditions', job.conditions_snapshot, 'ingestion', null, 'evidence', null,
      'useSyntheticFixture', false, 'selectionBindingIssue', null, 'noticeCapture', notice_capture);
    if official_revisions <> '[]'::jsonb then
      payload := payload || jsonb_build_object('officialRevisions', official_revisions);
    end if;
    return payload;
  end if;
  payload := jsonb_build_object('conditions', job.conditions_snapshot, 'ingestion', ingestion, 'evidence', evidence,
    'useSyntheticFixture', use_synthetic_fixture, 'selectionBindingIssue', binding_issue);
  if comparison_period is not null then
    payload := payload || jsonb_build_object('comparisonPeriod', comparison_period);
  end if;
  if comparison_conditions is not null then
    payload := payload || jsonb_build_object('comparisonConditions', comparison_conditions);
  end if;
  return payload;
end;
$$;

create or replace function public.read_upload_supplement_work(
  p_run_id uuid,
  p_generation integer,
  p_lease_token uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job private.analysis_runs%rowtype := private.lock_leased_analysis_run(p_run_id, p_generation, p_lease_token);
  usr private.upload_supplement_runs%rowtype;
  upload_row public.analysis_uploads%rowtype;
  base_ev private.comparison_evidence%rowtype;
  has_base_ev boolean := false;
  official_index jsonb := '[]'::jsonb;
  official_revisions jsonb := '[]'::jsonb;
  notice_capture jsonb;
  payload jsonb;
begin
  if job.input->>'kind' is distinct from 'upload_supplement' then
    raise exception 'upload_supplement_run_required' using errcode = '22023';
  end if;

  perform private.require_unchanged_run_inputs(job);
  perform private.require_notice_run_sources(private.notice_run_capture_sources(job.input->>'noticeSource', job.notice_request->'tradeKinds'));

  select * into usr from private.upload_supplement_runs u where u.run_id = job.id;
  if not found then
    raise exception 'upload_unavailable' using errcode = 'PT422';
  end if;

  select * into upload_row from public.analysis_uploads u
    where (u.user_id, u.analysis_id, u.id) = (job.user_id, job.analysis_id, usr.upload_id)
      and u.status = 'registered'
    for share;
  if not found then
    raise exception 'upload_unavailable' using errcode = 'PT422';
  end if;

  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'analysis-uploads'
      and o.name collate "C" = upload_row.object_path
  ) then
    raise exception 'upload_unavailable' using errcode = 'PT422';
  end if;

  if usr.base_snapshot_id is not null then
    select e.* into base_ev from private.comparison_evidence e
      join public.analysis_input_snapshots s on s.id = e.snapshot_id
      where e.snapshot_id = usr.base_snapshot_id and s.result_snapshot->'tradeKinds' = job.notice_request->'tradeKinds';
    if found and private.comparison_sources_permitted(base_ev.source_ids) then
      has_base_ev := true;
    end if;
  end if;

  -- 같은 공고 번호쌍의 모호하지 않은 공식 첨부 해시는 업로드 대조(officialIndex)에, 같은 회차의 전체 이력은 A-59 비교에 쓴다.
  official_index := private.unambiguous_official_index(job.input->>'houseManageNo', job.input->>'noticeNo');
  official_revisions := private.official_notice_revisions(
    job.input->>'houseManageNo', job.input->>'noticeNo', job.input->>'edition'
  );

  notice_capture := jsonb_build_object(
    'asOf', job.notice_request->'asOf',
    'tradeKinds', job.notice_request->'tradeKinds',
    'requestRegionCodes', job.notice_request->'requestRegionCodes',
    'allowOfficialPdf', private.comparison_sources_permitted(array['applyhome_notice_pdf'])
  );

  if job.next_claim_at <= clock_timestamp() then
    raise exception 'analysis_run_stale_lease' using errcode = 'PT409';
  end if;

  payload := jsonb_build_object(
    'conditions', job.conditions_snapshot,
    'upload', jsonb_build_object(
      'uploadId', upload_row.id,
      'objectPath', upload_row.object_path
    ),
    'baseRunId', usr.base_run_id,
    'baseSnapshotId', usr.base_snapshot_id,
    'evidence', case when has_base_ev then base_ev.evidence else null end,
    'officialIndex', official_index,
    'useSyntheticFixture', false,
    'selectionBindingIssue', null,
    'noticeCapture', notice_capture
  );
  if official_revisions <> '[]'::jsonb then
    payload := payload || jsonb_build_object('officialRevisions', official_revisions);
  end if;
  return payload;
end;
$$;

create or replace function private.finish_analysis_run_core(
  p_run_id uuid,
  p_generation integer,
  p_lease_token uuid,
  p_input jsonb,
  p_result jsonb,
  p_allow_approved_chat_period boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job private.analysis_runs%rowtype := private.lock_leased_analysis_run(p_run_id,p_generation,p_lease_token);
  supplement_row private.upload_supplement_runs%rowtype;
  captured_id uuid;
  captured_key uuid;
  capture_sources text[];
  finished timestamptz;
begin
  if not p_allow_approved_chat_period and exists (
    select 1 from private.analysis_chat_turns t
    where (t.result_run_id, t.analysis_id, t.user_id) = (job.id, job.analysis_id, job.user_id)
      and t.proposal_status = 'approved'
  ) then
    raise exception 'comparison_finish_required' using errcode = '22023';
  end if;

  if job.input->>'kind' = 'snapshot' then
    if nullif(p_input,'null'::jsonb) is not null or nullif(p_result,'null'::jsonb) is not null then
      raise exception 'unexpected_analysis_run_payload' using errcode = '22023';
    end if;
    select s.id,s.capture_key into captured_id,captured_key from public.analysis_input_snapshots s
      where (s.id,s.analysis_id,s.user_id) = ((job.input->>'snapshotId')::uuid,job.analysis_id,job.user_id)
      for key share;
    if not found then
      raise exception 'analysis_run_snapshot_missing' using errcode = '22023';
    end if;
    if private.is_notice_run_capture(captured_key,job.analysis_id,job.user_id) then
      perform private.require_comparison_sources(private.comparison_sources(captured_id,null));
    end if;
  elsif job.input->>'kind' in ('notice', 'upload_supplement') then
    if not private.notice_capture_input_matches(job.notice_request,p_input)
      or jsonb_typeof(p_result) is distinct from 'object' or p_result->>'dataOrigin' is distinct from 'collected'
      or not private.notice_capture_period_matches(job.basis_date,p_result->'period') then
      raise exception 'invalid_notice_capture_payload' using errcode = '22023';
    end if;
    perform private.require_unchanged_run_inputs(job);

    if job.input->>'kind' = 'upload_supplement' then
      select * into supplement_row from private.upload_supplement_runs u
        where u.run_id = job.id;
      if not found then
        raise exception 'upload_supplement_not_found' using errcode = 'PT409';
      end if;
      perform 1 from public.analysis_uploads u
        where (u.user_id, u.analysis_id, u.id) = (job.user_id, job.analysis_id, supplement_row.upload_id)
          and u.status = 'registered'
        for share;
      if not found then
        raise exception 'upload_not_available' using errcode = 'PT409';
      end if;
      -- 업로드 보완 실행은 고정된 단일 업로드 ID 외의 다른 업로드 문서를 기록할 수 없다.
      if exists (
        select 1
        from jsonb_array_elements(coalesce(p_result#>'{catalog,documents}', '[]'::jsonb)) as d(val)
        where d.val->>'source' = 'upload'
          and d.val->>'id' is distinct from ('upload:' || supplement_row.upload_id::text)
      ) then
        raise exception 'invalid_notice_capture_payload' using errcode = '22023';
      end if;
    end if;

    capture_sources := private.notice_run_capture_sources(job.input->>'noticeSource', job.notice_request->'tradeKinds');
    if jsonb_path_exists(p_result,'lax $.catalog.documents[*] ? (@.source == "official")') then
      capture_sources := array_append(capture_sources,'applyhome_notice_pdf');
    end if;
    perform private.require_notice_run_sources(capture_sources);
    captured_id := public.save_ingestion_snapshot(job.user_id,job.analysis_id,job.id,p_input,p_result);
    if not exists (select 1 from public.analysis_input_snapshots s
      where (s.id,s.analysis_id,s.user_id) = (captured_id,job.analysis_id,job.user_id) and s.target_binding_status = 'matched'
        and s.conditions_snapshot->'ingestion_target' = (p_input->'target' || jsonb_build_object('noticeSource',p_input->'noticeSource'))) then
      raise exception 'ingestion_analysis_target_mismatch' using errcode = '22023';
    end if;
    perform private.require_notice_capture_selection(job,p_result->'catalog');
  else
    if p_input is distinct from private.synthetic_ingestion_run_request()
      or p_result->>'dataOrigin' is distinct from 'synthetic' then
      raise exception 'invalid_synthetic_run_payload' using errcode = '22023';
    end if;
    perform private.require_unchanged_run_inputs(job);
    captured_id := public.save_ingestion_snapshot(job.user_id,job.analysis_id,job.id,p_input,p_result);
  end if;

  finished := clock_timestamp();
  if job.next_claim_at <= finished then
    raise exception 'analysis_run_stale_lease' using errcode = 'PT409';
  end if;
  update private.analysis_runs set status = 'finished', snapshot_id = captured_id,
    finished_at = finished, next_claim_at = null, lease_token = null where id = job.id returning * into job;
  return private.analysis_run_operation(job);
end;
$$;

create or replace function private.analysis_condition_bounds(p_owner_id uuid, p_analysis_id uuid, p_run_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  analysis_row public.analyses%rowtype;
  base_run record;
  snapshot_row public.analysis_input_snapshots%rowtype;
  is_editable boolean := false;
  period_bounds jsonb := null;
  snapshot_kinds jsonb := '[]'::jsonb;
  replacements_editable boolean := false;
  demo_capture boolean := false;
begin
  select * into analysis_row from public.analyses a
    where (a.id, a.user_id) = (p_analysis_id, p_owner_id);
  select r.*, c.result as comparison_result into base_run
    from private.analysis_runs r
    join private.comparison_results c on c.run_id = r.id and r.status = 'finished'
    where (r.id, r.analysis_id, r.user_id) = (p_run_id, p_analysis_id, p_owner_id);
  if not found or analysis_row.id is null then
    return jsonb_build_object(
      'editable', false,
      'period', null,
      'tradeKinds', '[]'::jsonb,
      'areaToleranceMax', '5',
      'areaEditable', false,
      'replacementsEditable', false
    );
  end if;

  select * into snapshot_row from public.analysis_input_snapshots s
    where (s.id, s.analysis_id, s.user_id) = (base_run.snapshot_id, p_analysis_id, p_owner_id);
  if found then
    demo_capture := private.is_demo_snapshot(snapshot_row);
    is_editable := analysis_row.latest_run_id = base_run.id
      and base_run.notice_id is null and base_run.housing_type_id is null
      and snapshot_row.notice_id is null and snapshot_row.housing_type_id is null
      and (analysis_row.conditions_snapshot, analysis_row.rules_version, analysis_row.notice_id, analysis_row.housing_type_id)
          is not distinct from (base_run.conditions_snapshot, base_run.rules_version, base_run.notice_id, base_run.housing_type_id)
      and (snapshot_row.conditions_snapshot, snapshot_row.rules_version, snapshot_row.notice_id, snapshot_row.housing_type_id)
          is not distinct from (base_run.conditions_snapshot, base_run.rules_version, base_run.notice_id, base_run.housing_type_id);
    if snapshot_row.period_start is not null and snapshot_row.period_end is not null
      and snapshot_row.result_snapshot#>>'{period,status}' = 'confirmed' then
      period_bounds := jsonb_build_object(
        'start', to_char(snapshot_row.period_start, 'YYYY-MM-DD'),
        'end', to_char(snapshot_row.period_end, 'YYYY-MM-DD'),
        'asOf', to_char(snapshot_row.as_of, 'YYYY-MM-DD')
      );
    end if;
    snapshot_kinds := coalesce(private.normalize_trade_kinds(snapshot_row.result_snapshot->'tradeKinds'), '[]'::jsonb);
    if snapshot_row.data_origin = 'collected' then
      snapshot_kinds := case when snapshot_kinds ? 'sale' then '["sale"]'::jsonb else '[]'::jsonb end;
      is_editable := is_editable and snapshot_kinds ? 'sale';
    end if;
    replacements_editable := period_bounds is not null
      and coalesce(base_run.comparison_result->>'appliedScope' in ('priority','expansion'), false)
      and (base_run.comparison_evidence_pinned or demo_capture);
  end if;

  return jsonb_build_object(
    'editable', is_editable,
    'period', period_bounds,
    'tradeKinds', snapshot_kinds,
    'areaToleranceMax', '5',
    'areaEditable', false,
    'replacementsEditable', is_editable and replacements_editable
  );
end;
$$;

create or replace function public.finish_analysis_comparison(
  p_run_id uuid, p_generation integer, p_lease_token uuid, p_input jsonb, p_result jsonb, p_comparison jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job private.analysis_runs%rowtype := private.lock_leased_analysis_run(p_run_id, p_generation, p_lease_token);
  operation jsonb;
  captured_id uuid;
  snapshot public.analysis_input_snapshots%rowtype;
  approved_turn private.analysis_chat_turns%rowtype;
  base_snapshot_id uuid;
  base_ev private.comparison_evidence%rowtype;
  ev_target jsonb;
  ev_notice jsonb;
  sources text[] := '{}';
begin
  if not coalesce(jsonb_typeof(p_comparison) = 'object'
    and p_comparison->>'contractVersion' = 'comparison/v1'
    and p_comparison->>'dataOrigin' in ('synthetic','collected')
    and p_comparison->>'completeness' in ('complete','partial','unavailable')
    and (p_comparison->'appliedScope' = 'null'::jsonb or p_comparison->>'appliedScope' in ('priority','expansion'))
    and jsonb_typeof(p_comparison->'target') in ('object','null')
    and jsonb_typeof(p_comparison->'conditions') = 'object'
    and jsonb_typeof(p_comparison->'noticePrice') in ('object','null')
    and jsonb_typeof(p_comparison->'regionDecision') = 'object'
    and jsonb_typeof(p_comparison->'tradeKinds') = 'object'
    and jsonb_typeof(p_comparison->'collections') = 'array'
    and jsonb_typeof(p_comparison->'comparables') = 'array'
    and jsonb_typeof(p_comparison->'targetReferences') = 'array'
    and (not (p_comparison ? 'candidatePool') or jsonb_typeof(p_comparison->'candidatePool') = 'array')
    and jsonb_typeof(p_comparison->'holds') = 'array'
    and jsonb_typeof(p_comparison->'exclusions') = 'array'
    and jsonb_typeof(p_comparison->'rankingComplete') = 'boolean'
    and not private.comparison_contains_raw_payload(p_comparison), false) then
    raise exception 'invalid_comparison_result' using errcode = '22023';
  end if;
  if jsonb_array_length(p_comparison->'comparables') > 5 then
    raise exception 'invalid_comparison_result' using errcode = '22023';
  end if;

  operation := private.finish_analysis_run_core(p_run_id, p_generation, p_lease_token, p_input, p_result, true);
  captured_id := (operation->>'snapshotId')::uuid;
  select * into strict snapshot from public.analysis_input_snapshots s
    where (s.id, s.analysis_id, s.user_id) = (captured_id, job.analysis_id, job.user_id);
  if p_comparison->>'dataOrigin' is distinct from snapshot.data_origin then
    raise exception 'comparison_snapshot_origin_mismatch' using errcode = '22023';
  end if;

  select * into approved_turn from private.analysis_chat_turns t
    where (t.result_run_id, t.analysis_id, t.user_id) = (job.id, job.analysis_id, job.user_id)
      and t.proposal_status = 'approved';
  if found then
    perform private.check_approved_condition_comparison(job, snapshot, approved_turn, p_comparison);
  elsif job.input->>'kind' = 'snapshot' and snapshot.data_origin = 'collected' then
    -- 보류 결과는 적용 조건이 비어 있을 수 있다. 수집본을 다시 쓸 때 권리 통계가 섞인 결과는 저장하지 않는다.
    if not coalesce(p_comparison#>'{conditions,tradeKinds}' = '["sale"]'::jsonb
      or (p_comparison->>'completeness' = 'unavailable' and p_comparison#>'{conditions,tradeKinds}' = '[]'::jsonb), false)
      or (p_comparison->'tradeKinds') - 'sale' <> '{}'::jsonb
      or exists (select 1 from jsonb_array_elements(p_comparison->'collections') as c(row_)
        where c.row_->>'source' is distinct from 'apt_trade')
      or exists (select 1 from jsonb_array_elements((p_comparison->'comparables') || (p_comparison->'targetReferences')) as c(row_)
        where (c.row_->'tradeStats') - 'sale' <> '{}'::jsonb) then
      raise exception 'invalid_comparison_result' using errcode = '22023';
    end if;
  end if;

  -- 업로드 보완 실행은 기준 수집본에 등록된 비교 근거를 같은 공고·회차·주소 대응을 다시 확인한 뒤에만 승계한다.
  if job.input->>'kind' = 'upload_supplement' and snapshot.data_origin = 'collected' then
    select usr.base_snapshot_id into base_snapshot_id
      from private.upload_supplement_runs usr where usr.run_id = job.id;
    if base_snapshot_id is not null then
      select e.* into base_ev from private.comparison_evidence e
        join public.analysis_input_snapshots s on s.id = e.snapshot_id
        where e.snapshot_id = base_snapshot_id and s.result_snapshot->'tradeKinds' = job.notice_request->'tradeKinds';
      if found then
        ev_target := base_ev.evidence->'target';
        ev_notice := ev_target->'notice';
        if coalesce(
          ev_target->'houseManageNo' = to_jsonb(snapshot.house_manage_no)
          and ev_target->'noticeNo' = to_jsonb(snapshot.notice_no)
          and ev_target->'edition' = to_jsonb(snapshot.edition)
          and ev_notice->'source' = to_jsonb(snapshot.notice_source)
          and ev_notice->'address' = snapshot.result_snapshot#>'{catalog,notice,fields,HSSPLY_ADRES,value}'
          and snapshot.result_snapshot#>'{catalog,notice,evidence}' @>
            jsonb_build_array(jsonb_build_object('page', ev_notice->'page', 'position', ev_notice->'position')),
          false
        ) then
          perform private.require_comparison_sources(private.comparison_sources(captured_id, base_ev.source_ids));
          insert into private.comparison_evidence(snapshot_id, evidence, source_ids)
            values (captured_id, base_ev.evidence, base_ev.source_ids)
            on conflict (snapshot_id) do nothing;
          update private.analysis_runs set comparison_evidence_pinned = true where id = job.id;
          job.comparison_evidence_pinned := true;
        end if;
      end if;
    end if;
  end if;

  if snapshot.data_origin = 'collected' then
    sources := private.comparison_sources(captured_id, (select e.source_ids from private.comparison_evidence e
      where e.snapshot_id = captured_id and job.comparison_evidence_pinned));
    perform private.require_comparison_sources(sources);
  end if;
  insert into private.comparison_results(run_id, result, source_ids) values (job.id, p_comparison, sources);
  -- 비교 저장까지 마치기 전에 임대가 만료되면 실행과 캡처도 함께 롤백한다.
  if job.next_claim_at <= clock_timestamp() then
    raise exception 'analysis_run_stale_lease' using errcode = 'PT409';
  end if;
  return operation;
end;
$$;

-- 매매가 없는 과거 자료는 그대로 열 수 있다. 재계산에는 공고에서 매매를 새로 수집해야 한다.
create function private.require_snapshot_sale_for_new_run()
returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (
    select 1 from public.analysis_input_snapshots s
    where (s.id, s.analysis_id, s.user_id) = ((new.input->>'snapshotId')::uuid, new.analysis_id, new.user_id)
      and s.data_origin = 'collected' and not coalesce(s.result_snapshot->'tradeKinds' ? 'sale', false)
  ) then
    raise exception 'analysis_snapshot_sale_unavailable' using errcode = 'PT409';
  end if;
  return new;
end;
$$;
revoke all on function private.require_snapshot_sale_for_new_run() from public, anon, authenticated;
create trigger require_snapshot_sale_for_new_run before insert on private.analysis_runs
  for each row when (new.input->>'kind' = 'snapshot') execute function private.require_snapshot_sale_for_new_run();

-- 기간·단지 변경, 대기 중이던 제안 승인, 에이전트 제안 모두 같은 거래 범위를 재계산에 전달한다.
create function private.pin_collected_condition_sales()
returns trigger language plpgsql set search_path = '' as $$
declare
  captured_kinds jsonb;
begin
  select s.result_snapshot->'tradeKinds' into captured_kinds
    from private.analysis_runs r join public.analysis_input_snapshots s on s.id = r.snapshot_id
    where (r.id, r.analysis_id, r.user_id) = (new.base_run_id, new.analysis_id, new.user_id)
      and s.data_origin = 'collected';
  if not found then return new; end if;
  if not coalesce(captured_kinds ? 'sale', false) or
    (new.proposed_conditions ? 'tradeKinds' and new.proposed_conditions->'tradeKinds' <> '["sale"]'::jsonb) then
    raise exception 'analysis_chat_condition_unavailable' using errcode = 'PT409';
  end if;
  if captured_kinds <> '["sale"]'::jsonb or new.effective_conditions ? 'tradeKinds' then
    new.effective_conditions := coalesce(new.effective_conditions, '{}'::jsonb) || '{"tradeKinds":["sale"]}'::jsonb;
  end if;
  return new;
end;
$$;
revoke all on function private.pin_collected_condition_sales() from public, anon, authenticated;
create trigger pin_collected_condition_sales before insert or update of proposal_status on private.analysis_chat_turns
  for each row when (new.intent in ('change_period','change_conditions') and new.proposal_status in ('pending','approved'))
  execute function private.pin_collected_condition_sales();
