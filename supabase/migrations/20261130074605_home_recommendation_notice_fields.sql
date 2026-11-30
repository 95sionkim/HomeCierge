-- 청약홈 목록에서 확인한 법정동 코드와 주택형 API 최고분양가를 게시한다.
-- 20261128120000_exclusive_area_basis.sql의 공고 게시 검증과 권한 적용 목록 투영을 수정한다.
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
      'regionCode','parentRegionCode','localityCode','addressRegion','application','applicationSegments','moveIn',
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
    and (not (candidate ? 'localityCode') or (jsonb_typeof(candidate->'localityCode') = 'string'
      and region_code is not null and left(candidate->>'localityCode',5) = region_code
      and candidate->>'localityCode' ~ '\A[0-9]{8}00\Z' and substr(candidate->>'localityCode',6,3) <> '000'))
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
    if not coalesce(private.ingestion_v0_object(model,array['modelNo','houseType','supplyAreaM2','areaEvidence','rooms','apiTopPriceWon'])
      and (not (model ? 'apiTopPriceWon') or (jsonb_typeof(model->'apiTopPriceWon') = 'string'
        and model->>'apiTopPriceWon' ~ '\A[1-9][0-9]{0,15}0000\Z'))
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
          'supplyAreaM2',null,'areaEvidence','[]'::jsonb,'rooms','[]'::jsonb)
          || (case when m ? 'apiTopPriceWon' then jsonb_build_object('apiTopPriceWon',m->'apiTopPriceWon') else '{}'::jsonb end)
          order by pos),'[]')
         from jsonb_array_elements(n->'models') with ordinality as models(m,pos)) end)
    || (case when n ? 'applicationSegments' then jsonb_build_object('applicationSegments',n->'applicationSegments') else '{}'::jsonb end)
    || (case when n ? 'parentRegionCode' then jsonb_build_object('parentRegionCode',n->'parentRegionCode') else '{}'::jsonb end)
    || (case when n ? 'localityCode' then jsonb_build_object('localityCode',n->'localityCode') else '{}'::jsonb end)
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
