-- 채팅에서 제안한 분양가 상한도 사용자 승인 후에만 공유 프로필에 반영한다.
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
  prior_view jsonb;
  field record;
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
  if normalized_patch ?| array['budget_max_won','move_in_start_month','move_in_end_month'] then
    raise exception 'invalid_search_profile_patch' using errcode = '22023';
  end if;
  request_digest := sha256(convert_to(normalized_patch::text, 'UTF8'));

  perform pg_advisory_xact_lock(hashtextextended('homecierge:search-profile:' || p_owner_id::text, 0));
  select * into profile from public.user_profiles p where p.user_id = p_owner_id for update;
  current_revision := coalesce(profile.revision, 0);
  current_conditions := coalesce(profile.search_conditions, '{}'::jsonb);
  next_conditions := current_conditions;

  -- 이전 공급면적은 전용 평형을 명시적으로 바꿀 때만 함께 비운다.
  prior_view := private.format_search_conditions(current_conditions);
  if normalized_patch->'exclusive_area_class_min' is not null
      and normalized_patch->'exclusive_area_class_min' <> 'null'::jsonb then
    normalized_patch := normalized_patch || '{"supply_area_min_m2":null,"supply_area_max_m2":null}'::jsonb;
  end if;

  for field in select key, value from jsonb_each(normalized_patch) loop
    if field.value = 'null'::jsonb then
      if not (current_conditions ? field.key) then continue; end if;
      next_conditions := next_conditions - field.key;
    else
      if field.key = 'region_codes' and current_conditions ? field.key then
        if (current_conditions->field.key) @> field.value and field.value @> (current_conditions->field.key) then
          continue;
        end if;
      elsif (prior_view->field.key) is not distinct from field.value then
        continue;
      end if;
      next_conditions := jsonb_set(next_conditions, array[field.key], field.value, true);
    end if;
    previous_values := previous_values || jsonb_build_object(field.key, prior_view->field.key);
    patch_values := patch_values || jsonb_build_object(field.key, field.value);
  end loop;

  if patch_values = '{}'::jsonb then
    raise exception 'search_profile_unchanged' using errcode = '22023';
  end if;
  if not private.valid_search_conditions(next_conditions) then
    raise exception 'invalid_search_profile_patch' using errcode = '22023';
  end if;

  if patch_values ? 'region_codes' and patch_values->'region_codes' <> 'null'::jsonb then
    perform private.require_profile_region_selection(patch_values->'region_codes', current_conditions->'region_codes');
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
