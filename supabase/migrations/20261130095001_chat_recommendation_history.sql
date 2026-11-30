-- 직전 추천에서 실제로 사용한 조건을 같은 소유자·대화의 해당 사용자 발화에 연결한다.
create or replace function public.read_chat_agent_reply_context(
  p_reply_id uuid, p_generation integer, p_lease_token uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  context jsonb := private.read_chat_agent_reply_context(p_reply_id, p_generation, p_lease_token);
  regions jsonb := '[]'::jsonb;
  recent jsonb := context->'recentMessages';
begin
  if context#>'{llmSourcePolicy,allowedSources}' ? 'mois_legal_region_codes' then
    select coalesce(jsonb_agg(jsonb_build_object('code', r.code, 'name', r.name) order by r.code), '[]'::jsonb)
      into regions from private.profile_region_catalog r;

    -- 현재 발화를 보낸 시점에 이미 완료되어 볼 수 있던 카드만 이어받는다.
    select coalesce(jsonb_agg(jsonb_build_object(
        'role', m.role, 'content', m.content, 'createdAt', m.created_at
      ) || case when r.recommendation_conditions is null then '{}'::jsonb
        else jsonb_build_object('recommendationConditions', r.recommendation_conditions) end
      order by m.created_at, m.message_order, m.id), '[]'::jsonb)
      into recent
      from public.chat_messages anchor
      cross join lateral (
        select prior.id, prior.role, prior.content, prior.created_at, prior.message_order
          from public.chat_messages prior
          where (prior.chat_id, prior.user_id) = (anchor.chat_id, anchor.user_id)
            and (prior.created_at, prior.message_order, prior.id) < (anchor.created_at, anchor.message_order, anchor.id)
          order by prior.created_at desc, prior.message_order desc, prior.id desc
          limit 10
      ) m
      left join private.chat_agent_replies r on r.user_message_id = m.id
        and (r.chat_id, r.user_id) = (anchor.chat_id, anchor.user_id)
        and r.completed_at <= anchor.created_at and r.status = 'answered'
      where anchor.id = (context->>'userMessageId')::uuid;
  end if;
  return context || jsonb_build_object('recommendationRegions', regions, 'recentMessages', recent);
end;
$$;
