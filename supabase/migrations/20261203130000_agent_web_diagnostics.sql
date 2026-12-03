-- 분석 대화 외부 검색 진단 기록(Q-66, 2026-12-03 사용자 결정).
-- 작업자는 외부 검색마다 결과 코드(ok, partial_incomplete_subcalls, no_citations, timeout, http_429 등)와
-- 하위 호출 완료·미완료 수, 인용 문장 수, HTTP 상태, 경과 시간(ms)을 usage.webDiagnostics로 보낸다.
-- 질문 원문·검색어·응답 본문·URL·키는 받지 않는다. 운영자만 private 표에서 조회하며 사용자 화면 응답에는 싣지 않는다.
--
-- 하위 호환: complete_agent_reply의 매개변수는 바꾸지 않는다. webDiagnostics는 기존 p_usage 안의 선택 키이므로
-- 이 마이그레이션 적용 뒤에도 현재 설치된 작업자(e2e1cab)의 저장 호출은 그대로 성공하고 web_diagnostics는 null이다.
-- 반대로 새 작업자가 이 마이그레이션 전에 실행돼도 기존 함수가 모르는 키를 무시하므로 저장은 실패하지 않는다.
-- 채팅 홈(chat_agent_replies)은 외부 검색을 하지 않으므로 열을 더하지 않는다.

alter table private.analysis_agent_replies
  add column web_diagnostics jsonb
    check (web_diagnostics is null or (
      jsonb_typeof(web_diagnostics) = 'object'
      and jsonb_typeof(web_diagnostics->'code') = 'string'
      and pg_column_size(web_diagnostics) <= 512
    ));

comment on column private.analysis_agent_replies.web_diagnostics is
  '외부 검색 진단(Q-66): code와 정수(elapsedMs, completedSubcalls, incompleteSubcalls, citedPassages, httpStatus)만 저장한다.';

-- 허용 키의 코드·정수만 다시 조립한다. code가 없거나 형식이 틀리면 null이다.
create function private.agent_web_diagnostics(p_value jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  result jsonb;
  item record;
  bounds constant jsonb := jsonb_build_object(
    'elapsedMs', jsonb_build_array(0, 600000),
    'completedSubcalls', jsonb_build_array(0, 100),
    'incompleteSubcalls', jsonb_build_array(0, 100),
    'citedPassages', jsonb_build_array(0, 100),
    'httpStatus', jsonb_build_array(100, 599)
  );
  num integer;
begin
  if p_value is null or jsonb_typeof(p_value) <> 'object'
    or jsonb_typeof(p_value->'code') is distinct from 'string'
    or (p_value->>'code') !~ '\A[a-z][a-z0-9_]{1,47}\Z' then
    return null;
  end if;
  result := jsonb_build_object('code', p_value->>'code');
  for item in select key, value from jsonb_each(p_value) where key <> 'code' loop
    if bounds ? item.key and jsonb_typeof(item.value) = 'number' and (item.value #>> '{}') ~ '\A[0-9]{1,6}\Z' then
      num := (item.value #>> '{}')::integer;
      if num between (bounds->item.key->>0)::integer and (bounds->item.key->>1)::integer then
        result := result || jsonb_build_object(item.key, num);
      end if;
    end if;
  end loop;
  return result;
end;
$$;

revoke all on function private.agent_web_diagnostics(jsonb) from public, anon, authenticated, service_role;

-- 직전 정의: 20261126140000_analysis_agent_replies.sql
-- Q-66: 매개변수는 그대로 두고 p_usage.webDiagnostics(선택)를 web_diagnostics 열에 저장한다.
create or replace function public.complete_agent_reply(
  p_reply_id uuid,
  p_generation integer,
  p_lease_token uuid,
  p_status text,
  p_intent text default null,
  p_answer text default null,
  p_citations jsonb default '[]'::jsonb,
  p_proposal jsonb default null,
  p_usage jsonb default '{}'::jsonb,
  p_validation jsonb default '{}'::jsonb,
  p_prompt_version text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  lookup_analysis uuid;
  lookup_user uuid;
  lookup_turn uuid;
  analysis_row public.analyses%rowtype;
  turn_row private.analysis_chat_turns%rowtype;
  reply_row private.analysis_agent_replies%rowtype;
  base_run private.analysis_runs%rowtype;
  comp_row private.comparison_results%rowtype;
  final_status text := p_status;
  trimmed_answer text := null;
  clean_citations jsonb := '[]'::jsonb;
  val_status text;
  val_reasons text[] := '{}';
  in_tok integer := null;
  out_tok integer := null;
  reason_tok integer := null;
  lat_ms integer := null;
  est_cost numeric(14,8) := null;
  price_date date := null;
  web_diag jsonb := null;
  proposal_patch jsonb := null;
  prepared record;
  attached boolean := false;
begin
  if p_reply_id is null or p_generation is null or p_generation < 1 or p_lease_token is null
    or p_status is null or p_status not in ('answered','rejected') then
    raise exception 'invalid_agent_completion' using errcode = '22023';
  end if;
  if p_prompt_version is not null and char_length(p_prompt_version) not between 1 and 80 then
    raise exception 'invalid_agent_completion' using errcode = '22023';
  end if;
  if (p_citations is not null and private.comparison_contains_raw_payload(p_citations))
    or (p_proposal is not null and private.comparison_contains_raw_payload(p_proposal))
    or (p_usage is not null and private.comparison_contains_raw_payload(p_usage))
    or (p_validation is not null and private.comparison_contains_raw_payload(p_validation)) then
    raise exception 'invalid_agent_completion' using errcode = '22023';
  end if;

  -- 교착 방지를 위해 analyses -> analysis_chat_turns -> analysis_agent_replies 순으로 잠근다.
  select ar.analysis_id, ar.user_id, ar.turn_id into lookup_analysis, lookup_user, lookup_turn
    from private.analysis_agent_replies ar
    where ar.id = p_reply_id;
  if not found then
    raise exception 'agent_reply_not_found' using errcode = 'PT404';
  end if;

  select * into analysis_row from public.analyses a
    where (a.id, a.user_id) = (lookup_analysis, lookup_user) for no key update;
  if not found then
    raise exception 'agent_reply_not_found' using errcode = 'PT404';
  end if;

  select * into turn_row from private.analysis_chat_turns t
    where t.id = lookup_turn for update;
  if not found then
    raise exception 'agent_reply_not_found' using errcode = 'PT404';
  end if;

  reply_row := private.lock_leased_agent_reply(p_reply_id, p_generation, p_lease_token);

  -- 사용량 메타데이터 추출
  if p_usage is not null and jsonb_typeof(p_usage) = 'object' then
    if jsonb_typeof(p_usage->'inputTokens') = 'number' then in_tok := (p_usage->>'inputTokens')::integer; end if;
    if jsonb_typeof(p_usage->'outputTokens') = 'number' then out_tok := (p_usage->>'outputTokens')::integer; end if;
    if jsonb_typeof(p_usage->'reasoningTokens') = 'number' then reason_tok := (p_usage->>'reasoningTokens')::integer; end if;
    if jsonb_typeof(p_usage->'latencyMs') = 'number' then lat_ms := (p_usage->>'latencyMs')::integer; end if;
    if jsonb_typeof(p_usage->'estimatedCostUsd') in ('string','number')
      and (p_usage->>'estimatedCostUsd') ~ '\A(?:0|[1-9][0-9]*)(?:\.[0-9]{1,8})?\Z' then
      est_cost := (p_usage->>'estimatedCostUsd')::numeric(14,8);
    end if;
    if jsonb_typeof(p_usage->'pricingAsOf') = 'string' then
      price_date := private.law_reference_iso_date(p_usage->>'pricingAsOf');
    end if;
    -- Q-66: 외부 검색 진단은 선택 키다. 검증된 코드·정수만 남기고 형식이 틀리면 버린다(답변 저장은 막지 않는다).
    web_diag := private.agent_web_diagnostics(p_usage->'webDiagnostics');
  end if;

  if p_validation is not null and jsonb_typeof(p_validation) = 'object'
    and jsonb_typeof(p_validation->'reasons') = 'array' then
    select coalesce(array_agg(r.val), '{}'::text[]) into val_reasons
      from jsonb_array_elements_text(p_validation->'reasons') as r(val)
      where char_length(r.val) between 1 and 120;
  end if;

  if final_status = 'answered' then
    if p_intent is null or p_intent not in ('inclusion','holds','scope','price','period','change_period','change_conditions','help')
      or p_answer is null or p_answer ~ '[\u0001-\u0009\u000B-\u001F\u007F]' then
      raise exception 'invalid_agent_completion' using errcode = '22023';
    end if;
    trimmed_answer := btrim(p_answer);
    if char_length(trimmed_answer) not between 1 and 2000 then
      raise exception 'invalid_agent_completion' using errcode = '22023';
    end if;
    if p_citations is not null then
      if not private.valid_agent_citations(p_citations) then
        raise exception 'invalid_agent_completion' using errcode = '22023';
      end if;
      clean_citations := p_citations;
    end if;
    val_status := 'passed';

    -- LLM 제안이 포함된 경우 서버 조건 변경 검증 함수를 그대로 거쳐 승인 대기(pending)로만 첨부한다.
    if p_proposal is not null and p_proposal <> 'null'::jsonb then
      if jsonb_typeof(p_proposal) <> 'object' then
        final_status := 'rejected';
        val_status := 'rejected';
        val_reasons := array_append(val_reasons, 'server_invalid_proposal_shape');
      else
        if p_proposal->>'kind' = 'period' and jsonb_typeof(p_proposal->'period') = 'object' then
          proposal_patch := jsonb_build_object('period', p_proposal->'period');
        elsif p_proposal->>'kind' = 'conditions' and jsonb_typeof(p_proposal->'conditions') = 'object' then
          proposal_patch := p_proposal->'conditions';
        else
          final_status := 'rejected';
          val_status := 'rejected';
          val_reasons := array_append(val_reasons, 'server_invalid_proposal_shape');
        end if;
      end if;

      if final_status = 'answered' and proposal_patch is not null then
        if turn_row.proposal_status is not null then
          -- 기존 턴에 이미 사용자/규칙 기반 제안이 있으면 덮어쓰지 않고 일치 여부만 확인한다.
          if not (
            (turn_row.intent = 'change_period'
              and proposal_patch = jsonb_build_object(
                'period', jsonb_build_object(
                  'start', to_char(turn_row.proposed_start, 'YYYY-MM-DD'),
                  'end', to_char(turn_row.proposed_end, 'YYYY-MM-DD')
                )
              ))
            or (turn_row.intent = 'change_conditions' and proposal_patch = turn_row.proposed_conditions)
          ) then
            final_status := 'rejected';
            val_status := 'rejected';
            val_reasons := array_append(val_reasons, 'proposal_conflict_with_existing_turn');
          end if;
        else
          select * into base_run from private.analysis_runs r where r.id = reply_row.base_run_id;
          select * into comp_row from private.comparison_results c where c.run_id = reply_row.base_run_id;
          begin
            select * into prepared from private.prepare_validated_condition_proposal(
              reply_row.user_id, analysis_row, base_run, comp_row.result, proposal_patch
            );
            update private.analysis_chat_turns
              set intent = 'change_conditions',
                  proposed_conditions = prepared.norm_proposed,
                  previous_conditions = prepared.norm_previous,
                  effective_conditions = prepared.norm_effective,
                  proposal_status = 'pending'
              where id = turn_row.id;
            attached := true;
          exception when others then
            final_status := 'rejected';
            val_status := 'rejected';
            val_reasons := array_append(val_reasons, 'server_proposal_validation_failed');
          end;
        end if;
      end if;
    end if;

    if final_status = 'rejected' then
      trimmed_answer := null;
      clean_citations := '[]'::jsonb;
      attached := false;
    end if;
  else
    val_status := 'rejected';
    trimmed_answer := null;
    clean_citations := '[]'::jsonb;
  end if;

  update private.analysis_agent_replies
    set status = final_status,
        prompt_version = coalesce(p_prompt_version, prompt_version),
        lease_token = null,
        lease_expires_at = null,
        resolved_intent = case when final_status = 'answered' then p_intent else null end,
        answer_text = trimmed_answer,
        citations = clean_citations,
        proposal_attached = attached,
        input_tokens = in_tok,
        output_tokens = out_tok,
        reasoning_tokens = reason_tok,
        latency_ms = lat_ms,
        estimated_cost_usd = est_cost,
        pricing_as_of = price_date,
        web_diagnostics = web_diag,
        validation_status = val_status,
        validation_reasons = val_reasons,
        completed_at = clock_timestamp()
    where id = reply_row.id;

  return jsonb_build_object(
    'replyId', reply_row.id,
    'turnId', reply_row.turn_id,
    'status', final_status,
    'proposalAttached', attached,
    'validationStatus', val_status,
    'validationReasons', to_jsonb(val_reasons)
  );
end;
$$;

-- create or replace는 기존 권한을 유지하지만, 같은 경계를 명시한다.
revoke all on function public.complete_agent_reply(uuid,integer,uuid,text,text,text,jsonb,jsonb,jsonb,jsonb,text)
  from public, anon, authenticated, service_role;
grant execute on function public.complete_agent_reply(uuid,integer,uuid,text,text,text,jsonb,jsonb,jsonb,jsonb,text)
  to service_role;

notify pgrst, 'reload schema';
