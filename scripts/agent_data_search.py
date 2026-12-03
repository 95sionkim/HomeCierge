"""분석 대화의 분석 수집 자료 검색 도구(Q-67, search_analysis_data).

임베딩·벡터 DB 없이 이미 저장된 분석 자료에서 구조화 필터와 키워드로 질문 관련 조각을 찾는다.
- 검색 대상: 작업자 임대로 읽은 분석 수집 자료(read_agent_reply_search_data)와 이번 턴의 권한 필터 문맥.
- 권한: LLM 입력이 허용된 출처만 남긴다. 지역 뉴스·업로드는 어떤 경우에도 넣지 않는다.
- 비교 기준(같은 동·같은 평형)과 비교 결과는 바꾸지 않는다. 비교에 들지 않은 거래는 참고 거래로 표시한다.
"""
import re
import statistics
from decimal import Decimal, InvalidOperation

if __package__:
    from .agent_tools import ALWAYS_LLM_DENIED_SOURCES
else:
    from agent_tools import ALWAYS_LLM_DENIED_SOURCES

TOOL_NAME = 'search_analysis_data'
KINDS = ('notice', 'housing_type', 'complex_info', 'room', 'payment_schedule', 'trade')
PDF_SOURCE = 'applyhome_notice_pdf'
TRADE_SOURCES = ('apt_trade', 'apt_rights')
NOTICE_SOURCES = ('applyhome_apt', 'applyhome_remainder')
MAX_QUERY_CHARS = 200
MAX_ITEMS = 20
MAX_TRADE_ITEMS = 30
MAX_PRE_RETRIEVAL_ITEMS = 12
MAX_CORPUS_ROOMS = 2000
MAX_CORPUS_SCHEDULES = 600
MAX_CORPUS_TRADES = 10000
MAX_TEXT_CHARS = 400
MAX_SEARCHES_PER_TURN = 3

SEARCH_ANALYSIS_DATA_TOOL_SCHEMA = {
    'type': 'function',
    'name': TOOL_NAME,
    'description': (
        '이 분석이 외부 API·공식 공고문으로 수집한 자료 전체(공고 API 필드·일정·입주 예정월, 주택형별 공급면적·최고 분양가, '
        '공고문의 단지 정보·전체 호실 가격 구성·납부 일정, 수집한 전체 실거래 행)에서 질문과 관련된 조각을 찾습니다. '
        'DATA_JSON에 없거나 잘린 값이 필요할 때 호출하세요. 결과의 값과 쪽 번호만 근거로 쓰세요.'
    ),
    'strict': True,
    'parameters': {
        'type': 'object',
        'additionalProperties': False,
        'required': ['query', 'kinds', 'room', 'dateFrom', 'dateTo', 'minWon', 'maxWon', 'complexName', 'areaClass'],
        'properties': {
            'query': {'type': 'string', 'description': '찾을 내용의 핵심 낱말(200자 이내). 예: "105동 분양가", "전매제한", "2025년 3월 거래"'},
            'kinds': {'anyOf': [{'type': 'null'}, {'type': 'array', 'items': {'type': 'string', 'enum': list(KINDS)}}]},
            'room': {'type': ['string', 'null'], 'description': '동·호 필터. 예: "105동", "105동 1203호"'},
            'dateFrom': {'type': ['string', 'null'], 'description': 'YYYY-MM 또는 YYYY-MM-DD'},
            'dateTo': {'type': ['string', 'null'], 'description': 'YYYY-MM 또는 YYYY-MM-DD'},
            'minWon': {'type': ['string', 'null'], 'description': '원 단위 정수 문자열'},
            'maxWon': {'type': ['string', 'null'], 'description': '원 단위 정수 문자열'},
            'complexName': {'type': ['string', 'null'], 'description': '실거래 단지명 일부'},
            'areaClass': {'type': ['integer', 'null'], 'description': '전용면적 정수부(평형). 예: 84'},
        },
    },
}

NOTICE_FIELD_LABELS = {
    'HOUSE_NM': '주택명 공고명 단지명',
    'HSSPLY_ADRES': '공급 위치 주소',
    'RCRIT_PBLANC_DE': '모집공고일 공고일',
    'RCEPT_BGNDE': '청약 접수 시작일',
    'RCEPT_ENDDE': '청약 접수 종료일',
    'SUBSCRPT_RCEPT_BGNDE': '청약 접수 시작일',
    'SUBSCRPT_RCEPT_ENDDE': '청약 접수 종료일',
    'GNRL_RCEPT_BGNDE': '일반공급 접수 시작일',
    'SPSPLY_RCEPT_BGNDE': '특별공급 특공 접수 시작일',
    'MVN_PREARNGE_YM': '입주 예정월 입주예정 입주일 입주 시기',
}
_KIND_TEXT = {
    'notice': '청약 공고 일정',
    'housing_type': '주택형 타입 평형 공급면적 최고 분양가',
    'complex_info': '공고문 단지 정보',
    'room': '호실 분양가 가격 공급가 필수 옵션 소계 대지비 건축비',
    'payment_schedule': '납부 일정 계약금 중도금 잔금 분양 대금',
    'trade': '실거래 거래 매매 시세 건수',
}
_STAGE_LABELS = {'deposit': '계약금', 'interim': '중도금', 'balance': '잔금'}
_STOPWORDS = frozenset((
    '알려줘', '알려주세요', '알려', '얼마', '얼마야', '얼마예요', '몇', '몇건', '언제', '언제야', '어떻게', '어때',
    '있어', '있나요', '있어요', '뭐야', '무엇', '주세요', '줘', '이', '그', '저', '이번', '단지', '이단지', '아파트',
    '정보', '관련', '확인', '좀', '해줘', '대해', '대한', '보여줘', '찾아줘', '돼', '되나요', '되요', '기준', '정도',
    '예정', '근처', '주변', '있는지', '인근', '혹시', '지금', '현재',
))
_PARTICLE = re.compile(r'(?:에서|으로|이랑|하고|은|는|이|가|을|를|의|에|로|와|과|도|만|랑|야|요)$')
_TOKEN_SUFFIX = re.compile(r'(?:기간|일정|날짜|금액|얼마|시기|여부|내역|정보|조건)$')
_SYNONYMS = {'특공': '특별공급', '입주일': '입주', '입주시기': '입주', '분양가격': '분양가', '실거래가': '실거래',
             '세대수': '세대', '공급세대': '세대', '전매': '전매'}
_BUILDING = re.compile(r'(?<![0-9])([0-9]{2,4})\s*동')
_ROOM_NO = re.compile(r'(?<![0-9])([0-9]{3,5})\s*호')
_YEAR_MONTH = re.compile(r'(?<![0-9])(20[0-9]{2})\s*(?:년\s*([0-9]{1,2})\s*월|[-.]\s*([0-9]{1,2})(?![0-9]))')
_YEAR_ONLY = re.compile(r'(?<![0-9])(20[0-9]{2})\s*년(?!\s*[0-9]{1,2}\s*월)')
_AREA_CLASS = re.compile(r'(?<![0-9.])([0-9]{2,3})\s*(?:㎡|m²|m2|제곱미터)\s*형?')
_DATE_ARG = re.compile(r'\A(20[0-9]{2})-(0[1-9]|1[0-2])(?:-(0[1-9]|[12][0-9]|3[01]))?\Z')
_WON_ARG = re.compile(r'\A[0-9]{1,15}\Z')
_CONTROL = re.compile(r'[\x00-\x1f\x7f]')


def _text(value, limit=MAX_TEXT_CHARS):
    if not isinstance(value, str):
        return None
    cleaned = re.sub(r'\s+', ' ', value).strip()
    if not cleaned or _CONTROL.search(cleaned):
        return None
    return cleaned[:limit]


def _won(value):
    if isinstance(value, str) and _WON_ARG.fullmatch(value):
        return value
    if type(value) is int and 0 <= value < 10 ** 15:
        return str(value)
    return None


def _decimal_text(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{1,6}(?:\.[0-9]{1,6})?', value):
        return None
    return value


def _iso_date(value):
    if not isinstance(value, str):
        return None
    if re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
        return value
    if re.fullmatch(r'[0-9]{8}', value):
        return f'{value[:4]}-{value[4:6]}-{value[6:]}'
    return None


def _year_month(value):
    if isinstance(value, str) and re.fullmatch(r'[0-9]{6}', value):
        return f'{value[:4]}-{value[4:]}'
    if isinstance(value, str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}', value):
        return value
    return None


def _compact(value):
    return re.sub(r'\s+', '', value.lower()) if isinstance(value, str) else ''


def source_allowed(source, policy, *, pdf=False):
    """문맥 정책이 허용한 출처인지 확인한다. 뉴스·업로드는 늘 거부하고 공고문은 수집본에서만 쓴다."""
    if not isinstance(source, str) or not source or source in ALWAYS_LLM_DENIED_SOURCES:
        return False
    policy = policy if isinstance(policy, dict) else {}
    allowed = policy.get('allowedSources') if isinstance(policy.get('allowedSources'), list) else []
    if pdf and (source != PDF_SOURCE or policy.get('dataOrigin') != 'collected'):
        return False
    return source in allowed


def _trade_locator(record_id, source, page, position):
    if not all(isinstance(v, str) for v in (record_id, source)) or type(page) is not int or type(position) is not int:
        return None
    return (record_id, source, page, position)


def _comparison_trade_labels(comparison):
    """비교 결과의 인용 위치로 수집 거래가 비교 단지 관찰값인지, 어떤 이유로 제외됐는지 표시한다."""
    labels = {}
    for group in ('comparables', 'targetReferences'):
        for item in comparison.get(group) or []:
            if not isinstance(item, dict):
                continue
            name = _text(item.get('name'), 60) or '비교 단지'
            prefix = 'comparable' if group == 'comparables' else 'target_reference'
            for stat in (item.get('tradeStats') or {}).values():
                if not isinstance(stat, dict):
                    continue
                for obs in stat.get('observations') or []:
                    if isinstance(obs, dict):
                        key = _trade_locator(obs.get('recordId'), obs.get('source'), obs.get('page'), obs.get('position'))
                        if key:
                            labels[key] = f'{prefix}:{name}'
    for item in comparison.get('exclusions') or []:
        ref = item.get('reference') if isinstance(item, dict) else None
        if isinstance(ref, dict) and isinstance(item.get('reasonCode'), str):
            key = _trade_locator(ref.get('recordId'), ref.get('source'), ref.get('page'), ref.get('position'))
            if key and key not in labels:
                labels[key] = 'excluded:' + item['reasonCode']
    return labels


def _entry(kind, source, text, item, **meta):
    return {'kind': kind, 'source': source, 'text': _compact(_KIND_TEXT[kind] + ' ' + text), 'item': item, **meta}


def _room_entry(row, source):
    room = _text(row.get('room'), 60)
    if room is None:
        return None
    item = {'kind': 'room', 'room': room}
    for key in ('modelNo', 'houseType'):
        value = _text(row.get(key), 30)
        if value:
            item[key] = value
    item['status'] = 'confirmed' if row.get('status') == 'confirmed' else 'held'
    if item['status'] == 'held':
        reasons = [r for r in row.get('reasons') or [] if isinstance(r, str) and re.fullmatch(r'[a-z_]{1,60}', r)]
        item['reasons'] = reasons[:5]
    else:
        for key in ('salePriceWon', 'requiredOptionsWon', 'subtotalWon'):
            won = _won(row.get(key))
            if won:
                item[key] = won
    labels = []
    for key in ('salePriceItems', 'requiredOptionItems'):
        parts = []
        for part in row.get(key) or []:
            if not isinstance(part, dict) or not _won(part.get('won')) or item['status'] != 'confirmed':
                continue
            label = _text(part.get('label'), 40) or {'land': '대지비', 'building': '건축비'}.get(part.get('key'))
            entry = {'won': part['won']}
            if label:
                entry['label'] = label
                labels.append(label)
            parts.append(entry)
        if parts:
            item[key] = parts[:12]
    if type(row.get('page')) is int and 1 <= row['page'] <= 2000:
        item['page'] = row['page']
    buildings = [b for b in (row.get('buildings') or []) if _text(b, 20)]
    match = _BUILDING.search(room)
    if match and f'{match[1]}동' not in buildings:
        buildings.append(f'{match[1]}동')
    return _entry('room', source, ' '.join([room, item.get('houseType', '')] + labels), item,
                  building=[_compact(b) for b in buildings], room=_compact(room),
                  won=[int(item[k]) for k in ('salePriceWon', 'subtotalWon') if k in item][:1],
                  areaClass=_house_type_class(item.get('houseType')))


def _house_type_class(house_type):
    match = re.match(r'0*([0-9]{2,3})\.', house_type) if isinstance(house_type, str) else None
    return int(match[1]) if match else None


def _schedule_entry(row, source):
    room = _text(row.get('room'), 60)
    total = _won(row.get('totalWon'))
    if room is None or total is None:
        return None
    item = {'kind': 'payment_schedule', 'room': room, 'totalWon': total}
    for key in ('modelNo', 'houseType', 'item'):
        value = _text(row.get(key), 30)
        if value:
            item[key] = value
    if type(row.get('page')) is int and 1 <= row['page'] <= 2000:
        item['page'] = row['page']
    installments = []
    for inst in row.get('installments') or []:
        if not isinstance(inst, dict) or not _won(inst.get('won')):
            continue
        out = {'stage': _STAGE_LABELS.get(inst.get('stage'), _text(inst.get('stage'), 20) or '기타'), 'won': inst['won']}
        date = _iso_date(inst.get('date'))
        if date:
            out['date'] = date
        trigger = _text(inst.get('trigger'), 40)
        if trigger and not date:
            out['timing'] = trigger
        installments.append(out)
    item['installments'] = installments[:12]
    match = _BUILDING.search(room)
    return _entry('payment_schedule', source, ' '.join([room, item.get('houseType', '')]
                                                       + [i['stage'] for i in installments]), item,
                  building=[_compact(f'{match[1]}동')] if match else [], room=_compact(room),
                  won=[int(total)], dates=[i['date'] for i in installments if 'date' in i])


def _context_entries(prepared):
    """문맥(DATA_JSON) 자체도 검색한다. RPC를 읽지 못해도 이 범위는 찾을 수 있다."""
    entries = []
    comparison = prepared.get('comparison') if isinstance(prepared.get('comparison'), dict) else {}
    policy = prepared.get('llmSourcePolicy')
    for group in ('comparables', 'targetReferences'):
        for comp in comparison.get(group) or []:
            if not isinstance(comp, dict):
                continue
            for kind, stat in (comp.get('tradeStats') or {}).items():
                if not isinstance(stat, dict):
                    continue
                for obs in stat.get('observations') or []:
                    if not isinstance(obs, dict) or not source_allowed(obs.get('source'), policy) and not _synthetic_open(policy):
                        continue
                    row = {**obs, 'tradeKind': kind, 'aptNm': comp.get('name')}
                    entry = _trade_entry(row, obs.get('source') or 'apt_trade',
                                         f"{'comparable' if group == 'comparables' else 'target_reference'}:{comp.get('name')}")
                    if entry:
                        entries.append(entry)
    document = prepared.get('noticeDocument')
    if isinstance(document, dict):
        entries += _document_entries(document, PDF_SOURCE)
    return entries


def _synthetic_open(policy):
    return (isinstance(policy, dict) and policy.get('dataOrigin') == 'synthetic'
            and not policy.get('hasRestrictedSources') and not policy.get('allowedSources'))


def _document_entries(document, source):
    entries = []
    info = document.get('complexInfo') if isinstance(document.get('complexInfo'), dict) else None
    if info:
        page = info.get('page') if type(info.get('page')) is int and 1 <= info['page'] <= 2000 else None
        for field in info.get('fields') or []:
            label, value = (_text(field.get('label'), 80), _text(field.get('value'))) if isinstance(field, dict) else (None, None)
            if label and value:
                item = {'kind': 'complex_info', 'label': label, 'value': value, **({'page': page} if page else {})}
                entries.append(_entry('complex_info', source, f'{label} {value}', item, label=_compact(label)))
        for field in info.get('schedule') or []:
            label, value = (_text(field.get('label'), 80), _text(field.get('value'), 120)) if isinstance(field, dict) else (None, None)
            if label and value:
                item = {'kind': 'complex_info', 'label': label, 'value': value, **({'page': page} if page else {})}
                date = _iso_date(field.get('date'))
                if date:
                    item['date'] = date
                entries.append(_entry('complex_info', source, f'일정 {label} {value}', item, label=_compact(label),
                                      dates=[date] if date else []))
        inquiry = info.get('inquiry')
        if isinstance(inquiry, dict) and _text(inquiry.get('value'), 40):
            item = {'kind': 'complex_info', 'label': _text(inquiry.get('label'), 40) or '분양문의',
                    'value': _text(inquiry.get('value'), 40), **({'page': page} if page else {})}
            entries.append(_entry('complex_info', source, f"문의 연락처 {item['label']} {item['value']}", item))
    for row in (document.get('rooms') or [])[:MAX_CORPUS_ROOMS]:
        entry = _room_entry(row, source) if isinstance(row, dict) else None
        if entry:
            entries.append(entry)
    for row in (document.get('paymentSchedules') or [])[:MAX_CORPUS_SCHEDULES]:
        entry = _schedule_entry(row, source) if isinstance(row, dict) else None
        if entry:
            entries.append(entry)
    return entries


def _trade_entry(row, source, comparison_label):
    won = _won(row.get('won'))
    date = _iso_date(row.get('contractDate'))
    if won is None or date is None:
        return None
    item = {'kind': 'trade', 'contractDate': date, 'won': won}
    trade_kind = row.get('tradeKind')
    if trade_kind in ('sale', 'presale_right', 'occupancy_right'):
        item['tradeKind'] = trade_kind
    area = _decimal_text(row.get('exclusiveAreaM2'))
    if area:
        item['exclusiveAreaM2'] = area
    floor = row.get('floor')
    if isinstance(floor, str) and re.fullmatch(r'-?[0-9]{1,3}', floor):
        item['floor'] = int(floor)
    elif type(floor) is int:
        item['floor'] = floor
    for key, limit in (('aptNm', 60), ('aptDong', 20), ('umdNm', 30)):
        value = _text(row.get(key), limit)
        if value:
            item[key] = value
    if isinstance(row.get('buildYear'), str) and re.fullmatch(r'[0-9]{4}', row['buildYear']):
        item['buildYear'] = row['buildYear']
    cancelled = row.get('cancellation') not in (None, 'not_marked')
    if cancelled:
        item['cancelled'] = True
    item['comparison'] = comparison_label or 'not_in_comparison'
    area_class = int(Decimal(area)) if area else None
    return _entry('trade', source, ' '.join(str(item.get(k, '')) for k in ('aptNm', 'aptDong', 'umdNm', 'tradeKind')),
                  item, won=[int(won)], dates=[date], areaClass=area_class, complex=_compact(item.get('aptNm')),
                  cancelled=cancelled,
                  inComparison=item['comparison'].startswith(('comparable:', 'target_reference:')),
                  locator=_trade_locator(row.get('recordId'), source, row.get('page'), row.get('position')))


def build_corpus(prepared, search_data):
    """권한 필터 문맥과 분석 수집 자료를 검색 항목 목록으로 바꾼다. 미허용 출처는 여기서 모두 버린다."""
    prepared = prepared if isinstance(prepared, dict) else {}
    policy = prepared.get('llmSourcePolicy')
    comparison = prepared.get('comparison') if isinstance(prepared.get('comparison'), dict) else {}
    data = search_data if isinstance(search_data, dict) and search_data.get('status') == 'ok' else None
    entries = []
    coverage = {}
    if data is None:
        entries = _context_entries(prepared)
        return {'entries': entries, 'coverage': coverage, 'scope': 'context_only', 'truncated': []}
    truncated = []
    notice = data.get('notice')
    if isinstance(notice, dict) and notice.get('source') in NOTICE_SOURCES and source_allowed(notice['source'], policy):
        for name, raw in (notice.get('fields') or {}).items():
            label = NOTICE_FIELD_LABELS.get(name)
            value = _text(raw, 240)
            if not label or value is None:
                continue
            if name == 'MVN_PREARNGE_YM':
                value = _year_month(value) or value
            elif name not in ('HOUSE_NM', 'HSSPLY_ADRES'):
                value = _iso_date(value) or value
            item = {'kind': 'notice', 'label': label.split(' ')[0] if name != 'MVN_PREARNGE_YM' else '입주 예정월',
                    'value': value}
            entries.append(_entry('notice', notice['source'], f'{label} {value}', item,
                                  dates=[value] if _iso_date(value) else []))
    types = data.get('housingTypes')
    if (isinstance(types, dict) and isinstance(types.get('source'), str)
            and types['source'] in tuple(s + '_model' for s in NOTICE_SOURCES) and source_allowed(types['source'], policy)):
        for row in (types.get('items') or [])[:100]:
            if not isinstance(row, dict) or not _text(row.get('modelNo'), 10):
                continue
            item = {'kind': 'housing_type', 'modelNo': _text(row['modelNo'], 10)}
            house_type = _text(row.get('houseType'), 30)
            if house_type:
                item['houseType'] = house_type
            if row.get('status') != 'linked':
                item['status'] = 'held'
            area = _decimal_text(row.get('supplyAreaM2'))
            if area:
                item['supplyAreaM2'] = area
            top = _won(row.get('topAmountWon'))
            if top:
                item['topAmountWon'] = top
            entries.append(_entry('housing_type', types['source'], f"{house_type or ''} {item['modelNo']}", item,
                                  areaClass=_house_type_class(house_type), won=[int(top)] if top else []))
    document = data.get('noticeDocument')
    if isinstance(document, dict) and source_allowed(document.get('source'), policy, pdf=True):
        entries += _document_entries(document, PDF_SOURCE)
        for key in ('roomsTruncated', 'paymentSchedulesTruncated'):
            if document.get(key) is True:
                truncated.append(key.replace('Truncated', ''))
    else:
        # 공고문 자료는 문맥 noticeDocument와 같은 권한에서만 쓴다.
        if isinstance(prepared.get('noticeDocument'), dict):
            entries += _document_entries(prepared['noticeDocument'], PDF_SOURCE)
    trades = data.get('trades')
    labels = _comparison_trade_labels(comparison)
    seen = set()
    if isinstance(trades, dict):
        for col in trades.get('collections') or []:
            if (isinstance(col, dict) and col.get('source') in TRADE_SOURCES and source_allowed(col['source'], policy)
                    and _year_month(col.get('month'))):
                month = _year_month(col['month'])
                state = coverage.get(month)
                status = 'complete' if col.get('status') == 'complete' else 'partial'
                coverage[month] = 'partial' if 'partial' in (state, status) else status
        for row in (trades.get('rows') or [])[:MAX_CORPUS_TRADES]:
            if not isinstance(row, dict) or row.get('source') not in TRADE_SOURCES or not source_allowed(row['source'], policy):
                continue
            locator = _trade_locator(row.get('recordId'), row.get('source'), row.get('page'), row.get('position'))
            entry = _trade_entry(row, row['source'], labels.get(locator))
            if entry:
                seen.add(locator)
                entries.append(entry)
        if trades.get('truncated') is True:
            truncated.append('trades')
    # 수집 자료에 없는 비교 관찰값(과거 실행 등)은 문맥에서 보충한다.
    for entry in _context_entries({**prepared, 'noticeDocument': None}):
        if entry.get('locator') is None or entry['locator'] not in seen:
            entries.append(entry)
    return {'entries': entries, 'coverage': coverage, 'scope': 'analysis_data', 'truncated': truncated}


def _tokens(query):
    tokens = []
    for raw in re.split(r'[^0-9a-z가-힣]+', query.lower()):
        if not raw:
            continue
        word = raw
        for _ in range(2):
            stripped = _PARTICLE.sub('', word)
            if len(stripped) >= 2:
                word = stripped
        word = _SYNONYMS.get(word, word)
        trimmed = _TOKEN_SUFFIX.sub('', word)
        if len(trimmed) >= 2:
            word = trimmed
        if word in _STOPWORDS or len(word) < 2 or re.fullmatch(r'[0-9]+(?:동|호|년|월|건|㎡|형)?', word):
            continue
        if word not in tokens:
            tokens.append(word)
    return tokens[:12]


def _month_bounds(text, *, end):
    match = _DATE_ARG.fullmatch(text)
    if not match:
        return None
    if match[3]:
        return text
    return f'{match[1]}-{match[2]}-{"31" if end else "01"}'


def _validate(arguments):
    if not isinstance(arguments, dict):
        return None, 'invalid_arguments'
    query = arguments.get('query')
    if not isinstance(query, str) or len(query) > MAX_QUERY_CHARS or _CONTROL.search(query):
        return None, 'invalid_query'
    kinds = arguments.get('kinds')
    if kinds is not None and (not isinstance(kinds, list) or not kinds or any(k not in KINDS for k in kinds)):
        return None, 'invalid_kinds'
    out = {'query': query.strip(), 'kinds': set(kinds) if kinds else None}
    for key in ('room', 'complexName'):
        value = arguments.get(key)
        if value is not None and (not isinstance(value, str) or len(value) > 60 or _CONTROL.search(value)):
            return None, 'invalid_' + key
        out[key] = value.strip() if isinstance(value, str) and value.strip() else None
    for key, end in (('dateFrom', False), ('dateTo', True)):
        value = arguments.get(key)
        if value is None:
            out[key] = None
            continue
        bound = _month_bounds(value, end=end) if isinstance(value, str) else None
        if bound is None:
            return None, 'invalid_date'
        out[key] = bound
    for key in ('minWon', 'maxWon'):
        value = arguments.get(key)
        if value is not None and _won(value) is None:
            return None, 'invalid_amount'
        out[key] = int(value) if value is not None else None
    area = arguments.get('areaClass')
    if area is not None and (type(area) is not int or not 1 <= area <= 999):
        return None, 'invalid_area_class'
    out['areaClass'] = area
    # 질문에 쓴 동·호·연월·평형을 필터로도 읽는다. 명시 인자가 있으면 그 값을 쓴다.
    q = out['query']
    if out['room'] is None:
        parts = [f'{m[1]}동' for m in _BUILDING.finditer(q)][:1] + [f'{m[1]}호' for m in _ROOM_NO.finditer(q)][:1]
        out['room'] = ' '.join(parts) or None
    if out['dateFrom'] is None and out['dateTo'] is None:
        match = _YEAR_MONTH.search(q)
        if match and 1 <= int(match[2] or match[3]) <= 12:
            month = f'{match[1]}-{int(match[2] or match[3]):02d}'
            out['dateFrom'], out['dateTo'] = f'{month}-01', f'{month}-31'
        else:
            match = _YEAR_ONLY.search(q)
            if match:
                out['dateFrom'], out['dateTo'] = f'{match[1]}-01-01', f'{match[1]}-12-31'
    if out['areaClass'] is None:
        match = _AREA_CLASS.search(q)
        if match:
            out['areaClass'] = int(match[1])
    return out, None


def _room_filter_ok(entry, room_filter):
    if room_filter is None:
        return True
    if entry['kind'] not in ('room', 'payment_schedule'):
        return None  # 동·호 필터는 호실 자료에만 적용하고 다른 종류는 제외하지 않는다.
    wanted = _compact(room_filter)
    building = _BUILDING.search(room_filter)
    room_no = _ROOM_NO.search(room_filter)
    if building and _compact(f'{building[1]}동') not in entry.get('building', []):
        return False
    if room_no and not re.search(rf'(?<![0-9]){room_no[1]}호', entry.get('room', '')):
        return False
    if not building and not room_no:
        return wanted in entry.get('room', '')
    return True


def search(arguments, corpus):
    """구조화 필터와 키워드로 검색 항목을 고른다. 반환 값만 이번 턴의 근거로 쓴다."""
    args, error = _validate(arguments)
    if error:
        return {'ok': False, 'error': error}
    entries = corpus.get('entries') if isinstance(corpus, dict) else []
    tokens = _tokens(args['query'])
    has_filter = any(args[k] is not None for k in ('room', 'dateFrom', 'dateTo', 'minWon', 'maxWon', 'complexName',
                                                    'areaClass'))
    scored = []
    for order, entry in enumerate(entries):
        if args['kinds'] and entry['kind'] not in args['kinds']:
            continue
        room_ok = _room_filter_ok(entry, args['room'])
        if room_ok is False:
            continue
        filtered = room_ok is True and args['room'] is not None
        dates = entry.get('dates')
        if args['dateFrom'] or args['dateTo']:
            if not dates:
                if entry['kind'] in ('trade',):
                    continue
            else:
                if not any((args['dateFrom'] or '0000') <= d <= (args['dateTo'] or '9999') for d in dates):
                    continue
                filtered = True
        wons = entry.get('won')
        if args['minWon'] is not None or args['maxWon'] is not None:
            if not wons:
                continue
            if not any((args['minWon'] or 0) <= w <= (args['maxWon'] if args['maxWon'] is not None else 10 ** 16)
                       for w in wons):
                continue
            filtered = True
        if args['areaClass'] is not None and entry['kind'] in ('trade', 'housing_type', 'room'):
            if entry.get('areaClass') != args['areaClass']:
                continue
            filtered = True
        if args['complexName'] is not None:
            if entry['kind'] != 'trade' or _compact(args['complexName']) not in entry.get('complex', ''):
                continue
            filtered = True
        score = sum(2 for t in tokens if t in entry['text'])
        label = entry.get('label')
        if label:
            score += sum(1 for t in tokens if len(label) >= 2 and label in t)
        if score == 0 and not (filtered and (not tokens or has_filter)):
            continue
        scored.append((-score, order, entry))
    scored.sort(key=lambda x: (x[0], x[1]))
    matched = [entry for _, _, entry in scored]
    trades = [e for e in matched if e['kind'] == 'trade']
    others = [e for e in matched if e['kind'] != 'trade']
    items = [e['item'] for e in others[:MAX_ITEMS]] + [e['item'] for e in trades[:MAX_TRADE_ITEMS]]
    result = {
        'ok': True,
        'dataScope': corpus.get('scope', 'context_only') if isinstance(corpus, dict) else 'context_only',
        'matchCount': len(matched),
        'returned': len(items),
        'truncated': len(matched) > len(items),
        'items': items,
    }
    if trades:
        valid = [e for e in trades if not e.get('cancelled')]
        wons = sorted(e['won'][0] for e in valid)
        summary = {'count': len(trades), 'cancelledCount': len(trades) - len(valid),
                   'comparisonCount': sum(1 for e in trades if e.get('inComparison'))}
        if wons:
            summary.update(minWon=str(wons[0]), maxWon=str(wons[-1]),
                           medianWon=str(int(statistics.median(wons))) if len(wons) % 2 else None)
            if summary['medianWon'] is None:
                del summary['medianWon']
        months = sorted({e['dates'][0][:7] for e in trades})
        coverage = corpus.get('coverage') if isinstance(corpus, dict) else {}
        if args['dateFrom'] or args['dateTo']:
            months = sorted({m for m in coverage if (args['dateFrom'] or '0000')[:7] <= m <= (args['dateTo'] or '9999')[:7]}
                            | set(months))
        states = [coverage.get(m) for m in months]
        summary['coverage'] = ('complete' if states and all(s == 'complete' for s in states)
                               else 'partial' if any(s == 'partial' for s in states) else 'unknown')
        if 'trades' in (corpus.get('truncated') or []):
            summary['coverage'] = 'partial'
        result['tradeSummary'] = summary
    if corpus.get('truncated'):
        result['sourceTruncated'] = list(corpus['truncated'])
    return result


def pre_retrieve(message, corpus):
    """질문 원문으로 미리 찾은 조각. 일치하는 조각이 없으면 None을 돌려 모델 입력에 붙이지 않는다."""
    query = message[:MAX_QUERY_CHARS]
    result = search({'query': query, 'kinds': None, 'room': None, 'dateFrom': None, 'dateTo': None, 'minWon': None,
                     'maxWon': None, 'complexName': None, 'areaClass': None}, corpus)
    if not result.get('ok') or not result['items']:
        return None
    if len(result['items']) > MAX_PRE_RETRIEVAL_ITEMS:
        result['items'] = result['items'][:MAX_PRE_RETRIEVAL_ITEMS]
        result['returned'] = len(result['items'])
        result['truncated'] = True
    return result
