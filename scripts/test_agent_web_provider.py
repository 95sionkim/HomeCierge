"""Responses 공개 검색 공급자의 합성 응답과 전송 경계를 검증한다."""
import io
import json
import unittest
from datetime import datetime
from decimal import Decimal
from urllib.error import HTTPError

import agent_llm
from agent_web_sources import safe_web_citation_label, safe_web_citation_url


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
        self.assertLessEqual(timeout, 15)
        sent = json.loads(req.data)
        self.assertEqual(sent['input'], QUERY)
        self.assertEqual(sent['model'], service.model)
        self.assertIn(datetime.now(agent_llm.KOREA_TIMEZONE).date().isoformat(), sent['instructions'])
        self.assertEqual(sent['tool_choice'], {'type': 'web_search'})
        self.assertEqual(sent['max_tool_calls'], 1)
        self.assertIs(sent['store'], False)
        self.assertEqual(sent['include'], ['web_search_call.action.sources'])
        self.assertNotIn('previous_response_id', sent)
        self.assertEqual(set(result), {'passages', 'usage'})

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

    def test_only_rate_limit_retries_and_stub_stays_offline(self):
        def error(status):
            return HTTPError('https://api.openai.com/v1/responses', status, 'synthetic', {'Retry-After': '5'}, None)

        sleeps = []
        stub, opener = provider(error(429), web_response('근거 없음', sources=()), max_retries=4, sleep=sleeps.append)
        result = stub.search_public_web(QUERY)
        self.assertEqual(result['usage']['attempts'], 2)
        self.assertEqual(len(opener.calls), 2)
        self.assertEqual(sleeps, [1.0])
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


if __name__ == '__main__':
    unittest.main()
