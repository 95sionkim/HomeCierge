-- PDF 보완은 해당 실행의 비교 면적 기준과 선택 주택형·호실의 서류·가격·납부 근거만으로 판정한다.
create or replace function private.read_upload_supplement_context(p_analysis_id uuid, p_run_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  analysis_row public.analyses%rowtype;
  run_row private.analysis_runs%rowtype;
  snap_row public.analysis_input_snapshots%rowtype;
  comp_row private.comparison_results%rowtype;
  usr_row private.upload_supplement_runs%rowtype;
  has_usr boolean := false;
  has_snap boolean := false;
  has_comp boolean := false;
  catalog jsonb := null;
  scoped_schedules jsonb := '[]'::jsonb;
  eligible boolean := false;
  needs_supplement boolean := false;
  v_notice_source text;
  v_house_manage_no text;
  v_notice_no text;
  v_edition text;
  v_model_no text;
  v_house_type text;
  v_room text;
  v_title text;
  v_has_accepted_doc boolean := false;
  v_has_doc_problem boolean := false;
  v_uses_supply_area boolean := false;
  v_supply_unverified boolean := false;
  v_price_unverified boolean := false;
  v_payment_missing boolean := false;
  reason_codes text[] := '{}';
  recent_supplements jsonb := '[]'::jsonb;
begin
  perform private.require_notice_run_user(owner_id);
  if p_analysis_id is null or p_run_id is null then
    raise exception 'invalid_upload_supplement_input' using errcode = '22023';
  end if;

  select * into analysis_row from public.analyses a
    where (a.id, a.user_id) = (p_analysis_id, owner_id);
  if not found then
    raise exception 'analysis_run_not_found' using errcode = 'PT404';
  end if;

  select * into run_row from private.analysis_runs r
    where (r.id, r.analysis_id, r.user_id) = (p_run_id, p_analysis_id, owner_id);
  if not found then
    raise exception 'analysis_run_not_found' using errcode = 'PT404';
  end if;

  select * into usr_row from private.upload_supplement_runs u
    where u.run_id = run_row.id and u.user_id = owner_id;
  has_usr := found;

  if run_row.snapshot_id is not null then
    select * into snap_row from public.analysis_input_snapshots s
      where (s.id, s.analysis_id, s.user_id) = (run_row.snapshot_id, p_analysis_id, owner_id);
    has_snap := found;
  end if;

  if has_snap and snap_row.data_origin = 'collected' then
    if not private.comparison_sources_permitted(private.comparison_sources(snap_row.id, null))
      or not private.snapshot_bound_uploads_active(snap_row.id) then
      raise exception 'comparison_source_restricted' using errcode = 'PT403';
    end if;
    catalog := snap_row.result_snapshot->'catalog';
  end if;

  if run_row.status = 'finished' then
    select * into comp_row from private.comparison_results c where c.run_id = run_row.id;
    has_comp := found;
  end if;

  -- 대상 공고·회차·주택형·호실 추출
  v_notice_source := coalesce(
    run_row.input->>'noticeSource',
    snap_row.notice_source,
    run_row.conditions_snapshot#>>'{ingestion_target,noticeSource}'
  );
  v_house_manage_no := coalesce(
    run_row.input->>'houseManageNo',
    snap_row.house_manage_no,
    run_row.conditions_snapshot#>>'{ingestion_target,houseManageNo}'
  );
  v_notice_no := coalesce(
    run_row.input->>'noticeNo',
    snap_row.notice_no,
    run_row.conditions_snapshot#>>'{ingestion_target,noticeNo}'
  );
  v_edition := coalesce(
    run_row.input->>'edition',
    snap_row.edition,
    run_row.conditions_snapshot#>>'{ingestion_target,edition}'
  );
  v_model_no := coalesce(
    run_row.input->>'modelNo',
    case when has_comp then comp_row.result#>>'{target,modelNo}' end,
    run_row.conditions_snapshot#>>'{comparison,modelNo}',
    run_row.conditions_snapshot->>'modelNo',
    run_row.conditions_snapshot#>>'{housingType,modelNo}'
  );
  v_house_type := coalesce(
    run_row.notice_house_type,
    case when has_comp then comp_row.result#>>'{target,houseType}' end
  );
  if v_house_type is null and catalog is not null and v_model_no is not null then
    select m.val#>>'{houseType,value}' into v_house_type
      from jsonb_array_elements(coalesce(catalog->'housingTypes', '[]'::jsonb)) as m(val)
      where m.val->>'modelNo' = v_model_no
        and m.val->>'status' = 'linked'
        and m.val#>>'{houseType,status}' = 'reported'
      limit 1;
  end if;
  v_room := coalesce(
    run_row.conditions_snapshot#>>'{comparison,room}',
    run_row.conditions_snapshot->>'room',
    case when has_comp and comp_row.result#>>'{noticePrice,scope}' = 'selected_room'
      then comp_row.result#>>'{noticePrice,room}' end
  );
  v_title := coalesce(
    case when has_comp then comp_row.result#>>'{target,name}' end,
    case when catalog is not null then catalog#>>'{notice,fields,HOUSE_NM,value}' end,
    analysis_row.title
  );

  eligible := has_snap
    and run_row.status = 'finished'
    and snap_row.data_origin = 'collected'
    and snap_row.target_binding_status = 'matched'
    and v_notice_source in ('applyhome_apt', 'applyhome_remainder')
    and v_house_manage_no ~ '\A[0-9]{10}\Z'
    and v_notice_no ~ '\A[0-9]{10}\Z'
    and v_edition ~ '\A[0-9]{4}-[0-9]{2}-[0-9]{2}\Z'
    and v_model_no ~ '\A[0-9]{1,20}\Z'
    and v_house_type is not null
    and jsonb_array_length(coalesce(
      run_row.notice_request->'requestRegionCodes',
      snap_row.input_snapshot->'requestRegionCodes',
      '[]'::jsonb
    )) = 1;

  if eligible and catalog is not null then
    select exists (
      select 1 from jsonb_array_elements(coalesce(catalog->'documents', '[]'::jsonb)) as d(val)
      where d.val->>'status' = 'accepted' and d.val->>'originCheck' = 'confirmed'
    ) into v_has_accepted_doc;

    select exists (
      select 1 from jsonb_array_elements(coalesce(catalog->'documents', '[]'::jsonb)) as d(val)
      where (d.val->>'status' <> 'accepted' or d.val->>'originCheck' <> 'confirmed')
        and not (
          v_has_accepted_doc
          and d.val->>'status' = 'held'
          and d.val->>'originCheck' = 'confirmed'
          and coalesce(d.val->'reasons', '[]'::jsonb) <> '[]'::jsonb
          and coalesce(d.val->'reasons', '[]'::jsonb) <@ '["upload_duplicates_official","superseded_by_full_replacement"]'::jsonb
        )
    ) into v_has_doc_problem;

    if has_comp then
      -- 전용 평형을 확인하지 못한 현행 결과에도 target.areaClass 키가 있다.
      -- 기준·평형 키가 모두 없는 저장 결과는 기존 공급면적 기준을 따른다.
      v_uses_supply_area := case comp_row.result#>>'{conditions,area,basis}'
        when 'exclusive_area_class' then false
        when 'supply' then true
        else not coalesce((comp_row.result->'target') ? 'areaClass', false)
      end;
      v_supply_unverified := v_uses_supply_area
        and coalesce(comp_row.result#>>'{target,supplyArea,status}', 'unverified') <> 'confirmed';
      -- 호실을 고른 분석은 그 호실의 가격만 본다. 호실 미선택이면 보류된 호실도 보완 대상이다.
      v_price_unverified := coalesce(comp_row.result#>>'{noticePrice,status}', 'unverified') <> 'confirmed'
        or (coalesce(comp_row.result#>>'{noticePrice,scope}', '') <> 'selected_room'
          and jsonb_array_length(coalesce(nullif(comp_row.result#>'{noticePrice,heldRooms}', 'null'::jsonb), '[]'::jsonb)) > 0);
    end if;

    select coalesce(jsonb_agg(sc.val), '[]'::jsonb) into scoped_schedules
    from private.analysis_funding_schedule_snapshots f
    cross join lateral jsonb_array_elements(f.schedules) as sc(val)
    where f.snapshot_id = snap_row.id
      and sc.val->>'modelNo' = v_model_no
      and private.notice_run_house_type(sc.val->>'houseType') = private.notice_run_house_type(v_house_type)
      and (v_room is null or sc.val->>'room' = v_room);

    -- 같은 모델·호실에서도 양수 금액인 가격 구성별 납부 일정이 필요하다.
    -- 명시적으로 보류된 일정은 아래에서 원래 사유를 표시한다.
    v_payment_missing := not exists (
      select 1 from jsonb_array_elements(scoped_schedules) as sc(val)
      where sc.val->>'item' = 'sale_price'
    ) or exists (
      select r.val->>'room', item.key
      from jsonb_array_elements(coalesce(nullif(comp_row.result#>'{noticePrice,confirmedRooms}', 'null'::jsonb), '[]'::jsonb)) as r(val)
      cross join lateral (values
        ('sale_price', r.val->>'salePriceWon'),
        ('required_options', r.val->>'requiredOptionsWon')
      ) as item(key, won)
      where (v_room is null or r.val->>'room' = v_room)
        and item.won ~ '\A[1-9][0-9]{0,19}\Z'
      except
      select sc.val->>'room', sc.val->>'item'
      from jsonb_array_elements(scoped_schedules) as sc(val)
    );

    select array(
      select distinct r.code collate "C"
      from (
        select i.val->>'code' as code
          from jsonb_array_elements(coalesce(catalog->'issues', '[]'::jsonb)) as i(val)
          where jsonb_typeof(i.val->'code') = 'string'
            and (i.val->>'modelNo' is null or i.val->>'modelNo' = v_model_no)
            and (v_room is null or i.val->>'room' is null or i.val->>'room' = v_room)
            and (v_uses_supply_area or (
              i.val->>'item' is distinct from 'supply_area'
              and i.val->>'code' !~ '^(target_supply_area_|supply_area_|contract_area_|area_unit_|area_unreadable$)'
            ))
        union all
        select r_elem.val #>> '{}' as code
          from jsonb_array_elements(coalesce(catalog->'documents', '[]'::jsonb)) as d(val)
          cross join lateral jsonb_array_elements(coalesce(d.val->'reasons', '[]'::jsonb)) as r_elem(val)
          where (d.val->>'status' <> 'accepted' or d.val->>'originCheck' <> 'confirmed')
            and jsonb_typeof(r_elem.val) = 'string'
            and not (
              v_has_accepted_doc
              and d.val->>'status' = 'held'
              and d.val->>'originCheck' = 'confirmed'
              and (r_elem.val #>> '{}') in ('upload_duplicates_official', 'superseded_by_full_replacement')
            )
        union all
        select h.val->>'reasonCode' as code
          from jsonb_array_elements(coalesce(case when has_comp then comp_row.result->'holds' end, '[]'::jsonb)) as h(val)
          where v_price_unverified and (v_room is null or h.val->>'room' is null or h.val->>'room' = v_room)
            and h.val->>'reasonCode' in (
              'no_confirmed_room_subtotal', 'notice_room_price_unverified',
              'sale_price_unverified', 'required_options_unverified', 'subtotal_documents_differ',
              'document_origin_unverified', 'document_origin_conflict', 'room_subtotal_unverified'
            )
        union all
        select r_elem.val #>> '{}' as code
          from jsonb_array_elements(coalesce(nullif(comp_row.result#>'{noticePrice,reasons}', 'null'::jsonb), '[]'::jsonb)) as r_elem(val)
          where v_price_unverified and jsonb_typeof(r_elem.val) = 'string'
        union all
        select r_elem.val #>> '{}' as code
          from jsonb_array_elements(coalesce(nullif(comp_row.result#>'{noticePrice,heldRooms}', 'null'::jsonb), '[]'::jsonb)) as r(val)
          cross join lateral jsonb_array_elements(coalesce(r.val->'reasons', '[]'::jsonb)) as r_elem(val)
          where v_price_unverified and (v_room is null or r.val->>'room' = v_room)
            and jsonb_typeof(r_elem.val) = 'string'
        union all
        select r_elem.val #>> '{}' as code
          from jsonb_array_elements(scoped_schedules) as sc(val)
          cross join lateral jsonb_array_elements(coalesce(sc.val->'reasons', '[]'::jsonb)) as r_elem(val)
          where sc.val->>'status' in ('unverified', 'conflict') and jsonb_typeof(r_elem.val) = 'string'
        union all
        select 'target_supply_area_unverified'::text where v_supply_unverified
        union all
        select 'room_subtotal_unverified'::text where v_price_unverified
        union all
        select 'official_document_missing'::text where not v_has_accepted_doc
        union all
        select 'payment_schedule_missing'::text where v_payment_missing
      ) as r
      where r.code ~ '\A[a-zA-Z0-9_.:-]{1,120}\Z'
      order by 1
    ) into reason_codes;

    needs_supplement := (not v_has_accepted_doc)
      or v_has_doc_problem
      or v_supply_unverified
      or v_price_unverified
      or v_payment_missing
      or cardinality(reason_codes) > 0;
  end if;

  select coalesce(
    (
      select jsonb_agg(
        jsonb_build_object(
          'runId', r.id,
          'baseRunId', u.base_run_id,
          'uploadId', u.upload_id,
          'status', r.status,
          'submittedAt', r.submitted_at,
          'finishedAt', r.finished_at,
          'snapshotId', r.snapshot_id,
          'errorCode', r.error_code
        )
        order by r.submitted_at desc, r.id desc
      )
      from (
        select u.run_id, u.base_run_id, u.upload_id, r.id, r.status, r.submitted_at, r.finished_at, r.snapshot_id, r.error_code
        from private.upload_supplement_runs u
        join private.analysis_runs r on r.id = u.run_id
        where (u.user_id, u.analysis_id) = (owner_id, p_analysis_id)
        order by r.submitted_at desc, r.id desc
        limit 10
      ) as sub(run_id, base_run_id, upload_id, id, status, submitted_at, finished_at, snapshot_id, error_code)
      cross join lateral (select sub.id, sub.status, sub.submitted_at, sub.finished_at, sub.snapshot_id, sub.error_code) as r
      cross join lateral (select sub.base_run_id, sub.upload_id) as u
    ),
    '[]'::jsonb
  ) into recent_supplements;

  return jsonb_build_object(
    'contractVersion', 'upload-supplement-context/v1',
    'analysisId', p_analysis_id,
    'runId', p_run_id,
    'runStatus', run_row.status,
    'snapshotId', run_row.snapshot_id,
    'eligible', eligible,
    'needsSupplement', needs_supplement,
    'target', jsonb_build_object(
      'title', v_title,
      'noticeSource', v_notice_source,
      'houseManageNo', v_house_manage_no,
      'noticeNo', v_notice_no,
      'edition', v_edition,
      'modelNo', v_model_no,
      'houseType', v_house_type,
      'room', v_room
    ),
    'reasonCodes', to_jsonb(reason_codes),
    'documents', case when catalog is null then '[]'::jsonb
      else private.upload_supplement_documents_summary(catalog) end,
    'issues', case when catalog is null then '[]'::jsonb
      else private.upload_supplement_issues_summary(catalog) end,
    'currentSupplement', case when has_usr then jsonb_build_object(
      'uploadId', usr_row.upload_id,
      'baseRunId', usr_row.base_run_id
    ) else null end,
    'recentSupplements', recent_supplements,
    'uploadRules', jsonb_build_object(
      'bucket', 'analysis-uploads',
      'accept', 'application/pdf',
      'maxBytes', 52428800,
      'sameNoticeRequired', true
    )
  );
end;
$$;
