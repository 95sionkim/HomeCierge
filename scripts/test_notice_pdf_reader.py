"""공식 판독기 보완 경로의 합성 PDF와 합성 구조화 응답. 외부 호출은 하지 않는다."""
import copy
import hashlib
import importlib.util
import unittest

from notice_pdf_fields import inspect_notice_pdf
from test_notice_pdf_fields import _catalog, build_synthetic_notice_pdf, synthetic_document, synthetic_notice_spec


def ref(page, quote, token=None):
    return dict(page=page, quote=quote, token=token or quote)


def amount(page, quote, role, token):
    return dict(role=role, source=ref(page, quote, token))


def terms(page, title, item):
    line = f'{title}에 명시한 {item}은 기설치되어 계약이 필수이며 기존 옵션 계약을 승계하는 조건입니다.'
    return (40, 84, line)


def _synthetic_option_sections():
    spec = synthetic_notice_spec()
    spec['pages'] = spec['pages'][:2]
    sections = []
    for page, title, label, cost, deposit, balance in [
        (3, '발코니 추가 옵션', '거실 발코니 확장', '2,380,000', '238,000', '2,142,000'),
        (4, '추가선택품목', '침실 조명 패키지', '4,150,000', '415,000', '3,735,000'),
    ]:
        heading = f'■ {title}'
        policy = terms(page, title, label)
        unit = '(단위: 원)'
        row = f'101동 101호 {label} 금액 {cost} 계약금 {deposit} 잔금 {balance}'
        note = '계약금은 계약시 납부하고 잔금은 입주시 납부합니다.'
        spec['pages'].append({'texts': [(40, 44, heading), policy, (40, 110, unit), (40, 135, row),
                                          (40, 150, note)], 'tables': []})
        sections.append(dict(kind='options', heading=ref(page, heading), unit=ref(page, unit),
                             terms=ref(page, policy[2]), roles=[
                                 dict(role='total', label=ref(page, row, '금액'), timing=None),
                                 dict(role='deposit', label=ref(page, row, '계약금'),
                                      timing=ref(page, note, '계약시')),
                                 dict(role='balance', label=ref(page, row, '잔금'),
                                      timing=ref(page, note, '입주시')),
                             ], groups=[dict(room=ref(page, row, '101동 101호'), houseType=None, lines=[
                                 dict(label=ref(page, row, label), charge='paid', amounts=[
                                     amount(page, row, 'total', cost), amount(page, row, 'deposit', deposit),
                                     amount(page, row, 'balance', balance),
                                 ]),
                             ])]))
    return spec, dict(sections=sections)


def inspect(spec, response, **metadata):
    raw = build_synthetic_notice_pdf(spec)
    target, _, _, catalog = _catalog()
    document = synthetic_document(**dict({'originCheck': 'confirmed', 'sha256': hashlib.sha256(raw).hexdigest()},
                                        **metadata))
    return inspect_notice_pdf(raw, target=target, catalog=catalog, document=document,
                              read_fields=lambda *_args, **_kwargs: response)

@unittest.skipUnless(importlib.util.find_spec('fitz'), 'PyMuPDF가 필요합니다')
class NoticePdfReaderTest(unittest.TestCase):
    def test_combines_verified_option_sections_and_installments(self):
        spec, response = _synthetic_option_sections()
        result = inspect(spec, response)
        option = next(field for field in result['fields']
                      if field['item'] == 'required_options' and field['room'] == '101동 101호')
        self.assertEqual((option['status'], option['value'], option['evidencePages']), ('confirmed', '6530000', [3, 4]))
        schedules = [s for s in result['paymentSchedules'] if s['item'] == 'required_options']
        checked = next(s for s in schedules if s['room'] == '101동 101호')
        self.assertEqual([p['page'] for p in checked['evidence']], [3, 4])
        self.assertEqual([p['won'] for p in checked['installments']], ['653000', '5877000'])
        self.assertTrue(any(s['status'] != 'confirmed' for s in schedules if s['room'] == '101동 102호'))

    def test_missing_section_reused_quote_or_wrong_page_holds_full_options(self):
        for tamper in ('missing_section', 'reused_amount', 'wrong_page', 'sum_mismatch', 'fake_zero'):
            with self.subTest(tamper=tamper):
                spec, response = _synthetic_option_sections()
                if tamper == 'missing_section':
                    response['sections'].pop()
                else:
                    option = response['sections'][0]['groups'][0]['lines'][0]
                    if tamper == 'reused_amount':
                        option['amounts'][1]['source'] = copy.deepcopy(option['amounts'][2]['source'])
                    elif tamper == 'wrong_page':
                        option['amounts'][1]['source']['page'] = 4
                    elif tamper == 'sum_mismatch':
                        spec['pages'][2]['texts'][3] = (40, 135, spec['pages'][2]['texts'][3][2].replace('238,000', '239,000'))
                        def fix(row):
                            for value in row.values():
                                if isinstance(value, dict):
                                    fix(value)
                                elif isinstance(value, list):
                                    for element in value:
                                        fix(element)
                            for key in ('quote', 'token'):
                                if key in row:
                                    row[key] = row[key].replace('238,000', '239,000')
                        fix(response)
                    else:
                        option['charge'] = 'free'
                result = inspect(spec, response)
                self.assertFalse(any(s['status'] == 'confirmed' for s in result['paymentSchedules']
                                     if s['item'] == 'required_options'))
                self.assertFalse(any(e['check'] == 'confirmed' for e in result['evidence']
                                     if e['item'] == 'required_options'))

    def test_hash_and_explicit_official_origin_gate_provider(self):
        spec, response = _synthetic_option_sections()
        for metadata in ({'originCheck': None}, {'sha256': '0' * 64}, {'source': 'uploaded'}):
            with self.subTest(metadata=metadata):
                result = inspect(spec, response, **metadata)
                self.assertFalse(any(e['check'] == 'confirmed' for e in result['evidence']
                                     if e['item'] == 'required_options'))


def _transposed_option_sections():
    """공급 대상 호실이 열인 표와 선택 품목·무상 품목이 섞여 있는 합성 세부 계약."""
    spec = synthetic_notice_spec()
    spec['pages'] = spec['pages'][:2]
    title = '■ 설치 옵션 계약'
    mandatory = '설치 옵션은 사전에 설치된 기존 옵션 계약을 승계하는 조건입니다.'
    unit = '(단위: 천원)'
    source = [
        (40, 42, title), (40, 68, mandatory), (40, 90, unit),
        (165, 120, '101동 101호'), (320, 120, '101동 102호'),
        (160, 145, '유상 거실 확장'), (310, 145, '유상 주방 확장'),
        (40, 170, '금액'), (164, 170, '620'), (324, 170, '840'),
        (40, 190, '계약금'), (164, 190, '62'), (324, 190, '84'),
        (40, 210, '잔금'), (164, 210, '558'), (324, 210, '756'),
        (165, 240, '무상 수납장'), (320, 240, '무상 천장등'),
    ]
    spec['pages'].append({'texts': source, 'tables': []})
    sections = [dict(kind='options', heading=ref(3, title), unit=ref(3, unit), terms=ref(3, mandatory),
                     roles=[dict(role=k, label=ref(3, line, label), timing=None) for k, line, label in [
                         ('total', '금액 620 840', '금액'),
                         ('deposit', '계약금 62 84', '계약금'),
                         ('balance', '잔금 558 756', '잔금'),
                     ]], groups=[])]
    for room, item_label, free_label, values in [
        ('101동 101호', '유상 거실 확장', '무상 수납장', ('620', '62', '558')),
        ('101동 102호', '유상 주방 확장', '무상 천장등', ('840', '84', '756')),
    ]:
        rows = ('금액 620 840', '계약금 62 84', '잔금 558 756')
        amounts = [amount(3, quote, role, value) for quote, role, value in zip(rows, ('total', 'deposit', 'balance'), values)]
        sections[0]['groups'].append(dict(room=ref(3, '101동 101호 101동 102호', room), houseType=None, lines=[
            dict(label=ref(3, item_label), charge='paid', amounts=amounts),
            dict(label=ref(3, free_label), charge='free', amounts=[]),
        ]))
    return spec, dict(sections=sections)


def _prose_without_tables():
    spec = synthetic_notice_spec()
    spec['pages'] = spec['pages'][:1]
    title, area_unit = '■ 공급대상', '(단위: ㎡)'
    area = '084.0000A 주거전용 84.0000 주거공용 28.4000 공급면적 112.4000'
    price_title, price_unit = '■ 호실별 분양금액', '(단위: 만원)'
    line = '084.0000A 101동 101호 분양금액 70,000 계약금 7,000 잔금 63,000'
    spec['pages'].append({'texts': [(40, 45, title), (40, 60, area_unit), (40, 85, area),
                                    (40, 125, price_title), (40, 150, price_unit), (40, 190, line)], 'tables': []})
    sections = [dict(kind='area', heading=ref(2, title), unit=ref(2, area_unit), terms=None, roles=[
        dict(role=key, label=ref(2, area, label), timing=None) for key, label in [
            ('exclusive', '주거전용'), ('common', '주거공용'), ('supply', '공급면적'),
        ]], groups=[dict(room=None, houseType=ref(2, area, '084.0000A'), lines=[
            dict(label=None, charge='total', amounts=[
                amount(2, quote, key, value) for key, quote, value in [
                    ('exclusive', '주거전용 84.0000', '84.0000'),
                    ('common', area, '28.4000'), ('supply', area, '112.4000'),
                ]
            ]),
        ])]), dict(kind='price', heading=ref(2, price_title), unit=ref(2, price_unit), terms=None, roles=[
            dict(role=key, label=ref(2, line, label), timing=None) for key, label in [
                ('total', '분양금액'), ('deposit', '계약금'), ('balance', '잔금'),
            ]
        ], groups=[dict(room=ref(2, line, '101동 101호'), houseType=ref(2, line, '084.0000A'), lines=[
            dict(label=None, charge='total', amounts=[
                amount(2, line, key, value) for key, value in [
                    ('total', '70,000'), ('deposit', '7,000'), ('balance', '63,000'),
                ]
            ]),
        ])])]
    return spec, dict(sections=sections)


@unittest.skipUnless(importlib.util.find_spec('fitz'), 'PyMuPDF가 필요합니다')
class NoticePdfReaderLayoutTest(unittest.TestCase):
    def test_extra_decimal_places_cannot_bind_a_different_exclusive_area(self):
        from decimal import Decimal
        from types import SimpleNamespace
        from notice_pdf_reader import _record_area

        model = {'houseType': '084.0000A', 'apiSupply': None}
        values = {'exclusive': Decimal('85.00001'), 'common': Decimal('28'), 'supply': Decimal('113.00001')}
        with self.assertRaisesRegex(ValueError, 'reader_house_type_area_mismatch'):
            _record_area(SimpleNamespace(), values, model)

    def test_transposed_room_columns_and_free_items(self):
        spec, response = _transposed_option_sections()
        result = inspect(spec, response)
        self.assertEqual({f['room']: f['value'] for f in result['fields'] if f['item'] == 'required_options'},
                         {'101동 101호': '620000', '101동 102호': '840000'})

    def test_room_omission_does_not_turn_the_other_column_into_its_own_prices(self):
        spec, response = _transposed_option_sections()
        section = response['sections'][0]
        omitted = section['groups'].pop()
        section['groups'][0]['lines'][0]['amounts'] = omitted['lines'][0]['amounts']
        result = inspect(spec, response)
        self.assertFalse(any(f['status'] == 'confirmed' for f in result['fields'] if f['item'] == 'required_options'))
        self.assertIn('reader_option_coverage_unverified', [issue['code'] for issue in result['issues']])

    def test_prose_uses_provider_even_when_no_tables_are_recognized(self):
        spec, response = _prose_without_tables()
        result = inspect(spec, response)
        self.assertEqual(result['reader']['status'], 'partial')
        self.assertEqual({f['item']: f['value'] for f in result['fields']},
                         {'supply_area': '112.4000', 'sale_price': '700000000'})
        self.assertFalse(any(row['item'] == 'required_options' for row in result['evidence']))

    def test_explicit_voluntary_and_free_items_confirm_zero(self):
        spec, response = _transposed_option_sections()
        section = response['sections'][0]
        terms_text = '추가 설치 옵션 신청 여부는 자유이며 미신청해도 본체 계약은 가능합니다.'
        spec['pages'][2]['texts'][1] = (40, 68, terms_text)
        section['terms'] = ref(3, terms_text)
        for group in section['groups']:
            group['lines'][0]['charge'] = 'optional'
        result = inspect(spec, response)
        self.assertEqual({f['room']: f['value'] for f in result['fields'] if f['item'] == 'required_options'},
                         {'101동 101호': '0', '101동 102호': '0'})
        self.assertTrue(all(s['status'] == 'confirmed' and s['installments'] == []
                            for s in result['paymentSchedules'] if s['item'] == 'required_options'))
