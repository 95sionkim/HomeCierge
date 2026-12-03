-- 채팅 홈 공고명 키워드 질문 라우팅(2026-12-03 운영 검증 2b).
-- '대광로제비앙 모아엘가 분양 일정 알려줘'처럼 질문형이라 규칙 분류가 help로 보내던 메시지 중,
-- 서버(classifyChatInput)가 공고명 키워드 후보(p_action='help', p_mode='name', p_query=키워드)를 넘기면
-- 키워드가 공식 지역 이름이 아니고 게시 공고명과 1건 이상 일치할 때만 lookup으로 기록한다.
-- 일치 규칙과 건수는 20261203090000의 name 조회(TS evaluateNoticeLookup·Python lookup_notices와 동일)를 그대로 쓴다.

-- 단어가 공식 지역(시·도 약칭, 시·군·구·읍·면·동 이름과 그 행정 접미사를 뗀 이름) 이름인지 확인한다.
create function private.chat_lookup_has_region_word(p_tokens text[])
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1
    from unnest(coalesce(p_tokens, '{}'::text[])) as t(token)
    where t.token = any(array['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기', '강원',
                              '충북', '충남', '전북', '전남', '경북', '경남', '제주', '수도권'])
       or exists (
         select 1
         from private.profile_region_catalog r
         cross join lateral regexp_split_to_table(lower(normalize(r.name, NFC)), '[[:space:]]+') as w(word)
         where w.word = any(array[t.token, t.token || '특별시', t.token || '광역시', t.token || '특별자치시',
                                  t.token || '특별자치도', t.token || '도', t.token || '시', t.token || '군',
                                  t.token || '구', t.token || '읍', t.token || '면', t.token || '동', t.token || '가'])
       )
  );
$$;

-- 직전 정의: supabase/migrations/20261203090000_agent_data_access.sql
create or replace function private.post_chat_message(
  p_chat_id uuid,
  p_request_key uuid,
  p_message text,
  p_action text,
  p_query text default null,
  p_mode text default null
)
returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  owner_id uuid := private.chat_home_owner();
  clean_message text;
  clean_query text;
  compact_query text;
  lookup_tokens text[];
  chat_row public.chats%rowtype;
  existing_user public.chat_messages%rowtype;
  existing_assistant public.chat_messages%rowtype;
  existing_reply private.chat_agent_replies%rowtype;
  user_row public.chat_messages%rowtype;
  assistant_row public.chat_messages%rowtype;
  queued_reply private.chat_agent_replies%rowtype;
  cfg private.agent_settings%rowtype;
  assistant_text text;
  published jsonb;
  dir_names jsonb := '{}'::jsonb;
  has_region_codes boolean := false;
  window_start text;
  window_end text;
  observed_kst text;
  match_count integer := 0;
  same_title_groups integer := 0;
  query_label text;
  coverage_complete boolean := false;
  scope_label text;
  user_ts timestamptz;
  assistant_ts timestamptz;
  reply_json jsonb := null;
  effective_action text := p_action;
  keyword_candidate boolean := false;
  help_text constant text := '공고명이나 10자리 공고번호를 입력하시면 게시된 청약홈 공유 색인에서 회차를 구별해 찾아 드립니다. 접수 중인 공고는 오늘의 청약에서, 희망 지역·예산 조건 탐색은 맞춤 검색에서 이용하실 수 있습니다. 개인 청약 자격 판정이나 가격 전망은 제공하지 않습니다.';
begin
  if p_chat_id is null or p_request_key is null then
    raise exception 'invalid_chat_message_input' using errcode = '22023';
  end if;
  clean_message := private.normalize_chat_message(p_message);

  if p_action is null or p_action not in ('lookup', 'help', 'pdf_guide') then
    raise exception 'invalid_chat_message_action' using errcode = '22023';
  end if;

  if p_action = 'lookup' then
    if p_mode is null or p_mode not in ('name', 'number') then
      raise exception 'invalid_chat_lookup_mode' using errcode = '22023';
    end if;
    clean_query := private.normalize_chat_title(p_query);
    if char_length(clean_query) > 120 then
      raise exception 'invalid_chat_lookup_query' using errcode = '22023';
    end if;
    if p_mode = 'number' and clean_query !~ '\A[0-9]{1,10}\Z' then
      raise exception 'invalid_chat_lookup_query' using errcode = '22023';
    end if;
  elsif p_action = 'help' and p_mode = 'name' and p_query is not null then
    -- 공고명 키워드 후보: 메시지에서 다시 뽑은 단어(1~4개)와 같을 때만 후보로 본다. 다르면 일반 안내로 처리한다.
    lookup_tokens := private.chat_lookup_keywords(clean_message);
    clean_query := array_to_string(lookup_tokens, ' ');
    keyword_candidate := cardinality(lookup_tokens) between 1 and 4
      and char_length(clean_query) <= 120
      and clean_query = btrim(regexp_replace(normalize(p_query, NFC), '[[:space:]]+', ' ', 'g'));
  else
    if p_query is not null or p_mode is not null then
      raise exception 'invalid_chat_message_input' using errcode = '22023';
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('homecierge:chats:' || owner_id::text, 0));

  select * into chat_row
    from public.chats c
    where (c.id, c.user_id) = (p_chat_id, owner_id)
    for update;
  if not found then
    raise exception 'chat_not_found' using errcode = 'PT404';
  end if;

  select * into existing_user
    from public.chat_messages m
    where (m.user_id, m.chat_id, m.role, m.request_key) = (owner_id, p_chat_id, 'user', p_request_key);
  if found then
    if existing_user.content is distinct from clean_message then
      raise exception 'chat_request_conflict' using errcode = 'PT409';
    end if;
    select * into existing_assistant
      from public.chat_messages m
      where (m.user_id, m.chat_id, m.role, m.request_key) = (owner_id, p_chat_id, 'assistant', p_request_key);
    select * into existing_reply
      from private.chat_agent_replies ar
      where ar.user_message_id = existing_user.id and ar.user_id = owner_id;
    reply_json := case when existing_reply.id is not null then private.chat_agent_reply_json(existing_reply, owner_id) else null end;
    if keyword_candidate and existing_assistant.content is distinct from help_text then
      effective_action := 'lookup';
    end if;
    return jsonb_build_object(
      'contractVersion', 'chat-message/v1',
      'chatId', p_chat_id,
      'action', effective_action,
      'lookupQuery', case when effective_action = 'lookup'
        then jsonb_build_object('query', clean_query, 'mode', p_mode) else null end,
      'userMessage', jsonb_build_object(
        'id', existing_user.id,
        'role', existing_user.role,
        'content', existing_user.content,
        'createdAt', existing_user.created_at,
        'agentReply', reply_json
      ),
      'assistantMessage', case when existing_assistant.id is not null then jsonb_build_object(
        'id', existing_assistant.id,
        'role', existing_assistant.role,
        'content', existing_assistant.content,
        'createdAt', existing_assistant.created_at
      ) else null end,
      'agentReply', reply_json
    );
  end if;

  if exists (
    select 1 from public.chat_messages m
    where (m.user_id, m.chat_id, m.request_key) = (owner_id, p_chat_id, p_request_key)
  ) then
    raise exception 'chat_request_conflict' using errcode = 'PT409';
  end if;

  -- 공식 지역 이름(별칭·접미사 생략 포함) 단어가 있으면 지역·예산 추천 질문일 수 있어 공고명 조회로 바꾸지 않는다.
  if keyword_candidate and not private.chat_lookup_has_region_word(lookup_tokens) then
    effective_action := 'lookup';
  end if;

  if effective_action = 'help' then
    assistant_text := help_text;
  elsif p_action = 'pdf_guide' then
    assistant_text := '공고 PDF 보완은 공고와 주택형을 먼저 고른 뒤 분석 화면에서 진행할 수 있습니다. 먼저 공고명이나 10자리 공고번호를 입력해 검토할 회차를 찾아 주세요.';
  else
    select p.index_value, p.region_names
      into published, dir_names
      from private.notice_directory_publication p
      limit 1;
    if not found then
      select i.index_value
        into published
        from private.notice_search_index i
        limit 1;
      dir_names := '{}'::jsonb;
    end if;
    dir_names := coalesce(dir_names, '{}'::jsonb);

    if not private.comparison_sources_permitted(array['applyhome_apt', 'applyhome_remainder', 'mois_legal_region_codes']) then
      assistant_text := '현재 공고 목록 출처의 표시 권한을 확인 중이어서 공고 찾기를 보류했습니다. 출처 권한이 확인된 뒤 다시 시도해 주세요.';
    elsif published is null
      or not coalesce(private.notice_search_is_fresh(private.notice_search_epoch(published->>'observedAt')), false) then
      assistant_text := '최근 게시된 공고 색인을 준비 중이어서 공고 찾기를 실행할 수 없습니다. 잠시 후 다시 시도하거나 오늘의 청약에서 수집 상태를 확인해 주세요.';
    else
      window_start := replace(published#>>'{publicationWindow,start}', '-', '.');
      window_end := replace(published#>>'{publicationWindow,end}', '-', '.');
      observed_kst := to_char((published->>'observedAt')::timestamptz at time zone 'Asia/Seoul', 'YYYY.MM.DD HH24:MI') || ' KST';
      query_label := case when p_mode = 'number' then '공고번호 ' || clean_query else '‘' || clean_query || '’' end;
      coverage_complete := published#>>'{coverage,status}' = 'complete';
      scope_label := '모집공고일 ' || window_start || '–' || window_end || ', 관측 시각 ' || observed_kst;

      if p_mode = 'number' then
        with matched as (
          select n.value as item
          from jsonb_array_elements(published->'notices') as n(value)
          where n.value->>'kind' is distinct from 'unsupported'
            and (
              (char_length(clean_query) = 10 and (n.value->>'noticeNo' = clean_query or n.value->>'houseManageNo' = clean_query))
              or (char_length(clean_query) < 10 and (
                strpos(coalesce(n.value->>'noticeNo', ''), clean_query) > 0
                or strpos(coalesce(n.value->>'houseManageNo', ''), clean_query) > 0
              ))
            )
        )
        select
          count(*)::integer,
          (select count(*)::integer from (
            select regexp_replace(normalize(item->>'title', NFC), '^[[:space:]]+|[[:space:]]+$', '', 'g') as t
            from matched where item->>'title' is not null
            group by regexp_replace(normalize(item->>'title', NFC), '^[[:space:]]+|[[:space:]]+$', '', 'g')
            having count(*) > 1
          ) dup)
          into match_count, same_title_groups
          from matched;
      else
        has_region_codes := jsonb_typeof(published->'regionCodes') = 'array'
          and jsonb_array_length(published->'regionCodes') > 0;
        lookup_tokens := private.chat_lookup_keywords(clean_query);
        compact_query := regexp_replace(lower(normalize(clean_query, NFC)), '[[:space:]]+', '', 'g');
        with notices as (
          select
            n.value as item,
            (
              n.value->>'regionCode' is not null
              and has_region_codes
              and not coalesce((n.value->'reasonCodes') ? 'region_unverified', false)
            ) as region_verified
          from jsonb_array_elements(published->'notices') as n(value)
          where n.value->>'kind' is distinct from 'unsupported'
        ), matched as (
          select item
          from notices
          where private.chat_lookup_name_matches(
            lookup_tokens,
            compact_query,
            item->>'title',
            case when region_verified then dir_names->>(item->>'regionCode') else null end,
            case when region_verified then null else item->>'addressRegion' end
          )
        )
        select
          count(*)::integer,
          (select count(*)::integer from (
            select regexp_replace(normalize(item->>'title', NFC), '^[[:space:]]+|[[:space:]]+$', '', 'g') as t
            from matched where item->>'title' is not null
            group by regexp_replace(normalize(item->>'title', NFC), '^[[:space:]]+|[[:space:]]+$', '', 'g')
            having count(*) > 1
          ) dup)
          into match_count, same_title_groups
          from matched;
      end if;

      if match_count = 0 and not coverage_complete then
        assistant_text := '공유 색인(' || scope_label || ')의 공고 수집이 완전하지 않아 ' || query_label
          || '에 해당하는 공고가 없다고 확정할 수 없습니다. 누락된 회차가 있을 수 있으니 오늘의 청약에서 수집 상태를 확인하거나 잠시 후 다시 찾아 주세요.';
      elsif match_count = 0 then
        assistant_text := '조회 범위(' || scope_label || ') 안에서 '
          || query_label || '에 해당하는 공고를 찾지 못했습니다. 이 기간 밖의 회차는 현재 조회 범위 밖입니다.';
      elsif same_title_groups > 0 then
        assistant_text := query_label || ' 검색 결과 총 ' || match_count
          || '건을 찾았습니다. 같은 이름의 다른 회차가 포함되어 있어 합치지 않았습니다. 공고일·공고번호·주택관리번호·유형·접수 상태를 확인해 회차를 고르세요. (조회 범위: '
          || scope_label || ')';
      else
        assistant_text := query_label || ' 검색 결과 ' || match_count
          || '건을 찾았습니다. 공고일·공고번호·유형을 확인해 검토할 회차를 고른 뒤 주택형을 선택하세요. (조회 범위: '
          || scope_label || ')';
      end if;
      if match_count > 0 and not coverage_complete then
        assistant_text := assistant_text || ' 공유 색인의 공고 수집이 완전하지 않아 누락된 회차가 있을 수 있습니다.';
      end if;
    end if;
    -- 키워드 후보는 게시 공고명과 1건 이상 맞을 때만 lookup으로 남긴다(출처 제한·색인 미준비·0건이면 일반 안내).
    if keyword_candidate and match_count = 0 then
      effective_action := 'help';
      assistant_text := help_text;
    end if;
  end if;

  user_ts := clock_timestamp();
  insert into public.chat_messages(user_id, chat_id, role, content, created_at, request_key)
    values (owner_id, p_chat_id, 'user', clean_message, user_ts, p_request_key)
    returning * into user_row;

  assistant_ts := greatest(clock_timestamp(), user_ts);
  insert into public.chat_messages(user_id, chat_id, role, content, created_at, request_key)
    values (owner_id, p_chat_id, 'assistant', assistant_text, assistant_ts, p_request_key)
    returning * into assistant_row;

  select * into cfg from private.agent_settings where singleton is true;
  if found and cfg.enabled is true then
    insert into private.chat_agent_replies(
      user_message_id, assistant_message_id, chat_id, user_id, original_action, status, model
    ) values (
      user_row.id, assistant_row.id, p_chat_id, owner_id, effective_action, 'queued', cfg.model
    )
    returning * into queued_reply;
    reply_json := private.chat_agent_reply_json(queued_reply, owner_id);
  end if;

  update public.chats c
    set updated_at = assistant_ts
    where (c.id, c.user_id) = (p_chat_id, owner_id);

  return jsonb_build_object(
    'contractVersion', 'chat-message/v1',
    'chatId', p_chat_id,
    'action', effective_action,
    'lookupQuery', case when effective_action = 'lookup'
      then jsonb_build_object('query', clean_query, 'mode', p_mode) else null end,
    'userMessage', jsonb_build_object(
      'id', user_row.id,
      'role', user_row.role,
      'content', user_row.content,
      'createdAt', user_row.created_at,
      'agentReply', reply_json
    ),
    'assistantMessage', jsonb_build_object(
      'id', assistant_row.id,
      'role', assistant_row.role,
      'content', assistant_row.content,
      'createdAt', assistant_row.created_at
    ),
    'agentReply', reply_json
  );
end;
$$;

revoke all on function
  private.chat_lookup_has_region_word(text[]),
  private.post_chat_message(uuid, uuid, text, text, text, text)
from public, anon, authenticated, service_role;

grant execute on function
  private.post_chat_message(uuid, uuid, text, text, text, text)
to authenticated;
