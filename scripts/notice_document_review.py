"""공식 첨부의 판본과 페이지별 점검 결과를 청약홈 공고·주택형에 연결한다."""
from decimal import Decimal

from extract_notice_pdf import compact
from notice_pdf_acquisition import acquire_notice_pdf, make_live_fetch
from notice_pdf_fields import inspect_notice_pdf, reported_notice_date


def item_key(record):
    return record['modelNo'], record['houseType'], record.get('room'), record['item']


def _payment_signature(schedule):
    return schedule['totalWon'], tuple(
        (i['stage'], i['won'], i['timing']['trigger'], i['timing']['date'], i['timing']['dateStatus'],
         compact(i['timing']['text'])) for i in schedule['installments'])


def _payment_evidence(rows):
    refs = {(r['document'], r['version'], r['page']): r for row in rows for r in row['evidence']}
    return [refs[k] for k in sorted(refs)]


def _combine_payment_schedules(reviews):
    """판본별로 검산한 전체 일정이 일치할 때만 한 번 반환한다. 금액·일정을 판본 간 보충하지 않는다."""
    items, room_types = {}, {}
    for version, review in enumerate(reviews):
        for row in review.get('paymentSchedules', ()):
            model, house_type, room, _ = key = item_key(row)
            room_types.setdefault(room, set()).add((model, house_type))
            items.setdefault(key, {}).setdefault(version, []).append(row)

    schedules = []
    for key, versions in sorted(items.items()):
        rows = [row for version in versions.values() for row in version]
        checked = [row for row in rows if row['status'] == 'confirmed']
        reasons = list(dict.fromkeys(reason for row in rows for reason in row['reasons']))
        scope_conflict = len(room_types[key[2]]) > 1
        disagreement = len({_payment_signature(row) for row in checked}) > 1
        conflict = disagreement or scope_conflict or any(row['status'] == 'conflict' for row in rows)
        missing = len(versions) != len(reviews) or len(checked) != len(rows)
        if scope_conflict:
            reasons.append('payment_room_model_conflict')
        if disagreement:
            reasons.append('payment_schedule_revision_conflict' if len(versions) > 1 else 'payment_schedule_conflict')
        if missing and len(reviews) > 1:
            reasons.append('payment_schedule_revision_unverified')
        amount, installments = None, []
        if not conflict and not missing:
            amount = checked[0]['totalWon']
            for index, installment in enumerate(checked[0]['installments']):
                date_evidence = _payment_evidence(row['installments'][index]['timing'] for row in checked)
                installments.append(dict(installment, timing=dict(installment['timing'], evidence=date_evidence)))
        schedules.append(dict(rows[0], status='conflict' if conflict else 'unverified' if missing else 'confirmed',
                              totalWon=amount, installments=installments, evidence=_payment_evidence(rows), reasons=reasons))
    return schedules


def _complex_signature(info):
    return (tuple((f['key'], f['label'], f['value']) for f in info['fields']),
            tuple((e['key'], e['label'], e['value'], e['date']) for e in info['schedule']),
            None if info['inquiry'] is None else (info['inquiry']['label'], info['inquiry']['value']))


def combine_complex_info(reviews):
    """판본별 '단지 주요정보'를 합친다(Q-54). 읽지 못한 판본이 있으면 내보내지 않고, 판본 간 다른 항목은 빼고 partial로 둔다.

    반환값이 None이면 확인한 판본이 없거나 판본 묶음을 다 읽지 못한 것이다. not_found는 판본을 읽었지만 상자가 없는 경우다.
    """
    if not reviews or any('complexInfo' not in review for review in reviews):
        return None
    infos = [review['complexInfo'] for review in reviews]
    if any(info is None for info in infos):
        return None
    found = [info for info in infos if info['status'] != 'not_found']
    if not found:
        return dict(infos[0])
    first = found[0]
    if len(found) == len(infos) and len({_complex_signature(info) for info in found}) == 1:
        return dict(first)
    if len(found) != len(infos):
        return None  # 일부 판본(예: 정정공고문)에 상자가 없으면 어느 판본 값이 적용되는지 단정하지 않는다
    shared = lambda key: [entry for entry in first[key] if all(entry in info[key] for info in found[1:])]
    fields, schedule = shared('fields'), shared('schedule')
    inquiry = first['inquiry'] if all(info['inquiry'] == first['inquiry'] for info in found[1:]) else None
    if not fields and not schedule:
        return None
    return dict(first, status='partial', fields=fields, schedule=schedule, inquiry=inquiry)


def combine_reviews(reviews):
    """적용 우선순위를 모르는 복수 판본은 같은 항목끼리 대조한다.

    한 판에서 찾지 못한 값은 다른 판의 페이지가 증명하는 범위를 넘어선다.
    실제로 읽은 페이지만 인용하며, 읽지 못한 문서의 페이지를 만들어 넣지 않는다.
    """
    if not reviews:
        return {'evidence': [], 'issues': [], 'paymentSchedules': [], 'complexInfo': None}
    issues = [issue for review in reviews for issue in review['issues']]
    keys_per_version = [{item_key(row) for row in review['evidence']} for review in reviews]
    shared = set.intersection(*keys_per_version)
    incomplete = set.union(*keys_per_version) - shared
    evidence = []
    rows = [row for review in reviews for row in review['evidence']]
    confirmed_values = {}
    disputed = set()
    for row in rows:
        key = item_key(row)
        if row['check'] == 'conflict':
            disputed.add(key)
        elif key in incomplete and row['check'] == 'confirmed':
            value = Decimal(row['m2']) if row['item'] == 'supply_area' else row['won']
            if confirmed_values.setdefault(key, value) != value:
                disputed.add(key)
    unverified = incomplete - disputed
    for row in rows:
        if item_key(row) in unverified:
            amount = 'm2' if row['item'] == 'supply_area' else 'won'
            row = dict(row, check='unverified', **{amount: None})
            row.pop('raw', None)
            row.pop('components', None)
            row.pop('crosscheck', None)
        evidence.append(row)
    for model, kind, room, item in sorted(incomplete, key=lambda k: (k[0], k[1], k[2] or '', k[3])):
        issues.append({'code': 'document_revision_item_unverified', 'decisionId': 'D-04',
                       'modelNo': model, 'houseType': kind, 'room': room, 'item': item})
    return {'evidence': evidence, 'issues': issues, 'paymentSchedules': _combine_payment_schedules(reviews),
            'complexInfo': combine_complex_info(reviews)}


def review_catalog_documents(target, catalog, *, official_index=None, prior_revisions=None, read_upload=None,
                             fetch=None, inspect=inspect_notice_pdf, monotonic=None, read_fields=None):
    """공식 상세 페이지를 대조하고 첨부 바이트는 이 호출 안에서 사용한다.

    review.paymentSchedules는 즉시 응답과 동일 수집본의 자금표에 쓰인다. 항목의 status는 금액 점검 상태이며 일정의 구체성은
    installments[].timing.dateStatus에 따로 표시한다. 날짜의 evidence는 ISO 날짜의 확인 쪽을 가리킨다.
    """
    notice = catalog['notice']
    link = notice.get('link') or {}
    url = link.get('value') if link.get('kind') == 'notice_page' and link.get('status') == 'reported' else None
    if official_index is not None and not isinstance(official_index, (list, tuple)):
        raise ValueError('공식 출처 기록 목록이 필요합니다.')
    if prior_revisions is not None and not isinstance(prior_revisions, (list, tuple)):
        raise ValueError('이전 공식 판본 이력 목록이 필요합니다.')
    acquired = acquire_notice_pdf(target, url, fetch=fetch if fetch is not None else make_live_fetch(),
                                  upload=read_upload, official_index=official_index or (),
                                  prior_revisions=prior_revisions or (),
                                  notice_date=reported_notice_date(catalog), monotonic=monotonic)
    reviews = []
    version_rows = []
    inspected = {}
    corrections = {}
    next_actions = {item['action'] for item in acquired['next']}
    requires_set = False
    for doc in acquired['documents']:
        if not doc.get('version') or not isinstance(doc.get('content'), bytes):
            continue
        metadata = {key: doc[key] for key in ('id', 'version', 'source', 'originCheck',
                                              'houseManageNo', 'noticeNo', 'edition')}
        reasons = list(doc['reasons'])
        status = 'rejected' if doc['originCheck'] == 'conflict' else 'held'
        if doc['adoption'] in ('standalone', 'with_set') and doc['originCheck'] == 'confirmed':
            requires_set = requires_set or doc['adoption'] == 'with_set'
            try:
                options = {}
                if read_fields is not None and doc['source'] == 'official' and doc['adoption'] == 'standalone':
                    options['read_fields'] = read_fields
                parsed = inspect(doc['content'], target=target, catalog=catalog,
                                 document=dict(metadata, sha256=doc['sha256']), **options)
            except (OSError, RuntimeError, ValueError, ArithmeticError):
                # 한 첨부의 판독 오류가 공고 API 결과와 다른 판본의 검수를 중단시키지 않게 한다.
                parsed = {'status': 'unreadable', 'evidence': [], 'issues': [
                    {'code': 'document_inspection_failed', 'document': doc['id'], 'version': doc['version']}]}
            inspected[(doc['id'], doc['version'])] = parsed['status']
            if isinstance(parsed.get('correction'), dict) and parsed['correction'].get('detected'):
                corrections[(doc['id'], doc['version'])] = parsed['correction']
            issues = parsed['issues']
            if not parsed['evidence']:
                reasons.extend(issue['code'] for issue in issues)
                if parsed['status'] == 'rejected':
                    status = 'rejected'
                    actions = ['check_notice_edition', 'review_original_document']
                elif parsed['status'] == 'parser_unavailable':
                    actions = ['retry']
                else:
                    actions = ['review_original_document']
                next_actions.update(actions)
                issues = [dict(issue, stage='document_inspection', nextActions=actions) for issue in issues]
            reviews.append({'evidence': parsed['evidence'], 'issues': issues,
                            'paymentSchedules': parsed.get('paymentSchedules', []),
                            'complexInfo': parsed.get('complexInfo')})
        # 근거 행이 없는 파일도 판본 식별자가 파생 자료다. 저장 시 같은 출처·삭제 조건을 적용한다.
        version_rows.append(dict(metadata, status=status, records=0,
                                 reasons=list(dict.fromkeys(reasons)) or ['no_checked_document_fields']))
    relation = dict(acquired['relation'])
    if corrections:
        if relation['kind'] == 'sole':
            relation['kind'] = 'correction_included'
        if any(not info.get('fullReplacementDeclared') for info in corrections.values()):
            rel_reasons = list(relation.get('reasons') or ())
            if 'in_pdf_correction_unverified' not in rel_reasons:
                rel_reasons.append('in_pdf_correction_unverified')
            relation['reasons'] = rel_reasons
            next_actions.add('check_correction_relation')
    if requires_set and (relation['kind'] != 'unresolved' or len(reviews) < 2
                         or relation.get('allDocumentsAvailable') is not True):
        # 일부 정정 파일을 읽지 못했다. 원본의 단독 확인값을 정정 후 값으로 사용할 수 없다.
        reviews.append({'evidence': [], 'issues': []})
    if relation['kind'] == 'unresolved':
        next_actions.add('check_correction_relation')
    checked = combine_reviews(reviews)
    checked['documentVersions'] = version_rows
    next_actions = sorted(next_actions)
    for reason in acquired['reasons']:
        checked['issues'].append({'code': reason, 'stage': 'document_acquisition', 'nextActions': next_actions})
    documents = []
    for doc in acquired['documents']:
        location = doc.get('acquisition') or {}
        entry = {key: doc[key] for key in ('id', 'version', 'sha256', 'source', 'originCheck', 'role', 'adoption',
                                          'houseManageNo', 'noticeNo', 'edition')}
        official = doc['source'] == 'official' and doc['originCheck'] == 'confirmed'
        entry.update(sourceUrl=location.get('url') if official else None,
                     originMatch=location.get('matchedBy'), officialAttachmentId=location.get('indexRecord'),
                     inspectionStatus=inspected.get((doc['id'], doc['version'])))
        if (doc['id'], doc['version']) in corrections:
            entry['correction'] = corrections[(doc['id'], doc['version'])]
        documents.append(entry)
    checked['review'] = {
        'contractVersion': 'notice-document-review/v1', 'acquisitionStatus': acquired['status'],
        'observedAt': acquired['observedAt'], 'relation': relation, 'nextActions': next_actions,
        'references': [{key: reference[key] for key in ('id', 'url', 'reason')}
                       for reference in acquired.get('references', ())],
        'documents': documents, 'paymentSchedules': checked.pop('paymentSchedules'),
    }
    return checked
