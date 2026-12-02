-- 사용자가 중지한 탐색은 대기열에서 제외하고 진행 중 임대와 이후 결과 저장을 취소한다.
alter table private.chat_agent_replies
  drop constraint chat_agent_replies_status_check,
  drop constraint chat_agent_replies_check4,
  add constraint chat_agent_replies_status_check
    check (status in ('queued','leased','answered','rejected','failed','expired','cancelled')),
  add constraint chat_agent_replies_completion_check
    check ((status not in ('queued','leased')) = (completed_at is not null));

create function private.cancel_chat_agent_reply(p_chat_id uuid, p_reply_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := private.chat_home_owner();
  reply private.chat_agent_replies%rowtype;
begin
  select a.* into reply from private.chat_agent_replies a
    where (a.id,a.chat_id,a.user_id) = (p_reply_id,p_chat_id,owner_id) for update;
  if not found then
    raise exception 'chat_not_found' using errcode = 'PT404';
  end if;
  if reply.status in ('queued','leased') then
    update private.chat_agent_replies
      set status='cancelled', lease_token=null, lease_expires_at=null, completed_at=clock_timestamp()
      where id=reply.id returning * into reply;
  end if;
  return jsonb_build_object('contractVersion','chat-stop/v1','chatId',p_chat_id,
    'agentReply',private.chat_agent_reply_json(reply,owner_id));
end;
$$;

create function public.cancel_chat_agent_reply(p_chat_id uuid, p_reply_id uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.cancel_chat_agent_reply(p_chat_id,p_reply_id);
$$;

-- 진행 중 외부 요청의 연결을 닫을 때 쓰는 최소 조회. 메시지나 프로필은 반환하지 않는다.
create function public.chat_agent_lease_active(p_reply_id uuid,p_generation integer,p_lease_token uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from private.chat_agent_replies a
    where (a.id,a.generation,a.lease_token) = (p_reply_id,p_generation,p_lease_token)
      and a.status='leased' and a.lease_expires_at>statement_timestamp()
      and not exists(select 1 from private.account_deletion_fences f where f.user_id=a.user_id));
$$;
revoke all on function private.cancel_chat_agent_reply(uuid,uuid),public.cancel_chat_agent_reply(uuid,uuid),
  public.chat_agent_lease_active(uuid,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function private.cancel_chat_agent_reply(uuid,uuid),public.cancel_chat_agent_reply(uuid,uuid) to authenticated;
grant execute on function public.chat_agent_lease_active(uuid,integer,uuid) to service_role;
