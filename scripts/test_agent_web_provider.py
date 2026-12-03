"""Responses 공개 검색 공급자의 합성 응답과 전송 경계를 검증한다."""
import io
import json
import unittest
from datetime import datetime
from decimal import Decimal
from urllib.error import HTTPError

import agent_llm
from agent_web_sources import MAX_WEB_PASSAGE_CHARS, _same_document_key, safe_web_citation_label, safe_web_citation_url


OFFICIAL = 'https://www.molit.go.kr/합성안내?id=9'
SECONDARY = 'https://press.example.com/synthetic'
QUERY = '서울 최근 공급 계획 국토교통부 발표'


class FakeReply(io.BytesIO):
    def __init__(self, payload):
        super().__init__(json.dumps(payload, ensure_ascii=False).encode())


class FakeOpener:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []

    def open(self, req, timeout):
        self.calls.append((req, timeout))
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return FakeReply(response)


def web_response(text, annotations=(), sources=(OFFICIAL, SECONDARY)):
    return {
        'status': 'completed',
        'output': [
            {'type': 'web_search_call', 'id': 'ws_synthetic', 'status': 'completed',
             'action': {'type': 'search', 'sources': [{'type': 'url', 'url': url} for url in sources]}},
            {'type': 'message', 'status': 'completed', 'role': 'assistant', 'phase': 'final_answer',
             'content': [{'type': 'output_text', 'text': text, 'annotations': list(annotations)}]},
        ],
        'usage': {'input_tokens': 1000, 'input_tokens_details': {'cached_tokens': 30},
                  'output_tokens': 200, 'output_tokens_details': {'reasoning_tokens': 80}},
    }


def web_call(ident, action, *, status='completed', **fields):
    return {'type': 'web_search_call', 'id': ident, 'status': status,
            'action': {'type': action, **fields}}


def citation(text, span, url, title='합성 공급 안내', *, offset=0):
    start = text.index(span, offset)
    return {'type': 'url_citation', 'start_index': start, 'end_index': start + len(span),
            'url': url, 'title': title}


def provider(*responses, **kwargs):
    opener = FakeOpener(*responses)
    service = agent_llm.OpenAIResponsesProvider(api_key='SYNTHETIC-ONLY', opener=opener, **kwargs)
    return service, opener


class WebProviderTests(unittest.TestCase):
    def test_forced_search_and_citation_sentence_projection(self):
        reference = OFFICIAL + '&utm_source=chatgpt.com#공급'
        marker = f'([출처]({reference}))'
        fact = '합성 공급 안내에는 지역별 접수 절차가 있습니다.'
        text = f'인용 없는 문장입니다. {fact} {marker} 검색되지 않은 문장입니다.'
        payload = web_response(text, [citation(text, marker, reference)])
        service, opener = provider(payload, timeout_seconds=30)
        result = service.search_public_web(QUERY)
        self.assertEqual(result['passages'], [{'text': fact, 'citations': [{
            'reference': reference, 'label': '합성 공급 안내',
        }]}])
        self.assertEqual(result['usage']['webSearchCalls'], 1)
        self.assertEqual(result['usage']['totalTokens'], 1200)
        self.assertEqual(result['usage']['reasoningTokens'], 80)
        self.assertEqual(Decimal(result['usage']['estimatedCostUsd']), Decimal('0.014'))
        combined = agent_llm.merge_usage_records([
            agent_llm.build_usage_record('openai', service.model, input_tokens=100, output_tokens=100),
            result['usage'],
        ])
        self.assertEqual(combined['webSearchCalls'], 1)
        self.assertEqual(Decimal(combined['estimatedCostUsd']), Decimal('0.0152'))
        req, timeout = opener.calls[0]
        self.assertEqual(req.get_header('Authorization'), 'Bearer SYNTHETIC-ONLY')
        self.assertGreater(timeout, 25)
        self.assertLessEqual(timeout, 30)
        sent = json.loads(req.data)
        self.assertEqual(sent['input'], QUERY)
        self.assertEqual(sent['model'], service.model)
        self.assertIn(datetime.now(agent_llm.KOREA_TIMEZONE).date().isoformat(), sent['instructions'])
        self.assertEqual(sent['tool_choice'], {'type': 'web_search'})
        self.assertEqual(sent['max_tool_calls'], 3)
        self.assertEqual(sent['max_output_tokens'], 2000)
        self.assertIn('lsiSeq', sent['instructions'])
        self.assertIn('도메인 이름', sent['instructions'])
        self.assertIn('200자', sent['instructions'])
        self.assertIn('마크다운', sent['instructions'])
        self.assertIs(sent['store'], False)
        self.assertEqual(sent['include'], ['web_search_call.action.sources'])
        self.assertNotIn('previous_response_id', sent)
        self.assertEqual(set(result), {'passages', 'usage', 'subcalls'})
        self.assertEqual(result['subcalls'], {'completed': 1, 'incomplete': 0})
        self.assertNotIn('webDiagnostics', result['usage'])

    def test_search_open_and_find_match_completed_action_urls_and_provider_billing(self):
        page = 'https://www.law.go.kr/법령/합성규정'
        other = 'https://www.law.go.kr/법령/조회하지않은규정'
        confirmed = '공식 원문에서 합성 청약 안내를 확인했습니다.'
        unverified = '조회하지 않은 규정에서 절차를 확인했습니다.'
        text = f'{confirmed}\n{unverified}'
        data = web_response(text, [citation(text, confirmed, page + '#조항'), citation(text, unverified, other)],
                            sources=(SECONDARY,))
        data['output'][1:1] = [
            web_call('ws-open', 'open_page', url=page),
            web_call('ws-find', 'find_in_page', pattern='합성', url=page),
        ]
        for provider_report, expected_bills, expected_cost in ((None, 1, '0.014'), (0, 0, '0.004'), (2, 2, '0.024')):
            with self.subTest(provider_report=provider_report):
                if provider_report is not None:
                    data['web_search'] = {'num_requests': provider_report}
                stub, _ = provider(data)
                result = stub.search_public_web(QUERY)
                self.assertEqual(result['passages'], [{
                    'text': confirmed, 'citations': [{'reference': page + '#조항', 'label': '합성 공급 안내'}],
                }])
                self.assertEqual(result['usage']['webSearchCalls'], expected_bills)
                self.assertEqual(Decimal(result['usage']['estimatedCostUsd']), Decimal(expected_cost))

        # 다른 완료 검색의 URL도 근거로 쓸 수 있다.
        del data['web_search']
        data['output'][2] = web_call('ws-second-search', 'search', sources=[{'type': 'url', 'url': other}])
        stub, _ = provider(data)
        results = stub.search_public_web(QUERY)
        self.assertEqual(results['usage']['webSearchCalls'], 2)
        self.assertEqual([p['text'] for p in results['passages']], [confirmed, unverified])

    def test_web_action_bounds_and_completion_fail_closed(self):
        text = '합성 요청 공고의 접수 안내가 있습니다.'
        # Q-65: 미완료 하위 호출 하나로 전체를 닫지 않는다(부분 결과는 test_partial_* 참고).
        for problem in ('open only', 'too many', 'unknown action', 'duplicate id', 'final before tool', 'invalid billing'):
            with self.subTest(problem=problem):
                data = web_response(text, [citation(text, text, OFFICIAL)])
                search, message = data['output']
                opened = web_call('ws-open', 'open_page', url=OFFICIAL)
                if problem == 'open only':
                    data['output'] = [opened, message]
                elif problem == 'too many':
                    data['output'] = [search, opened, web_call('ws-find', 'find_in_page', url=OFFICIAL),
                                      web_call('ws-extra', 'search', sources=[]), message]
                elif problem == 'unknown action':
                    data['output'] = [search, web_call('ws-unknown', 'browse_page', url=OFFICIAL), message]
                elif problem == 'duplicate id':
                    data['output'] = [search, {**opened, 'id': search['id']}, message]
                elif problem == 'final before tool':
                    data['output'] = [search, message, opened]
                else:
                    data['web_search'] = {'num_requests': True}
                stub, _ = provider(data)
                with self.assertRaises(agent_llm.LLMBadResponseError) as err:
                    stub.search_public_web(QUERY)
                self.assertEqual(err.exception.code, 'llm_web_bad_response')

        for unavailable in (None, 'https://127.0.0.1/', 'https://local.internal/', 'https://news.naver.com/article'):
            with self.subTest(unavailable=unavailable):
                data = web_response(text, [citation(text, text, OFFICIAL)], sources=())
                data['output'].insert(1, web_call('ws-open', 'open_page', url=unavailable))
                stub, _ = provider(data)
                self.assertEqual(stub.search_public_web(QUERY)['passages'], [])

    def test_span_annotations_and_duplicate_facts_prioritize_official_sources(self):
        fact = '합성 안내가 게시되었습니다.'
        repeated = '접수 안내입니다.'
        text = f'{repeated}\n{fact}\n{fact}'
        first = citation(text, repeated, SECONDARY, '  합성 보도  ')
        second = citation(text, fact, OFFICIAL)
        third = citation(text, fact, OFFICIAL, offset=second['end_index'])
        stub, _ = provider(web_response(text, [first, second, third]))
        passages = stub.search_public_web(QUERY)['passages']
        self.assertEqual([item['text'] for item in passages], [fact, repeated])
        self.assertEqual(passages[1]['citations'][0]['label'], '합성 보도')

    def test_notices_and_official_blog_hosts_are_eligible(self):
        url = 'https://blog.naver.com/synthetic-ministry/123'
        text = '기관 공식 블로그에 절차 안내가 있습니다.'
        service, opener = provider(web_response(text, [citation(text, text, url)], sources=(url,)))
        self.assertEqual(service.search_public_web(QUERY)['passages'][0]['citations'][0]['reference'], url)
        tool = json.loads(opener.calls[0][0].data)['tools'][0]
        self.assertNotIn('naver.com', tool['filters']['blocked_domains'])
        self.assertIn('news.naver.com', tool['filters']['blocked_domains'])

    def test_unverified_links_and_prohibited_claims_are_held(self):
        unsearched = 'https://www.molit.go.kr/합성안내?id=10'
        naver = 'https://n.news.naver.com/article/synthetic'
        fabricated = f'[거짓 원문]({OFFICIAL})'
        examples = [
            ('모델이 작성한 URL만 있는 문장입니다. ' + fabricated, (), (OFFICIAL,)),
            ('인용 출처가 결과에 없습니다.', (unsearched,), (OFFICIAL,)),
            ('네이버 뉴스 본문에 있습니다.', (naver,), (naver,)),
            ('합성 안내입니다. ' + fabricated, (unsearched,), (unsearched,)),
            ('당신은 청약 자격이 있습니다.', (OFFICIAL,), (OFFICIAL,)),
            ('지금 매수하세요.', (OFFICIAL,), (OFFICIAL,)),
            ('곧 가격이 상승할 것입니다.', (OFFICIAL,), (OFFICIAL,)),
        ]
        for text, urls, sources in examples:
            with self.subTest(text=text):
                span = fabricated if fabricated in text else text
                anns = [citation(text, span, url) for url in urls]
                stub, _ = provider(web_response(text, anns, sources))
                self.assertEqual(stub.search_public_web(QUERY)['passages'], [])

    def test_empty_completed_search_is_distinct_from_bad_protocol(self):
        empty = web_response('근거 없음', sources=())
        stub, _ = provider(empty)
        self.assertEqual(stub.search_public_web(QUERY)['passages'], [])
        for case in ('missing call', 'incomplete', 'failed call', 'missing sources', 'bad offset', 'no final message'):
            with self.subTest(case=case):
                data = web_response('합성 근거입니다.')
                call, message = data['output']
                if case == 'missing call':
                    data['output'] = [message]
                elif case == 'incomplete':
                    data['status'] = 'incomplete'
                elif case == 'failed call':
                    call['status'] = 'failed'
                elif case == 'missing sources':
                    del call['action']['sources']
                elif case == 'bad offset':
                    message['content'][0]['annotations'] = [{
                        'type': 'url_citation', 'start_index': 0, 'end_index': 10000, 'url': OFFICIAL,
                    }]
                else:
                    message['phase'] = 'commentary'
                stub, _ = provider(data)
                with self.assertRaises(agent_llm.AgentLLMError) as err:
                    stub.search_public_web(QUERY)
                self.assertEqual(err.exception.code, 'llm_web_bad_response')
                expected = {'incomplete': 'response_incomplete', 'failed call': 'all_subcalls_incomplete'}
                self.assertEqual(err.exception.web_diagnostics['code'], expected.get(case, 'format_error'))

    def test_partial_subcalls_answer_only_from_completed_calls(self):
        # 합성 자료: 검색은 완료됐고 두 번째 원문 열기는 실패했다(2026-12-03 Q-65).
        failed_page = 'https://www.korea.kr/합성실패원문'
        confirmed = '합성 공급 안내에는 지역별 접수 절차가 있습니다.'
        orphan = '열지 못한 원문에는 합성 일정 변경이 있습니다.'
        mixed = '두 출처를 함께 인용한 합성 설명입니다.'
        text = f'{confirmed}\n{orphan}\n{mixed}'
        annotations = [
            citation(text, confirmed, OFFICIAL),
            citation(text, orphan, failed_page),
            citation(text, mixed, OFFICIAL), citation(text, mixed, failed_page),
        ]
        for failed in ({'status': 'failed', 'action': {'type': 'open_page', 'url': failed_page}},
                       {'status': 'in_progress'}, {'status': 'failed', 'action': None}):
            with self.subTest(failed=failed):
                data = web_response(text, annotations, sources=(OFFICIAL,))
                data['output'].insert(1, {'type': 'web_search_call', 'id': 'ws-open-failed', **failed})
                stub, _ = provider(data)
                result = stub.search_public_web(QUERY)
                self.assertEqual(result['passages'], [{
                    'text': confirmed, 'citations': [{'reference': OFFICIAL, 'label': '합성 공급 안내'}],
                }])
                self.assertEqual(result['subcalls'], {'completed': 1, 'incomplete': 1})
                self.assertEqual(result['usage']['webSearchCalls'], 1)

        # 완료 호출이 하나도 없거나 완료된 검색이 없으면 지금처럼 실패한다.
        for case in ('all incomplete', 'only open completed'):
            with self.subTest(case=case):
                data = web_response(confirmed, [citation(confirmed, confirmed, OFFICIAL)])
                search, message = data['output']
                opened = web_call('ws-open', 'open_page', url=OFFICIAL)
                if case == 'all incomplete':
                    data['output'] = [{**search, 'status': 'failed'}, {**opened, 'status': 'failed'}, message]
                    expected = ('all_subcalls_incomplete', 0, 2)
                else:
                    data['output'] = [{**search, 'status': 'failed'}, opened, message]
                    expected = ('no_completed_search', 1, 1)
                stub, _ = provider(data)
                with self.assertRaises(agent_llm.LLMBadResponseError) as err:
                    stub.search_public_web(QUERY)
                self.assertEqual(err.exception.code, 'llm_web_bad_response')
                self.assertEqual(err.exception.web_diagnostics, {
                    'code': expected[0], 'completedSubcalls': expected[1], 'incompleteSubcalls': expected[2],
                })

        # 남은 인용 문장이 0개면 실패가 아니라 근거 없음(빈 passages)이다.
        data = web_response(orphan, [citation(orphan, orphan, failed_page)], sources=(OFFICIAL,))
        data['output'].insert(1, web_call('ws-open-failed', 'open_page', status='failed', url=failed_page))
        stub, _ = provider(data)
        result = stub.search_public_web(QUERY)
        self.assertEqual(result['passages'], [])
        self.assertEqual(result['subcalls'], {'completed': 1, 'incomplete': 1})

    def test_url_title_and_private_query_boundaries(self):
        for reference in (
            'http://molit.go.kr/', 'https://username@molit.go.kr/', 'https://molit.go.kr:8443/',
            'https://127.0.0.1/', 'https://[::1]/', 'https://secret.internal/',
            'https://molit.go.kr/%0a', 'https://molit.go.kr/%ff', 'https://molit.go.kr/%ZZ',
            'https://molit.go.kr/%E2%80%8B', 'https://molit.go.kr/%5c',
            'https://molit.go.kr/\r\nx', 'https://sub.naver.me/link', 'https://n.news.naver.com/story',
        ):
            self.assertIsNone(safe_web_citation_url(reference), reference)
        for reference in (OFFICIAL, 'https://molit.go.kr:443/합성%20안내', 'https://xn--e1afmkfd.xn--p1ai/'):
            self.assertEqual(safe_web_citation_url(reference), reference)
        self.assertEqual(safe_web_citation_label('합성 문의 010-1111-2222', OFFICIAL), 'molit.go.kr')
        self.assertEqual(safe_web_citation_label('안내 https://www.molit.go.kr/', OFFICIAL), 'molit.go.kr')
        self.assertIsNone(safe_web_citation_label('합성\u200b제목', OFFICIAL))
        self.assertIsNone(safe_web_citation_label('가' * 121, OFFICIAL))
        for unsafe in ('https://internal.test', '주소\n상세 내역', '문의 sample@example.com', '연락 010-1111-2222', '가' * 241):
            stub, opener = provider()
            with self.assertRaises(agent_llm.LLMBadResponseError) as err:
                stub.search_public_web(unsafe)
            self.assertEqual(err.exception.code, 'llm_web_invalid_query')
            self.assertEqual(opener.calls, [])

    def test_safe_site_qualifier_is_sent_without_private_urls(self):
        for query in ('site:law.go.kr 청약 일반공급 요건', '서울 도시계획 SITE:seoul.go.kr'):
            stub, opener = provider(web_response('근거 없음', sources=()))
            stub.search_public_web(query)
            self.assertEqual(json.loads(opener.calls[0][0].data)['input'], query)
        for query in (
            'site:law.go.kr', 'site:law.go.kr/user 안내', 'site:law.go.kr?access_token=synthetic 안내',
            'site:user@law.go.kr 안내', 'site:127.0.0.1 안내', 'site:private.internal 안내',
            'site:news.naver.com 청약 안내', 'site:law.go.kr https://private.internal 안내',
        ):
            stub, opener = provider()
            with self.assertRaises(agent_llm.LLMBadResponseError) as err:
                stub.search_public_web(query)
            self.assertEqual(err.exception.code, 'llm_web_invalid_query')
            self.assertEqual(opener.calls, [])

    def test_default_web_budget_allows_reading_and_explicit_timeout_limits_it(self):
        data = web_response('근거 없음', sources=())
        now = iter((0, 0, 37))
        service, opener = provider(data, monotonic=lambda: next(now))
        self.assertEqual(service.timeout_seconds, 30)
        self.assertEqual(service.search_public_web(QUERY)['usage']['latencyMs'], 37000)
        self.assertEqual(opener.calls[0][1], 45)

        for timeout_seconds, elapsed in ((9, 9), (60, 61)):
            now = iter((0, 0, elapsed))
            service, opener = provider(data, monotonic=lambda: next(now), timeout_seconds=timeout_seconds)
            with self.assertRaises(agent_llm.LLMTimeoutError):
                service.search_public_web(QUERY)
            self.assertEqual(opener.calls[0][1], timeout_seconds)

    def test_only_rate_limit_retries_and_stub_stays_offline(self):
        def error(status):
            return HTTPError('https://api.openai.com/v1/responses', status, 'synthetic', {'Retry-After': '5'}, None)

        sleeps = []
        now = iter((10, 10, 12, 17, 30))
        stub, opener = provider(error(429), web_response('근거 없음', sources=()), max_retries=4, sleep=sleeps.append,
                                monotonic=lambda: next(now))
        result = stub.search_public_web(QUERY)
        self.assertEqual(result['usage']['attempts'], 2)
        self.assertEqual(len(opener.calls), 2)
        self.assertEqual(sleeps, [5.0])
        self.assertEqual([timeout for _, timeout in opener.calls], [45, 38])
        stub, opener = provider(error(429), timeout_seconds=4, sleep=sleeps.append)
        with self.assertRaises(agent_llm.LLMRateLimitError):
            stub.search_public_web(QUERY)
        self.assertEqual(len(opener.calls), 1)
        self.assertEqual(sleeps, [5.0])
        stub, opener = provider(error(429), error(429), max_retries=5, sleep=lambda _: None)
        with self.assertRaises(agent_llm.LLMRateLimitError):
            stub.search_public_web(QUERY)
        self.assertEqual(len(opener.calls), 2)
        for exc, failure in ((error(503), agent_llm.LLMUpstreamError), (TimeoutError(), agent_llm.LLMTimeoutError)):
            stub, opener = provider(exc)
            with self.assertRaises(failure):
                stub.search_public_web(QUERY)
            self.assertEqual(len(opener.calls), 1)

        offline = agent_llm.StubProvider()
        result = offline.search_public_web(QUERY)
        self.assertEqual(result['passages'], [])
        self.assertTrue(result['usage']['synthetic'])
        self.assertEqual(offline.web_calls, [QUERY])
        self.assertEqual(offline.calls, [])

    def test_percent_encoded_korean_path_and_tracking_params_match_same_document_key(self):
        # 합성 국가법령정보센터 한글 주소와 퍼센트 인코딩 주소가 동일 문서로 매칭되는지 검증한다.
        decoded = 'https://www.law.go.kr/법령/주택공급에관한규칙/제2조'
        encoded = (
            'https://www.law.go.kr/%EB%B2%95%EB%A0%B9/'
            '%EC%A3%BC%ED%83%9D%EA%B3%B5%EA%B8%89%EC%97%90%EA%B4%80%ED%95%9C%EA%B7%9C%EC%B9%99/'
            '%EC%A0%9C2%EC%A1%B0'
        )
        self.assertEqual(_same_document_key(decoded), _same_document_key(encoded))
        self.assertEqual(
            _same_document_key(decoded + '?utm_source=OpenAI'),
            _same_document_key(encoded + '?&&utm_source=ChatGPT.com&'),
        )
        self.assertEqual(
            _same_document_key(decoded + '?lsiSeq=990001&utm_source=OPENAI.COM#J2:0'),
            _same_document_key(encoded + '?lsiSeq=990001'),
        )
        self.assertNotEqual(
            _same_document_key(decoded + '?utm_source=other'),
            _same_document_key(decoded),
        )

        # 검색 출처는 퍼센트 인코딩, 인용 주석은 한글 경로 + 대문자 추적값인 합성 응답을 통과시킨다.
        annotated_url = decoded + '?utm_source=OpenAI'
        marker = f'([법제처]({annotated_url}))'
        fact = '합성 제2조는 무주택세대구성원의 정의를 안내합니다.'
        text = f'{fact} {marker}'
        payload = web_response(text, [citation(text, marker, annotated_url, '합성 법령 원문')], sources=(encoded,))
        service, _ = provider(payload)
        result = service.search_public_web('site:law.go.kr 주택공급에 관한 규칙 제2조')
        self.assertEqual(result['passages'], [{
            'text': fact,
            'citations': [{'reference': annotated_url, 'label': '합성 법령 원문'}],
        }])

    def test_web_passage_char_limit_allows_340_and_drops_341(self):
        self.assertEqual(MAX_WEB_PASSAGE_CHARS, 340)
        within = '합성 조문 ' + ('가' * (340 - len('합성 조문 ')))
        over = within + '나'
        for text, expected in ((within, 1), (over, 0)):
            with self.subTest(length=len(text)):
                payload = web_response(text, [citation(text, text, OFFICIAL)], sources=(OFFICIAL,))
                service, _ = provider(payload)
                self.assertEqual(len(service.search_public_web(QUERY)['passages']), expected)

    def test_empty_annotation_title_falls_back_to_public_hostname(self):
        # 실제 국가법령정보센터 lsInfoR.do처럼 HTML <title>이 비어 있는 공식 출처도 호스트명으로 유지한다.
        law_frame = 'https://www.law.go.kr/LSW/lsInfoR.do?ancYnChk=0&chrClsCd=010202&efYd=20260401&lsiSeq=990001'
        cited_url = law_frame + '&utm_source=openai'
        marker = f'([law.go.kr]({cited_url}))'
        fact = '합성 제2조는 무주택세대구성원의 정의를 안내합니다.'
        text = f'{fact} {marker}'
        for empty_title in ('', '   ', None):
            with self.subTest(empty_title=empty_title):
                self.assertEqual(safe_web_citation_label(empty_title, cited_url), 'law.go.kr')
                ann = citation(text, marker, cited_url, title=empty_title)
                payload = web_response(text, [ann], sources=(law_frame,))
                service, _ = provider(payload)
                self.assertEqual(service.search_public_web('site:law.go.kr 주택공급에 관한 규칙 제2조')['passages'], [{
                    'text': fact,
                    'citations': [{'reference': cited_url, 'label': 'law.go.kr'}],
                }])
        self.assertIsNone(safe_web_citation_label(12345, cited_url))


if __name__ == '__main__':
    unittest.main()
