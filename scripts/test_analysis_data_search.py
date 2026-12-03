"""Q-67 분석 대화 자료 검색(search_analysis_data)을 합성 자료로 검사한다.

모든 단지명·금액·날짜·번호는 오프라인 검사용 합성 자료이며 실제 API·PDF 응답이 아니다.
"""
import copy
import json
import unittest
from decimal import Decimal

import agent_data_search
import agent_llm
import agent_orchestrator
import agent_prompts

OFFICIAL_PAGE = 9
PDF_SOURCE = 'applyhome_notice_pdf'


def synthetic_comparison():
    """합성 비교 결과: 같은 동(합성동) 59㎡형 비교 단지 1곳, 다른 동 거래는 제외 목록에만 있다."""
    return {
        'dataOrigin': 'collected', 'completeness': 'complete', 'appliedScope': 'priority',
        'conditions': {'asOf': '2026-12-02', 'area': {'basis': 'exclusive_area_class', 'class': 59},
                       'period': {'status': 'confirmed', 'start': '2025-12-03', 'end': '2026-12-02'},
                       'tradeKinds': ['sale'], 'maxComparables': 5},
        'target': {'houseManageNo': '9900000077', 'noticeNo': '9900000077', 'edition': '2026-11-26',
                   'modelNo': '01', 'houseType': '059.9314B', 'name': '합성 하늘채 단지', 'areaClass': 59,
                   'noticeEvidence': {'source': 'applyhome_remainder'}},
        'noticePrice': {'status': 'confirmed', 'minWon': '841380975', 'maxWon': '841380975',
                        'confirmedRooms': [{'room': '104동 203호', 'salePriceWon': '823830975',
                                            'requiredOptionsWon': '17550000', 'subtotalWon': '841380975',
                                            'evidence': {'salePrice': [{'page': 5}]}}],
                        'heldRooms': []},
        'regionDecision': {'priority': {'code': '9900010700', 'name': '합성동', 'kind': 'dong',
                                        'evidence': {'source': 'mois_legal_region_codes'}}},
        'comparables': [{
            'complexId': 'aptseq:99999-47', 'name': '합성 동부', 'rank': 1, 'areaClass': 59,
            'identityEvidence': {'source': 'apt_trade'},
            'tradeStats': {'sale': {'count': 1, 'minWon': '880000000', 'medianWon': '880000000',
                                    'maxWon': '880000000', 'smallSample': True, 'status': 'confirmed',
                                    'observations': [{
                                        'contractDate': '2026-01-26', 'won': '880000000', 'exclusiveAreaM2': '59.7',
                                        'floor': '9', 'page': 2, 'position': 12, 'source': 'apt_trade',
                                        'recordId': 'col-apt_trade-99999-202601',
                                        'evidence': {'source': 'apt_trade'}}]}},
        }],
        'targetReferences': [], 'holds': [],
        'exclusions': [
            {'reasonCode': 'outside_applied_region', 'subject': 'trade', 'tradeKind': 'sale',
             'reference': {'recordId': 'col-apt_trade-99999-202503', 'source': 'apt_trade', 'page': 1, 'position': 1}},
            {'reasonCode': 'outside_area_class', 'subject': 'trade', 'tradeKind': 'sale',
             'reference': {'recordId': 'col-apt_trade-99999-202503', 'source': 'apt_trade', 'page': 1, 'position': 2}},
        ],
        'collections': [{'recordId': 'col-apt_trade-99999-202503', 'source': 'apt_trade', 'status': 'complete'}],
    }


def synthetic_search_data():
    """read_agent_reply_search_data RPC 형식의 합성 응답."""
    rooms = [{
        'room': '104동 203호', 'modelNo': '01', 'houseType': '059.9314B', 'status': 'confirmed', 'reasons': [],
        'salePriceWon': '823830975', 'requiredOptionsWon': '17550000', 'subtotalWon': '841380975', 'page': 5,
        'salePriceItems': [{'key': 'land', 'label': '대지비', 'won': '301000000'},
                           {'key': 'building', 'label': '건축비', 'won': '522830975'}],
        'buildings': ['104동'],
    }]
    # 문맥의 noticeDocument 상한(40개)을 넘는 호실: 105동 호실은 검색으로만 찾을 수 있다.
    for i in range(60):
        rooms.append({
            'room': f'105동 {(i % 20 + 1) * 100 + i // 20 + 1}호', 'modelNo': '02', 'houseType': '084.9876A',
            'status': 'confirmed', 'reasons': [], 'salePriceWon': str(1_101_230_000 + i * 1_000_000),
            'requiredOptionsWon': '21000000', 'subtotalWon': str(1_122_230_000 + i * 1_000_000), 'page': 6,
            'buildings': ['105동'],
        })
    rooms.append({'room': '106동 101호', 'modelNo': '02', 'houseType': '084.9876A', 'status': 'held',
                  'reasons': ['sale_price_unverified'], 'page': 6, 'buildings': ['106동']})
    trades = [
        # 비교 단지 관찰값(문맥에도 있음)
        {'recordId': 'col-apt_trade-99999-202601', 'source': 'apt_trade', 'page': 2, 'position': 12,
         'tradeKind': 'sale', 'contractDate': '2026-01-26', 'won': '880000000', 'exclusiveAreaM2': '59.7',
         'floor': '9', 'buildYear': '2001', 'aptNm': '합성 동부', 'umdNm': '합성동', 'sggCd': '99999',
         'cancellation': 'not_marked'},
        # 문맥에는 없는 2025년 3월 거래 3건(다른 동 1건, 다른 평형 1건, 취소 1건)
        {'recordId': 'col-apt_trade-99999-202503', 'source': 'apt_trade', 'page': 1, 'position': 1,
         'tradeKind': 'sale', 'contractDate': '2025-03-14', 'won': '731000000', 'exclusiveAreaM2': '59.94',
         'floor': '11', 'buildYear': '2008', 'aptNm': '합성 이웃', 'umdNm': '합성이웃동', 'sggCd': '99999',
         'cancellation': 'not_marked'},
        {'recordId': 'col-apt_trade-99999-202503', 'source': 'apt_trade', 'page': 1, 'position': 2,
         'tradeKind': 'sale', 'contractDate': '2025-03-21', 'won': '967000000', 'exclusiveAreaM2': '84.97',
         'floor': '4', 'buildYear': '2001', 'aptNm': '합성 동부', 'umdNm': '합성동', 'sggCd': '99999',
         'cancellation': 'not_marked'},
        {'recordId': 'col-apt_trade-99999-202503', 'source': 'apt_trade', 'page': 1, 'position': 3,
         'tradeKind': 'sale', 'contractDate': '2025-03-29', 'won': '755000000', 'exclusiveAreaM2': '59.7',
         'floor': '15', 'buildYear': '2001', 'aptNm': '합성 동부', 'umdNm': '합성동', 'sggCd': '99999',
         'cancellation': 'marked'},
    ]
    return {
        'status': 'ok',
        'notice': {'source': 'applyhome_remainder', 'status': 'reported', 'fields': {
            'HOUSE_NM': '합성 하늘채 단지', 'HSSPLY_ADRES': '합성시 합성구 합성동 1번지 일원',
            'RCRIT_PBLANC_DE': '20261126', 'SUBSCRPT_RCEPT_BGNDE': '20261208',
            'SPSPLY_RCEPT_BGNDE': '20261207', 'MVN_PREARNGE_YM': '202905'}},
        'housingTypes': {'source': 'applyhome_remainder_model', 'status': 'reported', 'items': [
            {'modelNo': '01', 'status': 'linked', 'reasons': [], 'houseType': '059.9314B',
             'supplyAreaM2': '81.5514', 'topAmountWon': '852000000'},
            {'modelNo': '02', 'status': 'linked', 'reasons': [], 'houseType': '084.9876A',
             'supplyAreaM2': '112.4012', 'topAmountWon': '1185000000'},
        ]},
        'noticeDocument': {
            'source': PDF_SOURCE,
            'complexInfo': {'status': 'confirmed', 'page': 2, 'fields': [
                {'label': '전매제한', 'value': '합성 당첨자발표일로부터 3년'},
                {'label': '특별공급 세대수', 'value': '합성 기관추천 12세대, 신혼부부 27세대'},
                {'label': '거주의무', 'value': '해당 없음'},
                {'label': '긴 항목', 'value': '가' * 350 + ' 끝부분 합성 조건 77개월'},
            ], 'schedule': [{'label': '입주예정', 'value': '2029년 5월 예정'},
                            {'label': '당첨자발표', 'value': '2026. 12. 16.', 'date': '2026-12-16'}],
                'inquiry': {'label': '분양문의', 'value': '000-0000-0000'}},
            'rooms': rooms, 'roomsTruncated': False,
            'paymentSchedules': [{
                'room': '105동 1201호', 'modelNo': '02', 'houseType': '084.9876A', 'item': 'sale_price',
                'totalWon': '1101230000', 'page': OFFICIAL_PAGE,
                'installments': [
                    {'stage': 'deposit', 'won': '110123000', 'trigger': 'contract_signing', 'dateStatus': 'relative'},
                    {'stage': 'interim', 'won': '660738000', 'date': '2027-06-15', 'dateStatus': 'exact'},
                    {'stage': 'balance', 'won': '330369000', 'trigger': 'move_in', 'dateStatus': 'relative'},
                ]}],
            'paymentSchedulesTruncated': False,
        },
        'trades': {'collections': [
            {'recordId': 'col-apt_trade-99999-202503', 'source': 'apt_trade', 'month': '2025-03',
             'requestRegionCode': '99999', 'status': 'complete', 'rowsReceived': 3, 'reportedTotalCount': 3},
            {'recordId': 'col-apt_trade-99999-202601', 'source': 'apt_trade', 'month': '2026-01',
             'requestRegionCode': '99999', 'status': 'partial', 'rowsReceived': 1, 'reportedTotalCount': 4},
        ], 'rows': trades, 'truncated': False, 'totalRows': len(trades)},
        # 서버가 보내면 안 되는 출처가 섞여 와도 작업자가 다시 거른다.
        'regionalNews': [{'source': 'naver_news', 'title': '합성 뉴스'}],
    }


def collected_context(**extra):
    comparison = synthetic_comparison()
    return {
        'comparison': comparison,
        'llmSourcePolicy': {
            'dataOrigin': 'collected',
            'allowedSources': ['applyhome_notice_pdf', 'applyhome_remainder', 'applyhome_remainder_model',
                               'apt_trade', 'mois_legal_region_codes'],
            'restrictedSources': [], 'hasRestrictedSources': False, 'newsExcluded': True,
        },
        **extra,
    }


def search(arguments, context=None, data=None):
    prepared = agent_orchestrator._prepare_context(context or collected_context())
    corpus = agent_data_search.build_corpus(prepared, synthetic_search_data() if data is None else data)
    full = {'query': '', 'kinds': None, 'room': None, 'dateFrom': None, 'dateTo': None, 'minWon': None,
            'maxWon': None, 'complexName': None, 'areaClass': None}
    full.update(arguments)
    return agent_data_search.search(full, corpus)


def tool_turn(arguments, call_id='call_search_1'):
    return {
        'status': 'completed',
        'output': [{'type': 'function_call', 'call_id': call_id, 'name': 'search_analysis_data',
                    'arguments': json.dumps(arguments, ensure_ascii=False)}],
        'usage': {'input_tokens': 200, 'output_tokens': 30, 'output_tokens_details': {'reasoning_tokens': 0}},
    }


def final(answer, query=None, intent='price'):
    return {'intent': intent, 'proposal': None, 'answer': answer, 'citations': [], 'externalQuery': query}


def args(**kwargs):
    base = {'query': '', 'kinds': None, 'room': None, 'dateFrom': None, 'dateTo': None, 'minWon': None,
            'maxWon': None, 'complexName': None, 'areaClass': None}
    base.update(kwargs)
    return base


class SearchHitTests(unittest.TestCase):
    def test_each_data_kind_is_found(self):
        cases = (
            ('105동 1201호 분양가', 'room', '1101230000'),
            ('입주 예정일', 'notice', '2029-05'),
            ('전매제한 기간', 'complex_info', '당첨자발표일로부터 3년'),
            ('특별공급 세대수', 'complex_info', '신혼부부 27세대'),
            ('중도금 납부', 'payment_schedule', '660738000'),
            ('84㎡형 주택형 공급면적', 'housing_type', '112.4012'),
            ('2025년 3월 거래 몇 건', 'trade', '731000000'),
        )
        for query, kind, expected in cases:
            with self.subTest(query=query):
                result = search({'query': query})
                self.assertTrue(result['ok'])
                kinds = {item['kind'] for item in result['items']}
                self.assertIn(kind, kinds, result)
                self.assertIn(expected, json.dumps(result, ensure_ascii=False))

    def test_trade_summary_counts_month_and_labels_reference_trades(self):
        result = search({'query': '2025년 3월 거래 몇 건'})
        summary = result['tradeSummary']
        self.assertEqual(summary['count'], 3)
        self.assertEqual(summary['cancelledCount'], 1)
        self.assertEqual(summary['comparisonCount'], 0)
        self.assertEqual(summary['coverage'], 'complete')
        by_won = {item['won']: item for item in result['items'] if item['kind'] == 'trade'}
        self.assertEqual(by_won['731000000']['comparison'], 'excluded:outside_applied_region')
        self.assertEqual(by_won['967000000']['comparison'], 'excluded:outside_area_class')
        self.assertTrue(by_won['755000000']['cancelled'])
        # API 쪽 번호·위치·수집 기록 번호는 공고문 쪽 번호와 섞이지 않게 모델에 보내지 않는다.
        self.assertNotIn('position', json.dumps(result))
        self.assertNotIn('recordId', json.dumps(result))
        self.assertTrue(all('page' not in item for item in result['items'] if item['kind'] == 'trade'))

    def test_partial_collection_marks_coverage_partial(self):
        result = search({'query': '거래', 'dateFrom': '2026-01', 'dateTo': '2026-01'})
        self.assertEqual(result['tradeSummary']['coverage'], 'partial')
        self.assertEqual(result['items'][0]['comparison'], 'comparable:합성 동부')

    def test_structured_filters_room_amount_and_area(self):
        result = search({'query': '분양가', 'room': '105동', 'minWon': '1150000000', 'maxWon': '1160000000'})
        rooms = [item for item in result['items'] if item['kind'] == 'room']
        self.assertTrue(rooms)
        for item in rooms:
            self.assertTrue(item['room'].startswith('105동'))
            self.assertTrue(1_150_000_000 <= int(item['salePriceWon']) <= 1_160_000_000)
        trades = search({'query': '실거래', 'areaClass': 84})['items']
        self.assertEqual([item['won'] for item in trades if item['kind'] == 'trade'], ['967000000'])

    def test_truncated_context_data_is_reachable(self):
        # 문맥의 complexInfo 값은 300자에서 잘리고 noticeDocument 호실은 선택 주택형만 들어간다.
        result = search({'query': '긴 항목 조건'})
        self.assertIn('77개월', json.dumps(result, ensure_ascii=False))
        result = search({'query': '분양가', 'room': '105동 2003호'})
        self.assertEqual([item['room'] for item in result['items'] if item['kind'] == 'room'], ['105동 2003호'])

    def test_held_rooms_report_status_without_amounts(self):
        result = search({'query': '분양가', 'room': '106동 101호'})
        item = next(item for item in result['items'] if item['kind'] == 'room')
        self.assertEqual(item['status'], 'held')
        self.assertNotIn('salePriceWon', item)

    def test_invalid_arguments_and_limits(self):
        corpus = agent_data_search.build_corpus(agent_orchestrator._prepare_context(collected_context()), None)
        self.assertFalse(agent_data_search.search({'query': 'x' * 300}, corpus)['ok'])
        self.assertFalse(agent_data_search.search(args(query='분양가', dateFrom='2026-13'), corpus)['ok'])
        self.assertFalse(agent_data_search.search(args(query='분양가', minWon='-1'), corpus)['ok'])
        self.assertFalse(agent_data_search.search(args(query='a\x00b'), corpus)['ok'])
        result = search({'query': '분양가', 'kinds': ['room']})
        self.assertLessEqual(len(result['items']), agent_data_search.MAX_ITEMS)
        self.assertGreater(result['matchCount'], len(result['items']))
        self.assertTrue(result['truncated'])


class PermissionTests(unittest.TestCase):
    def test_disallowed_sources_never_leave_the_corpus(self):
        context = collected_context()
        context['llmSourcePolicy']['allowedSources'] = ['applyhome_remainder', 'mois_legal_region_codes']
        data = synthetic_search_data()
        data['trades']['rows'].append({'recordId': 'x', 'source': 'naver_news', 'won': '123000000',
                                       'contractDate': '2025-03-02', 'tradeKind': 'sale'})
        data['noticeDocument']['source'] = 'user_upload'
        result = search({'query': '분양가 거래 전매제한 입주 주택형'}, context, data)
        text = json.dumps(result, ensure_ascii=False)
        self.assertNotIn('823830975', text)      # PDF 미허용 -> 호실 가격 제외
        self.assertNotIn('전매제한', text)
        self.assertNotIn('731000000', text)       # apt_trade 미허용 -> 거래 제외
        self.assertNotIn('123000000', text)       # 뉴스 출처 거래 행 제외
        self.assertNotIn('112.4012', text)        # 주택형 출처 미허용
        self.assertNotIn('합성 뉴스', text)
        self.assertIn('2029-05', text)            # 허용된 공고 API 필드는 남는다

    def test_upload_and_news_sources_are_denied_even_if_listed(self):
        context = collected_context()
        context['llmSourcePolicy']['allowedSources'] += ['user_upload', 'naver_news']
        data = synthetic_search_data()
        data['noticeDocument']['source'] = 'user_upload'
        data['trades']['rows'][1]['source'] = 'naver_news'
        text = json.dumps(search({'query': '분양가 거래 2025년 3월 전매제한'}, context, data), ensure_ascii=False)
        self.assertNotIn('823830975', text)
        self.assertNotIn('731000000', text)

    def test_pdf_sections_need_collected_origin(self):
        context = collected_context()
        context['llmSourcePolicy']['dataOrigin'] = 'synthetic'
        context['comparison']['dataOrigin'] = 'synthetic'
        text = json.dumps(search({'query': '105동 분양가 전매제한'}, context), ensure_ascii=False)
        self.assertNotIn('1101230000', text)

    def test_run_turn_reads_only_its_own_leased_data(self):
        # 작업자는 임대 토큰으로 묶인 읽기 함수 하나만 받는다. 다른 분석 자료를 고를 인자가 없다.
        schema = agent_data_search.SEARCH_ANALYSIS_DATA_TOOL_SCHEMA
        self.assertEqual(set(schema['parameters']['properties']),
                         {'query', 'kinds', 'room', 'dateFrom', 'dateTo', 'minWon', 'maxWon', 'complexName',
                          'areaClass'})
        calls = []

        def reader():
            calls.append(1)
            return synthetic_search_data()

        provider = agent_llm.StubProvider(scripted=[
            tool_turn(args(query='105동 분양가')), tool_turn(args(query='전매제한'), 'call_search_2'),
            final('합성 답변입니다.', intent='help')])
        agent_orchestrator.run_turn('105동 분양가와 전매제한 알려줘', collected_context(), provider,
                                    analysis_data_reader=reader)
        self.assertEqual(len(calls), 1)  # 한 턴에 한 번만 읽고 이후 검색은 같은 자료를 쓴다.

    def test_reader_failure_falls_back_to_context_only_search(self):
        def reader():
            return None

        provider = agent_llm.StubProvider(scripted=[
            tool_turn(args(query='합성 동부 거래')),
            final('합성 동부 59㎡형 매매는 2026년 1월 26일 8억 8,000만 원입니다.')])
        res = agent_orchestrator.run_turn('합성 동부 실거래 알려줘', collected_context(), provider,
                                          analysis_data_reader=reader)
        self.assertEqual(res['status'], 'answered', res['validation'])
        output = json.loads(provider.calls[1]['input'][-1]['output'])
        self.assertEqual(output['dataScope'], 'context_only')


class RunTurnIntegrationTests(unittest.TestCase):
    def run_with(self, scripted, message, *, data=None, web=None, context=None):
        provider = agent_llm.StubProvider(scripted=scripted, web_scripted=web)
        res = agent_orchestrator.run_turn(
            message, context or collected_context(), provider,
            analysis_data_reader=lambda: copy.deepcopy(synthetic_search_data() if data is None else data))
        return res, provider

    def test_tool_values_pass_grounding_and_unreturned_values_fail(self):
        res, provider = self.run_with([
            tool_turn(args(query='105동 1201호 분양가', room='105동 1201호')),
            final('105동 1201호 분양가는 11억 1,223만 원이고 필수 옵션을 더한 소계는 11억 3,323만 원입니다(공고문 6쪽).'),
        ], '105동 1201호 분양가 얼마야?')
        self.assertEqual(res['status'], 'answered', res['validation'])
        self.assertIn('search_analysis_data', json.dumps(provider.calls[0]['tools'], ensure_ascii=False))
        self.assertEqual(res['toolCalls'], [{'name': 'search_analysis_data', 'ok': True}])
        bad, _ = self.run_with([
            tool_turn(args(query='105동 1201호 분양가', room='105동 1201호')),
            final('105동 1201호 분양가는 11억 5,000만 원입니다.'),
        ], '105동 1201호 분양가 얼마야?')
        self.assertEqual(bad['status'], 'rejected')
        self.assertIn('ungrounded_amount', bad['validation']['reasons'])

    def test_trade_count_from_search_is_grounded(self):
        res, _ = self.run_with([
            tool_turn(args(query='거래', dateFrom='2025-03', dateTo='2025-03')),
            final('2025년 3월 수집 거래는 3건이며 이 중 1건은 취소 표시가 있습니다. 비교 단지에 든 거래는 없습니다.'),
        ], '2025년 3월 거래 몇 건이야?')
        self.assertEqual(res['status'], 'answered', res['validation'])
        bad, _ = self.run_with([
            tool_turn(args(query='거래', dateFrom='2025-03', dateTo='2025-03')),
            final('2025년 3월 수집 거래는 7건입니다.'),
        ], '2025년 3월 거래 몇 건이야?')
        self.assertEqual(bad['status'], 'rejected')

    def test_pre_retrieval_puts_matching_data_in_the_first_request(self):
        res, provider = self.run_with([final('입주 예정월은 2029년 5월입니다.', intent='help')], '입주 예정일 언제야?')
        self.assertEqual(res['status'], 'answered', res['validation'])
        first = json.dumps(provider.calls[0]['input'], ensure_ascii=False)
        self.assertIn('<ANALYSIS_DATA_SEARCH>', first)
        self.assertIn('2029-05', first)
        # 미리 찾은 조각이 없으면 블록을 붙이지 않는다.
        _, provider = self.run_with([final('', query='합성 하늘채 단지 지하철 개통', intent='help')],
                                    '근처 지하철 개통 예정 있어?', web=[{'passages': []}])
        self.assertNotIn('<ANALYSIS_DATA_SEARCH>', json.dumps(provider.calls[0]['input'], ensure_ascii=False))

    def test_answered_from_data_skips_web_search(self):
        res, provider = self.run_with([
            tool_turn(args(query='전매제한')),
            final('공고문 2쪽 기준 전매제한은 합성 당첨자발표일로부터 3년입니다.', query='합성 하늘채 단지 전매제한'),
        ], '전매제한 기간이 어떻게 돼?', web=[])
        self.assertEqual(res['status'], 'answered', res['validation'])
        self.assertEqual(provider.web_calls, [])
        self.assertNotIn('외부 검색', res['answer'])

    def test_not_found_public_question_falls_back_to_web(self):
        passage = {'text': '합성 노선은 2030년 개통 예정입니다.',
                   'citations': [{'reference': 'https://transit.example.org/line', 'label': '합성 교통 안내'}]}
        res, provider = self.run_with([
            final('저장된 분석 자료에서는 지하철 개통 계획을 확인할 수 없습니다.', intent='help'),
        ], '이 단지 근처에 개통 예정인 지하철 있어?', web=[{'passages': [passage]}])
        self.assertEqual(len(provider.web_calls), 1)
        self.assertIn('합성 하늘채 단지', provider.web_calls[0])
        self.assertIn('지하철', provider.web_calls[0])
        self.assertIn('2030년 개통 예정', res['answer'])
        self.assertEqual(res['citations'][-1]['kind'], 'external_web')

    def test_no_web_request_and_internal_not_found_do_not_search(self):
        _, provider = self.run_with([
            final('저장된 분석 자료에서는 지하철 정보를 확인할 수 없습니다.', intent='help'),
        ], '검색하지 말고 지하철 개통 예정 알려줘', web=[])
        self.assertEqual(provider.web_calls, [])
        _, provider = self.run_with([
            final('저장된 분석 자료에서는 108동 분양가를 확인할 수 없습니다.', intent='help'),
        ], '108동 분양가 알려줘', web=[])
        self.assertEqual(provider.web_calls, [])

    def test_prompt_version_and_instructions(self):
        self.assertEqual(agent_prompts.PROMPT_VERSION, 'agent-core-v6')
        self.assertIn('search_analysis_data', agent_prompts.SYSTEM_PROMPT)
        self.assertIn('ANALYSIS_DATA_SEARCH', agent_prompts.SYSTEM_PROMPT)


class FalsePassBoundTests(unittest.TestCase):
    def test_search_results_add_only_returned_values(self):
        context = agent_orchestrator._prepare_context(collected_context())
        base = agent_orchestrator._collect_grounding_sets(context, None)
        corpus = agent_data_search.build_corpus(context, synthetic_search_data())
        result = agent_data_search.search(args(query='2025년 3월 거래'), corpus)
        with_search = agent_orchestrator._collect_grounding_sets({**context, 'dataSearches': [result]}, None)
        added = with_search['amountsWon'] - base['amountsWon']
        returned = {Decimal(item['won']).normalize() for item in result['items'] if item.get('won')}
        summary = result['tradeSummary']
        returned |= {Decimal(summary[k]).normalize() for k in ('minWon', 'medianWon', 'maxWon') if summary.get(k)}
        self.assertLessEqual(added, returned)
        self.assertEqual(with_search['percents'], base['percents'])
        self.assertEqual(with_search['roundableAmounts'], base['roundableAmounts'])
        # API 쪽 번호는 공고문 쪽 번호 근거가 아니다.
        self.assertEqual(with_search['pages'], base['pages'])


if __name__ == '__main__':
    unittest.main()
