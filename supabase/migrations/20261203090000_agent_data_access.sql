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
-- 단어·일치 규칙은 src/server/notice-lookup.ts(lookupKeywordTokens·evaluateNoticeLookup),
-- scripts/agent_tools.py(lookup_keyword_tokens·lookup_notices)와 같으며 지역 판정에는 쓰지 않는다.
create function private.chat_lookup_keywords(p_message text)
returns text[] language sql immutable set search_path = '' as $$
  with recursive params as (
    select
      array[
        '청약','공고','공고명','분양','아파트','매물','단지','단지명','회차','모집','입주자모집공고','모집공고',
        '찾아','찾아줘','찾아주세요','찾기','검색','검색해줘','조회','조회해줘','알려줘','알려주세요','보여줘',
        '보여주세요','정보','관련','최근','이번','현재','신규','새','좀','해줘','주세요','줘',
        '정리','정리해줘','확인','알아봐줘','언제','언제야','얼마','얼마야','어디','어디야','뭐야','있어','있나요',
        '목록','리스트','일정','분양가','가격','입주',
        '자세히','상세히','간단히','간단하게','쉽게','빨리','다시','전부','전체'
      ]::text[] as stopwords,
      '((찾아|검색해|조회해|알려|보여|정리해|확인해|알아봐)(줘요?|주세요|줄래요?)|입주자모집공고|모집공고|공고명|분양가|리스트|청약|공고|분양|일정|정보|가격|입주|목록|찾기|검색|조회|확인)$'::text as suffix_re
  ), split as (
    select
      w.raw,
      w.ord,
      regexp_replace(w.raw, '(에서|으로|이랑|하고|을|를|이|가|은|는|의|에|로|와|과|도|만|랑)$', '') as stripped
    from regexp_split_to_table(lower(normalize(coalesce(p_message, ''), NFC)), '[^0-9a-z가-힣]+') with ordinality as w(raw, ord)
    where w.raw <> ''
  ), seed as (
    select
      s.ord,
      case when char_length(s.stripped) >= 2 then s.stripped else s.raw end as cur,
      false as dropped,
      false as done,
      0 as depth
    from split s
    cross join params p
    where not (s.raw = any(p.stopwords))
      and not (s.stripped = any(p.stopwords))
  ), peel as (
    select ord, cur, dropped, done, depth from seed
    union all
    select
      r.ord,
      case
        when step.nxt = r.cur then r.cur
        when step.nxt = '' or step.nxt = any(p.stopwords) then ''
        when char_length(step.nxt) >= 2 then step.nxt
        else r.cur
      end as cur,
      (step.nxt <> r.cur and (step.nxt = '' or step.nxt = any(p.stopwords))) as dropped,
      (step.nxt = r.cur or step.nxt = '' or step.nxt = any(p.stopwords) or char_length(step.nxt) < 2 or r.depth >= 31) as done,
      r.depth + 1 as depth
    from peel r
    cross join params p
    cross join lateral (select regexp_replace(r.cur, p.suffix_re, '') as nxt) step
    where not r.done
  ), final_tokens as (
    select r.cur as token, r.ord
    from peel r
    cross join params p
    where r.done
      and not r.dropped
      and char_length(r.cur) >= 2
      and not (r.cur = any(p.stopwords))
      and r.cur !~ '(줘요?|주세요|줄래요?)$'
  ), dedup as (
    select token, min(ord) as first_ord
    from final_tokens
    group by token
  )
  select coalesce(array_agg(token order by first_ord), '{}'::text[])
  from dedup;
$$;

-- 공고명 키워드 일치 판정: TS evaluateNoticeLookup(lookupNameMatcher), Python lookup_notices(_lookup_name_matches)와 동일 규칙.
create function private.chat_lookup_name_matches(
  p_tokens text[],
  p_compact_needle text,
  p_title text,
  p_region_name text default null,
  p_address_region text default null
) returns boolean language sql immutable set search_path = '' as $$
  select
    coalesce(cardinality(p_tokens), 0) > 0
    and p_title is not null
    and exists (
      select 1
      from (
        select regexp_replace(lower(normalize(p_title, NFC)), '[[:space:]]+', '', 'g') as compact_title
      ) t
      where t.compact_title <> ''
        and (
          (coalesce(p_compact_needle, '') <> '' and strpos(t.compact_title, p_compact_needle) > 0)
          or (
            exists (
              select 1 from unnest(p_tokens) as k(token)
              where strpos(t.compact_title, k.token) > 0
            )
            and not exists (
              select 1 from unnest(p_tokens) as k(token)
              where strpos(t.compact_title, k.token) = 0
                and not exists (
                  select 1
                  from unnest(array[p_region_name, p_address_region]) as reg(txt)
                  cross join lateral (
                    select regexp_replace(lower(normalize(coalesce(reg.txt, ''), NFC)), '^[[:space:]]+|[[:space:]]+$', '', 'g') as trimmed
                  ) norm
                  cross join lateral regexp_split_to_array(norm.trimmed, '[[:space:]]+') as rw(words)
                  cross join lateral generate_subscripts(rw.words, 1) as idx(i)
                  where reg.txt is not null
                    and norm.trimmed <> ''
                    and left(array_to_string(rw.words[idx.i:array_upper(rw.words, 1)], ''), char_length(k.token)) = k.token
                )
            )
          )
        )
    );
$$;

create function private.chat_lookup_name_matches(
  p_query text,
  p_title text,
  p_region_name text default null,
  p_address_region text default null
) returns boolean language sql immutable set search_path = '' as $$
  select private.chat_lookup_name_matches(
    private.chat_lookup_keywords(p_query),
    regexp_replace(lower(normalize(coalesce(p_query, ''), NFC)), '[[:space:]]+', '', 'g'),
    p_title,
    p_region_name,
    p_address_region
  );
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

-- 직전 정의: supabase/migrations/20261126160000_chat_agent_replies.sql
-- 공고명(p_mode = 'name') 규칙 기반 응답 건수를 TS evaluateNoticeLookup(키워드 토큰·공고명/지역명 매칭)과 일치시킨다.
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
    return jsonb_build_object(
      'contractVersion', 'chat-message/v1',
      'chatId', p_chat_id,
      'action', p_action,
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

  if p_action = 'help' then
    assistant_text := '공고명이나 10자리 공고번호를 입력하시면 게시된 청약홈 공유 색인에서 회차를 구별해 찾아 드립니다. 접수 중인 공고는 오늘의 청약에서, 희망 지역·예산 조건 탐색은 맞춤 검색에서 이용하실 수 있습니다. 개인 청약 자격 판정이나 가격 전망은 제공하지 않습니다.';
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
      user_row.id, assistant_row.id, p_chat_id, owner_id, p_action, 'queued', cfg.model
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
    'action', p_action,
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
  private.chat_lookup_keywords(text),
  private.chat_lookup_name_matches(text[], text, text, text, text),
  private.chat_lookup_name_matches(text, text, text, text),
  private.read_chat_agent_reply_context(uuid, integer, uuid),
  private.post_chat_message(uuid, uuid, text, text, text, text)
from public, anon, authenticated, service_role;

grant execute on function
  private.post_chat_message(uuid, uuid, text, text, text, text)
to authenticated;
