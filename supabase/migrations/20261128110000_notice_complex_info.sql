-- 작업 T: 공고 PDF 핵심 정보(Q-54)를 카탈로그에 엄격한 형태로 저장한다.
-- 1) catalog.complexInfo: 공고 첫머리 '단지 주요정보'(항목·일정·분양문의)와 근거 판본·쪽.
-- 2) rooms[].salePrice.components / rooms[].requiredOptions.components: 확인한 금액의 구성
--    (재공급 공급금액(A)=대지비+건축비(+부가세), 계(A+B)=A+재분양비(B); 동·호별 옵션표 발코니확장비·선택품목).
-- 3) rooms[].subtotal.crosscheck: 공고 '분양가 총액'(재분양비 산정자료표)과 소계가 일치한 쪽(교차 근거).
-- 세 키는 선택 항목이라 이전 카탈로그는 그대로 유효하다. 다른 검증 규칙·오류 코드·권한 경계는 직전 정의와 같다.

-- 앞뒤 공백·제어문자·줄 구분 문자가 없는 1..max_length 글자 문자열.
create function private.ingestion_v0_text(value jsonb, max_length integer)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(
    jsonb_typeof(value) = 'string'
    and length(value#>>'{}') between 1 and max_length
    and value#>>'{}' = btrim(value#>>'{}')
    and value#>>'{}' !~ '[\x01-\x1f\x7f-\x9f\u2028\u2029]',
    false);
$$;

-- 달력에 있는 YYYY-MM-DD 날짜인지. 형식이 틀리거나 없는 날짜(예: 2월 30일)는 예외 대신 false다.
create function private.ingestion_v0_iso_date(value text)
returns boolean language plpgsql immutable set search_path = '' as $$
begin
  return value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and to_char(make_date(substr(value, 1, 4)::integer,
    substr(value, 6, 2)::integer, substr(value, 9, 2)::integer), 'YYYY-MM-DD') = value;
exception when others then
  return false;
end;
$$;

-- catalog.complexInfo(Q-54). not_found는 판본을 읽었지만 상자가 없는 경우이며 값·근거가 없어야 한다.
-- 근거 판본은 같은 카탈로그의 출처 확인(originCheck=confirmed) 공식·업로드 판본이어야 한다.
create function private.ingestion_v0_complex_info(info jsonb, versions jsonb, target jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(
    private.ingestion_v0_object(info, array['status','evidence','fields','schedule','inquiry'])
    and info ?& array['status','evidence','fields','schedule','inquiry']
    and info->>'status' in ('confirmed','partial','not_found')
    and jsonb_typeof(info->'fields') = 'array' and jsonb_array_length(info->'fields') <= 40
    and jsonb_typeof(info->'schedule') = 'array' and jsonb_array_length(info->'schedule') <= 24
    and (case when info->>'status' = 'not_found' then
      info->'evidence' = 'null'::jsonb and info->'inquiry' = 'null'::jsonb
      and jsonb_array_length(info->'fields') = 0 and jsonb_array_length(info->'schedule') = 0
    else
      jsonb_array_length(info->'fields') + jsonb_array_length(info->'schedule') > 0
      and private.ingestion_v0_object(info->'evidence', array['document','version','page'])
      and info->'evidence' ?& array['document','version','page']
      and private.ingestion_v0_count(info#>'{evidence,page}', 1, 9223372036854775807)
      and exists (
        select 1 from jsonb_array_elements(versions) as d(value)
        where d.value->'id' = info#>'{evidence,document}' and d.value->'version' = info#>'{evidence,version}'
          and d.value->>'status' <> 'rejected' and d.value->>'source' in ('official','upload')
          and d.value->>'originCheck' = 'confirmed'
          and d.value->'houseManageNo' = target->'houseManageNo' and d.value->'noticeNo' = target->'noticeNo'
          and d.value->'edition' = target->'edition'
      )
      and (info->'inquiry' = 'null'::jsonb or (
        private.ingestion_v0_object(info->'inquiry', array['label','value'])
        and info->'inquiry' ?& array['label','value']
        and private.ingestion_v0_text(info#>'{inquiry,label}', 40)
        and private.ingestion_v0_text(info#>'{inquiry,value}', 40)))
    end)
    and not exists (
      select 1 from jsonb_array_elements(info->'fields') as f(value)
      where not coalesce(
        private.ingestion_v0_object(f.value, array['key','label','value'])
        and f.value ?& array['key','label','value']
        and f.value->>'key' in ('housing_kind','regulated_area','residence_requirement','eligibility',
          'rewin_restriction','resale_restriction','residence_obligation','price_cap','land_type','other')
        and private.ingestion_v0_text(f.value->'label', 80)
        and private.ingestion_v0_text(f.value->'value', 400),
        false)
    )
    and not exists (
      select 1 from jsonb_array_elements(info->'schedule') as e(value)
      where not coalesce(
        private.ingestion_v0_object(e.value, array['key','label','value','date'])
        and e.value ?& array['key','label','value','date']
        and e.value->>'key' in ('first_notice_date','notice_date','special_supply','first_priority','second_priority',
          'general_supply','application','winner_announcement','document_submission','contract','other')
        and private.ingestion_v0_text(e.value->'label', 80)
        and private.ingestion_v0_text(e.value->'value', 400)
        and (e.value->'date' = 'null'::jsonb
          or (jsonb_typeof(e.value->'date') = 'string' and private.ingestion_v0_iso_date(e.value->>'date'))),
        false)
    ),
    false);
$$;

-- 확인한 분양가·필수 옵션의 구성 금액(Q-54). 항목 이름 목록과 원 단위 금액 형식, 합계를 검사한다.
-- 재공급: 대지비+건축비(+부가세) = 공급금액(A), A + 재분양비(B) = 분양가. 그 밖의 서식·옵션: 항목 합 = 금액.
-- 금액 변환은 모든 항목의 형식을 확인한 CASE 분기 안에서만 한다.
create function private.ingestion_v0_price_components(components jsonb, item text, won text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(
    private.ingestion_v0_object(components, array['basis','items'])
    and components ?& array['basis','items']
    and (case item
      when 'sale_price' then components->>'basis' in ('resupply_base_plus_resale','land_building_resale',
        'land_building_vat','land_building')
      when 'required_options' then components->>'basis' in ('succession_required','option_table')
      else false end)
    and jsonb_typeof(components->'items') = 'array'
    and jsonb_array_length(components->'items') between 1 and 12
    and won ~ '^(0|[1-9][0-9]{0,19})$'
    and (case when not exists (
        select 1 from jsonb_array_elements(components->'items') as i(value)
        where not coalesce(
          (case when item = 'sale_price' then
            private.ingestion_v0_object(i.value, array['key','won']) and i.value ?& array['key','won']
            and i.value->>'key' in ('land','building','vat','base_price','resale_cost')
          else
            private.ingestion_v0_object(i.value, array['key','label','won']) and i.value ?& array['key','label','won']
            and i.value->>'key' in ('balcony_extension','selected_item','other_option')
            and private.ingestion_v0_text(i.value->'label', 80)
          end)
          and jsonb_typeof(i.value->'won') = 'string'
          and i.value->>'won' ~ '^(0|[1-9][0-9]{0,19})$',
          false)
      ) then (
        select case
          when item = 'sale_price' and count(*) <> count(distinct i.value->>'key') then false
          when item = 'sale_price' and components->>'basis' = 'resupply_base_plus_resale' then
            count(*) filter (where i.value->>'key' in ('land','building','base_price','resale_cost')) = 4
            and coalesce(sum((i.value->>'won')::numeric) filter (where i.value->>'key' in ('land','building','vat')), -1)
              = coalesce(sum((i.value->>'won')::numeric) filter (where i.value->>'key' = 'base_price'), -2)
            and coalesce(sum((i.value->>'won')::numeric) filter (where i.value->>'key' in ('base_price','resale_cost')), -1)
              = won::numeric
          when item = 'sale_price' then
            count(*) filter (where i.value->>'key' in ('land','building')) = 2
            and count(*) filter (where i.value->>'key' = 'base_price') = 0
            and sum((i.value->>'won')::numeric) = won::numeric
          else sum((i.value->>'won')::numeric) = won::numeric
        end
        from jsonb_array_elements(components->'items') as i(value)
      )
      else false end),
    false);
$$;

-- 확인한 소계의 교차 근거(Q-54). 근거 쪽은 소계 판본(subtotal.documents) 안에서만, 최대 8개.
create function private.ingestion_v0_subtotal_crosscheck(crosscheck jsonb, documents jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(
    private.ingestion_v0_object(crosscheck, array['kind','evidence'])
    and crosscheck ?& array['kind','evidence']
    and crosscheck->>'kind' = 'notice_grand_total'
    and jsonb_typeof(crosscheck->'evidence') = 'array'
    and jsonb_array_length(crosscheck->'evidence') between 1 and 8
    and jsonb_typeof(documents) = 'array'
    and not exists (
      select 1 from jsonb_array_elements(crosscheck->'evidence') as e(value)
      where not coalesce(
        private.ingestion_v0_object(e.value, array['document','version','page'])
        and e.value ?& array['document','version','page']
        and private.ingestion_v0_count(e.value->'page', 1, 9223372036854775807)
        and documents @> jsonb_build_array(jsonb_build_object('id', e.value->'document', 'version', e.value->'version')),
        false)
    )
    and not exists (
      select 1 from jsonb_array_elements(crosscheck->'evidence') as e(value)
      group by e.value having count(*) > 1
    ),
    false);
$$;

-- 카탈로그 검증: complexInfo와 금액 구성(components)·소계 교차 근거(crosscheck)를 받는다.
-- 직전 정의: 20261127150000_set_based_save_validation.sql
create or replace function private.check_ingestion_v0_catalog(catalog jsonb, target jsonb, notice_source text)
returns text[] language plpgsql set search_path = '' as $$
declare
  versions jsonb := catalog->'documents';
  models jsonb := catalog->'housingTypes';
  rooms jsonb := catalog->'rooms';
  document jsonb;
  document_sources text[] := '{}';
begin
  if not coalesce(private.ingestion_v0_object(catalog,array['contract','target','collections','notice',
      'housingTypes','housingTypesStatus','rooms','documents','issues','complexInfo'])
    and catalog->>'contract' = 'applyhome-catalog/v0' and catalog->'target' = target
    and catalog#>>'{notice,source}' = notice_source
    and jsonb_typeof(catalog#>'{notice,evidence}') = 'array'
    and jsonb_typeof(versions) = 'array' and jsonb_typeof(models) = 'array'
    and jsonb_typeof(rooms) = 'array' and jsonb_typeof(catalog->'issues') = 'array', false) then
    raise exception 'invalid_ingestion_catalog' using errcode = '22023';
  end if;

  for document in select value from jsonb_array_elements(versions) loop
    if not coalesce(private.ingestion_v0_object(document,array['id','version','source','originCheck',
        'houseManageNo','noticeNo','edition','status','reasons','records'])
      and jsonb_typeof(document->'id') = 'string' and btrim(document->>'id') <> ''
      and jsonb_typeof(document->'version') = 'string' and btrim(document->>'version') <> ''
      and jsonb_typeof(document->'reasons') = 'array'
      and document->>'status' in ('accepted','held','rejected')
      and (document->>'status' <> 'accepted' or (document->>'source' in ('official','upload')
        and document->>'originCheck' = 'confirmed' and document->'houseManageNo' = target->'houseManageNo'
        and document->'noticeNo' = target->'noticeNo' and document->'edition' = target->'edition')),
      false) then
      raise exception 'invalid_ingestion_document_version' using errcode = '22023';
    end if;
    -- PDF 이용 조건은 공고·주택형 API와 별개다. 업로드는 별도 보류 조건으로 구분한다.
    case document->>'source'
      when 'official' then document_sources := array_append(document_sources,'applyhome_notice_pdf');
      when 'upload' then document_sources := array_append(document_sources,'user_upload');
      else document_sources := array_append(document_sources,null);
    end case;
  end loop;

  -- 공고 첫머리 단지 주요정보(Q-54). 이전 카탈로그에는 키가 없어도 된다.
  if catalog ? 'complexInfo' and not private.ingestion_v0_complex_info(catalog->'complexInfo', versions, target) then
    raise exception 'invalid_ingestion_complex_info' using errcode = '22023';
  end if;

  if exists (select 1 from jsonb_array_elements(versions) as d(value)
      group by d.value->>'id', d.value->>'version' having count(*) > 1)
    or exists (select 1 from jsonb_array_elements(models) as m(value) group by m.value->>'modelNo' having count(*) > 1)
    or exists (select 1 from jsonb_array_elements(rooms) as r(value)
      group by r.value->>'modelNo', r.value->>'room' having count(*) > 1) then
    raise exception 'duplicate_ingestion_catalog_identity' using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(models) as m(value)
    where not coalesce(
      (case when jsonb_typeof(m.value) = 'object'
        then (m.value - array['modelNo','status','reasons','houseType',
          'supplyArea','topAmount','evidence','checkedSupplyArea','subtotalRange']) = '{}'::jsonb
        else false end)
      and jsonb_typeof(m.value->'modelNo') = 'string' and btrim(m.value->>'modelNo') <> ''
      and m.value->>'status' in ('linked','held') and jsonb_typeof(m.value->'evidence') = 'array'
      and m.value#>>'{supplyArea,basis}' = 'supply' and m.value#>>'{checkedSupplyArea,basis}' = 'supply'
      and (case when jsonb_typeof(m.value->'checkedSupplyArea') = 'object'
        then ((m.value->'checkedSupplyArea') - array['basis','status','m2','reasons','evidence','values','decisionId']) = '{}'::jsonb
        else false end)
      and m.value#>>'{checkedSupplyArea,status}' in ('confirmed','unverified','conflict')
      and jsonb_typeof(m.value#>'{checkedSupplyArea,evidence}') = 'array'
      and (case when m.value#>>'{checkedSupplyArea,status}' = 'confirmed' then
        jsonb_typeof(m.value#>'{checkedSupplyArea,m2}') = 'string'
        and length(m.value#>>'{checkedSupplyArea,m2}') <= 24
        and m.value#>>'{checkedSupplyArea,m2}' ~ '^([1-9][0-9]*(\.[0-9]+)?|0\.[0-9]*[1-9][0-9]*)$'
        and (case when jsonb_typeof(m.value#>'{checkedSupplyArea,evidence}') = 'array'
          then jsonb_array_length(m.value#>'{checkedSupplyArea,evidence}') > 0
            and not ((m.value#>'{checkedSupplyArea,evidence}') @> '[{"document":null}]'::jsonb)
          else false end)
        else m.value#>'{checkedSupplyArea,m2}' = 'null'::jsonb end),
      false
    )
  ) then
    raise exception 'invalid_ingestion_housing_type' using errcode = '22023';
  end if;

  if exists (
    with linked_models as (
      select m.value->'modelNo' as model_no, m.value#>'{houseType,value}' as house_type
      from jsonb_array_elements(models) as m(value)
      where m.value->>'status' = 'linked'
    )
    select 1
    from jsonb_array_elements(rooms) as r(value)
    where not coalesce(
      (case when jsonb_typeof(r.value) = 'object'
        then (r.value - array['modelNo','houseType','room','status',
          'salePrice','requiredOptions','subtotal','unit']) = '{}'::jsonb
          and r.value ?& array['modelNo','houseType','room','status','salePrice','requiredOptions','subtotal']
          and (not (r.value ? 'unit') or private.ingestion_v0_unit(r.value->'unit'))
        else false end)
      and jsonb_typeof(r.value->'room') = 'string' and btrim(r.value->>'room') <> ''
      and r.value->>'status' in ('confirmed','held') and r.value->'status' = r.value#>'{subtotal,status}'
      and (case when jsonb_typeof(r.value->'subtotal') = 'object'
        then ((r.value->'subtotal') - array['status','won','basis','reasons','documents','decisionId',
          'crosscheck']) = '{}'::jsonb
        else false end)
      and r.value#>>'{subtotal,basis}' = 'sale_price_plus_required_options'
      and jsonb_typeof(r.value#>'{subtotal,documents}') = 'array'
      and exists (
        select 1 from linked_models lm
        where lm.model_no = r.value->'modelNo' and lm.house_type = r.value->'houseType'
      ),
      false
    )
  ) then
    raise exception 'invalid_ingestion_room' using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(rooms) as r(value)
    where r.value#>>'{salePrice,won}' = '0'
      or not coalesce(
        (case when jsonb_typeof(r.value->'salePrice') = 'object'
          then ((r.value->'salePrice') - array['status','won','reasons','evidence','values','decisionId',
            'components']) = '{}'::jsonb
          else false end)
        and r.value#>>'{salePrice,status}' in ('confirmed','unverified','conflict')
        and jsonb_typeof(r.value#>'{salePrice,evidence}') = 'array'
        and (case when r.value#>>'{salePrice,status}' = 'confirmed' then
          jsonb_typeof(r.value#>'{salePrice,won}') = 'string'
          and r.value#>>'{salePrice,won}' ~ '^(0|[1-9][0-9]{0,19})$'
          and (case when jsonb_typeof(r.value#>'{salePrice,evidence}') = 'array'
            then jsonb_array_length(r.value#>'{salePrice,evidence}') > 0
              and not ((r.value#>'{salePrice,evidence}') @> '[{"document":null}]'::jsonb)
            else false end)
          else r.value#>'{salePrice,won}' = 'null'::jsonb end)
        and (case when jsonb_typeof(r.value->'requiredOptions') = 'object'
          then ((r.value->'requiredOptions') - array['status','won','reasons','evidence','values','decisionId',
            'components']) = '{}'::jsonb
          else false end)
        and r.value#>>'{requiredOptions,status}' in ('confirmed','unverified','conflict')
        and jsonb_typeof(r.value#>'{requiredOptions,evidence}') = 'array'
        and (case when r.value#>>'{requiredOptions,status}' = 'confirmed' then
          jsonb_typeof(r.value#>'{requiredOptions,won}') = 'string'
          and r.value#>>'{requiredOptions,won}' ~ '^(0|[1-9][0-9]{0,19})$'
          and (case when jsonb_typeof(r.value#>'{requiredOptions,evidence}') = 'array'
            then jsonb_array_length(r.value#>'{requiredOptions,evidence}') > 0
              and not ((r.value#>'{requiredOptions,evidence}') @> '[{"document":null}]'::jsonb)
            else false end)
          else r.value#>'{requiredOptions,won}' = 'null'::jsonb end)
        -- 확인한 금액의 구성(Q-54): 확인 상태에서만, 이름 목록과 합계가 맞을 때만 받는다.
        and (case when r.value->'salePrice' ? 'components' then
          r.value#>>'{salePrice,status}' = 'confirmed'
          and private.ingestion_v0_price_components(r.value#>'{salePrice,components}', 'sale_price',
            r.value#>>'{salePrice,won}')
          else true end)
        and (case when r.value->'requiredOptions' ? 'components' then
          r.value#>>'{requiredOptions,status}' = 'confirmed'
          and private.ingestion_v0_price_components(r.value#>'{requiredOptions,components}', 'required_options',
            r.value#>>'{requiredOptions,won}')
          else true end),
        false
      )
  ) then
    raise exception 'invalid_ingestion_room_price' using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(rooms) as r(value)
    where (
      r.value#>>'{subtotal,status}' = 'confirmed'
      and not coalesce(
        jsonb_typeof(r.value#>'{subtotal,won}') = 'string'
        and r.value#>>'{subtotal,won}' ~ '^[1-9][0-9]{0,19}$'
        and jsonb_array_length(r.value#>'{subtotal,documents}') > 0
        and (case
          when jsonb_typeof(r.value#>'{subtotal,won}') = 'string'
            and r.value#>>'{subtotal,won}' ~ '^[1-9][0-9]{0,19}$'
            and r.value#>>'{salePrice,status}' = 'confirmed'
            and r.value#>>'{requiredOptions,status}' = 'confirmed'
          then (r.value#>>'{subtotal,won}')::numeric =
            (r.value#>>'{salePrice,won}')::numeric + (r.value#>>'{requiredOptions,won}')::numeric
          else false end),
        false
      )
    ) or (
      r.value#>>'{subtotal,status}' <> 'confirmed'
      and (r.value#>'{subtotal,won}' is distinct from 'null'::jsonb
        or jsonb_array_length(r.value#>'{subtotal,documents}') <> 0
        or r.value->'subtotal' ? 'crosscheck')
    ) or (
      r.value->'subtotal' ? 'crosscheck'
      and not private.ingestion_v0_subtotal_crosscheck(r.value#>'{subtotal,crosscheck}', r.value#>'{subtotal,documents}')
    )
  ) then
    raise exception 'invalid_ingestion_room_subtotal' using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(rooms) as r(value)
    cross join lateral jsonb_array_elements(r.value#>'{subtotal,documents}') as ref(value)
    where r.value#>>'{subtotal,status}' = 'confirmed'
      and not coalesce(
        (case when jsonb_typeof(ref.value) = 'object'
          then (ref.value - array['id','version']) = '{}'::jsonb
          else false end)
        and jsonb_typeof(ref.value->'id') = 'string'
        and jsonb_typeof(ref.value->'version') = 'string'
        and (r.value#>'{salePrice,evidence}') @> jsonb_build_array(jsonb_build_object('document',ref.value->'id','version',ref.value->'version'))
        and (r.value#>'{requiredOptions,evidence}') @> jsonb_build_array(jsonb_build_object('document',ref.value->'id','version',ref.value->'version')),
        false
      )
  ) then
    raise exception 'invalid_ingestion_subtotal_reference' using errcode = '22023';
  end if;

  if exists (
    with accepted_docs as (
      select d.value->'id' as doc_id, d.value->'version' as doc_ver
      from jsonb_array_elements(versions) as d(value)
      where d.value->>'status' = 'accepted'
    ),
    all_refs as (
      select ref.value
      from jsonb_array_elements(models) as m(value)
      cross join lateral jsonb_array_elements(m.value#>'{checkedSupplyArea,evidence}') as ref(value)
      union all
      select ref.value
      from jsonb_array_elements(rooms) as r(value)
      cross join lateral jsonb_array_elements((r.value#>'{salePrice,evidence}') || (r.value#>'{requiredOptions,evidence}')) as ref(value)
    )
    select 1
    from all_refs as ref
    where not coalesce(
      (case when jsonb_typeof(ref.value) = 'object'
        then (ref.value - array['document','version','page','evidenceIndex']) = '{}'::jsonb
        else false end)
      and (case when jsonb_typeof(ref.value->'evidenceIndex') = 'number'
          and (ref.value->'evidenceIndex')::text ~ '^[0-9]+$'
        then (ref.value->'evidenceIndex')::numeric between 0 and 9223372036854775807
        else false end)
      and (
        (ref.value->'document' = 'null'::jsonb and ref.value->'version' = 'null'::jsonb and ref.value->'page' = 'null'::jsonb)
        or (
          (case when jsonb_typeof(ref.value->'page') = 'number'
              and (ref.value->'page')::text ~ '^[0-9]+$'
            then (ref.value->'page')::numeric between 1 and 9223372036854775807
            else false end)
          and exists (
            select 1 from accepted_docs ad
            where ad.doc_id = ref.value->'document' and ad.doc_ver = ref.value->'version'
          )
        )
      ),
      false
    )
  ) then
    raise exception 'invalid_ingestion_document_reference' using errcode = '22023';
  end if;

  return document_sources;
end;
$$;

revoke all on function
  private.ingestion_v0_text(jsonb, integer),
  private.ingestion_v0_iso_date(text),
  private.ingestion_v0_complex_info(jsonb, jsonb, jsonb),
  private.ingestion_v0_price_components(jsonb, text, text),
  private.ingestion_v0_subtotal_crosscheck(jsonb, jsonb),
  private.check_ingestion_v0_catalog(jsonb, jsonb, text)
from public, anon, authenticated, service_role;

grant execute on function
  private.ingestion_v0_text(jsonb, integer),
  private.ingestion_v0_iso_date(text),
  private.ingestion_v0_complex_info(jsonb, jsonb, jsonb),
  private.ingestion_v0_price_components(jsonb, text, text),
  private.ingestion_v0_subtotal_crosscheck(jsonb, jsonb),
  private.check_ingestion_v0_catalog(jsonb, jsonb, text)
to service_role;
