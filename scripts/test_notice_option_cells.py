"""합성 PDF로 여러 옵션 절의 직접 판독, 보류 및 모델 보완 경로를 검증한다."""
import hashlib
import importlib.util
import unittest
from unittest.mock import patch

import notice_pdf_reader
from notice_pdf_fields import inspect_notice_pdf
from test_notice_pdf_fields import _catalog, build_synthetic_notice_pdf, synthetic_document, synthetic_notice_spec
from test_notice_pdf_reader import _transposed_option_sections, amount, ref


ROOM_ONE = '101동 101호'
ROOM_TWO = '101동 102호'
MONEY_ROLES = ('total', 'deposit', 'balance')


def _section_layouts():
    return [
        ('■ 주거 확장 옵션', '(단위: 천원)', [
            ('room', 45, '동호수'), ('label', 155, '항목명'),
            ('total', 350, '가격'), ('deposit', 465, '계약금'), ('balance', 590, '잔금'),
        ], [
            (ROOM_ONE, '거실 확장 패키지', '2,800', '560', '2,240'),
            (ROOM_TWO, '침실 확장 패키지', '3,400', '680', '2,720'),
        ]),
        ('■ 가구 추가 선택품목', '(단위: 원)', [
            ('label', 40, '옵션 품목'), ('balance', 235, '잔금'), ('room', 345, '동호수'),
            ('deposit', 455, '계약금'), ('total', 600, '공급금액'),
        ], [
            ('', '현관 수납 패키지', '320,000', '64,000', '256,000'),
            (ROOM_ONE, '실내 조명 패키지', '760,000', '152,000', '608,000'),
            ('', '총계', '1,080,000', '216,000', '864,000'),
            (ROOM_TWO, '붙박이 수납장', '520,000', '104,000', '416,000'),
            ('', '총계', '520,000', '104,000', '416,000'),
        ]),
    ]


def _fixture(change=None):
    spec = synthetic_notice_spec()
    spec['pages'] = spec['pages'][:2]
    sections = []
    for n, (title, unit, columns, original) in enumerate(_section_layouts(), 3):
        policy = '사전에 설치된 옵션은 기존 옵션 계약을 승계하는 조건입니다.'
        rows = list(original)
        if n == 4 and change == 'missing_row_amount':
            room, label, total, _, balance = rows[0]
            rows[0] = (room, label, total, '', balance)
        if n == 4 and change == 'unpriced_item':
            rows.insert(1, ('', '수전 패키지', '', '', ''))
        if n == 4 and change == 'bad_subtotal':
            rows[2] = ('', '총계', '1,081,000', '216,000', '865,000')
        if n == 4 and change == 'bad_installment':
            rows[0] = ('', '현관 수납 패키지', '320,000', '64,000', '257,000')
        if n == 4 and change == 'unknown_room':
            rows[3] = ('101동 103호', *rows[3][1:])
        if n == 4 and change == 'duplicate_item':
            rows[1] = (ROOM_ONE, '거실 확장 패키지', *rows[1][2:])
        if n == 4 and change == 'optional':
            policy = '추가 설치 옵션은 선택 사항이며 신청 여부는 자유입니다.'
        if n == 4 and change == 'ambiguous_policy':
            policy += ' 단, 추가 설치 옵션은 선택할 수 있습니다.'
        if n == 4 and change == 'unpriced_section':
            spec['pages'].append({'tables': [], 'texts': [
                (40, 40, title), (40, 72, policy),
                (40, 99, '이 절에는 추가 품목 계약이 안내되지만 세대별 품목과 금액은 공고 본문에 기재되어 있지 않습니다.'),
            ]})
            continue

        coordinates = {key: x for key, x, _ in columns}
        timing = [('deposit', '계약시'), ('balance', '입주시')]
        texts = [(40, 40, title), (40, 68, policy), (40, 85, unit)]
        texts += [(x, 112, label) for _, x, label in columns]
        texts += [(coordinates[role], 135, phrase) for role, phrase in timing]
        if n == 4 and change == 'optional_money_row':
            texts.append((735, 165, '선택 가능'))
        quoted_lines = []
        for index, row in enumerate(rows):
            values = dict(zip(('room', 'label', *MONEY_ROLES), row))
            ordered = [(x, values[key]) for key, x, _ in columns if values[key]]
            texts += [(x, 165 + 20 * index, value) for x, value in ordered]
            quoted_lines.append((values, ' '.join(value for _, value in ordered)))
        spec['pages'].append({'tables': [], 'texts': texts})
        sections.append((n, title, policy, unit, columns, quoted_lines))
    return spec, sections


def _inspect(spec, callback=None, **metadata):
    raw = build_synthetic_notice_pdf(spec)
    target, _, _, catalog = _catalog()
    document = synthetic_document(**dict({'originCheck': 'confirmed', 'sha256': hashlib.sha256(raw).hexdigest()},
                                         **metadata))
    return inspect_notice_pdf(raw, target=target, catalog=catalog, document=document, read_fields=callback)


def _options(result, key):
    return {row['room']: row for row in result[key] if row['item'] == 'required_options'}


@unittest.skipUnless(importlib.util.find_spec('fitz'), 'PyMuPDF가 필요합니다')
class NoticeOptionCellsTest(unittest.TestCase):
    def test_reads_two_sections_with_reordered_columns_without_callback(self):
        spec, _ = _fixture()
        calls = []
        result = _inspect(spec, lambda *args, **kwargs: calls.append(1))
        self.assertEqual(calls, [])
        self.assertEqual(result['reader'], {'status': 'verified', 'method': 'pdf_cells'})
        fields = _options(result, 'fields')
        schedules = _options(result, 'paymentSchedules')
        self.assertEqual({room: (f['status'], f['value'], f['evidencePages']) for room, f in fields.items()},
                         {ROOM_ONE: ('confirmed', '3880000', [3, 4]), ROOM_TWO: ('confirmed', '3920000', [3, 4])})
        self.assertEqual(
            {room: [(i['stage'], i['won'], i['timing']['text']) for i in s['installments']]
             for room, s in schedules.items()},
            {ROOM_ONE: [('deposit', '776000', '계약시'), ('balance', '3104000', '입주시')],
             ROOM_TWO: [('deposit', '784000', '계약시'), ('balance', '3136000', '입주시')]})
        self.assertEqual({room: s['status'] for room, s in schedules.items()},
                         {ROOM_ONE: 'confirmed', ROOM_TWO: 'confirmed'})
        self.assertEqual({
            room: [entry['label'] for entry in field['components']['items']] for room, field in fields.items()
        }, {
            ROOM_ONE: ['거실 확장 패키지', '현관 수납 패키지', '실내 조명 패키지'],
            ROOM_TWO: ['침실 확장 패키지', '붙박이 수납장'],
        })
        for room in (ROOM_ONE, ROOM_TWO):
            with self.subTest(room=room):
                self.assertEqual({entry['page'] for entry in result['evidence'] if entry.get('room') == room
                                  and entry['item'] == 'required_options' and entry['check'] == 'confirmed'}, {3, 4})
        self.assertEqual(_options(_inspect(spec), 'fields'), fields)

    def test_direct_cells_require_explicit_official_origin_and_matching_hash(self):
        spec, _ = _fixture()
        for metadata in ({'source': 'upload'}, {'originCheck': None}, {'sha256': '0' * 64}):
            with self.subTest(metadata=metadata):
                result = _inspect(spec, **metadata)
                self.assertFalse(any(e['item'] == 'required_options' and e['check'] == 'confirmed'
                                     for e in result['evidence']))
                self.assertNotIn('reader', result)

    def test_keeps_unproven_option_amount_and_schedule_on_hold(self):
        for change in ('missing_row_amount', 'unpriced_item', 'bad_subtotal', 'bad_installment',
                       'unknown_room', 'duplicate_item', 'optional', 'ambiguous_policy', 'unpriced_section', 'optional_money_row'):
            with self.subTest(change=change):
                spec, _ = _fixture(change)
                result = _inspect(spec)
                held_room = ROOM_TWO if change == 'unknown_room' else ROOM_ONE
                field = _options(result, 'fields')[held_room]
                schedule = _options(result, 'paymentSchedules')[held_room]
                self.assertNotEqual(field['status'], 'confirmed')
                self.assertIsNone(field['value'])
                self.assertNotEqual(schedule['status'], 'confirmed')
                self.assertIsNone(schedule['totalWon'])
                self.assertEqual(schedule['installments'], [])
                self.assertFalse(any(e.get('room') == held_room and e['item'] == 'required_options'
                                     and e['check'] == 'confirmed' for e in result['evidence']))

    def test_model_preserves_option_completeness_and_arithmetic_holds(self):
        for change in ('duplicate_item', 'unpriced_section', 'bad_subtotal', 'bad_installment'):
            with self.subTest(change=change):
                spec, source = _fixture(change)
                calls = []

                def model(_pdf, *, instructions, response_schema):
                    calls.append(True)
                    return _model_sections(source)

                result = _inspect(spec, model)
                self.assertEqual(calls, [True])
                self.assertNotEqual(_options(result, 'fields')[ROOM_ONE]['status'], 'confirmed')
                self.assertNotEqual(_options(result, 'paymentSchedules')[ROOM_ONE]['status'], 'confirmed')
                if change in ('bad_subtotal', 'bad_installment'):
                    independent_field = _options(result, 'fields')[ROOM_TWO]
                    independent_schedule = _options(result, 'paymentSchedules')[ROOM_TWO]
                    self.assertEqual((independent_field['status'], independent_field['value']),
                                     ('confirmed', '3920000'))
                    self.assertEqual((independent_schedule['status'], independent_schedule['totalWon']),
                                     ('confirmed', '3920000'))

    def test_room_arithmetic_conflict_does_not_hold_another_rooms_model_only_value(self):
        spec, source = _fixture('bad_subtotal')
        response = _model_sections(source)
        validate = notice_pdf_reader._validated
        other_room = ('required_options', '01', ROOM_TWO)

        def validate_without_other_rooms_direct_candidate(*args, source_cells=False, **kwargs):
            fields, schedules, totals, errors = validate(*args, source_cells=source_cells, **kwargs)
            if source_cells:
                # 한 호실의 셀 배치만 직접 판독 범위 밖인 경우를 모사한다.
                fields.pop(other_room)
                schedules.pop(other_room)
            return fields, schedules, totals, errors

        with patch.object(notice_pdf_reader, '_validated', side_effect=validate_without_other_rooms_direct_candidate):
            result = _inspect(spec, lambda *_args, **_kwargs: response)

        fields = _options(result, 'fields')
        schedules = _options(result, 'paymentSchedules')
        self.assertNotEqual(fields[ROOM_ONE]['status'], 'confirmed')
        self.assertIsNone(schedules[ROOM_ONE]['totalWon'])
        self.assertEqual(
            (fields[ROOM_TWO]['status'], fields[ROOM_TWO]['value'], fields[ROOM_TWO]['provenance']),
            ('confirmed', '3920000', 'model_pdf_source_checked'),
        )
        self.assertEqual((schedules[ROOM_TWO]['status'], schedules[ROOM_TWO]['totalWon']),
                         ('confirmed', '3920000'))

    def test_calls_model_for_verified_transposed_layout(self):
        spec, response = _transposed_option_sections()
        calls = []

        def model(pdf_bytes, *, instructions, response_schema):
            calls.append(pdf_bytes[:5])
            return response

        result = _inspect(spec, model)
        self.assertEqual(calls, [b'%PDF-'])
        self.assertEqual(_options(result, 'fields')[ROOM_ONE]['value'], '620000')
        self.assertEqual(_options(result, 'fields')[ROOM_ONE]['provenance'], 'model_pdf_source_checked')
        self.assertEqual(_options(result, 'paymentSchedules')[ROOM_ONE]['status'], 'confirmed')

    def test_fills_missing_cell_timing_from_an_agreeing_model_reference(self):
        for pages in ((3, 4), (3,)):
            with self.subTest(pages=pages):
                sample, response = _timing_model_reply(pages)
                result = _inspect(sample, lambda *_args, **_kwargs: response)
                self.assertEqual(result['reader']['method'], 'model_and_pdf_cells')
                schedule = _options(result, 'paymentSchedules')[ROOM_ONE]
                self.assertEqual(schedule['status'], 'confirmed')
                self.assertEqual([(i['won'], i['timing']['text']) for i in schedule['installments']],
                                 [('776000', '계약시'), ('3104000', '입주시')])

    def test_cannot_borrow_timing_from_another_stage_in_the_same_quote(self):
        sample, response = _timing_model_reply((3, 4), swapped=True)
        result = _inspect(sample, lambda *_args, **_kwargs: response)
        self.assertEqual(_options(result, 'fields')[ROOM_ONE]['value'], '3880000')
        schedule = _options(result, 'paymentSchedules')[ROOM_ONE]
        timings = {(i['stage'], i['timing']['text']) for i in schedule['installments'] if i['timing']['text']}
        self.assertLessEqual(timings, {('deposit', '계약시'), ('balance', '입주시')})

    def test_holds_amount_and_schedule_when_model_breakdown_disagrees_with_cells(self):
        spec, source = _fixture()
        spec['tables']['area']['cells'][2][7] = '113.4000'  # 면적에 별도 보류가 있어 모델을 호출한다.
        response = _model_sections(source, shortened_item=True)
        called = []

        def model(_pdf, *, instructions, response_schema):
            called.append(True)
            return response

        result = _inspect(spec, model)
        self.assertEqual(called, [True])
        fields = _options(result, 'fields')
        schedules = _options(result, 'paymentSchedules')
        self.assertEqual((fields[ROOM_ONE]['status'], fields[ROOM_ONE]['value']), ('conflict', None))
        self.assertEqual((schedules[ROOM_ONE]['status'], schedules[ROOM_ONE]['totalWon']), ('conflict', None))
        self.assertEqual(schedules[ROOM_ONE]['installments'], [])
        self.assertIn('reader_independent_value_mismatch', schedules[ROOM_ONE]['reasons'])
        self.assertEqual(fields[ROOM_TWO]['value'], '3920000')
        self.assertEqual(schedules[ROOM_TWO]['status'], 'confirmed')


def _model_sections(source, *, shortened_item=False):
    """원문 위치는 맞지만 품목 범위를 축소해서 읽은 구조화 합성 응답."""
    sections = []
    for n, title, policy, unit, columns, rows in source:
        groups = []
        group_rows = (rows[:1], rows[1:]) if n == 3 else (rows[:3], rows[3:])
        for owned in group_rows:
            owner, owner_quote = next((values['room'], quote) for values, quote in owned if values['room'])
            lines = []
            for values, quote in owned:
                label = values['label']
                token = '확장 패키지' if shortened_item and n == 3 and owner == ROOM_ONE else label
                lines.append(dict(label=ref(n, quote, token), charge='total' if label == '총계' else 'paid',
                                  amounts=[amount(n, quote, role, values[role]) for role in MONEY_ROLES]))
            groups.append(dict(room=ref(n, owner_quote, owner), houseType=None, lines=lines))
        timings = {'deposit': ref(n, '계약시'), 'balance': ref(n, '입주시')}
        headers = ' '.join(label for _, _, label in columns)
        sections.append(dict(kind='options', heading=ref(n, title), unit=ref(n, unit), terms=ref(n, policy),
                             roles=[dict(role=key, label=ref(n, headers, label), timing=timings.get(key))
                                    for key, _, label in columns if key in MONEY_ROLES],
                             groups=groups))
    return {'sections': sections}


def _timing_model_reply(pages, *, swapped=False):
    spec, source = _fixture()
    response = _model_sections(source)
    note = '계약금은 계약시 납부하고 잔금은 입주시 납부합니다.'
    for page in pages:
        texts = spec['pages'][page - 1]['texts']
        spec['pages'][page - 1]['texts'] = [entry for entry in texts if entry[1] != 135] + [(40, 99, note)]
        for role in response['sections'][page - 3]['roles']:
            if role['timing'] is not None:
                token = role['timing']['token']
                if swapped:
                    token = {'계약시': '입주시', '입주시': '계약시'}[token]
                role['timing'] = ref(page, note, token)
    return spec, response
