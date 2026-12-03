"""채팅의 일회성 청약 추천 조건을 공식 지역 사전과 사용자 발화로 확인한다."""
import re
import unicodedata

if __package__:
    from .agent_tools import normalize_area_class_range, normalize_won_text
else:
    from agent_tools import normalize_area_class_range, normalize_won_text


REQUEST_KEYS = frozenset({'regionQueries', 'budgetMaxWon', 'exclusiveArea', 'applicationStatuses'})
EVIDENCE_KEYS = frozenset({'budgetEvidence', 'areaEvidence', 'statusEvidence'})
APP_STATUSES = ('open', 'upcoming')
CAPITAL_REGION_CODES = frozenset({'11', '28', '41'})
_CODE = re.compile(r'(?:[0-9]{2}|[0-9]{5}|[0-9]{10})')
_WON = re.compile(r'(?:0|[1-9][0-9]{0,19})')
_REGION_PARTICLE = r'(?:에서(?:는)?|에도|에는|이랑|이나|하고|부터|까지|이요|은|는|의|에|과|와|로|랑|만|도|요|쪽|권|일대)?'
_PROVINCE_ALIASES = {
    '11': ('서울', '서울시'),
    '12': ('전남광주통합', '전남광주통합시', '전남광주특별시', '전남광주'),
    '26': ('부산', '부산시'),
    '27': ('대구', '대구시'),
    '28': ('인천', '인천시'),
    '30': ('대전', '대전시'),
    '31': ('울산', '울산시'),
    '36': ('세종', '세종시'),
    '41': ('경기', '경기권'),
    '43': ('충북', '충북도'),
    '44': ('충남', '충남도'),
    '47': ('경북', '경북도'),
    '48': ('경남', '경남도'),
    '50': ('제주', '제주도'),
    '51': ('강원', '강원도'),
    '52': ('전북', '전북도', '전라북도'),
}
_INTEGER = r'(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)'
_NUMBER = rf'{_INTEGER}(?:\.[0-9]+)?'
_BUDGET = re.compile(
    rf'(?<![0-9.,+\-])(?:{_NUMBER}\s*억(?:\s*{_INTEGER}\s*천\s*만?)?(?:\s*{_NUMBER}\s*만)?(?:\s*원)?'
    rf'|{_INTEGER}\s*천\s*만(?:\s*원)?|{_NUMBER}\s*만\s*원|{_INTEGER}\s*원)'
)
_BARE_BUDGET = re.compile(
    r'(?:(?:최대\s*)?예산|분양가(?:\s*상한)?)(?:을|은|이|는|:)?\s*([0-9,]{5,})(?![0-9.,])'
)
_SINO_DIGITS = dict(zip('영일이삼사오육칠팔구', range(10)))
_SINO_DIGITS.update({'공': 0, '륙': 6})
_SINO_UNITS = {'십': 10, '백': 100, '천': 1000}
_KOREAN_NUMBERS = {'한': 1, '두': 2, '세': 3, '네': 4, '다섯': 5, '여섯': 6, '일곱': 7, '여덟': 8, '아홉': 9, '열': 10}
_KOREAN_NUMBER = r'(?:[영공일이삼사오육륙칠팔구십백천]+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)'
_AMOUNT_PART = rf'(?:{_INTEGER}(?:[십백천])?|{_KOREAN_NUMBER})'
_KOREAN_BUDGET = re.compile(
    rf'(?<![가-힣0-9.,+\-])(?:{_KOREAN_NUMBER}\s*억(?:\s*{_AMOUNT_PART}\s*만)?(?:\s*원)?'
    rf'|{_INTEGER}\s*억\s*{_KOREAN_NUMBER}\s*만(?:\s*원)?|{_KOREAN_NUMBER}\s*만\s*원)'
)
_MIXED_MONEY = re.compile(
    rf'(?:(?P<eok>{_AMOUNT_PART})\s*억)?\s*(?:(?P<man>{_AMOUNT_PART})\s*만)?'
    rf'\s*(?:(?P<won>{_AMOUNT_PART})\s*원|원)?'
)
_AREA_UNIT = r'(?:㎡(?:형)?|m²(?:형)?|m2(?:형)?|제곱(?:미터)?(?:형)?|형)'
_AREA = re.compile(
    rf'(?<![0-9.,+\-])([0-9]+(?:\.[0-9]+)?)\s*(?:{_AREA_UNIT}?\s*[~～–\-]\s*([0-9]+(?:\.[0-9]+)?)\s*)?{_AREA_UNIT}',
    re.I,
)
_PLAIN_AREA_RANGE = re.compile(r'(?<![0-9.])([1-9][0-9]{0,2})\s*(?:에서|부터|~|～)\s*([1-9][0-9]{0,2})(?![0-9.])')
_INVALID_AREA = re.compile(r'[0-9]+(?:\.[0-9]+)?\s*평(?:형)?|공급\s*면적')
_OMIT_AREA = re.compile(r'(?:평형|면적|크기)(?:은|는|이|가|을|를)?\s*(?:조건\s*)?(?:상관없|관계없|없이|빼(?:고|줘)|제외)')
_PROFILE_BUDGET = re.compile(r'(?:내|프로필(?:에\s*저장한)?|저장된|기본)\s*(?:분양가\s*)?예산')
_PROFILE_AREA = re.compile(r'(?:내|프로필(?:에\s*저장한)?|저장된|기본)\s*(?:희망\s*)?평형')
_OPEN = re.compile(r'진행\s*(?:중|되[고는]|하고|또는|및|이거나)|접수\s*중|(?:지금|현재|당장)\s*(?:접수|신청|넣을|넣기)|이미\s*(?:열렸|시작)')
_UPCOMING = re.compile(r'예정|예고|(?:앞으로|향후|추후)\s*(?:접수|신청|진행|넣을)|아직\s*(?:신청|접수|시작)\s*(?:전|안|못)')
_EXPLICIT_OPEN = re.compile(r'지금|현재|당장|오늘|열린')
_EXPLICIT_UPCOMING = re.compile(r'곧|앞으로|향후|추후|나중에|예고|예정|열리기\s*전|아직\s*(?:열리지|시작)')
_APPLY_PHRASE = re.compile(r'접수|신청|넣|시작|공고|회차|열[린릴리]')
_TIMED_APPLY = re.compile(r'(?:곧|지금|당장|추후|나중에).{0,12}(?:접수|신청|넣|시작|열[린릴리])')
_CLOSED = re.compile(r'(?:마감|종료)(?:된)?\s*(?:공고|건|것|포함|만)')
_LIST_TOPIC = re.compile(r'공고|분양|청약')
_LIST_ACTION = re.compile(r'찾|검색|정리|목록|보여|추천|조회|진행|예정|맞는|있(?:어|나|나요|을까)')
_FOLLOWUP = re.compile(r'^(?:그러면|그럼|그중|그\s*조건|거기에|거기서|아까)|(?:로|으로)\s*(?:바꿔|좁혀)|(?:만|도)\s*(?:다시\s*)?(?:보여|추가)')
_ONLY_REGION = re.compile(r'(?:그럼\s*|그러면\s*|그중(?:에서)?\s*)?(.+?)만\s*(?:다시\s*)?보여\s*(?:줘요?|주세요)[.!?]?')
_REPLACE_REGION = re.compile(r'\s*(?:은|는|을|를)?\s*(?:빼고|제외|말고)')
_PRIVATE_JUDGMENT = re.compile(
    r'(?:내가|제가|우리\s*가구|내\s*가점).{0,30}(?:자격|1순위|당첨|대출\s*한도)'
    r'|(?:사도|매수해도|계약해도|투자해도|청약해도)\s*(?:되|돼|좋|괜찮)|(?:집값|시세|가격).{0,12}(?:전망|오를까|내릴까)'
)


def wants_recommendations(message):
    if _PRIVATE_JUDGMENT.search(message):
        return False
    return bool((_LIST_TOPIC.search(message) and _LIST_ACTION.search(message))
                or ((_OPEN.search(message) or _UPCOMING.search(message)) and re.search(r'곳|회차', message)))


def continues_recommendations(message, recent_messages):
    if _PRIVATE_JUDGMENT.search(message):
        return False
    if not (_FOLLOWUP.search(message) or _BUDGET.search(message) or _KOREAN_BUDGET.search(message) or _AREA.search(message)
            or _OPEN.search(message) or _UPCOMING.search(message)
            or re.fullmatch(r'[가-힣]{2,10}(?:요)?[.!]?', message.strip())):
        return False
    recent_user = [entry for entry in recent_messages
                   if isinstance(entry, dict) and entry.get('role') == 'user' and isinstance(entry.get('content'), str)]
    return any(entry.get('hasRecommendation') or entry.get('recommendationConditions')
               or wants_recommendations(entry['content']) for entry in recent_user[-3:])


def empty_recommendation_request():
    return dict.fromkeys(REQUEST_KEYS | EVIDENCE_KEYS)


def _recommendation_history(message, context):
    """최근 카드 뒤에 사용자가 보충한 말과 해당 카드의 적용 조건을 함께 읽는다."""
    texts = [message]
    if wants_recommendations(message) and not _FOLLOWUP.search(message):
        return texts, {}
    for entry in reversed(context.get('recentMessages') or []):
        if not isinstance(entry, dict) or entry.get('role') != 'user' or not isinstance(entry.get('content'), str):
            continue
        previous = entry['content']
        if isinstance(entry.get('recommendationConditions'), dict):
            return texts, entry['recommendationConditions']
        if _PRIVATE_JUDGMENT.search(previous):
            break
        texts.append(previous)
        if wants_recommendations(previous):
            break
    return texts, {}


def narrows_card_to_region(message, context):
    match = _ONLY_REGION.fullmatch(message.strip())
    if not match or not _recommendation_history(message, context)[1]:
        return False
    _, names = _region_index(context.get('recommendationRegions'))
    return ' '.join(match[1].split()) in names or match[1].strip() == '수도권'


def _region_index(entries):
    by_code = {}
    names = {}
    for item in entries or []:
        if not isinstance(item, dict):
            continue
        code, name = item.get('code'), item.get('name')
        if isinstance(code, str) and _CODE.fullmatch(code) and isinstance(name, str) and name.strip():
            by_code[code] = ' '.join(unicodedata.normalize('NFC', name).split())
    for code, name in by_code.items():
        tokens = name.split()
        aliases = {code, name}
        if len(code) == 2:
            aliases.update(_PROVINCE_ALIASES.get(code, ()))
        elif len(tokens) >= 2:
            aliases.update(' '.join(tokens[i:]) for i in range(1, len(tokens)))
            aliases.update(' '.join((alias, *tokens[1:])) for alias in _PROVINCE_ALIASES.get(code[:2], ()))
            if len(tokens) == 4 and tokens[1].endswith('시') and tokens[2].endswith('구'):
                aliases.update({' '.join((tokens[1], tokens[3])), ' '.join((tokens[0], tokens[1], tokens[3]))})
                aliases.update(' '.join((alias, tokens[1], tokens[3])) for alias in _PROVINCE_ALIASES.get(code[:2], ()))
        elif code[:2] in by_code and by_code[code[:2]] == name:
            # 별도 중분류가 없는 세종은 광역 이름으로 검색하면 광역 코드가 선택된다.
            aliases.discard(name)
        for alias in aliases:
            names.setdefault(alias, set()).add(code)
    return by_code, names


def _region_mentions(text, names):
    text = unicodedata.normalize('NFC', text)
    compact = re.sub(r'\s+', '', text)
    spans = {}
    for name, codes in names.items():
        if name.replace(' ', '') not in compact:
            continue
        term = r'\s*'.join(re.escape(token) for token in name.split())
        pattern = rf'(?<![가-힣0-9A-Za-z]){term}(?={_REGION_PARTICLE}(?:[^가-힣0-9A-Za-z]|$))'
        for match in re.finditer(pattern, text):
            if name.isdigit() and not re.search(r'(?:지역|법정동|행정구역)\s*(?:코드)?\s*$', text[:match.start()]):
                continue
            spans.setdefault((match.start(), match.end()), set()).update(codes)
    consumed_until = -1
    selected = set()
    for (start, end), codes in sorted(spans.items(), key=lambda item: (item[0][0], -item[0][1])):
        if start < consumed_until:
            continue
        consumed_until = end
        if _REPLACE_REGION.match(text[end:]):
            continue
        if len(codes) != 1 and not (codes == CAPITAL_REGION_CODES and text[start:end] == '수도권'):
            return None, True
        selected.update(codes)
    return selected, bool(spans)


def _latest_regions(texts, names, requested):
    for text in texts:
        values, mentioned = _region_mentions(text, names)
        if mentioned and values is None:
            return None, True, 'ambiguous'
        # 사용자 문장에 그대로 있는 후보라도 공식 사전에 없으면 추정하지 않는다.
        compact_input = re.sub(r'\s+', '', text)
        if any(re.sub(r'\s+', '', name) in compact_input
               and not _region_query_known(name, names) for name in (requested or [])):
            return None, True, 'unknown'
        if mentioned:
            return values or None, True, ('resolved' if values else 'missing')
    return None, False, 'missing'


def _region_query_known(value, names):
    key = ' '.join(value.strip().split())
    clean = re.sub(_REGION_PARTICLE[:-1] + '$', '', key).strip()
    return key in names or clean in names


def _korean_number(value):
    compact = ''.join(value.replace(',', '').split())
    if compact.isascii() and compact.isdecimal():
        return int(compact)
    if compact in _KOREAN_NUMBERS:
        return _KOREAN_NUMBERS[compact]
    if len(compact) == 1 and compact in _SINO_DIGITS:
        return _SINO_DIGITS[compact]
    total, pending, previous_unit = 0, None, 10000
    for char in compact:
        if char in _SINO_DIGITS or char in '0123456789':
            if pending is not None:
                return None
            pending = _SINO_DIGITS[char] if char in _SINO_DIGITS else int(char)
        elif char in _SINO_UNITS and _SINO_UNITS[char] < previous_unit:
            previous_unit = _SINO_UNITS[char]
            total += (pending if pending is not None else 1) * previous_unit
            pending = None
        else:
            return None
    return total + (pending or 0)


def _normalize_amount(value):
    normalized = normalize_won_text(value)
    if normalized is not None:
        return normalized
    if not isinstance(value, str) or not value.strip():
        return None
    match = _MIXED_MONEY.fullmatch(value.strip())
    if not match or not any(match.groups()):
        return None
    total = 0
    for number, unit in zip(match.groups(), (100_000_000, 10_000, 1)):
        if number:
            part = _korean_number(number)
            if part is None:
                return None
            total += part * unit
    normalized = str(total)
    return normalized if _WON.fullmatch(normalized) else None


def _budget_from_text(text):
    if re.search(r'옵션(?:을|까지)?\s*(?:포함|합산)|(?:^|\s)-\s*\d+\s*(?:억|만|원)', text):
        return None, True
    matches = []
    end = -1
    for match in sorted([*_BUDGET.finditer(text), *_KOREAN_BUDGET.finditer(text)],
                        key=lambda match: (match.start(), -match.end())):
        if match.start() >= end:
            matches.append(match)
            end = match.end()
    if not matches:
        return None, False
    if any(re.match(r'\s*(?:대|이상|초과|부터|미만)', text[match.end():]) for match in matches):
        return None, True
    amounts = {_normalize_amount(match.group()) for match in matches}
    return next(iter(amounts)) if len(amounts) == 1 else None, True


def _area_from_text(text):
    if _OMIT_AREA.search(text):
        return None, True, True
    if _INVALID_AREA.search(text):
        return None, True, False
    matches = list(_AREA.finditer(text))
    if not matches:
        return None, False, True
    if len(matches) != 1 or re.match(r'\s*(?:이하|이내|이상|초과|미만|부터)', text[matches[0].end():]):
        return None, True, False
    low, high = matches[0].groups()
    area = normalize_area_class_range(low, high or low, allow_text=True)
    return area, True, area is not None


def _literal_evidence(span, text):
    if not span:
        return None
    needle = ' '.join(unicodedata.normalize('NFC', span).split())
    haystack = ' '.join(unicodedata.normalize('NFC', text).split())
    if needle in haystack:
        return needle
    return None


def _amount_from_evidence(span):
    amount, seen = _budget_from_text(span)
    if seen:
        return amount
    # 단위 생략 숫자는 같은 발화 조각 안에서 예산/분양가임이 확실할 때만 원 단위로 받는다.
    match = _BARE_BUDGET.search(span)
    return _normalize_amount(match.group(1)) if match else None


def _area_from_evidence(span):
    area, seen, valid = _area_from_text(span)
    if seen:
        return area if valid else None
    if not re.search(r'전용|평형', span):
        return None
    match = _PLAIN_AREA_RANGE.search(span)
    if match:
        return normalize_area_class_range(*match.groups(), allow_text=True)
    return None


def _latest_statuses(texts, request, default):
    for text in texts:
        if _CLOSED.search(text):
            return None
        statuses = [status for status, pattern in zip(APP_STATUSES, (_OPEN, _UPCOMING)) if pattern.search(text)]
        if statuses:
            return statuses
        evidence = _literal_evidence(request.get('statusEvidence'), text)
        if evidence:
            if not _APPLY_PHRASE.search(evidence):
                return None
            grounded = [status for status, pattern in zip(APP_STATUSES, (_EXPLICIT_OPEN, _EXPLICIT_UPCOMING))
                        if pattern.search(evidence)]
            if set(grounded) == set(request['applicationStatuses'] or ()):
                return grounded
            return None
        if _TIMED_APPLY.search(text):
            return None
    return [status for status in APP_STATUSES if status in default]


def _valid_request(request):
    if not isinstance(request, dict) or not REQUEST_KEYS <= set(request) <= REQUEST_KEYS | EVIDENCE_KEYS:
        return False
    regions, budget, area, statuses = (request[key] for key in (
        'regionQueries', 'budgetMaxWon', 'exclusiveArea', 'applicationStatuses',
    ))
    return (
        all(value is None or (isinstance(value, str) and 1 <= len(value.strip()) <= 120
                              and not re.search(r'[\x00-\x1f\x7f]', value))
            for value in (request.get(key) for key in EVIDENCE_KEYS))
        and (regions is None or (isinstance(regions, list) and len(regions) <= 50
                             and all(isinstance(value, str) and 1 <= len(value.strip()) <= 80 for value in regions)))
        and (budget is None or (isinstance(budget, str) and 1 <= len(budget.strip()) <= 80))
        and (area is None or (isinstance(area, dict) and set(area) == {'basis', 'min', 'max'}
                             and area['basis'] == 'exclusive_area_class'
                             and normalize_area_class_range(area['min'], area['max']) is not None))
        and (statuses is None or (isinstance(statuses, list) and 1 <= len(statuses) <= 2
                                  and all(status in APP_STATUSES for status in statuses)
                                  and len(statuses) == len(set(statuses))))
    )


def _recommendation_answer(codes, names, statuses):
    regions = [names[code] for code in codes[:3]]
    if len(codes) > 3:
        location = ', '.join(regions) + ' 등 선택한 지역'
    elif len(regions) == 1:
        location = regions[0]
    else:
        last = ord(regions[-2][-1])
        conjunction = '과' if 0xAC00 <= last <= 0xD7A3 and (last - 0xAC00) % 28 else '와'
        location = ', '.join(regions[:-1]) + conjunction + ' ' + regions[-1]
    status_text = {
        ('open', 'upcoming'): '접수 중·예정',
        ('open',): '접수 중',
        ('upcoming',): '접수 예정',
    }[tuple(statuses)]
    return f'{location}의 {status_text} 공고를 기준으로 확인합니다.'


def resolve_chat_recommendation_request(request, message, context, *, return_details=False):
    """모델 제안을 사용자 발화와 대조하고 명시값 → 대화 보충 → 승인 프로필 순으로 적용한다."""
    def finish(rec, answer, errors, *, region_status='missing', missing_fields=()):
        if return_details:
            return rec, answer, errors, {'regionStatus': region_status, 'missingFields': list(missing_fields)}
        return rec, answer, errors

    if not _valid_request(request):
        return finish(None, None, ['invalid_recommendation_request'], region_status='invalid')
    if _PRIVATE_JUDGMENT.search(message):
        return finish(None, None, ['forbidden_recommendation_scope'], region_status='invalid')
    by_code, names = _region_index(context.get('recommendationRegions'))
    if not by_code:
        return finish(None, '공식 지역 목록을 확인하지 못했습니다. 잠시 뒤 다시 요청해 주세요.', [], region_status='catalog_unavailable')
    if CAPITAL_REGION_CODES <= by_code.keys():
        names['수도권'] = CAPITAL_REGION_CODES
    texts, previous = _recommendation_history(message, context)
    profile = context.get('sharedProfile') if isinstance(context.get('sharedProfile'), dict) else {}
    stored = profile.get('conditions') if isinstance(profile.get('conditions'), dict) else {}

    codes, has_regions, region_status = _latest_regions(texts, names, request['regionQueries'])
    if not has_regions:
        saved_codes = previous.get('regionCodes', stored.get('region_codes'))
        if isinstance(saved_codes, list) and all(isinstance(code, str) and code in by_code for code in saved_codes):
            codes = set(saved_codes)
            if codes:
                region_status = 'resolved'

    saved_budget = previous.get('salePriceBudgetMaxWon', stored.get('sale_price_budget_max_won'))
    budget, has_budget = None, False
    for text in texts:
        budget, has_budget = _budget_from_text(text)
        if has_budget:
            break
        evidence = _literal_evidence(request.get('budgetEvidence') or request['budgetMaxWon'], text)
        if evidence:
            candidate = _normalize_amount(request['budgetMaxWon'])
            budget = candidate if candidate is not None and candidate == _amount_from_evidence(evidence) else None
            has_budget = True
            break
        if _BARE_BUDGET.search(text):
            has_budget = True
            break
        if _PROFILE_BUDGET.search(text):
            saved_budget = stored.get('sale_price_budget_max_won')
            break
    if not has_budget:
        if isinstance(saved_budget, str) and _WON.fullmatch(saved_budget):
            budget = saved_budget

    saved_area = normalize_area_class_range(stored.get('exclusive_area_class_min'), stored.get('exclusive_area_class_max'))
    default_area = previous.get('exclusiveArea', saved_area)
    area, has_area, valid_area = None, False, True
    for text in texts:
        area, has_area, valid_area = _area_from_text(text)
        if has_area:
            break
        evidence = _literal_evidence(request.get('areaEvidence'), text)
        if evidence:
            candidate = request['exclusiveArea']
            area = candidate if candidate is not None and candidate == _area_from_evidence(evidence) else None
            valid_area = area is not None
            has_area = True
            break
        if re.search(r'전용|평형', text) and _PLAIN_AREA_RANGE.search(text):
            has_area, valid_area = True, False
            break
        if _PROFILE_AREA.search(text):
            default_area = saved_area
            break
    if not has_area:
        area = default_area

    statuses = _latest_statuses(texts, request, previous.get('applicationStatuses', APP_STATUSES))
    missing = []
    missing_fields = []
    if not codes or len(codes) > 50:
        if codes and len(codes) > 50:
            region_status = 'too_many'
        missing.append('희망 지역을 시·도나 시·군·구, 읍·면·동 이름으로')
        missing_fields.append('region')
    if budget is None:
        missing.append('옵션을 제외한 분양가 예산 상한을')
        missing_fields.append('budget')
    if not valid_area:
        missing.append('희망 평형을 전용 ㎡형의 정수로')
        missing_fields.append('area')
    if not statuses:
        missing.append('접수 중과 접수 예정 중 원하는 상태를')
        missing_fields.append('status')
    if missing:
        return finish(None, '공고를 찾을 수 있도록 ' + ', '.join(missing) + ' 알려주세요.', [],
                      region_status=region_status, missing_fields=missing_fields)

    ordered_codes = sorted(codes)
    return finish({
        'regionCodes': ordered_codes,
        'salePriceBudgetMaxWon': budget,
        'exclusiveArea': area,
        'applicationStatuses': statuses,
    }, _recommendation_answer(ordered_codes, by_code, statuses), [], region_status='resolved')
