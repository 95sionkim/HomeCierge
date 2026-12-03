-- 2026-12-03 요청: 분석 대화가 분석에 쓴 공식 공고문 자료를 읽고, 채팅 홈이 게시 공고의 입주 예정월·주택형 면적·
-- API 최고 분양가와 공고명 키워드 회차를 읽게 한다. 출처 권한(llm_permission)과 임대 확인은 기존 문맥 함수를 그대로 쓴다.

-- 1) 분석 대화: 공식 공고문 구조화 자료(noticeDocument)
-- 같은 수집본의 공식 청약홈 첨부(source=official, accepted, 출처 확인)에서 나온 값만 넣는다. 업로드 보완 문서는 넣지 않는다.
-- pdf는 작업자가 같은 판본을 다시 받아 원문을 확인할 때만 쓴다. 작업자는 이 값을 모델 입력에서 뺀다.
create function private.analysis_notice_document(p_reply_id uuid, p_context jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  run_row record;
  catalog jsonb;
  official jsonb;
  complex_info jsonb;
  rooms jsonb;
  schedules jsonb;
  pdf jsonb;
  target_model text := p_context#>>'{comparison,target,modelNo}';
  document jsonb;
begin
  if not coalesce((p_context#>'{llmSourcePolicy,allowedSources}') ? 'applyhome_notice_pdf', false)
     or not private.source_llm_allowed('applyhome_notice_pdf')
     or not private.comparison_sources_permitted(array['applyhome_notice_pdf']) then
    return null;
  end if;

  select r.id as run_id, r.snapshot_id, p.projection->'catalog' as catalog
    into run_row
  from private.analysis_agent_replies reply
  join private.analysis_runs r on (r.id, r.analysis_id, r.user_id) = (reply.base_run_id, reply.analysis_id, reply.user_id)
  join public.analysis_input_snapshots s on (s.id, s.analysis_id, s.user_id) = (r.snapshot_id, r.analysis_id, r.user_id)
  join private.comparison_evidence_projections p on (p.run_id, p.snapshot_id) = (r.id, r.snapshot_id) and p.format_version = 1
  where reply.id = p_reply_id and r.status = 'finished' and s.data_origin = 'collected';
  if not found or jsonb_typeof(run_row.catalog) is distinct from 'object' then
    return null;
  end if;
  catalog := run_row.catalog;

  select coalesce(jsonb_agg(jsonb_build_object('id', d->>'id', 'version', d->>'version') order by d->>'id', d->>'version'), '[]'::jsonb)
    into official
  from jsonb_array_elements(case when jsonb_typeof(catalog->'documents') = 'array' then catalog->'documents' else '[]'::jsonb end) as docs(d)
  where d->>'source' = 'official' and d->>'status' = 'accepted' and d->>'originCheck' = 'confirmed'
    and d->>'id' ~ '\Aapplyhome:[0-9]{1,20}:[0-9]{1,20}:[0-9]{1,20}:[0-9]{1,20}\Z'
    and d->>'version' ~ '\Asha256:[0-9a-f]{64}\Z'
    and jsonb_typeof(catalog->'target') = 'object'
    and d->'houseManageNo' = catalog#>'{target,houseManageNo}'
    and d->'noticeNo' = catalog#>'{target,noticeNo}'
    and d->'edition' = catalog#>'{target,edition}';
  if jsonb_array_length(official) = 0 then
    return null;
  end if;

  if jsonb_typeof(catalog->'complexInfo') = 'object'
     and catalog#>>'{complexInfo,status}' in ('confirmed', 'partial')
     and jsonb_typeof(catalog#>'{complexInfo,evidence,document}') = 'string'
     and jsonb_typeof(catalog#>'{complexInfo,evidence,version}') = 'string'
     and official @> jsonb_build_array(jsonb_build_object(
       'id', catalog#>'{complexInfo,evidence,document}',
       'version', catalog#>'{complexInfo,evidence,version}')) then
    complex_info := jsonb_strip_nulls(jsonb_build_object(
      'status', catalog#>'{complexInfo,status}',
      'page', catalog#>'{complexInfo,evidence,page}',
      'fields', (
        select jsonb_agg(jsonb_build_object('label', left(f->>'label', 60), 'value', left(f->>'value', 300)) order by pos)
        from jsonb_array_elements(case when jsonb_typeof(catalog#>'{complexInfo,fields}') = 'array'
          then catalog#>'{complexInfo,fields}' else '[]'::jsonb end) with ordinality as fields(f, pos)
        where jsonb_typeof(f->'label') = 'string' and jsonb_typeof(f->'value') = 'string'
      ),
      'schedule', (
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'label', left(e->>'label', 60), 'value', left(e->>'value', 120),
          'date', case when e->>'date' ~ '\A[0-9]{4}-[0-9]{2}-[0-9]{2}\Z' then e->'date' end)) order by pos)
        from jsonb_array_elements(case when jsonb_typeof(catalog#>'{complexInfo,schedule}') = 'array'
          then catalog#>'{complexInfo,schedule}' else '[]'::jsonb end) with ordinality as entries(e, pos)
        where jsonb_typeof(e->'label') = 'string'
      ),
      'inquiry', case when jsonb_typeof(catalog#>'{complexInfo,inquiry,value}') = 'string' then jsonb_build_object(
        'label', left(catalog#>>'{complexInfo,inquiry,label}', 60), 'value', left(catalog#>>'{complexInfo,inquiry,value}', 120)) end
    ));
  end if;

  -- 호실별 가격 구성: 분양가·필수 옵션 근거가 모두 수락된 공식 문서 판본인 확인 호실, 최대 40개
  select jsonb_agg(item order by ord) into rooms from (
    select ord, jsonb_strip_nulls(jsonb_build_object(
      'room', r->'room',
      'houseType', r->'houseType',
      'salePriceWon', r#>'{salePrice,won}',
      'salePriceItems', (
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', i->'key', 'label', i->'label', 'won', i->'won')) order by ipos)
        from jsonb_array_elements(case when jsonb_typeof(r#>'{salePrice,components,items}') = 'array'
          then r#>'{salePrice,components,items}' else '[]'::jsonb end) with ordinality as items(i, ipos)
        where i->>'won' ~ '\A[0-9]{1,15}\Z'
      ),
      'requiredOptionsWon', r#>'{requiredOptions,won}',
      'requiredOptionItems', (
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', i->'key', 'label', i->'label', 'won', i->'won')) order by ipos)
        from jsonb_array_elements(case when jsonb_typeof(r#>'{requiredOptions,components,items}') = 'array'
          then r#>'{requiredOptions,components,items}' else '[]'::jsonb end) with ordinality as items(i, ipos)
        where i->>'won' ~ '\A[0-9]{1,15}\Z'
      ),
      'subtotalWon', r#>'{subtotal,won}',
      'page', r#>'{salePrice,evidence,0,page}'
    )) as item
    from jsonb_array_elements(case when jsonb_typeof(catalog->'rooms') = 'array' then catalog->'rooms' else '[]'::jsonb end)
      with ordinality as room_rows(r, ord)
    where r->>'status' = 'confirmed'
      and (target_model is null or r->>'modelNo' = target_model)
      and jsonb_typeof(r#>'{salePrice,evidence}') = 'array' and jsonb_array_length(r#>'{salePrice,evidence}') > 0
      and jsonb_typeof(r#>'{requiredOptions,evidence}') = 'array' and jsonb_array_length(r#>'{requiredOptions,evidence}') > 0
      and not exists (
        select 1
        from jsonb_array_elements((r#>'{salePrice,evidence}') || (r#>'{requiredOptions,evidence}')) as ev(e)
        where jsonb_typeof(e) <> 'object'
          or jsonb_typeof(e->'document') <> 'string'
          or jsonb_typeof(e->'version') <> 'string'
          or not (official @> jsonb_build_array(jsonb_build_object('id', e->'document', 'version', e->'version')))
      )
    order by ord
    limit 40
  ) selected;

  -- 납부 일정: 선택 주택형의 확인 일정(비어 있지 않은 공식 판본 근거) 중 합계가 가장 작은 호실과 가장 큰 호실만 넣는다.
  if target_model is not null then
    with candidate as (
      select s.val, s.ord
      from private.analysis_funding_schedule_snapshots f
      cross join lateral jsonb_array_elements(f.schedules) with ordinality as s(val, ord)
      where f.snapshot_id = run_row.snapshot_id
        and s.val->>'modelNo' = target_model and s.val->>'status' = 'confirmed'
        and jsonb_typeof(s.val->'evidence') = 'array' and jsonb_array_length(s.val->'evidence') > 0
        and not exists (
          select 1 from jsonb_array_elements(s.val->'evidence') as ev(e)
          where jsonb_typeof(e) <> 'object'
            or jsonb_typeof(e->'document') <> 'string'
            or jsonb_typeof(e->'version') <> 'string'
            or not (official @> jsonb_build_array(jsonb_build_object('id', e->'document', 'version', e->'version')))
        )
        and not exists (
          select 1
          from jsonb_array_elements(case when jsonb_typeof(s.val->'installments') = 'array'
            then s.val->'installments' else '[]'::jsonb end) as ins(inst)
          cross join lateral jsonb_array_elements(case when jsonb_typeof(inst#>'{timing,evidence}') = 'array'
            then inst#>'{timing,evidence}' else '[]'::jsonb end) as tev(e)
          where jsonb_typeof(e) <> 'object'
            or jsonb_typeof(e->'document') <> 'string'
            or jsonb_typeof(e->'version') <> 'string'
            or not (official @> jsonb_build_array(jsonb_build_object('id', e->'document', 'version', e->'version')))
        )
    ), room_totals as (
      select val->>'room' as room, sum((val->>'totalWon')::numeric) as total
      from candidate where val->>'totalWon' ~ '\A[0-9]{1,15}\Z' and jsonb_typeof(val->'room') = 'string'
      group by 1
    ), chosen as (
      (select room from room_totals order by total, room limit 1)
      union
      (select room from room_totals order by total desc, room limit 1)
    )
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'room', c.val->'room',
      'item', c.val->'item',
      'totalWon', c.val->'totalWon',
      'page', c.val#>'{evidence,0,page}',
      'installments', (
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'stage', inst->'stage', 'won', inst->'won',
          'date', case when inst#>>'{timing,date}' ~ '\A[0-9]{4}-[0-9]{2}-[0-9]{2}\Z' then inst#>'{timing,date}' end,
          'trigger', inst#>'{timing,trigger}', 'dateStatus', inst#>'{timing,dateStatus}')) order by ipos)
        from jsonb_array_elements(case when jsonb_typeof(c.val->'installments') = 'array'
          then c.val->'installments' else '[]'::jsonb end) with ordinality as installments(inst, ipos)
      )
    )) order by c.ord)
      into schedules
    from candidate c
    where c.val->>'room' in (select room from chosen);
  end if;

  if catalog#>>'{notice,link,kind}' = 'notice_page' and catalog#>>'{notice,link,status}' = 'reported'
     and catalog#>>'{notice,link,value}' ~ '\Ahttps://www\.applyhome\.co\.kr/ai/aia/selectAPT(LttotPblancDetail|RemndrLttotPblancDetailView)\.do\?[^[:space:][:cntrl:]]+\Z'
     and char_length(catalog#>>'{notice,link,value}') <= 2048
     and jsonb_typeof(catalog->'target') = 'object'
     and catalog#>>'{target,houseManageNo}' ~ '\A[0-9]{1,20}\Z'
     and catalog#>>'{target,noticeNo}' ~ '\A[0-9]{1,20}\Z'
     and jsonb_typeof(catalog#>'{target,edition}') = 'string'
     and btrim(catalog#>>'{target,edition}') <> '' then
    pdf := jsonb_build_object(
      'target', jsonb_build_object(
        'houseManageNo', catalog#>>'{target,houseManageNo}',
        'noticeNo', catalog#>>'{target,noticeNo}',
        'edition', catalog#>>'{target,edition}'),
      'url', catalog#>>'{notice,link,value}',
      'documents', official);
  end if;

  if complex_info is null and rooms is null and schedules is null and pdf is null then
    return null;
  end if;
  document := jsonb_strip_nulls(jsonb_build_object(
    'complexInfo', complex_info,
    'rooms', rooms,
    'paymentSchedules', schedules,
    'paymentScheduleScope', case when schedules is not null then 'min_and_max_total_rooms' end,
    'pdf', pdf));
  -- 모델 입력이 지나치게 커지지 않게 큰 순서로 덜어 낸다. 실제로 존재하던 항목을 덜어 낸 경우에만 표지로 남긴다.
  if octet_length(document::text) > 120000 and document ? 'paymentSchedules' then
    document := (document - 'paymentSchedules') || jsonb_build_object('paymentScheduleScope', 'omitted_size_limit');
  end if;
  if octet_length(document::text) > 120000 and document ? 'rooms' then
    document := (document - 'rooms') || jsonb_build_object('roomsScope', 'omitted_size_limit');
  end if;
  if octet_length(document::text) > 120000 and document ? 'complexInfo' then
    document := (document - 'complexInfo') || jsonb_build_object('complexInfoScope', 'omitted_size_limit');
  end if;
  if octet_length(document::text) > 120000 then
    return null;
  end if;
  return document;
end;
$$;

alter function public.read_agent_reply_context(uuid,integer,uuid) set schema private;
alter function private.read_agent_reply_context(uuid,integer,uuid) rename to read_legal_analysis_agent_reply_context;

create function public.read_agent_reply_context(
  p_reply_id uuid,p_generation integer,p_lease_token uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  context jsonb := private.read_legal_analysis_agent_reply_context(p_reply_id,p_generation,p_lease_token);
  document jsonb;
begin
  document := private.analysis_notice_document(p_reply_id, context);
  if document is null then
    return context;
  end if;
  return context || jsonb_build_object('noticeDocument', document);
end;
$$;

revoke all on function private.analysis_notice_document(uuid,jsonb),
  private.read_legal_analysis_agent_reply_context(uuid,integer,uuid),
  public.read_agent_reply_context(uuid,integer,uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_agent_reply_context(uuid,integer,uuid) to service_role;

-- 2) 채팅 홈: 게시 공고 문맥에 입주 예정월·주택형별 공급면적·API 최고 분양가를 더하고,
-- 바이트 상한으로 공고를 덜어 낼 때 사용자 발화의 공고번호·공고명 키워드와 맞는 공고를 먼저 남긴다.
-- 단어 규칙은 src/server/notice-lookup.ts의 lookupKeywordTokens, scripts/agent_tools.py의 lookup_keyword_tokens와 같다.
-- 지역 판정에는 쓰지 않는다.
create function private.chat_lookup_keywords(p_message text)
returns text[] language sql immutable set search_path = '' as $$
  with stopwords as (
    select array[
      '청약','공고','공고명','분양','아파트','매물','단지','단지명','회차','모집','입주자모집공고','모집공고',
      '찾아','찾아줘','찾아주세요','찾기','검색','검색해줘','조회','조회해줘','알려줘','알려주세요','보여줘',
      '보여주세요','정보','관련','최근','이번','현재','신규','새','좀','해줘','주세요','줘',
      '정리','정리해줘','확인','알아봐줘','언제','언제야','얼마','얼마야','어디','어디야','뭐야','있어','있나요',
      '목록','리스트','일정','분양가','가격','입주'
    ]::text[] as words
  ), split as (
    select
      raw,
      ord,
      regexp_replace(raw, '(에서|으로|이랑|하고|을|를|이|가|은|는|의|에|로|와|과|도|만|랑)$', '') as stripped
    from regexp_split_to_table(lower(normalize(coalesce(p_message, ''), NFC)), '[^0-9a-z가-힣]+') with ordinality as w(raw, ord)
    where raw <> ''
  ), filtered as (
    select
      case when char_length(s.stripped) >= 2 then s.stripped else s.raw end as token,
      s.ord
    from split s
    cross join stopwords sw
    where not (s.raw = any(sw.words))
      and s.raw !~ '(줘요?|주세요|줄래요?)$'
      and not (s.stripped = any(sw.words))
      and s.stripped !~ '(줘요?|주세요|줄래요?)$'
  ), dedup as (
    select token, min(ord) as first_ord
    from filtered
    where char_length(token) >= 2
    group by token
  )
  select coalesce(array_agg(token order by first_ord), '{}'::text[])
  from dedup;
$$;

-- 직전 정의: supabase/migrations/20261130113830_notice_directory_publication_scopes.sql
create or replace function private.read_chat_agent_reply_context(
  p_reply_id uuid,
  p_generation integer,
  p_lease_token uuid
) returns jsonb language plpgsql set search_path = '' as $$
declare
  context jsonb := private.read_unbounded_chat_agent_context(p_reply_id, p_generation, p_lease_token);
  directory_notices jsonb := context#>'{directoryIndex,notices}';
  published jsonb;
  pdf_allowed boolean := false;
  keywords text[];
  number_tokens text[];
  limited_notices jsonb;
  context_notice_bytes constant integer := 1500000;
begin
  if jsonb_typeof(directory_notices) is distinct from 'array' then
    return context;
  end if;

  -- 문맥에 남은 공고와 주택형에만 값을 더한다. 출처 권한으로 비운 주택형 목록은 비운 채로 둔다.
  -- supplyAreaM2는 공식 공고 PDF 근거에서 나오므로 applyhome_notice_pdf의 LLM·표시 권한이 허용될 때만 포함한다.
  published := private.notice_directory_index_value();
  if jsonb_typeof(published->'notices') = 'array' then
    pdf_allowed := private.source_llm_allowed('applyhome_notice_pdf')
      and private.comparison_sources_permitted(array['applyhome_notice_pdf']);
    with source as (
      select distinct on (n.val->>'houseManageNo', n.val->>'noticeNo', n.val->>'edition')
        n.val->>'houseManageNo' as house_no, n.val->>'noticeNo' as notice_no, n.val->>'edition' as edition, n.val
      from jsonb_array_elements(published->'notices') as n(val)
      order by n.val->>'houseManageNo', n.val->>'noticeNo', n.val->>'edition'
    )
    select coalesce(jsonb_agg(
      case when s.val is null then d.val
      else d.val || jsonb_build_object(
        'moveIn', case when jsonb_typeof(s.val->'moveIn') = 'object' then s.val->'moveIn' else 'null'::jsonb end,
        'models', coalesce((
          select jsonb_agg(m.val || coalesce((
            select jsonb_strip_nulls(jsonb_build_object(
              'supplyAreaM2', case when pdf_allowed and jsonb_typeof(sm.val->'supplyAreaM2') = 'string' then sm.val->'supplyAreaM2' end,
              'apiTopPriceWon', case when sm.val->>'apiTopPriceWon' ~ '\A[0-9]{1,20}\Z' then sm.val->'apiTopPriceWon' end))
            from jsonb_array_elements(case when jsonb_typeof(s.val->'models') = 'array' then s.val->'models' else '[]'::jsonb end)
              as sm(val)
            where sm.val->>'modelNo' = m.val->>'modelNo'
            limit 1), '{}'::jsonb) order by m.pos)
          from jsonb_array_elements(case when jsonb_typeof(d.val->'models') = 'array' then d.val->'models' else '[]'::jsonb end)
            with ordinality as m(val, pos)), '[]'::jsonb))
      end order by d.pos), '[]'::jsonb)
      into directory_notices
    from jsonb_array_elements(directory_notices) with ordinality as d(val, pos)
    left join source s on (s.house_no, s.notice_no, s.edition)
      = (d.val->>'houseManageNo', d.val->>'noticeNo', d.val->>'edition');
    context := jsonb_set(context, '{directoryIndex,notices}', directory_notices);
  end if;

  if octet_length(directory_notices::text) > context_notice_bytes then
    keywords := private.chat_lookup_keywords(context->>'message');
    number_tokens := coalesce((
      select array_agg(distinct m[1])
      from regexp_matches(regexp_replace(coalesce(context->>'message', ''), '-', '', 'g'), '[0-9]{4,10}', 'g') as m
    ), '{}'::text[]);
    with base as (
      select
        value,
        ordinality,
        regexp_replace(lower(normalize(coalesce(value->>'title', ''), NFC)), '[[:space:]]+', '', 'g') as compact_title
      from jsonb_array_elements(directory_notices) with ordinality
    ), scored as (
      select
        value,
        ordinality,
        compact_title,
        (cardinality(number_tokens) > 0 and exists (
          select 1 from unnest(number_tokens) as num(token)
          where (char_length(num.token) = 10 and (value->>'noticeNo' = num.token or value->>'houseManageNo' = num.token))
             or (char_length(num.token) < 10 and (
                  strpos(coalesce(value->>'noticeNo', ''), num.token) > 0
                  or strpos(coalesce(value->>'houseManageNo', ''), num.token) > 0))
        )) as number_hit,
        case when cardinality(keywords) = 0 or compact_title = '' then 0
          else (select count(*)::integer from unnest(keywords) as k(token) where strpos(compact_title, k.token) > 0)
        end as title_hits
      from base
    ), hits as (
      select
        value,
        ordinality,
        number_hit,
        title_hits,
        case
          when title_hits = 0 then false
          when title_hits = cardinality(keywords) then true
          else not exists (
            select 1 from unnest(keywords) as k(token)
            where strpos(compact_title, k.token) = 0
              and not exists (
                select 1
                from unnest(array[value->>'regionName', value->>'addressRegion']) as reg(txt)
                cross join lateral regexp_split_to_array(btrim(lower(normalize(coalesce(reg.txt, ''), NFC))), '[[:space:]]+') as rw(words)
                cross join lateral generate_subscripts(rw.words, 1) as idx(i)
                where reg.txt is not null and btrim(reg.txt) <> ''
                  and left(array_to_string(rw.words[idx.i:array_upper(rw.words, 1)], ''), char_length(k.token)) = k.token
              )
          )
        end as all_hit
      from scored
    ), ranked as (
      select value, ordinality,
        row_number() over (
          order by number_hit desc,
            all_hit desc,
            title_hits desc,
            (value#>>'{application,end}' >= context->>'asOf') desc nulls last,
            value->>'edition' desc, ordinality
        ) as priority
      from hits
    ), bounded as (
      select value, ordinality, sum(octet_length(value::text) + 2) over (order by priority) as total_bytes
      from ranked
    )
    select coalesce(jsonb_agg(value order by ordinality), '[]'::jsonb) into limited_notices
    from bounded where total_bytes <= context_notice_bytes;
    context := jsonb_set(context, '{directoryIndex,notices}', limited_notices);
    context := jsonb_set(context, '{directoryIndex,coverage,status}', '"partial"'::jsonb);
  end if;
  return context;
end;
$$;

revoke all on function private.chat_lookup_keywords(text),
  private.read_chat_agent_reply_context(uuid, integer, uuid)
  from public, anon, authenticated, service_role;
