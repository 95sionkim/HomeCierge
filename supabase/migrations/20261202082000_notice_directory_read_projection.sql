-- 수집본이 바뀔 때 한 번만 표시용 디렉터리를 만들고, 조회마다 현재 계정과 출처 권한을 확인한다.
create table private.notice_directory_read_projection (
  singleton boolean primary key references private.notice_directory_publication(singleton) on delete cascade,
  observed_epoch numeric not null,
  source_ids text[] not null,
  response jsonb not null
);
alter table private.notice_directory_read_projection enable row level security;
revoke all on private.notice_directory_read_projection from public, anon, authenticated, service_role;

-- 기존 RPC의 공개 필드, 문서·가격 근거 제거, 복수 모델 출처 판정을 게시와 폴백에 공통 적용한다.
create function private.project_notice_directory(published jsonb, names jsonb, allowed_models text[])
returns jsonb language plpgsql immutable set search_path = '' as $$
declare result_rows jsonb;
begin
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
    'coverage',published->'coverage','notices',result_rows)
    || case when published ? 'publicationScope'
      then jsonb_build_object('publicationScope', published->'publicationScope')
      else '{}'::jsonb end;
end;
$$;

-- 게시자와 마이그레이션만 사용한다. 해당 수집본의 사용 출처를 잠가 권한 철회와 같은 순서로 직렬화한다.
create function private.store_notice_directory_projection(published jsonb, names jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  observed numeric := private.notice_search_epoch(published->>'observedAt');
  sources text[];
begin
  if not private.notice_search_is_fresh(observed) then
    delete from private.notice_directory_read_projection;
    return;
  end if;
  sources := private.notice_search_sources(published);
  begin
    perform private.require_comparison_sources(sources);
  exception when insufficient_privilege then
    delete from private.notice_directory_read_projection;
    return;
  end;
  insert into private.notice_directory_read_projection(singleton, observed_epoch, source_ids, response)
    values (true, observed, sources, private.project_notice_directory(published, names,
      array['applyhome_apt_model','applyhome_remainder_model']))
  on conflict (singleton) do update set observed_epoch = excluded.observed_epoch,
    source_ids = excluded.source_ids, response = excluded.response;
end;
$$;

create function private.sync_notice_directory_projection() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.store_notice_directory_projection(new.index_value, new.region_names);
  return null;
end;
$$;
-- 실제 게시에만 실행된다. 동일 시각·동일 내용 재시도나 거절된 이전 게시물은 기존 응답을 유지한다.
create trigger sync_notice_directory_projection after insert or update of index_value,region_names
  on private.notice_directory_publication for each row execute function private.sync_notice_directory_projection();

create function private.expire_notice_directory_projection() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'TRUNCATE' then
    delete from private.notice_directory_read_projection;
  else
    delete from private.notice_directory_read_projection where old.id = any(source_ids);
  end if;
  return null;
end;
$$;
create trigger expire_notice_directory_source_change
  after update of id,storage_permission,reuse_permission,display_permission,retention_days on public.source_registry
  for each row when (old.id is distinct from new.id or new.storage_permission <> 'allowed'
    or new.reuse_permission <> 'allowed' or new.display_permission <> 'allowed' or new.retention_days is not null)
  execute function private.expire_notice_directory_projection();
create trigger expire_notice_directory_source_removal after delete on public.source_registry
  for each row execute function private.expire_notice_directory_projection();
create trigger expire_notice_directory_sources_truncated after truncate on public.source_registry
  for each statement execute function private.expire_notice_directory_projection();

create or replace function private.read_notice_directory_index()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  cached private.notice_directory_read_projection%rowtype;
  published jsonb;
  names jsonb;
  allowed_models text[];
begin
  if caller is null or coalesce(auth.jwt()->'is_anonymous','false'::jsonb) <> 'false'::jsonb
    or not exists (select 1 from auth.users u where u.id = caller and u.confirmed_at is not null
      and u.is_anonymous is false and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= statement_timestamp())) then
    raise exception 'notice_search_authentication_required' using errcode = '42501';
  end if;

  select * into cached from private.notice_directory_read_projection where singleton;
  if found then
    if not private.notice_search_is_fresh(cached.observed_epoch) then return null; end if;
    if private.comparison_sources_permitted(cached.source_ids) then return cached.response; end if;
  end if;

  -- 전용 게시본 부재·권한 철회 등은 해당 시점에 허용된 모델 출처만 원래 규칙대로 투영한다.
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

  return private.project_notice_directory(published, names, allowed_models);
end;
$$;

revoke all on function private.project_notice_directory(jsonb,jsonb,text[]),
  private.store_notice_directory_projection(jsonb,jsonb), private.sync_notice_directory_projection(),
  private.expire_notice_directory_projection() from public,anon,authenticated,service_role;

-- 전용 디렉터리는 singleton 한 행이다. 신규 발행과 같은 행·출처 잠금으로 기존 게시본도 준비한다.
select private.store_notice_directory_projection(p.index_value, p.region_names)
from (select index_value, region_names from private.notice_directory_publication for share) p;
