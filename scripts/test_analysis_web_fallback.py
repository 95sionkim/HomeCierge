"""합성 분석과 검색 대역으로 분석·외부 근거·법령 판본 검증과 오류 시 표시를 검사한다."""
import json
import unittest

from agent_legal_web import classify_official_law
from agent_llm import (
    LLMAuthError, LLMBadResponseError, LLMRateLimitError, LLMTimeoutError, LLMUpstreamError, StubProvider,
)
from agent_orchestrator import run_turn


# 모든 상수와 응답은 오프라인 검증용 합성 자료다.
SOURCE = {'reference': 'https://housing.example.org/standards', 'label': '합성 주택 지침'}
FACT = {'text': '합성 기관이 안내한 일반 기준은 18개월입니다.', 'citations': [SOURCE]}
LAW_QUESTION = '공고일 시행 주택공급에 관한 규칙 제2조 무주택세대구성원 정의를 국가법령정보센터 원문에서 찾아 조문 링크'
RAW_LAW_QUESTION = '이 공고가 나온 날짜에 시행되던 「주택공급에 관한 규칙」 제2조의 무주택세대구성원 정의를 국가법령정보센터 원문에서 찾아 조문 링크를 붙여 주세요.'
LAW_URL = 'https://www.law.go.kr/LSW/lsInfoP.do?lsiSeq=990001&efYd=20260401'
LAW_PINNED_ART2 = LAW_URL + '&joNo=000200'
LAW_LABEL_ART2 = '주택공급에 관한 규칙 제2조 · 법제처 국가법령정보센터'
LAW_TEXT = '합성 제2조의 예시는 무주택세대구성원의 정의를 다룹니다.'
LAW_BASIS = {'noticeDate': '2026-06-15', 'currentDate': '2026-12-02', 'versions': {
    '2026-06-15': {'title': '주택공급에 관한 규칙', 'asOf': '2026-06-15',
                   'mst': '990001', 'effectiveOn': '2026-04-01'},
    '2026-12-02': {'title': '주택공급에 관한 규칙', 'asOf': '2026-12-02',
                   'mst': '990002', 'effectiveOn': '2026-11-01'},
}}
LAW_BASIS_FULL = {'noticeDate': '2026-06-15', 'currentDate': '2026-12-02', 'versions': {
    '2026-06-15': {'title': '주택공급에 관한 규칙', 'asOf': '2026-06-15', 'mst': '990001',
                   'lawId': '008243', 'promulgatedOn': '2026-04-01', 'effectiveOn': '2026-04-01'},
    '2026-12-02': {'title': '주택공급에 관한 규칙', 'asOf': '2026-12-02', 'mst': '990002',
                   'lawId': '008243', 'promulgatedOn': '2026-11-01', 'effectiveOn': '2026-11-01'},
}}
LAW_BASIS_SAME_AS_CURRENT = {'noticeDate': '2026-06-15', 'currentDate': '2026-12-02', 'versions': {
    '2026-06-15': {'title': '주택공급에 관한 규칙', 'asOf': '2026-06-15', 'mst': '990001',
                   'lawId': '008243', 'promulgatedOn': '2026-04-01', 'effectiveOn': '2026-04-01'},
    '2026-12-02': {'title': '주택공급에 관한 규칙', 'asOf': '2026-12-02', 'mst': '990001',
                   'lawId': '008243', 'promulgatedOn': '2026-04-01', 'effectiveOn': '2026-04-01'},
}}


def planned(query=None, answer=''):
    return {'intent': 'help', 'proposal': None, 'answer': answer, 'citations': [], 'externalQuery': query}


def process(plan, search=None, message='공공기관이 안내한 일반 기준은 무엇인가요?', context=None):
    provider = StubProvider(scripted=[plan], web_scripted=[] if search is None else [search])
    result = run_turn(message, context or {'comparison': {}}, provider)
    return result, provider.web_calls


class AnalysisWebFallbackTests(unittest.TestCase):
    def test_official_request_searches_even_when_planner_replies_without_a_query(self):
        result, calls = process(
            planned(answer='모델이 추정한 확인되지 않은 무주택세대구성원 정의입니다.'),
            {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]},
            LAW_QUESTION, {'comparison': {'target': {'edition': '2026-06-15'}}})
        self.assertEqual(result['status'], 'answered')
        self.assertEqual(len(calls), 1)
        self.assertIn('site:law.go.kr 주택공급에 관한 규칙 제2조 무주택세대구성원', calls[0])
        self.assertNotIn('2026-06-15', calls[0])
        self.assertIn('공식 모집공고일을 확인하지 못했습니다', result['answer'])
        self.assertNotIn('정의입니다', result['answer'])
        self.assertEqual(result['citations'], [])

    def test_official_request_binds_the_notice_version_and_article_in_the_citation(self):
        result, calls = process(
            planned('연락처 test@example.org', '확인되지 않은 법령 설명입니다.'),
            {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL + '#J2:0'}]}]},
            LAW_QUESTION, {'comparison': {}, 'lawBasis': LAW_BASIS})
        self.assertEqual(len(calls), 1)
        self.assertNotIn('test@example.org', calls[0])
        self.assertIn('2026-06-15', calls[0])
        self.assertIn('lsiSeq 990001', calls[0])
        self.assertIn('시행일 2026-04-01', calls[0])
        self.assertIn('기준일 2026-06-15, 시행일 2026-04-01', result['answer'])
        self.assertIn(LAW_TEXT + ' [1]', result['answer'])
        self.assertEqual(result['citations'], [{
            'kind': 'external_web', 'reference': LAW_PINNED_ART2, 'label': LAW_LABEL_ART2,
        }])

    def test_pinned_notice_version_accepts_standard_params_and_korean_pinned_paths(self):
        korean_pinned = 'https://www.law.go.kr/법령/주택공급에관한규칙/(20260401,01592,20260401)/제2조'
        for url in (
            LAW_URL + '&chrClsCd=010202&ancYnChk=0&lsId=008243&utm_source=openai',
            'https://law.go.kr/lsInfoR.do?lsiSeq=990001&efYd=20260401&lsId=8243&urlMode=lsInfoP&viewCls=lsInfoP&nwJoYnInfo=Y&efGubun=Y',
            korean_pinned,
            korean_pinned + '(정의)/?utm_source=chatgpt.com',
        ):
            with self.subTest(url=url):
                result, calls = process(
                    planned(),
                    {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': url}]}]},
                    LAW_QUESTION, {'comparison': {}, 'lawBasis': LAW_BASIS_FULL},
                )
                self.assertEqual(len(calls), 1)
                self.assertIn('기준일 2026-06-15, 시행일 2026-04-01', result['answer'])
                self.assertIn(LAW_TEXT + ' [1]', result['answer'])
                self.assertEqual(result['citations'], [{
                    'kind': 'external_web', 'reference': LAW_PINNED_ART2, 'label': LAW_LABEL_ART2,
                }])

    def test_same_as_current_accepts_official_current_article_url_and_pins_citation(self):
        direct = 'https://www.law.go.kr/법령/주택공급에관한규칙/제2조'
        followup = '합성 후속 문장으로 세대원 구성의 세부 범위를 이어서 설명합니다.'
        unrelated = '합성 제3조는 적용 대상 주택을 따로 정합니다.'
        for url in (direct, direct + '/', direct + '(정의)?utm_source=openai', 'https://www.law.go.kr/법령/주택공급에관한규칙'):
            with self.subTest(url=url):
                result, calls = process(
                    planned(),
                    {'passages': [
                        {'text': LAW_TEXT, 'citations': [{'reference': url}]},
                        {'text': followup, 'citations': [{'reference': url}]},
                        {'text': unrelated, 'citations': [{'reference': url}]},
                    ]},
                    RAW_LAW_QUESTION, {'comparison': {}, 'lawBasis': LAW_BASIS_SAME_AS_CURRENT},
                )
                self.assertEqual(len(calls), 1)
                self.assertIn('기준일 2026-06-15, 시행일 2026-04-01', result['answer'])
                self.assertIn(LAW_TEXT + ' [1]', result['answer'])
                self.assertIn(followup + ' [1]', result['answer'])
                self.assertNotIn(unrelated, result['answer'])
                self.assertEqual(result['citations'], [{
                    'kind': 'external_web', 'reference': LAW_PINNED_ART2, 'label': LAW_LABEL_ART2,
                }])

    def test_different_or_unverified_current_version_rejects_unpinned_current_text_and_shows_saved_pinned_link(self):
        direct = 'https://www.law.go.kr/법령/주택공급에관한규칙/제2조'
        notice_only_basis = {
            'noticeDate': '2026-06-15',
            'currentDate': '2026-12-02',
            'versions': {'2026-06-15': LAW_BASIS['versions']['2026-06-15']},
        }
        for basis_label, law_basis in (('different_current', LAW_BASIS), ('missing_current', notice_only_basis)):
            with self.subTest(basis_label=basis_label):
                result, _ = process(
                    planned(answer='출처가 확인되지 않은 설명입니다.'),
                    {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': direct + '?utm_source=openai'}]}]},
                    RAW_LAW_QUESTION, {'comparison': {}, 'lawBasis': law_basis},
                )
                self.assertIn('기준일 2026-06-15, 시행일 2026-04-01 판본은 확인했으나', result['answer'])
                self.assertIn('해당 판본과 조문을 함께 확인하지 못했습니다', result['answer'])
                self.assertNotIn(LAW_TEXT, result['answer'])
                self.assertEqual(result['citations'], [{
                    'kind': 'external_web', 'reference': LAW_PINNED_ART2, 'label': LAW_LABEL_ART2,
                }])

    def test_official_request_rejects_unpinned_other_version_or_article_and_unofficial_urls(self):
        for url, text in (
            ('https://legal.example.org/LSW/lsInfoP.do?lsiSeq=990001&efYd=20260401', LAW_TEXT),
            (LAW_URL.replace('990001', '990002'), LAW_TEXT),
            (LAW_URL + '&joNo=000300', LAW_TEXT),
            (LAW_URL, LAW_TEXT.replace('제2조', '제3조')),
            (LAW_URL + '&OC=not-public', LAW_TEXT),
            (LAW_URL + '&lsId=009999', LAW_TEXT),
            ('https://www.law.go.kr/법령/주택공급에관한규칙/(20261101,01592,20261101)/제2조', LAW_TEXT),
        ):
            with self.subTest(url=url, text=text):
                result, calls = process(
                    planned(answer='합성 법령 설명입니다.'),
                    {'passages': [{'text': text, 'citations': [{'reference': url}]}]},
                    LAW_QUESTION, {'comparison': {}, 'lawBasis': LAW_BASIS_FULL},
                )
                self.assertEqual(len(calls), 1)
                self.assertIn('기준일 2026-06-15, 시행일 2026-04-01 판본은 확인했으나', result['answer'])
                self.assertIn('해당 판본과 조문을 함께 확인하지 못했습니다', result['answer'])
                self.assertNotIn(text, result['answer'])
                self.assertEqual(result['citations'], [{
                    'kind': 'external_web', 'reference': LAW_PINNED_ART2, 'label': LAW_LABEL_ART2,
                }])

    def test_version_unverified_distinguishes_notice_from_current_and_general_questions(self):
        unpinned_basis = {'noticeDate': '2026-06-15', 'currentDate': '2026-12-02', 'versions': {}}
        direct = 'https://www.law.go.kr/법령/주택공급에관한규칙/제2조'

        # 1) 공고일 기준 질문(판본 미등록): 내용 단정 금지, 공식 탐색 링크가 있으면 링크만 첨부
        notice_with_nav, _ = process(
            planned(),
            {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': direct + '?utm_source=openai'}]}]},
            RAW_LAW_QUESTION, {'comparison': {}, 'lawBasis': unpinned_basis},
        )
        self.assertIn('2026-06-15에 시행된 공식 판본을 확인하지 못했습니다', notice_with_nav['answer'])
        self.assertNotIn(LAW_TEXT, notice_with_nav['answer'])
        self.assertEqual([c['reference'] for c in notice_with_nav['citations']], [direct])

        notice_unverified_url, _ = process(
            planned(),
            {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]},
            RAW_LAW_QUESTION, {'comparison': {}, 'lawBasis': unpinned_basis},
        )
        self.assertIn('2026-06-15에 시행된 공식 판본을 확인하지 못했습니다', notice_unverified_url['answer'])
        self.assertNotIn(LAW_TEXT, notice_unverified_url['answer'])
        self.assertEqual(notice_unverified_url['citations'], [])

        # 2) 현행/일반 질문(판본 미등록): 판본(MST) 미확인 명시 + 공식 현행 조문 안내
        for question in (
            '현행 주택공급에 관한 규칙 제2조 무주택세대구성원 정의 원문 링크',
            '주택공급에 관한 규칙 제2조 무주택세대구성원 정의 원문 링크',
        ):
            with self.subTest(question=question):
                current_res, _ = process(
                    planned(),
                    {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': direct}]}]},
                    question, {'comparison': {}, 'lawBasis': unpinned_basis},
                )
                self.assertIn('조회일 2026-12-02 기준 저장된 시행 판본(MST)은 미확인이므로', current_res['answer'])
                self.assertIn(LAW_TEXT + ' [1]', current_res['answer'])
                self.assertEqual([c['reference'] for c in current_res['citations']], [direct])

        # 비OC 공식 lsInfoP.do (lsiSeq 또는 lsId) 허용, OC 파라미터는 거부
        for detail_url, expected_ref in (
            (LAW_URL + '&chrClsCd=010202', LAW_PINNED_ART2),
            ('https://www.law.go.kr/LSW/lsInfoP.do?lsId=008243&chrClsCd=010202',
             'https://www.law.go.kr/LSW/lsInfoP.do?lsId=008243&joNo=000200'),
        ):
            with self.subTest(detail_url=detail_url):
                detail_res, _ = process(
                    planned(),
                    {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': detail_url}]}]},
                    '현행 주택공급에 관한 규칙 제2조 무주택세대구성원 정의 원문 링크',
                    {'comparison': {}, 'lawBasis': unpinned_basis},
                )
                self.assertIn(LAW_TEXT + ' [1]', detail_res['answer'])
                self.assertEqual([c['reference'] for c in detail_res['citations']], [expected_ref])

        oc_res, _ = process(
            planned(),
            {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL + '&OC=secret'}]}]},
            '현행 주택공급에 관한 규칙 제2조 무주택세대구성원 정의 원문 링크',
            {'comparison': {}, 'lawBasis': unpinned_basis},
        )
        self.assertNotIn(LAW_TEXT, oc_res['answer'])
        self.assertEqual(oc_res['citations'], [])

        # 340자 긴 조문 + 긴 판본 미확인 접두어가 400자 한도로 버려지지 않아야 한다.
        long_text = '합성 제2조 무주택세대구성원 정의 ' + ('가' * (340 - len('합성 제2조 무주택세대구성원 정의 ')))
        long_res, _ = process(
            planned(),
            {'passages': [{'text': long_text, 'citations': [{'reference': direct}]}]},
            '현행 주택공급에 관한 규칙 제2조 무주택세대구성원 정의 원문 링크',
            {'comparison': {}, 'lawBasis': unpinned_basis},
        )
        self.assertIn('저장된 시행 판본(MST)은 미확인이므로', long_res['answer'])
        self.assertIn(long_text + ' [1]', long_res['answer'])

    def test_search_failure_distinguishes_pinned_version_from_unverified_version(self):
        # 판본 확인됨 + 검색 실패 -> 기준일·시행일·검색 실패 명시 + 판본 원문 링크
        pinned_fail, calls = process(
            planned(), LLMTimeoutError(), LAW_QUESTION, {'comparison': {}, 'lawBasis': LAW_BASIS},
        )
        self.assertEqual(len(calls), 1)
        self.assertIn('기준일 2026-06-15, 시행일 2026-04-01 판본은 확인했으나', pinned_fail['answer'])
        self.assertIn('외부 검색에 연결하지 못해', pinned_fail['answer'])
        self.assertEqual(pinned_fail['citations'], [{
            'kind': 'external_web', 'reference': LAW_PINNED_ART2, 'label': LAW_LABEL_ART2,
        }])

        # 판본 미확인(공고일) + 검색 실패 -> 판본 미확인·검색 실패 명시, 인용 없음
        unpinned_basis = {'noticeDate': '2026-06-15', 'currentDate': '2026-12-02', 'versions': {}}
        unpinned_fail, _ = process(
            planned(), LLMTimeoutError(), LAW_QUESTION, {'comparison': {}, 'lawBasis': unpinned_basis},
        )
        self.assertIn('2026-06-15에 시행된 공식 판본을 확인하지 못했습니다', unpinned_fail['answer'])
        self.assertIn('외부 검색에 연결하지 못했습니다', unpinned_fail['answer'])
        self.assertEqual(unpinned_fail['citations'], [])

        # 판본 미확인(현행) + 검색 실패 -> 판본(MST) 미확인·검색 실패 명시, 인용 없음
        current_fail, _ = process(
            planned(),
            LLMTimeoutError(),
            '현행 주택공급에 관한 규칙 제2조 원문 링크',
            {'comparison': {}, 'lawBasis': unpinned_basis},
        )
        self.assertIn('공식 판본(MST)을 확인하지 못했으며', current_fail['answer'])
        self.assertIn('외부 검색에 연결하지 못했습니다', current_fail['answer'])
        self.assertEqual(current_fail['citations'], [])

        # 검색 금지(_NO_WEB) 명시 시 법령 질문도 외부 검색 및 외부 인용을 붙이지 않는다.
        no_web_res, no_web_calls = process(
            planned(),
            {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]},
            '웹 검색하지 말고 ' + LAW_QUESTION,
            {'comparison': {}, 'lawBasis': LAW_BASIS},
        )
        self.assertEqual(no_web_calls, [])
        self.assertEqual(no_web_res['citations'], [])

    def test_ambiguous_or_invalid_dates_and_missing_notice_date_stay_unverified(self):
        for question in (
            '공고일 당시와 현행 주택공급에 관한 규칙 제2조 원문 링크',
            '2026-06-15 기준과 2026-12-02 기준 주택공급에 관한 규칙 제2조 원문 링크',
            '2026-02-30 기준 주택공급에 관한 규칙 제2조 원문 링크',
            '2026년 2월 30일 시행 주택공급규칙 제2조 원문 링크',
        ):
            with self.subTest(question=question):
                classified = classify_official_law(question)
                self.assertIsNotNone(classified)
                self.assertEqual(classified['basis'], 'unverified')
                result, _ = process(
                    planned(),
                    {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]},
                    question, {'comparison': {}, 'lawBasis': LAW_BASIS},
                )
                self.assertIn('법령 기준일을 확인하지 못했습니다', result['answer'])
                self.assertNotIn(LAW_TEXT, result['answer'])
                self.assertEqual(result['citations'], [])

        # 공고일 미확인(noticeDate=None)
        no_notice_basis = {'noticeDate': None, 'currentDate': '2026-12-02', 'versions': LAW_BASIS['versions']}
        result, _ = process(
            planned(),
            {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]},
            RAW_LAW_QUESTION, {'comparison': {}, 'lawBasis': no_notice_basis},
        )
        self.assertIn('공식 모집공고일을 확인하지 못했습니다', result['answer'])
        self.assertNotIn(LAW_TEXT, result['answer'])
        self.assertEqual(result['citations'], [])

    def test_short_title_date_variants_topic_inference_multi_article_and_no_article_requests(self):
        # 1) 주택공급규칙 줄임말 + 점/한국어 날짜 형식 + 제2조와 타 조문(제53조) 동시 언급 문장
        cross_ref_text = '합성 제2조는 무주택세대구성원을 정의하며 주택 소유 예외는 제53조를 참고합니다.'
        for question in (
            '2026.06.15 기준 주택공급규칙 제2조 무주택세대구성원 정의 원문 링크',
            '2026년 6월 15일 시행 주택공급규칙 제2조 무주택세대구성원 정의 원문 링크',
            '2026-06-15 당시 시행 주택공급규칙 제2조 무주택세대구성원 정의 원문 링크',
        ):
            with self.subTest(question=question):
                result, calls = process(
                    planned(),
                    {'passages': [{'text': cross_ref_text, 'citations': [{'reference': LAW_URL}]}]},
                    question, {'comparison': {}, 'lawBasis': LAW_BASIS},
                )
                self.assertIn('2026-06-15', calls[0])
                self.assertIn(cross_ref_text + ' [1]', result['answer'])
                self.assertEqual([c['reference'] for c in result['citations']], [LAW_PINNED_ART2])

        # 2) 무주택세대구성원 + 공식 법령 키워드만으로 주택공급에 관한 규칙 분류 + 조문 미지정
        no_art_question = '공고일 시행 무주택세대구성원 정의를 법령 원문에서 찾아 링크를 붙여 주세요.'
        no_art_text = '합성 무주택세대구성원은 세대원 전원이 주택을 소유하지 않은 세대의 구성원을 말합니다.'
        bare_rule_url = 'https://www.law.go.kr/법령/주택공급에관한규칙'
        result, calls = process(
            planned(),
            {'passages': [{'text': no_art_text, 'citations': [{'reference': bare_rule_url}]}]},
            no_art_question, {'comparison': {}, 'lawBasis': LAW_BASIS_SAME_AS_CURRENT},
        )
        self.assertIn('site:law.go.kr 주택공급에 관한 규칙 무주택세대구성원', calls[0])
        self.assertIn(no_art_text + ' [1]', result['answer'])
        self.assertEqual(result['citations'], [{
            'kind': 'external_web',
            'reference': LAW_URL,
            'label': '주택공급에 관한 규칙 · 법제처 국가법령정보센터',
        }])

        # 조문 미지정 질문에서 복수 조문 언급 문장도 주제·공식 URL이 맞으면 인정
        multi_art_text = '합성 제2조와 제53조는 무주택세대구성원의 정의와 판정 예외를 다룹니다.'
        multi_res, _ = process(
            planned(),
            {'passages': [{'text': multi_art_text, 'citations': [{'reference': LAW_URL}]}]},
            no_art_question, {'comparison': {}, 'lawBasis': LAW_BASIS},
        )
        self.assertIn(multi_art_text + ' [1]', multi_res['answer'])
        self.assertEqual([c['reference'] for c in multi_res['citations']], [LAW_URL])

    def test_other_laws_use_official_law_domain_and_separate_version_notice(self):
        # 1) 현행/일반 타 법령: 개인정보는 검색어에 넣지 않고 비공식 출처를 제외하며 공식 law.go.kr만 인용
        unofficial = 'https://blog.example.org/housing-law-54'
        official = 'https://www.law.go.kr/법령/주택법/제54조'
        text = '합성 주택법 제54조는 공급질서 교란 행위를 금지합니다.'
        result, calls = process(
            planned(),
            {'passages': [
                {'text': '합성 블로그의 주택법 제54조 설명입니다.', 'citations': [{'reference': unofficial, 'label': '합성 블로그'}]},
                {'text': text, 'citations': [{'reference': official + '?utm_source=openai', 'label': '주택법 제54조'}]},
            ]},
            '문의 test@example.org, 서울 세종대로 175 기준 주택법 제54조 공급질서 교란 금지 원문 링크 알려줘',
            {'comparison': {}, 'lawBasis': LAW_BASIS},
        )
        self.assertEqual(len(calls), 1)
        self.assertIn('site:law.go.kr 주택법 제54조 공급질서', calls[0])
        self.assertNotIn('test@example.org', calls[0])
        self.assertNotIn('세종대로', calls[0])
        self.assertIn('조회일 2026-12-02 기준 별도 저장 판본은 미확인이므로', result['answer'])
        self.assertIn(text + ' [1]', result['answer'])
        self.assertNotIn('합성 블로그', result['answer'])
        self.assertEqual([c['reference'] for c in result['citations']], [official])

        # 2) 특정일/공고일 타 법령: 별도 저장 판본이 없으므로 과거 적용 단정 없이 원문 확인 안내
        past_res, past_calls = process(
            planned(),
            {'passages': [{'text': text, 'citations': [{'reference': official, 'label': '주택법 제54조'}]}]},
            '2026-06-15 기준 주택법 제54조 원문 링크 알려줘',
            {'comparison': {}, 'lawBasis': LAW_BASIS},
        )
        self.assertIn('site:law.go.kr 주택법 제54조', past_calls[0])
        self.assertIn('기준일 2026-06-15 시행 판본은 별도 저장·대조되지 않아', past_res['answer'])
        self.assertNotIn(text, past_res['answer'])
        self.assertEqual([c['reference'] for c in past_res['citations']], [official])

        # 3) 시행령·시행규칙·청약 규정 등 타 법령 분류 및 검색 실패 처리
        for question, expected_title in (
            ('공공주택 특별법 시행규칙 제13조 원문 링크', '공공주택 특별법 시행규칙'),
            ('주택법 시행령 제60조의2 조문 원문', '주택법 시행령'),
            ('청약 규정 원문을 국가법령정보센터에서 찾아줘', '청약 규정'),
            ('이 공고에 적용되는 청약 규정은 어디에서 확인해?', '청약 규정'),
        ):
            with self.subTest(question=question):
                classified = classify_official_law(question)
                self.assertIsNotNone(classified)
                self.assertEqual(classified['kind'], 'other_law')
                self.assertEqual(classified['title'], expected_title)

        # 긴 유효 MST(18자리)가 개인정보 숫자 패턴(_PRIVATE_QUERY)에 오탐 차단되지 않는다.
        long_mst = '123456789012345678'
        long_mst_url = f'https://www.law.go.kr/LSW/lsInfoP.do?lsiSeq={long_mst}&efYd=20260401'
        long_mst_basis = {'noticeDate': '2026-06-15', 'currentDate': '2026-12-02', 'versions': {
            '2026-06-15': {'title': '주택공급에 관한 규칙', 'asOf': '2026-06-15',
                           'mst': long_mst, 'effectiveOn': '2026-04-01'},
        }}
        long_mst_res, long_mst_calls = process(
            planned(),
            {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': long_mst_url}]}]},
            LAW_QUESTION, {'comparison': {}, 'lawBasis': long_mst_basis},
        )
        self.assertEqual(len(long_mst_calls), 1)
        self.assertIn(f'lsiSeq {long_mst}', long_mst_calls[0])
        self.assertIn(LAW_TEXT + ' [1]', long_mst_res['answer'])
        self.assertEqual([c['reference'] for c in long_mst_res['citations']], [long_mst_url + '&joNo=000200'])

        other_fail, _ = process(
            planned(), LLMTimeoutError(), '2026-06-15 기준 주택법 제54조 원문 링크', {'comparison': {}, 'lawBasis': LAW_BASIS},
        )
        self.assertIn('별도 저장·대조되지 않아', other_fail['answer'])
        self.assertIn('외부 검색에 연결하지 못했습니다', other_fail['answer'])
        self.assertEqual(other_fail['citations'], [])

        # 4) lawBasis 선택 필드(lawId/promulgatedOn) 검증 경계: null 호환, 범위 초과·형식 오류는 미확인 처리
        null_optional = {'noticeDate': '2026-06-15', 'currentDate': '2026-12-02', 'versions': {
            '2026-06-15': {'title': '주택공급에 관한 규칙', 'asOf': '2026-06-15', 'mst': '990001',
                           'lawId': None, 'promulgatedOn': None, 'effectiveOn': '2026-04-01'},
        }}
        ok_null, _ = process(
            planned(),
            {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]},
            LAW_QUESTION, {'comparison': {}, 'lawBasis': null_optional},
        )
        self.assertIn(LAW_TEXT + ' [1]', ok_null['answer'])

        for bad_patch in ({'promulgatedOn': '2026-06-16'}, {'lawId': 'bad-id'}, {'lawId': '0000'}):
            with self.subTest(bad_patch=bad_patch):
                bad_basis = {'noticeDate': '2026-06-15', 'currentDate': '2026-12-02', 'versions': {
                    '2026-06-15': {**LAW_BASIS_FULL['versions']['2026-06-15'], **bad_patch},
                }}
                bad_res, _ = process(
                    planned(),
                    {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]},
                    LAW_QUESTION, {'comparison': {}, 'lawBasis': bad_basis},
                )
                self.assertIn('2026-06-15에 시행된 공식 판본을 확인하지 못했습니다', bad_res['answer'])
                self.assertNotIn(LAW_TEXT, bad_res['answer'])
                self.assertEqual(bad_res['citations'], [])

        # 5) 일반 분석 질문은 법령 요청으로 오분류하지 않는다.
        for normal_question in (
            '왜 이 거래만 포함됐어?',
            '보류 사유 알려줘',
            '공공기관이 안내한 일반 기준은 무엇인가요?',
            '웹 검색하지 말고 알려 주세요.',
            '이 공고 PDF 원문에서 분양가 확인해줘',
            '법정동 기준 알려줘',
            '주변 단지 비교 규칙 알려줘',
        ):
            with self.subTest(normal_question=normal_question):
                self.assertIsNone(classify_official_law(normal_question))

    def test_common_notice_date_phrases_use_the_same_saved_notice_version(self):
        for question in (
            RAW_LAW_QUESTION,
            RAW_LAW_QUESTION.replace('이 공고가 나온 날짜', '공고가 발표된 날'),
            RAW_LAW_QUESTION.replace('이 공고가 나온 날짜', '모집공고를 낸 날'),
            RAW_LAW_QUESTION.replace('이 공고가 나온 날짜', '입주자 모집공고 게시일'),
        ):
            with self.subTest(question=question):
                result, calls = process(
                    planned(),
                    {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]},
                    question, {'comparison': {}, 'lawBasis': LAW_BASIS},
                )
                self.assertIn('2026-06-15', calls[0])
                self.assertNotIn('2026-12-02', calls[0])
                self.assertIn(LAW_TEXT + ' [1]', result['answer'])

    def test_current_and_explicit_law_dates_do_not_substitute_the_notice_date(self):
        for basis, as_of, url in (
            ('현행', '2026-12-02', LAW_URL.replace('990001', '990002').replace('20260401', '20261101')),
            ('2026-06-15 기준', '2026-06-15', LAW_URL),
        ):
            result, calls = process(
                planned(),
                {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': url}]}]},
                f'{basis} 주택공급에 관한 규칙 제2조의 조문 원문 링크를 알려주세요.',
                {'comparison': {}, 'lawBasis': LAW_BASIS},
            )
            self.assertIn(as_of, calls[0])
            self.assertTrue(result['citations'])

    def test_official_lookup_preserves_grounded_analysis_and_strips_only_law_tail_sentences(self):
        comparison = {
            'conditions': {
                'period': {'status': 'confirmed', 'start': '2026-01-01', 'end': '2026-06-30'},
            },
        }
        internal_sentence = '적용된 계약 기간은 2026-01-01부터 2026-06-30까지입니다.'
        plan = {
            **planned('공개 규칙 링크', internal_sentence + ' 법령은 별도 확인합니다.'),
            'intent': 'period',
            'citations': [{'kind': 'condition', 'reference': 'period', 'label': '비교 기간'}],
        }
        result, calls = process(
            plan,
            {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]},
            '저장된 비교 기간도 알려 주고, ' + LAW_QUESTION,
            {'comparison': comparison, 'lawBasis': LAW_BASIS},
        )
        self.assertEqual(len(calls), 1)
        self.assertTrue(result['answer'].startswith(internal_sentence + '\n\n외부 검색\n'))
        self.assertNotIn('법령은 별도 확인합니다', result['answer'])
        self.assertIn(LAW_TEXT + ' [1]', result['answer'])
        self.assertEqual(result['citations'], [
            *plan['citations'],
            {'kind': 'external_web', 'reference': LAW_PINNED_ART2, 'label': LAW_LABEL_ART2},
        ])

        # 내부 문장이 모두 법령 관련이면 내부 인용을 비우고 외부 법령 결과만 반환한다.
        law_only_plan = {
            **planned('공개 규칙 링크', '법령은 별도 확인합니다.'),
            'intent': 'period',
            'citations': [{'kind': 'condition', 'reference': 'period', 'label': '비교 기간'}],
        }
        only_ext, _ = process(
            law_only_plan,
            {'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]},
            LAW_QUESTION,
            {'comparison': comparison, 'lawBasis': LAW_BASIS},
        )
        self.assertTrue(only_ext['answer'].startswith('외부 검색\n'))
        self.assertEqual(only_ext['citations'], [{
            'kind': 'external_web', 'reference': LAW_PINNED_ART2, 'label': LAW_LABEL_ART2,
        }])

    def test_legal_planner_instruction_guides_pure_vs_composite_tool_usage(self):
        comparison = {
            'conditions': {
                'period': {'status': 'confirmed', 'start': '2026-01-01', 'end': '2026-06-30'},
            },
        }
        # 1) 순수 법령 원문 요청: 내부 도구 생략 지시를 전달하고 도구 없이 1회 계획 + 1회 웹 검색으로 완료한다.
        pure_provider = StubProvider(
            scripted=[planned()],
            web_scripted=[{'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]}],
        )
        pure_res = run_turn(RAW_LAW_QUESTION, {'comparison': comparison, 'lawBasis': LAW_BASIS}, pure_provider)
        self.assertEqual(len(pure_provider.calls), 1)
        self.assertIn('내부 도구를 호출하지 말고', pure_provider.calls[0]['instructions'])
        self.assertIn('필요한 내부 도구를 사용해', pure_provider.calls[0]['instructions'])
        self.assertTrue(pure_provider.calls[0]['tools'])
        self.assertEqual(pure_res['toolCalls'], [{'name': 'search_public_web', 'ok': True}])
        self.assertEqual([c['reference'] for c in pure_res['citations']], [LAW_PINNED_ART2])

        # 2) 법령 + 저장된 분석 복합 질문: 내부 도구(read_comparison_summary)를 호출하고 내부·외부 인용을 함께 유지한다.
        internal_sentence = '적용된 계약 기간은 2026-01-01부터 2026-06-30까지입니다.'
        composite_provider = StubProvider(
            scripted=[
                {
                    'status': 'completed',
                    'output': [{
                        'type': 'function_call',
                        'call_id': 'call_synthetic_summary',
                        'name': 'read_comparison_summary',
                        'arguments': '{}',
                    }],
                    'usage': {'input_tokens': 300, 'output_tokens': 40},
                },
                {
                    **planned(None, internal_sentence),
                    'intent': 'period',
                    'citations': [{'kind': 'condition', 'reference': 'period', 'label': '비교 기간'}],
                },
            ],
            web_scripted=[{'passages': [{'text': LAW_TEXT, 'citations': [{'reference': LAW_URL}]}]}],
        )
        composite_res = run_turn(
            '저장된 비교 기간도 알려 주고, ' + RAW_LAW_QUESTION,
            {'comparison': comparison, 'lawBasis': LAW_BASIS},
            composite_provider,
        )
        self.assertEqual(len(composite_provider.calls), 2)
        self.assertEqual(composite_res['toolCalls'], [
            {'name': 'read_comparison_summary', 'ok': True},
            {'name': 'search_public_web', 'ok': True},
        ])
        self.assertTrue(composite_res['answer'].startswith(internal_sentence + '\n\n외부 검색\n'))
        self.assertIn(LAW_TEXT + ' [1]', composite_res['answer'])
        self.assertEqual(composite_res['citations'], [
            {'kind': 'condition', 'reference': 'period', 'label': '비교 기간'},
            {'kind': 'external_web', 'reference': LAW_PINNED_ART2, 'label': LAW_LABEL_ART2},
        ])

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
            {'text': '이 청약을 **강력** **추천**합니다.', 'citations': [SOURCE]},
            {'text': '출처를 확인할 수 없는 내용입니다.', 'citations': []},
            {'text': '검증되지 않은 내용입니다.', 'citations': [{'reference': 'javascript:void(0)', 'label': '자료'}]},
        ]})
        self.assertFalse(result['citations'])
        self.assertNotIn('강력 추천', result['answer'])
        self.assertIn('출처를 확인하지 못했습니다', result['answer'])

    def test_web_passages_strip_markdown_emphasis_and_keep_multiline_facts(self):
        result, _ = process(planned('합성 인근 철도 노선 계획'), {'passages': [
            {'text': '**합성 A선**은 2028년 개통 예정으로 안내됩니다.', 'citations': [SOURCE]},
            {'text': '__합성 B선__은 기본계획 검토 단계입니다.', 'citations': [SOURCE]},
        ]})
        self.assertEqual(result['status'], 'answered')
        self.assertNotIn('**', result['answer'])
        self.assertNotIn('__', result['answer'])
        self.assertIn('합성 A선은 2028년 개통 예정으로 안내됩니다. [1]', result['answer'])
        self.assertIn('합성 B선은 기본계획 검토 단계입니다. [1]', result['answer'])


def run_with_clock(plan, search, message='공공기관이 안내한 일반 기준은 무엇인가요?', elapsed=1.25):
    """합성 시계: 검색 직전 100초, 직후 100+elapsed초."""
    ticks = iter((100.0, 100.0 + elapsed))
    provider = StubProvider(scripted=[plan], web_scripted=[] if search is None else [search])
    result = run_turn(message, {'comparison': {}}, provider, monotonic=lambda: next(ticks))
    return result, provider.web_calls


class WebDiagnosticsTests(unittest.TestCase):
    """Q-66: 외부 검색 결과 코드·숫자만 usage.webDiagnostics에 남긴다(합성 자료)."""

    QUERY = '합성 인근 지하철 개통 예정 노선'

    def assert_private(self, diagnostics):
        self.assertLessEqual(set(diagnostics), {
            'code', 'elapsedMs', 'completedSubcalls', 'incompleteSubcalls', 'citedPassages', 'httpStatus',
        })
        self.assertRegex(diagnostics['code'], r'^[a-z][a-z0-9_]{1,47}$')
        for key, value in diagnostics.items():
            if key != 'code':
                self.assertIs(type(value), int, key)
        dumped = json.dumps(diagnostics, ensure_ascii=False)
        for leaked in (self.QUERY, '지하철', 'https', 'example', SOURCE['label'], FACT['text'], '?'):
            self.assertNotIn(leaked, dumped)

    def test_ok_partial_and_no_citations_codes(self):
        cases = (
            ({'passages': [FACT], 'subcalls': {'completed': 2, 'incomplete': 0}},
             {'code': 'ok', 'completedSubcalls': 2, 'incompleteSubcalls': 0, 'citedPassages': 1}),
            ({'passages': [FACT], 'subcalls': {'completed': 1, 'incomplete': 2}},
             {'code': 'partial_incomplete_subcalls', 'completedSubcalls': 1, 'incompleteSubcalls': 2, 'citedPassages': 1}),
            ({'passages': [], 'subcalls': {'completed': 1, 'incomplete': 1}},
             {'code': 'no_citations', 'completedSubcalls': 1, 'incompleteSubcalls': 1, 'citedPassages': 0}),
            ({'passages': []}, {'code': 'no_citations', 'citedPassages': 0}),
        )
        for search, expected in cases:
            with self.subTest(expected=expected['code']):
                result, calls = run_with_clock(planned(self.QUERY), search)
                self.assertEqual(calls, [self.QUERY])
                diagnostics = result['usage']['webDiagnostics']
                self.assertEqual(diagnostics, {**expected, 'elapsedMs': 1250})
                self.assert_private(diagnostics)
                if search['passages']:
                    self.assertIn('18개월입니다. [1]', result['answer'])
                else:
                    self.assertIn('공개 출처를 확인하지 못했습니다', result['answer'])

    def test_failure_codes_keep_the_unavailable_answer(self):
        bad = LLMBadResponseError('llm_web_bad_response', '합성 형식 오류')
        bad.web_diagnostics = {'code': 'all_subcalls_incomplete', 'completedSubcalls': 0, 'incompleteSubcalls': 2}
        cases = (
            (LLMTimeoutError(), {'code': 'timeout'}),
            (LLMRateLimitError(), {'code': 'http_429', 'httpStatus': 429}),
            (LLMUpstreamError(http_status=503), {'code': 'http_5xx', 'httpStatus': 503}),
            (LLMAuthError(http_status=403), {'code': 'http_auth', 'httpStatus': 403}),
            (LLMBadResponseError('llm_bad_response', '합성 거절', http_status=400), {'code': 'http_4xx', 'httpStatus': 400}),
            (LLMBadResponseError('llm_network_error', '합성 연결 오류'), {'code': 'network_error'}),
            (LLMBadResponseError('llm_web_bad_response', '합성 형식 오류'), {'code': 'format_error'}),
            (LLMBadResponseError('llm_invalid_json', '합성 JSON 오류'), {'code': 'format_error'}),
            (bad, {'code': 'all_subcalls_incomplete', 'completedSubcalls': 0, 'incompleteSubcalls': 2}),
        )
        for error, expected in cases:
            with self.subTest(expected=expected['code']):
                result, calls = run_with_clock(planned(self.QUERY), error, elapsed=0.5)
                self.assertTrue(calls)
                self.assertIn('연결하지 못했습니다', result['answer'])
                diagnostics = result['usage']['webDiagnostics']
                self.assertEqual(diagnostics, {**expected, 'elapsedMs': 500})
                self.assert_private(diagnostics)

    def test_skipped_searches_record_only_a_code(self):
        result, calls = process(planned('사용자 세종대로 175 경로'))
        self.assertFalse(calls)
        self.assertEqual(result['usage']['webDiagnostics'], {'code': 'blocked_query'})
        result, calls = process(planned('공공 주택 기준'), message='웹 검색하지 말고 알려 주세요.')
        self.assertFalse(calls)
        self.assertEqual(result['usage']['webDiagnostics'], {'code': 'declined_by_user'})
        provider = StubProvider(scripted=[planned(self.QUERY)], web_scripted=[])
        result = run_turn('공공기관이 안내한 일반 기준은 무엇인가요?', {'comparison': {}}, provider,
                          deadline=10.0, monotonic=lambda: 9.0)
        self.assertFalse(provider.web_calls)
        self.assertEqual(result['usage']['webDiagnostics'], {'code': 'budget_exhausted'})

    def test_no_web_turn_has_no_diagnostics(self):
        result, calls = process(planned(answer='비교에 적용한 거래 기간을 확인할 수 있습니다.'))
        self.assertFalse(calls)
        self.assertNotIn('webDiagnostics', result['usage'])


if __name__ == '__main__':
    unittest.main()
