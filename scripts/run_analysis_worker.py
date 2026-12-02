#!/usr/bin/env python3
"""DB에서 실행을 인수해 수집본과 그 근거로 계산한 비교 결과를 함께 저장한다."""
import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path
from uuid import UUID

from compare_trades import ALLOWED_CONDITION_KEYS, MAX_COMPARABLES, compare_snapshot
from ingestion_pages import loads_source_json
from ingestion_trades import TRADE_KINDS
from notice_run_capture import (
    LIMITS as NOTICE_LIMITS, MAX_EVIDENCE_CACHE_BYTES, CaptureStopped, NoticeRunFailure, NoticeTransports,
    NoticeWorkerConfigurationError, execute_upload_supplement_lease, live_notice_transports,
    prepare_notice_comparison,
)
from replay_ingestion import replay
from store_ingestion import snapshot_input
from worker_rpc import (
    WorkerRpc, WorkerRpcError, WorkerRpcResponseTooLarge,
    is_transient_save_error, save_error_reason,
)


FIXTURE = Path(__file__).resolve().parents[1] / 'tests/fixtures/ingestion-v0.json'
# ingestion-v0로 접수된 실행은 재시작 이후에도 같은 예시를 사용한다.
FIXTURE_SHA256 = '2a6d508480244f1ffcbef0e0f6841635579f4c2dff61afe73f5d8d33d2a655be'
EVIDENCE_FIXTURE = FIXTURE.with_name('comparison-evidence-v1.json')
# comparison/v1에서 사용한 합성 근거와 수집본 버전을 함께 고정한다.
EVIDENCE_SHA256 = '8cd914884a051e94e8d14d904122e8d1860cce0d254db8d79d47d438762add11'
MAX_COMPARISON_INPUT_BYTES = 32 * 1024 * 1024
# 저장 RPC 일시 오류(HTTP 5xx, 57014, 응답 미확인) 시 같은 수집본으로 최대 3회 재시도한다.
SAVE_RETRY_DELAYS = (2, 5, 10)
# service_role statement_timeout(60초)보다 길게 두어 57014 응답을 클라이언트 시간 초과 전에 받는다.
FINISH_RPC_TIMEOUT_SECONDS = 70


def pinned_fixture(path, expected_sha256):
    source = path.read_bytes()
    if hashlib.sha256(source).hexdigest() != expected_sha256:
        raise ValueError('합성 자료 버전이 일치하지 않습니다.')
    return loads_source_json(source.decode('utf-8'))


def _is_snapshot_selection(selection):
    if (not isinstance(selection, dict) or set(selection) != {'kind', 'snapshotId'}
            or selection['kind'] != 'snapshot' or not isinstance(selection['snapshotId'], str)):
        return False
    try:
        UUID(selection['snapshotId'])
    except ValueError:
        return False
    return True


def _approved_comparison_period(selection, work):
    # 정상 실행은 comparisonPeriod 필드를 생략한다. 필드가 존재하면 스냅샷의 유효한 {start, end}여야 한다.
    if 'comparisonPeriod' not in work:
        return None
    if not _is_snapshot_selection(selection):
        raise ValueError('비교 기간 재계산은 저장된 수집본 실행에서만 사용할 수 있습니다.')
    period = work['comparisonPeriod']
    if (not isinstance(period, dict) or set(period) != {'start', 'end'}
            or not isinstance(period['start'], str) or not isinstance(period['end'], str)):
        raise ValueError('승인된 비교 기간에는 start와 end만 지정해야 합니다.')
    return period


def _approved_comparison_conditions(selection, work, comparison_period):
    # 정상 실행은 comparisonConditions 필드를 생략한다. 존재하면 스냅샷의 유효한 조건 재계산 객체여야 한다.
    if 'comparisonConditions' not in work:
        return None
    if not _is_snapshot_selection(selection):
        raise ValueError('비교 조건 재계산은 저장된 수집본 실행에서만 사용할 수 있습니다.')
    conditions = work['comparisonConditions']
    if (not isinstance(conditions, dict) or not conditions
            or not set(conditions) <= ALLOWED_CONDITION_KEYS):
        raise ValueError('승인된 비교 조건 형식이 올바르지 않습니다.')
    if 'period' in conditions:
        period = conditions['period']
        if (not isinstance(period, dict) or set(period) != {'start', 'end'}
                or not isinstance(period['start'], str) or not isinstance(period['end'], str)):
            raise ValueError('승인된 비교 조건의 기간 형식이 올바르지 않습니다.')
        if comparison_period is not None and comparison_period != period:
            raise ValueError('승인된 비교 기간과 비교 조건의 기간이 일치하지 않습니다.')
    if 'tradeKinds' in conditions:
        kinds = conditions['tradeKinds']
        if (not isinstance(kinds, list) or not kinds
                or any(not isinstance(kind, str) or kind not in TRADE_KINDS for kind in kinds)
                or len(kinds) != len(set(kinds))):
            raise ValueError('승인된 거래 종류 형식이 올바르지 않습니다.')
    if 'replacements' in conditions:
        replacements = conditions['replacements']
        if not isinstance(replacements, list) or len(replacements) > MAX_COMPARABLES:
            raise ValueError('승인된 단지 교체 목록 형식이 올바르지 않습니다.')
        seen_in, seen_out = set(), set()
        for pair in replacements:
            if (not isinstance(pair, dict) or set(pair) != {'complexId', 'replaceComplexId'}
                    or not isinstance(pair['complexId'], str) or not isinstance(pair['replaceComplexId'], str)):
                raise ValueError('승인된 단지 교체 항목 형식이 올바르지 않습니다.')
            incoming, outgoing = pair['complexId'], pair['replaceComplexId']
            if (not incoming or not outgoing or incoming == outgoing
                    or incoming in seen_in or outgoing in seen_out):
                raise ValueError('승인된 단지 교체 항목이 중복되었거나 올바르지 않습니다.')
            seen_in.add(incoming)
            seen_out.add(outgoing)
        if seen_in & seen_out:
            raise ValueError('승인된 단지 교체 항목이 서로 충돌합니다.')
    return conditions


def prepare_comparison(selection, work):
    # 사용자에게 허용한 선택과 서비스가 검수한 지역·단지·면적 근거는 별개의 입력이다.
    if not isinstance(work, dict):
        raise ValueError('비교 입력을 확인할 수 없습니다.')
    comparison_period = _approved_comparison_period(selection, work)
    comparison_conditions = _approved_comparison_conditions(selection, work, comparison_period)
    conditions = work['conditions']
    evidence = work['evidence']
    ingestion = work['ingestion']
    use_fixture = work['useSyntheticFixture']
    binding_issue = work['selectionBindingIssue']
    if (not isinstance(conditions, dict) or type(use_fixture) is not bool
            or (evidence is not None and not isinstance(evidence, dict))):
        raise ValueError('비교 입력을 확인할 수 없습니다.')
    inputs, new_capture = None, None
    if use_fixture:
        bundle = pinned_fixture(FIXTURE, FIXTURE_SHA256)
        expected_capture = replay(bundle)
        if evidence is not None:
            raise ValueError('합성 재생과 등록 근거가 충돌합니다.')
        evidence = pinned_fixture(EVIDENCE_FIXTURE, EVIDENCE_SHA256)
        if selection == {'kind': 'synthetic', 'fixture': 'ingestion-v0'} and ingestion is None:
            inputs, new_capture = snapshot_input(bundle['request']), expected_capture
            ingestion = new_capture
        elif ingestion != expected_capture:
            raise ValueError('고정한 합성 수집본과 일치하지 않습니다.')
    if new_capture is None and not _is_snapshot_selection(selection):
        raise ValueError('저장된 수집본 식별자가 필요합니다.')
    if not isinstance(ingestion, dict) or ingestion.get('contractVersion') != 'ingestion/v0':
        raise ValueError('수집본 버전을 확인할 수 없습니다.')
    comparison = compare_snapshot(
        ingestion, conditions.get('comparison', {}), evidence,
        binding_issue=binding_issue, comparison_period=comparison_period,
        comparison_conditions=comparison_conditions,
    )
    return inputs, new_capture, comparison


def lease_identity(job, expected_run_id):
    try:
        run_id = str(UUID(job['runId']))
        token = str(UUID(job['leaseToken']))
        generation = job['generation']
        if (type(generation) is not int or generation < 1
                or (expected_run_id is not None and run_id != str(expected_run_id))):
            raise ValueError
        return {'p_run_id': run_id, 'p_generation': generation, 'p_lease_token': token}
    except (KeyError, TypeError, AttributeError, ValueError):
        raise WorkerRpcError() from None


def _build_finish_rpc(lease, inputs, capture, comparison, schedules=None, evidence_bundle=None):
    payload = {**lease, 'p_input': inputs, 'p_result': capture, 'p_comparison': comparison}
    if evidence_bundle is not None:
        body = dict(
            payload,
            p_evidence=evidence_bundle['evidence'],
            p_evidence_sources=evidence_bundle['sources'],
            p_evidence_metadata=evidence_bundle['metadata'],
        )
        if schedules is not None:
            body['p_schedules'] = schedules
        return 'finish_notice_with_evidence_json', body
    if schedules is not None:
        return 'finish_notice_with_funding_json', dict(payload, p_schedules=schedules)
    return 'finish_analysis_comparison_json', payload


def _attach_save_retry_info(exc, reasons):
    if reasons and isinstance(exc, WorkerRpcError):
        exc.save_retries = len(reasons)
        exc.save_retry_reasons = tuple(reasons)
    return exc


def _check_uncertain_run_status(client, lease):
    """응답 유실(status is None) 시 실행 상태를 읽어 완료·재시도 가능·임대 상실을 구분한다."""
    probe = client.post('read_analysis_run_status', lease)
    if not isinstance(probe, dict) or probe.get('runId') != lease['p_run_id']:
        raise WorkerRpcError()
    status = probe.get('status')
    attempt = probe.get('attempt')
    if status == 'finished' and type(attempt) is int and attempt == lease['p_generation']:
        reply = {key: value for key, value in probe.items() if key != 'leaseActive'}
        return 'finished', reply
    if (status == 'running' and type(attempt) is int and attempt == lease['p_generation']
            and probe.get('leaseActive') is True):
        return 'retry', None
    return 'lease_lost', None


def finish_comparison(
    client, lease, inputs, capture, comparison, schedules=None, evidence_bundle=None, *,
    lease_seconds=60, renew=None, sleep=None, retry_delays=SAVE_RETRY_DELAYS, retry_log=None,
):
    """같은 수집본으로 저장 RPC를 호출한다. 일시 오류 시 임대를 갱신하며 최대 3회 재시도한다."""
    rpc_name, body = _build_finish_rpc(lease, inputs, capture, comparison, schedules, evidence_bundle)
    wait = time.sleep if sleep is None else sleep
    delays = tuple(retry_delays)
    reasons = []

    def record_retry(exc):
        reason = save_error_reason(exc)
        reasons.append(reason)
        if retry_log is not None:
            retry_log.append(reason)

    def renew_before_retry():
        if renew is not None:
            renew(lease_seconds)
            return
        reply = client.post('renew_analysis_run', {**lease, 'p_lease_seconds': lease_seconds})
        if not isinstance(reply, dict):
            raise WorkerRpcError()
        if 'runId' in reply and reply.get('runId') != lease['p_run_id']:
            raise WorkerRpcError()
        if 'status' in reply and reply.get('status') != 'running':
            raise WorkerRpcError()
        if 'attempt' in reply and (type(reply.get('attempt')) is not int or reply['attempt'] != lease['p_generation']):
            raise WorkerRpcError()

    retry_index = 0
    pending_status_check = False
    last_error = None
    while True:
        if pending_status_check:
            try:
                outcome, confirmed = _check_uncertain_run_status(client, lease)
            except WorkerRpcError as probe_exc:
                if not is_transient_save_error(probe_exc) or retry_index >= len(delays):
                    target_exc = probe_exc if probe_exc.status is not None else last_error
                    raise _attach_save_retry_info(target_exc, reasons) from None
                record_retry(probe_exc)
                wait(delays[retry_index])
                retry_index += 1
                continue
            if outcome == 'finished':
                return confirmed
            if outcome == 'lease_lost':
                raise _attach_save_retry_info(WorkerRpcError(409, 'PT409'), reasons)
            pending_status_check = False
            if retry_index >= len(delays):
                raise _attach_save_retry_info(last_error, reasons)
            record_retry(last_error)
            wait(delays[retry_index])
            retry_index += 1
            try:
                renew_before_retry()
            except WorkerRpcError as renew_exc:
                raise _attach_save_retry_info(renew_exc, reasons) from None
            continue

        try:
            return client.post(rpc_name, body, timeout=FINISH_RPC_TIMEOUT_SECONDS)
        except WorkerRpcError as exc:
            if not is_transient_save_error(exc):
                raise _attach_save_retry_info(exc, reasons) from None
            last_error = exc
            if exc.status is None:
                # 응답을 못 받아 커밋 여부가 불확실하므로 무작정 다시 쓰지 않고 실행 상태를 확인한다.
                pending_status_check = True
                continue
            if retry_index >= len(delays):
                raise _attach_save_retry_info(exc, reasons) from None
            record_retry(exc)
            wait(delays[retry_index])
            retry_index += 1
            try:
                renew_before_retry()
            except WorkerRpcError as renew_exc:
                raise _attach_save_retry_info(renew_exc, reasons) from None


def _notice_save_options(transports, lease_seconds):
    if isinstance(transports, NoticeTransports):
        limits = dict(NOTICE_LIMITS, **(transports.limits or {}))
        return min(300, max(lease_seconds, limits['leaseSeconds'])), transports.sleep
    return min(300, max(lease_seconds, NOTICE_LIMITS['leaseSeconds'])), None


def execute_notice_lease(client, lease, selection, lease_seconds, transports, *, retry_log=None):
    if transports is None:
        raise NoticeWorkerConfigurationError('공고 실행을 처리하려면 --live 또는 공고 조회 전송이 필요합니다.')

    def renew(seconds):
        reply = client.post('renew_analysis_run', {**lease, 'p_lease_seconds': seconds})
        if (not isinstance(reply, dict) or reply.get('runId') != lease['p_run_id']
                or reply.get('status') != 'running' or type(reply.get('attempt')) is not int
                or reply['attempt'] != lease['p_generation']):
            raise WorkerRpcError()

    def read_permissions():
        return client.post('read_auto_evidence_permissions', lease)

    def read_cache(region_code, complex_keys):
        return client.post('read_auto_evidence_cache', {
            **lease, 'p_region_code': region_code, 'p_complex_keys': complex_keys,
        }, limit=MAX_EVIDENCE_CACHE_BYTES)

    def upsert_cache(region_record, entries):
        return client.post('upsert_auto_evidence_cache', {
            **lease, 'p_region': region_record, 'p_entries': entries,
        })

    save_lease_seconds, save_sleep = _notice_save_options(transports, lease_seconds)
    try:
        try:
            work = client.post('read_comparison_work', lease, limit=MAX_COMPARISON_INPUT_BYTES)
        except WorkerRpcResponseTooLarge:
            raise NoticeRunFailure('notice_capture_limit', False) from None
        if not isinstance(work, dict) or 'comparisonPeriod' in work or 'comparisonConditions' in work:
            raise NoticeRunFailure('notice_selection_unverified', False)
        inputs, capture, comparison, schedules, evidence_bundle = prepare_notice_comparison(
            selection, work, generation=lease['p_generation'], transports=transports,
            renew=renew, lease_seconds=lease_seconds,
            read_pdf_permission=lambda: client.post('read_notice_pdf_llm_permission', lease),
            read_permissions=read_permissions, read_cache=read_cache, upsert_cache=upsert_cache,
            return_evidence=True,
        )
        return finish_comparison(
            client, lease, inputs, capture, comparison, schedules, evidence_bundle,
            lease_seconds=save_lease_seconds, renew=renew, sleep=save_sleep, retry_log=retry_log,
        )
    except CaptureStopped as exc:
        if exc.rpc_error is not None:
            # 갱신 응답이 유실된 경우도 새 RPC로 현재 세대의 상태를 쓰지 않는다.
            raise exc.rpc_error from None
        code, retryable = 'notice_capture_limit', False
    except NoticeRunFailure as exc:
        code, retryable = exc.code, exc.retryable
    except WorkerRpcError as exc:
        if exc.code in ('42501', 'PT403') or exc.status == 403:
            code, retryable = 'notice_source_restricted', False
        elif exc.code == 'PT422':
            code, retryable = 'notice_selection_unverified', False
        elif exc.code == '22023':
            return client.post('fail_analysis_run', {**lease, 'p_retryable': False})
        elif exc.status == 413:
            code, retryable = 'notice_capture_limit', False
        elif exc.status == 429:
            code, retryable = 'notice_feed_unavailable', True
        else:
            # 완료 응답 유실 등 커밋 여부를 모르면 다른 쓰기를 시도하지 않는다.
            raise
    return client.post('fail_notice_analysis_run', {**lease, 'p_error_code': code, 'p_retryable': retryable})


def execute_lease(client, lease, selection, lease_seconds, notice=None, *, retry_log=None):
    if isinstance(selection, dict) and selection.get('kind') == 'notice':
        return execute_notice_lease(client, lease, selection, lease_seconds, notice, retry_log=retry_log)
    if isinstance(selection, dict) and selection.get('kind') == 'upload_supplement':
        return execute_upload_supplement_lease(
            client, lease, selection, lease_seconds, notice,
            finish=finish_comparison, retry_log=retry_log,
        )
    try:
        try:
            work = client.post('read_comparison_work', lease, limit=MAX_COMPARISON_INPUT_BYTES)
        except WorkerRpcResponseTooLarge:
            # 읽기에서만 크기 초과를 확정할 수 있다. 완료 응답 유실은 임대 회수에 맡긴다.
            raise ValueError('비교 입력 크기를 확인하세요.') from None
        inputs, capture, comparison = prepare_comparison(selection, work)
        client.post('renew_analysis_run', {**lease, 'p_lease_seconds': lease_seconds})
        return finish_comparison(
            client, lease, inputs, capture, comparison,
            lease_seconds=lease_seconds, retry_log=retry_log,
        )
    except (AttributeError, KeyError, OSError, TypeError, ValueError):
        retryable = False
    except WorkerRpcError as exc:
        if exc.status != 429 and exc.code not in ('22023', '23503', '23505', '42501', 'PT422'):
            raise
        retryable = exc.status == 429
    return client.post('fail_analysis_run', {**lease, 'p_retryable': retryable})


def warm_finished_comparison(client, run_id):
    """완료 확인 후 전용 RPC로 표시 근거를 준비한다. 이 단계의 실패는 저장 결과에 영향을 주지 않는다."""
    for attempt in range(2):
        try:
            status = client.post('warm_analysis_comparison_evidence', {'p_run_id': run_id},
                                 timeout=FINISH_RPC_TIMEOUT_SECONDS)
            if status != 'busy':
                return status if status in ('ready', 'restricted', 'unavailable') else 'deferred'
        except WorkerRpcError as exc:
            if attempt > 0 or exc.code == '57014' or not is_transient_save_error(exc):
                return 'deferred'
    return 'deferred'


def run_once(client, *, lease_seconds=60, run_id=None, notice=None, warm_evidence=False):
    """큐 한 건을 처리한다. 공고 실행에만 주입 전송이나 전송 생성 함수를 사용한다."""
    if type(lease_seconds) is not int or not 1 <= lease_seconds <= 300:
        raise ValueError('임대 시간은 1~300초여야 합니다.')
    claim = {'p_lease_seconds': lease_seconds}
    if run_id is not None:
        run_id = str(UUID(str(run_id)))
        claim['p_run_id'] = run_id
    job = client.post('claim_analysis_run', claim)
    if job is None:
        return {'status': 'idle'}
    lease = lease_identity(job, run_id)
    run_id = lease['p_run_id']
    selection = job.get('input')
    retry_log = []

    def with_retries(result):
        if retry_log:
            result['saveRetries'] = len(retry_log)
            result['saveRetryReasons'] = list(retry_log)
        return result

    try:
        reply = execute_lease(client, lease, selection, lease_seconds, notice, retry_log=retry_log)
    except WorkerRpcError as exc:
        if exc.code in ('PT404', 'PT409'):
            return with_retries({'status': 'lease_lost', 'runId': run_id})
        raise
    if not isinstance(reply, dict) or reply.get('runId') != run_id:
        raise WorkerRpcError()
    status = reply.get('status')
    if status in ('failed', 'retry_wait'):
        return with_retries({'status': status, 'runId': run_id})
    if status != 'finished':
        raise WorkerRpcError()
    try:
        snapshot_id = str(UUID(reply['snapshotId']))
        if selection['kind'] == 'snapshot' and snapshot_id != str(UUID(selection['snapshotId'])):
            raise ValueError
    except (KeyError, ValueError, TypeError, AttributeError):
        raise WorkerRpcError() from None
    outcome = with_retries({'status': status, 'runId': run_id, 'snapshotId': snapshot_id})
    if warm_evidence:
        outcome['evidenceCache'] = warm_finished_comparison(client, run_id)
    return outcome


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--once', action='store_true', help='작업을 한 건까지 처리하고 종료 (기본)')
    mode.add_argument('--watch', action='store_true', help='중지할 때까지 개발 큐의 작업을 처리')
    mode.add_argument('--demo', action='store_true', help='고정 합성 공고 한 건의 비교 결과를 DB 없이 출력')
    parser.add_argument('--live', action='store_true', help='선택한 공고에 청약홈·실거래·허용된 공식 PDF 조회를 사용')
    parser.add_argument('--run-id', type=UUID, help='지정한 실행 한 건만 인수')
    parser.add_argument('--lease-seconds', type=int, default=60, help='DB 임대 유효 시간, 기본 60초')
    args = parser.parse_args()
    if (args.watch or args.demo) and args.run_id is not None:
        parser.error('--run-id는 한 번 실행하는 모드에서 사용하세요.')
    if not 1 <= args.lease_seconds <= 300:
        parser.error('--lease-seconds는 1~300 범위여야 합니다.')
    if args.demo:
        if args.live:
            parser.error('--demo는 --live와 함께 사용할 수 없습니다.')
        work = {'conditions': {}, 'ingestion': None, 'evidence': None,
                'selectionBindingIssue': None, 'useSyntheticFixture': True}
        _, _, comparison = prepare_comparison({'kind': 'synthetic', 'fixture': 'ingestion-v0'}, work)
        print(json.dumps(comparison, ensure_ascii=False, indent=2, allow_nan=False))
        return 0
    try:
        client = WorkerRpc(os.environ)
    except ValueError as exc:
        parser.exit(2, f'{exc}\n')
    notice = live_notice_transports if args.live else None
    while True:
        try:
            outcome = run_once(client, lease_seconds=args.lease_seconds, run_id=args.run_id, notice=notice, warm_evidence=True)
        except NoticeWorkerConfigurationError as exc:
            parser.exit(2, f'{exc}\n')
        except WorkerRpcError as exc:
            suffix = (f' (saveRetries={exc.save_retries}, reasons={",".join(exc.save_retry_reasons)})'
                      if exc.save_retries else '')
            print(f'{exc}{suffix}', file=sys.stderr, flush=True)
            if not args.watch:
                return 1
            time.sleep(2)
            continue
        if not args.watch or outcome['status'] != 'idle':
            print(json.dumps(outcome), flush=True)
        if not args.watch:
            return int(outcome['status'] == 'failed')
        if outcome['status'] == 'idle':
            time.sleep(2)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
