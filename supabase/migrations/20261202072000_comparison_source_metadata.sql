-- 수집 시 검증한 출처와 기간으로 비교 자료의 현재 권한을 확인한다.
create or replace function private.comparison_sources(p_snapshot_id uuid, p_evidence_sources text[])
returns text[] language sql stable set search_path = '' as $$
  with captured as materialized (
    select s.id, s.analysis_id, s.user_id, s.capture_key, s.notice_source, s.period_start,
      s.input_snapshot->'tradeKinds' as trade_kinds,
      s.result_snapshot#>'{catalog,documents}' as documents
    from public.analysis_input_snapshots s where s.id = p_snapshot_id
  )
  select array(
    -- prepare_ingestion_snapshot은 공고·모델 출처 두 개와 지역 × 월 × 거래 출처의 모든 묶음을 확인한다.
    -- D-02로 기간이 미정이면 저장된 거래 묶음 수는 0이다.
    select source_id from captured s cross join lateral unnest(array[
      s.notice_source,
      s.notice_source || '_model',
      case when s.period_start is not null and s.trade_kinds ? 'sale' then 'apt_trade' end,
      case when s.period_start is not null and s.trade_kinds ?| array['presale_right','occupancy_right'] then 'apt_rights' end,
      case when private.is_notice_run_capture(s.capture_key, s.analysis_id, s.user_id) then 'mois_legal_region_codes' end
    ]) as source(source_id) where source_id is not null
    union
    select case d.doc->>'source' when 'official' then 'applyhome_notice_pdf' else 'user_upload' end
    from captured s cross join lateral jsonb_array_elements(s.documents) as d(doc)
    where d.doc->>'source' = 'official'
      or (d.doc->>'source' = 'upload' and not private.snapshot_upload_doc_active(s.id, d.doc->>'id'))
    union
    select unnest(p_evidence_sources)
  );
$$;
