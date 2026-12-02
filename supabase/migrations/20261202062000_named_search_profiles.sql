-- 기존 호출자는 user_profiles에서 항상 그 계정이 마지막으로 선택한 조건을 읽는다.
create table private.named_search_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.user_profiles(user_id) on delete cascade,
  name text not null default '내 청약 프로필' check(char_length(btrim(name)) between 1 and 30 and name !~ '[[:cntrl:]]'),
  named boolean not null default false,
  conditions jsonb not null default '{}' check(private.valid_search_conditions(conditions)),
  destination text check(char_length(destination) between 1 and 2000),
  created_at timestamptz not null default now(),
  unique(user_id,id)
);
create table private.named_profile_actions (
  user_id uuid not null references public.user_profiles(user_id) on delete cascade,
  request_id uuid not null,
  digest bytea not null,
  profile_id uuid not null,
  action text not null,
  changes jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(user_id,request_id)
);
alter table private.named_search_profiles enable row level security;
alter table private.named_profile_actions enable row level security;
revoke all on private.named_search_profiles,private.named_profile_actions from public,anon,authenticated,service_role;

alter table public.user_profiles add column selected_search_profile_id uuid not null default gen_random_uuid();
insert into private.named_search_profiles(id,user_id,conditions,destination,created_at)
  select selected_search_profile_id,user_id,search_conditions,commute_destination,created_at from public.user_profiles;
alter table public.user_profiles add foreign key(user_id,selected_search_profile_id)
  references private.named_search_profiles(user_id,id) deferrable initially deferred;

create function private.sync_selected_search_profile() returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into private.named_search_profiles(id,user_id,conditions,destination)
    values(new.selected_search_profile_id,new.user_id,new.search_conditions,new.commute_destination)
    on conflict(id) do update set conditions=excluded.conditions,destination=excluded.destination
    where named_search_profiles.user_id=excluded.user_id;
  return null;
end;
$$;
create trigger sync_selected_search_profile after insert or update of selected_search_profile_id,search_conditions,commute_destination
  on public.user_profiles for each row execute function private.sync_selected_search_profile();

alter table public.profile_change_requests add column search_profile_id uuid;
update public.profile_change_requests pr set search_profile_id=p.selected_search_profile_id
  from public.user_profiles p where p.user_id=pr.user_id;
create function private.bind_change_to_selected_profile() returns trigger language plpgsql security definer set search_path='' as $$
begin
  select p.selected_search_profile_id into strict new.search_profile_id from public.user_profiles p where p.user_id=new.user_id;
  return new;
end;
$$;
create trigger bind_change_to_selected_profile before insert on public.profile_change_requests
  for each row execute function private.bind_change_to_selected_profile();
alter table public.profile_change_requests alter column search_profile_id set not null;

create or replace function private.search_profile_payload(p_owner_id uuid, p_before_order bigint default null)
returns jsonb language sql stable set search_path = '' set timezone = 'UTC' as $$
  with profile as (
    select p.user_id, p.search_conditions, p.commute_destination, p.selected_search_profile_id, p.revision, p.updated_at
    from public.user_profiles p
    where p.user_id = p_owner_id
  ),
  fetched as (
    select
      sp.request_id,
      sp.proposal_order,
      pr.base_revision,
      sp.previous_values,
      sp.patch_values,
      pr.reason,
      pr.status,
      pr.created_at,
      pr.decided_at,
      sp.analysis_id,
      sp.run_id
    from private.search_profile_proposals sp
    join public.profile_change_requests pr
      on (pr.id, pr.user_id) = (sp.change_id, sp.user_id)
    where sp.user_id = p_owner_id and pr.search_profile_id = (select selected_search_profile_id from profile)
      and (p_before_order is null or sp.proposal_order < p_before_order)
    order by sp.proposal_order desc
    limit 31
  ),
  page as (
    select *
    from fetched
    order by proposal_order desc
    limit 30
  )
  select jsonb_build_object(
    'contractVersion', 'shared-profile/v1',
    'selectedProfile', (select jsonb_build_object('id',n.id,'name',n.name) from private.named_search_profiles n
      join profile p on (n.user_id,n.id)=(p.user_id,p.selected_search_profile_id)
      where n.named or n.conditions<>'{}'::jsonb or n.destination is not null),
    'profiles', coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'name',n.name,
      'conditions',private.format_search_conditions(n.conditions),'destination',n.destination) order by n.created_at,n.id)
      from private.named_search_profiles n where n.user_id=p_owner_id and (n.named or n.conditions<>'{}'::jsonb or n.destination is not null)),'[]'::jsonb),
    'namedHistory', coalesce((select jsonb_agg(to_jsonb(h) order by h."createdAt" desc) from
      (select a.action,a.changes,a.created_at as "createdAt" from private.named_profile_actions a join profile p
        on (a.user_id,a.profile_id)=(p.user_id,p.selected_search_profile_id) where a.action<>'select'
        order by a.created_at desc limit 30) h),'[]'::jsonb),
    'revision', coalesce((select p.revision from profile p), 0),
    'updatedAt', (
      select case
        when p.revision = 0 and p.search_conditions = '{}'::jsonb and p.commute_destination is null then null
        else p.updated_at
      end
      from profile p
    ),
    'conditions', private.format_search_conditions((select p.search_conditions from profile p)),
    'destination', (select p.commute_destination from profile p),
    'proposals', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', w.request_id,
            'baseRevision', w.base_revision,
            'previous', w.previous_values,
            'patch', w.patch_values,
            'reason', w.reason,
            'status', w.status,
            'createdAt', w.created_at,
            'decidedAt', w.decided_at,
            'analysisId', w.analysis_id,
            'runId', w.run_id
          )
          order by w.proposal_order desc
        )
        from page w
      ),
      '[]'::jsonb
    ),
    'nextCursor', case
      when (select count(*) > 30 from fetched) then (
        select w.request_id
        from page w
        order by w.proposal_order asc
        limit 1
      )
      else null
    end
  );
$$;

create or replace function private.read_search_profile(p_before uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  before_order bigint;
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

  if p_before is not null then
    select sp.proposal_order into before_order
    from private.search_profile_proposals sp
    join public.profile_change_requests pr on pr.id=sp.change_id
    join public.user_profiles p on (p.user_id,p.selected_search_profile_id)=(pr.user_id,pr.search_profile_id)
    where sp.user_id = owner_id and sp.request_id = p_before;
    if not found then
      raise exception 'search_profile_cursor_not_found' using errcode = 'PT404';
    end if;
  end if;

  return private.search_profile_payload(owner_id, before_order);
end;
$$;

-- 편집창에서 사용자가 확인한 이름·조건·목적지를 하나의 트랜잭션으로 저장한다.
create function private.manage_search_profile(p_action text,p_request_id uuid,p_base_revision bigint,
  p_profile_id uuid,p_changes jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  owner_id uuid := private.chat_home_owner();
  current_profile public.user_profiles%rowtype;
  target private.named_search_profiles%rowtype;
  saved_action private.named_profile_actions%rowtype;
  fingerprint bytea := sha256(convert_to(jsonb_build_array(p_action,p_profile_id,p_base_revision,p_changes)::text,'UTF8'));
  clean_name text := btrim(p_changes->>'name');
  clean_destination text := nullif(btrim(p_changes->>'destination'),'');
  patch jsonb := p_changes->'conditions';
  delta jsonb := '{}'::jsonb;
  previous_name text;
  previous_destination text;
begin
  perform private.require_notice_run_user(owner_id);
  if p_action is null or p_action not in ('create','copy','select','save') or p_request_id is null
    or p_base_revision is null or p_base_revision < 0 or p_changes is null or jsonb_typeof(p_changes)<>'object'
    or p_changes-array['name','destination','conditions']<>'{}'::jsonb
    or (p_action='select' and p_changes<>'{}'::jsonb) or (p_action='create' and p_profile_id is not null)
    or (p_action<>'create' and p_profile_id is null)
    or (p_action in ('copy','create') and not (p_changes ? 'name'))
    or (p_changes ? 'name' and (jsonb_typeof(p_changes->'name')<>'string' or char_length(clean_name) not between 1 and 30 or clean_name~'[[:cntrl:]]'))
    or (p_changes ? 'destination' and (jsonb_typeof(p_changes->'destination') not in ('string','null')
      or char_length(clean_destination)>2000 or clean_destination~'[[:cntrl:]]'))
    or (patch is not null and (jsonb_typeof(patch)<>'object' or patch-array['sale_price_budget_max_won','region_codes','exclusive_area_class_min','exclusive_area_class_max']<>'{}'::jsonb))
  then raise exception 'invalid_named_profile' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('homecierge:search-profile:'||owner_id::text,0));
  select * into saved_action from private.named_profile_actions a where (a.user_id,a.request_id)=(owner_id,p_request_id);
  if found then
    if fingerprint <> saved_action.digest then raise exception 'profile_request_conflict' using errcode='PT409'; end if;
    return private.search_profile_payload(owner_id,null);
  end if;
  insert into public.user_profiles(user_id) values(owner_id) on conflict(user_id) do nothing;
  select * into strict current_profile from public.user_profiles p where p.user_id=owner_id for update;
  if current_profile.revision<>p_base_revision then raise exception 'search_profile_revision_conflict' using errcode='PT409'; end if;
  if p_action='create' then
    -- 기존 계정의 빈 기본 행은 첫 프로필로 재사용한다.
    select * into target from private.named_search_profiles n where n.id=current_profile.selected_search_profile_id
      and not n.named and n.conditions='{}'::jsonb and n.destination is null;
    if not found then
      insert into private.named_search_profiles(user_id,name,named) values(owner_id,clean_name,true) returning * into target;
    end if;
  else
    select * into target from private.named_search_profiles n where (n.id,n.user_id)=(p_profile_id,owner_id);
    if not found then raise exception 'profile_not_found' using errcode='PT404'; end if;
    if p_action='save' and target.id<>current_profile.selected_search_profile_id then
      raise exception 'search_profile_revision_conflict' using errcode='PT409';
    elsif p_action='copy' then
      insert into private.named_search_profiles(user_id,name,named,conditions,destination)
        values(owner_id,clean_name,true,target.conditions,target.destination) returning * into target;
    end if;
  end if;
  previous_name := target.name;
  previous_destination := target.destination;
  if p_action<>'select' then
    update private.named_search_profiles set name=coalesce(clean_name,target.name),named=true where id=target.id;
    if clean_name is not null and (clean_name<>previous_name or p_action in ('copy','create')) then
      delta := delta||jsonb_build_object('name',jsonb_build_array(case when p_action='save' then previous_name end,clean_name));
    end if;
    if p_changes ? 'destination' and clean_destination is distinct from target.destination then
      delta := delta||jsonb_build_object('destination',jsonb_build_array(previous_destination,clean_destination));
      target.destination := clean_destination;
    end if;
  end if;
  if current_profile.selected_search_profile_id<>target.id or delta<>'{}'::jsonb or p_action in ('copy','create') then
    update public.user_profiles set selected_search_profile_id=target.id,search_conditions=target.conditions,
      commute_destination=target.destination,revision=revision+1 where user_id=owner_id returning * into current_profile;
  end if;
  if patch is not null and patch<>'{}'::jsonb then
    perform private.propose_search_profile_change(p_request_id,current_profile.revision,patch,'청약 프로필에서 확인한 변경',null,null);
    perform private.decide_search_profile_change(p_request_id,'approve');
  end if;
  insert into private.named_profile_actions(user_id,request_id,digest,profile_id,action,changes)
    values(owner_id,p_request_id,fingerprint,target.id,p_action,delta);
  return private.search_profile_payload(owner_id,null);
end;
$$;
create function public.manage_search_profile(p_action text,p_request_id uuid,p_base_revision bigint,
  p_profile_id uuid default null,p_changes jsonb default '{}') returns jsonb language sql security invoker set search_path='' as $$
  select private.manage_search_profile(p_action,p_request_id,p_base_revision,p_profile_id,p_changes);
$$;

-- 전체 프로필 삭제가 완료된 트랜잭션에서 이름·사본·승인 이력도 함께 지운다.
create function private.clear_named_profiles_on_deletion() returns trigger language plpgsql security definer set search_path='' as $$
begin
  delete from private.chat_search_profiles where user_id=old.owner_id;
  delete from private.named_profile_actions where user_id=old.owner_id;
  delete from private.named_search_profiles n using public.user_profiles p
    where n.user_id=old.owner_id and p.user_id=old.owner_id and n.id<>p.selected_search_profile_id;
  update private.named_search_profiles set named=false,name='내 청약 프로필' where user_id=old.owner_id;
  return null;
end;
$$;
create trigger clear_named_profiles_on_deletion after update of status on private.data_deletion_requests
  for each row when (old.scope='profile' and old.status='processing' and new.status='live_deleted')
  execute function private.clear_named_profiles_on_deletion();
revoke all on function private.sync_selected_search_profile(),private.bind_change_to_selected_profile(),
  private.clear_named_profiles_on_deletion(),private.manage_search_profile(text,uuid,bigint,uuid,jsonb),
  public.manage_search_profile(text,uuid,bigint,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function private.manage_search_profile(text,uuid,bigint,uuid,jsonb),
  public.manage_search_profile(text,uuid,bigint,uuid,jsonb) to authenticated;

-- 프로필의 '이 조건으로 탐색 시작'으로 만든 대화는 해당 시점의 조건으로 이어간다.
create table private.chat_search_profiles (
  chat_id uuid primary key,
  user_id uuid not null,
  message_id uuid not null references public.chat_messages(id) on delete cascade,
  request_id uuid not null,
  profile_id uuid not null,
  revision bigint not null,
  conditions jsonb not null,
  foreign key(chat_id,user_id) references public.chats(id,user_id) on delete cascade
);
alter table private.chat_search_profiles enable row level security;
revoke all on private.chat_search_profiles from public,anon,authenticated,service_role;

create function private.post_profile_chat_message(p_chat_id uuid,p_request_key uuid,p_message text,p_action text,
  p_profile_id uuid,p_profile_revision bigint,p_query text,p_mode text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  owner_id uuid := private.chat_home_owner();
  bound private.chat_search_profiles%rowtype;
  saved public.user_profiles%rowtype;
  posted jsonb;
begin
  perform private.require_notice_run_user(owner_id);
  if p_profile_id is null or p_profile_revision is null or p_profile_revision < 0 then
    raise exception 'invalid_profile_context' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('homecierge:chats:'||owner_id::text,0));
  perform 1 from public.chats c where (c.id,c.user_id)=(p_chat_id,owner_id) for update;
  if not found then raise exception 'chat_not_found' using errcode='PT404'; end if;
  select * into bound from private.chat_search_profiles b where b.chat_id=p_chat_id;
  if found then
    if (bound.request_id,bound.profile_id,bound.revision) is distinct from (p_request_key,p_profile_id,p_profile_revision) then
      raise exception 'chat_request_conflict' using errcode='PT409';
    end if;
    return private.post_chat_message(p_chat_id,p_request_key,p_message,p_action,p_query,p_mode);
  end if;
  if exists(select 1 from public.chat_messages m where m.chat_id=p_chat_id) then
    raise exception 'chat_request_conflict' using errcode='PT409';
  end if;
  select * into saved from public.user_profiles p where p.user_id=owner_id for share;
  if (saved.selected_search_profile_id,saved.revision) is distinct from (p_profile_id,p_profile_revision) then
    raise exception 'search_profile_revision_conflict' using errcode='PT409';
  end if;
  posted := private.post_chat_message(p_chat_id,p_request_key,p_message,p_action,p_query,p_mode);
  insert into private.chat_search_profiles values(p_chat_id,owner_id,(posted#>>'{userMessage,id}')::uuid,
    p_request_key,p_profile_id,p_profile_revision,private.format_search_conditions(saved.search_conditions));
  return posted;
end;
$$;
create function public.post_profile_chat_message(p_chat_id uuid,p_request_key uuid,p_message text,p_action text,
  p_profile_id uuid,p_profile_revision bigint,p_query text default null,p_mode text default null)
returns jsonb language sql security invoker set search_path='' as $$
  select private.post_profile_chat_message(p_chat_id,p_request_key,p_message,p_action,p_profile_id,p_profile_revision,p_query,p_mode);
$$;
alter function public.read_chat_agent_reply_context(uuid,integer,uuid) rename to read_chat_agent_reply_context_with_history;
alter function public.read_chat_agent_reply_context_with_history(uuid,integer,uuid) set schema private;
create function public.read_chat_agent_reply_context(p_reply_id uuid,p_generation integer,p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  context jsonb := private.read_chat_agent_reply_context_with_history(p_reply_id,p_generation,p_lease_token);
  binding private.chat_search_profiles%rowtype;
begin
  select b.* into binding from private.chat_search_profiles b join private.chat_agent_replies ar
    on (ar.chat_id,ar.user_id)=(b.chat_id,b.user_id) where ar.id=p_reply_id;
  if found then
    context := jsonb_set(context,'{sharedProfile}',jsonb_build_object('revision',binding.revision,'conditions',binding.conditions));
  end if;
  return context;
end;
$$;
revoke all on function private.post_profile_chat_message(uuid,uuid,text,text,uuid,bigint,text,text),
  public.post_profile_chat_message(uuid,uuid,text,text,uuid,bigint,text,text),
  private.read_chat_agent_reply_context_with_history(uuid,integer,uuid),
  public.read_chat_agent_reply_context(uuid,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function private.post_profile_chat_message(uuid,uuid,text,text,uuid,bigint,text,text),
  public.post_profile_chat_message(uuid,uuid,text,text,uuid,bigint,text,text) to authenticated;
grant execute on function public.read_chat_agent_reply_context(uuid,integer,uuid) to service_role;
