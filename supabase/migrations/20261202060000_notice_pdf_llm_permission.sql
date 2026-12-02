-- 공식 공고 PDF를 외부 모델에 전송하기 직전 작업자의 현재 임대와 출처 권한을 확인한다.
create function private.read_notice_pdf_llm_permission(p_run_id uuid, p_generation integer, p_lease_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  job private.analysis_runs%rowtype := private.lock_leased_analysis_run(p_run_id, p_generation, p_lease_token);
begin
  return job.input->>'kind' = 'notice'
    and private.comparison_sources_permitted(array['applyhome_notice_pdf'])
    and private.source_llm_allowed('applyhome_notice_pdf');
end;
$$;

create function public.read_notice_pdf_llm_permission(p_run_id uuid, p_generation integer, p_lease_token uuid)
returns boolean language sql security invoker set search_path = '' as $$
  select private.read_notice_pdf_llm_permission(p_run_id, p_generation, p_lease_token);
$$;

revoke all on function private.read_notice_pdf_llm_permission(uuid, integer, uuid),
  public.read_notice_pdf_llm_permission(uuid, integer, uuid) from public, anon, authenticated;
grant execute on function private.read_notice_pdf_llm_permission(uuid, integer, uuid),
  public.read_notice_pdf_llm_permission(uuid, integer, uuid) to service_role;
