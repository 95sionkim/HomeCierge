"""공개 웹 근거의 URL·인용 위치·검색 출처를 교차 확인한다."""
import re
import unicodedata
from urllib.parse import unquote, urlsplit, urlunsplit


MAX_WEB_QUERY_CHARS = 240
MAX_WEB_URL_CHARS = 2048
MAX_WEB_LABEL_UNITS = 120
MAX_WEB_PASSAGE_CHARS = 340
MAX_WEB_PASSAGES = 4
MAX_WEB_CITATIONS_PER_PASSAGE = 3
MAX_WEB_TOOL_CALLS = 3
BLOCKED_WEB_DOMAINS = (
    'news.naver.com', 'newsstand.naver.com', 'entertain.naver.com',
    'sports.news.naver.com', 'sports.naver.com', 'naver.me',
)
_PRIVATE_SUFFIXES = frozenset({
    'local', 'localhost', 'localdomain', 'internal', 'lan', 'home', 'corp', 'onion',
    'arpa', 'test', 'invalid', 'example',
})
_DNS_LABEL = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
_DNS_HOST = re.compile(rf'(?:{_DNS_LABEL}\.)+(?:[a-z]{{2,63}}|xn--[a-z0-9-]{{1,58}}[a-z0-9])', re.I | re.ASCII)
_SITE_QUALIFIER = re.compile(r'(?<!\S)site:([^\s]+)', re.I)
_BAD_PERCENT = re.compile(r'%(?![0-9a-f]{2})', re.I | re.ASCII)
_URL_TEXT = re.compile(
    r'://|//[a-z0-9]|www[.]|(?:https?|ftp|file|mailto|javascript|data|blob|tel):|'
    r'analysis-uploads|upload[:/]|\]\s*[\[(]|'
    r'(?<![a-z0-9.-])(?:[a-z0-9-]+\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]+)(?![a-z0-9-])',
    re.I | re.ASCII,
)
_CONTACT_TEXT = re.compile(
    r'[\w.+-]+@[\w.-]+\.[a-z]{2,63}|'
    r'(?<![0-9])(?:\+82[-.\s]?(?:\(?0\)?[-.\s]?)?|0)(?:1[016789]|2|[3-6][1-5]|70)[-.\s]?[0-9]{3,4}[-.\s]?[0-9]{4}(?![0-9])|'
    r'(?<![0-9])[0-9]{6}\s*-\s*[1-8][0-9]{6}(?![0-9])',
    re.I,
)
_OFFICIAL_DOMAINS = frozenset({
    'applyhome.co.kr', 'bok.or.kr', 'fss.or.kr', 'khug.or.kr',
    'k-apt.go.kr', 'reb.or.kr', 'korea.kr', 'kosis.kr', 'lh.or.kr',
})
_SENTENCE_END = re.compile(r'[.!?。！？]+(?=\s|[가-힣]|$)')
_CITATION_MARKUP = re.compile(r'\s*(?:\(\s*)?\[[^\r\n]*\]\(([^()\s]+)\)(?:\s*\))?\s*')
_BARE_CITATION_MARKUP = re.compile(r'\s*[(<]?\s*(https://[^()<>\s]+)\s*[)>]?\s*', re.I)
_FORBIDDEN_CLAIMS = re.compile(
    r'(?:당신|고객님|귀하)(?:은|는|이|가|의)?\s|'
    r'(?:사세요|매수하세요|청약하세요|구매하세요|투자하세요)|'
    r'(?:매수|구매|청약|투자)(?:를|을)?\s*(?:권유|권장|추천)|'
    r'(?:시세|집값|가격)(?:이|가)\s*(?:오를|내릴|상승할|하락할)|'
    r'(?:수익|차익|시세)(?:이|을)?\s*(?:예측|보장|확정)|'
    r'(?:청약|특별공급|무주택|1순위|일반공급)\s*자격(?:이|을)?\s*(?:있습니다|됩니다|없습니다|충족|인정)|'
    r'(?:대출\s*승인|대출\s*한도)(?:이|가)?\s*(?:가능합니다|확정)',
)


class WebResponseFormatError(ValueError):
    """완료된 검색과 연결할 수 있는 Responses 결과 형식이 아니다.

    code는 운영 진단용 고정 코드다(Q-66). 응답 본문·URL·검색어는 담지 않는다.
    """

    def __init__(self, code='format_error', *, completed=None, incomplete=None):
        super().__init__(code)
        self.code = code
        self.completed = completed
        self.incomplete = incomplete


def _has_controls(value):
    return any(ch in '\u2028\u2029' or unicodedata.category(ch) in ('Cc', 'Cf', 'Cs') for ch in value)


def safe_web_citation_url(value):
    """출처 표시용 공개 HTTPS 주소를 검증한다. DNS 조회나 URL 요청은 하지 않는다."""
    if (not isinstance(value, str) or not 1 <= len(value) <= MAX_WEB_URL_CHARS
            or value[:8].lower() != 'https://' or any(ch.isspace() for ch in value)
            or _has_controls(value) or any(ch in value for ch in '\\<>"') or _BAD_PERCENT.search(value)):
        return None
    try:
        decoded = unquote(value, errors='strict')
        parts = urlsplit(value)
        host = parts.hostname
        port = parts.port
    except (ValueError, UnicodeError):
        return None
    if (_has_controls(decoded) or '\\' in decoded or not host or len(host) > 253
            or not _DNS_HOST.fullmatch(host)
            or host.rsplit('.', 1)[-1] in _PRIVATE_SUFFIXES
            or parts.netloc.lower() not in (host, f'{host}:443') or port not in (None, 443)
            or any(host == domain or host.endswith('.' + domain) for domain in BLOCKED_WEB_DOMAINS)):
        return None
    return value


def safe_web_citation_label(value, url):
    """공개 출처 제목을 표시 가능한 텍스트로 확인한다. 제목이 비어 있으면 공개 호스트명을 사용한다."""
    if value is None:
        label = ''
    elif not isinstance(value, str) or _has_controls(value):
        return None
    else:
        label = value.strip()
    if not label or _URL_TEXT.search(label) or _CONTACT_TEXT.search(label) or re.search(r'[@<>]', label):
        label = (urlsplit(url).hostname or '').removeprefix('www.')
    if label and len(label.encode('utf-16-le')) // 2 <= MAX_WEB_LABEL_UNITS:
        return label
    return None


def safe_public_web_query(value):
    """오케스트레이터가 공개 검색용으로 분리한 단일 항목만 받는다."""
    if not isinstance(value, str) or _has_controls(value):
        return None
    query = value.strip()
    if (not 1 <= len(query) <= MAX_WEB_QUERY_CHARS
            or _CONTACT_TEXT.search(query) or any(ch in query for ch in '<>')):
        return None
    # site: 뒤에는 공개 호스트명만 허용한다. 주소 경로·쿼리·사용자 정보는 검색에 보낼 수 없다.
    for match in _SITE_QUALIFIER.finditer(query):
        host = match[1]
        if not _DNS_HOST.fullmatch(host) or not safe_web_citation_url('https://' + host):
            return None
    terms = _SITE_QUALIFIER.sub('', query).strip()
    if not terms or _URL_TEXT.search(terms):
        return None
    return query


_OPENAI_UTM_SOURCES = frozenset({'openai', 'openai.com', 'chatgpt.com'})


def _same_document_key(url):
    parts = urlsplit(url)
    # 주석에는 출처 목록에 없는 OpenAI 추적값과 인페이지 이동용 fragment가 붙을 수 있다.
    kept = []
    for segment in parts.query.split('&'):
        if not segment:
            continue
        key, sep, value = segment.partition('=')
        if sep and unquote(key).lower() == 'utm_source' and unquote(value).lower() in _OPENAI_UTM_SOURCES:
            continue
        kept.append(segment)
    return urlunsplit(('https', parts.hostname, unquote(parts.path or '/'), '&'.join(kept), ''))


def _official_source(url):
    host = urlsplit(url).hostname
    return host.endswith('.go.kr') or any(host == root or host.endswith('.' + root) for root in _OFFICIAL_DOMAINS)


def _sentence_spans(text):
    for line in re.finditer(r'[^\n]+', text):
        start = line.start()
        for boundary in _SENTENCE_END.finditer(text, start, line.end()):
            end = boundary.end()
            if text[start:end].strip():
                yield start, end
            start = end
        if text[start:line.end()].strip():
            yield start, line.end()


def _passages_from_block(block, sources):
    text, annotations = block.get('text'), block.get('annotations')
    if not isinstance(text, str) or not isinstance(annotations, list):
        raise WebResponseFormatError()
    visible = list(text)
    spans = []
    for annotation in annotations:
        if not isinstance(annotation, dict):
            raise WebResponseFormatError()
        if annotation.get('type') != 'url_citation':
            continue
        start, end = annotation.get('start_index'), annotation.get('end_index')
        if (type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(text) or '\n' in text[start:end]):
            raise WebResponseFormatError()
        url = safe_web_citation_url(annotation.get('url'))
        label = safe_web_citation_label(annotation.get('title'), url) if url else None
        key = _same_document_key(url) if url else None
        citation = {'reference': url, 'label': label} if key in sources and label else None
        original_span = text[start:end]
        markup = (_CITATION_MARKUP.fullmatch(original_span) if original_span.count('](') == 1 else None)
        markup = markup or _BARE_CITATION_MARKUP.fullmatch(original_span)
        if markup:
            inline = safe_web_citation_url(markup[1])
            if not inline or _same_document_key(inline) != key:
                citation = None
            visible[start:end] = ' ' * (end - start)
        elif _URL_TEXT.search(original_span):
            citation = None
        spans.append((start, end, key, citation))

    visible_text = ''.join(visible)
    sentences = []
    for start, end in _sentence_spans(visible_text):
        raw = visible_text[start:end]
        # 시작 위치의 공백은 앞 문장에 붙은 인용 표시가 지워진 자리일 수 있다.
        start += len(raw) - len(raw.lstrip())
        sentences.append((start, end, raw.strip(), {}))

    for citation_start, citation_end, key, citation in spans:
        for start, end, _, refs in reversed(sentences):
            if start > citation_start:
                continue
            inside = citation_end <= end
            adjoining = end <= citation_start and not visible_text[end:citation_end].strip() and '\n' not in visible_text[end:citation_end]
            if inside or adjoining:
                refs.setdefault(key, citation)
            break

    for _, _, raw, refs in sentences:
        sentence = ' '.join(raw.strip().lstrip('-•* ').split())
        if (not refs or any(citation is None for citation in refs.values())
                or not 1 <= len(sentence) <= MAX_WEB_PASSAGE_CHARS
                or not re.search(r'[가-힣]', sentence) or _has_controls(raw)
                or _URL_TEXT.search(sentence) or _CONTACT_TEXT.search(sentence)
                or any(ch in sentence for ch in '<>?？') or _FORBIDDEN_CLAIMS.search(sentence)):
            continue
        citations = sorted(refs.values(), key=lambda citation: not _official_source(citation['reference']))
        yield {'text': sentence, 'citations': citations[:MAX_WEB_CITATIONS_PER_PASSAGE]}


def _completed_web_sources(calls):
    """완료된 하위 호출의 출처만 모은다. 미완료 호출은 건너뛰고 개수만 센다(Q-65)."""
    searches = 0
    sources = set()
    call_ids = set()
    saw_source_metadata = False
    completed = [call for _, call in calls if call.get('status') == 'completed']
    incomplete = len(calls) - len(completed)
    if not completed:
        raise WebResponseFormatError('all_subcalls_incomplete', completed=0, incomplete=incomplete)
    for call in completed:
        action, call_id = call.get('action'), call.get('id')
        if (not isinstance(call_id, str) or not call_id
                or call_id in call_ids or not isinstance(action, dict)):
            raise WebResponseFormatError(completed=len(completed), incomplete=incomplete)
        call_ids.add(call_id)
        action_type = action.get('type')
        if action_type == 'search':
            searches += 1
            items = action.get('sources')
            if items is None:
                continue
            if not isinstance(items, list):
                raise WebResponseFormatError(completed=len(completed), incomplete=incomplete)
            saw_source_metadata = True
            for item in items:
                if isinstance(item, dict) and item.get('type') == 'url':
                    url = safe_web_citation_url(item.get('url'))
                    if url:
                        sources.add(_same_document_key(url))
        elif action_type in ('open_page', 'find_in_page'):
            url = safe_web_citation_url(action.get('url'))
            if url:
                saw_source_metadata = True
                sources.add(_same_document_key(url))
        else:
            raise WebResponseFormatError(completed=len(completed), incomplete=incomplete)
    if not searches:
        raise WebResponseFormatError('no_completed_search', completed=len(completed), incomplete=incomplete)
    if not saw_source_metadata:
        raise WebResponseFormatError(completed=len(completed), incomplete=incomplete)
    return sources, searches, {'completed': len(completed), 'incomplete': incomplete}


def extract_web_result(data):
    """완료된 웹 조회의 인용 문장, 청구 검색 수, 하위 호출 완료·미완료 개수를 반환한다.

    미완료 하위 호출(원문 열기 실패 등)은 건너뛰고 완료된 호출의 출처에 연결된 인용 문장만 쓴다(Q-65).
    최상위 응답이 완료가 아니면(출력 한도 등으로 incomplete) 본문이 잘렸을 수 있으므로 계속 닫는다.
    """
    if not isinstance(data, dict) or not isinstance(data.get('output'), list):
        raise WebResponseFormatError()
    if data.get('status') != 'completed':
        raise WebResponseFormatError('response_incomplete' if data.get('status') == 'incomplete' else 'format_error')
    output = data['output']
    calls = [(index, item) for index, item in enumerate(output)
             if isinstance(item, dict) and item.get('type') == 'web_search_call']
    if not 1 <= len(calls) <= MAX_WEB_TOOL_CALLS:
        raise WebResponseFormatError()
    sources, searches, subcalls = _completed_web_sources(calls)
    # 집계가 없으면 공식 가이드에서 호출 비용을 명시한 완료 search 항목 수로만 추정한다.
    billing = data.get('web_search')
    if billing is not None:
        requests = billing.get('num_requests') if isinstance(billing, dict) else None
        if type(requests) is not int or requests < 0:
            raise WebResponseFormatError(**subcalls)
        searches = requests
    passages = {}
    saw_text = False
    for item in output[calls[-1][0] + 1:]:
        if (not isinstance(item, dict) or item.get('type') != 'message'
                or item.get('role') != 'assistant' or item.get('status') != 'completed'
                or item.get('phase') not in (None, 'final_answer')):
            continue
        content = item.get('content')
        if not isinstance(content, list):
            raise WebResponseFormatError(**subcalls)
        for block in content:
            if not isinstance(block, dict) or block.get('type') != 'output_text':
                continue
            saw_text = True
            try:
                for passage in _passages_from_block(block, sources):
                    passages.setdefault(passage['text'], passage)
            except WebResponseFormatError:
                raise WebResponseFormatError(**subcalls) from None
    if not saw_text:
        raise WebResponseFormatError(**subcalls)
    ranked = sorted(passages.values(), key=lambda passage: not _official_source(passage['citations'][0]['reference']))
    return ranked[:MAX_WEB_PASSAGES], searches, subcalls
