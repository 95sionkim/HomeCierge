"""합성 분석과 검색 대역으로 분석·외부 근거의 분리와 오류 시 표시를 검사한다."""
import unittest

from agent_llm import StubProvider, LLMTimeoutError
from agent_orchestrator import run_turn


SOURCE = {'reference': 'https://housing.example.org/standards', 'label': '합성 주택 지침'}
FACT = {'text': '합성 기관이 안내한 일반 기준은 18개월입니다.', 'citations': [SOURCE]}


def planned(query=None, answer=''):
    return {'intent': 'help', 'proposal': None, 'answer': answer, 'citations': [], 'externalQuery': query}


def process(plan, search=None, message='공공기관이 안내한 일반 기준은 무엇인가요?'):
    provider = StubProvider(scripted=[plan], web_scripted=[] if search is None else [search])
    result = run_turn(message, {'comparison': {}}, provider)
    return result, provider.web_calls


class AnalysisWebFallbackTests(unittest.TestCase):
    def test_internal_answer_does_not_search(self):
        result, calls = process(planned(answer='비교에 적용한 거래 기간을 확인할 수 있습니다.'))
        self.assertFalse(calls)
        self.assertEqual(result['status'], 'answered')
        self.assertNotIn('외부 검색', result['answer'])

    def test_external_only_and_mixed_answers_keep_verified_sources_after_planning(self):
        for internal in ('', '거래 기간은 분석의 비교 조건에서 확인할 수 있습니다.'):
            with self.subTest(internal=internal):
                result, calls = process(planned('공공 주택 일반 기준', internal), {'passages': [FACT, {
                    'text': '합성 기관이 지침의 적용 범위를 안내합니다.', 'citations': [SOURCE],
                }]})
                self.assertEqual(len(calls), 1)
                self.assertEqual(result['status'], 'answered')
                self.assertTrue(result['answer'].startswith((internal + '\n\n' if internal else '') + '외부 검색\n'))
                self.assertIn('18개월입니다. [1]', result['answer'])
                self.assertEqual(result['answer'].count('[1]'), 2)
                self.assertEqual(result['citations'], [{'kind': 'external_web', **SOURCE}])

    def test_external_evidence_cannot_validate_private_analysis_values_or_fabricated_links(self):
        false_claim = planned('공공 주택 일반 기준', '이 단지의 비교 가격은 381억 원입니다.')
        result, calls = process(false_claim, {'passages': [FACT]})
        self.assertEqual(len(calls), 1)
        self.assertEqual(result['status'], 'answered')
        self.assertNotIn('381', result['answer'])
        self.assertIn('확인할 수 없습니다', result['answer'])
        self.assertIn('18개월입니다. [1]', result['answer'])
        forged = planned('공공 주택 일반 기준', '웹에서 확인했습니다.')
        forged['citations'] = [{'kind': 'external_web', **SOURCE}]
        for output in (forged, planned('주택 비교', '이 아파트 매수를 강력 추천합니다.')):
            result, calls = process(output, {'passages': [FACT]})
            self.assertEqual(result['status'], 'rejected')
            self.assertFalse(calls)
            self.assertFalse(result['citations'])

    def test_no_sources_and_search_failure_are_distinguished(self):
        for search, text in (({'passages': []}, '공개 출처를 확인하지 못했습니다'),
                             (LLMTimeoutError(), '연결하지 못했습니다')):
            result, calls = process(planned('공개 기준'), search)
            self.assertTrue(calls)
            self.assertEqual(result['status'], 'answered')
            self.assertIn(text, result['answer'])
            self.assertFalse(result['citations'])

    def test_private_values_and_explicit_no_search_do_not_go_to_the_web(self):
        for query in ('사용자 세종대로 175 경로', '대출 심사 내 연봉 8700만원', '연락처 test@example.org'):
            result, calls = process(planned(query))
            self.assertFalse(calls)
            self.assertIn('개인정보', result['answer'])
        result, calls = process(planned('공공 주택 기준'), message='웹 검색하지 말고 알려 주세요.')
        self.assertFalse(calls)
        self.assertFalse(result['citations'])

    def test_unsafe_or_uncited_statements_are_not_displayed(self):
        result, _ = process(planned('주택 제도'), {'passages': [
            {'text': '이 청약을 강력 추천합니다.', 'citations': [SOURCE]},
            {'text': '출처를 확인할 수 없는 내용입니다.', 'citations': []},
            {'text': '검증되지 않은 내용입니다.', 'citations': [{'reference': 'javascript:void(0)', 'label': '자료'}]},
        ]})
        self.assertFalse(result['citations'])
        self.assertNotIn('강력 추천', result['answer'])
        self.assertIn('출처를 확인하지 못했습니다', result['answer'])
