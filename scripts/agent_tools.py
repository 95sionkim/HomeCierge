"""에이전트 도구 계약(JSON 스키마), LLM 출처 권한 필터링, 읽기·제안 초안 도구 구현.

제안 도구는 조건 초안 값만 생성하며, 최종 검증과 저장은 DB 함수가 수행한다.
"""
import copy
import re
import unicodedata
from datetime import date
from decimal import Decimal


ALLOWED_TRADE_KINDS = ('sale', 'presale_right', 'occupancy_right')
MAX_AREA_TOLERANCE = Decimal('5')
MAX_COMPARABLES = 5
MAX_COMPLEX_ID_LENGTH = 120
ALWAYS_LLM_DENIED_SOURCES = frozenset({'naver_news', 'user_upload', 'upload'})

REASON_DESCRIPTIONS = {
    'target_area_class_unverified': '선택한 주택형의 평형(전용면적 정수부)을 확인해야 합니다.',
    'target_supply_area_unverified': '선택한 주택형의 공급면적을 공고문에서 확인해야 합니다.',
    'trade_supply_area_unverified': '거래 당시 주택형의 공급면적을 확인해야 합니다.',
    'trade_link_unverified': '거래를 해당 단지·주택형에 연결할 근거가 부족합니다.',
    'comparison_evidence_unverified': '주변 거래의 단지와 주택형을 연결할 근거가 부족합니다.',
    'trade_region_membership_unverified': '거래가 속한 법정동·읍·면을 확인해야 합니다.',
    'contract_period_unverified': '계약 기간이 확정되지 않았습니다.',
    'no_confirmed_room_subtotal': '분양가와 필수 옵션을 함께 확인한 호실이 없습니다.',
    'subtotal_documents_differ': '분양가와 필수 옵션의 문서 판본이 서로 다릅니다.',
    'cancelled_trade': '해제된 거래를 제외했습니다.',
    'outside_contract_period': '계약 기간 밖의 거래를 제외했습니다.',
    'outside_area_class': '대상 주택형과 다른 평형의 거래를 제외했습니다.',
    'outside_supply_area': '허용 공급면적 범위 밖의 거래를 제외했습니다.',
    'outside_applied_region': '적용 지역 밖의 단지여서 비교표에 넣을 수 없습니다.',
    'trade_kind_not_included': '선택한 거래 종류에 해당하는 거래가 없어 비교표에 넣을 수 없습니다.',
    'comparison_conditions_unmet': '현재 비교 기준을 충족한 거래가 없어 비교표에 넣을 수 없습니다.',
    'candidate_unverified': '근거가 확인되지 않아 비교표에 넣을 수 없습니다.',
    'replacement_target_required': '교체할 기존 비교 단지를 지정해야 합니다.',
    'replacement_candidate_ineligible': '요청한 단지가 현재 비교 기준을 통과하지 못해 교체하지 않았습니다.',
    'replacement_request_conflict': '중복되거나 충돌하는 단지 교체 요청을 보류했습니다.',
    'target_complex_trade': '대상 단지 자체 거래는 별도로 표시합니다.',
    'required_options_unverified': '필수 옵션 금액을 확인해야 합니다.',
    'straight_line_distance_unverified': '단지 대표 좌표 근거를 확인해야 합니다.',
}


def parse_iso_date(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def normalize_period(value):
    if not isinstance(value, dict) or set(value.keys()) != {'start', 'end'}:
        return None
    start = parse_iso_date(value.get('start'))
    end = parse_iso_date(value.get('end'))
    if start is None or end is None or start > end:
        return None
    return {'start': start.isoformat(), 'end': end.isoformat()}


def normalize_area_tolerance(value):
    if not isinstance(value, str) or not re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?', value):
        return None
    amount = Decimal(value)
    if amount <= 0 or amount > MAX_AREA_TOLERANCE:
        return None
    text = format(amount, 'f')
    if '.' in text:
        text = text.rstrip('0').rstrip('.')
    return text


def normalize_trade_kinds(value):
    if not isinstance(value, list) or not (1 <= len(value) <= 3):
        return None
    seen = set()
    for item in value:
        if not isinstance(item, str) or item not in ALLOWED_TRADE_KINDS or item in seen:
            return None
        seen.add(item)
    return [kind for kind in ALLOWED_TRADE_KINDS if kind in seen]


def _valid_complex_id(value):
    return (
        isinstance(value, str)
        and 1 <= len(value) <= MAX_COMPLEX_ID_LENGTH
        and value == value.strip()
        and not re.search(r'[\x00-\x1f\x7f]', value)
    )


def normalize_replacements(value):
    if not isinstance(value, list) or len(value) > MAX_COMPARABLES:
        return None
    incoming, outgoing = set(), set()
    pairs = []
    for item in value:
        if not isinstance(item, dict) or set(item.keys()) != {'complexId', 'replaceComplexId'}:
            return None
        inc = item.get('complexId')
        out = item.get('replaceComplexId')
        if not _valid_complex_id(inc) or not _valid_complex_id(out) or inc == out:
            return None
        if inc in incoming or out in outgoing:
            return None
        incoming.add(inc)
        outgoing.add(out)
        pairs.append({'complexId': inc, 'replaceComplexId': out})
    if incoming & outgoing:
        return None
    pairs.sort(key=lambda pair: (pair['replaceComplexId'], pair['complexId']))
    return pairs


def _collect_sources_from_comparison(comparison):
    sources = set()
    if not isinstance(comparison, dict):
        return sources

    target = comparison.get('target')
    if isinstance(target, dict):
        ne = target.get('noticeEvidence')
        if isinstance(ne, dict):
            if isinstance(ne.get('source'), str):
                sources.add(ne['source'])
            le = ne.get('linkEvidence')
            if isinstance(le, dict) and isinstance(le.get('source'), str):
                sources.add(le['source'])
        sa = target.get('supplyArea')
        if isinstance(sa, dict) and isinstance(sa.get('evidence'), list) and sa['evidence']:
            sources.add('applyhome_notice_pdf')

    np = comparison.get('noticePrice')
    if isinstance(np, dict) and isinstance(np.get('confirmedRooms'), list) and np['confirmedRooms']:
        sources.add('applyhome_notice_pdf')

    rd = comparison.get('regionDecision')
    if isinstance(rd, dict):
        for scope_key in ('priority', 'expansion'):
            scope = rd.get(scope_key)
            if isinstance(scope, dict):
                ev = scope.get('evidence')
                if isinstance(ev, dict) and isinstance(ev.get('source'), str):
                    sources.add(ev['source'])

    for col in comparison.get('collections') or []:
        if isinstance(col, dict) and isinstance(col.get('source'), str):
            sources.add(col['source'])

    for group_key in ('comparables', 'targetReferences'):
        for comp in comparison.get(group_key) or []:
            if not isinstance(comp, dict):
                continue
            for ev_key in ('identityEvidence', 'regionEvidence'):
                ev = comp.get(ev_key)
                if isinstance(ev, dict) and isinstance(ev.get('source'), str):
                    sources.add(ev['source'])
            sref = comp.get('supplyAreaReference')
            if isinstance(sref, dict):
                sref_ev = sref.get('evidence')
                if isinstance(sref_ev, dict) and isinstance(sref_ev.get('source'), str):
                    sources.add(sref_ev['source'])
            dist = comp.get('distance')
            if isinstance(dist, dict):
                for ev in dist.get('evidence') or []:
                    if isinstance(ev, dict) and isinstance(ev.get('source'), str):
                        sources.add(ev['source'])
            stats = comp.get('tradeStats')
            if isinstance(stats, dict):
                for st in stats.values():
                    if not isinstance(st, dict):
                        continue
                    for obs in st.get('observations') or []:
                        if not isinstance(obs, dict):
                            continue
                        if isinstance(obs.get('source'), str):
                            sources.add(obs['source'])
                        ev = obs.get('evidence')
                        if isinstance(ev, dict) and isinstance(ev.get('source'), str):
                            sources.add(ev['source'])
    return sources


def filter_comparison_for_llm(comparison, source_permissions=None):
    """llm_permission = 'allowed'인 출처의 값만 남기고 미허용 출처·지역 뉴스는 제외한다."""
    if not isinstance(comparison, dict):
        return {}, {
            'dataOrigin': 'unknown',
            'allowedSources': [],
            'restrictedSources': [],
            'hasRestrictedSources': False,
            'newsExcluded': True,
        }

    # 지역 뉴스는 약관상 LLM 입력 금지이므로 어떤 경우에도 제거한다.
    filtered = copy.deepcopy(comparison)
    news_stripped = False
    for forbidden_key in ('regionalNews', 'news', 'newsArticles', 'naverNews'):
        if forbidden_key in filtered:
            filtered.pop(forbidden_key, None)
            news_stripped = True

    data_origin = filtered.get('dataOrigin', 'synthetic')
    detected_sources = _collect_sources_from_comparison(filtered)
    if news_stripped:
        detected_sources.add('naver_news')

    if source_permissions is None:
        if data_origin == 'synthetic':
            restricted = sorted(s for s in detected_sources if s in ALWAYS_LLM_DENIED_SOURCES)
            return filtered, {
                'dataOrigin': 'synthetic',
                'allowedSources': [],
                'restrictedSources': restricted,
                'hasRestrictedSources': bool(restricted),
                'newsExcluded': True,
            }
        # 수집 자료인데 권한 맵이 전달되지 않으면 안전 측(전부 미허용)으로 닫는다.
        source_permissions = {}

    perms = dict(source_permissions)
    all_sources = sorted(detected_sources | set(perms.keys()))

    def is_allowed(source_id):
        if not isinstance(source_id, str) or not source_id:
            return False
        if source_id in ALWAYS_LLM_DENIED_SOURCES:
            return False
        return perms.get(source_id) == 'allowed'

    allowed_sources = [s for s in all_sources if is_allowed(s)]
    restricted_sources = [s for s in all_sources if not is_allowed(s)]

    if not restricted_sources:
        return filtered, {
            'dataOrigin': data_origin,
            'allowedSources': allowed_sources,
            'restrictedSources': [],
            'hasRestrictedSources': False,
            'newsExcluded': True,
        }

    # 1) 대상 공고·가격(PDF 및 공고 목록 출처 권한 점검)
    pdf_allowed = is_allowed('applyhome_notice_pdf')
    target = filtered.get('target')
    if isinstance(target, dict):
        ne = target.get('noticeEvidence')
        notice_src = ne.get('source') if isinstance(ne, dict) else None
        if notice_src and not is_allowed(notice_src):
            target['name'] = None
            target['houseManageNo'] = None
            target['noticeNo'] = None
            target['noticeEvidence'] = {'status': 'restricted_for_llm'}
        elif isinstance(ne, dict) and isinstance(ne.get('linkEvidence'), dict):
            if not is_allowed(ne['linkEvidence'].get('source')):
                ne['linkEvidence'] = {'status': 'restricted_for_llm'}
        if not pdf_allowed and isinstance(target.get('supplyArea'), dict):
            target['supplyArea'] = {
                'status': 'restricted_for_llm',
                'basis': 'supply',
                'm2': None,
                'reasons': ['source_llm_permission_not_allowed'],
            }
            if (isinstance(filtered.get('conditions'), dict)
                    and isinstance(filtered['conditions'].get('area'), dict)
                    and filtered['conditions']['area'].get('basis') == 'supply'):
                filtered['conditions']['area'] = None

    if not pdf_allowed and isinstance(filtered.get('noticePrice'), dict):
        filtered['noticePrice'] = {
            'status': 'restricted_for_llm',
            'reasons': ['source_llm_permission_not_allowed'],
        }

    # 2) 지역 결정 근거
    rd = filtered.get('regionDecision')
    if isinstance(rd, dict):
        for scope_key in ('priority', 'expansion'):
            scope = rd.get(scope_key)
            if isinstance(scope, dict):
                ev = scope.get('evidence')
                if isinstance(ev, dict) and not is_allowed(ev.get('source')):
                    scope['name'] = None
                    scope['code'] = None
                    scope['requestRegionCodes'] = []
                    scope['evidence'] = {'status': 'restricted_for_llm'}
                    scope['restrictedForLlm'] = True

    # 3) 수집 기록
    if isinstance(filtered.get('collections'), list):
        filtered['collections'] = [
            c for c in filtered['collections']
            if isinstance(c, dict) and is_allowed(c.get('source'))
        ]

    # 4) 비교 단지 및 대상 단지 자체 거래
    for group_key in ('comparables', 'targetReferences'):
        raw_list = filtered.get(group_key)
        if not isinstance(raw_list, list):
            continue
        kept = []
        for comp in raw_list:
            if not isinstance(comp, dict):
                continue
            item = copy.deepcopy(comp)
            id_src = (item.get('identityEvidence') or {}).get('source') if isinstance(item.get('identityEvidence'), dict) else None
            reg_src = (item.get('regionEvidence') or {}).get('source') if isinstance(item.get('regionEvidence'), dict) else None
            id_ok = (id_src is None) or is_allowed(id_src)
            if not id_ok:
                item['name'] = None
                item['identityEvidence'] = {'status': 'restricted_for_llm'}
            if reg_src and not is_allowed(reg_src):
                item['localityCode'] = None
                item['regionEvidence'] = {'status': 'restricted_for_llm'}
            dist = item.get('distance')
            if isinstance(dist, dict):
                evs = dist.get('evidence') or []
                if any(isinstance(e, dict) and not is_allowed(e.get('source')) for e in evs):
                    item['distance'] = {'kind': dist.get('kind', 'straight_line'), 'status': 'restricted_for_llm'}

            stats = item.get('tradeStats')
            allowed_stats = {}
            area_allowed = True
            if isinstance(stats, dict):
                for kind, st in stats.items():
                    if not isinstance(st, dict):
                        continue
                    obs_list = st.get('observations') or []
                    if not obs_list:
                        continue
                    obs_sources_ok = all(
                        isinstance(o, dict)
                        and is_allowed(o.get('source'))
                        and (not isinstance(o.get('evidence'), dict) or is_allowed(o['evidence'].get('source')))
                        for o in obs_list
                    )
                    if obs_sources_ok:
                        allowed_stats[kind] = st
                    else:
                        if any(isinstance(o, dict) and isinstance(o.get('evidence'), dict)
                               and not is_allowed(o['evidence'].get('source')) for o in obs_list):
                            area_allowed = False
            sref = item.get('supplyAreaReference')
            if isinstance(sref, dict):
                sref_ev = sref.get('evidence')
                if isinstance(sref_ev, dict) and not is_allowed(sref_ev.get('source')):
                    item['supplyAreaReference'] = {
                        'status': 'restricted_for_llm',
                        'm2': None,
                        'minM2': None,
                        'maxM2': None,
                    }
                    item['supplyAreaM2'] = None
            if not area_allowed:
                item['supplyAreaM2'] = None
                item['areaDifferenceM2'] = None
                if isinstance(item.get('supplyAreaReference'), dict) and item['supplyAreaReference'].get('status') in ('single', 'range'):
                    item['supplyAreaReference'] = {
                        'status': 'restricted_for_llm',
                        'm2': None,
                        'minM2': None,
                        'maxM2': None,
                    }
            item['tradeStats'] = allowed_stats
            if id_ok and allowed_stats:
                kept.append(item)
        filtered[group_key] = kept

    # 5) 후보 풀은 관련 출처 중 미허용이 있으면 비워 둔다.
    if isinstance(filtered.get('candidatePool'), list) and restricted_sources:
        filtered['candidatePool'] = []

    return filtered, {
        'dataOrigin': data_origin,
        'allowedSources': allowed_sources,
        'restrictedSources': restricted_sources,
        'hasRestrictedSources': True,
        'newsExcluded': True,
    }


TOOL_SCHEMAS = [
    {
        'type': 'function',
        'name': 'read_comparison_summary',
        'description': '권한이 확인된 비교 결과의 요약(적용 범위, 조건, 공고 가격, 비교 단지별 통계, 제한된 출처 여부)을 읽습니다.',
        'strict': True,
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': ['section'],
            'properties': {
                'section': {
                    'type': 'string',
                    'enum': ['all', 'scope', 'price', 'comparables', 'conditions'],
                },
            },
        },
    },
    {
        'type': 'function',
        'name': 'explain_holds',
        'description': '비교 결과의 보류(holds)·제외(exclusions) 사유와 확인이 필요한 항목을 구조화해 읽습니다.',
        'strict': True,
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': ['includeExclusions'],
            'properties': {
                'includeExclusions': {'type': 'boolean'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'propose_period_change',
        'description': '계약 기간 변경 제안 초안을 만듭니다. 검증과 저장·승인은 서버와 사용자가 처리합니다.',
        'strict': True,
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': ['start', 'end'],
            'properties': {
                'start': {'type': 'string', 'description': '시작일 YYYY-MM-DD'},
                'end': {'type': 'string', 'description': '종료일 YYYY-MM-DD'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'propose_condition_change',
        'description': '거래 종류·단지 교체·계약 기간 변경 제안 초안을 만듭니다. 검증과 저장·승인은 서버와 사용자가 처리합니다.',
        'strict': True,
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': ['period', 'tradeKinds', 'replacements'],
            'properties': {
                'period': {
                    'anyOf': [
                        {'type': 'null'},
                        {
                            'type': 'object',
                            'additionalProperties': False,
                            'required': ['start', 'end'],
                            'properties': {
                                'start': {'type': 'string'},
                                'end': {'type': 'string'},
                            },
                        },
                    ]
                },
                'tradeKinds': {
                    'anyOf': [
                        {'type': 'null'},
                        {
                            'type': 'array',
                            'items': {
                                'type': 'string',
                                'enum': list(ALLOWED_TRADE_KINDS),
                            },
                        },
                    ]
                },
                'replacements': {
                    'anyOf': [
                        {'type': 'null'},
                        {
                            'type': 'array',
                            'items': {
                                'type': 'object',
                                'additionalProperties': False,
                                'required': ['complexId', 'replaceComplexId'],
                                'properties': {
                                    'complexId': {'type': 'string'},
                                    'replaceComplexId': {'type': 'string'},
                                },
                            },
                        },
                    ]
                },
            },
        },
    },
]


def get_tool_schemas():
    return copy.deepcopy(TOOL_SCHEMAS)


def _tool_read_comparison_summary(arguments, context):
    section = arguments.get('section', 'all')
    if section not in ('all', 'scope', 'price', 'comparables', 'conditions'):
        return {'ok': False, 'error': 'invalid_section'}
    comp = context.get('comparison') if isinstance(context.get('comparison'), dict) else {}
    policy = context.get('llmSourcePolicy') if isinstance(context.get('llmSourcePolicy'), dict) else {}
    summary = {
        'ok': True,
        'completeness': comp.get('completeness'),
        'appliedScope': comp.get('appliedScope'),
        'rankingComplete': comp.get('rankingComplete'),
        'llmSourcePolicy': policy,
    }
    if section in ('all', 'scope'):
        summary['regionDecision'] = comp.get('regionDecision')
    if section in ('all', 'conditions'):
        summary['conditions'] = comp.get('conditions')
        summary['conditionBounds'] = context.get('conditionBounds')
    if section in ('all', 'price'):
        summary['target'] = comp.get('target')
        summary['noticePrice'] = comp.get('noticePrice')
    if section in ('all', 'comparables'):
        summary['comparables'] = comp.get('comparables', [])
        summary['targetReferences'] = comp.get('targetReferences', [])
        summary['tradeKinds'] = comp.get('tradeKinds', {})
    return summary


def _tool_explain_holds(arguments, context):
    include_exclusions = bool(arguments.get('includeExclusions', True))
    comp = context.get('comparison') if isinstance(context.get('comparison'), dict) else {}
    holds = comp.get('holds') if isinstance(comp.get('holds'), list) else []
    exclusions = comp.get('exclusions') if isinstance(comp.get('exclusions'), list) else []
    hold_items = [
        {
            'reasonCode': h.get('reasonCode'),
            'description': REASON_DESCRIPTIONS.get(h.get('reasonCode'), '추가 근거 확인이 필요합니다.'),
            'scope': h.get('scope'),
            'subject': h.get('subject'),
        }
        for h in holds if isinstance(h, dict)
    ]
    exclusion_items = []
    if include_exclusions:
        exclusion_items = [
            {
                'reasonCode': e.get('reasonCode'),
                'description': REASON_DESCRIPTIONS.get(e.get('reasonCode'), '비교 기준에 맞지 않아 제외했습니다.'),
                'scope': e.get('scope'),
                'tradeKind': e.get('tradeKind'),
            }
            for e in exclusions if isinstance(e, dict)
        ]
    return {
        'ok': True,
        'completeness': comp.get('completeness'),
        'rankingComplete': comp.get('rankingComplete'),
        'holdCount': len(hold_items),
        'holds': hold_items,
        'exclusionCount': len(exclusions),
        'exclusions': exclusion_items,
        'llmSourcePolicy': context.get('llmSourcePolicy'),
    }


def _tool_propose_period_change(arguments, context):
    period = normalize_period({'start': arguments.get('start'), 'end': arguments.get('end')})
    if period is None:
        return {'ok': False, 'error': 'invalid_period_format'}
    bounds = context.get('conditionBounds') if isinstance(context.get('conditionBounds'), dict) else {}
    p_bounds = bounds.get('period') if isinstance(bounds.get('period'), dict) else None
    if p_bounds:
        b_start = parse_iso_date(p_bounds.get('start'))
        b_end = parse_iso_date(p_bounds.get('end'))
        if b_start and b_end and (period['start'] < b_start.isoformat() or period['end'] > b_end.isoformat()):
            return {'ok': False, 'error': 'period_outside_collected_bounds', 'allowedBounds': p_bounds}
    return {
        'ok': True,
        'draft': {
            'kind': 'period',
            'period': period,
            'tradeKinds': None,
            'replacements': None,
        },
        'serverValidationRequired': True,
        'approvalRequired': True,
        'sharedProfileUnchanged': True,
    }


def _tool_propose_condition_change(arguments, context):
    if arguments.get('areaTolerancePercent') is not None:
        return {'ok': False, 'error': 'area_tolerance_not_supported'}
    draft = {
        'kind': 'conditions',
        'period': None,
        'tradeKinds': None,
        'replacements': None,
    }
    has_any = False
    if arguments.get('period') is not None:
        p = normalize_period(arguments['period'])
        if p is None:
            return {'ok': False, 'error': 'invalid_period_format'}
        draft['period'] = p
        has_any = True
    if arguments.get('tradeKinds') is not None:
        kinds = normalize_trade_kinds(arguments['tradeKinds'])
        if kinds is None:
            return {'ok': False, 'error': 'invalid_trade_kinds'}
        draft['tradeKinds'] = kinds
        has_any = True
    if arguments.get('replacements') is not None:
        reps = normalize_replacements(arguments['replacements'])
        if reps is None:
            return {'ok': False, 'error': 'invalid_replacements'}
        draft['replacements'] = reps
        has_any = True
    if not has_any:
        return {'ok': False, 'error': 'empty_condition_proposal'}
    return {
        'ok': True,
        'draft': draft,
        'serverValidationRequired': True,
        'approvalRequired': True,
        'sharedProfileUnchanged': True,
    }


_TOOL_HANDLERS = {
    'read_comparison_summary': _tool_read_comparison_summary,
    'explain_holds': _tool_explain_holds,
    'propose_period_change': _tool_propose_period_change,
    'propose_condition_change': _tool_propose_condition_change,
}


def execute_tool(name, arguments, context):
    handler = _TOOL_HANDLERS.get(name)
    if handler is None:
        return {'ok': False, 'error': 'unknown_tool'}
    if not isinstance(arguments, dict):
        return {'ok': False, 'error': 'invalid_arguments'}
    return handler(arguments, context if isinstance(context, dict) else {})


# ── 채팅 홈(S-01) 총괄 에이전트 도구·지역 검증·조건 정규화 ────────────────────────

REGION_CODE_RE = re.compile(r'^[0-9]{5}$')
WON_INT_RE = re.compile(r'^(?:0|[1-9][0-9]{0,19})$')
AREA_CLASS_RE = re.compile(r'^[1-9][0-9]{0,2}$')
MAX_AREA_CLASS = 999
MONTH_RE = re.compile(r'^(?!0000)[0-9]{4}-(?:0[1-9]|1[0-2])$')
# Q-53: 희망 면적은 주거전용면적 평형(전용면적 정수부, 정수 ㎡형)이다. 이전 기준(공급면적) 키는 해제에만 쓴다.
CHAT_PROFILE_KEYS = (
    'region_codes',
    'sale_price_budget_max_won',
    'exclusive_area_class_min',
    'exclusive_area_class_max',
    'move_in_start_month',
    'move_in_end_month',
)
CHAT_PROFILE_LEGACY_CLEAR_KEYS = ('supply_area_min_m2', 'supply_area_max_m2')
CHAT_PROFILE_CLEAR_KEYS = CHAT_PROFILE_KEYS + CHAT_PROFILE_LEGACY_CLEAR_KEYS
AREA_CLASS_KEYS = ('exclusive_area_class_min', 'exclusive_area_class_max')

_PROVINCE_ALIASES = {
    '서울': '서울특별시',
    '서울시': '서울특별시',
    '부산': '부산광역시',
    '부산시': '부산광역시',
    '대구': '대구광역시',
    '대구시': '대구광역시',
    '인천': '인천광역시',
    '인천시': '인천광역시',
    '광주': '광주광역시',
    '광주시': '광주광역시',
    '대전': '대전광역시',
    '대전시': '대전광역시',
    '울산': '울산광역시',
    '울산시': '울산광역시',
    '세종': '세종특별자치시',
    '세종시': '세종특별자치시',
    '경기': '경기도',
    '강원': '강원특별자치도',
    '강원도': '강원특별자치도',
    '충북': '충청북도',
    '충남': '충청남도',
    '전북': '전북특별자치도',
    '전라북도': '전북특별자치도',
    '전남': '전라남도',
    '경북': '경상북도',
    '경남': '경상남도',
    '제주': '제주특별자치도',
    '제주도': '제주특별자치도',
}

_TRAILING_REGION_PARTICLES_RE = re.compile(r'(?:에서|쪽|근처|주변|일대|이랑|랑|하고|와|과)$')


def normalize_won_text(value):
    """정수 원 문자열이나 한국어 금액 표현(예: '7억', '7억 5천만 원', '6.5억')을 정확한 원 단위 정수 문자열로 변환한다."""
    if type(value) is int and 0 <= value <= 99_999_999_999_999_999_999:
        return str(value)
    if not isinstance(value, str):
        return None
    raw = re.sub(r'\s+', ' ', value.strip()).replace(',', '')
    if not raw:
        return None
    plain = raw[:-1].strip() if raw.endswith('원') else raw
    if WON_INT_RE.fullmatch(plain):
        return plain

    # X억 Y천만 / X억 Y만 / X억 / Y천만 / Y만
    m = re.fullmatch(r'(\d+(?:\.\d+)?)\s*억(?:\s*(\d+)\s*천\s*만?)?(?:\s*(\d+(?:\.\d+)?)\s*만)?', plain)
    if m:
        total = Decimal(m.group(1)) * Decimal('100000000')
        if m.group(2):
            total += Decimal(m.group(2)) * Decimal('10000000')
        if m.group(3):
            total += Decimal(m.group(3)) * Decimal('10000')
        if total >= 0 and total == int(total):
            result = str(int(total))
            return result if WON_INT_RE.fullmatch(result) else None
        return None

    m = re.fullmatch(r'(\d+)\s*천\s*만?', plain)
    if m:
        total = Decimal(m.group(1)) * Decimal('10000000')
        result = str(int(total))
        return result if WON_INT_RE.fullmatch(result) else None

    m = re.fullmatch(r'(\d+(?:\.\d+)?)\s*만', plain)
    if m:
        total = Decimal(m.group(1)) * Decimal('10000')
        if total >= 0 and total == int(total):
            result = str(int(total))
            return result if WON_INT_RE.fullmatch(result) else None
        return None

    return None


def normalize_area_class(value, allow_text=False):
    """평형(주거전용면적 정수부)은 1~999 정수 ㎡형이다. 소수·평·공급면적 값은 평형으로 환산하지 않는다."""
    if type(value) is int:
        return value if 1 <= value <= MAX_AREA_CLASS else None
    if allow_text and isinstance(value, str) and AREA_CLASS_RE.fullmatch(value.strip()):
        return int(value.strip())
    return None


def normalize_area_class_range(min_val, max_val, allow_text=False):
    """양 끝 평형을 포함하는 희망 평형 범위. 예: {'basis': 'exclusive_area_class', 'min': 59, 'max': 84}"""
    low = normalize_area_class(min_val, allow_text)
    high = normalize_area_class(max_val, allow_text)
    if low is None or high is None or low > high:
        return None
    return {'basis': 'exclusive_area_class', 'min': low, 'max': high}


def normalize_move_in_range(start_month, end_month):
    if not isinstance(start_month, str) or not isinstance(end_month, str):
        return None
    s = start_month.strip()
    e = end_month.strip()
    if not MONTH_RE.fullmatch(s) or not MONTH_RE.fullmatch(e) or s > e:
        return None
    return {'start': s, 'end': e}


def _clean_region_query(raw):
    text = re.sub(r'\s+', ' ', raw.strip())
    text = _TRAILING_REGION_PARTICLES_RE.sub('', text).strip()
    if not text:
        return ''
    tokens = text.split(' ')
    if tokens[0] in _PROVINCE_ALIASES:
        tokens[0] = _PROVINCE_ALIASES[tokens[0]]
    return ' '.join(tokens)


def resolve_official_regions(region_queries, regions_catalog):
    """공식 지역 목록(5자리 코드·명칭)에서만 지역을 해석한다. 모호하거나 없는 지역은 코드를 지어내지 않는다."""
    catalog = [
        {'code': item['code'], 'name': item.get('name')}
        for item in (regions_catalog or [])
        if isinstance(item, dict) and isinstance(item.get('code'), str) and REGION_CODE_RE.fullmatch(item['code'])
    ]
    if not catalog:
        return {
            'catalogAvailable': False,
            'resolved': [],
            'ambiguous': [],
            'unknown': [q for q in (region_queries or []) if isinstance(q, str) and q.strip()],
        }

    by_code = {entry['code']: entry for entry in catalog}
    resolved_by_code = {}
    ambiguous = []
    unknown = []

    for raw in region_queries or []:
        if not isinstance(raw, str):
            continue
        trimmed = raw.strip()
        if not trimmed:
            continue
        if REGION_CODE_RE.fullmatch(trimmed):
            entry = by_code.get(trimmed)
            if entry:
                resolved_by_code[entry['code']] = {'code': entry['code'], 'name': entry['name'], 'query': trimmed}
            else:
                unknown.append(trimmed)
            continue

        cleaned = _clean_region_query(trimmed)
        if not cleaned:
            continue
        compact_query = re.sub(r'\s+', '', cleaned)
        query_tokens = cleaned.split(' ')

        exact_matches = []
        suffix_matches = []
        for entry in catalog:
            name = entry.get('name')
            if not isinstance(name, str) or not name.strip():
                continue
            norm_name = re.sub(r'\s+', ' ', name.strip())
            if norm_name == cleaned or re.sub(r'\s+', '', norm_name) == compact_query:
                exact_matches.append(entry)
                continue
            name_tokens = norm_name.split(' ')
            if len(query_tokens) <= len(name_tokens) and name_tokens[-len(query_tokens):] == query_tokens:
                suffix_matches.append(entry)

        candidates = exact_matches if exact_matches else suffix_matches
        if len(candidates) == 1:
            entry = candidates[0]
            resolved_by_code[entry['code']] = {'code': entry['code'], 'name': entry['name'], 'query': trimmed}
        elif len(candidates) > 1:
            ambiguous.append({
                'query': trimmed,
                'candidates': [
                    {'code': c['code'], 'name': c['name']}
                    for c in sorted(candidates, key=lambda item: item['code'])
                ],
            })
        else:
            unknown.append(trimmed)

    resolved = [resolved_by_code[code] for code in sorted(resolved_by_code.keys())]
    return {
        'catalogAvailable': True,
        'resolved': resolved,
        'ambiguous': ambiguous,
        'unknown': unknown,
    }


def normalize_chat_search_proposal(raw, regions_catalog):
    """탐색 조건 제안 객체를 공식 지역 목록·원 단위 예산·선택 조건 규칙에 따라 정규화한다."""
    if not isinstance(raw, dict):
        return None, ['invalid_search_proposal']
    # Q-53: 이전 공급면적 범위(supplyArea)는 새 확인 카드로 받지 않으며 평형으로 환산하지 않는다.
    if 'supplyArea' in raw:
        return None, ['legacy_supply_area_basis']
    allowed = {'regionCodes', 'budgetMaxWon', 'exclusiveArea', 'moveIn', 'includeClosed'}
    if not set(raw.keys()).issubset(allowed):
        return None, ['invalid_search_proposal_keys']

    raw_codes = raw.get('regionCodes')
    if not isinstance(raw_codes, list) or not (1 <= len(raw_codes) <= 50):
        return None, ['missing_required_region_codes']

    catalog_codes = {
        item['code']
        for item in (regions_catalog or [])
        if isinstance(item, dict) and isinstance(item.get('code'), str) and REGION_CODE_RE.fullmatch(item['code'])
    }
    if not catalog_codes:
        return None, ['region_catalog_unavailable']

    seen = set()
    for code in raw_codes:
        if not isinstance(code, str) or not REGION_CODE_RE.fullmatch(code) or code in seen:
            return None, ['invalid_region_code']
        if code not in catalog_codes:
            return None, ['unverified_region_code']
        seen.add(code)

    budget = normalize_won_text(raw.get('budgetMaxWon'))
    if budget is None:
        return None, ['invalid_sale_price_budget_max_won']

    include_closed = raw.get('includeClosed', False)
    if type(include_closed) is not bool:
        return None, ['invalid_include_closed']

    normalized = {
        'regionCodes': sorted(seen),
        'budgetMaxWon': budget,
        'includeClosed': include_closed,
    }

    if raw.get('exclusiveArea') is not None:
        ea = raw['exclusiveArea']
        if (not isinstance(ea, dict) or set(ea.keys()) != {'basis', 'min', 'max'}
                or ea.get('basis') != 'exclusive_area_class'):
            return None, ['invalid_exclusive_area']
        area = normalize_area_class_range(ea.get('min'), ea.get('max'))
        if area is None:
            return None, ['invalid_exclusive_area']
        normalized['exclusiveArea'] = area

    if raw.get('moveIn') is not None:
        mi = raw['moveIn']
        if not isinstance(mi, dict) or set(mi.keys()) != {'start', 'end'}:
            return None, ['invalid_move_in']
        move_in = normalize_move_in_range(mi.get('start'), mi.get('end'))
        if move_in is None:
            return None, ['invalid_move_in']
        normalized['moveIn'] = move_in

    return normalized, []


def normalize_chat_profile_proposal(raw, regions_catalog, current_conditions=None):
    """공유 프로필 변경안을 DB 패치 형식으로 정규화하고 지원 항목·평형 쌍·공식 지역 코드를 검증한다."""
    if not isinstance(raw, dict):
        return None, ['invalid_profile_proposal']

    reason = raw.get('reason')
    if not isinstance(reason, str) or re.search(r'[\x00-\x1f\x7f]', reason):
        return None, ['invalid_profile_reason']
    clean_reason = reason.strip()
    if not (1 <= len(clean_reason) <= 200):
        return None, ['invalid_profile_reason']

    patch = {}
    if 'patch' in raw and isinstance(raw.get('patch'), dict):
        raw_patch = raw['patch']
        if not raw_patch or not set(raw_patch.keys()).issubset(set(CHAT_PROFILE_CLEAR_KEYS)):
            return None, ['invalid_profile_patch']
        patch = copy.deepcopy(raw_patch)
    elif 'set' in raw and 'clear' in raw:
        raw_set = raw.get('set')
        raw_clear = raw.get('clear')
        if not isinstance(raw_set, dict) or not isinstance(raw_clear, list):
            return None, ['invalid_profile_patch']
        if any(key in raw_set and raw_set[key] is not None for key in CHAT_PROFILE_LEGACY_CLEAR_KEYS):
            return None, ['legacy_supply_area_basis']
        if not set(raw_set.keys()).issubset(set(CHAT_PROFILE_CLEAR_KEYS)):
            return None, ['invalid_profile_patch']
        clear_keys = set()
        for key in raw_clear:
            if not isinstance(key, str) or key not in CHAT_PROFILE_CLEAR_KEYS or key in clear_keys:
                return None, ['invalid_profile_patch']
            clear_keys.add(key)
        for key, val in raw_set.items():
            if val is not None:
                if key in clear_keys:
                    return None, ['conflicting_profile_patch_keys']
                patch[key] = val
        for key in clear_keys:
            patch[key] = None
        if not patch:
            return None, ['empty_profile_patch']
    else:
        return None, ['invalid_profile_patch']

    catalog_codes = {
        item['code']
        for item in (regions_catalog or [])
        if isinstance(item, dict) and isinstance(item.get('code'), str) and REGION_CODE_RE.fullmatch(item['code'])
    }
    normalized_patch = {}
    if 'region_codes' in patch:
        val = patch['region_codes']
        if val is None:
            normalized_patch['region_codes'] = None
        else:
            if not isinstance(val, list) or not (1 <= len(val) <= 50) or not catalog_codes:
                return None, ['invalid_profile_region_codes']
            seen = set()
            for code in val:
                if not isinstance(code, str) or not REGION_CODE_RE.fullmatch(code) or code in seen or code not in catalog_codes:
                    return None, ['invalid_profile_region_codes']
                seen.add(code)
            normalized_patch['region_codes'] = sorted(seen)

    if 'sale_price_budget_max_won' in patch:
        val = patch['sale_price_budget_max_won']
        if val is None:
            normalized_patch['sale_price_budget_max_won'] = None
        else:
            won = normalize_won_text(val)
            if won is None:
                return None, ['invalid_profile_budget']
            normalized_patch['sale_price_budget_max_won'] = won

    # Q-53: 희망 평형은 두 키를 함께 정하거나 함께 비운다(DB 패치 쌍 규칙과 같다).
    if any(key in patch for key in AREA_CLASS_KEYS):
        if not all(key in patch for key in AREA_CLASS_KEYS):
            return None, ['invalid_profile_area_pair']
        low, high = patch['exclusive_area_class_min'], patch['exclusive_area_class_max']
        if low is None and high is None:
            normalized_patch['exclusive_area_class_min'] = None
            normalized_patch['exclusive_area_class_max'] = None
        else:
            area = normalize_area_class_range(low, high)
            if area is None:
                return None, ['invalid_profile_area']
            normalized_patch['exclusive_area_class_min'] = area['min']
            normalized_patch['exclusive_area_class_max'] = area['max']

    # 이전 기준(공급면적) 저장값은 새로 정하지 않고 한 쌍으로 비우는 것만 허용한다. 평형으로 환산하지 않는다.
    if any(key in patch for key in CHAT_PROFILE_LEGACY_CLEAR_KEYS):
        if any(patch.get(key) is not None for key in CHAT_PROFILE_LEGACY_CLEAR_KEYS):
            return None, ['legacy_supply_area_basis']
        for key in CHAT_PROFILE_LEGACY_CLEAR_KEYS:
            normalized_patch[key] = None

    # 저장된 프로필을 기준으로 희망 평형의 양 끝과 실제 변경 여부를 확인한다.
    base = dict(current_conditions) if isinstance(current_conditions, dict) else {}
    merged = dict(base)
    changed = False
    for key, val in normalized_patch.items():
        if val is None:
            if key in merged and merged[key] is not None:
                merged.pop(key, None)
                changed = True
        else:
            old_val = base.get(key)
            if key in AREA_CLASS_KEYS:
                if normalize_area_class(old_val) != val:
                    changed = True
            elif key == 'region_codes':
                old_sorted = sorted(set(old_val)) if isinstance(old_val, list) else None
                if old_sorted != val:
                    changed = True
            else:
                if str(old_val) != str(val) if old_val is not None else True:
                    changed = True
            merged[key] = val

    if current_conditions is not None and not changed:
        return None, ['profile_proposal_unchanged']

    has_min = merged.get('exclusive_area_class_min') is not None
    has_max = merged.get('exclusive_area_class_max') is not None
    if has_min != has_max:
        return None, ['invalid_profile_area_pair']
    if has_min and (normalize_area_class(merged['exclusive_area_class_min']) is None
                    or normalize_area_class(merged['exclusive_area_class_max']) is None
                    or merged['exclusive_area_class_min'] > merged['exclusive_area_class_max']):
        return None, ['invalid_profile_area_pair']

    return {'patch': normalized_patch, 'reason': clean_reason}, []


def _compute_application_status(notice, as_of):
    if not isinstance(as_of, str) or not parse_iso_date(as_of):
        return 'unknown'
    app = notice.get('application')
    if not isinstance(app, dict):
        return 'unknown'
    start = app.get('start')
    end = app.get('end')
    if not isinstance(start, str) or not isinstance(end, str):
        return 'unknown'
    if as_of < start:
        return 'upcoming'
    if as_of > end:
        return 'closed'
    segments = notice.get('applicationSegments')
    if isinstance(segments, list) and segments:
        if any(isinstance(seg, dict) and isinstance(seg.get('start'), str) and isinstance(seg.get('end'), str)
               and seg['start'] <= as_of <= seg['end'] for seg in segments):
            return 'open'
        return 'unknown'
    return 'open'


# 공고명 키워드 검색: 검색어 전체가 공고명에 없으면 단어별로 나눠 모든 단어가 공고명·지역명에 있는 공고를 찾는다.
# src/server/notice-lookup.ts의 lookupKeywordTokens와 같은 규칙이다. 지역 판정(추천·맞춤 검색)에는 쓰지 않는다.
LOOKUP_STOPWORDS = frozenset((
    '청약', '공고', '공고명', '분양', '아파트', '매물', '단지', '단지명', '회차', '모집', '입주자모집공고', '모집공고',
    '찾아', '찾아줘', '찾아주세요', '찾기', '검색', '검색해줘', '조회', '조회해줘', '알려줘', '알려주세요', '보여줘',
    '보여주세요', '정보', '관련', '최근', '이번', '현재', '신규', '새', '좀', '해줘', '주세요', '줘',
    '정리', '정리해줘', '확인', '알아봐줘', '언제', '언제야', '얼마', '얼마야', '어디', '어디야', '뭐야', '있어', '있나요', '목록', '리스트', '일정', '분양가', '가격', '입주',
    '자세히', '상세히', '간단히', '간단하게', '쉽게', '빨리', '다시', '전부', '전체',
))
_LOOKUP_REQUEST_ENDING = re.compile(r'(?:줘요?|주세요|줄래요?)$')
_LOOKUP_PARTICLE = re.compile(r'(?:에서|으로|이랑|하고|을|를|이|가|은|는|의|에|로|와|과|도|만|랑)$')
# 붙여 쓴 질의('래미안원펜타스청약'·'원펜타스분양일정알려줘')에서 끝의 요청·도메인 접미사를 반복 분리한다.
# '단지'(2단지)·'정리'(송정리)·'아파트'는 지명·단지명 훼손을 막기 위해 접미사 목록에 넣지 않는다.
_LOOKUP_ATTACHED_SUFFIX = re.compile(
    r'(?:(?:찾아|검색해|조회해|알려|보여|정리해|확인해|알아봐)(?:줘요?|주세요|줄래요?)'
    r'|입주자모집공고|모집공고|공고명|분양가|리스트|청약|공고|분양|일정|정보|가격|입주|목록|찾기|검색|조회|확인)$'
)
_LOOKUP_SPLIT = re.compile(r'[^0-9a-z가-힣]+')
_MAX_LOOKUP_MODELS = 20


def lookup_keyword_tokens(value):
    tokens = []
    for raw in _LOOKUP_SPLIT.split(unicodedata.normalize('NFC', value).lower()):
        if not raw or raw in LOOKUP_STOPWORDS:
            continue
        stripped = _LOOKUP_PARTICLE.sub('', raw)
        if stripped in LOOKUP_STOPWORDS:
            continue
        token = stripped if len(stripped) >= 2 else raw
        dropped = False
        for _ in range(32):
            nxt = _LOOKUP_ATTACHED_SUFFIX.sub('', token)
            if nxt == token:
                break
            if not nxt or nxt in LOOKUP_STOPWORDS:
                dropped = True
                break
            if len(nxt) >= 2:
                token = nxt
                continue
            break
        if dropped or len(token) < 2 or token in LOOKUP_STOPWORDS or _LOOKUP_REQUEST_ENDING.search(token):
            continue
        if token not in tokens:
            tokens.append(token)
    return tokens


def _compact(value):
    return re.sub(r'\s+', '', unicodedata.normalize('NFC', value)).lower()


def _region_word_suffixes(value):
    words = [w for w in re.split(r'\s+', unicodedata.normalize('NFC', value).lower().strip()) if w]
    return [''.join(words[i:]) for i in range(len(words))]


def _lookup_name_matches(query, title, other_texts):
    tokens = lookup_keyword_tokens(query)
    if not tokens or not isinstance(title, str):
        return False
    compact_title = _compact(title)
    if not compact_title:
        return False
    compact_needle = _compact(query)
    if compact_needle and compact_needle in compact_title:
        return True
    if not any(token in compact_title for token in tokens):
        return False
    suffixes = []
    for text in other_texts:
        if isinstance(text, str) and text.strip():
            suffixes.extend(_region_word_suffixes(text))
    return all(token in compact_title or any(suffix.startswith(token) for suffix in suffixes) for token in tokens)


def _project_lookup_models(models):
    projected = []
    for model in models if isinstance(models, list) else []:
        if not isinstance(model, dict):
            continue
        item = {'modelNo': model.get('modelNo'), 'houseType': model.get('houseType')}
        for key in ('supplyAreaM2', 'apiTopPriceWon'):
            if isinstance(model.get(key), str):
                item[key] = model[key]
        projected.append(item)
    return projected[:_MAX_LOOKUP_MODELS]


CHAT_TOOL_SCHEMAS = [
    {
        'type': 'function',
        'name': 'lookup_notices',
        'description': (
            '권한이 허용된 게시 공고 목록에서 공고명·단지명 키워드(여러 단어 가능, 지역명과 함께 써도 됨) 또는 공고번호로 '
            '회차를 구분해 찾고, 각 회차의 접수 일정·입주 예정월·주택형·공급면적·API 최고 분양가를 읽습니다. '
            '같은 이름의 다른 회차는 합치지 않습니다.'
        ),
        'strict': True,
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': ['query', 'mode'],
            'properties': {
                'query': {'type': 'string', 'description': '공고명·단지명 키워드(예: 래미안 원펜타스) 또는 1~10자리 공고번호/주택관리번호'},
                'mode': {'type': 'string', 'enum': ['auto', 'name', 'number']},
            },
        },
    },
    {
        'type': 'function',
        'name': 'extract_search_conditions',
        'description': '사용자 말에서 희망 지역(공식 5자리 코드)·최대 예산(원)·선택 희망 평형(주거전용면적 정수부, ㎡형)·입주 시기를 추출·검증합니다. 검색을 실행하지 않고 확인 카드용 초안 또는 확인 질문을 반환합니다.',
        'strict': True,
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': [
                'regionQueries', 'budgetMaxWon', 'areaClassMin', 'areaClassMax',
                'areaBasis', 'moveInStart', 'moveInEnd', 'includeClosed',
            ],
            'properties': {
                'regionQueries': {
                    'type': 'array',
                    'items': {'type': 'string'},
                    'description': '사용자가 언급한 시·군·구 이름 또는 5자리 지역 코드 목록',
                },
                'budgetMaxWon': {
                    'anyOf': [{'type': 'null'}, {'type': 'string'}],
                    'description': '최대 예산(원 단위 정수 문자열 또는 한국어 금액 표현). 없으면 null',
                },
                'areaClassMin': {
                    'anyOf': [{'type': 'null'}, {'type': 'integer'}],
                    'description': '희망 평형 최소(주거전용면적 정수부, ㎡형). 예: 59. 없으면 null',
                },
                'areaClassMax': {
                    'anyOf': [{'type': 'null'}, {'type': 'integer'}],
                    'description': '희망 평형 최대(주거전용면적 정수부, ㎡형). 예: 84. 없으면 null',
                },
                'areaBasis': {
                    'type': 'string',
                    'enum': ['exclusive_area_class', 'supply', 'pyeong', 'unspecified'],
                    'description': '사용자가 ㎡·㎡형·전용면적으로 말했으면 exclusive_area_class, 공급면적이면 supply, 평 단위면 pyeong',
                },
                'moveInStart': {'anyOf': [{'type': 'null'}, {'type': 'string'}], 'description': 'YYYY-MM 또는 null'},
                'moveInEnd': {'anyOf': [{'type': 'null'}, {'type': 'string'}], 'description': 'YYYY-MM 또는 null'},
                'includeClosed': {'type': 'boolean'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'propose_shared_profile_change',
        'description': '다음 검색에도 재사용할 공유 프로필 변경안 초안을 검증합니다. 승인·반영은 O-3에서 사용자가 직접 결정합니다.',
        'strict': True,
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': [
                'regionQueries', 'budgetMaxWon', 'areaClassMin', 'areaClassMax',
                'clearKeys', 'reason',
            ],
            'properties': {
                'regionQueries': {
                    'anyOf': [{'type': 'null'}, {'type': 'array', 'items': {'type': 'string'}}],
                },
                'budgetMaxWon': {'anyOf': [{'type': 'null'}, {'type': 'string'}]},
                'areaClassMin': {'anyOf': [{'type': 'null'}, {'type': 'integer'}]},
                'areaClassMax': {'anyOf': [{'type': 'null'}, {'type': 'integer'}]},
                'clearKeys': {
                    'type': 'array',
                    'items': {'type': 'string', 'enum': list(CHAT_PROFILE_CLEAR_KEYS)},
                },
                'reason': {'type': 'string'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'describe_service_capabilities',
        'description': 'HomeCierge의 지원 기능과 금지·제한 범위를 사실 기준으로 읽습니다.',
        'strict': True,
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': ['topic'],
            'properties': {
                'topic': {
                    'type': 'string',
                    'enum': ['overview', 'search', 'lookup', 'profile', 'pdf_guide', 'limits'],
                },
            },
        },
    },
]


def get_chat_tool_schemas():
    return copy.deepcopy(CHAT_TOOL_SCHEMAS)


def _tool_lookup_notices(arguments, context):
    raw_query = arguments.get('query')
    mode = arguments.get('mode', 'auto')
    if (not isinstance(raw_query, str) or not raw_query.strip()
            or len(raw_query.strip()) > 120 or re.search(r'[\x00-\x1f\x7f]', raw_query)):
        return {'ok': False, 'error': 'invalid_lookup_query'}
    if mode not in ('auto', 'name', 'number'):
        return {'ok': False, 'error': 'invalid_lookup_mode'}

    directory = context.get('directoryIndex')
    policy = context.get('llmSourcePolicy') if isinstance(context.get('llmSourcePolicy'), dict) else {}
    if not isinstance(directory, dict) or not isinstance(directory.get('notices'), list):
        return {'ok': False, 'error': 'directory_unavailable', 'llmSourcePolicy': policy}

    trimmed = re.sub(r'\s+', ' ', unicodedata.normalize('NFC', raw_query).strip())
    digits = re.sub(r'[\s-]+', '', trimmed)
    if mode == 'number' or (mode == 'auto' and re.fullmatch(r'[0-9]{4,10}', digits)):
        if not re.fullmatch(r'[0-9]{1,10}', digits):
            return {'ok': False, 'error': 'invalid_lookup_number'}
        resolved_mode = 'number'
        normalized = digits
    else:
        resolved_mode = 'name'
        normalized = trimmed

    matched = []
    for notice in directory['notices']:
        if not isinstance(notice, dict) or notice.get('kind') == 'unsupported':
            continue
        if resolved_mode == 'number':
            n_no = str(notice.get('noticeNo') or '')
            hm_no = str(notice.get('houseManageNo') or '')
            hit = (n_no == normalized or hm_no == normalized) if len(normalized) == 10 else (normalized in n_no or normalized in hm_no)
            if hit:
                matched.append(notice)
        elif _lookup_name_matches(normalized, notice.get('title'),
                                  (notice.get('regionName'), notice.get('addressRegion'))):
            matched.append(notice)

    title_counts = {}
    for notice in matched:
        title = notice.get('title')
        if isinstance(title, str) and title.strip():
            key = unicodedata.normalize('NFC', title).strip()
            title_counts[key] = title_counts.get(key, 0) + 1
    same_title_groups = sum(1 for count in title_counts.values() if count > 1)

    as_of = context.get('asOf')
    projected = []
    for notice in matched:
        title = notice.get('title')
        title_key = unicodedata.normalize('NFC', title).strip() if isinstance(title, str) and title.strip() else None
        model_count = len(notice.get('models') or [])
        models = _project_lookup_models(notice.get('models'))
        projected.append({
            'houseManageNo': notice.get('houseManageNo'),
            'noticeNo': notice.get('noticeNo'),
            'edition': notice.get('edition'),
            'title': title,
            'kind': notice.get('kind'),
            'regionCode': notice.get('regionCode'),
            'regionName': notice.get('regionName'),
            'addressRegion': notice.get('addressRegion'),
            'application': notice.get('application'),
            'applicationSegments': notice.get('applicationSegments'),
            'applicationStatus': _compute_application_status(notice, as_of),
            'moveIn': notice.get('moveIn'),
            'modelCount': model_count,
            'models': models,
            # 도구 결과에서 생략한 주택형 수. 답변은 '외 N개 주택형'처럼 생략 사실을 밝혀야 한다.
            **({'omittedModelCount': model_count - len(models)} if model_count > len(models) else {}),
            'reasonCodes': [code for code in notice.get('reasonCodes') or [] if isinstance(code, str)],
            'sameTitleCount': title_counts.get(title_key, 1) if title_key else 1,
        })

    projected.sort(
        key=lambda item: (
            0 if (resolved_mode == 'number' and (item['noticeNo'] == normalized or item['houseManageNo'] == normalized)) else 1,
            -(int(item['edition'].replace('-', '')) if isinstance(item.get('edition'), str) and parse_iso_date(item['edition']) else 0),
            str(item.get('houseManageNo') or ''),
            str(item.get('noticeNo') or ''),
        )
    )

    coverage = directory.get('coverage') if isinstance(directory.get('coverage'), dict) else {}
    coverage_complete = coverage.get('status') == 'complete'
    return {
        'ok': True,
        'query': {'query': normalized, 'mode': resolved_mode},
        'asOf': as_of,
        'observedAt': directory.get('observedAt'),
        'publicationWindow': directory.get('publicationWindow'),
        'coverage': coverage,
        'confirmedZero': len(matched) == 0 and coverage_complete,
        'counts': {
            'matched': len(matched),
            'returned': min(len(projected), 15),
            'sameTitleGroups': same_title_groups,
        },
        'notices': projected[:15],
        'llmSourcePolicy': policy,
    }


def _tool_extract_search_conditions(arguments, context):
    regions_catalog = context.get('regions') if isinstance(context.get('regions'), list) else []
    region_queries = arguments.get('regionQueries') if isinstance(arguments.get('regionQueries'), list) else []
    region_resolution = resolve_official_regions(region_queries, regions_catalog)

    raw_budget = arguments.get('budgetMaxWon')
    budget_won = normalize_won_text(raw_budget) if raw_budget is not None else None
    budget_invalid = raw_budget is not None and budget_won is None

    # Q-53: 희망 면적은 주거전용면적 평형(㎡형)만 받는다. 공급면적·평 단위는 환산하지 않고 확인 질문한다.
    area_basis = arguments.get('areaBasis', 'unspecified')
    area_basis_conflict = area_basis in ('supply', 'pyeong')
    raw_min = arguments.get('areaClassMin')
    raw_max = arguments.get('areaClassMax')
    exclusive_area = None
    area_invalid = False
    if (raw_min is not None or raw_max is not None) and not area_basis_conflict:
        low = raw_min if raw_min is not None else raw_max
        high = raw_max if raw_max is not None else raw_min
        exclusive_area = normalize_area_class_range(low, high, allow_text=True)
        if exclusive_area is None:
            area_invalid = True

    raw_start = arguments.get('moveInStart')
    raw_end = arguments.get('moveInEnd')
    move_in = None
    move_in_invalid = False
    if raw_start is not None or raw_end is not None:
        s = raw_start if raw_start is not None else raw_end
        e = raw_end if raw_end is not None else raw_start
        move_in = normalize_move_in_range(s, e)
        if move_in is None:
            move_in_invalid = True

    include_closed = bool(arguments.get('includeClosed', False))
    missing_required = []
    if not region_resolution['resolved'] and not region_resolution['ambiguous'] and not region_resolution['unknown']:
        missing_required.append('regionCodes')
    if budget_won is None and not budget_invalid:
        missing_required.append('budgetMaxWon')

    errors = []
    if not region_resolution['catalogAvailable']:
        errors.append('region_catalog_unavailable')
    if region_resolution['ambiguous']:
        errors.append('ambiguous_region')
    if region_resolution['unknown']:
        errors.append('unknown_region')
    if budget_invalid:
        errors.append('invalid_budget')
    if area_basis_conflict:
        errors.append('area_basis_not_exclusive_area_class')
    if area_invalid:
        errors.append('invalid_area_class')
    if move_in_invalid:
        errors.append('invalid_move_in')
    if missing_required:
        errors.append('missing_required_conditions')

    if errors:
        return {
            'ok': False,
            'status': 'clarify',
            'errors': errors,
            'resolvedRegions': region_resolution['resolved'],
            'ambiguousRegions': region_resolution['ambiguous'],
            'unknownRegions': region_resolution['unknown'],
            'missingRequired': missing_required,
            'areaBasisConflict': area_basis_conflict,
            'areaClassInvalid': area_invalid,
            'parsedBudgetMaxWon': budget_won,
            'parsedExclusiveArea': exclusive_area,
            'parsedMoveIn': move_in,
            'searchExecuted': False,
            'requiresUserConfirmation': True,
        }

    proposal = {
        'regionCodes': [r['code'] for r in region_resolution['resolved']],
        'budgetMaxWon': budget_won,
        'exclusiveArea': exclusive_area,
        'moveIn': move_in,
        'includeClosed': include_closed,
    }
    return {
        'ok': True,
        'status': 'ready_to_confirm',
        'searchProposal': proposal,
        'resolvedRegions': region_resolution['resolved'],
        'searchExecuted': False,
        'requiresUserConfirmation': True,
    }


def _tool_propose_shared_profile_change(arguments, context):
    regions_catalog = context.get('regions') if isinstance(context.get('regions'), list) else []
    shared_profile = context.get('sharedProfile') if isinstance(context.get('sharedProfile'), dict) else {}
    current_conditions = shared_profile.get('conditions') if isinstance(shared_profile.get('conditions'), dict) else {}

    resolved_regions = []
    region_codes = None
    if arguments.get('regionQueries') is not None:
        resolution = resolve_official_regions(arguments['regionQueries'], regions_catalog)
        if not resolution['catalogAvailable'] or resolution['ambiguous'] or resolution['unknown'] or not resolution['resolved']:
            return {
                'ok': False,
                'status': 'clarify',
                'errors': ['region_resolution_required'],
                'resolvedRegions': resolution['resolved'],
                'ambiguousRegions': resolution['ambiguous'],
                'unknownRegions': resolution['unknown'],
                'approvalRequired': True,
                'approvalLocation': 'O-3',
                'autoApproved': False,
            }
        resolved_regions = resolution['resolved']
        region_codes = [r['code'] for r in resolved_regions]

    raw_budget = arguments.get('budgetMaxWon')
    budget_won = normalize_won_text(raw_budget) if raw_budget is not None else None
    if raw_budget is not None and budget_won is None:
        return {'ok': False, 'status': 'clarify', 'errors': ['invalid_budget'], 'approvalRequired': True, 'autoApproved': False}

    schema_draft = {
        'set': {
            'region_codes': region_codes,
            'sale_price_budget_max_won': budget_won,
            'exclusive_area_class_min': arguments.get('areaClassMin'),
            'exclusive_area_class_max': arguments.get('areaClassMax'),
        },
        'clear': list(arguments.get('clearKeys') or []),
        'reason': arguments.get('reason') or '채팅에서 요청한 공유 프로필 탐색 조건 변경안',
    }
    normalized, errors = normalize_chat_profile_proposal(schema_draft, regions_catalog, current_conditions)
    if errors:
        return {
            'ok': False,
            'status': 'clarify',
            'errors': errors,
            'currentConditions': current_conditions,
            'approvalRequired': True,
            'approvalLocation': 'O-3',
            'autoApproved': False,
        }

    # 스키마 출력용 정규화 형태도 함께 반환한다.
    norm_patch = normalized['patch']
    return {
        'ok': True,
        'status': 'ready_for_o3',
        'draft': {
            'set': {k: norm_patch.get(k) if norm_patch.get(k) is not None else None for k in CHAT_PROFILE_KEYS},
            'clear': [k for k, v in norm_patch.items() if v is None],
            'reason': normalized['reason'],
        },
        'patch': norm_patch,
        'resolvedRegions': resolved_regions,
        'currentConditions': current_conditions,
        'approvalRequired': True,
        'approvalLocation': 'O-3',
        'autoApproved': False,
    }


def _tool_describe_service_capabilities(arguments, context):
    topic = arguments.get('topic', 'overview')
    return {
        'ok': True,
        'topic': topic,
        'capabilities': {
            'noticeLookup': '공고명이나 10자리 공고번호로 게시된 공유 색인에서 회차를 구별해 찾고 주택형을 선택해 분석을 시작할 수 있습니다.',
            'recommendations': '채팅에서 지역과 분양가 예산에 맞는 접수 중·예정 공고를 요청하면 바로 카드를 볼 수 있습니다. 내 예산이라고 하면 프로필의 옵션 제외 분양가 예산을 적용합니다. 카드에서 주택형을 골라 분석을 시작할 수 있습니다.',
            'analysisConversation': '내 분석 대화에서는 저장한 분석에 대해 질문할 수 있고, 부족한 공개 정보에는 웹 검색 출처가 함께 표시됩니다.',
            'customSearch': '이전 대화에 저장한 맞춤 검색 확인 카드는 당시 조건을 검토하고 이어서 실행할 수 있습니다.',
            'sharedProfile': '다음 대화에도 조건을 적용하려면 공유 프로필 변경안을 확인하고 승인할 수 있습니다.',
            'pdfSupplement': '공고와 주택형을 선택해 분석 화면을 연 뒤 공고 PDF를 올려 누락된 분양가·필수 옵션 근거를 보완할 수 있습니다.',
        },
        'limits': {
            'noEligibilityJudgment': '개인 청약 자격·가점·당첨 확률·대출 승인은 판정하지 않습니다.',
            'noInvestmentAdvice': '구매 권유, 가격·시세 전망, 수익 예측은 제공하지 않습니다.',
            'areaBasis': '공고 추천의 희망 면적과 주변 실거래 비교에는 주거전용면적 평형(전용면적 정수부, ㎡형)을 사용합니다.',
            'separateCosts': '분양가+필수 옵션 소계에는 세금과 금융비용이 포함되지 않습니다.',
        },
        'llmSourcePolicy': context.get('llmSourcePolicy'),
    }


_CHAT_TOOL_HANDLERS = {
    'lookup_notices': _tool_lookup_notices,
    'extract_search_conditions': _tool_extract_search_conditions,
    'propose_shared_profile_change': _tool_propose_shared_profile_change,
    'describe_service_capabilities': _tool_describe_service_capabilities,
}


def execute_chat_tool(name, arguments, context):
    handler = _CHAT_TOOL_HANDLERS.get(name)
    if handler is None:
        return {'ok': False, 'error': 'unknown_tool'}
    if not isinstance(arguments, dict):
        return {'ok': False, 'error': 'invalid_arguments'}
    return handler(arguments, context if isinstance(context, dict) else {})
