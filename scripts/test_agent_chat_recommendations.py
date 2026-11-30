"""채팅 홈의 즉시 공고 추천 계약을 공식 코드 형식의 합성 자료로 검사한다."""
import json
import unittest
from uuid import uuid4

import agent_llm
import agent_orchestrator
import agent_worker


REGIONS = [
    {'code': '11', 'name': '서울특별시'},
    {'code': '11140', 'name': '서울특별시 중구'},
    {'code': '26', 'name': '부산광역시'},
    {'code': '26110', 'name': '부산광역시 중구'},
    {'code': '36', 'name': '세종특별자치시'},
    {'code': '36110', 'name': '세종특별자치시'},
    {'code': '41', 'name': '경기도'},
    {'code': '41135', 'name': '경기도 성남시 분당구'},
    {'code': '4113510300', 'name': '경기도 성남시 분당구 정자동'},
    {'code': '5211110100', 'name': '전북특별자치도 합성시 비전송동'},
]
QUESTION = '서울과 경기권에서 진행되고 있고 진행 예정인 내 예산에 맞는 공고를 정리해줘.'
PROFILE = {
    'region_codes': ['26'],
    'sale_price_budget_max_won': '750000000',
    'budget_max_won': '900000000',
    'exclusive_area_class_min': 59,
    'exclusive_area_class_max': 84,
    'move_in_start_month': '2027-06',
}
EXPECTED = {
    'regionCodes': ['11', '41'],
    'salePriceBudgetMaxWon': '750000000',
    'exclusiveArea': {'basis': 'exclusive_area_class', 'min': 59, 'max': 84},
    'applicationStatuses': ['open', 'upcoming'],
}


def context(profile=PROFILE, *, previous=(), regions=REGIONS):
    return {
        'asOf': '2026-11-30',
        'originalAction': 'help',
        'recommendationRegions': regions,
        'sharedProfile': {'revision': 3, 'conditions': profile},
        'recentMessages': [{'role': 'user', 'content': message} for message in previous],
        'llmSourcePolicy': {'allowedSources': ['mois_legal_region_codes'], 'restrictedSources': [],
                            'hasRestrictedSources': False, 'newsExcluded': True},
    }


def result(message, profile=PROFILE, **kwargs):
    return agent_orchestrator.run_chat_turn(message, context(profile, **kwargs), agent_llm.StubProvider())


class AgentChatRecommendations(unittest.TestCase):
    def test_first_message_uses_public_catalog_and_approved_profile_without_a_confirmation_proposal(self):
        stub = agent_llm.StubProvider()
        row = agent_orchestrator.run_chat_turn(QUESTION, context(), stub)
        self.assertEqual(row['status'], 'answered')
        self.assertEqual(row['intent'], 'recommendations')
        self.assertEqual(row['recommendationConditions'], EXPECTED)
        for key in ('searchProposal', 'profileProposal', 'lookupQuery'):
            self.assertIsNone(row[key])
        self.assertNotIn('승인', row['answer'])
        supplied_context = json.dumps(stub.calls[0]['input'], ensure_ascii=False)
        self.assertNotIn('비전송동', supplied_context)
        self.assertNotIn('recommendationRegions', supplied_context)
        self.assertIn('recommendationEnabled', supplied_context)

    def test_explicit_locality_money_area_and_status_override_approved_shared_profile(self):
        answer = result('경기 성남시 정자동에서 6억 이하, 74㎡형이고 접수 예정인 공고를 보여줘.')
        self.assertEqual(answer['recommendationConditions'], {
            'regionCodes': ['4113510300'], 'salePriceBudgetMaxWon': '600000000',
            'exclusiveArea': {'basis': 'exclusive_area_class', 'min': 74, 'max': 74},
            'applicationStatuses': ['upcoming'],
        })
        answer = result('서울에서 36㎡형만 접수 중인 공고를 찾아줘.')
        self.assertEqual(answer['recommendationConditions']['regionCodes'], ['11'])
        self.assertEqual(answer['recommendationConditions']['applicationStatuses'], ['open'])
        answer = result('세종에서 평형은 상관없이 6.5억으로 공고를 찾아줘.')
        self.assertEqual(answer['recommendationConditions']['regionCodes'], ['36'])
        self.assertEqual(answer['recommendationConditions']['salePriceBudgetMaxWon'], '650000000')
        self.assertIsNone(answer['recommendationConditions']['exclusiveArea'])

    def test_missing_budget_or_ambiguous_locality_does_not_guess(self):
        legacy = {'budget_max_won': '750000000', 'region_codes': ['11']}
        no_budget = result('서울에서 접수 예정인 공고를 찾아줘.', legacy)
        self.assertEqual(no_budget['intent'], 'search_clarify')
        self.assertIsNone(no_budget['recommendationConditions'])
        self.assertIn('분양가 예산', no_budget['answer'])
        self.assertNotIn('희망 지역', no_budget['answer'])

        ambiguous = result('중구에서 접수 중인 공고를 찾아줘.')
        self.assertIsNone(ambiguous['recommendationConditions'])
        self.assertIn('희망 지역', ambiguous['answer'])
        self.assertNotIn('분양가 예산', ambiguous['answer'])
        scoped = result('서울 중구의 접수 중인 공고를 찾아줘.')
        self.assertEqual(scoped['recommendationConditions']['regionCodes'], ['11140'])

        area = result('서울에서 34평인 공고를 추천해줘.')
        self.assertIsNone(area['recommendationConditions'])
        self.assertIn('전용 ㎡형', area['answer'])
        no_region_source = result(QUESTION, regions=[])
        self.assertIsNone(no_region_source['recommendationConditions'])
        self.assertIn('공식 지역 목록', no_region_source['answer'])

    def test_followup_uses_nearest_request_and_preserves_or_changes_only_stated_fields(self):
        previous = ('부산 공고를 찾아줘.', '서울과 경기권에서 진행 예정인 공고를 찾아줘.')
        follow = result('6억까지요.', {}, previous=previous)
        self.assertEqual(follow['recommendationConditions'], {
            'regionCodes': ['11', '41'], 'salePriceBudgetMaxWon': '600000000', 'exclusiveArea': None,
            'applicationStatuses': ['upcoming'],
        })
        other = result('서울에 접수 중인 공고를 새로 찾아줘.', PROFILE, previous=('부산 6억 예정 공고 찾아줘.',))
        self.assertEqual(other['recommendationConditions']['regionCodes'], ['11'])
        self.assertEqual(other['recommendationConditions']['salePriceBudgetMaxWon'], '750000000')
        self.assertEqual(other['recommendationConditions']['applicationStatuses'], ['open'])

    def test_model_cannot_add_its_own_prices_markets_and_notice_claims(self):
        stub = agent_llm.StubProvider(scripted=[{
            'intent': 'recommendations',
            'answer': '부산에서 발견한 99개 공고 중 지금 매수하세요.',
            'citations': [{'kind': 'notice', 'reference': 'fabrication', 'label': '합성'}],
            'searchProposal': None, 'profileProposal': None, 'lookupQuery': None,
            'recommendationRequest': {
                'regionQueries': ['부산'], 'budgetMaxWon': '99억',
                'exclusiveArea': {'basis': 'exclusive_area_class', 'min': 13, 'max': 26},
                'applicationStatuses': ['open'],
            },
        }])
        reply = agent_orchestrator.run_chat_turn(QUESTION, context(), stub)
        self.assertEqual(reply['recommendationConditions'], EXPECTED)
        self.assertNotIn('99', reply['answer'])
        self.assertEqual(reply['citations'], [])

    def test_worker_completes_recommendations_with_leased_server_conditions(self):
        reply_id, token = str(uuid4()), str(uuid4())

        class Client:
            def __init__(self):
                self.calls = []

            def post(self, name, args, **_):
                self.calls.append((name, args))
                if name == 'claim_chat_agent_reply':
                    return {'replyId': reply_id, 'generation': 1, 'leaseToken': token, 'model': agent_llm.DEFAULT_MODEL}
                if name == 'read_chat_agent_reply_context':
                    return {**context(), 'message': QUESTION}
                if name == 'complete_chat_recommendation_reply':
                    return {'status': 'answered'}
                raise AssertionError(name)

        client = Client()
        result = agent_worker.process_chat_once(client, lambda model: agent_llm.StubProvider(model=model))
        self.assertEqual(result, {'status': 'answered', 'replyId': reply_id, 'queue': 'chat'})
        name, completion = client.calls[-1]
        self.assertEqual(name, 'complete_chat_recommendation_reply')
        self.assertEqual(completion['p_conditions'], EXPECTED)
        self.assertEqual(completion['p_lease_token'], token)
        self.assertNotIn('p_search_proposal', completion)


if __name__ == '__main__':
    unittest.main()
