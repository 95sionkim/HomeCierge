-- Q-53 · Q-54: 희망 면적(공유 프로필·채팅 탐색 제안)을 주거전용면적 평형(정수부 ㎡형) 기준으로 전환하고,
-- 새 분석·기존 자동 제목을 단지명으로 갱신하며, 공고 목록·탐색의 주소 기반 지역 표시(addressRegion)와
-- 최근 분석 보조 줄(평형·주택형)을 지원한다.

-- 1. 공유 탐색 프로필 검증·출력·패치 정규화 (전용 평형 기준, 이전 공급면적 저장값 읽기·해제 호환)
-- 직전 정의: supabase/migrations/20261111041123_foundation.sql
create or replace function private.valid_search_conditions(value jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare item text;
begin
  if jsonb_typeof(value) <> 'object' or
     value - array['region_codes','budget_max_won','exclusive_area_class_min','exclusive_area_class_max',
       'supply_area_min_m2','supply_area_max_m2','move_in_start_month','move_in_end_month'] <> '{}'::jsonb then
    return false;
  end if;
  if value ? 'region_codes' then
    if jsonb_typeof(value->'region_codes') <> 'array' then return false; end if;
    if exists (select 1 from jsonb_array_elements(value->'region_codes') code
      where jsonb_typeof(code) <> 'string' or code #>> '{}' !~ '^[0-9]{5}$') then return false; end if;
  end if;
  -- 원 단위 금액은 JSON에서 십진 문자열로 보존한다.
  if value ? 'budget_max_won' and (jsonb_typeof(value->'budget_max_won') <> 'string'
      or value->>'budget_max_won' !~ '^(0|[1-9][0-9]*)$') then return false; end if;
  foreach item in array array['exclusive_area_class_min','exclusive_area_class_max'] loop
    if value ? item and (jsonb_typeof(value->item) <> 'number'
        or value->>item !~ '^[1-9][0-9]{0,2}$') then return false; end if;
  end loop;
  if value ? 'exclusive_area_class_min' and value ? 'exclusive_area_class_max'
      and (value->>'exclusive_area_class_min')::integer > (value->>'exclusive_area_class_max')::integer then return false; end if;
  foreach item in array array['supply_area_min_m2','supply_area_max_m2'] loop
    if value ? item and (jsonb_typeof(value->item) <> 'number'
        or (value->>item)::numeric <= 0) then return false; end if;
  end loop;
  if value ? 'supply_area_min_m2' and value ? 'supply_area_max_m2'
      and (value->>'supply_area_min_m2')::numeric > (value->>'supply_area_max_m2')::numeric then return false; end if;
  foreach item in array array['move_in_start_month','move_in_end_month'] loop
    if value ? item and (jsonb_typeof(value->item) <> 'string'
        or value->>item !~ '^[0-9]{4}-(0[1-9]|1[0-2])$') then return false; end if;
  end loop;
  if value ? 'move_in_start_month' and value ? 'move_in_end_month'
      and value->>'move_in_start_month' > value->>'move_in_end_month' then return false; end if;
  return true;
exception when invalid_text_representation or numeric_value_out_of_range then return false;
end;
$$;

-- private.search_profile_proposals의 키 허용 제약에 exclusive_area_class_min·exclusive_area_class_max를 추가한다.
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'private.search_profile_proposals'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%supply_area_min_m2%'
  loop
    execute format('alter table private.search_profile_proposals drop constraint %I', c.conname);
  end loop;
end;
$$;

alter table private.search_profile_proposals
  add constraint search_profile_proposals_values_check check (
    jsonb_typeof(previous_values) = 'object'
    and jsonb_typeof(patch_values) = 'object'
    and patch_values <> '{}'::jsonb
    and previous_values - array[
      'region_codes','budget_max_won','exclusive_area_class_min','exclusive_area_class_max',
      'supply_area_min_m2','supply_area_max_m2','move_in_start_month','move_in_end_month'
    ] = '{}'::jsonb
    and patch_values - array[
      'region_codes','budget_max_won','exclusive_area_class_min','exclusive_area_class_max',
      'supply_area_min_m2','supply_area_max_m2','move_in_start_month','move_in_end_month'
    ] = '{}'::jsonb
  );

-- 직전 정의: supabase/migrations/20261123133946_shared_search_profile.sql
create or replace function private.format_search_conditions(p_value jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case
    when p_value is null or jsonb_typeof(p_value) <> 'object' then '{}'::jsonb
    else
      (case when p_value ? 'region_codes'
        then jsonb_build_object('region_codes', p_value->'region_codes') else '{}'::jsonb end)
      || (case when p_value ? 'budget_max_won'
        then jsonb_build_object('budget_max_won', p_value->'budget_max_won') else '{}'::jsonb end)
      || (case when p_value ? 'exclusive_area_class_min'
        then jsonb_build_object('exclusive_area_class_min', to_jsonb((p_value->>'exclusive_area_class_min')::integer))
        else '{}'::jsonb end)
      || (case when p_value ? 'exclusive_area_class_max'
        then jsonb_build_object('exclusive_area_class_max', to_jsonb((p_value->>'exclusive_area_class_max')::integer))
        else '{}'::jsonb end)
      || (case when p_value ? 'supply_area_min_m2'
        then jsonb_build_object('supply_area_min_m2', to_jsonb(private.format_search_area(p_value->'supply_area_min_m2')))
        else '{}'::jsonb end)
      || (case when p_value ? 'supply_area_max_m2'
        then jsonb_build_object('supply_area_max_m2', to_jsonb(private.format_search_area(p_value->'supply_area_max_m2')))
        else '{}'::jsonb end)
      || (case when p_value ? 'move_in_start_month'
        then jsonb_build_object('move_in_start_month', p_value->'move_in_start_month') else '{}'::jsonb end)
      || (case when p_value ? 'move_in_end_month'
        then jsonb_build_object('move_in_end_month', p_value->'move_in_end_month') else '{}'::jsonb end)
  end;
$$;

-- 직전 정의: supabase/migrations/20261123133946_shared_search_profile.sql
-- 새 저장은 전용 평형(exclusive_area_class_min·exclusive_area_class_max 정수 1..999)만 받는다.
-- 이전 공급면적 키(supply_area_min_m2·supply_area_max_m2)는 null 해제만 허용하고 새 값 저장은 거부한다.
create or replace function private.normalize_search_profile_patch(p_patch jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  allowed_keys constant text[] := array[
    'region_codes','budget_max_won','exclusive_area_class_min','exclusive_area_class_max',
    'supply_area_min_m2','supply_area_max_m2','move_in_start_month','move_in_end_month'
  ];
  normalized jsonb := '{}'::jsonb;
  raw_regions jsonb;
  sorted_regions jsonb;
  raw_budget jsonb;
  raw_min jsonb;
  raw_max jsonb;
  min_class integer;
  max_class integer;
  raw_start jsonb;
  raw_end jsonb;
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object'
    or p_patch = '{}'::jsonb
    or p_patch - allowed_keys <> '{}'::jsonb then
    raise exception 'invalid_search_profile_patch' using errcode = '22023';
  end if;

  if (p_patch ? 'exclusive_area_class_min') <> (p_patch ? 'exclusive_area_class_max')
    or (p_patch ? 'supply_area_min_m2') <> (p_patch ? 'supply_area_max_m2')
    or (p_patch ? 'move_in_start_month') <> (p_patch ? 'move_in_end_month') then
    raise exception 'invalid_search_profile_patch' using errcode = '22023';
  end if;

  if p_patch ? 'region_codes' then
    raw_regions := p_patch->'region_codes';
    if raw_regions = 'null'::jsonb then
      normalized := normalized || '{"region_codes": null}'::jsonb;
    else
      if jsonb_typeof(raw_regions) <> 'array'
        or jsonb_array_length(raw_regions) not between 1 and 50
        or exists (
          select 1 from jsonb_array_elements(raw_regions) as r(value)
          where jsonb_typeof(r.value) <> 'string' or r.value #>> '{}' !~ '\A[0-9]{5}\Z'
        )
        or (select count(distinct value) from jsonb_array_elements_text(raw_regions)) <> jsonb_array_length(raw_regions) then
        raise exception 'invalid_search_profile_patch' using errcode = '22023';
      end if;
      select jsonb_agg(code order by code collate "C") into sorted_regions
        from jsonb_array_elements_text(raw_regions) as r(code);
      normalized := normalized || jsonb_build_object('region_codes', sorted_regions);
    end if;
  end if;

  if p_patch ? 'budget_max_won' then
    raw_budget := p_patch->'budget_max_won';
    if raw_budget = 'null'::jsonb then
      normalized := normalized || '{"budget_max_won": null}'::jsonb;
    else
      if jsonb_typeof(raw_budget) <> 'string'
        or raw_budget #>> '{}' !~ '\A(0|[1-9][0-9]{0,19})\Z' then
        raise exception 'invalid_search_profile_patch' using errcode = '22023';
      end if;
      normalized := normalized || jsonb_build_object('budget_max_won', raw_budget);
    end if;
  end if;

  if p_patch ? 'exclusive_area_class_min' then
    raw_min := p_patch->'exclusive_area_class_min';
    raw_max := p_patch->'exclusive_area_class_max';
    if raw_min = 'null'::jsonb and raw_max = 'null'::jsonb then
      normalized := normalized || '{"exclusive_area_class_min": null, "exclusive_area_class_max": null}'::jsonb;
    elsif private.ingestion_v0_count(raw_min, 1, 999)
      and private.ingestion_v0_count(raw_max, 1, 999) then
      min_class := (raw_min #>> '{}')::integer;
      max_class := (raw_max #>> '{}')::integer;
      if min_class > max_class then
        raise exception 'invalid_search_profile_patch' using errcode = '22023';
      end if;
      normalized := normalized || jsonb_build_object(
        'exclusive_area_class_min', to_jsonb(min_class),
        'exclusive_area_class_max', to_jsonb(max_class)
      );
    else
      raise exception 'invalid_search_profile_patch' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'supply_area_min_m2' then
    raw_min := p_patch->'supply_area_min_m2';
    raw_max := p_patch->'supply_area_max_m2';
    if raw_min = 'null'::jsonb and raw_max = 'null'::jsonb then
      normalized := normalized || '{"supply_area_min_m2": null, "supply_area_max_m2": null}'::jsonb;
    else
      -- Q-53: 이전 공급면적 기준의 새 저장은 거부하고 해제(null)만 허용한다.
      raise exception 'invalid_search_profile_patch' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'move_in_start_month' then
    raw_start := p_patch->'move_in_start_month';
    raw_end := p_patch->'move_in_end_month';
    if raw_start = 'null'::jsonb and raw_end = 'null'::jsonb then
      normalized := normalized || '{"move_in_start_month": null, "move_in_end_month": null}'::jsonb;
    elsif jsonb_typeof(raw_start) = 'string' and jsonb_typeof(raw_end) = 'string'
      and (raw_start #>> '{}') ~ '\A[0-9]{4}-(0[1-9]|1[0-2])\Z'
      and (raw_end #>> '{}') ~ '\A[0-9]{4}-(0[1-9]|1[0-2])\Z'
      and left(raw_start #>> '{}', 4) <> '0000'
      and left(raw_end #>> '{}', 4) <> '0000'
      and (raw_start #>> '{}') collate "C" <= (raw_end #>> '{}') collate "C" then
      normalized := normalized || jsonb_build_object(
        'move_in_start_month', raw_start,
        'move_in_end_month', raw_end
      );
    else
      raise exception 'invalid_search_profile_patch' using errcode = '22023';
    end if;
  end if;

  return normalized;
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception 'invalid_search_profile_patch' using errcode = '22023';
end;
$$;

-- 직전 정의: supabase/migrations/20261123133946_shared_search_profile.sql
create or replace function private.propose_search_profile_change(
  p_request_id uuid,
  p_base_revision bigint,
  p_patch jsonb,
  p_reason text,
  p_analysis_id uuid default null,
  p_run_id uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  normalized_reason text;
  normalized_patch jsonb;
  request_digest bytea;
  origin_run record;
  profile public.user_profiles%rowtype;
  current_revision bigint;
  current_conditions jsonb;
  existing record;
  next_conditions jsonb;
  previous_values jsonb := '{}'::jsonb;
  patch_values jsonb := '{}'::jsonb;
  had_key boolean;
  old_region_set jsonb;
  key_name text;
  old_class integer;
  new_class integer;
  new_change_id uuid;
begin
  perform private.require_notice_run_user(owner_id);
  if p_request_id is null or p_base_revision is null or p_base_revision < 0 then
    raise exception 'invalid_search_profile_request' using errcode = '22023';
  end if;
  if (p_analysis_id is null) <> (p_run_id is null) then
    raise exception 'invalid_search_profile_origin' using errcode = '22023';
  end if;

  normalized_reason := private.normalize_search_profile_reason(p_reason);
  normalized_patch := private.normalize_search_profile_patch(p_patch);
  request_digest := sha256(convert_to(normalized_patch::text, 'UTF8'));

  if p_analysis_id is not null then
    select r.id, c.run_id as result_run_id into origin_run
    from private.analysis_runs r
    left join private.comparison_results c on c.run_id = r.id and r.status = 'finished'
    where (r.id, r.analysis_id, r.user_id) = (p_run_id, p_analysis_id, owner_id)
    for key share of r;
    if not found then
      raise exception 'search_profile_origin_not_found' using errcode = 'PT404';
    end if;
    if origin_run.result_run_id is null then
      raise exception 'search_profile_origin_not_ready' using errcode = 'PT409';
    end if;
  end if;

  -- 계정 단위로 제안·결정을 직렬화해 동시 멱등 재시도와 동시 승인을 보호한다.
  perform pg_advisory_xact_lock(hashtextextended('homecierge:search-profile:' || owner_id::text, 0));
  select * into profile from public.user_profiles p where p.user_id = owner_id for update;
  current_revision := coalesce(profile.revision, 0);
  current_conditions := coalesce(profile.search_conditions, '{}'::jsonb);

  -- 버전·지역 사전 재검사보다 먼저 같은 요청 ID의 멱등 재전송을 복원한다.
  select pr.base_revision, pr.reason, sp.request_patch_digest, sp.analysis_id, sp.run_id
    into existing
    from private.search_profile_proposals sp
    join public.profile_change_requests pr on (pr.id, pr.user_id) = (sp.change_id, sp.user_id)
    where sp.user_id = owner_id and sp.request_id = p_request_id;
  if found then
    if (existing.base_revision, existing.request_patch_digest, existing.reason, existing.analysis_id, existing.run_id)
       is distinct from (p_base_revision, request_digest, normalized_reason, p_analysis_id, p_run_id) then
      raise exception 'search_profile_request_conflict' using errcode = 'PT409';
    end if;
    return private.search_profile_payload(owner_id, null);
  end if;

  if p_base_revision <> current_revision then
    raise exception 'search_profile_revision_conflict' using errcode = 'PT409';
  end if;

  next_conditions := current_conditions;

  if normalized_patch ? 'region_codes' then
    had_key := current_conditions ? 'region_codes';
    if normalized_patch->'region_codes' = 'null'::jsonb then
      if had_key then
        previous_values := previous_values || jsonb_build_object('region_codes', current_conditions->'region_codes');
        patch_values := patch_values || '{"region_codes": null}'::jsonb;
        next_conditions := next_conditions - 'region_codes';
      end if;
    else
      if had_key then
        select coalesce(jsonb_agg(code order by code collate "C"), '[]'::jsonb) into old_region_set
          from (
            select distinct elem as code
            from jsonb_array_elements_text(current_conditions->'region_codes') as r(elem)
          ) as distinct_old;
        if old_region_set is distinct from normalized_patch->'region_codes' then
          previous_values := previous_values || jsonb_build_object('region_codes', current_conditions->'region_codes');
          patch_values := patch_values || jsonb_build_object('region_codes', normalized_patch->'region_codes');
          next_conditions := jsonb_set(next_conditions, array['region_codes'], normalized_patch->'region_codes', true);
        end if;
      else
        previous_values := previous_values || '{"region_codes": null}'::jsonb;
        patch_values := patch_values || jsonb_build_object('region_codes', normalized_patch->'region_codes');
        next_conditions := jsonb_set(next_conditions, array['region_codes'], normalized_patch->'region_codes', true);
      end if;
    end if;
  end if;

  if normalized_patch ? 'budget_max_won' then
    had_key := current_conditions ? 'budget_max_won';
    if normalized_patch->'budget_max_won' = 'null'::jsonb then
      if had_key then
        previous_values := previous_values || jsonb_build_object('budget_max_won', current_conditions->'budget_max_won');
        patch_values := patch_values || '{"budget_max_won": null}'::jsonb;
        next_conditions := next_conditions - 'budget_max_won';
      end if;
    elsif not had_key or (current_conditions->>'budget_max_won') is distinct from (normalized_patch->>'budget_max_won') then
      previous_values := previous_values || jsonb_build_object(
        'budget_max_won',
        case when had_key then current_conditions->'budget_max_won' else 'null'::jsonb end
      );
      patch_values := patch_values || jsonb_build_object('budget_max_won', normalized_patch->'budget_max_won');
      next_conditions := jsonb_set(next_conditions, array['budget_max_won'], normalized_patch->'budget_max_won', true);
    end if;
  end if;

  foreach key_name in array array['exclusive_area_class_min','exclusive_area_class_max'] loop
    if normalized_patch ? key_name then
      had_key := current_conditions ? key_name;
      if normalized_patch->key_name = 'null'::jsonb then
        if had_key then
          previous_values := previous_values || jsonb_build_object(
            key_name, to_jsonb((current_conditions->>key_name)::integer)
          );
          patch_values := patch_values || jsonb_build_object(key_name, 'null'::jsonb);
          next_conditions := next_conditions - key_name;
        end if;
      else
        new_class := (normalized_patch->>key_name)::integer;
        old_class := case when had_key then (current_conditions->>key_name)::integer else null end;
        if not had_key or old_class is distinct from new_class then
          previous_values := previous_values || jsonb_build_object(
            key_name,
            case when had_key then to_jsonb(old_class) else 'null'::jsonb end
          );
          patch_values := patch_values || jsonb_build_object(key_name, to_jsonb(new_class));
          next_conditions := jsonb_set(next_conditions, array[key_name], to_jsonb(new_class), true);
        end if;
      end if;
    end if;
  end loop;

  -- 새 전용 평형을 설정하거나 이전 공급면적 해제를 요청하면 기존 공급면적 키를 함께 비운다.
  foreach key_name in array array['supply_area_min_m2','supply_area_max_m2'] loop
    if (normalized_patch ? key_name and normalized_patch->key_name = 'null'::jsonb)
      or (normalized_patch ? 'exclusive_area_class_min' and normalized_patch->'exclusive_area_class_min' <> 'null'::jsonb) then
      if current_conditions ? key_name then
        previous_values := previous_values || jsonb_build_object(
          key_name, to_jsonb(private.format_search_area(current_conditions->key_name))
        );
        patch_values := patch_values || jsonb_build_object(key_name, 'null'::jsonb);
        next_conditions := next_conditions - key_name;
      end if;
    end if;
  end loop;

  foreach key_name in array array['move_in_start_month','move_in_end_month'] loop
    if normalized_patch ? key_name then
      had_key := current_conditions ? key_name;
      if normalized_patch->key_name = 'null'::jsonb then
        if had_key then
          previous_values := previous_values || jsonb_build_object(key_name, current_conditions->key_name);
          patch_values := patch_values || jsonb_build_object(key_name, 'null'::jsonb);
          next_conditions := next_conditions - key_name;
        end if;
      elsif not had_key or (current_conditions->>key_name) is distinct from (normalized_patch->>key_name) then
        previous_values := previous_values || jsonb_build_object(
          key_name,
          case when had_key then current_conditions->key_name else 'null'::jsonb end
        );
        patch_values := patch_values || jsonb_build_object(key_name, normalized_patch->key_name);
        next_conditions := jsonb_set(next_conditions, array[key_name], normalized_patch->key_name, true);
      end if;
    end if;
  end loop;

  if patch_values = '{}'::jsonb then
    raise exception 'search_profile_unchanged' using errcode = '22023';
  end if;
  if not private.valid_search_conditions(next_conditions) then
    raise exception 'invalid_search_profile_patch' using errcode = '22023';
  end if;

  if patch_values ? 'region_codes' and patch_values->'region_codes' <> 'null'::jsonb then
    perform private.require_search_profile_regions(patch_values->'region_codes');
  end if;

  if profile.user_id is null then
    insert into public.user_profiles(user_id) values (owner_id) on conflict (user_id) do nothing;
    select * into strict profile from public.user_profiles p where p.user_id = owner_id for update;
    if profile.revision <> p_base_revision then
      raise exception 'search_profile_revision_conflict' using errcode = 'PT409';
    end if;
  end if;

  insert into public.profile_change_requests(user_id, base_revision, proposed_changes, reason, created_at)
  values (
    owner_id,
    p_base_revision,
    jsonb_build_object('search_conditions', next_conditions),
    normalized_reason,
    clock_timestamp()
  )
  returning id into new_change_id;

  insert into private.search_profile_proposals(
    change_id, user_id, request_id, previous_values, patch_values, request_patch_digest, analysis_id, run_id
  ) values (
    new_change_id, owner_id, p_request_id, previous_values, patch_values, request_digest, p_analysis_id, p_run_id
  );

  return private.search_profile_payload(owner_id, null);
end;
$$;

-- 직전 정의: supabase/migrations/20261126160000_chat_agent_replies.sql
create or replace function private.create_chat_profile_proposal(
  p_owner_id uuid,
  p_patch jsonb,
  p_reason text
) returns uuid language plpgsql set search_path = '' as $$
declare
  normalized_reason text;
  normalized_patch jsonb;
  request_digest bytea;
  profile public.user_profiles%rowtype;
  current_revision bigint;
  current_conditions jsonb;
  next_conditions jsonb;
  previous_values jsonb := '{}'::jsonb;
  patch_values jsonb := '{}'::jsonb;
  had_key boolean;
  old_region_set jsonb;
  key_name text;
  old_class integer;
  new_class integer;
  new_change_id uuid;
  new_request_id uuid := gen_random_uuid();
begin
  if p_owner_id is null
    or exists (select 1 from private.account_deletion_fences f where f.user_id = p_owner_id)
    or not exists (
      select 1 from auth.users u
      where u.id = p_owner_id
        and u.confirmed_at is not null
        and u.is_anonymous is false
        and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= statement_timestamp())
    ) then
    raise exception 'chat_agent_reply_not_found' using errcode = 'PT404';
  end if;

  normalized_reason := private.normalize_search_profile_reason(p_reason);
  normalized_patch := private.normalize_search_profile_patch(p_patch);
  request_digest := sha256(convert_to(normalized_patch::text, 'UTF8'));

  perform pg_advisory_xact_lock(hashtextextended('homecierge:search-profile:' || p_owner_id::text, 0));
  select * into profile from public.user_profiles p where p.user_id = p_owner_id for update;
  current_revision := coalesce(profile.revision, 0);
  current_conditions := coalesce(profile.search_conditions, '{}'::jsonb);
  next_conditions := current_conditions;

  if normalized_patch ? 'region_codes' then
    had_key := current_conditions ? 'region_codes';
    if normalized_patch->'region_codes' = 'null'::jsonb then
      if had_key then
        previous_values := previous_values || jsonb_build_object('region_codes', current_conditions->'region_codes');
        patch_values := patch_values || '{"region_codes": null}'::jsonb;
        next_conditions := next_conditions - 'region_codes';
      end if;
    else
      if had_key then
        select coalesce(jsonb_agg(code order by code collate "C"), '[]'::jsonb) into old_region_set
          from (
            select distinct elem as code
            from jsonb_array_elements_text(current_conditions->'region_codes') as r(elem)
          ) as distinct_old;
        if old_region_set is distinct from normalized_patch->'region_codes' then
          previous_values := previous_values || jsonb_build_object('region_codes', current_conditions->'region_codes');
          patch_values := patch_values || jsonb_build_object('region_codes', normalized_patch->'region_codes');
          next_conditions := jsonb_set(next_conditions, array['region_codes'], normalized_patch->'region_codes', true);
        end if;
      else
        previous_values := previous_values || '{"region_codes": null}'::jsonb;
        patch_values := patch_values || jsonb_build_object('region_codes', normalized_patch->'region_codes');
        next_conditions := jsonb_set(next_conditions, array['region_codes'], normalized_patch->'region_codes', true);
      end if;
    end if;
  end if;

  if normalized_patch ? 'budget_max_won' then
    had_key := current_conditions ? 'budget_max_won';
    if normalized_patch->'budget_max_won' = 'null'::jsonb then
      if had_key then
        previous_values := previous_values || jsonb_build_object('budget_max_won', current_conditions->'budget_max_won');
        patch_values := patch_values || '{"budget_max_won": null}'::jsonb;
        next_conditions := next_conditions - 'budget_max_won';
      end if;
    elsif not had_key or (current_conditions->>'budget_max_won') is distinct from (normalized_patch->>'budget_max_won') then
      previous_values := previous_values || jsonb_build_object(
        'budget_max_won',
        case when had_key then current_conditions->'budget_max_won' else 'null'::jsonb end
      );
      patch_values := patch_values || jsonb_build_object('budget_max_won', normalized_patch->'budget_max_won');
      next_conditions := jsonb_set(next_conditions, array['budget_max_won'], normalized_patch->'budget_max_won', true);
    end if;
  end if;

  foreach key_name in array array['exclusive_area_class_min', 'exclusive_area_class_max'] loop
    if normalized_patch ? key_name then
      had_key := current_conditions ? key_name;
      if normalized_patch->key_name = 'null'::jsonb then
        if had_key then
          previous_values := previous_values || jsonb_build_object(
            key_name, to_jsonb((current_conditions->>key_name)::integer)
          );
          patch_values := patch_values || jsonb_build_object(key_name, 'null'::jsonb);
          next_conditions := next_conditions - key_name;
        end if;
      else
        new_class := (normalized_patch->>key_name)::integer;
        old_class := case when had_key then (current_conditions->>key_name)::integer else null end;
        if not had_key or old_class is distinct from new_class then
          previous_values := previous_values || jsonb_build_object(
            key_name,
            case when had_key then to_jsonb(old_class) else 'null'::jsonb end
          );
          patch_values := patch_values || jsonb_build_object(key_name, to_jsonb(new_class));
          next_conditions := jsonb_set(next_conditions, array[key_name], to_jsonb(new_class), true);
        end if;
      end if;
    end if;
  end loop;

  foreach key_name in array array['supply_area_min_m2', 'supply_area_max_m2'] loop
    if (normalized_patch ? key_name and normalized_patch->key_name = 'null'::jsonb)
      or (normalized_patch ? 'exclusive_area_class_min' and normalized_patch->'exclusive_area_class_min' <> 'null'::jsonb) then
      if current_conditions ? key_name then
        previous_values := previous_values || jsonb_build_object(
          key_name, to_jsonb(private.format_search_area(current_conditions->key_name))
        );
        patch_values := patch_values || jsonb_build_object(key_name, 'null'::jsonb);
        next_conditions := next_conditions - key_name;
      end if;
    end if;
  end loop;

  foreach key_name in array array['move_in_start_month', 'move_in_end_month'] loop
    if normalized_patch ? key_name then
      had_key := current_conditions ? key_name;
      if normalized_patch->key_name = 'null'::jsonb then
        if had_key then
          previous_values := previous_values || jsonb_build_object(key_name, current_conditions->key_name);
          patch_values := patch_values || jsonb_build_object(key_name, 'null'::jsonb);
          next_conditions := next_conditions - key_name;
        end if;
      elsif not had_key or (current_conditions->>key_name) is distinct from (normalized_patch->>key_name) then
        previous_values := previous_values || jsonb_build_object(
          key_name,
          case when had_key then current_conditions->key_name else 'null'::jsonb end
        );
        patch_values := patch_values || jsonb_build_object(key_name, normalized_patch->key_name);
        next_conditions := jsonb_set(next_conditions, array[key_name], normalized_patch->key_name, true);
      end if;
    end if;
  end loop;

  if patch_values = '{}'::jsonb then
    raise exception 'search_profile_unchanged' using errcode = '22023';
  end if;
  if not private.valid_search_conditions(next_conditions) then
    raise exception 'invalid_search_profile_patch' using errcode = '22023';
  end if;

  if patch_values ? 'region_codes' and patch_values->'region_codes' <> 'null'::jsonb then
    perform private.require_search_profile_regions(patch_values->'region_codes');
  end if;

  if profile.user_id is null then
    insert into public.user_profiles(user_id) values (p_owner_id) on conflict (user_id) do nothing;
    select * into strict profile from public.user_profiles p where p.user_id = p_owner_id for update;
    current_revision := profile.revision;
  end if;

  insert into public.profile_change_requests(user_id, base_revision, proposed_changes, reason, status, created_at)
  values (
    p_owner_id,
    current_revision,
    jsonb_build_object('search_conditions', next_conditions),
    normalized_reason,
    'pending',
    clock_timestamp()
  )
  returning id into new_change_id;

  insert into private.search_profile_proposals(
    change_id, user_id, request_id, previous_values, patch_values, request_patch_digest, analysis_id, run_id
  ) values (
    new_change_id, p_owner_id, new_request_id, previous_values, patch_values, request_digest, null, null
  );

  return new_request_id;
end;
$$;

-- 직전 정의: supabase/migrations/20261123133946_shared_search_profile.sql
-- Q-53: 이전 공급면적 기준으로 만든 대기 변경안이 공급면적 값을 새로 저장하는 경우 승인을 막는다.
-- 거절·취소와 공급면적 해제(null)·다른 항목만 바꾸는 변경안의 승인은 그대로 허용한다.
create or replace function private.decide_search_profile_change(p_change_id uuid, p_decision text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  target_status text;
  profile public.user_profiles%rowtype;
  proposal record;
begin
  perform private.require_notice_run_user(owner_id);
  if p_change_id is null or p_decision is null or p_decision not in ('approve','reject','cancel') then
    raise exception 'invalid_search_profile_decision' using errcode = '22023';
  end if;

  target_status := case p_decision
    when 'approve' then 'approved'
    when 'reject' then 'rejected'
    when 'cancel' then 'cancelled'
  end;

  perform pg_advisory_xact_lock(hashtextextended('homecierge:search-profile:' || owner_id::text, 0));
  select * into profile from public.user_profiles p where p.user_id = owner_id for update;

  select pr.id, pr.base_revision, pr.status, sp.patch_values
    into proposal
    from private.search_profile_proposals sp
    join public.profile_change_requests pr on (pr.id, pr.user_id) = (sp.change_id, sp.user_id)
    where sp.user_id = owner_id and sp.request_id = p_change_id
    for update of pr;
  if not found then
    raise exception 'search_profile_change_not_found' using errcode = 'PT404';
  end if;

  -- 같은 결정의 재전송·동시 호출은 멱등하게 현재 상태를 반환하고 다른 결정은 충돌로 거부한다.
  if proposal.status = target_status then
    return private.search_profile_payload(owner_id, null);
  end if;
  if proposal.status <> 'pending' then
    raise exception 'search_profile_decision_conflict' using errcode = 'PT409';
  end if;

  if p_decision = 'approve' then
    if exists (
      select 1 from jsonb_each(proposal.patch_values) as pv(key, value)
      where pv.key in ('supply_area_min_m2', 'supply_area_max_m2') and pv.value <> 'null'::jsonb
    ) then
      raise exception 'search_profile_area_basis_outdated' using errcode = '22023';
    end if;
    if profile.user_id is null or proposal.base_revision <> profile.revision then
      raise exception 'search_profile_revision_conflict' using errcode = 'PT409';
    end if;
    if proposal.patch_values ? 'region_codes' and proposal.patch_values->'region_codes' <> 'null'::jsonb then
      perform private.require_search_profile_regions(proposal.patch_values->'region_codes');
    end if;
  end if;

  perform private.decide_profile_change_core(proposal.id, target_status, true);
  return private.search_profile_payload(owner_id, null);
end;
$$;

-- 2. 채팅 탐색 조건(exclusiveArea: exclusive_area_class)·요약 검증(addressRegion)·요약 문구
-- 직전 정의: supabase/migrations/20261126160000_chat_agent_replies.sql
create or replace function private.normalize_chat_search_conditions(
  p_conditions jsonb,
  p_require_official_regions boolean default true
) returns jsonb language plpgsql set search_path = '' as $$
declare
  allowed_keys constant text[] := array['regionCodes', 'budgetMaxWon', 'exclusiveArea', 'moveIn', 'includeClosed'];
  raw_regions jsonb;
  sorted_regions jsonb;
  raw_budget jsonb;
  raw_closed jsonb;
  include_closed boolean := false;
  raw_area jsonb;
  min_class integer;
  max_class integer;
  raw_move jsonb;
  start_m text;
  end_m text;
  normalized jsonb;
begin
  if p_conditions is null or jsonb_typeof(p_conditions) <> 'object'
    or p_conditions - allowed_keys <> '{}'::jsonb
    or private.comparison_contains_raw_payload(p_conditions) then
    raise exception 'invalid_chat_search_conditions' using errcode = '22023';
  end if;

  if not (p_conditions ? 'regionCodes') or not (p_conditions ? 'budgetMaxWon') then
    raise exception 'invalid_chat_search_conditions' using errcode = '22023';
  end if;

  raw_regions := p_conditions->'regionCodes';
  if jsonb_typeof(raw_regions) <> 'array'
    or jsonb_array_length(raw_regions) not between 1 and 50
    or exists (
      select 1 from jsonb_array_elements(raw_regions) as r(val)
      where jsonb_typeof(r.val) <> 'string' or (r.val #>> '{}') !~ '\A[0-9]{5}\Z'
    )
    or (select count(distinct val) from jsonb_array_elements_text(raw_regions) as r(val)) <> jsonb_array_length(raw_regions) then
    raise exception 'invalid_chat_search_conditions' using errcode = '22023';
  end if;

  select jsonb_agg(code order by code collate "C") into sorted_regions
    from jsonb_array_elements_text(raw_regions) as r(code);

  if p_require_official_regions then
    perform private.require_search_profile_regions(sorted_regions);
  end if;

  raw_budget := p_conditions->'budgetMaxWon';
  if jsonb_typeof(raw_budget) <> 'string'
    or (raw_budget #>> '{}') !~ '\A(0|[1-9][0-9]{0,19})\Z' then
    raise exception 'invalid_chat_search_conditions' using errcode = '22023';
  end if;

  if p_conditions ? 'includeClosed' then
    raw_closed := p_conditions->'includeClosed';
    if jsonb_typeof(raw_closed) <> 'boolean' then
      raise exception 'invalid_chat_search_conditions' using errcode = '22023';
    end if;
    include_closed := (raw_closed = 'true'::jsonb);
  end if;

  normalized := jsonb_build_object(
    'regionCodes', sorted_regions,
    'budgetMaxWon', raw_budget,
    'includeClosed', include_closed
  );

  if p_conditions ? 'exclusiveArea' and p_conditions->'exclusiveArea' <> 'null'::jsonb then
    raw_area := p_conditions->'exclusiveArea';
    if jsonb_typeof(raw_area) <> 'object'
      or (select count(*) from jsonb_object_keys(raw_area)) <> 3
      or not (raw_area ? 'basis' and raw_area ? 'min' and raw_area ? 'max')
      or jsonb_typeof(raw_area->'basis') <> 'string'
      or raw_area->>'basis' is distinct from 'exclusive_area_class'
      or not private.ingestion_v0_count(raw_area->'min', 1, 999)
      or not private.ingestion_v0_count(raw_area->'max', 1, 999) then
      raise exception 'invalid_chat_search_conditions' using errcode = '22023';
    end if;
    min_class := (raw_area->>'min')::integer;
    max_class := (raw_area->>'max')::integer;
    if min_class > max_class then
      raise exception 'invalid_chat_search_conditions' using errcode = '22023';
    end if;
    normalized := normalized || jsonb_build_object(
      'exclusiveArea', jsonb_build_object(
        'basis', 'exclusive_area_class',
        'min', min_class,
        'max', max_class
      )
    );
  end if;

  if p_conditions ? 'moveIn' and p_conditions->'moveIn' <> 'null'::jsonb then
    raw_move := p_conditions->'moveIn';
    if jsonb_typeof(raw_move) <> 'object'
      or (select count(*) from jsonb_object_keys(raw_move)) <> 2
      or not (raw_move ? 'start' and raw_move ? 'end')
      or jsonb_typeof(raw_move->'start') <> 'string'
      or jsonb_typeof(raw_move->'end') <> 'string' then
      raise exception 'invalid_chat_search_conditions' using errcode = '22023';
    end if;
    start_m := raw_move->>'start';
    end_m := raw_move->>'end';
    if start_m !~ '\A[0-9]{4}-(0[1-9]|1[0-2])\Z'
      or end_m !~ '\A[0-9]{4}-(0[1-9]|1[0-2])\Z'
      or left(start_m, 4) = '0000'
      or left(end_m, 4) = '0000'
      or start_m collate "C" > end_m collate "C" then
      raise exception 'invalid_chat_search_conditions' using errcode = '22023';
    end if;
    normalized := normalized || jsonb_build_object(
      'moveIn', jsonb_build_object('start', start_m, 'end', end_m)
    );
  end if;

  return normalized;
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception 'invalid_chat_search_conditions' using errcode = '22023';
end;
$$;

-- 직전 정의: supabase/migrations/20261126160000_chat_agent_replies.sql
create or replace function private.validate_chat_search_result_summary(p_summary jsonb)
returns void language plpgsql immutable set search_path = '' as $$
declare
  required_keys constant text[] := array[
    'contractVersion', 'asOf', 'observedAt', 'publicationWindow', 'coverage',
    'zeroStatus', 'scopeIssues', 'counts', 'truncation', 'appliedConditions',
    'regionLabels', 'matched', 'needsReview'
  ];
  item_keys constant text[] := array[
    'houseManageNo', 'noticeNo', 'edition', 'title', 'kind', 'regionCode', 'regionName', 'addressRegion',
    'applicationStatus', 'modelsCount', 'matchedRoomsCount', 'needsReviewRoomsCount',
    'minSubtotalWon', 'maxSubtotalWon', 'reasonCodes'
  ];
  cnt_matched integer;
  cnt_review integer;
  cnt_excluded integer;
  zero_st text;
  cov_st text;
  group_name text;
  entry jsonb;
begin
  if p_summary is null or jsonb_typeof(p_summary) <> 'object'
    or octet_length(p_summary::text) > 65536
    or private.comparison_contains_raw_payload(p_summary)
    or not private.ingestion_v0_object(p_summary, required_keys) then
    raise exception 'invalid_chat_search_summary' using errcode = '22023';
  end if;

  if p_summary->>'contractVersion' is distinct from 'chat-search-summary/v1'
    or private.law_reference_iso_date(p_summary->>'asOf') is null
    or jsonb_typeof(p_summary->'observedAt') <> 'string'
    or private.notice_search_epoch(p_summary->>'observedAt') is null
    or not private.notice_search_period(p_summary->'publicationWindow', false) then
    raise exception 'invalid_chat_search_summary' using errcode = '22023';
  end if;

  if jsonb_typeof(p_summary->'coverage') <> 'object'
    or (p_summary#>>'{coverage,status}') not in ('complete', 'partial', 'unavailable')
    or jsonb_typeof(p_summary#>'{coverage,sources}') <> 'array' then
    raise exception 'invalid_chat_search_summary' using errcode = '22023';
  end if;
  cov_st := p_summary#>>'{coverage,status}';

  zero_st := p_summary->>'zeroStatus';
  if zero_st is null or zero_st not in ('not_zero', 'confirmed_zero', 'indeterminate') then
    raise exception 'invalid_chat_search_summary' using errcode = '22023';
  end if;

  if jsonb_typeof(p_summary->'scopeIssues') <> 'array'
    or jsonb_array_length(p_summary->'scopeIssues') > 20
    or exists (
      select 1 from jsonb_array_elements(p_summary->'scopeIssues') as si(val)
      where jsonb_typeof(si.val) <> 'string' or char_length(si.val #>> '{}') not between 1 and 80
    ) then
    raise exception 'invalid_chat_search_summary' using errcode = '22023';
  end if;

  if jsonb_typeof(p_summary->'counts') <> 'object'
    or not private.ingestion_v0_object(p_summary->'counts', array['matched', 'needsReview', 'excluded'])
    or not private.ingestion_v0_count(p_summary#>'{counts,matched}', 0, 10000)
    or not private.ingestion_v0_count(p_summary#>'{counts,needsReview}', 0, 10000)
    or not private.ingestion_v0_count(p_summary#>'{counts,excluded}', 0, 10000) then
    raise exception 'invalid_chat_search_summary' using errcode = '22023';
  end if;
  cnt_matched := (p_summary#>>'{counts,matched}')::integer;
  cnt_review := (p_summary#>>'{counts,needsReview}')::integer;
  cnt_excluded := (p_summary#>>'{counts,excluded}')::integer;

  if (cnt_matched > 0 and zero_st <> 'not_zero')
    or (cnt_matched = 0 and zero_st = 'not_zero')
    or (zero_st = 'confirmed_zero' and (cnt_review > 0 or cov_st <> 'complete' or jsonb_array_length(p_summary->'scopeIssues') > 0)) then
    raise exception 'invalid_chat_search_summary' using errcode = '22023';
  end if;

  if jsonb_typeof(p_summary->'truncation') <> 'object'
    or not private.ingestion_v0_object(p_summary->'truncation', array['truncated', 'matchedOmitted', 'needsReviewOmitted'])
    or jsonb_typeof(p_summary#>'{truncation,truncated}') <> 'boolean'
    or not private.ingestion_v0_count(p_summary#>'{truncation,matchedOmitted}', 0, 10000)
    or not private.ingestion_v0_count(p_summary#>'{truncation,needsReviewOmitted}', 0, 10000) then
    raise exception 'invalid_chat_search_summary' using errcode = '22023';
  end if;

  if jsonb_typeof(p_summary->'appliedConditions') <> 'object' then
    raise exception 'invalid_chat_search_summary' using errcode = '22023';
  end if;

  if jsonb_typeof(p_summary->'regionLabels') <> 'object'
    or exists (
      select 1 from jsonb_each(p_summary->'regionLabels') as rl(code, label)
      where rl.code !~ '\A[0-9]{5}\Z' or not private.notice_search_label(rl.label, 120)
    ) then
    raise exception 'invalid_chat_search_summary' using errcode = '22023';
  end if;

  foreach group_name in array array['matched', 'needsReview'] loop
    if jsonb_typeof(p_summary->group_name) <> 'array'
      or jsonb_array_length(p_summary->group_name) > 10 then
      raise exception 'invalid_chat_search_summary' using errcode = '22023';
    end if;
    for entry in select value from jsonb_array_elements(p_summary->group_name) loop
      if not coalesce(
        private.ingestion_v0_object(entry, item_keys)
        and jsonb_typeof(entry->'houseManageNo') = 'string' and (entry->>'houseManageNo') ~ '\A[0-9]{10}\Z'
        and jsonb_typeof(entry->'noticeNo') = 'string' and (entry->>'noticeNo') ~ '\A[0-9]{10}\Z'
        and jsonb_typeof(entry->'edition') = 'string' and (entry->>'edition') ~ '\A[0-9a-zA-Z][0-9a-zA-Z._-]{0,63}\Z'
        and (entry->'title' = 'null'::jsonb or private.notice_search_label(entry->'title', 200))
        and (entry->>'kind') in ('new_sale', 'unranked', 'remaining', 'resupply', 'unknown')
        and (entry->'regionCode' = 'null'::jsonb or (jsonb_typeof(entry->'regionCode') = 'string' and (entry->>'regionCode') ~ '\A[0-9]{5}\Z'))
        and (entry->'regionName' = 'null'::jsonb or private.notice_search_label(entry->'regionName', 120))
        and (not (entry ? 'addressRegion') or entry->'addressRegion' = 'null'::jsonb or private.notice_search_label(entry->'addressRegion', 120))
        and (entry->>'applicationStatus') in ('open', 'upcoming', 'closed', 'unknown')
        and private.ingestion_v0_count(entry->'modelsCount', 0, 1000)
        and private.ingestion_v0_count(entry->'matchedRoomsCount', 0, 100000)
        and private.ingestion_v0_count(entry->'needsReviewRoomsCount', 0, 100000)
        and (entry->'minSubtotalWon' = 'null'::jsonb or (jsonb_typeof(entry->'minSubtotalWon') = 'string' and (entry->>'minSubtotalWon') ~ '\A(0|[1-9][0-9]{0,19})\Z'))
        and (entry->'maxSubtotalWon' = 'null'::jsonb or (jsonb_typeof(entry->'maxSubtotalWon') = 'string' and (entry->>'maxSubtotalWon') ~ '\A(0|[1-9][0-9]{0,19})\Z'))
        and jsonb_typeof(entry->'reasonCodes') = 'array'
        and jsonb_array_length(entry->'reasonCodes') <= 32,
        false
      ) then
        raise exception 'invalid_chat_search_summary' using errcode = '22023';
      end if;
    end loop;
  end loop;
end;
$$;

-- 직전 정의: supabase/migrations/20261126160000_chat_agent_replies.sql
create or replace function private.format_chat_search_summary_text(p_conditions jsonb, p_summary jsonb)
returns text language plpgsql immutable set search_path = '' as $$
declare
  regions_text text;
  budget_won text := p_conditions->>'budgetMaxWon';
  parts text[];
  matched_n integer := (p_summary#>>'{counts,matched}')::integer;
  review_n integer := (p_summary#>>'{counts,needsReview}')::integer;
  zero_st text := p_summary->>'zeroStatus';
  cov_st text := p_summary#>>'{coverage,status}';
  win_start text := replace(p_summary#>>'{publicationWindow,start}', '-', '.');
  win_end text := replace(p_summary#>>'{publicationWindow,end}', '-', '.');
  as_of_text text := replace(p_summary->>'asOf', '-', '.');
  summary_line text;
  area_min text;
  area_max text;
begin
  select string_agg(coalesce(p_summary->'regionLabels'->>code, code), ' · ' order by pos)
    into regions_text
    from jsonb_array_elements_text(p_conditions->'regionCodes') with ordinality as r(code, pos);

  parts := array[
    coalesce(regions_text, ''),
    '최대 ' || budget_won || '원(분양가+필수 옵션 기준)'
  ];
  if p_conditions ? 'exclusiveArea' then
    area_min := p_conditions#>>'{exclusiveArea,min}';
    area_max := p_conditions#>>'{exclusiveArea,max}';
    parts := array_append(
      parts,
      '전용 평형 ' || case
        when area_min = area_max then area_min || '㎡형'
        else area_min || '㎡형–' || area_max || '㎡형'
      end
    );
  elsif p_conditions ? 'supplyArea' then
    parts := array_append(
      parts,
      '공급면적 ' || (p_conditions#>>'{supplyArea,min}') || '–' || (p_conditions#>>'{supplyArea,max}')
        || case when p_conditions#>>'{supplyArea,unit}' = 'pyeong' then '평' else '㎡' end
    );
  end if;
  if p_conditions ? 'moveIn' then
    parts := array_append(
      parts,
      '입주 ' || (p_conditions#>>'{moveIn,start}') || '–' || (p_conditions#>>'{moveIn,end}')
    );
  end if;
  if coalesce((p_conditions->>'includeClosed')::boolean, false) then
    parts := array_append(parts, '접수 종료 포함');
  end if;

  summary_line := '확인한 조건(' || array_to_string(parts, ' · ') || ')으로 맞춤 검색을 실행했습니다. '
    || '조건 충족 ' || matched_n || '건, 확인 필요 ' || review_n || '건입니다. '
    || '(기준일 ' || as_of_text || ', 모집공고일 ' || win_start || '–' || win_end || ')';

  if matched_n = 0 and zero_st = 'confirmed_zero' then
    summary_line := summary_line || ' 수집 범위 안에서 조건을 충족한 공고는 0건으로 확인됐습니다.';
  elsif matched_n = 0 then
    summary_line := summary_line || ' 확인 필요 공고 또는 수집 범위 제한이 남아 있어 조건에 맞는 공고가 0건이라고 확정하지 않았습니다.';
  elsif cov_st <> 'complete' then
    summary_line := summary_line || ' 일부 출처 수집이 완전하지 않아 누락된 공고가 있을 수 있습니다.';
  end if;

  summary_line := summary_line || ' 세금과 금융비용은 별도이며, 공고를 선택하면 최신 목록에서 회차와 주택형을 다시 대조합니다.';
  return summary_line;
end;
$$;

-- 3. 공고 게시·조회 파이프라인에 주소 기반 지역 표시(addressRegion, 지역 코드 미확인 공고만) 허용
-- 직전 정의: supabase/migrations/20261122044154_notice_search_index.sql
create or replace function private.check_notice_search_candidate(candidate jsonb, region_codes jsonb, apt_status text, remainder_status text)
returns void language plpgsql set search_path = '' as $$
declare
  models jsonb := candidate->'models';
  sources jsonb := candidate->'sourceIds';
  reasons jsonb := candidate->'reasonCodes';
  region_code text := candidate->>'regionCode';
  parent_region_code text := candidate->>'parentRegionCode';
  application jsonb := candidate->'application';
  segments jsonb := candidate->'applicationSegments';
  segment jsonb;
  previous_segment_end text;
  complete_inventory boolean := candidate->'inventoryComplete' = 'true'::jsonb;
  apt_source boolean := sources ? 'applyhome_apt';
  remainder_source boolean := sources ? 'applyhome_remainder';
  apt_model_source boolean := sources ? 'applyhome_apt_model';
  remainder_model_source boolean := sources ? 'applyhome_remainder_model';
  pdf_source boolean := sources ? 'applyhome_notice_pdf';
  document_pattern text := '\Aapplyhome:' || (candidate->>'houseManageNo') || ':' || (candidate->>'noticeNo')
    || ':[0-9]{1,20}:[0-9]{1,20}\Z';
  model jsonb;
  rooms jsonb;
  room jsonb;
begin
  if not coalesce(private.ingestion_v0_object(candidate,array['houseManageNo','noticeNo','edition','title','kind',
      'regionCode','parentRegionCode','addressRegion','application','applicationSegments','moveIn',
      'inventoryComplete','models','sourceIds','reasonCodes'])
    and jsonb_typeof(candidate->'houseManageNo') = 'string' and candidate->>'houseManageNo' ~ '\A[0-9]{10}\Z'
    and jsonb_typeof(candidate->'noticeNo') = 'string' and candidate->>'noticeNo' ~ '\A[0-9]{10}\Z'
    and jsonb_typeof(candidate->'edition') = 'string' and candidate->>'edition' ~ '\A[0-9a-zA-Z][0-9a-zA-Z._-]{0,63}\Z'
    and (candidate->'title' = 'null'::jsonb or private.notice_search_label(candidate->'title',200))
    and candidate->>'kind' in ('new_sale','unranked','remaining','resupply','unknown','unsupported')
    and (candidate->'regionCode' = 'null'::jsonb
      or (jsonb_typeof(candidate->'regionCode') = 'string' and region_codes ? region_code))
    and (parent_region_code is null or (jsonb_typeof(candidate->'parentRegionCode') = 'string'
      and region_code is not null and parent_region_code <> region_code and region_codes ? parent_region_code))
    and (not (candidate ? 'addressRegion') or (candidate->'regionCode' = 'null'::jsonb
      and private.notice_search_label(candidate->'addressRegion',120)))
    and (application = 'null'::jsonb or private.notice_search_period(application,false))
    and (candidate->'moveIn' = 'null'::jsonb or private.notice_search_period(candidate->'moveIn',true))
    and jsonb_typeof(candidate->'inventoryComplete') = 'boolean'
    and jsonb_typeof(models) = 'array' and jsonb_typeof(sources) = 'array' and jsonb_typeof(reasons) = 'array', false) then
    raise exception 'invalid_notice_search_candidate' using errcode = '22023';
  end if;

  -- 분리 일정의 전체 범위를 연속 접수로 읽지 않도록, 확인된 날이 없어도 빈 배열을 요구한다.
  if (segments is not null) <> (application <> 'null'::jsonb and reasons ? 'application_split') then
    raise exception 'invalid_notice_search_application_segments' using errcode = '22023';
  end if;
  if segments is not null then
    if jsonb_typeof(segments) <> 'array' then
      raise exception 'invalid_notice_search_application_segments' using errcode = '22023';
    end if;
    if jsonb_array_length(segments) > 10 then
      raise exception 'invalid_notice_search_application_segments' using errcode = '22023';
    end if;
    for segment in select value from jsonb_array_elements(segments) with ordinality order by ordinality loop
      if not coalesce(private.notice_search_period(segment,false)
        and (segment->>'start') collate "C" >= application->>'start'
        and (segment->>'end') collate "C" <= application->>'end'
        and (previous_segment_end is null or (segment->>'start') collate "C" > previous_segment_end), false) then
        raise exception 'invalid_notice_search_application_segments' using errcode = '22023';
      end if;
      previous_segment_end := segment->>'end';
    end loop;
  end if;

  if jsonb_array_length(models) > 100 or jsonb_array_length(sources) > 5 or jsonb_array_length(reasons) > 32
    or not (apt_source or remainder_source)
    or (apt_source and apt_status not in ('complete','partial'))
    or (remainder_source and remainder_status not in ('complete','partial'))
    or (apt_model_source and not apt_source) or (remainder_model_source and not remainder_source)
    or (jsonb_array_length(models) > 0 and not (apt_model_source or remainder_model_source))
    or (complete_inventory and jsonb_array_length(models) = 0)
    or exists (select 1 from jsonb_array_elements_text(sources) as s(id)
      where s.id is null or s.id not in ('applyhome_apt','applyhome_remainder','applyhome_apt_model',
        'applyhome_remainder_model','applyhome_notice_pdf'))
    or (select count(distinct value) from jsonb_array_elements(sources)) <> jsonb_array_length(sources)
    or exists (select 1 from jsonb_array_elements_text(reasons) as r(code)
      where r.code is null or r.code not in ('publication_date_unverified','notice_metadata_conflict',
        'notice_kind_unverified','notice_kind_unsupported','kind_unverified','region_unverified','application_unverified',
        'application_dates_unverified','application_split','move_in_unverified','model_unverified','detail_collection_incomplete',
        'detail_budget_exhausted','detail_page_limit_reached','document_budget_exhausted','official_document_unverified',
        'source_restricted','source_unverified','inventory_unverified','inventory_incomplete','supply_area_unverified',
        'room_price_unverified','price_unverified'))
    or (select count(distinct value) from jsonb_array_elements(reasons)) <> jsonb_array_length(reasons)
    or exists (select 1 from jsonb_array_elements(models) as m(value) group by m.value->>'modelNo' having count(*) > 1) then
    raise exception 'inconsistent_notice_search_candidate' using errcode = '22023';
  end if;

  for model in select value from jsonb_array_elements(models) loop
    rooms := model->'rooms';
    if not coalesce(private.ingestion_v0_object(model,array['modelNo','houseType','supplyAreaM2','areaEvidence','rooms'])
      and jsonb_typeof(model->'modelNo') = 'string' and model->>'modelNo' ~ '\A[0-9]{1,20}\Z'
      and (model->'houseType' = 'null'::jsonb or private.notice_search_label(model->'houseType',64))
      and (model->'supplyAreaM2' = 'null'::jsonb or (jsonb_typeof(model->'supplyAreaM2') = 'string'
        and length(model->>'supplyAreaM2') <= 24
        and model->>'supplyAreaM2' ~ '\A([1-9][0-9]*(\.[0-9]+)?|0\.[0-9]*[1-9][0-9]*)\Z'))
      and private.notice_search_refs(model->'areaEvidence',document_pattern,pdf_source,model->'supplyAreaM2' <> 'null'::jsonb)
      and jsonb_typeof(rooms) = 'array', false) then
      raise exception 'invalid_notice_search_model' using errcode = '22023';
    end if;
    if jsonb_array_length(rooms) > 2000 or (complete_inventory and jsonb_array_length(rooms) = 0)
      or exists (select 1 from jsonb_array_elements(rooms) as r(value) group by r.value->>'room' having count(*) > 1) then
      raise exception 'inconsistent_notice_search_room_inventory' using errcode = '22023';
    end if;
    for room in select value from jsonb_array_elements(rooms) loop
      if not coalesce(private.ingestion_v0_object(room,array['room','subtotalWon','priceEvidence'])
        and private.notice_search_label(room->'room',64)
        and (room->'subtotalWon' = 'null'::jsonb or (jsonb_typeof(room->'subtotalWon') = 'string'
          and room->>'subtotalWon' ~ '\A[1-9][0-9]{0,19}\Z'))
        and private.notice_search_refs(room->'priceEvidence',document_pattern,pdf_source,room->'subtotalWon' <> 'null'::jsonb),
        false) then
        raise exception 'invalid_notice_search_room' using errcode = '22023';
      end if;
    end loop;
  end loop;
end;
$$;

-- 직전 정의: supabase/migrations/20261122065700_notice_directory.sql
create or replace function private.read_notice_directory_index()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  published jsonb;
  names jsonb;
  result_rows jsonb;
  allowed_models text[];
begin
  if caller is null or coalesce(auth.jwt()->'is_anonymous','false'::jsonb) <> 'false'::jsonb
    or not exists (select 1 from auth.users u where u.id = caller and u.confirmed_at is not null
      and u.is_anonymous is false and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= statement_timestamp())) then
    raise exception 'notice_search_authentication_required' using errcode = '42501';
  end if;

  select p.index_value,p.region_names into published,names from private.notice_directory_publication p;
  if not found then
    select i.index_value into published from private.notice_search_index i;
  end if;
  if published is null or not private.notice_search_is_fresh(private.notice_search_epoch(published->>'observedAt')) then
    return null;
  end if;
  if not private.comparison_sources_permitted(array['applyhome_apt','applyhome_remainder','mois_legal_region_codes']) then
    raise exception 'notice_search_source_use_not_allowed' using errcode = 'PT403';
  end if;
  allowed_models := array(select id from unnest(array['applyhome_apt_model','applyhome_remainder_model']) s(id)
    where private.comparison_sources_permitted(array[id]));

  -- 같은 공고에 여러 모델 출처가 들어 있다면 모두 확인되어야 모델 행을 표시할 수 있다.
  select coalesce(jsonb_agg(
    jsonb_build_object('houseManageNo',n->'houseManageNo','noticeNo',n->'noticeNo','edition',n->'edition',
      'title',n->'title','kind',n->'kind','regionCode',n->'regionCode','application',n->'application',
      'moveIn',null,'inventoryComplete',false,'sourceIds',sources.visible,'reasonCodes',reasons.visible,
      'models',case when sources.model_restricted then '[]'::jsonb else
        (select coalesce(jsonb_agg(jsonb_build_object('modelNo',m->'modelNo','houseType',m->'houseType',
          'supplyAreaM2',null,'areaEvidence','[]'::jsonb,'rooms','[]'::jsonb) order by pos),'[]')
         from jsonb_array_elements(n->'models') with ordinality as models(m,pos)) end)
    || (case when n ? 'applicationSegments' then jsonb_build_object('applicationSegments',n->'applicationSegments') else '{}'::jsonb end)
    || (case when n ? 'parentRegionCode' then jsonb_build_object('parentRegionCode',n->'parentRegionCode') else '{}'::jsonb end)
    || (case when n ? 'addressRegion' then jsonb_build_object('addressRegion',n->'addressRegion') else '{}'::jsonb end)
    order by ordinal),'[]'::jsonb) into result_rows
  from jsonb_array_elements(published->'notices') with ordinality as notices(n,ordinal)
  cross join lateral (
    select jsonb_agg(id order by pos) filter (where id in ('applyhome_apt','applyhome_remainder') or id = any(allowed_models)) as visible,
      bool_or(id in ('applyhome_apt_model','applyhome_remainder_model') and not id = any(allowed_models)) as model_restricted
    from jsonb_array_elements_text(n->'sourceIds') with ordinality as ids(id,pos)
  ) sources
  cross join lateral (
    select coalesce(jsonb_agg(code order by code),'[]'::jsonb) as visible from (
      select code from jsonb_array_elements_text(n->'reasonCodes') as r(code) where code = any(array[
        'publication_date_unverified','notice_metadata_conflict','notice_kind_unverified','notice_kind_unsupported',
        'kind_unverified','region_unverified','application_unverified','application_dates_unverified','application_split',
        'model_unverified','detail_collection_incomplete','detail_budget_exhausted','detail_page_limit_reached'])
      union select 'source_restricted' where sources.model_restricted
    ) as exposed
  ) reasons;

  return jsonb_build_object('contractVersion',published->'contractVersion','dataOrigin',published->'dataOrigin',
    'observedAt',published->'observedAt','publicationWindow',published->'publicationWindow',
    'regionCodes',published->'regionCodes','regionNames',coalesce(names,'{}'::jsonb),
    'coverage',published->'coverage','notices',result_rows);
end;
$$;

-- 직전 정의: supabase/migrations/20261126160000_chat_agent_replies.sql
create or replace function public.read_chat_agent_reply_context(
  p_reply_id uuid,
  p_generation integer,
  p_lease_token uuid
) returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  reply_row private.chat_agent_replies%rowtype := private.lock_leased_chat_agent_reply(p_reply_id, p_generation, p_lease_token);
  msg_row public.chat_messages%rowtype;
  recent_json jsonb;
  profile_row public.user_profiles%rowtype;
  published jsonb;
  dir_names jsonb;
  index_fresh boolean := false;
  checked_sources constant text[] := array[
    'mois_legal_region_codes',
    'applyhome_apt',
    'applyhome_remainder',
    'applyhome_apt_model',
    'applyhome_remainder_model'
  ];
  allowed_sources text[];
  restricted_sources text[];
  regions_ok boolean;
  apt_ok boolean;
  rem_ok boolean;
  apt_model_ok boolean;
  rem_model_ok boolean;
  regions_json jsonb := '[]'::jsonb;
  directory_json jsonb := null;
  filtered_notices jsonb := '[]'::jsonb;
  as_of_kst text;
begin
  select * into msg_row
    from public.chat_messages m
    where m.id = reply_row.user_message_id and m.user_id = reply_row.user_id;
  if not found then
    raise exception 'chat_agent_reply_not_found' using errcode = 'PT404';
  end if;

  select coalesce(
      jsonb_agg(
        jsonb_build_object('role', sub.role, 'content', sub.content, 'createdAt', sub.created_at)
        order by sub.created_at asc, sub.message_order asc, sub.id asc
      ),
      '[]'::jsonb
    )
    into recent_json
    from (
      select m.id, m.role, m.content, m.created_at, m.message_order
      from public.chat_messages m
      where (m.chat_id, m.user_id) = (reply_row.chat_id, reply_row.user_id)
        and (m.created_at, m.message_order, m.id) < (msg_row.created_at, msg_row.message_order, msg_row.id)
      order by m.created_at desc, m.message_order desc, m.id desc
      limit 10
    ) as sub;

  select * into profile_row
    from public.user_profiles p
    where p.user_id = reply_row.user_id;

  select
    coalesce(
      array_agg(s.id order by s.id)
        filter (where private.source_llm_allowed(s.id) and private.comparison_sources_permitted(array[s.id])),
      '{}'::text[]
    ),
    coalesce(
      array_agg(s.id order by s.id)
        filter (where not (private.source_llm_allowed(s.id) and private.comparison_sources_permitted(array[s.id]))),
      '{}'::text[]
    )
    into allowed_sources, restricted_sources
    from unnest(checked_sources) as s(id);

  regions_ok := 'mois_legal_region_codes' = any(allowed_sources);
  apt_ok := 'applyhome_apt' = any(allowed_sources);
  rem_ok := 'applyhome_remainder' = any(allowed_sources);
  apt_model_ok := 'applyhome_apt_model' = any(allowed_sources);
  rem_model_ok := 'applyhome_remainder_model' = any(allowed_sources);

  select p.index_value, p.region_names into published, dir_names
    from private.notice_directory_publication p
    limit 1;
  if not found then
    select i.index_value into published from private.notice_search_index i limit 1;
    dir_names := '{}'::jsonb;
  end if;

  if published is not null then
    index_fresh := coalesce(private.notice_search_is_fresh(private.notice_search_epoch(published->>'observedAt')), false);
  end if;

  if published is not null and index_fresh and regions_ok and jsonb_typeof(published->'regionCodes') = 'array' then
    select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'code', r.code,
            'name', case when dir_names ? r.code then dir_names->>r.code else null end
          )
          order by r.code collate "C"
        ),
        '[]'::jsonb
      )
      into regions_json
      from jsonb_array_elements_text(published->'regionCodes') as r(code);
  end if;

  if published is not null and index_fresh and (apt_ok or rem_ok) and jsonb_typeof(published->'notices') = 'array' then
    select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'houseManageNo', n.val->>'houseManageNo',
            'noticeNo', n.val->>'noticeNo',
            'edition', n.val->>'edition',
            'title', n.val->'title',
            'kind', n.val->>'kind',
            'regionCode', n.val->'regionCode',
            'regionName', case
              when regions_ok and n.val->>'regionCode' is not null and dir_names ? (n.val->>'regionCode')
                then to_jsonb(dir_names->>(n.val->>'regionCode'))
              else 'null'::jsonb
            end,
            'addressRegion', coalesce(n.val->'addressRegion', 'null'::jsonb),
            'application', n.val->'application',
            'applicationSegments', coalesce(n.val->'applicationSegments', 'null'::jsonb),
            'models', case
              when (
                (n.val->'sourceIds' ? 'applyhome_apt_model' and not apt_model_ok)
                or (n.val->'sourceIds' ? 'applyhome_remainder_model' and not rem_model_ok)
              ) then '[]'::jsonb
              else coalesce(
                (
                  select jsonb_agg(
                    jsonb_build_object('modelNo', m.val->>'modelNo', 'houseType', m.val->'houseType')
                    order by m.pos
                  )
                  from jsonb_array_elements(coalesce(n.val->'models', '[]'::jsonb)) with ordinality as m(val, pos)
                ),
                '[]'::jsonb
              )
            end,
            'reasonCodes', coalesce(n.val->'reasonCodes', '[]'::jsonb)
          )
          order by n.pos
        ),
        '[]'::jsonb
      )
      into filtered_notices
      from jsonb_array_elements(published->'notices') with ordinality as n(val, pos)
      where n.val->>'kind' is distinct from 'unsupported'
        and (
          (n.val->'sourceIds' ? 'applyhome_apt' and apt_ok)
          or (n.val->'sourceIds' ? 'applyhome_remainder' and rem_ok)
        )
        and not (n.val->'sourceIds' ? 'applyhome_apt' and not apt_ok)
        and not (n.val->'sourceIds' ? 'applyhome_remainder' and not rem_ok);

    directory_json := jsonb_build_object(
      'observedAt', published->>'observedAt',
      'publicationWindow', published->'publicationWindow',
      'coverage', published->'coverage',
      'notices', filtered_notices
    );
  end if;

  as_of_kst := to_char((clock_timestamp() at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD');

  return jsonb_build_object(
    'replyId', reply_row.id,
    'userMessageId', reply_row.user_message_id,
    'chatId', reply_row.chat_id,
    'model', reply_row.model,
    'asOf', as_of_kst,
    'message', msg_row.content,
    'originalAction', reply_row.original_action,
    'recentMessages', recent_json,
    'sharedProfile', jsonb_build_object(
      'revision', coalesce(profile_row.revision, 0),
      'conditions', private.format_search_conditions(profile_row.search_conditions)
    ),
    'regions', regions_json,
    'directoryIndex', directory_json,
    'llmSourcePolicy', jsonb_build_object(
      'allowedSources', to_jsonb(allowed_sources),
      'restrictedSources', to_jsonb(restricted_sources),
      'hasRestrictedSources', cardinality(restricted_sources) > 0,
      'newsExcluded', true
    )
  );
end;
$$;

-- 4. 새 분석 제목을 단지명(HOUSE_NM)으로 설정하고, 최근 분석·채팅 요약에 평형·주택형 정보를 제공한다.
create function private.resolve_notice_workspace_title(p_input jsonb)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  published jsonb;
  notice_title text;
  fallback_label text;
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;

  fallback_label := left(
    '공고 ' || coalesce(p_input->>'noticeNo', '') || ' · 주택형 ' || coalesce(p_input->>'modelNo', ''),
    200
  );

  published := private.notice_directory_index_value();
  if published is not null and jsonb_typeof(published->'notices') = 'array' then
    select nullif(btrim(n.value->>'title'), '')
      into notice_title
      from jsonb_array_elements(published->'notices') as n(value)
      where n.value->>'houseManageNo' = p_input->>'houseManageNo'
        and n.value->>'noticeNo' = p_input->>'noticeNo'
      order by (n.value->>'edition' = p_input->>'edition') desc
      limit 1;
  end if;

  if notice_title is null then
    select i.index_value into published from private.notice_search_index i limit 1;
    if published is not null and jsonb_typeof(published->'notices') = 'array' then
      select nullif(btrim(n.value->>'title'), '')
        into notice_title
        from jsonb_array_elements(published->'notices') as n(value)
        where n.value->>'houseManageNo' = p_input->>'houseManageNo'
          and n.value->>'noticeNo' = p_input->>'noticeNo'
        order by (n.value->>'edition' = p_input->>'edition') desc
        limit 1;
    end if;
  end if;

  if notice_title is not null then
    return left(notice_title, 200);
  end if;
  return fallback_label;
end;
$$;

-- 직전 정의: supabase/migrations/20261122073632_notice_workspace_start.sql
create or replace function public.start_notice_workspace(p_request_key uuid, p_input jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  new_chat_id uuid;
  workspace_id uuid;
  label text;
begin
  if owner_id is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if p_request_key is null or p_input->>'kind' is distinct from 'notice'
    or (p_input->>'noticeNo') is null or (p_input->>'noticeNo') !~ '^[0-9]{10}$'
    or (p_input->>'modelNo') is null or (p_input->>'modelNo') !~ '^[0-9]{1,20}$' then
    raise exception 'invalid_analysis_run_input' using errcode = '22023';
  end if;

  -- 기존 접수 함수와 잠금 순서를 공유한다. 응답이 유실돼도 같은 계정·키면 기존 실행을 읽는다.
  perform pg_advisory_xact_lock(hashtextextended('homecierge:analysis-runs:' || owner_id::text, 0));
  select a.id into workspace_id from public.analyses a
    where a.user_id = owner_id and a.directory_request_key = p_request_key;
  if workspace_id is null then
    label := private.resolve_notice_workspace_title(p_input);
    insert into public.chats(user_id, title) values(owner_id, label) returning id into new_chat_id;
    insert into public.analyses(user_id, chat_id, title, directory_request_key)
      values(owner_id, new_chat_id, label, p_request_key) returning id into workspace_id;
  end if;
  -- 확인된 계정·공고 회차·주택형·출처·계정 한도 검사를 한 트랜잭션 안에서 적용한다.
  return public.enqueue_analysis_run(workspace_id, p_request_key, p_input);
end;
$$;

-- 직전 정의: supabase/migrations/20261126080318_chat_home_and_lookup.sql
create or replace function private.start_chat_notice_workspace(p_chat_id uuid, p_request_key uuid, p_input jsonb)
returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  owner_id uuid := private.chat_home_owner();
  workspace_id uuid;
  existing_chat_id uuid;
  label text;
  run_result jsonb;
begin
  if p_chat_id is null or p_request_key is null
    or jsonb_typeof(p_input) is distinct from 'object'
    or p_input->>'kind' is distinct from 'notice'
    or (p_input->>'noticeNo') is null or (p_input->>'noticeNo') !~ '\A[0-9]{10}\Z'
    or (p_input->>'modelNo') is null or (p_input->>'modelNo') !~ '\A[0-9]{1,20}\Z' then
    raise exception 'invalid_analysis_run_input' using errcode = '22023';
  end if;

  -- delete_personal_data('chat') 및 start_notice_workspace와 동일한 잠금 순서를 유지한다.
  perform pg_advisory_xact_lock(hashtextextended('homecierge:analysis-runs:' || owner_id::text, 0));

  perform 1 from public.chats c
    where (c.id, c.user_id) = (p_chat_id, owner_id)
    for update;
  if not found then
    raise exception 'chat_not_found' using errcode = 'PT404';
  end if;

  select a.id, a.chat_id into workspace_id, existing_chat_id
    from public.analyses a
    where a.user_id = owner_id and a.directory_request_key = p_request_key;

  if workspace_id is not null and existing_chat_id <> p_chat_id then
    raise exception 'chat_request_conflict' using errcode = 'PT409';
  end if;

  if workspace_id is null then
    label := private.resolve_notice_workspace_title(p_input);
    insert into public.analyses(user_id, chat_id, title, directory_request_key)
      values (owner_id, p_chat_id, label, p_request_key)
      returning id into workspace_id;
  end if;

  run_result := public.enqueue_analysis_run(workspace_id, p_request_key, p_input);

  update public.chats c
    set updated_at = greatest(c.updated_at, clock_timestamp())
    where (c.id, c.user_id) = (p_chat_id, owner_id);

  return run_result || jsonb_build_object('chatId', p_chat_id);
end;
$$;

-- 직전 정의: supabase/migrations/20261126080318_chat_home_and_lookup.sql
create or replace function private.chat_summary_json(
  p_owner_id uuid,
  p_chat_id uuid,
  p_title text,
  p_created_at timestamptz,
  p_updated_at timestamptz
)
returns jsonb language plpgsql stable set search_path = '' set timezone = 'UTC' as $$
declare
  msg_count integer := 0;
  last_msg_at timestamptz;
  last_msg_preview text;
  analysis_count integer := 0;
  last_analysis_at timestamptz;
  latest_analysis jsonb := null;
  last_activity timestamptz;
begin
  select count(*)::integer, max(m.created_at)
    into msg_count, last_msg_at
    from public.chat_messages m
    where (m.chat_id, m.user_id) = (p_chat_id, p_owner_id);

  select left(m.content, 120)
    into last_msg_preview
    from public.chat_messages m
    where (m.chat_id, m.user_id) = (p_chat_id, p_owner_id)
    order by m.created_at desc, m.message_order desc, m.id desc
    limit 1;

  select count(*)::integer, max(a.updated_at)
    into analysis_count, last_analysis_at
    from public.analyses a
    where (a.chat_id, a.user_id) = (p_chat_id, p_owner_id);

  select jsonb_build_object(
      'analysisId', a.id,
      'title', a.title,
      'status', a.status,
      'latestRunId', a.latest_run_id,
      'latestRunStatus', r.status,
      'latestRunErrorCode', r.error_code,
      'noticeNo', a.conditions_snapshot#>>'{ingestion_target,noticeNo}',
      'houseManageNo', a.conditions_snapshot#>>'{ingestion_target,houseManageNo}',
      'edition', a.conditions_snapshot#>>'{ingestion_target,edition}',
      'modelNo', a.conditions_snapshot#>>'{comparison,modelNo}',
      'houseType', coalesce(r.notice_house_type, nullif(btrim(cr.result#>>'{target,houseType}'), '')),
      'areaClass', private.exclusive_area_class(coalesce(r.notice_house_type, cr.result#>>'{target,houseType}')),
      'updatedAt', a.updated_at
    )
    into latest_analysis
    from public.analyses a
    left join private.analysis_runs r
      on (r.id, r.analysis_id, r.user_id) = (a.latest_run_id, a.id, a.user_id)
    left join private.comparison_results cr
      on cr.run_id = r.id and r.status = 'finished'
    where (a.chat_id, a.user_id) = (p_chat_id, p_owner_id)
    order by a.updated_at desc, a.created_at desc, a.id desc
    limit 1;

  last_activity := greatest(
    p_updated_at,
    coalesce(last_msg_at, p_updated_at),
    coalesce(last_analysis_at, p_updated_at)
  );

  return jsonb_build_object(
    'chatId', p_chat_id,
    'title', p_title,
    'createdAt', p_created_at,
    'updatedAt', p_updated_at,
    'lastActivityAt', last_activity,
    'messageCount', msg_count,
    'analysisCount', analysis_count,
    'lastMessagePreview', last_msg_preview,
    'latestAnalysis', latest_analysis
  );
end;
$$;

-- 직전 정의: supabase/migrations/20261126160000_chat_agent_replies.sql
create or replace function private.read_chat_detail(p_chat_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set timezone = 'UTC' as $$
declare
  owner_id uuid := private.chat_home_owner();
  chat_row public.chats%rowtype;
  messages_json jsonb;
  analyses_json jsonb;
begin
  if p_chat_id is null then
    raise exception 'chat_id_required' using errcode = '22023';
  end if;

  select * into chat_row
    from public.chats c
    where (c.id, c.user_id) = (p_chat_id, owner_id);
  if not found then
    raise exception 'chat_not_found' using errcode = 'PT404';
  end if;

  select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', m.id,
          'role', m.role,
          'content', m.content,
          'createdAt', m.created_at,
          'agentReply', case
            when ar.id is not null then private.chat_agent_reply_json(ar, owner_id)
            else null
          end
        )
        order by m.created_at asc, m.message_order asc, m.id asc
      ),
      '[]'::jsonb
    )
    into messages_json
    from public.chat_messages m
    left join private.chat_agent_replies ar
      on ar.user_message_id = m.id
     and ar.user_id = owner_id
    where (m.chat_id, m.user_id) = (p_chat_id, owner_id);

  select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'analysisId', a.id,
          'title', a.title,
          'status', a.status,
          'latestRunId', a.latest_run_id,
          'latestRunStatus', r.status,
          'latestRunErrorCode', r.error_code,
          'noticeNo', a.conditions_snapshot#>>'{ingestion_target,noticeNo}',
          'houseManageNo', a.conditions_snapshot#>>'{ingestion_target,houseManageNo}',
          'edition', a.conditions_snapshot#>>'{ingestion_target,edition}',
          'modelNo', a.conditions_snapshot#>>'{comparison,modelNo}',
          'houseType', coalesce(r.notice_house_type, nullif(btrim(cr.result#>>'{target,houseType}'), '')),
          'areaClass', private.exclusive_area_class(coalesce(r.notice_house_type, cr.result#>>'{target,houseType}')),
          'createdAt', a.created_at,
          'updatedAt', a.updated_at
        )
        order by a.created_at asc, a.id asc
      ),
      '[]'::jsonb
    )
    into analyses_json
    from public.analyses a
    left join private.analysis_runs r
      on (r.id, r.analysis_id, r.user_id) = (a.latest_run_id, a.id, a.user_id)
    left join private.comparison_results cr
      on cr.run_id = r.id and r.status = 'finished'
    where (a.chat_id, a.user_id) = (p_chat_id, owner_id);

  return jsonb_build_object(
    'contractVersion', 'chat-detail/v1',
    'chat', private.chat_summary_json(owner_id, chat_row.id, chat_row.title, chat_row.created_at, chat_row.updated_at),
    'messages', messages_json,
    'analyses', analyses_json
  );
end;
$$;

-- 사이드바(최근 분석)와 내 분석 화면에서 단지명 제목과 평형·주택형 보조 줄을 함께 읽는다.
create function private.list_recent_analyses(p_limit integer default 30)
returns jsonb language plpgsql stable security definer set search_path = '' set timezone = 'UTC' as $$
declare
  owner_id uuid := auth.uid();
  resolved_limit integer := coalesce(p_limit, 30);
  rows_json jsonb;
begin
  if owner_id is null or coalesce(auth.jwt()->'is_anonymous', 'false'::jsonb) <> 'false'::jsonb
    or not exists (
      select 1 from auth.users u
      where u.id = owner_id
        and u.confirmed_at is not null
        and u.is_anonymous is false
        and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= statement_timestamp())
    ) then
    raise exception 'authentication_required' using errcode = '42501';
  end if;

  if resolved_limit < 1 or resolved_limit > 50 then
    raise exception 'invalid_analysis_list_limit' using errcode = '22023';
  end if;

  select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'analysisId', sub.id,
          'runId', sub.latest_run_id,
          'title', sub.title,
          'status', sub.status,
          'updatedAt', sub.updated_at,
          'modelNo', sub.model_no,
          'houseType', sub.house_type,
          'areaClass', private.exclusive_area_class(sub.house_type)
        )
        order by sub.updated_at desc, sub.id desc
      ),
      '[]'::jsonb
    )
    into rows_json
    from (
      select
        a.id,
        a.latest_run_id,
        a.title,
        a.status,
        a.updated_at,
        coalesce(a.conditions_snapshot#>>'{comparison,modelNo}', r.input->>'modelNo') as model_no,
        coalesce(
          r.notice_house_type,
          nullif(btrim(cr.result#>>'{target,houseType}'), ''),
          nullif(btrim(ht.label), '')
        ) as house_type
      from public.analyses a
      left join private.analysis_runs r
        on (r.id, r.analysis_id, r.user_id) = (a.latest_run_id, a.id, a.user_id)
      left join private.comparison_results cr
        on cr.run_id = r.id and r.status = 'finished'
      left join public.housing_types ht
        on (ht.id, ht.notice_id) = (a.housing_type_id, a.notice_id)
      where a.user_id = owner_id
        and a.latest_run_id is not null
      order by a.updated_at desc, a.id desc
      limit resolved_limit
    ) as sub;

  return rows_json;
end;
$$;

create function public.list_recent_analyses(p_limit integer default 30)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.list_recent_analyses(p_limit);
$$;

-- 5. 기존 기록 백필: 자동 라벨 형식과 정확히 일치하는 분석 및 자동 생성 채팅 제목만 단지명으로 바꾼다.
-- 단지명은 입력 스냅샷 카탈로그(result_snapshot->catalog->notice->fields->HOUSE_NM) 또는 연결된 공고 행에서
-- 확실히 얻을 때만 사용하며 사용자가 바꾼 제목은 건드리지 않는다.
create function private.backfill_notice_workspace_titles()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  changed integer := 0;
  changed_chats integer := 0;
begin
  with resolved as (
    select
      a.id as analysis_id,
      a.chat_id,
      a.user_id,
      a.title as current_title,
      coalesce(
        a.conditions_snapshot#>>'{ingestion_target,noticeNo}',
        lr.input->>'noticeNo',
        ls.notice_no
      ) as notice_no,
      coalesce(
        a.conditions_snapshot#>>'{comparison,modelNo}',
        lr.input->>'modelNo'
      ) as model_no,
      lr.notice_house_type as house_type,
      -- 카탈로그 필드는 {status, value} 객체다. 보고값(reported)만 단지명으로 쓴다.
      coalesce(
        nullif(btrim(ls.result_snapshot#>>'{catalog,notice,fields,HOUSE_NM,value}'), ''),
        nullif(btrim(n.title), '')
      ) as complex_name
    from public.analyses a
    left join private.analysis_runs lr
      on (lr.id, lr.analysis_id, lr.user_id) = (a.latest_run_id, a.id, a.user_id)
    left join lateral (
      select s.notice_no, s.result_snapshot
      from public.analysis_input_snapshots s
      where s.analysis_id = a.id
        and s.user_id = a.user_id
        and (a.conditions_snapshot#>>'{ingestion_target,noticeNo}' is null
          or s.notice_no = a.conditions_snapshot#>>'{ingestion_target,noticeNo}')
        and s.result_snapshot#>>'{catalog,notice,status}' = 'reported'
        and s.result_snapshot#>>'{catalog,notice,fields,HOUSE_NM,status}' = 'reported'
        and jsonb_typeof(s.result_snapshot#>'{catalog,notice,fields,HOUSE_NM,value}') = 'string'
        and nullif(btrim(s.result_snapshot#>>'{catalog,notice,fields,HOUSE_NM,value}'), '') is not null
        and s.result_snapshot#>>'{catalog,notice,fields,HOUSE_NM,value}' !~ '[[:cntrl:]]'
      order by s.created_at desc, s.id desc
      limit 1
    ) ls on true
    left join public.notices n on n.id = a.notice_id
  ),
  matched_analyses as (
    select
      r.analysis_id,
      r.chat_id,
      r.user_id,
      r.notice_no,
      r.model_no,
      left(r.complex_name, 200) as next_title
    from resolved r
    where r.complex_name is not null
      and r.notice_no is not null
      and r.model_no is not null
      -- 자동 라벨: 오늘의 청약 경로('공고 N · 주택형 M')와 채팅 경로('단지명|공고 N · 주택형표기|주택형 M')만 바꾼다.
      and (
        r.current_title = '공고 ' || r.notice_no || ' · 주택형 ' || r.model_no
        or (r.house_type is not null and r.current_title = left(r.complex_name || ' · ' || r.house_type, 200))
        or (r.house_type is not null and r.current_title = left('공고 ' || r.notice_no || ' · ' || r.house_type, 200))
        or r.current_title = left(r.complex_name || ' · 주택형 ' || r.model_no, 200)
      )
  ),
  updated_analyses as (
    update public.analyses a
      set title = m.next_title
      from matched_analyses m
      where a.id = m.analysis_id
        and a.title is distinct from m.next_title
      returning a.id
  ),
  updated_count as (
    select count(*)::integer as n from updated_analyses
  ),
  chat_targets as (
    select
      c.id as chat_id,
      min(m.next_title) as next_title
    from public.chats c
    join matched_analyses m
      on m.chat_id = c.id
     and m.user_id = c.user_id
     and c.title = '공고 ' || m.notice_no || ' · 주택형 ' || m.model_no
    group by c.id
    having count(distinct m.next_title) = 1
  )
  , updated_chats as (
    update public.chats c
      set title = t.next_title
      from chat_targets t
      where c.id = t.chat_id
        and c.title is distinct from t.next_title
      returning c.id
  )
  select (select n from updated_count), (select count(*)::integer from updated_chats)
    into changed, changed_chats;
  return changed + changed_chats;
end;
$$;

revoke all on function private.backfill_notice_workspace_titles() from public, anon, authenticated, service_role;
select private.backfill_notice_workspace_titles();

-- 권한 재확인 (신규 함수 및 변경 함수)
revoke all on function
  private.resolve_notice_workspace_title(jsonb),
  private.list_recent_analyses(integer),
  public.list_recent_analyses(integer)
from public, anon, authenticated, service_role;

grant execute on function
  private.resolve_notice_workspace_title(jsonb),
  private.list_recent_analyses(integer),
  public.list_recent_analyses(integer),
  public.start_notice_workspace(uuid, jsonb),
  private.start_chat_notice_workspace(uuid, uuid, jsonb),
  private.read_notice_directory_index(),
  private.read_chat_detail(uuid),
  private.propose_search_profile_change(uuid, bigint, jsonb, text, uuid, uuid)
to authenticated;

grant execute on function
  private.valid_search_conditions(jsonb)
to authenticated, service_role;

grant execute on function
  public.read_chat_agent_reply_context(uuid, integer, uuid)
to service_role;

notify pgrst, 'reload schema';
