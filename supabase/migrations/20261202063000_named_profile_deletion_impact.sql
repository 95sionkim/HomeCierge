-- 계정의 비선택 프로필과 이름·목적지 변경도 같은 삭제 미리보기에 포함한다.
alter function private.read_deletion_impact(text,uuid) rename to read_deletion_impact_before_named_profiles;
create function private.read_deletion_impact(p_scope text,p_target uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  impact jsonb := private.read_deletion_impact_before_named_profiles(p_scope,p_target);
  owner_id uuid := auth.uid();
  additional integer;
begin
  if p_scope in ('profile','account') then
    if exists(select 1 from private.named_search_profiles n where n.user_id=owner_id and
      (n.named or n.conditions<>'{}'::jsonb or n.destination is not null)) then
      impact := jsonb_set(impact,'{profileCleared}','true'::jsonb);
    end if;
    select count(*) into additional from private.named_profile_actions a where a.user_id=owner_id
      and a.changes<>'{}'::jsonb and not exists(select 1 from private.search_profile_proposals sp
        where (sp.user_id,sp.request_id)=(a.user_id,a.request_id));
    impact := jsonb_set(impact,'{counts,profileChanges}',to_jsonb((impact#>>'{counts,profileChanges}')::integer+additional));
  end if;
  return impact;
end;
$$;
revoke all on function private.read_deletion_impact_before_named_profiles(text,uuid),private.read_deletion_impact(text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.read_deletion_impact(text,uuid) to authenticated;

create or replace function private.read_search_profile(p_before uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  before_order bigint;
begin
  if owner_id is null or not private.current_account_access_active() or coalesce(auth.jwt()->'is_anonymous', 'false'::jsonb) <> 'false'::jsonb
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
