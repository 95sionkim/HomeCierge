"""공식 법령 원문 요청의 검색 범위와 판본·조문 인용을 검증한다."""
from datetime import date
import re
from urllib.parse import parse_qs, unquote, urlencode, urlsplit

if __package__:
    from .agent_web_sources import MAX_WEB_QUERY_CHARS, safe_web_citation_label, safe_web_citation_url
    from .collect_law_evidence import TITLE
else:
    from agent_web_sources import MAX_WEB_QUERY_CHARS, safe_web_citation_label, safe_web_citation_url
    from collect_law_evidence import TITLE


_TITLE = re.compile(r'주택\s*공급\s*(?:에\s*관한\s*)?규칙')
_ARTICLE = re.compile(r'제\s*([1-9][0-9]{0,3})\s*조(?:\s*의\s*([1-9][0-9]?))?')
_TITLE_REQUEST = re.compile(r'국가\s*법령\s*정보\s*센터|법령|원문|조문|조항|링크|출처|찾아|검색|정의|규정|기준|시행|판본|부칙|어디')
_TOPIC_LAW_REQUEST = re.compile(r'국가\s*법령\s*정보\s*센터|법령|원문|조문|조항|규정|규칙|정의|링크|출처|찾아|검색|어디|판본|부칙')

_HOUSING_TOPICS = (
    ('무주택세대구성원', re.compile(r'무주택\s*세대\s*구성원')),
)

_OTHER_LAW_SPECIFIC = re.compile(
    r'(?:'
    r'공공\s*주택\s*특별법(?:\s*시행(?:령|규칙))?'
    r'|민간\s*임대\s*주택\s*에\s*관한\s*특별법(?:\s*시행(?:령|규칙))?'
    r'|도시\s*및\s*주거\s*환경\s*정비법(?:\s*시행(?:령|규칙))?'
    r'|부동산\s*거래\s*신고\s*등에\s*관한\s*법률(?:\s*시행(?:령|규칙))?'
    r'|국토의\s*계획\s*및\s*이용에\s*관한\s*법률(?:\s*시행(?:령|규칙))?'
    r'|주택\s*임대차\s*보호법(?:\s*시행령)?'
    r'|공동\s*주택\s*관리법(?:\s*시행(?:령|규칙))?'
    r'|지방세\s*특례\s*제한법(?:\s*시행(?:령|규칙))?'
    r'|종합\s*부동산\s*세법(?:\s*시행(?:령|규칙))?'
    r'|양도\s*소득\s*세법(?:\s*시행(?:령|규칙))?'
    r'|(?:주택|건축|소득세|지방세|임대주택|도시개발|택지개발촉진)법(?:\s*시행(?:령|규칙))?'
    r'|(?<![가-힣])민법'
    r'|(?:[가-힣]{2,10}(?:특별법|법률|보호법|관리법|세법))(?:\s*시행(?:령|규칙))?'
    r')'
)
_OTHER_LAW_SECONDARY = re.compile(r'청약\s*규정|시행(?:령|규칙)')
_OTHER_LAW_SUBSCRIPTION = re.compile(r'청약\s*규정')
_OTHER_LAW_SUBSCRIPTION_REQUEST = re.compile(r'국가\s*법령\s*정보\s*센터|법령|원문|조문|조항|링크|출처|찾아|검색|확인|어디|알려')
_OTHER_LAW_OFFICIAL = re.compile(r'국가\s*법령\s*정보\s*센터|법령|원문|조문|조항|링크|출처|찾아|검색|판본|부칙')
_OTHER_LAW_GENERIC = re.compile(r'국가\s*법령\s*정보\s*센터|법령')
_OTHER_LAW_GENERIC_OFFICIAL = re.compile(r'국가\s*법령\s*정보\s*센터|원문|조문|조항|링크|출처|찾아|검색|정의')

_OTHER_LAW_TOPICS = (
    ('무주택세대구성원', re.compile(r'무주택\s*세대\s*구성원')),
    ('전매제한', re.compile(r'전매\s*제한')),
    ('거주의무', re.compile(r'거주\s*의무')),
    ('재당첨제한', re.compile(r'재당첨\s*제한')),
    ('공급질서', re.compile(r'공급\s*질서')),
    ('부정청약', re.compile(r'부정\s*청약')),
    ('분양가상한제', re.compile(r'분양가\s*상한제')),
    ('특별공급', re.compile(r'특별\s*공급')),
    ('일반공급', re.compile(r'일반\s*공급')),
    ('우선공급', re.compile(r'우선\s*공급')),
    ('투기과열지구', re.compile(r'투기\s*과열\s*지구')),
    ('조정대상지역', re.compile(r'조정\s*대상\s*지역')),
    ('입주자저축', re.compile(r'입주자\s*저축')),
    ('청약통장', re.compile(r'청약\s*통장')),
    ('분양전환', re.compile(r'분양\s*전환')),
    ('임대의무기간', re.compile(r'임대\s*의무\s*기간')),
    ('무순위', re.compile(r'무순위')),
    ('재공급', re.compile(r'재공급')),
    ('계약갱신', re.compile(r'계약\s*갱신')),
    ('취득세', re.compile(r'취득세')),
    ('양도소득세', re.compile(r'양도\s*소득세')),
    ('종합부동산세', re.compile(r'종합\s*부동산세')),
)

_NOTICE_BASIS = re.compile(
    r'(?:(?:입주자\s*)?모집\s*)?공고\s*(?:'
    r'(?:(?:발표|게시|공개)\s*)?(?:일|날짜|당시|시점)|'
    r'(?:가|이)\s*(?:나온|올라온|(?:발표|게시|공개)\s*된)\s*(?:날|일자|때|당시|시점)|'
    r'(?:를|을)\s*(?:낸|올린|(?:발표|게시|공개)\s*한)\s*(?:날|일자|때|당시|시점))|'
    r'당시\s*(?:시행|적용)'
)
_CURRENT_BASIS = re.compile(r'현재|현행|최신|오늘')
_DATE_BASIS = re.compile(
    r'(?<!\d)(\d{4})'
    r'(?:'
    r'(?:-(\d{1,2})-(\d{1,2})|\.\s*(\d{1,2})\.\s*(\d{1,2})\.?)(?:\s*(?:일\s*)?(?:에\s*)?(?:기준|시행|당시|적용)|\s*일)'
    r'|년\s*(\d{1,2})월\s*(\d{1,2})일\s*(?:에\s*)?(?:기준|시행|당시|적용|자)'
    r')(?!\d)'
)
_ANY_DATE = re.compile(
    r'(?<!\d)(\d{4})(?:-(\d{1,2})-(\d{1,2})|\.\s*(\d{1,2})\.\s*(\d{1,2})\.?|년\s*(\d{1,2})월\s*(\d{1,2})일)(?!\d)'
)

_OFFICIAL_HOSTS = frozenset({'law.go.kr', 'www.law.go.kr'})
_LAW_DETAIL = '/LSW/lsInfoP.do'
_LAW_DETAIL_PATHS = frozenset({'/LSW/lsInfoP.do', '/lsInfoP.do', '/LSW/lsInfoR.do', '/lsInfoR.do'})
_ALLOWED_LAW_PARAMS = frozenset({
    'lsiSeq', 'efYd', 'joNo', 'lsId', 'chrClsCd', 'urlMode', 'viewCls',
    'ancYnChk', 'nwJoYnInfo', 'efGubun', 'utm_source',
})
_OFFICIAL_RULE_BASE = '/법령/' + TITLE.replace(' ', '')
_OFFICIAL_RULE_ARTICLE = re.compile(
    r'^' + re.escape(_OFFICIAL_RULE_BASE)
    + r'/제([1-9][0-9]{0,3})조(?:의([1-9][0-9]?))?(?:\([^/()]{1,60}\))?$'
)
_KOREAN_PINNED_PATH = re.compile(
    r'^' + re.escape(_OFFICIAL_RULE_BASE)
    + r'/\(([0-9]{8}),([0-9]{1,10}),([0-9]{8})\)'
    + r'(?:/제([1-9][0-9]{0,3})조(?:의([1-9][0-9]?))?(?:\([^/()]{1,60}\))?)?$'
)
_OTHER_LAW_ARTICLE_SEGMENT = re.compile(r'^제([1-9][0-9]{0,3})조(?:의([1-9][0-9]?))?(?:\([^/()]{1,60}\))?$')
_MAX_LAW_PASSAGES = 4
_MAX_SNIPPET_CHARS = 400


def _date(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
        return None
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        return None


def _parse_date_match(match):
    year = int(match.group(1))
    month = int(match.group(2) or match.group(4) or match.group(6))
    day = int(match.group(3) or match.group(5) or match.group(7))
    try:
        return date(year, month, day).isoformat()
    except ValueError:
        return None


def _article_sort_key(article):
    return (int(article[0]), int(article[1] or 0))


def _article_label(article):
    number, branch = article
    return f'제{number}조' + (f'의{branch}' if branch else '')


def _article_key(article):
    if not article:
        return None
    number, branch = article
    return number.zfill(4) + (branch or '0').zfill(2)


def _parse_jono(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{6}', value):
        return None
    number = int(value[:4])
    branch = int(value[4:])
    if not 1 <= number <= 9999:
        return None
    return (str(number), str(branch) if branch else None)


def _parse_fragment_article(fragment):
    match = re.fullmatch(r'J([1-9][0-9]{0,3}):([0-9]{1,2})', fragment)
    if not match:
        return None
    branch = int(match.group(2))
    return (str(int(match.group(1))), str(branch) if branch else None)


def classify_official_law(message):
    """명시적 법령·조문 요청에서 공개 법령명·조항·주제어와 기준일 의도만 추출한다."""
    if not isinstance(message, str) or not message.strip():
        return None

    has_article = bool(_ARTICLE.search(message))
    has_title = bool(_TITLE.search(message))
    housing_topics = [topic for topic, pattern in _HOUSING_TOPICS if pattern.search(message)]
    specific_other = _OTHER_LAW_SPECIFIC.search(message)
    secondary_other = _OTHER_LAW_SECONDARY.search(message)

    kind = None
    title = None
    topics = []

    if has_title and (_TITLE_REQUEST.search(message) or has_article or housing_topics):
        kind = 'housing_supply_rule'
        title = TITLE
        topics = housing_topics
    elif housing_topics and not specific_other and (_TOPIC_LAW_REQUEST.search(message) or has_article):
        kind = 'housing_supply_rule'
        title = TITLE
        topics = housing_topics
    elif specific_other and (_OTHER_LAW_OFFICIAL.search(message) or has_article):
        kind = 'other_law'
        title = ' '.join(specific_other.group(0).split())
        topics = [topic for topic, pattern in _OTHER_LAW_TOPICS if pattern.search(message)][:3]
    elif secondary_other and (
            _OTHER_LAW_OFFICIAL.search(message)
            or has_article
            or (_OTHER_LAW_SUBSCRIPTION.search(message) and _OTHER_LAW_SUBSCRIPTION_REQUEST.search(message))
    ):
        kind = 'other_law'
        title = ' '.join(secondary_other.group(0).split())
        topics = [topic for topic, pattern in _OTHER_LAW_TOPICS if pattern.search(message)][:3]
    elif _OTHER_LAW_GENERIC.search(message) and (_OTHER_LAW_GENERIC_OFFICIAL.search(message) or has_article):
        kind = 'other_law'
        title = None
        topics = [topic for topic, pattern in _OTHER_LAW_TOPICS if pattern.search(message)][:3]
    else:
        return None

    articles = {match.groups() for match in _ARTICLE.finditer(message)}

    explicit_dates = set()
    invalid_date = False
    for match in _DATE_BASIS.finditer(message):
        parsed = _parse_date_match(match)
        if parsed is None:
            invalid_date = True
        else:
            explicit_dates.add(parsed)
    if not invalid_date:
        for match in _ANY_DATE.finditer(message):
            if _parse_date_match(match) is None:
                invalid_date = True
                break

    without_explicit = _DATE_BASIS.sub(' ', message)
    notice_basis = bool(_NOTICE_BASIS.search(without_explicit))
    current_basis = bool(_CURRENT_BASIS.search(without_explicit))

    if (invalid_date or len(explicit_dates) > 1 or (notice_basis and current_basis)
            or (explicit_dates and (notice_basis or current_basis))):
        basis = 'unverified'
        explicit_date = None
    elif len(explicit_dates) == 1:
        basis = 'explicit'
        explicit_date = next(iter(explicit_dates))
    elif notice_basis:
        basis = 'notice'
        explicit_date = None
    elif current_basis:
        basis = 'current'
        explicit_date = None
    else:
        basis = 'general'
        explicit_date = None

    return {
        'kind': kind,
        'title': title,
        'articles': articles,
        'basis': basis,
        'explicitDate': explicit_date,
        'topics': topics,
    }


def _valid_version(version, as_of):
    if not isinstance(version, dict) or not _date(as_of):
        return False
    mst = version.get('mst')
    effective = _date(version.get('effectiveOn'))
    if (version.get('title') != TITLE or version.get('asOf') != as_of
            or not isinstance(mst, str) or not re.fullmatch(r'[0-9]{1,20}', mst) or not mst.lstrip('0')
            or not effective or effective > as_of):
        return False
    law_id = version.get('lawId')
    if law_id is not None:
        if not isinstance(law_id, str) or not re.fullmatch(r'[0-9]{1,20}', law_id) or not law_id.lstrip('0'):
            return False
    promulgated = version.get('promulgatedOn')
    if promulgated is not None:
        parsed_promulgated = _date(promulgated)
        if not parsed_promulgated or parsed_promulgated > as_of:
            return False
    return True


def _canonical_pinned_url(version, article=None):
    effective = version['effectiveOn'].replace('-', '')
    params = {'lsiSeq': version['mst'], 'efYd': effective}
    article_key = _article_key(article)
    if article_key:
        params['joNo'] = article_key
    return 'https://www.law.go.kr' + _LAW_DETAIL + '?' + urlencode(params)


def legal_search_query(law, context):
    """저장된 검증 일자와 고정 공개 검색어만 사용한다."""
    basis = law['basis']
    kind = law.get('kind', 'housing_supply_rule')
    reference = context.get('lawBasis') if isinstance(context, dict) else None
    reference = reference if isinstance(reference, dict) else {}
    notice_date = _date(reference.get('noticeDate'))
    current_date = _date(reference.get('currentDate'))
    as_of = {
        'notice': notice_date,
        'current': current_date,
        'general': current_date,
        'explicit': law['explicitDate'],
    }.get(basis)

    versions = reference.get('versions')
    versions = versions if isinstance(versions, dict) else {}
    raw_version = versions.get(as_of) if (kind == 'housing_supply_rule' and as_of) else None
    version = raw_version if (as_of and _valid_version(raw_version, as_of)) else None
    raw_current_version = versions.get(current_date) if (kind == 'housing_supply_rule' and current_date) else None
    current_version = raw_current_version if (current_date and _valid_version(raw_current_version, current_date)) else None

    articles = [_article_label(article) for article in sorted(law['articles'], key=_article_sort_key)]
    if kind == 'housing_supply_rule':
        terms = ['site:law.go.kr', TITLE, *articles[:4], *law['topics'], '공식 조문 원문']
        if as_of:
            terms.extend((as_of, '시행 판본'))
            if version is not None:
                terms.extend(('lsiSeq', version['mst'], '시행일', version['effectiveOn']))
        elif basis in ('notice', 'explicit', 'unverified'):
            terms.append('시행일 연혁')
        elif basis == 'current':
            terms.append('현행')
    else:
        law_name = law.get('title') or '법령'
        terms = ['site:law.go.kr', law_name, *articles[:4], *law['topics'][:3], '공식 조문 원문']
        if as_of:
            terms.extend((as_of, '시행 판본'))
        elif basis in ('notice', 'explicit', 'unverified'):
            terms.append('시행일 연혁')
        elif basis == 'current':
            terms.append('현행')

    query = ' '.join(terms)
    while len(query) > MAX_WEB_QUERY_CHARS and len(terms) > 2:
        terms.pop()
        query = ' '.join(terms)
    return query, as_of, version, current_date, current_version


def _match_pinned_law_url(value, article, version):
    if not safe_web_citation_url(value):
        return None
    parts = urlsplit(value)
    if parts.hostname not in _OFFICIAL_HOSTS:
        return None
    effective = version['effectiveOn'].replace('-', '')
    params = parse_qs(parts.query, keep_blank_values=True)
    if any(len(values) != 1 for values in params.values()):
        return None

    frag_article = None
    if parts.fragment:
        frag_article = _parse_fragment_article(parts.fragment)
        if frag_article is None:
            return None
        if article is not None and frag_article != article:
            return None

    if parts.path in _LAW_DETAIL_PATHS:
        if not set(params) <= _ALLOWED_LAW_PARAMS:
            return None
        if params.get('lsiSeq') != [version['mst']] or params.get('efYd') != [effective]:
            return None
        if 'lsId' in params:
            ls_id = params['lsId'][0]
            if not re.fullmatch(r'[0-9]{1,20}', ls_id) or not ls_id.lstrip('0'):
                return None
            if version.get('lawId') is not None and int(ls_id) != int(version['lawId']):
                return None
        url_article = None
        if 'joNo' in params:
            url_article = _parse_jono(params['joNo'][0])
            if url_article is None:
                return None
            if article is not None and url_article != article:
                return None
            if frag_article is not None and frag_article != url_article:
                return None
        resolved = article or url_article or frag_article
        return _canonical_pinned_url(version, resolved), resolved

    promulgated_iso = version.get('promulgatedOn')
    if not promulgated_iso or set(params) - {'utm_source'}:
        return None
    promulgated = promulgated_iso.replace('-', '')
    unquoted_path = unquote(parts.path).rstrip('/')
    match = _KOREAN_PINNED_PATH.fullmatch(unquoted_path)
    if not match:
        return None
    first_date, prom_no, second_date, art_num, art_branch = match.groups()
    if not prom_no.lstrip('0'):
        return None
    if (first_date, second_date) not in ((effective, promulgated), (promulgated, effective)):
        return None
    path_article = (art_num, art_branch) if art_num else None
    if path_article is not None:
        if article is not None and path_article != article:
            return None
        if frag_article is not None and frag_article != path_article:
            return None
    resolved = article or path_article or frag_article
    return _canonical_pinned_url(version, resolved), resolved


def _pinned_law_url(value, article, version):
    matched = _match_pinned_law_url(value, article, version)
    return matched[0] if matched else None


def _official_article_url(value, articles):
    """판본이 지정되지 않은 공식 한글주소(/법령/주택공급에관한규칙[/제N조])를 검증한다."""
    if not safe_web_citation_url(value):
        return None
    parts = urlsplit(value)
    if parts.hostname not in _OFFICIAL_HOSTS:
        return None
    params = parse_qs(parts.query, keep_blank_values=True)
    if set(params) - {'utm_source'} or any(len(values) != 1 for values in params.values()):
        return None
    unquoted_path = unquote(parts.path).rstrip('/')
    if unquoted_path == _OFFICIAL_RULE_BASE:
        if parts.fragment:
            frag_article = _parse_fragment_article(parts.fragment)
            if frag_article is None or (articles and frag_article not in articles):
                return None
            return f'https://www.law.go.kr{_OFFICIAL_RULE_BASE}/{_article_label(frag_article)}', frag_article
        return 'https://www.law.go.kr' + _OFFICIAL_RULE_BASE, None
    match = _OFFICIAL_RULE_ARTICLE.fullmatch(unquoted_path)
    if not match:
        return None
    url_article = (match.group(1), match.group(2))
    if articles and url_article not in articles:
        return None
    if parts.fragment:
        frag_article = _parse_fragment_article(parts.fragment)
        if frag_article != url_article:
            return None
    return f'https://www.law.go.kr{_OFFICIAL_RULE_BASE}/{_article_label(url_article)}', url_article


def _official_unpinned_detail_url(value, articles):
    """판본 미고정 상태에서 비OC 공식 lsInfoP.do/lsInfoR.do 주소를 검증한다."""
    if not safe_web_citation_url(value):
        return None
    parts = urlsplit(value)
    if parts.hostname not in _OFFICIAL_HOSTS or parts.path not in _LAW_DETAIL_PATHS:
        return None
    params = parse_qs(parts.query, keep_blank_values=True)
    if not set(params) <= _ALLOWED_LAW_PARAMS or any(len(values) != 1 for values in params.values()):
        return None
    lsi_seq = params.get('lsiSeq', [None])[0]
    if lsi_seq is not None and (not isinstance(lsi_seq, str) or not re.fullmatch(r'[0-9]{1,20}', lsi_seq) or not lsi_seq.lstrip('0')):
        return None
    ls_id = params.get('lsId', [None])[0]
    if ls_id is not None and (not isinstance(ls_id, str) or not re.fullmatch(r'[0-9]{1,20}', ls_id) or not ls_id.lstrip('0')):
        return None
    if lsi_seq is None and ls_id is None:
        return None
    ef_yd = params.get('efYd', [None])[0]
    if ef_yd is not None:
        if not re.fullmatch(r'[0-9]{8}', ef_yd):
            return None
        try:
            date(int(ef_yd[:4]), int(ef_yd[4:6]), int(ef_yd[6:]))
        except ValueError:
            return None
    url_article = None
    if 'joNo' in params:
        url_article = _parse_jono(params['joNo'][0])
        if url_article is None:
            return None
        if articles and url_article not in articles:
            return None
    frag_article = None
    if parts.fragment:
        frag_article = _parse_fragment_article(parts.fragment)
        if frag_article is None:
            return None
        if articles and frag_article not in articles:
            return None
        if url_article is not None and frag_article != url_article:
            return None
    resolved = url_article or frag_article
    clean_params = {}
    if lsi_seq is not None:
        clean_params['lsiSeq'] = lsi_seq
    else:
        clean_params['lsId'] = ls_id
    if ef_yd is not None:
        clean_params['efYd'] = ef_yd
    if resolved is not None:
        clean_params['joNo'] = _article_key(resolved)
    return 'https://www.law.go.kr' + _LAW_DETAIL + '?' + urlencode(clean_params), resolved


def _official_other_law_url(value, articles):
    """타 법령 요청에 대해 비OC 공식 law.go.kr 경로만 인정한다."""
    if not safe_web_citation_url(value):
        return None
    parts = urlsplit(value)
    if parts.hostname not in _OFFICIAL_HOSTS:
        return None
    if parts.path in _LAW_DETAIL_PATHS:
        return _official_unpinned_detail_url(value, articles)
    params = parse_qs(parts.query, keep_blank_values=True)
    if set(params) - {'utm_source'} or any(len(values) != 1 for values in params.values()):
        return None
    unquoted_path = unquote(parts.path).rstrip('/')
    segments = [seg for seg in unquoted_path.split('/') if seg]
    if len(segments) < 2 or segments[0] != '법령':
        return None
    url_article = None
    last_match = _OTHER_LAW_ARTICLE_SEGMENT.fullmatch(segments[-1])
    if last_match:
        url_article = (last_match.group(1), last_match.group(2))
        if articles and url_article not in articles:
            return None
    frag_article = None
    if parts.fragment:
        frag_article = _parse_fragment_article(parts.fragment)
        if frag_article is None:
            return None
        if articles and frag_article not in articles:
            return None
        if url_article is not None and frag_article != url_article:
            return None
    resolved = url_article or frag_article
    clean_url = 'https://www.law.go.kr/' + '/'.join(seg.replace(' ', '%20') for seg in segments)
    if not safe_web_citation_url(clean_url):
        return None
    return clean_url, resolved


def _law_citation(url, article=None, *, title=TITLE, raw_label=None):
    host = (urlsplit(url).hostname or '').removeprefix('www.')
    if isinstance(raw_label, str) and raw_label.strip():
        safe_label = safe_web_citation_label(raw_label, url)
        if safe_label and safe_label != host:
            return {'reference': url, 'label': safe_label}
    name = title or '관련 법령'
    suffix = f' {_article_label(article)}' if article else ''
    return {'reference': url, 'label': f'{name}{suffix} · 법제처 국가법령정보센터'}


def _apply_leading_notice(items, notice, max_items=_MAX_LAW_PASSAGES):
    if not items or not notice:
        return items[:max_items]
    first = items[0]
    combined = f'{notice} {first["text"]}'
    if len(combined) <= _MAX_SNIPPET_CHARS:
        return [{'text': combined, 'citations': first['citations']}, *items[1:max_items]]
    return [{'text': notice, 'citations': first['citations']}, *items[:max_items - 1]]


def _select_verified_passages(passages, *, required, topics, require_all_topics, resolve_citation):
    """요청 조문·주제와 일치하는 주 문장과 동일 공식 URL의 후속 설명 문장을 최대 4건 선별한다."""
    parsed = []
    primary_matches = {}
    matched_sources = {}

    for index, passage in enumerate(passages):
        text = passage.get('text') if isinstance(passage, dict) else None
        if not isinstance(text, str) or not text.strip():
            continue
        clean_text = text.strip()
        article_mentions = {match.groups() for match in _ARTICLE.finditer(clean_text)}
        compact_text = ''.join(clean_text.split())
        citations = [c for c in (passage.get('citations') or []) if isinstance(c, dict)]
        parsed.append((index, clean_text, article_mentions, citations))

        if required:
            matched_articles = article_mentions & required
            articles_ok = bool(matched_articles)
            if len(matched_articles) == 1:
                candidates = [next(iter(matched_articles))]
            elif len(matched_articles) > 1:
                candidates = [*sorted(matched_articles, key=_article_sort_key), None]
            else:
                candidates = []
        else:
            articles_ok = True
            candidates = [next(iter(article_mentions))] if len(article_mentions) == 1 else [None]

        if require_all_topics:
            topics_ok = all(topic in compact_text for topic in topics)
        elif topics and not required:
            topics_ok = any(topic in compact_text for topic in topics)
        else:
            topics_ok = True

        if not (articles_ok and topics_ok):
            continue

        for citation in citations:
            resolved = resolve_citation(citation, candidates)
            if resolved is not None:
                canonical_url, resolved_article, cite_obj = resolved
                primary_matches[index] = (clean_text, cite_obj)
                matched_sources.setdefault(canonical_url, resolved_article)
                break

    if not primary_matches:
        return []

    selected = []
    for index, clean_text, article_mentions, citations in parsed:
        if index in primary_matches:
            text_out, cite_obj = primary_matches[index]
            selected.append({'text': text_out, 'citations': [cite_obj]})
        else:
            if required and article_mentions and not (article_mentions & required):
                continue
            for citation in citations:
                matched_cite = None
                for canonical_url, matched_article in matched_sources.items():
                    resolved = resolve_citation(citation, [matched_article] if matched_article else [None])
                    if resolved is not None and resolved[0] == canonical_url:
                        matched_cite = resolved[2]
                        break
                if matched_cite is not None:
                    selected.append({'text': clean_text, 'citations': [matched_cite]})
                    break
        if len(selected) == _MAX_LAW_PASSAGES:
            break
    return selected


def _collect_navigation(passages, matcher, *, title=TITLE, use_raw_label=False):
    navigation = {}
    for passage in passages:
        if not isinstance(passage, dict):
            continue
        for citation in passage.get('citations') or []:
            if not isinstance(citation, dict):
                continue
            matched = matcher(citation.get('reference'))
            if matched:
                url, article = matched
                navigation.setdefault(
                    url,
                    _law_citation(
                        url,
                        article,
                        title=title,
                        raw_label=citation.get('label') if use_raw_label else None,
                    ),
                )
    return list(navigation.values())[:3]


def _pinned_navigation_citations(version, required):
    if required:
        articles = sorted(required, key=_article_sort_key)[:3]
        return [_law_citation(_canonical_pinned_url(version, article), article) for article in articles]
    return [_law_citation(_canonical_pinned_url(version, None), None)]


def verified_law_passages(
    law,
    passages,
    as_of,
    version,
    *,
    current_date=None,
    current_version=None,
    search_failed=False,
):
    """공식 저장 판본과 웹 인용의 조문을 함께 확인한 문장만 남긴다."""
    kind = law.get('kind', 'housing_supply_rule')
    basis = law['basis']
    required = law['articles']
    topics = law['topics']
    as_of = _date(as_of)
    current_date = _date(current_date)

    # Case 4: 타 법령(주택법, 공공주택 특별법, 시행령, 시행규칙, 청약 규정 등)
    if kind == 'other_law':
        law_title = law.get('title')
        nav = [] if search_failed else _collect_navigation(
            passages,
            lambda ref: _official_other_law_url(ref, required),
            title=law_title,
            use_raw_label=True,
        )
        if basis in ('notice', 'explicit', 'unverified'):
            if not as_of:
                caveat = (
                    '선택한 공고의 공식 모집공고일을 확인하지 못했습니다.'
                    if basis == 'notice'
                    else '질문에 적용할 법령 기준일을 확인하지 못했습니다.'
                )
            else:
                caveat = (
                    f'기준일 {as_of} 시행 판본은 별도 저장·대조되지 않아 '
                    '국가법령정보센터 원문에서 당시 시행일과 부칙을 확인해 주세요.'
                )
            if search_failed:
                return [], caveat + ' 외부 검색에 연결하지 못했습니다.'
            if nav:
                text = caveat if as_of else (caveat + ' 국가법령정보센터의 원문 탐색 링크입니다.')
                return [{'text': text, 'citations': nav}], caveat
            return [], caveat

        # Case 4b: 타 법령 현행/일반 질문
        if search_failed:
            prefix = f'조회일 {as_of} 기준 ' if as_of else ''
            return [], prefix + '별도 저장 판본을 확인하지 못했으며 외부 검색에 연결하지 못했습니다.'

        def resolve_other(citation, candidates):
            ref = citation.get('reference')
            matched = _official_other_law_url(ref, required)
            if not matched:
                return None
            url, url_article = matched
            for cand_article in candidates:
                if url_article is not None and cand_article is not None and url_article != cand_article:
                    continue
                final_article = url_article or cand_article
                return url, final_article, _law_citation(
                    url, final_article, title=law_title, raw_label=citation.get('label'),
                )
            return None

        verified = _select_verified_passages(
            passages,
            required=required,
            topics=topics,
            require_all_topics=False,
            resolve_citation=resolve_other,
        )
        caveat = (
            f'조회일 {as_of} 기준 별도 저장 판본은 미확인이므로 국가법령정보센터 원문 검색 결과로 안내합니다.'
            if as_of
            else '별도 저장 판본은 미확인이므로 국가법령정보센터 원문 검색 결과로 안내합니다.'
        )
        if verified:
            return _apply_leading_notice(verified, caveat), caveat
        if nav:
            msg = caveat + ' 요청한 조문 내용을 확인하지 못해 국가법령정보센터 원문 링크만 안내합니다.'
            return [{'text': msg, 'citations': nav}], msg
        fallback = (
            (f'조회일 {as_of} 기준 ' if as_of else '')
            + '별도 저장 판본이 없고 국가법령정보센터 공식 출처에서 해당 내용을 확인하지 못했습니다.'
        )
        return [], fallback

    # 이하 housing_supply_rule (「주택공급에 관한 규칙」)
    version_pinned = bool(as_of and _valid_version(version, as_of))

    # Case 1: 판본 고정 확인됨
    if version_pinned:
        same_as_current = bool(
            (basis in ('current', 'general') and current_date and as_of == current_date)
            or (
                current_date
                and _valid_version(current_version, current_date)
                and int(version['mst']) == int(current_version['mst'])
                and version['effectiveOn'] == current_version['effectiveOn']
            )
        )

        if not search_failed:
            def resolve_pinned(citation, candidates):
                ref = citation.get('reference')
                for cand_article in candidates:
                    matched = _match_pinned_law_url(ref, cand_article, version)
                    if matched:
                        url, resolved_article = matched
                        return url, resolved_article, _law_citation(url, resolved_article)
                if same_as_current:
                    direct = _official_article_url(ref, required)
                    if direct:
                        _, direct_article = direct
                        for cand_article in candidates:
                            if direct_article is not None and cand_article is not None and direct_article != cand_article:
                                continue
                            resolved_article = cand_article or direct_article
                            url = _canonical_pinned_url(version, resolved_article)
                            return url, resolved_article, _law_citation(url, resolved_article)
                return None

            verified = _select_verified_passages(
                passages,
                required=required,
                topics=topics,
                require_all_topics=True,
                resolve_citation=resolve_pinned,
            )
            if verified:
                notice = f'기준일 {as_of}, 시행일 {version["effectiveOn"]}.'
                return _apply_leading_notice(verified, notice), notice

        pinned_nav = _pinned_navigation_citations(version, required)
        if search_failed:
            message = (
                f'기준일 {as_of}, 시행일 {version["effectiveOn"]} 판본은 확인했으나 '
                '외부 검색에 연결하지 못해 조문 본문을 확인하지 못했습니다. '
                '아래 국가법령정보센터 판본 원문 링크에서 직접 확인해 주세요.'
            )
        else:
            message = (
                f'기준일 {as_of}, 시행일 {version["effectiveOn"]} 판본은 확인했으나 '
                '검색한 공개 출처에서 해당 판본과 조문을 함께 확인하지 못했습니다. '
                '아래 국가법령정보센터 판본 원문 링크에서 직접 확인해 주세요.'
            )
        return [{'text': message, 'citations': pinned_nav}], message

    # Case 2: 판본 미확인 + 과거·특정일·모호 기준일 또는 기준일 자체 미확인
    if basis in ('notice', 'explicit', 'unverified') or not as_of:
        if not as_of:
            base_msg = (
                '선택한 공고의 공식 모집공고일을 확인하지 못했습니다.'
                if basis == 'notice'
                else '질문에 적용할 법령 기준일을 확인하지 못했습니다.'
            )
        else:
            base_msg = f'{as_of}에 시행된 공식 판본을 확인하지 못했습니다.'
        if search_failed:
            return [], base_msg + ' 외부 검색에 연결하지 못했습니다.'
        nav = _collect_navigation(passages, lambda ref: _official_article_url(ref, required))
        if nav:
            return [{'text': base_msg + ' 국가법령정보센터의 조문 탐색 링크입니다.', 'citations': nav}], base_msg
        return [], base_msg

    # Case 3: 판본 미확인 + 현행/일반 질문 + 조회일(as_of) 확인됨
    if search_failed:
        return [], f'{as_of}에 시행된 공식 판본(MST)을 확인하지 못했으며 외부 검색에 연결하지 못했습니다.'

    def resolve_unpinned_current(citation, candidates):
        ref = citation.get('reference')
        direct = _official_article_url(ref, required)
        if direct:
            url, direct_article = direct
            for cand_article in candidates:
                if direct_article is not None and cand_article is not None and direct_article != cand_article:
                    continue
                resolved_article = cand_article or direct_article
                return url, resolved_article, _law_citation(url, resolved_article)
        detail = _official_unpinned_detail_url(ref, required)
        if detail:
            url, detail_article = detail
            for cand_article in candidates:
                if detail_article is not None and cand_article is not None and detail_article != cand_article:
                    continue
                resolved_article = cand_article or detail_article
                if resolved_article is not None and detail_article is None:
                    sep = '&' if '?' in url else '?'
                    url = url + sep + urlencode({'joNo': _article_key(resolved_article)})
                return url, resolved_article, _law_citation(url, resolved_article)
        return None

    verified = _select_verified_passages(
        passages,
        required=required,
        topics=topics,
        require_all_topics=True,
        resolve_citation=resolve_unpinned_current,
    )
    caveat = f'조회일 {as_of} 기준 저장된 시행 판본(MST)은 미확인이므로 국가법령정보센터 현행 원문 검색 결과로 안내합니다.'
    if verified:
        return _apply_leading_notice(verified, caveat), caveat
    nav = _collect_navigation(passages, lambda ref: _official_article_url(ref, required))
    fallback = f'{as_of}에 시행된 공식 판본(MST)을 확인하지 못했고, 검색한 공개 출처에서 요청한 조문을 확인하지 못했습니다.'
    if nav:
        return [{'text': fallback + ' 국가법령정보센터의 조문 탐색 링크입니다.', 'citations': nav}], fallback
    return [], fallback
