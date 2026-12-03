#!/usr/bin/env python3
"""비교 대화 에이전트 응답 대기열 한 건을 임대·실행·검증·저장한다."""
import argparse
import json
import multiprocessing
import os
import sys
import time
from uuid import UUID

if __package__:
    from .agent_llm import AgentLLMError, OpenAIResponsesProvider, SUPPORTED_MODELS
    from .agent_orchestrator import run_chat_turn, run_turn
    from .notice_pdf_acquisition import acquire_notice_pdf, make_live_fetch
    from .worker_rpc import WorkerRpc, WorkerRpcError, WorkerRpcResponseTooLarge
else:
    from agent_llm import AgentLLMError, OpenAIResponsesProvider, SUPPORTED_MODELS
    from agent_orchestrator import run_chat_turn, run_turn
    from notice_pdf_acquisition import acquire_notice_pdf, make_live_fetch
    from worker_rpc import WorkerRpc, WorkerRpcError, WorkerRpcResponseTooLarge


MAX_AGENT_CONTEXT_BYTES = 4 * 1024 * 1024
# Q-67 분석 수집 자료 검색용 읽기. DB 함수가 행 수를 제한하며 넘치면 문맥만 검색한다.
MAX_AGENT_SEARCH_DATA_BYTES = 8 * 1024 * 1024
SEARCH_DATA_RPC = 'read_agent_reply_search_data'
# 공고문 원문 확인(재수집 40초 + 판독 90초)과 일반 호출·웹 검색·완료 저장까지 같은 임대에서 끝낸다(DB 상한 300초).
AGENT_LEASE_SECONDS = 300
LEASE_COMPLETE_MARGIN_SECONDS = 15


# 대화 한 턴에서 공고문을 다시 받는 시간. 임대 시간 안에 원문 확인과 최종 답변을 함께 끝낸다.
NOTICE_PDF_FETCH_LIMITS = {'requestTimeout': 15, 'deadline': 40}


def fetch_official_notice_pdfs(pdf, *, fetch=None, limits=None):
    """분석에 쓴 공고·회차의 청약홈 공식 첨부만 다시 받는다. 업로드 보완은 읽지 않고 판본 대조는 오케스트레이터가 한다."""
    acquired = acquire_notice_pdf(pdf['target'], pdf['url'], fetch=fetch if fetch is not None else make_live_fetch(),
                                  limits=NOTICE_PDF_FETCH_LIMITS if limits is None else limits)
    return [
        {'id': doc['id'], 'version': doc['version'], 'content': doc['content']}
        for doc in acquired['documents']
        if doc.get('source') == 'official' and doc.get('originCheck') == 'confirmed' and isinstance(doc.get('content'), bytes)
    ]


def _lease_identity(job):
    try:
        reply_id = str(UUID(job['replyId']))
        lease_token = str(UUID(job['leaseToken']))
        generation = job['generation']
        model = job['model']
        if type(generation) is not int or generation < 1 or model not in SUPPORTED_MODELS:
            raise ValueError
        return {
            'p_reply_id': reply_id,
            'p_generation': generation,
            'p_lease_token': lease_token,
        }, model
    except (KeyError, TypeError, AttributeError, ValueError):
        raise WorkerRpcError() from None


def _read_live_chat(sender, context, model, api_key):
    """별도 프로세스가 외부 HTTP 연결을 소유해 사용자의 중지 시 함께 닫힌다."""
    try:
        provider = OpenAIResponsesProvider(model=model, api_key=api_key)
        sender.send((True, run_chat_turn(context['message'], context, provider)))
    except AgentLLMError as error:
        sender.send((False, error.code))
    finally:
        sender.close()


def cancellable_chat(context, model, still_active, *, api_key=None, read_turn=_read_live_chat, interval=2):
    if not still_active():
        return None
    runtime = multiprocessing.get_context('spawn')
    receiver, sender = runtime.Pipe(duplex=False)
    process = runtime.Process(target=read_turn, args=(sender, context, model, api_key), daemon=True)
    try:
        process.start()
        sender.close()
        while not receiver.poll(interval):
            if not still_active():
                return None
        try:
            success, value = receiver.recv()
        except EOFError:
            raise AgentLLMError('llm_unavailable') from None
        if not success:
            raise AgentLLMError(value)
        return value
    finally:
        receiver.close()
        sender.close()
        if process.pid is not None:
            if process.is_alive():
                process.terminate()
            process.join()
            process.close()


def process_chat_once(client, provider_factory, *, lease_seconds=AGENT_LEASE_SECONDS, reply_id=None, chat_runner=None):
    """채팅 홈 에이전트 응답 대기열에서 만료된 임대를 정리한 뒤 한 건을 처리한다."""
    if type(lease_seconds) is not int or not 1 <= lease_seconds <= 300:
        raise ValueError('임대 시간은 1~300초여야 합니다.')
    claim_args = {'p_lease_seconds': lease_seconds}
    if reply_id is not None:
        claim_args['p_reply_id'] = str(UUID(str(reply_id)))
    job = client.post('claim_chat_agent_reply', claim_args)
    if job is None:
        return {'status': 'idle'}
    lease, model = _lease_identity(job)
    claimed_id = lease['p_reply_id']

    try:
        try:
            context = client.post('read_chat_agent_reply_context', lease, limit=MAX_AGENT_CONTEXT_BYTES)
        except WorkerRpcResponseTooLarge:
            client.post('fail_chat_agent_reply', {**lease, 'p_failure_code': 'context_too_large'})
            return {'status': 'failed', 'replyId': claimed_id, 'failureCode': 'context_too_large'}
        if not isinstance(context, dict) or not isinstance(context.get('message'), str):
            client.post('fail_chat_agent_reply', {**lease, 'p_failure_code': 'invalid_context'})
            return {'status': 'failed', 'replyId': claimed_id, 'failureCode': 'invalid_context'}

        model = context.get('model') or model
        if chat_runner is None:
            result = run_chat_turn(context['message'], context, provider_factory(model))
        else:
            def still_active():
                return client.post('chat_agent_lease_active', lease) is True
            result = chat_runner(context, model, still_active)
            if result is None:
                return {'status': 'lease_lost', 'replyId': claimed_id}

        completion = {
            **lease,
            'p_answer': result['answer'],
            'p_citations': result['citations'],
            'p_usage': result['usage'],
            'p_validation': result['validation'],
            'p_prompt_version': result['promptVersion'],
        }
        recommendation = result['recommendationConditions']
        if recommendation is not None:
            try:
                completed = client.post('complete_chat_recommendation_reply', {
                    **completion, 'p_conditions': recommendation,
                })
            except WorkerRpcError as exc:
                if exc.code not in ('PT403', '22023'):
                    raise
                # 서버가 조건을 거절했고 커밋되지 않았으므로 같은 임대로 결과를 마무리한다.
                source_restricted = exc.code == 'PT403'
                status = 'answered' if source_restricted else 'rejected'
                result = {
                    'status': status,
                    'intent': 'help' if source_restricted else None,
                    'searchProposal': None,
                    'profileProposal': None,
                    'lookupQuery': None,
                }
                completion.update({
                    'p_answer': '공식 지역 목록을 확인할 수 없어 추천 공고를 조회하지 못했습니다.' if source_restricted else None,
                    'p_citations': [],
                    'p_validation': {
                        'status': 'passed' if source_restricted else 'rejected',
                        'reasons': ['profile_regions_unavailable' if source_restricted else 'invalid_chat_recommendation_conditions'],
                    },
                })
                recommendation = None
        if recommendation is None:
            completed = client.post('complete_chat_agent_reply', {
                **completion,
                'p_status': result['status'],
                'p_intent': result['intent'],
                'p_search_proposal': result['searchProposal'],
                'p_profile_proposal': result['profileProposal'],
                'p_lookup_query': result['lookupQuery'],
            })
        if not isinstance(completed, dict) or completed.get('status') not in ('answered', 'rejected'):
            raise WorkerRpcError()
        return {'status': completed['status'], 'replyId': claimed_id, 'queue': 'chat'}
    except AgentLLMError as exc:
        try:
            client.post('fail_chat_agent_reply', {**lease, 'p_failure_code': exc.code})
        except WorkerRpcError as rpc_exc:
            if rpc_exc.code in ('PT404', 'PT409'):
                return {'status': 'lease_lost', 'replyId': claimed_id}
            raise
        return {'status': 'failed', 'replyId': claimed_id, 'failureCode': exc.code}
    except WorkerRpcError as exc:
        if exc.code in ('PT404', 'PT409'):
            return {'status': 'lease_lost', 'replyId': claimed_id}
        raise


def process_once(client, provider_factory, *, lease_seconds=AGENT_LEASE_SECONDS, reply_id=None, chat_runner=None,
                 notice_pdf_fetcher=fetch_official_notice_pdfs):
    """대기열에서 만료된 임대를 정리한 뒤 에이전트 응답 작업 한 건을 처리한다."""
    if type(lease_seconds) is not int or not 1 <= lease_seconds <= 300:
        raise ValueError('임대 시간은 1~300초여야 합니다.')
    claim_args = {'p_lease_seconds': lease_seconds}
    if reply_id is not None:
        claim_args['p_reply_id'] = str(UUID(str(reply_id)))
    started = time.monotonic()
    job = client.post('claim_agent_reply', claim_args)
    if job is None:
        if reply_id is None:
            return process_chat_once(client, provider_factory, lease_seconds=lease_seconds, chat_runner=chat_runner)
        return {'status': 'idle'}
    lease, model = _lease_identity(job)
    claimed_id = lease['p_reply_id']
    margin = min(LEASE_COMPLETE_MARGIN_SECONDS, max(1, lease_seconds // 5))
    turn_deadline = started + max(1, lease_seconds - margin)

    try:
        try:
            context = client.post('read_agent_reply_context', lease, limit=MAX_AGENT_CONTEXT_BYTES)
        except WorkerRpcResponseTooLarge:
            client.post('fail_agent_reply', {**lease, 'p_failure_code': 'context_too_large'})
            return {'status': 'failed', 'replyId': claimed_id, 'failureCode': 'context_too_large'}
        if not isinstance(context, dict) or not isinstance(context.get('message'), str):
            client.post('fail_agent_reply', {**lease, 'p_failure_code': 'invalid_context'})
            return {'status': 'failed', 'replyId': claimed_id, 'failureCode': 'invalid_context'}

        provider = provider_factory(context.get('model') or model)
        active_fetcher = notice_pdf_fetcher
        if notice_pdf_fetcher is fetch_official_notice_pdfs:
            def bounded_fetcher(pdf_meta):
                remaining = int(turn_deadline - time.monotonic() - 35)
                if remaining < 5:
                    return []
                fetch_deadline = min(NOTICE_PDF_FETCH_LIMITS['deadline'], remaining)
                fetch_limits = {
                    'requestTimeout': min(NOTICE_PDF_FETCH_LIMITS['requestTimeout'], fetch_deadline),
                    'deadline': fetch_deadline,
                }
                return fetch_official_notice_pdfs(pdf_meta, limits=fetch_limits)
            active_fetcher = bounded_fetcher

        def read_search_data():
            # 같은 임대 토큰으로만 읽는다. 함수가 아직 없거나(배포 순서) 너무 크면 문맥만 검색한다.
            try:
                return client.post(SEARCH_DATA_RPC, lease, limit=MAX_AGENT_SEARCH_DATA_BYTES)
            except WorkerRpcResponseTooLarge:
                return None
            except WorkerRpcError as exc:
                if exc.code in ('PT404', 'PT409'):
                    raise
                return None

        result = run_turn(context['message'], context, provider, notice_pdf_fetcher=active_fetcher,
                          deadline=turn_deadline, analysis_data_reader=read_search_data)
        completed = client.post('complete_agent_reply', {
            **lease,
            'p_status': result['status'],
            'p_intent': result['intent'],
            'p_answer': result['answer'],
            'p_citations': result['citations'],
            'p_proposal': result['proposal'],
            'p_usage': result['usage'],
            'p_validation': result['validation'],
            'p_prompt_version': result['promptVersion'],
        })
        if not isinstance(completed, dict) or completed.get('status') not in ('answered', 'rejected'):
            raise WorkerRpcError()
        return {'status': completed['status'], 'replyId': claimed_id}
    except AgentLLMError as exc:
        try:
            client.post('fail_agent_reply', {**lease, 'p_failure_code': exc.code})
        except WorkerRpcError as rpc_exc:
            if rpc_exc.code in ('PT404', 'PT409'):
                return {'status': 'lease_lost', 'replyId': claimed_id}
            raise
        return {'status': 'failed', 'replyId': claimed_id, 'failureCode': exc.code}
    except WorkerRpcError as exc:
        if exc.code in ('PT404', 'PT409'):
            return {'status': 'lease_lost', 'replyId': claimed_id}
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--once', action='store_true', help='작업을 한 건까지 처리하고 종료 (기본)')
    mode.add_argument('--watch', action='store_true', help='중지할 때까지 대기열을 처리')
    parser.add_argument('--lease-seconds', type=int, default=AGENT_LEASE_SECONDS, help='DB 임대 유효 시간(1~300초)')
    args = parser.parse_args()
    if not 1 <= args.lease_seconds <= 300:
        parser.error('--lease-seconds는 1~300 범위여야 합니다.')
    try:
        client = WorkerRpc(os.environ)
    except ValueError as exc:
        parser.exit(2, f'{exc}\n')

    def factory(model):
        return OpenAIResponsesProvider(model=model, env=os.environ)

    while True:
        try:
            outcome = process_once(client, factory, lease_seconds=args.lease_seconds, chat_runner=cancellable_chat,
                                   notice_pdf_fetcher=fetch_official_notice_pdfs)
        except WorkerRpcError as exc:
            print(str(exc), file=sys.stderr, flush=True)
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
