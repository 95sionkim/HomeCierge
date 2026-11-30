-- 일반 채팅의 추천 조건은 메시지 응답에만 저장한다. 승인형 검색, 분석, 공유 프로필을 변경하지 않는다.
alter table private.chat_agent_replies
  add column recommendation_conditions jsonb,
  drop constraint chat_agent_replies_resolved_intent_check,
  add constraint chat_agent_replies_resolved_intent_check check (
    resolved_intent is null
    or resolved_intent in ('search_confirm', 'search_clarify', 'profile_proposal', 'lookup', 'help', 'pdf_guide', 'recommendations')
  ),
  add constraint chat_agent_replies_recommendation_conditions_check check (
    (recommendation_conditions is not null) = coalesce(resolved_intent = 'recommendations', false)
    and (recommendation_conditions is null or (
      jsonb_typeof(recommendation_conditions) = 'object'
      and status = 'answered' and search_proposal is null and profile_proposal is null and lookup_query is null
    ))
  );

-- 기존 공개 문맥을 같은 임대 검증으로 읽고, 공식 카탈로그가 허용될 때 지역 확인용으로만 추가한다.
alter function public.read_chat_agent_reply_context(uuid, integer, uuid) set schema private;
revoke all on function private.read_chat_agent_reply_context(uuid, integer, uuid)
  from public, anon, authenticated, service_role;

create function public.read_chat_agent_reply_context(
  p_reply_id uuid,
  p_generation integer,
  p_lease_token uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  context jsonb := private.read_chat_agent_reply_context(p_reply_id, p_generation, p_lease_token);
  regions jsonb := '[]'::jsonb;
begin
  if context#>'{llmSourcePolicy,allowedSources}' ? 'mois_legal_region_codes' then
    select coalesce(jsonb_agg(jsonb_build_object('code', r.code, 'name', r.name) order by r.code), '[]'::jsonb)
      into regions
      from private.profile_region_catalog r;
  end if;
  return context || jsonb_build_object('recommendationRegions', regions);
end;
$$;

-- 기존 메시지 JSON을 재사용하며 추천이 저장된 응답에만 필드를 붙인다.
alter function private.chat_agent_reply_json(private.chat_agent_replies, uuid) rename to chat_agent_base_reply_json;

create function private.chat_agent_reply_json(
  p_reply private.chat_agent_replies,
  p_owner_id uuid
) returns jsonb language sql stable set search_path = '' as $$
  select private.chat_agent_base_reply_json(p_reply, p_owner_id)
    || case when p_reply.recommendation_conditions is not null
      then jsonb_build_object('recommendationConditions', p_reply.recommendation_conditions)
      else '{}'::jsonb end;
$$;

create function private.require_chat_recommendation_conditions(p_conditions jsonb)
returns void language plpgsql stable set search_path = '' as $$
declare
  keys constant text[] := array['regionCodes', 'salePriceBudgetMaxWon', 'exclusiveArea', 'applicationStatuses'];
  region_codes jsonb := p_conditions->'regionCodes';
  budget jsonb := p_conditions->'salePriceBudgetMaxWon';
  area jsonb := p_conditions->'exclusiveArea';
  app_statuses jsonb := p_conditions->'applicationStatuses';
begin
  if not coalesce(private.ingestion_v0_object(p_conditions, keys) and p_conditions ?& keys
    and jsonb_typeof(region_codes) = 'array' and jsonb_typeof(app_statuses) = 'array'
    and jsonb_typeof(budget) = 'string' and (budget#>>'{}') ~ '\A(0|[1-9][0-9]{0,19})\Z', false) then
    raise exception 'invalid_chat_recommendation_conditions' using errcode = '22023';
  end if;
  if jsonb_array_length(region_codes) not between 1 and 50
    or jsonb_array_length(app_statuses) not between 1 and 2
    or (select count(distinct value) from jsonb_array_elements(region_codes)) <> jsonb_array_length(region_codes)
    or (select count(distinct value) from jsonb_array_elements(app_statuses)) <> jsonb_array_length(app_statuses)
    or exists (select 1 from jsonb_array_elements(app_statuses) as s(value)
      where jsonb_typeof(s.value) <> 'string' or s.value#>>'{}' not in ('open', 'upcoming')) then
    raise exception 'invalid_chat_recommendation_conditions' using errcode = '22023';
  end if;
  if area <> 'null'::jsonb then
    if not coalesce(private.ingestion_v0_object(area, array['basis', 'min', 'max'])
      and area->>'basis' = 'exclusive_area_class'
      and jsonb_typeof(area->'min') = 'number' and area->>'min' ~ '\A[1-9][0-9]{0,2}\Z'
      and jsonb_typeof(area->'max') = 'number' and area->>'max' ~ '\A[1-9][0-9]{0,2}\Z', false) then
      raise exception 'invalid_chat_recommendation_conditions' using errcode = '22023';
    end if;
    if (area->>'min')::integer > (area->>'max')::integer then
      raise exception 'invalid_chat_recommendation_conditions' using errcode = '22023';
    end if;
  end if;

  perform private.require_profile_catalog_source();
  if not private.source_llm_allowed('mois_legal_region_codes') then
    raise exception 'profile_regions_unavailable' using errcode = 'PT403';
  end if;
  if exists (
    select 1 from jsonb_array_elements(region_codes) as c(value)
    left join private.profile_region_catalog r on r.code = c.value#>>'{}'
    where jsonb_typeof(c.value) <> 'string' or r.code is null
  ) then
    raise exception 'invalid_chat_recommendation_conditions' using errcode = '22023';
  end if;
end;
$$;

-- 기존 완료 경로의 잠금 순서, 임대·삭제 fence, 인용·사용량 검사를 재사용한다.
-- 추천 의도와 조건은 완료와 같은 트랜잭션에서 저장한다.
create function public.complete_chat_recommendation_reply(
  p_reply_id uuid,
  p_generation integer,
  p_lease_token uuid,
  p_answer text,
  p_conditions jsonb,
  p_citations jsonb default '[]'::jsonb,
  p_usage jsonb default '{}'::jsonb,
  p_validation jsonb default '{}'::jsonb,
  p_prompt_version text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  completed jsonb;
begin
  perform private.require_chat_recommendation_conditions(p_conditions);
  if p_citations is not null then
    if jsonb_typeof(p_citations) <> 'array' then
      raise exception 'invalid_chat_agent_completion' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_array_elements(p_citations) as c(value)
      where jsonb_typeof(c.value) <> 'object' or not (c.value ?& array['kind', 'reference', 'label'])
    ) then
      raise exception 'invalid_chat_agent_completion' using errcode = '22023';
    end if;
  end if;
  completed := public.complete_chat_agent_reply(p_reply_id, p_generation, p_lease_token, 'answered', 'help',
    p_answer, p_citations, null, null, null, p_usage, p_validation, p_prompt_version);

  update private.chat_agent_replies
    set resolved_intent = 'recommendations', recommendation_conditions = p_conditions
    where id = p_reply_id;
  return completed;
end;
$$;

revoke all on function
  private.chat_agent_reply_json(private.chat_agent_replies, uuid),
  private.require_chat_recommendation_conditions(jsonb),
  public.read_chat_agent_reply_context(uuid, integer, uuid),
  public.complete_chat_recommendation_reply(uuid, integer, uuid, text, jsonb, jsonb, jsonb, jsonb, text)
from public, anon, authenticated, service_role;

grant execute on function
  public.read_chat_agent_reply_context(uuid, integer, uuid),
  public.complete_chat_recommendation_reply(uuid, integer, uuid, text, jsonb, jsonb, jsonb, jsonb, text)
to service_role;
