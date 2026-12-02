-- 대형 수집본을 거래 검증 계획마다 JSONB 상수로 복사하는 비용을 줄인다.
-- 트리거 안의 실행 계획 설정만 바꾼다.
alter function private.prepare_ingestion_snapshot() set plan_cache_mode = force_generic_plan;
