-- 관리자 psql에서 autocommit으로 실행한다. 각 실행을 별도 트랜잭션에서 준비한다.
-- 상태만 출력하며 잠김·철회 자료는 나중에 같은 파일을 실행해 다시 평가할 수 있다.
\set ON_ERROR_STOP on
\set AUTOCOMMIT on
select format('select private.warm_comparison_evidence(%L::uuid) as cache_status', run_id)
from private.comparison_evidence_backfill_status() where state = 'pending' order by run_id
\gexec
select count(*) filter (where state = 'pending') as eligible_remaining_count,
  count(*) filter (where state = 'restricted') as restricted_count,
  count(*) filter (where state = 'ready') as ready_count
from private.comparison_evidence_backfill_status();
