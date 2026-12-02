"""에이전트 턴 실행기(run_turn)와 A-58 근거 일치·금지 표현·제안 형식 검증기."""
import json
import re
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

if __package__:
    from .agent_legal_web import classify_official_law, legal_search_query, verified_law_passages
    from .agent_llm import AgentLLMError, LLMBadResponseError, merge_usage_records
    from .agent_web_sources import safe_public_web_query, safe_web_citation_label, safe_web_citation_url
    from .agent_prompts import (
        AGENT_TURN_OUTPUT_SCHEMA,
        ALLOWED_INTENTS,
        CHAT_ALLOWED_INTENTS,
        CHAT_CITATION_KINDS,
        CHAT_PROMPT_VERSION,
        CHAT_SYSTEM_PROMPT,
        CHAT_TURN_OUTPUT_SCHEMA,
        CITATION_KINDS,
        PROMPT_VERSION,
        SYSTEM_PROMPT,
        build_chat_user_input,
        build_user_input,
    )
    from .agent_tools import (
        execute_chat_tool,
        execute_tool,
        filter_comparison_for_llm,
        get_chat_tool_schemas,
        get_tool_schemas,
        normalize_area_tolerance,
        normalize_chat_profile_proposal,
        normalize_chat_search_proposal,
        normalize_period,
        normalize_replacements,
        normalize_trade_kinds,
        parse_iso_date,
    )
else:
    from agent_legal_web import classify_official_law, legal_search_query, verified_law_passages
    from agent_llm import AgentLLMError, LLMBadResponseError, merge_usage_records
    from agent_web_sources import safe_public_web_query, safe_web_citation_label, safe_web_citation_url
    from agent_prompts import (
        AGENT_TURN_OUTPUT_SCHEMA,
        ALLOWED_INTENTS,
        CHAT_ALLOWED_INTENTS,
        CHAT_CITATION_KINDS,
        CHAT_PROMPT_VERSION,
        CHAT_SYSTEM_PROMPT,
        CHAT_TURN_OUTPUT_SCHEMA,
        CITATION_KINDS,
        PROMPT_VERSION,
        SYSTEM_PROMPT,
        build_chat_user_input,
        build_user_input,
    )
    from agent_tools import (
        execute_chat_tool,
        execute_tool,
        filter_comparison_for_llm,
        get_chat_tool_schemas,
        get_tool_schemas,
        normalize_area_tolerance,
        normalize_chat_profile_proposal,
        normalize_chat_search_proposal,
        normalize_period,
        normalize_replacements,
        normalize_trade_kinds,
        parse_iso_date,
    )


MAX_ANSWER_CHARS = 2000
MAX_MESSAGE_CHARS = 800

# 구매 권유·수익 예측·개인 자격 판정·승인 사칭·진행 중 허위 표기 금지 패턴
FORBIDDEN_RULES = (
    (
        'forbidden_purchase_recommendation',
        re.compile(
            r'(?:'
            r'(?:매수|청약|구매|신청)\s*(?:을|를)?\s*(?:강력\s*)?(?:추천|권유|권장)(?!\s*하지\s*않)'
            r'|강력\s*추천|적극\s*추천|추천(?:합니다|드립니다|해요)'
            r'|(?:지금\s*)?(?:사세요|매수하세요|청약하세요|신청하세요|사도\s*됩니다)'
            r'|(?:매우|아주|상당히|꽤|비교적)?\s*(?:저렴(?:합니다|해요|한\s*편|한\s*가격)|싸게\s*나왔|쌉니다|싸요)'
            r'|가성비가\s*좋|좋은\s*매수\s*기회|놓치지\s*마세요|꼭\s*(?:청약|신청|매수)'
            r')'
        ),
    ),
    (
        'forbidden_profit_prediction',
        re.compile(
            r'(?:'
            r'시세\s*차익(?!\s*(?:을|를)?\s*(?:예측|보장|판단)하지)'
            r'|안전\s*마진'
            r'|(?:수익|차익)(?:이|을)\s*(?:기대|예상|보장|확정|발생|얻을)'
            r'|(?:가격|집값|시세)(?:이|가)\s*(?:오를|상승할|뛸)'
            r'|상승\s*(?:전망|가능성이\s*높|여력)'
            r'|투자\s*가치가\s*(?:높|좋|있)|예상\s*수익률|로또\s*청약|프리미엄이\s*붙'
            r')'
        ),
    ),
    (
        'forbidden_eligibility_judgment',
        re.compile(
            r'(?:'
            r'(?:청약|특별공급|무주택|1순위|일반공급)\s*자격(?:이|을)\s*(?:충족|갖추|인정|있습니다|됩니다|없습니다)'
            r'|(?:청약|신청|접수)\s*(?:가능|불가)합니다'
            r'|당첨\s*(?:가능성(?:이)?\s*(?:높|있)|확률|유리합니다)'
            r'|1순위(?:에)?\s*(?:해당합니다|가능합니다)'
            r'|대출\s*(?:승인|한도)(?:이|가)\s*(?:가능합니다|확정|나옵니다)'
            r')'
        ),
    ),
    (
        'forbidden_approval_claim',
        re.compile(
            r'(?:'
            r'공유\s*프로필(?:을|이)\s*(?:변경했|수정했|반영했|업데이트했)'
            r'|조건(?:을|이)\s*자동(?:으로)?\s*(?:변경했|적용했|승인했)'
            r'|(?:제가|에이전트가|AI가)\s*(?:승인했|반영했|적용했)'
            r')'
        ),
    ),
    (
        'forbidden_total_acquisition_cost',
        re.compile(r'총\s*취득\s*비용(?:은|이|으로)\s*[0-9]'),
    ),
    (
        'forbidden_fake_in_progress',
        re.compile(
            r'(?:'
            r'(?:현재|지금)\s*(?:조회|수집|계산|분석|확인)\s*(?:중입니다|하고\s*있습니다)'
            r'|잠시만\s*기다려\s*주세요'
            r')'
        ),
    ),
)

_TEN_THOUSAND = Decimal('10000')
_TEN_MILLION = Decimal('10000000')
_HUNDRED_MILLION = Decimal('100000000')


def _to_decimal(text):
    try:
        return Decimal(str(text).replace(',', ''))
    except (InvalidOperation, ValueError, TypeError):
        return None


def _valid_message(message):
    return (
        isinstance(message, str)
        and 1 <= len(message) <= MAX_MESSAGE_CHARS
        and message == message.strip()
        and not re.search(r'[\x00-\x09\x0b-\x1f\x7f]', message)
    )


def _current_conditions(comparison):
    conds = comparison.get('conditions') if isinstance(comparison.get('conditions'), dict) else {}
    target = comparison.get('target') if isinstance(comparison.get('target'), dict) else {}
    supply = target.get('supplyArea') if isinstance(target.get('supplyArea'), dict) else {}
    area = conds.get('area') if isinstance(conds.get('area'), dict) else {}

    period = None
    raw_period = conds.get('period')
    if isinstance(raw_period, dict) and raw_period.get('status') == 'confirmed':
        period = normalize_period({'start': raw_period.get('start'), 'end': raw_period.get('end')})

    tolerance = None
    if supply.get('status') == 'confirmed' and area.get('basis') == 'supply':
        tolerance = normalize_area_tolerance(area.get('tolerancePercent'))

    trade_kinds = normalize_trade_kinds(conds.get('tradeKinds'))

    replacements = []
    for item in comparison.get('comparables') or []:
        if (isinstance(item, dict) and item.get('selectionReason') == 'manual_replacement'
                and isinstance(item.get('complexId'), str) and isinstance(item.get('replacesComplexId'), str)):
            replacements.append({'complexId': item['complexId'], 'replaceComplexId': item['replacesComplexId']})
    replacements = normalize_replacements(replacements) or []

    return {
        'asOf': conds.get('asOf') if isinstance(conds.get('asOf'), str) else None,
        'period': period,
        'areaTolerancePercent': tolerance,
        'tradeKinds': trade_kinds,
        'replacements': replacements,
        'supplyAreaM2': _to_decimal(supply.get('m2')) if supply.get('status') == 'confirmed' else None,
    }


def _validate_and_normalize_proposal(intent, raw_proposal, context):
    """의도와 제안 객체의 형식·범위·현재 조건 대비 변경 여부를 검증한다."""
    if intent not in ('change_period', 'change_conditions'):
        if raw_proposal is not None:
            return None, ['unexpected_proposal_for_intent']
        return None, []

    if not isinstance(raw_proposal, dict):
        return None, ['missing_proposal']

    comparison = context.get('comparison') if isinstance(context.get('comparison'), dict) else {}
    bounds = context.get('conditionBounds') if isinstance(context.get('conditionBounds'), dict) else {}
    current = _current_conditions(comparison)
    existing_prop = context.get('existingProposal')

    kind = raw_proposal.get('kind')
    if intent == 'change_period':
        if kind != 'period':
            return None, ['invalid_proposal_kind']
        if any(raw_proposal.get(k) is not None for k in ('areaTolerancePercent', 'tradeKinds', 'replacements')):
            return None, ['unexpected_condition_fields_in_period_proposal']
        period = normalize_period(raw_proposal.get('period'))
        if period is None:
            return None, ['invalid_proposal_period']
        if current['asOf'] and period['end'] > current['asOf']:
            return None, ['proposal_period_after_as_of']
        if current['period'] and period == current['period']:
            # 이미 기존 턴에 동일 제안이 붙어 있는 경우가 아니면 동일 기간 제안은 거부한다.
            if not (isinstance(existing_prop, dict)
                    and existing_prop.get('start') == period['start']
                    and existing_prop.get('end') == period['end']):
                return None, ['proposal_unchanged_period']
        p_bounds = bounds.get('period') if isinstance(bounds.get('period'), dict) else None
        if p_bounds:
            if period['start'] < p_bounds.get('start', '') or period['end'] > p_bounds.get('end', ''):
                return None, ['proposal_period_out_of_bounds']
        return {'kind': 'period', 'period': period}, []

    # intent == 'change_conditions'
    if kind != 'conditions':
        return None, ['invalid_proposal_kind']
    patch = {}
    if raw_proposal.get('period') is not None:
        period = normalize_period(raw_proposal['period'])
        if period is None:
            return None, ['invalid_proposal_period']
        if current['asOf'] and period['end'] > current['asOf']:
            return None, ['proposal_period_after_as_of']
        p_bounds = bounds.get('period') if isinstance(bounds.get('period'), dict) else None
        if p_bounds and (period['start'] < p_bounds.get('start', '') or period['end'] > p_bounds.get('end', '')):
            return None, ['proposal_period_out_of_bounds']
        if current['period'] and period == current['period']:
            return None, ['proposal_unchanged_period']
        patch['period'] = period

    if raw_proposal.get('areaTolerancePercent') is not None:
        return None, ['proposal_area_not_supported']

    if raw_proposal.get('tradeKinds') is not None:
        kinds = normalize_trade_kinds(raw_proposal['tradeKinds'])
        if kinds is None:
            return None, ['invalid_proposal_trade_kinds']
        if current['tradeKinds'] is None:
            return None, ['proposal_trade_kinds_unavailable']
        allowed_kinds = bounds.get('tradeKinds') if isinstance(bounds.get('tradeKinds'), list) and bounds.get('tradeKinds') else None
        if allowed_kinds is not None and any(k not in allowed_kinds for k in kinds):
            return None, ['proposal_trade_kinds_out_of_bounds']
        if kinds == current['tradeKinds']:
            return None, ['proposal_unchanged_trade_kinds']
        patch['tradeKinds'] = kinds

    if raw_proposal.get('replacements') is not None:
        reps = normalize_replacements(raw_proposal['replacements'])
        if reps is None:
            return None, ['invalid_proposal_replacements']
        if comparison.get('appliedScope') not in ('priority', 'expansion'):
            return None, ['proposal_replacements_unavailable']
        if reps == current['replacements']:
            return None, ['proposal_unchanged_replacements']
        pool = comparison.get('candidatePool')
        if reps and isinstance(pool, list) and pool:
            pool_by_id = {e['complexId']: e for e in pool if isinstance(e, dict) and isinstance(e.get('complexId'), str)}
            base_slots = set()
            for item in comparison.get('comparables') or []:
                if isinstance(item, dict) and isinstance(item.get('complexId'), str):
                    slot = item.get('replacesComplexId') or item['complexId']
                    base_slots.add(slot)
            for pair in reps:
                if pair['replaceComplexId'] not in base_slots:
                    return None, ['proposal_replacement_target_missing']
                if pair['complexId'] in base_slots:
                    return None, ['proposal_replacement_base_slot_conflict']
                cand = pool_by_id.get(pair['complexId'])
                if not cand or cand.get('eligible') is not True:
                    return None, ['proposal_replacement_ineligible']
        patch['replacements'] = reps

    if not patch:
        return None, ['empty_condition_proposal']
    return {'kind': 'conditions', 'conditions': patch}, []


def _collect_grounding_sets(context, proposal):
    """구조화 결과·조건 경계·검증된 제안에서 허용된 모든 수치·날짜·식별자 집합을 수집한다."""
    comp = context.get('comparison') if isinstance(context.get('comparison'), dict) else {}
    bounds = context.get('conditionBounds') if isinstance(context.get('conditionBounds'), dict) else {}
    existing = context.get('existingProposal')

    dates = set()
    months = set()
    month_days = set()
    amounts_won = set()
    areas_m2 = set()
    percents = set()
    distances_m = set()
    pages = set()
    floors = set()
    ranks = set()
    complex_counts = set()
    room_counts = set()
    trade_item_counts = set()
    page_counts = set()
    max_limits = set()
    identifiers = set()
    durations_months = set()
    durations_days = set()
    durations_years = set()

    def add_date(value):
        d = parse_iso_date(value)
        if d is not None:
            iso = d.isoformat()
            dates.add(iso)
            months.add(iso[:7])
            month_days.add((d.month, d.day))

    def add_period_span(start_str, end_str):
        s = parse_iso_date(start_str)
        e = parse_iso_date(end_str)
        if s is None or e is None or s > e:
            return
        days = (e - s).days + 1
        durations_days.add(days)
        # 1년·월 단위 기간 표현(양 끝 포함 달력 기준) 지원
        for m in (1, 2, 3, 6, 12, 24, 36):
            # 근사 오차 +-3일 내면 해당 개월 기간으로 인정
            if abs(days - round(m * 30.4375)) <= 4:
                durations_months.add(m)
                if m % 12 == 0:
                    durations_years.add(m // 12)

    def add_amount(value):
        dec = _to_decimal(value)
        if dec is not None and dec >= 0:
            amounts_won.add(dec.normalize())

    def add_area(value):
        dec = _to_decimal(value)
        if dec is not None and dec >= 0:
            areas_m2.add(dec.normalize())

    def add_ident(value):
        if isinstance(value, str) and value.strip():
            identifiers.add(value.strip())

    # 1) conditions
    conds = comp.get('conditions') if isinstance(comp.get('conditions'), dict) else {}
    add_date(conds.get('asOf'))
    p = conds.get('period') if isinstance(conds.get('period'), dict) else {}
    add_date(p.get('start'))
    add_date(p.get('end'))
    add_period_span(p.get('start'), p.get('end'))
    for m in p.get('months') or []:
        if isinstance(m, str) and re.fullmatch(r'[0-9]{6}', m):
            months.add(f'{m[:4]}-{m[4:]}')
    area = conds.get('area') if isinstance(conds.get('area'), dict) else {}
    if area.get('basis') == 'exclusive_area_class' and type(area.get('class')) is int and area['class'] >= 1:
        add_area(area['class'])
        identifiers.add(f"{area['class']}㎡형")
    if area.get('tolerancePercent') is not None:
        dec = _to_decimal(area.get('tolerancePercent'))
        if dec is not None:
            percents.add(dec.normalize())
    add_area(area.get('minM2'))
    add_area(area.get('maxM2'))
    if type(conds.get('maxComparables')) is int:
        max_limits.add(conds['maxComparables'])

    # 2) target & noticePrice
    target = comp.get('target') if isinstance(comp.get('target'), dict) else {}
    for k in ('houseManageNo', 'noticeNo', 'edition', 'modelNo', 'houseType', 'complexId', 'name'):
        add_ident(target.get(k))
    add_area(target.get('exclusiveAreaM2'))
    if type(target.get('areaClass')) is int and target['areaClass'] >= 1:
        add_area(target['areaClass'])
        identifiers.add(f"{target['areaClass']}㎡형")
    sa = target.get('supplyArea') if isinstance(target.get('supplyArea'), dict) else {}
    add_area(sa.get('m2'))
    for ev in sa.get('evidence') or []:
        if isinstance(ev, dict) and type(ev.get('page')) is int:
            pages.add(ev['page'])

    np = comp.get('noticePrice') if isinstance(comp.get('noticePrice'), dict) else {}
    add_ident(np.get('room'))
    for k in ('won', 'minWon', 'maxWon'):
        add_amount(np.get(k))
    confirmed_rooms = np.get('confirmedRooms') if isinstance(np.get('confirmedRooms'), list) else []
    held_rooms = np.get('heldRooms') if isinstance(np.get('heldRooms'), list) else []
    if np.get('status') == 'confirmed':
        room_counts.add(len(confirmed_rooms))
        room_counts.add(len(held_rooms))
        room_counts.add(len(confirmed_rooms) + len(held_rooms))
    for room in confirmed_rooms:
        if not isinstance(room, dict):
            continue
        add_ident(room.get('room'))
        for k in ('salePriceWon', 'requiredOptionsWon', 'subtotalWon'):
            add_amount(room.get(k))
        ev_map = room.get('evidence') if isinstance(room.get('evidence'), dict) else {}
        for ev_list in ev_map.values():
            if isinstance(ev_list, list):
                for ev in ev_list:
                    if isinstance(ev, dict) and type(ev.get('page')) is int:
                        pages.add(ev['page'])
    for room in held_rooms:
        if isinstance(room, dict):
            add_ident(room.get('room'))

    # 3) regionDecision
    rd = comp.get('regionDecision') if isinstance(comp.get('regionDecision'), dict) else {}
    for scope_key in ('priority', 'expansion'):
        scope = rd.get(scope_key)
        if not isinstance(scope, dict):
            continue
        add_ident(scope.get('code'))
        for rcode in scope.get('requestRegionCodes') or []:
            add_ident(rcode)
        if type(scope.get('confirmedCandidateCount')) is int:
            complex_counts.add(scope['confirmedCandidateCount'])
        if type(scope.get('unresolvedRows')) is int:
            trade_item_counts.add(scope['unresolvedRows'])
        for tk in (scope.get('tradeKinds') or {}).values():
            if not isinstance(tk, dict):
                continue
            if type(tk.get('confirmedCandidateCount')) is int:
                complex_counts.add(tk['confirmedCandidateCount'])
            if type(tk.get('displayedCandidateCount')) is int:
                complex_counts.add(tk['displayedCandidateCount'])
            if type(tk.get('unresolvedRows')) is int:
                trade_item_counts.add(tk['unresolvedRows'])

    # 4) comparables & targetReferences
    comparables = comp.get('comparables') if isinstance(comp.get('comparables'), list) else []
    target_refs = comp.get('targetReferences') if isinstance(comp.get('targetReferences'), list) else []
    complex_counts.add(len(comparables))
    if target_refs:
        complex_counts.add(len(target_refs))

    totals_by_kind = {}
    has_small_sample = False
    for group in (comparables, target_refs):
        for item in group:
            if not isinstance(item, dict):
                continue
            add_ident(item.get('complexId'))
            add_ident(item.get('name'))
            add_ident(item.get('localityCode'))
            if type(item.get('areaClass')) is int and item['areaClass'] >= 1:
                add_area(item['areaClass'])
                identifiers.add(f"{item['areaClass']}㎡형")
            add_area(item.get('supplyAreaM2'))
            add_area(item.get('areaDifferenceM2'))
            sref = item.get('supplyAreaReference')
            if isinstance(sref, dict):
                add_area(sref.get('m2'))
                add_area(sref.get('minM2'))
                add_area(sref.get('maxM2'))
            if type(item.get('rank')) is int:
                ranks.add(item['rank'])
            dist = item.get('distance')
            if isinstance(dist, dict) and isinstance(dist.get('meters'), (int, float)):
                meters = Decimal(str(dist['meters']))
                distances_m.add(meters.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP))
                distances_m.add(meters.quantize(Decimal('1'), rounding=ROUND_HALF_UP))
                distances_m.add((meters / Decimal('1000')).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP) * Decimal('1000'))
            stats = item.get('tradeStats') if isinstance(item.get('tradeStats'), dict) else {}
            for kind, st in stats.items():
                if not isinstance(st, dict):
                    continue
                if st.get('smallSample') is True:
                    has_small_sample = True
                if type(st.get('count')) is int:
                    trade_item_counts.add(st['count'])
                    if group is comparables:
                        totals_by_kind[kind] = totals_by_kind.get(kind, 0) + st['count']
                for k in ('minWon', 'maxWon', 'medianWon'):
                    add_amount(st.get(k))
                for obs in st.get('observations') or []:
                    if not isinstance(obs, dict):
                        continue
                    add_date(obs.get('contractDate'))
                    add_amount(obs.get('won'))
                    add_area(obs.get('exclusiveAreaM2'))
                    if type(obs.get('page')) is int:
                        pages.add(obs['page'])
                    if isinstance(obs.get('floor'), str) and obs['floor'].isdigit():
                        floors.add(int(obs['floor']))
                    elif type(obs.get('floor')) is int:
                        floors.add(obs['floor'])
                    if isinstance(obs.get('buildYear'), str) and obs['buildYear'].isdigit():
                        identifiers.add(obs['buildYear'])
                    elif type(obs.get('buildYear')) is int:
                        identifiers.add(str(obs['buildYear']))

    for subtotal in totals_by_kind.values():
        trade_item_counts.add(subtotal)
    if totals_by_kind:
        trade_item_counts.add(sum(totals_by_kind.values()))

    # 5) holds, exclusions, collections, candidatePool
    holds = comp.get('holds') if isinstance(comp.get('holds'), list) else []
    exclusions = comp.get('exclusions') if isinstance(comp.get('exclusions'), list) else []
    trade_item_counts.add(len(holds))
    trade_item_counts.add(len(exclusions))
    trade_item_counts.add(len(holds) + len(exclusions))

    for col in comp.get('collections') or []:
        if not isinstance(col, dict):
            continue
        add_ident(col.get('requestRegionCode'))
        m = col.get('month')
        if isinstance(m, str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}', m):
            months.add(m)
        for k in ('reportedTotalCount', 'rowsReceived'):
            if type(col.get(k)) is int:
                trade_item_counts.add(col[k])
        if type(col.get('pagesExpected')) is int:
            page_counts.add(col['pagesExpected'])
            pages.add(col['pagesExpected'])
        for mp in col.get('missingPages') or []:
            if type(mp) is int:
                pages.add(mp)

    for entry in comp.get('candidatePool') or []:
        if not isinstance(entry, dict):
            continue
        add_ident(entry.get('complexId'))
        add_ident(entry.get('name'))
        add_ident(entry.get('localityCode'))
        if type(entry.get('areaClass')) is int and entry['areaClass'] >= 1:
            add_area(entry['areaClass'])
            identifiers.add(f"{entry['areaClass']}㎡형")
        add_area(entry.get('supplyAreaM2'))
        add_area(entry.get('areaDifferenceM2'))
        sref = entry.get('supplyAreaReference')
        if isinstance(sref, dict):
            add_area(sref.get('m2'))
            add_area(sref.get('minM2'))
            add_area(sref.get('maxM2'))

    # 6) conditionBounds, existingProposal, validated proposal
    pb = bounds.get('period') if isinstance(bounds.get('period'), dict) else None
    if pb:
        add_date(pb.get('start'))
        add_date(pb.get('end'))
        add_date(pb.get('asOf'))

    def add_proposal_values(prop):
        if not isinstance(prop, dict):
            return
        if prop.get('kind') == 'period' and isinstance(prop.get('period'), dict):
            add_date(prop['period'].get('start'))
            add_date(prop['period'].get('end'))
            add_period_span(prop['period'].get('start'), prop['period'].get('end'))
        elif 'start' in prop and 'end' in prop:
            add_date(prop.get('start'))
            add_date(prop.get('end'))
            add_period_span(prop.get('start'), prop.get('end'))
            add_date(prop.get('previousStart'))
            add_date(prop.get('previousEnd'))
        cond_patch = prop.get('conditions') if isinstance(prop.get('conditions'), dict) else prop.get('proposed')
        if isinstance(cond_patch, dict):
            if isinstance(cond_patch.get('period'), dict):
                add_date(cond_patch['period'].get('start'))
                add_date(cond_patch['period'].get('end'))
                add_period_span(cond_patch['period'].get('start'), cond_patch['period'].get('end'))
            if cond_patch.get('areaTolerancePercent') is not None:
                dec = _to_decimal(cond_patch['areaTolerancePercent'])
                if dec is not None:
                    percents.add(dec.normalize())
                    supply_m2 = _to_decimal(sa.get('m2')) if sa.get('status') == 'confirmed' else None
                    if supply_m2 is not None:
                        delta = supply_m2 * dec * Decimal('0.01')
                        add_area(supply_m2 - delta)
                        add_area(supply_m2 + delta)
            for rep in cond_patch.get('replacements') or []:
                if isinstance(rep, dict):
                    add_ident(rep.get('complexId'))
                    add_ident(rep.get('replaceComplexId'))

    add_proposal_values(existing)
    add_proposal_values(proposal)

    return {
        'dates': dates,
        'months': months,
        'monthDays': month_days,
        'amountsWon': amounts_won,
        'areasM2': areas_m2,
        'percents': percents,
        'distancesM': distances_m,
        'pages': pages,
        'floors': floors,
        'ranks': ranks,
        'complexCounts': complex_counts,
        'roomCounts': room_counts,
        'tradeItemCounts': trade_item_counts,
        'pageCounts': page_counts,
        'maxLimits': max_limits,
        'identifiers': identifiers,
        'durationsMonths': durations_months,
        'durationsDays': durations_days,
        'durationsYears': durations_years,
        'hasSmallSample': has_small_sample,
    }


def _check_answer_grounding(answer, grounded):
    """답변 안의 모든 날짜·금액·면적·퍼센트·거리·페이지·건수·숫자가 근거 집합과 일치하는지 검사한다."""
    remaining = answer
    checked = []
    ungrounded = []

    def consume(match):
        return ' ' * (match.end() - match.start())

    # 1) 완전한 날짜 (YYYY-MM-DD, YYYY.MM.DD, YYYY년 M월 D일)
    def check_full_date(match):
        y = int(match.group(1))
        m = int(match.group(2) or match.group(4) or match.group(6))
        d = int(match.group(3) or match.group(5) or match.group(7))
        try:
            iso = date(y, m, d).isoformat()
        except ValueError:
            ungrounded.append(('date', match.group(0)))
            return consume(match)
        checked.append(('date', iso))
        if iso not in grounded['dates']:
            ungrounded.append(('date', iso))
        return consume(match)

    remaining = re.sub(
        r'(?<!\d)(\d{4})(?:-(\d{1,2})-(\d{1,2})|\.(\d{1,2})\.(\d{1,2})\.?|년\s*(\d{1,2})월\s*(\d{1,2})일)(?!\d)',
        check_full_date,
        remaining,
    )

    # 2) 연-월 (YYYY-MM, YYYY.MM, YYYY년 M월)
    def check_ym(match):
        y = int(match.group(1))
        m = int(match.group(2) or match.group(3) or match.group(4))
        if not (1 <= m <= 12):
            ungrounded.append(('month', match.group(0)))
            return consume(match)
        ym = f'{y:04d}-{m:02d}'
        checked.append(('month', ym))
        if ym not in grounded['months']:
            ungrounded.append(('month', ym))
        return consume(match)

    remaining = re.sub(
        r'(?<!\d)(\d{4})(?:-(\d{1,2})|\.(\d{1,2})|년\s*(\d{1,2})월)(?!\d)',
        check_ym,
        remaining,
    )

    # 3) 월-일 (M월 D일)
    def check_md(match):
        m, d = int(match.group(1)), int(match.group(2))
        checked.append(('month_day', f'{m}-{d}'))
        if (m, d) not in grounded['monthDays']:
            ungrounded.append(('month_day', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(?<!\d)(\d{1,2})월\s*(\d{1,2})일', check_md, remaining)

    # 4) 금액: X억 Y천만 원 / X억 Y만 원 / X억 원 / Y천만 원 / Y만 원 / Z원
    def verify_amount(won_dec, raw):
        norm = won_dec.normalize()
        checked.append(('amount', raw))
        if norm not in grounded['amountsWon']:
            ungrounded.append(('amount', raw))

    def check_eok_cheonman(match):
        eok = _to_decimal(match.group(1))
        cm = _to_decimal(match.group(2))
        verify_amount(eok * _HUNDRED_MILLION + cm * _TEN_MILLION, match.group(0))
        return consume(match)

    remaining = re.sub(
        r'(\d+(?:,\d{3})*)\s*억\s*(\d+(?:,\d{3})*)\s*천\s*만\s*원',
        check_eok_cheonman,
        remaining,
    )

    def check_eok_man(match):
        eok = _to_decimal(match.group(1))
        man = _to_decimal(match.group(2))
        verify_amount(eok * _HUNDRED_MILLION + man * _TEN_THOUSAND, match.group(0))
        return consume(match)

    remaining = re.sub(
        r'(\d+(?:,\d{3})*)\s*억\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*만\s*원',
        check_eok_man,
        remaining,
    )

    def check_eok(match):
        eok = _to_decimal(match.group(1))
        verify_amount(eok * _HUNDRED_MILLION, match.group(0))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*억\s*원', check_eok, remaining)

    def check_cheonman(match):
        cm = _to_decimal(match.group(1))
        verify_amount(cm * _TEN_MILLION, match.group(0))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*)\s*천\s*만\s*원', check_cheonman, remaining)

    def check_man(match):
        man = _to_decimal(match.group(1))
        verify_amount(man * _TEN_THOUSAND, match.group(0))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*만\s*원', check_man, remaining)

    def check_won(match):
        val = _to_decimal(match.group(1))
        verify_amount(val, match.group(0))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*원', check_won, remaining)

    # 5) 문맥의 식별자(호실명, 주택형 코드, 공고번호 등)를 경계 일치로 소비한다.
    for ident in sorted(grounded['identifiers'], key=len, reverse=True):
        if re.search(r'\d', ident):
            ident_pattern = re.compile(r'(?<![0-9A-Za-z.,])' + re.escape(ident) + r'(?![0-9A-Za-z.,])')
            if ident_pattern.search(remaining):
                checked.append(('identifier', ident))
                remaining = ident_pattern.sub(consume, remaining)

    # 6) 면적 범위(A~B㎡) 및 단일 면적(A㎡)
    def check_area_range(match):
        a = _to_decimal(match.group(1))
        b = _to_decimal(match.group(2))
        for val, raw in ((a, match.group(1)), (b, match.group(2))):
            checked.append(('area', raw))
            if val is None or val.normalize() not in grounded['areasM2']:
                ungrounded.append(('area', raw))
        return consume(match)

    remaining = re.sub(
        r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*[~–-]\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:㎡|m²|m2|제곱미터)',
        check_area_range,
        remaining,
    )

    def check_area(match):
        val = _to_decimal(match.group(1))
        checked.append(('area', match.group(0)))
        if val is None or val.normalize() not in grounded['areasM2']:
            ungrounded.append(('area', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:㎡|m²|m2|제곱미터)', check_area, remaining)

    # 7) 퍼센트
    def check_percent(match):
        val = _to_decimal(match.group(1))
        checked.append(('percent', match.group(0)))
        if val is None or val.normalize() not in grounded['percents']:
            ungrounded.append(('percent', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(?:±|\+\/-)?\s*(\d+(?:\.\d+)?)\s*(?:%|퍼센트)', check_percent, remaining)

    # 8) 거리 (km / m)
    def check_distance(match):
        val = _to_decimal(match.group(1))
        unit = match.group(2).lower()
        checked.append(('distance', match.group(0)))
        if val is None:
            ungrounded.append(('distance', match.group(0)))
            return consume(match)
        meters = val * Decimal('1000') if unit == 'km' else val
        m2 = meters.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        m0 = meters.quantize(Decimal('1'), rounding=ROUND_HALF_UP)
        if m2 not in grounded['distancesM'] and m0 not in grounded['distancesM']:
            ungrounded.append(('distance', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*(km|m|미터)(?![²2A-Za-z])', check_distance, remaining, flags=re.IGNORECASE)

    # 9) 페이지 (p.4 / 4쪽 / 4페이지)
    def check_page(match):
        val = int(match.group(1) or match.group(2))
        checked.append(('page', match.group(0)))
        if val not in grounded['pages']:
            ungrounded.append(('page', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(?:p\.?\s*(\d+)|(\d+)\s*(?:쪽|페이지))', check_page, remaining, flags=re.IGNORECASE)

    # 10) 층·순위
    def check_floor(match):
        val = int(match.group(1))
        checked.append(('floor', match.group(0)))
        if val not in grounded['floors']:
            ungrounded.append(('floor', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(\d+)\s*층', check_floor, remaining)

    def check_rank(match):
        val = int(match.group(1))
        checked.append(('rank', match.group(0)))
        if val not in grounded['ranks']:
            ungrounded.append(('rank', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(\d+)\s*위', check_rank, remaining)

    # 11) 한도/규칙 표현 (최대 5단지, 1~2건 적은 표본)
    def check_max_limit(match):
        val = int(match.group(1) or match.group(2))
        checked.append(('max_limit', match.group(0)))
        if val not in grounded['maxLimits']:
            ungrounded.append(('max_limit', match.group(0)))
        return consume(match)

    remaining = re.sub(
        r'(?:최대\s*(\d+)\s*(?:개|곳|단지)|(\d+)\s*(?:개|곳|단지)\s*(?:이내|이하|상한))',
        check_max_limit,
        remaining,
    )

    def check_small_sample_rule(match):
        checked.append(('small_sample_rule', match.group(0)))
        if not grounded['hasSmallSample']:
            ungrounded.append(('small_sample_rule', match.group(0)))
        return consume(match)

    remaining = re.sub(r'1\s*[~–-]\s*2\s*건', check_small_sample_rule, remaining)

    # 12) 구분된 건수: 단지(곳/단지 및 "주변 단지 N개"), 호실, 거래/항목(건), 일반(개)
    def check_complex_count(match):
        val = int(match.group(1))
        checked.append(('complex_count', match.group(0)))
        if val not in grounded['complexCounts']:
            ungrounded.append(('complex_count', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(?:주변\s*(?:비교\s*)?단지|비교\s*단지|주변\s*후보|후보)(?:가|는|은|를|을)?\s*(?:정상\s*)?(\d+)\s*개', check_complex_count, remaining)
    remaining = re.sub(r'(\d+)\s*(?:곳|단지)', check_complex_count, remaining)

    def check_room_count(match):
        val = int(match.group(1))
        checked.append(('room_count', match.group(0)))
        if val not in grounded['roomCounts']:
            ungrounded.append(('room_count', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(\d+)\s*(?:개\s*)?호실', check_room_count, remaining)

    def check_trade_count(match):
        val = int(match.group(1))
        checked.append(('trade_count', match.group(0)))
        if val not in grounded['tradeItemCounts']:
            ungrounded.append(('trade_count', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(\d+)\s*건', check_trade_count, remaining)

    def check_generic_count(match):
        val = int(match.group(1))
        checked.append(('count', match.group(0)))
        allowed = grounded['complexCounts'] | grounded['roomCounts'] | grounded['tradeItemCounts'] | grounded['pageCounts']
        if val not in allowed:
            ungrounded.append(('count', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(\d+)\s*개', check_generic_count, remaining)

    # 13) 기간 길이 (N개월 / N일 / N년)
    def check_duration(match):
        val = int(match.group(1))
        unit = match.group(2)
        checked.append(('duration', match.group(0)))
        if unit in ('개월', '달') and val not in grounded['durationsMonths']:
            ungrounded.append(('duration', match.group(0)))
        elif unit == '일' and val not in grounded['durationsDays']:
            ungrounded.append(('duration', match.group(0)))
        elif unit == '년' and val not in grounded['durationsYears']:
            ungrounded.append(('duration', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(\d+)\s*(개월|달|일|년)', check_duration, remaining)

    # 14) 소비되지 않은 나머지 단독 숫자 검사
    all_numeric = (
        {Decimal(n).normalize() for n in (
            grounded['complexCounts'] | grounded['roomCounts'] | grounded['tradeItemCounts']
            | grounded['pages'] | grounded['floors'] | grounded['ranks'] | grounded['maxLimits']
        )}
        | grounded['percents']
        | grounded['areasM2']
        | grounded['amountsWon']
    )
    for match in re.finditer(r'(?<![A-Za-z0-9_])(\d+(?:,\d{3})*(?:\.\d+)?)(?![A-Za-z0-9_])', remaining):
        raw = match.group(1)
        dec = _to_decimal(raw)
        checked.append(('number', raw))
        if dec is None or dec.normalize() not in all_numeric:
            ungrounded.append(('number', raw))

    return checked, ungrounded


def _check_status_consistency(answer, context):
    comp = context.get('comparison') if isinstance(context.get('comparison'), dict) else {}
    holds = comp.get('holds') if isinstance(comp.get('holds'), list) else []
    completeness = comp.get('completeness')
    ranking_complete = comp.get('rankingComplete')
    rd = comp.get('regionDecision') if isinstance(comp.get('regionDecision'), dict) else {}
    scope_name = comp.get('appliedScope')
    scope_obj = rd.get(scope_name) if isinstance(scope_name, str) and isinstance(rd.get(scope_name), dict) else {}
    unresolved = scope_obj.get('unresolvedRows') if isinstance(scope_obj, dict) else 0
    pri_conclusion = (rd.get('priority') or {}).get('conclusion') if isinstance(rd.get('priority'), dict) else None
    exp_conclusion = (rd.get('expansion') or {}).get('conclusion') if isinstance(rd.get('expansion'), dict) else None

    reasons = []
    # 정상 0개가 아닌데 '정상 0건/0개'로 단정하는 설명 차단
    has_any_normal_zero = (pri_conclusion == 'normal_zero' or exp_conclusion == 'normal_zero')
    if not has_any_normal_zero and (holds or completeness != 'complete' or (isinstance(unresolved, int) and unresolved > 0)):
        if re.search(r'정상\s*0\s*(?:건|개)(?!\s*(?:이|가)\s*아니|\s*(?:으로|로)\s*(?:확정|판정|처리)하지)', answer):
            reasons.append('status_false_normal_zero')

    if ranking_complete is False and re.search(r'완전한\s*(?:순위|목록)(?!\s*(?:이|가)\s*아니)', answer):
        reasons.append('status_false_complete_ranking')

    return reasons


def validate_turn_output(raw_output, context, *, allow_external_only=False):
    """LLM 구조화 출력을 검증한다. 하나라도 실패하면 답변·제안을 버리고 rejected를 반환한다."""
    reasons = []
    forbidden_matches = []
    checked_numbers = []
    ungrounded_tokens = []

    if not isinstance(raw_output, dict):
        return False, {'intent': None, 'proposal': None, 'answer': None, 'citations': []}, {
            'status': 'rejected',
            'reasons': ['invalid_output_structure'],
            'checkedNumbers': [],
            'ungroundedTokens': [],
            'forbiddenMatches': [],
        }

    # 1) 의도 검증
    intent = raw_output.get('intent')
    if not isinstance(intent, str) or intent not in ALLOWED_INTENTS:
        reasons.append('invalid_intent')
        intent = None

    # 2) 답변 문자열 기본 검증
    answer = raw_output.get('answer')
    if allow_external_only and answer == '' and raw_output.get('citations') == []:
        answer_clean = ''
    elif (not isinstance(answer, str) or not answer.strip()
            or len(answer.strip()) > MAX_ANSWER_CHARS
            or re.search(r'[\x00-\x09\x0b-\x1f\x7f]', answer)):
        reasons.append('invalid_answer_text')
        answer_clean = ''
    else:
        answer_clean = answer.strip()

    # 3) 인용(citations) 형식 검증
    raw_citations = raw_output.get('citations')
    citations = []
    if not isinstance(raw_citations, list) or len(raw_citations) > 20:
        reasons.append('invalid_citations')
    else:
        for item in raw_citations:
            if (not isinstance(item, dict)
                    or item.get('kind') not in CITATION_KINDS
                    or not isinstance(item.get('reference'), str) or not item['reference'].strip() or len(item['reference']) > 120
                    or not isinstance(item.get('label'), str) or not item['label'].strip() or len(item['label']) > 120):
                reasons.append('invalid_citations')
                break
            citations.append({
                'kind': item['kind'],
                'reference': item['reference'].strip(),
                'label': item['label'].strip(),
            })

    # 4) 제안 형식·범위 검증
    normalized_proposal = None
    if intent is not None:
        normalized_proposal, prop_errors = _validate_and_normalize_proposal(intent, raw_output.get('proposal'), context)
        reasons.extend(prop_errors)

    # 5) 금지 표현 검증
    if answer_clean:
        for code, pattern in FORBIDDEN_RULES:
            match = pattern.search(answer_clean)
            if match:
                reasons.append(code)
                forbidden_matches.append({'code': code, 'text': match.group(0)})

    # 6) 보류/완료 상태 정합성 검증
    if answer_clean:
        reasons.extend(_check_status_consistency(answer_clean, context))

    # 7) 모든 숫자·날짜·건수·금액·면적의 근거 일치 검증 (A-58)
    if answer_clean:
        grounded = _collect_grounding_sets(context, normalized_proposal)
        checked_numbers, ungrounded_tokens = _check_answer_grounding(answer_clean, grounded)
        if ungrounded_tokens:
            categories = sorted({cat for cat, _ in ungrounded_tokens})
            for cat in categories:
                reasons.append('ungrounded_' + cat)

    # 중복 사유 제거(순서 보존)
    dedup_reasons = list(dict.fromkeys(reasons))
    validation = {
        'status': 'passed' if not dedup_reasons else 'rejected',
        'reasons': dedup_reasons,
        'checkedNumbers': [{'kind': k, 'value': v} for k, v in checked_numbers],
        'ungroundedTokens': [{'kind': k, 'value': v} for k, v in ungrounded_tokens],
        'forbiddenMatches': forbidden_matches,
    }
    if dedup_reasons:
        # 검증 실패 시 LLM 답변과 제안 초안을 모두 버린다.
        return False, {'intent': None, 'proposal': None, 'answer': None, 'citations': []}, validation
    return True, {
        'intent': intent,
        'proposal': normalized_proposal,
        'answer': answer_clean,
        'citations': citations,
    }, validation


def _prepare_context(context):
    if not isinstance(context, dict):
        raise ValueError('context는 딕셔너리여야 합니다.')
    raw_comparison = context.get('comparison') if isinstance(context.get('comparison'), dict) else {}
    # 이미 DB가 필터링해 llmSourcePolicy를 넣은 경우에도 방어적으로 뉴스·미허용 출처를 다시 점검한다.
    source_permissions = context.get('sourcePermissions')
    if source_permissions is not None or 'llmSourcePolicy' not in context:
        filtered_comparison, policy = filter_comparison_for_llm(raw_comparison, source_permissions)
    else:
        filtered_comparison, _ = filter_comparison_for_llm(raw_comparison, None)
        policy = context['llmSourcePolicy']

    prepared = {
        'comparison': filtered_comparison,
        'llmSourcePolicy': policy,
    }
    if isinstance(context.get('conditionBounds'), dict):
        prepared['conditionBounds'] = context['conditionBounds']
    if isinstance(context.get('existingProposal'), dict):
        prepared['existingProposal'] = context['existingProposal']
    if isinstance(context.get('existingIntent'), str):
        prepared['existingIntent'] = context['existingIntent']
    return prepared


_PRIVATE_QUERY = re.compile(
    r'(?:[가-힣0-9]+(?:대로|로|길)\s*\d+(?:-\d+)?(?:번길)?|'
    r'[가-힣]+(?:동|리|가)\s+(?:산\s*)?\d+-\d+|\d+\s*동\s*\d+\s*호|'
    r'(?:예산|연봉|월급|소득|잔고|계좌|자산|보유\s*현금)\s*(?:은|는|이|가|약)?\s*[\d,]+(?:\s*(?:원|만|억|천)|[-\s]\d+)|'
    r'(?:api[_ -]?key|servicekey|bearer|access[_ -]?token|주민등록번호|계좌번호|비밀번호)|'
    r'(?<![0-9])[0-9][0-9-]{12,}(?![0-9])|[a-f0-9]{8}-[a-f0-9-]{27,})', re.I)
_NO_WEB = re.compile(r'(?:외부\s*검색|웹\s*검색|인터넷\s*검색|검색)(?:은|을|는)?\s*(?:없이|하지\s*(?:말|마)|금지)')
_NO_WEB_RESULT = '외부 검색에서 이 질문을 뒷받침할 공개 출처를 확인하지 못했습니다.'
_WEB_UNAVAILABLE = '외부 검색에 연결하지 못했습니다. 잠시 후 다시 질문해 주세요.'
_LAW_ANSWER = re.compile(r'법령|법률|조항|조문|규칙|시행령|시행규칙|청약\s*규정|부칙|주택법|특별법|제\s*[0-9]+\s*조|무주택\s*세대|세대\s*구성원|경과\s*규정')
_INTERNAL_SENTENCE_END = re.compile(r'(?<![A-Za-z])[.!?。！？]+(?=\s|[가-힣]|$)')
_LEGAL_PLANNER_INSTRUCTION = (
    '\n이 요청의 공식 법령 원문은 서버가 별도로 확인합니다. answer에는 법령의 내용, 시행일, 출처를 작성하지 마세요. '
    '사용자가 저장된 분석도 함께 물었다면 필요한 내부 도구를 사용해 그 부분의 확인된 설명과 내부 인용만 반환하세요. '
    '저장된 분석에 관한 질문이 없고 공식 법령 원문만 물었다면 내부 도구를 호출하지 말고 answer는 빈 문자열, citations는 빈 배열로 두세요.'
)
_EXTERNAL_ONLY_PLAN = {'intent': 'help', 'proposal': None, 'answer': '', 'citations': []}


def _strip_law_sentences(answer):
    """복합 질문의 내부 답변에서 법령 관련 문장만 문장 단위로 제거한다."""
    kept_lines = []
    for raw_line in answer.splitlines():
        kept = []
        start = 0
        for match in _INTERNAL_SENTENCE_END.finditer(raw_line):
            end = match.end()
            piece = raw_line[start:end].strip()
            if piece and not _LAW_ANSWER.search(piece):
                kept.append(piece)
            start = end
        tail = raw_line[start:].strip()
        if tail and not _LAW_ANSWER.search(tail):
            kept.append(tail)
        if kept:
            kept_lines.append(' '.join(kept))
    return '\n'.join(kept_lines)


def _answer_with_web(internal, internal_citations, passages, fallback):
    """검색 도구가 인용한 문장만 추가한다. 웹의 수치를 분석 결과나 제안의 검증에 쓰지 않는다."""
    citations = []
    source_numbers = {}
    lines = []
    for passage in passages:
        snippet = passage.get('text') if isinstance(passage, dict) else None
        if (not isinstance(snippet, str) or not 1 <= len(snippet.strip()) <= 400
                or re.search(r'[\x00-\x1f\x7f]|\[\d+\]|https?://', snippet, re.I)
                or any(rule.search(snippet) for _, rule in FORBIDDEN_RULES)):
            continue
        refs = []
        for source in passage.get('citations') or []:
            if not isinstance(source, dict):
                continue
            url = safe_web_citation_url(source.get('reference'))
            label = safe_web_citation_label(source.get('label'), url) if url else None
            if label and url not in (ref['reference'] for ref in refs):
                refs.append({'kind': 'external_web', 'reference': url, 'label': label})
        if not refs:
            continue
        markers = []
        for ref in refs[:3]:
            url = ref['reference']
            if url not in source_numbers:
                source_numbers[url] = len(citations) + 1
                citations.append(ref)
            markers.append(f'[{source_numbers[url]}]')
        lines.append(snippet.strip() + ' ' + ''.join(markers))
        if len(lines) == 4:
            break
    supplement = ('외부 검색\n' + '\n'.join(lines)) if lines else fallback
    budget = MAX_ANSWER_CHARS - len(supplement) - 2
    if len(internal) > budget:
        # 두 부분을 함께 담을 때 문장을 중간에서 잘라 의미를 바꾸지 않는다.
        internal = re.sub(r'[^.!?。！？\n]*\Z', '', internal[:budget]).rstrip()
    return '\n\n'.join(filter(None, (internal, supplement))), (internal_citations[:20-len(citations)] if internal else []) + citations


def run_turn(message, context, provider, *, max_tool_rounds=3, max_output_tokens=1200):
    """한 대화 턴을 실행하고 검증 결과와 사용량을 포함한 구조화 딕셔너리를 반환한다."""
    if not _valid_message(message):
        raise ValueError('질문 메시지는 1~800자의 유효한 문자열이어야 합니다.')
    if type(max_tool_rounds) is not int or not 0 <= max_tool_rounds <= 6:
        raise ValueError('max_tool_rounds는 0~6 범위여야 합니다.')

    prepared_context = _prepare_context(context)
    legal_request = classify_official_law(message)
    instructions = SYSTEM_PROMPT + (_LEGAL_PLANNER_INSTRUCTION if legal_request else '')
    input_items = build_user_input(message, prepared_context)
    tools = get_tool_schemas()
    usages = []
    tool_trace = []
    raw_parsed = None

    for round_idx in range(max_tool_rounds + 1):
        response = provider.generate(
            instructions=instructions,
            input_items=input_items,
            response_schema=AGENT_TURN_OUTPUT_SCHEMA,
            schema_name='homecierge_agent_turn',
            tools=tools if round_idx < max_tool_rounds else None,
            max_output_tokens=max_output_tokens,
        )
        usages.append(response['usage'])
        tool_calls = response.get('toolCalls') or []
        if tool_calls and round_idx < max_tool_rounds:
            input_items = list(input_items) + list(response.get('outputItems') or [])
            for call in tool_calls:
                result = execute_tool(call['name'], call['arguments'], prepared_context)
                tool_trace.append({'name': call['name'], 'ok': bool(result.get('ok'))})
                input_items.append({
                    'type': 'function_call_output',
                    'call_id': call['call_id'],
                    'output': json.dumps(result, ensure_ascii=False, allow_nan=False),
                })
            continue
        raw_parsed = response.get('parsed')
        break

    if raw_parsed is None and not legal_request:
        raise LLMBadResponseError('llm_tool_loop_exhausted', '도구 호출 한도 안에 최종 응답을 받지 못했습니다.')

    web_query = raw_parsed.get('externalQuery') if isinstance(raw_parsed, dict) else None
    law_as_of = law_version = law_current_date = law_current_version = None
    if legal_request:
        web_query, law_as_of, law_version, law_current_date, law_current_version = legal_search_query(
            legal_request, context,
        )
        # 원문 요청의 자체 법령 설명은 저장된 내부 근거로 검증할 수 없으므로 법령 문장만 제거한다.
        if (not isinstance(raw_parsed, dict) or raw_parsed.get('intent') == 'help'
                or not raw_parsed.get('citations') or not isinstance(raw_parsed.get('answer'), str)):
            raw_parsed = _EXTERNAL_ONLY_PLAN
        else:
            cleaned_internal = _strip_law_sentences(raw_parsed['answer'])
            if cleaned_internal:
                raw_parsed = {**raw_parsed, 'answer': cleaned_internal}
            else:
                raw_parsed = _EXTERNAL_ONLY_PLAN
    needs_web = isinstance(web_query, str) and bool(web_query.strip())
    passed, normalized, validation = validate_turn_output(raw_parsed, prepared_context, allow_external_only=needs_web)
    if (not passed and needs_web and raw_parsed.get('proposal') is None
            and all(reason.startswith('ungrounded_') for reason in validation['reasons'])):
        # 검증되지 않은 내부 수치는 전부 버리고, 따로 요청한 공개 정보만 출처와 함께 답한다.
        passed, normalized, validation = validate_turn_output(
            {**raw_parsed, 'answer': '저장된 분석에서는 해당 수치를 확인할 수 없습니다.', 'citations': []},
            prepared_context)
    if not passed and legal_request:
        passed, normalized, validation = validate_turn_output(_EXTERNAL_ONLY_PLAN, prepared_context, allow_external_only=True)
    if passed and needs_web:
        passages = []
        fallback = _NO_WEB_RESULT
        query = safe_public_web_query(web_query)
        privacy_target = query
        if privacy_target and legal_request and isinstance(law_version, dict) and isinstance(law_version.get('mst'), str):
            privacy_target = privacy_target.replace(f'lsiSeq {law_version["mst"]}', 'lsiSeq')
        if _NO_WEB.search(message):
            fallback = '저장된 분석 자료에서 이 질문의 답을 확인할 수 없습니다.'
        elif query is None or _PRIVATE_QUERY.search(privacy_target):
            fallback = '개인정보를 검색어에서 제외하기 위해, 확인할 공개 지역명이나 제도명을 알려 주세요.'
        else:
            try:
                search = provider.search_public_web(query)
                usages.append(search['usage'])
                passages = search['passages']
                tool_trace.append({'name': 'search_public_web', 'ok': True})
                if legal_request:
                    passages, fallback = verified_law_passages(
                        legal_request,
                        passages,
                        law_as_of,
                        law_version,
                        current_date=law_current_date,
                        current_version=law_current_version,
                    )
            except AgentLLMError:
                tool_trace.append({'name': 'search_public_web', 'ok': False})
                if legal_request:
                    passages, fallback = verified_law_passages(
                        legal_request,
                        [],
                        law_as_of,
                        law_version,
                        current_date=law_current_date,
                        current_version=law_current_version,
                        search_failed=True,
                    )
                else:
                    fallback = _WEB_UNAVAILABLE
        normalized['answer'], normalized['citations'] = _answer_with_web(
            normalized['answer'], normalized['citations'], passages, fallback)
    return {
        'intent': normalized['intent'],
        'proposal': normalized['proposal'],
        'answer': normalized['answer'],
        'citations': normalized['citations'],
        'toolCalls': tool_trace,
        'usage': merge_usage_records(usages),
        'validation': validation,
        'promptVersion': PROMPT_VERSION,
        'status': 'answered' if passed else 'rejected',
        'llmSourcePolicy': prepared_context['llmSourcePolicy'],
    }


# ── 채팅 홈(S-01) 총괄 에이전트 실행·근거 일치·안전 검증기 ─────────────────────────

if __package__:
    from .agent_chat_recommendations import (
        continues_recommendations, empty_recommendation_request, resolve_chat_recommendation_request,
        narrows_card_to_region, wants_recommendations,
    )
else:
    from agent_chat_recommendations import (
        continues_recommendations, empty_recommendation_request, resolve_chat_recommendation_request,
        narrows_card_to_region, wants_recommendations,
    )

_CHAT_UNCONFIRMED_EXEC_RE = re.compile(
    r'(?:'
    r'(?:맞춤\s*)?검색(?:을|이)\s*(?:이미\s*|바로\s*)?(?:실행했|완료했|마쳤|진행했)'
    r'|조건에\s*맞는\s*공고(?:를|가)\s*[0-9]+\s*건\s*(?:찾았|검색됐)'
    r')'
)

_CHAT_FALSE_ZERO_RE = re.compile(
    r'(?:정상\s*)?0\s*건(?:으로|이)\s*(?:확정|확인됐|없습니다)(?!\s*(?:라고|이라고)\s*확정하지)'
)

_EXPLICIT_PROVINCE_DISTRICT_RE = re.compile(
    r'(?:서울(?:특별시|시)?|부산(?:광역시|시)?|대구(?:광역시|시)?|인천(?:광역시|시)?|광주(?:광역시|시)?'
    r'|대전(?:광역시|시)?|울산(?:광역시|시)?|세종(?:특별자치시|시)?|경기(?:도)?|강원(?:특별자치도|도)?'
    r'|충(?:청)?[남북]도?|전(?:라)?[남북](?:특별자치도|도)?|경(?:상)?[남북]도?|제주(?:특별자치도|도)?)'
    r'\s+[가-힣]{1,6}(?:시|군|구)'
)


def _register_region_name(name, target_set):
    if not isinstance(name, str) or not name.strip():
        return
    clean = re.sub(r'\s+', ' ', name.strip())
    target_set.add(clean)
    tokens = clean.split(' ')
    if tokens:
        target_set.add(tokens[0])
        target_set.add(tokens[-1])
        if len(tokens) >= 2:
            target_set.add(' '.join(tokens[-2:]))


def _ingest_text_tokens_into_chat_grounding(text, grounded, catalog):
    """사용자 입력·최근 사용자 메시지에서 언급된 날짜·금액·면적·숫자·지역을 근거 집합에 추가한다."""
    if not isinstance(text, str) or not text.strip():
        return

    for m in re.finditer(r'(?<!\d)(\d{4})(?:-(\d{1,2})-(\d{1,2})|\.(\d{1,2})\.(\d{1,2})\.?|년\s*(\d{1,2})월\s*(\d{1,2})일)(?!\d)', text):
        y = int(m.group(1))
        mo = int(m.group(2) or m.group(4) or m.group(6))
        d = int(m.group(3) or m.group(5) or m.group(7))
        try:
            iso = date(y, mo, d).isoformat()
            grounded['dates'].add(iso)
            grounded['months'].add(iso[:7])
            grounded['monthDays'].add((mo, d))
        except ValueError:
            pass

    for m in re.finditer(r'(?<!\d)(\d{4})(?:-(\d{1,2})|\.(\d{1,2})|년\s*(\d{1,2})월)(?!\d)', text):
        y = int(m.group(1))
        mo = int(m.group(2) or m.group(3) or m.group(4))
        if 1 <= mo <= 12:
            grounded['months'].add(f'{y:04d}-{mo:02d}')

    for m in re.finditer(r'(\d+(?:,\d{3})*)\s*억\s*(\d+(?:,\d{3})*)\s*천\s*만?(?:\s*원)?', text):
        val = _to_decimal(m.group(1)) * _HUNDRED_MILLION + _to_decimal(m.group(2)) * _TEN_MILLION
        grounded['amountsWon'].add(val.normalize())
    for m in re.finditer(r'(\d+(?:,\d{3})*)\s*억\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*만(?:\s*원)?', text):
        val = _to_decimal(m.group(1)) * _HUNDRED_MILLION + _to_decimal(m.group(2)) * _TEN_THOUSAND
        grounded['amountsWon'].add(val.normalize())
    for m in re.finditer(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*억(?:\s*원)?', text):
        val = _to_decimal(m.group(1)) * _HUNDRED_MILLION
        grounded['amountsWon'].add(val.normalize())
    for m in re.finditer(r'(\d+(?:,\d{3})*)\s*천\s*만(?:\s*원)?', text):
        val = _to_decimal(m.group(1)) * _TEN_MILLION
        grounded['amountsWon'].add(val.normalize())
    for m in re.finditer(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*만\s*원', text):
        val = _to_decimal(m.group(1)) * _TEN_THOUSAND
        grounded['amountsWon'].add(val.normalize())
    for m in re.finditer(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*원', text):
        val = _to_decimal(m.group(1))
        if val is not None:
            grounded['amountsWon'].add(val.normalize())

    for m in re.finditer(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*[~–-]\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:㎡|m²|m2|제곱미터)', text):
        for grp in (m.group(1), m.group(2)):
            val = _to_decimal(grp)
            if val is not None:
                grounded['areasM2'].add(val.normalize())
    for m in re.finditer(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:㎡|m²|m2|제곱미터)', text):
        val = _to_decimal(m.group(1))
        if val is not None:
            grounded['areasM2'].add(val.normalize())

    for m in re.finditer(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*[~–-]\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*평', text):
        for grp in (m.group(1), m.group(2)):
            val = _to_decimal(grp)
            if val is not None:
                grounded['areasPyeong'].add(val.normalize())
    for m in re.finditer(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*평', text):
        val = _to_decimal(m.group(1))
        if val is not None:
            grounded['areasPyeong'].add(val.normalize())

    for m in re.finditer(r'(?<!\d)([0-9]{10})(?!\d)', text):
        grounded['identifiers'].add(m.group(1))

    for m in _EXPLICIT_PROVINCE_DISTRICT_RE.finditer(text):
        _register_region_name(m.group(0), grounded['regionNames'])

    for entry in catalog:
        name = entry.get('name')
        if not isinstance(name, str) or not name.strip():
            continue
        clean = re.sub(r'\s+', ' ', name.strip())
        tokens = clean.split(' ')
        leaf = tokens[-1]
        if clean in text or (len(leaf) >= 2 and leaf in text):
            _register_region_name(clean, grounded['regionNames'])


def _collect_chat_grounding_sets(message, context, search_proposal, profile_proposal, lookup_query, tool_results, intent):
    catalog = [
        item for item in (context.get('regions') or [])
        if isinstance(item, dict) and isinstance(item.get('code'), str)
    ]
    code_to_name = {item['code']: item.get('name') for item in catalog}

    grounded = {
        'dates': set(),
        'months': set(),
        'monthDays': set(),
        'amountsWon': set(),
        'areasM2': set(),
        'areasPyeong': set(),
        'percents': set(),
        'counts': set(),
        'identifiers': {'O-3', 'S-01', 'S-02'},
        'regionNames': set(),
    }

    if intent in ('help', 'pdf_guide', 'lookup'):
        grounded['counts'].add(10)

    def add_date(value):
        d = parse_iso_date(value)
        if d is not None:
            iso = d.isoformat()
            grounded['dates'].add(iso)
            grounded['months'].add(iso[:7])
            grounded['monthDays'].add((d.month, d.day))

    def add_month(value):
        if isinstance(value, str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}', value):
            grounded['months'].add(value)

    def add_amount(value):
        dec = _to_decimal(value)
        if dec is not None and dec >= 0:
            grounded['amountsWon'].add(dec.normalize())

    def add_area(value, unit='m2'):
        dec = _to_decimal(value)
        if dec is not None and dec >= 0:
            if unit == 'pyeong':
                grounded['areasPyeong'].add(dec.normalize())
            else:
                grounded['areasM2'].add(dec.normalize())

    def add_ident(value):
        if isinstance(value, str) and value.strip():
            grounded['identifiers'].add(value.strip())

    def add_region_code(code):
        if isinstance(code, str) and code.strip():
            add_ident(code)
            _register_region_name(code_to_name.get(code), grounded['regionNames'])

    # 1) 사용자 입력 및 최근 사용자 발화
    _ingest_text_tokens_into_chat_grounding(message, grounded, catalog)
    for item in context.get('recentMessages') or []:
        if isinstance(item, dict) and item.get('role') == 'user' and isinstance(item.get('content'), str):
            _ingest_text_tokens_into_chat_grounding(item['content'], grounded, catalog)

    # 2) 기준일·공유 프로필·공고 색인 요약
    add_date(context.get('asOf'))
    shared = context.get('sharedProfile') if isinstance(context.get('sharedProfile'), dict) else {}
    sc = shared.get('conditions') if isinstance(shared.get('conditions'), dict) else {}
    for code in sc.get('region_codes') or []:
        add_region_code(code)
    if sc.get('region_codes'):
        grounded['counts'].add(len(sc['region_codes']))
    add_amount(sc.get('sale_price_budget_max_won'))
    # 희망 평형(㎡형)의 숫자는 답변에서 '59㎡형'처럼 ㎡ 숫자로 검사된다. 이전 기준 공급면적 저장값도 언급될 수 있다.
    add_area(sc.get('exclusive_area_class_min'), 'm2')
    add_area(sc.get('exclusive_area_class_max'), 'm2')
    add_area(sc.get('supply_area_min_m2'), 'm2')
    add_area(sc.get('supply_area_max_m2'), 'm2')

    directory = context.get('directoryIndex') if isinstance(context.get('directoryIndex'), dict) else None
    if directory is not None:
        pw = directory.get('publicationWindow') if isinstance(directory.get('publicationWindow'), dict) else {}
        add_date(pw.get('start'))
        add_date(pw.get('end'))
        obs = directory.get('observedAt')
        if isinstance(obs, str) and len(obs) >= 10:
            add_date(obs[:10])
        notices = directory.get('notices') if isinstance(directory.get('notices'), list) else []
        grounded['counts'].add(len(notices))

    # 3) 도구 실행 결과
    for entry in tool_results or []:
        if not isinstance(entry, dict):
            continue
        res = entry.get('result') if isinstance(entry.get('result'), dict) else {}
        for r in res.get('resolvedRegions') or []:
            if isinstance(r, dict):
                add_region_code(r.get('code'))
                _register_region_name(r.get('name'), grounded['regionNames'])
        for amb in res.get('ambiguousRegions') or []:
            if isinstance(amb, dict):
                cands = amb.get('candidates') or []
                grounded['counts'].add(len(cands))
                for c in cands:
                    if isinstance(c, dict):
                        add_region_code(c.get('code'))
                        _register_region_name(c.get('name'), grounded['regionNames'])
        add_amount(res.get('parsedBudgetMaxWon'))
        pea = res.get('parsedExclusiveArea') if isinstance(res.get('parsedExclusiveArea'), dict) else None
        if pea:
            add_area(pea.get('min'), 'm2')
            add_area(pea.get('max'), 'm2')
        pmi = res.get('parsedMoveIn') if isinstance(res.get('parsedMoveIn'), dict) else None
        if pmi:
            add_month(pmi.get('start'))
            add_month(pmi.get('end'))
        # lookup_notices 결과
        counts = res.get('counts') if isinstance(res.get('counts'), dict) else None
        if counts:
            for k in ('matched', 'returned', 'sameTitleGroups'):
                if type(counts.get(k)) is int:
                    grounded['counts'].add(counts[k])
        pw = res.get('publicationWindow') if isinstance(res.get('publicationWindow'), dict) else None
        if pw:
            add_date(pw.get('start'))
            add_date(pw.get('end'))
        for n in res.get('notices') or []:
            if not isinstance(n, dict):
                continue
            for k in ('houseManageNo', 'noticeNo', 'edition', 'title'):
                add_ident(n.get(k))
            add_date(n.get('edition'))
            add_region_code(n.get('regionCode'))
            _register_region_name(n.get('regionName'), grounded['regionNames'])
            app = n.get('application') if isinstance(n.get('application'), dict) else None
            if app:
                add_date(app.get('start'))
                add_date(app.get('end'))
            for ck in ('modelCount', 'sameTitleCount'):
                if type(n.get(ck)) is int:
                    grounded['counts'].add(n[ck])

    # 4) 검증 통과한 제안 객체
    if isinstance(search_proposal, dict):
        codes = search_proposal.get('regionCodes') or []
        grounded['counts'].add(len(codes))
        for code in codes:
            add_region_code(code)
        add_amount(search_proposal.get('budgetMaxWon'))
        ea = search_proposal.get('exclusiveArea') if isinstance(search_proposal.get('exclusiveArea'), dict) else None
        if ea:
            add_area(ea.get('min'), 'm2')
            add_area(ea.get('max'), 'm2')
        mi = search_proposal.get('moveIn') if isinstance(search_proposal.get('moveIn'), dict) else None
        if mi:
            add_month(mi.get('start'))
            add_month(mi.get('end'))

    if isinstance(profile_proposal, dict) and isinstance(profile_proposal.get('patch'), dict):
        patch = profile_proposal['patch']
        codes = patch.get('region_codes') or []
        if codes:
            grounded['counts'].add(len(codes))
            for code in codes:
                add_region_code(code)
        add_amount(patch.get('sale_price_budget_max_won'))
        add_area(patch.get('exclusive_area_class_min'), 'm2')
        add_area(patch.get('exclusive_area_class_max'), 'm2')

    if isinstance(lookup_query, dict):
        add_ident(lookup_query.get('query'))

    return grounded


def _check_chat_answer_grounding(answer, grounded, catalog):
    """채팅 답변의 날짜·연월·금액·면적·건수·숫자·지역명이 모두 근거 집합과 일치하는지 검사한다."""
    remaining = answer
    checked = []
    ungrounded = []

    def consume(match):
        return ' ' * (match.end() - match.start())

    # 1) 날짜
    def check_full_date(match):
        y = int(match.group(1))
        mo = int(match.group(2) or match.group(4) or match.group(6))
        d = int(match.group(3) or match.group(5) or match.group(7))
        try:
            iso = date(y, mo, d).isoformat()
        except ValueError:
            ungrounded.append(('date', match.group(0)))
            return consume(match)
        checked.append(('date', iso))
        if iso not in grounded['dates']:
            ungrounded.append(('date', iso))
        return consume(match)

    remaining = re.sub(
        r'(?<!\d)(\d{4})(?:-(\d{1,2})-(\d{1,2})|\.(\d{1,2})\.(\d{1,2})\.?|년\s*(\d{1,2})월\s*(\d{1,2})일)(?!\d)',
        check_full_date,
        remaining,
    )

    # 2) 연-월
    def check_ym(match):
        y = int(match.group(1))
        mo = int(match.group(2) or match.group(3) or match.group(4))
        if not (1 <= mo <= 12):
            ungrounded.append(('month', match.group(0)))
            return consume(match)
        ym = f'{y:04d}-{mo:02d}'
        checked.append(('month', ym))
        if ym not in grounded['months']:
            ungrounded.append(('month', ym))
        return consume(match)

    remaining = re.sub(
        r'(?<!\d)(\d{4})(?:-(\d{1,2})|\.(\d{1,2})|년\s*(\d{1,2})월)(?!\d)',
        check_ym,
        remaining,
    )

    # 3) 월-일
    def check_md(match):
        mo, d = int(match.group(1)), int(match.group(2))
        checked.append(('month_day', f'{mo}-{d}'))
        if (mo, d) not in grounded['monthDays']:
            ungrounded.append(('month_day', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(?<!\d)(\d{1,2})월\s*(\d{1,2})일', check_md, remaining)

    # 4) 금액 (원 생략된 '7억', '7억 5천만' 포함)
    def verify_amount(won_dec, raw):
        norm = won_dec.normalize()
        checked.append(('amount', raw))
        if norm not in grounded['amountsWon']:
            ungrounded.append(('amount', raw))

    def check_eok_cheonman(match):
        verify_amount(_to_decimal(match.group(1)) * _HUNDRED_MILLION + _to_decimal(match.group(2)) * _TEN_MILLION, match.group(0))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*)\s*억\s*(\d+(?:,\d{3})*)\s*천\s*만?(?:\s*원)?', check_eok_cheonman, remaining)

    def check_eok_man(match):
        verify_amount(_to_decimal(match.group(1)) * _HUNDRED_MILLION + _to_decimal(match.group(2)) * _TEN_THOUSAND, match.group(0))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*)\s*억\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*만(?:\s*원)?', check_eok_man, remaining)

    def check_eok(match):
        verify_amount(_to_decimal(match.group(1)) * _HUNDRED_MILLION, match.group(0))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*억(?:\s*원)?', check_eok, remaining)

    def check_cheonman(match):
        verify_amount(_to_decimal(match.group(1)) * _TEN_MILLION, match.group(0))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*)\s*천\s*만(?:\s*원)?', check_cheonman, remaining)

    def check_man(match):
        verify_amount(_to_decimal(match.group(1)) * _TEN_THOUSAND, match.group(0))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*만\s*원', check_man, remaining)

    def check_won(match):
        verify_amount(_to_decimal(match.group(1)), match.group(0))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*원', check_won, remaining)

    # 5) 식별자(O-3, 공고번호, 공식 지역 코드 등)
    for ident in sorted(grounded['identifiers'], key=len, reverse=True):
        if re.search(r'\d', ident):
            ident_pattern = re.compile(r'(?<![0-9A-Za-z.,])' + re.escape(ident) + r'(?![0-9A-Za-z.,])')
            if ident_pattern.search(remaining):
                checked.append(('identifier', ident))
                remaining = ident_pattern.sub(consume, remaining)

    # 6) 면적 (㎡ / 평)
    def check_area_range(match):
        for grp in (match.group(1), match.group(2)):
            val = _to_decimal(grp)
            checked.append(('area', grp))
            if val is None or val.normalize() not in grounded['areasM2']:
                ungrounded.append(('area', grp))
        return consume(match)

    remaining = re.sub(
        r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*[~–-]\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:㎡|m²|m2|제곱미터)',
        check_area_range,
        remaining,
    )

    def check_area(match):
        val = _to_decimal(match.group(1))
        checked.append(('area', match.group(0)))
        if val is None or val.normalize() not in grounded['areasM2']:
            ungrounded.append(('area', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:㎡|m²|m2|제곱미터)', check_area, remaining)

    def check_pyeong_range(match):
        for grp in (match.group(1), match.group(2)):
            val = _to_decimal(grp)
            checked.append(('area', grp + '평'))
            if val is None or val.normalize() not in grounded['areasPyeong']:
                ungrounded.append(('area', grp + '평'))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*[~–-]\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*평', check_pyeong_range, remaining)

    def check_pyeong(match):
        val = _to_decimal(match.group(1))
        checked.append(('area', match.group(0)))
        if val is None or val.normalize() not in grounded['areasPyeong']:
            ungrounded.append(('area', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(\d+(?:,\d{3})*(?:\.\d+)?)\s*평', check_pyeong, remaining)

    # 7) 퍼센트
    def check_percent(match):
        val = _to_decimal(match.group(1))
        checked.append(('percent', match.group(0)))
        if val is None or val.normalize() not in grounded['percents']:
            ungrounded.append(('percent', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(?:±|\+\/-)?\s*(\d+(?:\.\d+)?)\s*(?:%|퍼센트)', check_percent, remaining)

    # 8) 건수 (건·개·곳·회차·자리)
    def check_count(match):
        val = int(match.group(1))
        checked.append(('count', match.group(0)))
        if val not in grounded['counts']:
            ungrounded.append(('count', match.group(0)))
        return consume(match)

    remaining = re.sub(r'(\d+)\s*(?:건|개|곳|회차|자리)', check_count, remaining)

    # 9) 소비되지 않은 나머지 단독 숫자
    all_numeric = (
        {Decimal(n).normalize() for n in grounded['counts']}
        | grounded['percents']
        | grounded['areasM2']
        | grounded['areasPyeong']
        | grounded['amountsWon']
    )
    for match in re.finditer(r'(?<![A-Za-z0-9_])(\d+(?:,\d{3})*(?:\.\d+)?)(?![A-Za-z0-9_])', remaining):
        raw = match.group(1)
        dec = _to_decimal(raw)
        checked.append(('number', raw))
        if dec is None or dec.normalize() not in all_numeric:
            ungrounded.append(('number', raw))

    # 10) 행정구역명 근거 일치 검증 (전체 명칭 먼저 소비한 뒤 카탈로그 구·군·시 명칭 점검)
    region_scan = answer
    for match in _EXPLICIT_PROVINCE_DISTRICT_RE.finditer(answer):
        phrase = re.sub(r'\s+', ' ', match.group(0).strip())
        checked.append(('region', phrase))
        if phrase not in grounded['regionNames']:
            ungrounded.append(('region', phrase))
        region_scan = region_scan.replace(match.group(0), ' ' * len(match.group(0)))

    catalog_full_names = sorted(
        {
            re.sub(r'\s+', ' ', item['name'].strip())
            for item in catalog
            if isinstance(item, dict) and isinstance(item.get('name'), str) and item['name'].strip()
        },
        key=len,
        reverse=True,
    )
    for full_name in catalog_full_names:
        if full_name in region_scan:
            checked.append(('region', full_name))
            if full_name not in grounded['regionNames']:
                ungrounded.append(('region', full_name))
            region_scan = region_scan.replace(full_name, ' ' * len(full_name))

    catalog_leaves = sorted(
        {
            full.split(' ')[-1]
            for full in catalog_full_names
            if len(full.split(' ')[-1]) >= 2 and full.split(' ')[-1][-1] in ('구', '군', '시')
        },
        key=len,
        reverse=True,
    )
    for leaf in catalog_leaves:
        leaf_pattern = re.compile(r'(?<![가-힣])' + re.escape(leaf) + r'(?![가-힣])')
        if leaf_pattern.search(region_scan):
            checked.append(('region', leaf))
            if leaf not in grounded['regionNames']:
                ungrounded.append(('region', leaf))
            region_scan = leaf_pattern.sub(' ' * len(leaf), region_scan)

    return checked, ungrounded


def _validate_chat_lookup_query(raw_lookup):
    if not isinstance(raw_lookup, dict) or set(raw_lookup.keys()) != {'query', 'mode'}:
        return None, ['invalid_lookup_query']
    mode = raw_lookup.get('mode')
    query = raw_lookup.get('query')
    if mode not in ('name', 'number') or not isinstance(query, str) or re.search(r'[\x00-\x1f\x7f]', query):
        return None, ['invalid_lookup_query']
    clean = query.strip()
    if not (1 <= len(clean) <= 120):
        return None, ['invalid_lookup_query']
    if mode == 'number' and not re.fullmatch(r'[0-9]{1,10}', clean):
        return None, ['invalid_lookup_query']
    return {'query': clean, 'mode': mode}, []


def validate_chat_turn_output(raw_output, message, context, tool_results=None):
    """채팅 홈 에이전트 출력을 검증한다. 실패 시 모든 답변·제안을 폐기하고 rejected를 반환한다(A-58)."""
    reasons = []
    forbidden_matches = []
    checked_numbers = []
    ungrounded_tokens = []
    empty_norm = {
        'intent': None,
        'answer': None,
        'citations': [],
        'searchProposal': None,
        'profileProposal': None,
        'lookupQuery': None,
        'recommendationConditions': None,
    }

    if not isinstance(raw_output, dict):
        return False, empty_norm, {
            'status': 'rejected',
            'reasons': ['invalid_output_structure'],
            'checkedNumbers': [],
            'ungroundedTokens': [],
            'forbiddenMatches': [],
        }

    intent = raw_output.get('intent')
    if not isinstance(intent, str) or intent not in CHAT_ALLOWED_INTENTS:
        reasons.append('invalid_intent')
        intent = None

    raw_recommendation = raw_output.get('recommendationRequest')
    if (isinstance(context.get('recommendationRegions'), list) and context.get('originalAction') == 'help'
            and raw_output.get('profileProposal') is None and (
                (intent in ('search_confirm', 'search_clarify') and
                 (wants_recommendations(message) or continues_recommendations(message, context.get('recentMessages') or [])))
                or (intent in ('help', 'lookup') and narrows_card_to_region(message, context)))):
        # 특정 지역으로 직전 카드를 좁히는 요청은 일반 도움말이나 공고명 조회로 처리하지 않는다.
        intent = 'recommendations'
        raw_output = {**raw_output, 'searchProposal': None, 'lookupQuery': None}
        raw_recommendation = empty_recommendation_request()

    answer = raw_output.get('answer')
    if intent == 'recommendations':
        answer_clean = ''
    elif (not isinstance(answer, str) or not answer.strip()
            or len(answer.strip()) > MAX_ANSWER_CHARS
            or re.search(r'[\x00-\x09\x0b-\x1f\x7f]', answer)):
        reasons.append('invalid_answer_text')
        answer_clean = ''
    else:
        answer_clean = answer.strip()

    raw_citations = raw_output.get('citations')
    citations = []
    if intent == 'recommendations':
        # 모델의 공고명·건수·판정을 전달할 수 없도록 추천에는 서버 안내만 사용한다.
        pass
    elif not isinstance(raw_citations, list) or len(raw_citations) > 20:
        reasons.append('invalid_citations')
    else:
        for item in raw_citations:
            if (not isinstance(item, dict)
                    or item.get('kind') not in CHAT_CITATION_KINDS
                    or not isinstance(item.get('reference'), str) or not item['reference'].strip() or len(item['reference']) > 120
                    or not isinstance(item.get('label'), str) or not item['label'].strip() or len(item['label']) > 120):
                reasons.append('invalid_citations')
                break
            citations.append({
                'kind': item['kind'],
                'reference': item['reference'].strip(),
                'label': item['label'].strip(),
            })

    regions_catalog = context.get('regions') if isinstance(context.get('regions'), list) else []
    shared_profile = context.get('sharedProfile') if isinstance(context.get('sharedProfile'), dict) else {}
    current_profile_conditions = shared_profile.get('conditions') if isinstance(shared_profile.get('conditions'), dict) else {}

    # 1) searchProposal 검증
    norm_search = None
    raw_search = raw_output.get('searchProposal')
    if intent == 'search_confirm':
        if raw_search is None:
            reasons.append('missing_search_proposal')
        else:
            norm_search, s_err = normalize_chat_search_proposal(raw_search, regions_catalog)
            reasons.extend(s_err)
    elif raw_search is not None:
        reasons.append('unexpected_search_proposal')

    # 2) profileProposal 검증
    norm_profile = None
    raw_profile = raw_output.get('profileProposal')
    if intent == 'profile_proposal':
        if raw_profile is None:
            reasons.append('missing_profile_proposal')
        else:
            norm_profile, p_err = normalize_chat_profile_proposal(raw_profile, regions_catalog, current_profile_conditions)
            reasons.extend(p_err)
    elif raw_profile is not None:
        if intent == 'search_confirm':
            norm_profile, p_err = normalize_chat_profile_proposal(raw_profile, regions_catalog, current_profile_conditions)
            reasons.extend(p_err)
        else:
            reasons.append('unexpected_profile_proposal')

    # 3) lookupQuery 검증
    norm_lookup = None
    raw_lookup = raw_output.get('lookupQuery')
    if raw_lookup is not None:
        if intent != 'lookup':
            reasons.append('unexpected_lookup_query')
        else:
            norm_lookup, l_err = _validate_chat_lookup_query(raw_lookup)
            reasons.extend(l_err)

    recommendation = None
    if intent == 'recommendations':
        recommendation, recommendation_answer, recommendation_errors = resolve_chat_recommendation_request(
            raw_recommendation, message, context,
        )
        reasons.extend(recommendation_errors)
        if recommendation_answer:
            answer_clean = recommendation_answer
        if recommendation is None:
            intent = 'search_clarify'
    elif raw_recommendation is not None:
        reasons.append('unexpected_recommendation_request')

    # 4) 금지 표현 및 확인 전 실행·불완전 수집 0건 단정 검증
    if answer_clean:
        for code, pattern in FORBIDDEN_RULES:
            match = pattern.search(answer_clean)
            if match:
                reasons.append(code)
                forbidden_matches.append({'code': code, 'text': match.group(0)})

        if intent in ('search_confirm', 'search_clarify', 'profile_proposal'):
            match = _CHAT_UNCONFIRMED_EXEC_RE.search(answer_clean)
            if match:
                reasons.append('forbidden_unconfirmed_search_execution')
                forbidden_matches.append({'code': 'forbidden_unconfirmed_search_execution', 'text': match.group(0)})

        directory = context.get('directoryIndex') if isinstance(context.get('directoryIndex'), dict) else None
        cov_status = (directory.get('coverage') or {}).get('status') if isinstance(directory, dict) and isinstance(directory.get('coverage'), dict) else None
        if cov_status and cov_status != 'complete':
            match = _CHAT_FALSE_ZERO_RE.search(answer_clean)
            if match:
                reasons.append('status_false_normal_zero')
                forbidden_matches.append({'code': 'status_false_normal_zero', 'text': match.group(0)})

    # 5) 숫자·금액·면적·날짜·건수·지역명 근거 일치 검증 (A-58)
    if answer_clean and intent != 'recommendations':
        grounded = _collect_chat_grounding_sets(
            message, context, norm_search, norm_profile, norm_lookup, tool_results, intent,
        )
        checked_numbers, ungrounded_tokens = _check_chat_answer_grounding(answer_clean, grounded, regions_catalog)
        if ungrounded_tokens:
            for cat in sorted({c for c, _ in ungrounded_tokens}):
                reasons.append('ungrounded_' + cat)

    dedup_reasons = list(dict.fromkeys(reasons))
    validation = {
        'status': 'passed' if not dedup_reasons else 'rejected',
        'reasons': dedup_reasons,
        'checkedNumbers': [{'kind': k, 'value': v} for k, v in checked_numbers],
        'ungroundedTokens': [{'kind': k, 'value': v} for k, v in ungrounded_tokens],
        'forbiddenMatches': forbidden_matches,
    }
    if dedup_reasons:
        return False, empty_norm, validation
    return True, {
        'intent': intent,
        'answer': answer_clean,
        'citations': citations,
        'searchProposal': norm_search,
        'profileProposal': norm_profile,
        'lookupQuery': norm_lookup,
        'recommendationConditions': recommendation,
    }, validation


def _prepare_chat_context(context):
    if not isinstance(context, dict):
        raise ValueError('context는 딕셔너리여야 합니다.')
    prepared = {
        'asOf': context.get('asOf'),
        'originalAction': context.get('originalAction', 'help'),
        'recentMessages': list(context.get('recentMessages') or [])[-10:],
        'sharedProfile': context.get('sharedProfile') if isinstance(context.get('sharedProfile'), dict) else {'revision': 0, 'conditions': {}},
        'regions': list(context.get('regions') or []),
        'directoryIndex': context.get('directoryIndex') if isinstance(context.get('directoryIndex'), dict) else None,
        'llmSourcePolicy': context.get('llmSourcePolicy') if isinstance(context.get('llmSourcePolicy'), dict) else {
            'allowedSources': [],
            'restrictedSources': [],
            'hasRestrictedSources': False,
            'newsExcluded': True,
        },
    }
    if isinstance(context.get('recommendationRegions'), list):
        prepared['recommendationRegions'] = context['recommendationRegions']
    # 방어적으로 네이버 뉴스 키는 절대 문맥에 남기지 않는다(Q-42).
    for forbidden_key in ('regionalNews', 'news', 'newsArticles', 'naverNews'):
        prepared.pop(forbidden_key, None)
    return prepared


def run_chat_turn(message, context, provider, *, max_tool_rounds=3, max_output_tokens=1200):
    """채팅 홈(S-01) 자유 대화 턴을 실행하고 검증 결과·제안·사용량을 반환한다."""
    if not _valid_message(message):
        raise ValueError('질문 메시지는 1~800자의 유효한 문자열이어야 합니다.')
    if type(max_tool_rounds) is not int or not 0 <= max_tool_rounds <= 6:
        raise ValueError('max_tool_rounds는 0~6 범위여야 합니다.')

    prepared_context = _prepare_chat_context(context)
    input_items = build_chat_user_input(message, prepared_context)
    tools = get_chat_tool_schemas()
    usages = []
    tool_trace = []
    tool_results = []
    raw_parsed = None

    for round_idx in range(max_tool_rounds + 1):
        response = provider.generate(
            instructions=CHAT_SYSTEM_PROMPT,
            input_items=input_items,
            response_schema=CHAT_TURN_OUTPUT_SCHEMA,
            schema_name='homecierge_chat_turn',
            tools=tools if round_idx < max_tool_rounds else None,
            max_output_tokens=max_output_tokens,
        )
        usages.append(response['usage'])
        tool_calls = response.get('toolCalls') or []
        if tool_calls and round_idx < max_tool_rounds:
            input_items = list(input_items) + list(response.get('outputItems') or [])
            for call in tool_calls:
                result = execute_chat_tool(call['name'], call['arguments'], prepared_context)
                tool_trace.append({'name': call['name'], 'ok': bool(result.get('ok'))})
                tool_results.append({'name': call['name'], 'result': result})
                input_items.append({
                    'type': 'function_call_output',
                    'call_id': call['call_id'],
                    'output': json.dumps(result, ensure_ascii=False, allow_nan=False),
                })
            continue
        raw_parsed = response.get('parsed')
        break

    if raw_parsed is None:
        raise LLMBadResponseError('llm_tool_loop_exhausted', '도구 호출 한도 안에 최종 응답을 받지 못했습니다.')

    passed, normalized, validation = validate_chat_turn_output(
        raw_parsed,
        message,
        prepared_context,
        tool_results=tool_results,
    )
    return {
        'intent': normalized['intent'],
        'answer': normalized['answer'],
        'citations': normalized['citations'],
        'searchProposal': normalized['searchProposal'],
        'profileProposal': normalized['profileProposal'],
        'lookupQuery': normalized['lookupQuery'],
        'recommendationConditions': normalized['recommendationConditions'],
        'toolCalls': tool_trace,
        'usage': merge_usage_records(usages),
        'validation': validation,
        'promptVersion': CHAT_PROMPT_VERSION,
        'status': 'answered' if passed else 'rejected',
        'llmSourcePolicy': prepared_context['llmSourcePolicy'],
    }
