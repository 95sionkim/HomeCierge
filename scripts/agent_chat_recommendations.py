"""채팅의 일회성 청약 추천 조건을 공식 지역 사전과 사용자 발화로 확인한다."""
import re
import unicodedata

if __package__:
    from .agent_tools import normalize_area_class_range, normalize_won_text
else:
    from agent_tools import normalize_area_class_range, normalize_won_text


REQUEST_KEYS = frozenset({'regionQueries', 'budgetMaxWon', 'exclusiveArea', 'applicationStatuses'})
APP_STATUSES = ('open', 'upcoming')
_CODE = re.compile(r'(?:[0-9]{2}|[0-9]{5}|[0-9]{10})')
_WON = re.compile(r'(?:0|[1-9][0-9]{0,19})')
_REGION_PARTICLE = r'(?:에서(?:는)?|에도|에는|이랑|이나|하고|부터|까지|의|에|과|와|로|랑|만|도|요|쪽|권|일대)?'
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
_AREA_UNIT = r'(?:㎡(?:형)?|m²(?:형)?|m2(?:형)?|제곱미터(?:형)?|형)'
_AREA = re.compile(
    rf'(?<![0-9.,+\-])([0-9]+(?:\.[0-9]+)?)\s*(?:{_AREA_UNIT}?\s*[~～–\-]\s*([0-9]+(?:\.[0-9]+)?)\s*)?{_AREA_UNIT}',
    re.I,
)
_INVALID_AREA = re.compile(r'[0-9]+(?:\.[0-9]+)?\s*평(?:형)?|공급\s*면적')
_OMIT_AREA = re.compile(r'(?:평형|면적|크기)(?:은|는|이|가|을|를)?\s*(?:조건\s*)?(?:상관없|관계없|없이|빼(?:고|줘)|제외)')
_PROFILE_BUDGET = re.compile(r'(?:내|프로필(?:에\s*저장한)?|저장된|기본)\s*(?:분양가\s*)?예산')
_PROFILE_AREA = re.compile(r'(?:내|프로필(?:에\s*저장한)?|저장된|기본)\s*(?:희망\s*)?평형')
_OPEN = re.compile(r'진행\s*(?:중|되[고는]|하고|또는|및|이거나)|접수\s*중|현재\s*(?:접수|신청)(?:\s*가능)?')
_UPCOMING = re.compile(r'예정|예고|앞으로\s*(?:접수|진행)')
_CLOSED = re.compile(r'(?:마감|종료)(?:된)?\s*(?:공고|건|것|포함|만)')
_LIST_TOPIC = re.compile(r'공고|분양|청약')
_LIST_ACTION = re.compile(r'찾|검색|정리|목록|보여|추천|조회|진행|예정|맞는|있(?:어|나|나요|을까)')
_FOLLOWUP = re.compile(r'^(?:그러면|그럼|그중|그\s*조건|거기에|거기서|아까)|(?:로|으로)\s*(?:바꿔|좁혀)|(?:만|도)\s*(?:보여|추가)')
_REPLACE_REGION = re.compile(r'\s*(?:은|는|을|를)?\s*(?:빼고|제외|말고)')
_PRIVATE_JUDGMENT = re.compile(
    r'(?:내가|제가|우리\s*가구|내\s*가점).{0,30}(?:자격|1순위|당첨|대출\s*한도)'
    r'|(?:사도|매수해도|계약해도|투자해도)\s*(?:되|돼|좋|괜찮)|(?:집값|시세|가격).{0,12}(?:전망|오를까|내릴까)'
)


def wants_recommendations(message):
    return bool(_LIST_TOPIC.search(message) and _LIST_ACTION.search(message) and not _PRIVATE_JUDGMENT.search(message))


def continues_recommendations(message, recent_messages):
    if _PRIVATE_JUDGMENT.search(message):
        return False
    if not (_FOLLOWUP.search(message) or _BUDGET.search(message) or _AREA.search(message)
            or _OPEN.search(message) or _UPCOMING.search(message)
            or re.fullmatch(r'[가-힣]{2,10}(?:요)?[.!]?', message.strip())):
        return False
    recent_user = [entry['content'] for entry in recent_messages
                   if isinstance(entry, dict) and entry.get('role') == 'user' and isinstance(entry.get('content'), str)]
    return any(wants_recommendations(previous) for previous in recent_user[-3:])


def empty_recommendation_request():
    return dict.fromkeys(REQUEST_KEYS)


def _user_messages(message, context):
    yield message
    if wants_recommendations(message) and not _FOLLOWUP.search(message):
        return
    for entry in reversed(context.get('recentMessages') or []):
        if not isinstance(entry, dict) or entry.get('role') != 'user' or not isinstance(entry.get('content'), str):
            continue
        previous = entry['content']
        if _PRIVATE_JUDGMENT.search(previous):
            return
        yield previous
        if wants_recommendations(previous):
            return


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
        if len(codes) != 1:
            return None, True
        selected.update(codes)
    return selected, bool(spans)


def _latest_regions(texts, names, requested):
    for text in texts:
        values, mentioned = _region_mentions(text, names)
        # 사용자 문장에 그대로 있는 후보라도 공식 사전에 없으면 추정하지 않는다.
        compact_input = re.sub(r'\s+', '', text)
        if any(re.sub(r'\s+', '', name) in compact_input
               and ' '.join(name.split()) not in names for name in (requested or [])):
            return None, True
        if mentioned:
            return values or None, True
    return None, False


def _budget_from_text(text):
    if re.search(r'옵션(?:을|까지)?\s*(?:포함|합산)|(?:^|\s)-\s*\d+\s*(?:억|만|원)', text):
        return None, True
    matches = list(_BUDGET.finditer(text))
    if not matches:
        return None, False
    if any(re.match(r'\s*(?:대|이상|초과|부터|미만)', text[match.end():]) for match in matches):
        return None, True
    amounts = {normalize_won_text(match.group()) for match in matches}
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


def _latest_statuses(texts):
    for text in texts:
        if _CLOSED.search(text):
            return None
        statuses = [status for status, pattern in zip(APP_STATUSES, (_OPEN, _UPCOMING)) if pattern.search(text)]
        if statuses:
            return statuses
    return list(APP_STATUSES)


def _valid_request(request):
    if not isinstance(request, dict) or set(request) != REQUEST_KEYS:
        return False
    regions, budget, area, statuses = (request[key] for key in (
        'regionQueries', 'budgetMaxWon', 'exclusiveArea', 'applicationStatuses',
    ))
    return (
        (regions is None or (isinstance(regions, list) and len(regions) <= 50
                             and all(isinstance(value, str) and 1 <= len(value.strip()) <= 80 for value in regions)))
        and (budget is None or (isinstance(budget, str) and 1 <= len(budget.strip()) <= 80))
        and (area is None or (isinstance(area, dict) and set(area) == {'basis', 'min', 'max'}
                             and area['basis'] == 'exclusive_area_class'
                             and normalize_area_class_range(area['min'], area['max']) is not None))
        and (statuses is None or (isinstance(statuses, list) and 1 <= len(statuses) <= 2
                                  and all(status in APP_STATUSES for status in statuses)
                                  and len(statuses) == len(set(statuses))))
    )


def resolve_chat_recommendation_request(request, message, context):
    """모델 제안을 사용자 발화와 대조하고 명시값 → 대화 보충 → 승인 프로필 순으로 적용한다."""
    if not _valid_request(request):
        return None, None, ['invalid_recommendation_request']
    if _PRIVATE_JUDGMENT.search(message):
        return None, None, ['forbidden_recommendation_scope']
    by_code, names = _region_index(context.get('recommendationRegions'))
    if not by_code:
        return None, '공식 지역 목록을 확인하지 못했습니다. 잠시 뒤 다시 요청해 주세요.', []
    texts = list(_user_messages(message, context))
    profile = context.get('sharedProfile') if isinstance(context.get('sharedProfile'), dict) else {}
    stored = profile.get('conditions') if isinstance(profile.get('conditions'), dict) else {}

    codes, has_regions = _latest_regions(texts, names, request['regionQueries'])
    if not has_regions:
        saved_codes = stored.get('region_codes')
        if isinstance(saved_codes, list) and all(isinstance(code, str) and code in by_code for code in saved_codes):
            codes = set(saved_codes)

    budget, has_budget = None, False
    for text in texts:
        budget, has_budget = _budget_from_text(text)
        if has_budget or _PROFILE_BUDGET.search(text):
            break
    if not has_budget:
        saved_budget = stored.get('sale_price_budget_max_won')
        if isinstance(saved_budget, str) and _WON.fullmatch(saved_budget):
            budget = saved_budget

    area, has_area, valid_area = None, False, True
    for text in texts:
        area, has_area, valid_area = _area_from_text(text)
        if has_area or _PROFILE_AREA.search(text):
            break
    if not has_area:
        area = normalize_area_class_range(stored.get('exclusive_area_class_min'), stored.get('exclusive_area_class_max'))

    statuses = _latest_statuses(texts)
    missing = []
    if not codes or len(codes) > 50:
        missing.append('희망 지역을 시·도나 시·군·구, 읍·면·동 이름으로')
    if budget is None:
        missing.append('옵션을 제외한 분양가 예산 상한을')
    if not valid_area:
        missing.append('희망 평형을 전용 ㎡형의 정수로')
    if not statuses:
        missing.append('접수 중과 접수 예정 중 원하는 상태를')
    if missing:
        return None, '공고를 찾을 수 있도록 ' + ', '.join(missing) + ' 알려주세요.', []

    return {
        'regionCodes': sorted(codes),
        'salePriceBudgetMaxWon': budget,
        'exclusiveArea': area,
        'applicationStatuses': statuses,
    }, '요청하신 조건으로 청약 공고를 보여드립니다.', []
