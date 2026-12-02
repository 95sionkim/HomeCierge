"""공식 PDF의 여러 옵션 절에서 호실·품목·납부 금액을 원문 단어 좌표로 연결한다."""
import re

import notice_pdf_reader as reader
from extract_notice_pdf import compact


def _span(page, words):
    # 표 셀의 시각적 순서는 PDF 텍스트 스트림의 순서와 다를 수 있다.
    token = ' '.join(page.text[a:b] for a, b, _ in words)
    boxes = [box for _, _, box in words]
    return reader._Ref(page.number, min(a for a, _, _ in words), max(b for _, b, _ in words),
                       token, token, (min(b[0] for b in boxes), min(b[1] for b in boxes),
                                      max(b[2] for b in boxes), max(b[3] for b in boxes)))


def _cells(page, words):
    groups = []
    for word in words:
        height = word[2][3] - word[2][1]
        if not groups or word[2][0] - groups[-1][-1][2][2] > max(8, height):
            groups.append([])
        groups[-1].append(word)
    return [_span(page, group) for group in groups]


def _single(values):
    if len(values) != 1:
        raise reader._Unverified('reader_option_coverage_unverified')
    return values[0]


def _column_headers(rows, first_data):
    cells = [cell for i, row in rows.items() if i < first_data for cell in row]
    roles = {}
    for role in ('total', *reader.STAGES):
        found = [cell for cell in cells if re.fullmatch(reader.ROLES[role], compact(cell.token))]
        if found:
            roles[role] = _single(found)
    if 'total' not in roles or not {'deposit', 'balance'} <= roles.keys():
        raise reader._Unverified('reader_roles_unverified')
    item = [c for c in cells if compact(c.token) in ('품목', '품목명', '옵션품목', '항목', '항목명')]
    item = _single(item or [c for c in cells if compact(c.token) == '구분'])
    return roles, item


def _timing_cells(page, rows, first_data, role, header):
    if role not in reader.STAGES:
        return None
    parts = [c for i, row in rows.items() if page.line_for(header) < i < first_data
             for c in row if reader._in_column(header, c)]
    if not parts:
        return None
    if len(parts) > 4 or any(abs(c.x - header.x) > 15 for c in parts):
        raise reader._Unverified('reader_payment_timing_unverified')
    token = ' '.join(c.token for c in parts)
    return reader._Ref(page.number, parts[0].start, parts[-1].end, token, token, (
        min(c.box[0] for c in parts), parts[0].box[1], max(c.box[2] for c in parts), parts[-1].box[3]))


def _source_section(page, index):
    heading = _span(page, page.lines[index][1])
    bounds = page.section(heading)
    rows = {i: _cells(page, page.lines[i][1]) for i in range(index + 1, bounds[1])}
    # 한 행의 둘 이상 독립 금액이 명시된 표만 자동 복원한다. 계좌·비고 숫자를 금액으로 대체하지 않는다.
    money_rows = {i for i, row in rows.items()
                  if sum(reader.MONEY_CELL.fullmatch(compact(c.token)) is not None for c in row) >= 2}
    if not money_rows:
        raise reader._Unverified('reader_option_coverage_unverified')
    first = min(money_rows)
    roles, item_header = _column_headers(rows, first)
    units = [_span(page, page.lines[i][1]) for i in rows if '단위' in page.line_text(page.lines[i][1])]
    unit = _single(units)
    terms = []
    for i in rows:
        if i >= first:
            break
        phrase = _span(page, page.lines[i][1])
        if reader._required(phrase):
            terms.append(phrase)
    if not terms:
        raise reader._Unverified('reader_option_requirement_unverified')
    # 적용 조건의 뒷문장까지 원문에서 확인한다. 상충하는 선택·면제 문구는 별도 원문 검수로 남긴다.
    policy = ''.join(page.line_text(page.lines[i][1]) for i in rows if i < first)
    if reader.pdf._has_option_negation(policy) or reader.OPTION_CHOICE.search(policy):
        raise reader._Unverified('reader_option_requirement_unverified')
    for i, row in rows.items():
        if i < first or i in money_rows:
            continue
        line_text = page.line_text(page.lines[i][1])
        if '단위' in line_text or re.fullmatch(r'[-–—]\d{1,3}[-–—]', line_text):
            continue
        if reader.pdf._has_option_negation(line_text) or reader.OPTION_CHOICE.search(line_text) or any(
                reader._in_column(item_header, cell) for cell in row):
            raise reader._Unverified('reader_option_coverage_unverified')

    actual_rooms = page.room_positions(bounds)
    if not actual_rooms:
        raise reader._Unverified('reader_room_unverified')
    groups = {}
    for line, room in actual_rooms:
        room_ref = _single([c for c in rows[line] if reader.ROOM_TOKEN.fullmatch(c.token)
                            and reader._room(c.token) == room])
        if room in groups:
            raise reader._Unverified('reader_room_unverified')
        indexes = reader._group_line_indexes(page, bounds, actual_rooms, room)
        if indexes is None:
            raise reader._Unverified('reader_room_unverified')
        groups[room] = (indexes, {'room': room_ref, 'houseType': None, 'lines': []})

    for i in sorted(money_rows):
        row = rows[i]
        destination = _single([group for indexes, group in groups.values() if i in indexes])
        totals = [c for c in row if reader.TOTAL_TOKEN.fullmatch(compact(c.token))]
        label = _single(totals or [c for c in row if reader._in_column(item_header, c)])
        if not totals and (reader.ROOM_TOKEN.fullmatch(label.token) or reader.MONEY_CELL.fullmatch(compact(label.token))
                           or any(word in compact(label.token) for word in ('무상', '선택가능', '면제', '제외'))):
            raise reader._Unverified('reader_option_charge_unverified')
        amounts = []
        for role, header in roles.items():
            matched = _single([c for c in row if reader._in_column(header, c)
                               and reader.pdf.AMOUNT.fullmatch(compact(c.token))])
            amounts.append({'role': role, 'source': matched})
        destination['lines'].append({'label': label, 'charge': 'total' if totals else 'paid', 'amounts': amounts})
    if any(not group['lines'] for _, group in groups.values()):
        raise reader._Unverified('reader_option_coverage_unverified')
    return {'kind': 'options', 'heading': heading, 'unit': unit, 'terms': terms[0],
            'roles': [{'role': role, 'label': head, 'timing': _timing_cells(page, rows, first, role, head)}
                      for role, head in roles.items()],
            'groups': [group for _, group in groups.values()]}


def sections_from_option_cells(pages):
    sections = [section for page in pages.values() for section in page.option_sections(include_unpriced=True)]
    if len(sections) < 2:
        return []
    # 어떤 절을 읽지 못하면 사용 가능한 절만 더한 금액이 '필수 옵션 전체'로 채택되면 안 된다.
    return [_source_section(pages[n], i) for n, i in sections]
