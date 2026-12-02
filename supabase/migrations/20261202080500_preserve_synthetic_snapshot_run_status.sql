-- 선택 메타데이터는 공고 실행과 실제 수집본에만 제공한다.
create or replace function private.read_analysis_run(p_analysis_id uuid,p_run_id uuid,p_cancel boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := private.analysis_run_owner();
  job private.analysis_runs%rowtype;
begin
  if p_analysis_id is null or p_run_id is null or p_cancel is null then
    raise exception 'invalid_analysis_run_lookup' using errcode = '22023';
  end if;
  if p_cancel then
    perform 1 from public.analyses a where (a.id,a.user_id) = (p_analysis_id,owner_id) for no key update;
    if not found then
      raise exception 'analysis_run_not_found' using errcode = 'PT404';
    end if;
  end if;
  select * into job from private.analysis_runs r where (r.id,r.analysis_id,r.user_id) = (p_run_id,p_analysis_id,owner_id);
  if not found then
    raise exception 'analysis_run_not_found' using errcode = 'PT404';
  end if;
  if not p_cancel and (
    job.input->>'kind' in ('notice', 'upload_supplement')
    or (job.input->>'kind' = 'snapshot' and exists (
      -- 합성 수집본의 접수·상태 응답은 기존 모양을 유지한다.
      select 1 from public.analysis_input_snapshots s
      where (s.id, s.analysis_id, s.user_id) = ((job.input->>'snapshotId')::uuid, job.analysis_id, owner_id)
        and s.data_origin = 'collected'
    ))
  ) then
    -- 새 선택 메타데이터는 공고 목록과 같은 확인 계정에만 제공한다.
    -- 기존 실행 상태·취소의 소유자 판정은 위 analysis_run_owner가 계속 담당한다.
    if exists (
      select 1 from auth.users u where u.id = owner_id and u.confirmed_at is not null
        and u.is_anonymous is false and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= statement_timestamp())
    ) then
      return private.analysis_run_operation(job) || jsonb_build_object(
        'selection', private.analysis_run_selection_summary(job)
      );
    end if;
  end if;
  if not p_cancel or job.status = 'cancelled' then
    return private.analysis_run_operation(job);
  end if;
  if job.status in ('finished','failed') then
    raise exception 'analysis_run_already_terminal' using errcode = 'PT409';
  end if;
  update private.analysis_runs set status = 'cancelled', finished_at = clock_timestamp(),
    next_claim_at = null, lease_token = null where id = job.id returning * into job;
  return private.analysis_run_operation(job);
end;
$$;
