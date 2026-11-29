"""공고 PDF 핵심 정보(Q-54) 경계 검사. 모든 공고·호실·금액·전화번호는 합성 자료이며 실제 공고가 아니다.

단지 주요정보 상자(항목명 행·값 행 셀 짝, 일정표, 분양문의), 재공급 공급금액표(공급금액(A)+재분양비(B)=계(A+B)),
부가세 열 유무, API 최고금액(만원)과의 절사 비교, 동·호별 가로 옵션표와 승계 문구, 승계 문구 없는 별도 계약 안내,
재분양비 산정자료표의 '분양가 총액' 교차 확인과 판본 합치기를 다룬다.
"""
import copy
import importlib.util
import unittest

from ingestion_notices import _record_problem, normalize_catalog
from notice_document_review import combine_complex_info, combine_reviews
from notice_pdf_fields import inspect_extracted_pages, inspect_notice_pdf
from test_notice_pdf_fields import (
    _table, build_synthetic_notice_pdf, synthetic_catalog_inputs, synthetic_document, synthetic_notice_spec,
    synthetic_pages,
)

HAS_FITZ = importlib.util.find_spec('fitz') is not None
SUCCESSION = ('※ 발코니 확장, 선택품목은 공급대금에 포함되지 않은 별도 계약 사항이며 기존 계약을 승계하는 조건으로 '
              '추가 선택 및 변경을 할 수 없습니다. (승계 거부시 계약불가)')
SEPARATE_ONLY = '※ 발코니 확장, 선택품목은 공급금액에 포함되지 않은 별도 계약 사항입니다.'


def _complex_tables(*, fields=None, schedule=None, inquiry='(분양문의) 02-0000-0000'):
    """합성 '단지 주요정보' 상자: 머리 상자, 항목명/값 행이 번갈아 나오는 표(병합 셀 포함), 구분/일정 표."""
    header = _table(40, 150, [380, 380], [14], [['단지 주요정보', inquiry]], [])
    fields = fields or _table(40, 170, [150, 150, 150, 150, 160], [14, 16, 14, 16], [
        ['주택유형', '규제지역여부', None, '거주요건', '재당첨제한'],
        ['민영', '합성 비규제지역', None, '합성시 거주자', '없음'],
        ['전매제한', None, '거주의무기간', '분양가상한제', '택지유형'],
        ['최초 당첨자 발표일(2025.01.10.)로부터 합성 기간', None, '없음', '미적용', '민간택지'],
    ], [[0, 1, 1, 2], [1, 1, 1, 2], [2, 0, 1, 2], [3, 0, 1, 2]])
    schedule = schedule or _table(40, 240, [80, 120, 120, 120, 160, 120], [14, 16], [
        ['구분', '입주자모집공고일', '일반공급 접수일', '당첨자발표일', '서류접수', '계약체결'],
        ['일정', '{noticeDate}', '2026.10.13.(화)', '2026.10.20.(목)', '2026.10.22.(목)~2026.10.23.(금)',
         '2026.10.26.(월)'],
    ], [])
    return {'complexHeader': header, 'complexFields': fields, 'complexSchedule': schedule}


def key_info_spec(*, complex_box=True, price='resupply', options='succession', grand_total=True,
                  price_rows=None, option_rows=None, grand_values=('722345678', '742345678'), **complex_args):
    """합성 불법행위 재공급 공고: 1쪽 단지 주요정보, 2쪽 공급대상·재공급 공급금액표, 3쪽 옵션표·재분양비 산정자료표."""
    spec = synthetic_notice_spec()
    if complex_box:
        spec['tables'].update(_complex_tables(**complex_args))
        spec['pages'][0]['tables'] = ['complexHeader', 'complexFields', 'complexSchedule']
    if price == 'resupply':
        spec['tables']['price'] = _table(40, 192, [60, 40, 40, 85, 85, 85, 80, 85, 85, 85], [14, 14, 16, 16], [
            ['약식표기(타입)', '동', '호', '공급금액(A)', None, None, '재분양비(B)', '계(A+B)', '계약금(10%)', '잔금(90%)'],
            [None, None, None, '대지비', '건축비', '합계', None, None, '계약 시', '입주 시'],
            *(price_rows or [
                ['84A', '101', '101', '300,000,000', '400,000,000', '700,000,000', '12,345,678', '712,345,678',
                 '71,234,567', '641,111,111'],
                ['84A', '101', '102', '310,000,000', '410,000,000', '720,000,000', '12,345,678', '732,345,678',
                 '73,234,567', '659,111,111'],
            ]),
        ], [[0, c, 2, 1] for c in (0, 1, 2, 6, 7)] + [[0, 3, 1, 3]])
    elif price == 'vat':
        spec['tables']['price'] = _table(40, 192, [60, 40, 40, 85, 85, 85, 85, 85, 85], [14, 14, 16, 16], [
            ['약식표기(타입)', '동', '호', '공급금액', None, None, None, '계약금(10%)', '잔금(90%)'],
            [None, None, None, '대지비', '건축비', '부가세', '계', '계약 시', '입주 시'],
            ['84A', '101', '101', '300,000,000', '390,000,000', '10,000,000', '700,000,000', '70,000,000',
             '630,000,000'],
            ['84A', '101', '102', '310,000,000', '410,000,000', '-', '720,000,000', '72,000,000', '648,000,000'],
        ], [[0, c, 2, 1] for c in (0, 1, 2)] + [[0, 3, 1, 4]])
    statement = {'succession': SUCCESSION, 'separate': SEPARATE_ONLY}[options]
    spec['tables']['options'] = _table(40, 162, [70, 40, 40, 110, 150, 90, 90, 90], [14, 14, 16, 16], [
        ['약식 표기', '동', '호', '발코니확장비(A)', '선택품목-합성 쿡탑(B)', '계(A+B)', '계약금(10%)', '잔금(90%)'],
        [None, None, None, None, None, None, '계약시', '입주시'],
        *(option_rows or [
            ['84A', '101', '101', '9,000,000', '1,000,000', '10,000,000', '1,000,000', '9,000,000'],
            ['84A', '101', '102', '9,000,000', '1,000,000', '10,000,000', '1,000,000', '9,000,000'],
        ]),
    ], [[0, c, 2, 1] for c in range(6)])
    texts = spec['pages'][2]['texts']
    texts[:] = [t for t in texts if '승계' not in t[2]]
    texts.append((40, 236, statement))
    if grand_total:
        spec['tables']['grand'] = _table(40, 345, [120, 100, 100, 120, 120], [14, 14, 16, 16], [
            ['구분', '세부내역', None, '세대 금액', None],
            [None, '항목', '근거', '101동 101호', '101동 102호'],
            ['공급금액(분양대금)', '대지비+건축비', '합성 공고', '700,000,000', '720,000,000'],
            ['분양가 총액', None, None, '{:,}'.format(int(grand_values[0])), '{:,}'.format(int(grand_values[1]))],
        ], [[0, 0, 2, 1], [0, 1, 1, 2], [0, 3, 1, 2], [3, 0, 1, 3]])
        texts.extend([(40, 330, '■ 재분양비 산정자료 (합성)'), (690, 340, '(단위: 원)')])
        spec['pages'][2]['tables'] = spec['pages'][2]['tables'] + ['grand']
    return spec


def _inspect(spec, *, top_amount=None, document=None):
    model_row = {'LTTOT_TOP_AMOUNT': top_amount} if top_amount else None
    target, notice, models, _ = synthetic_catalog_inputs(model_row=model_row)
    catalog = normalize_catalog(notice, models, target=target)
    result = inspect_extracted_pages(synthetic_pages(spec), target=target, catalog=catalog,
                                     document=document or synthetic_document())
    merged = normalize_catalog(notice, models, target=target, evidence=result['evidence'])
    return result, merged


def _field(result, item, room):
    found = [f for f in result['fields'] if f['item'] == item and f['room'] == room]
    assert len(found) == 1, (item, room, found)
    return found[0]


def _room(merged, room):
    return next(r for r in merged['rooms'] if r['room'] == room)


class ComplexInfoTests(unittest.TestCase):
    def test_label_and_value_rows_are_paired_by_cell_position(self):
        result, _ = _inspect(key_info_spec())
        info = result['complexInfo']
        self.assertEqual(info['status'], 'confirmed')
        self.assertEqual(info['evidence'], {'document': 'synthetic-notice-pdf', 'version': 'synthetic-v1', 'page': 1})
        self.assertEqual([(f['key'], f['label'], f['value']) for f in info['fields']], [
            ('housing_kind', '주택유형', '민영'),
            ('regulated_area', '규제지역여부', '합성 비규제지역'),  # 두 열 병합 셀도 같은 열 범위의 값과 짝짓는다
            ('residence_requirement', '거주요건', '합성시 거주자'),
            ('rewin_restriction', '재당첨제한', '없음'),
            ('resale_restriction', '전매제한', '최초 당첨자 발표일(2025.01.10.)로부터 합성 기간'),
            ('residence_obligation', '거주의무기간', '없음'),
            ('price_cap', '분양가상한제', '미적용'),
            ('land_type', '택지유형', '민간택지'),
        ])
        self.assertEqual([(e['key'], e['date']) for e in info['schedule']], [
            ('notice_date', '2026-10-05'), ('general_supply', '2026-10-13'),
            ('winner_announcement', None),  # 요일이 달력과 맞지 않으면 날짜로 쓰지 않는다
            ('document_submission', None),  # 기간은 원문 문자열로만 둔다
            ('contract', '2026-10-26'),
        ])
        self.assertEqual(info['schedule'][3]['value'], '2026.10.22.(목)~2026.10.23.(금)')
        self.assertEqual(info['inquiry'], {'label': '분양문의', 'value': '02-0000-0000'})

    def test_unknown_label_is_kept_with_other_key_and_bad_values_make_it_partial(self):
        fields = _table(40, 170, [190, 190, 190, 190], [14, 16], [
            ['주택유형', '합성 항목', '전매제한', '분양가상한제'],
            ['민영', '합성 값', '가' * 401, '적용\x07'],
        ], [])
        result, _ = _inspect(key_info_spec(fields=fields))
        info = result['complexInfo']
        self.assertEqual(info['status'], 'partial')
        self.assertEqual([(f['key'], f['label'], f['value']) for f in info['fields']],
                         [('housing_kind', '주택유형', '민영'), ('other', '합성 항목', '합성 값')])

    def test_value_cell_spanning_two_labels_is_not_guessed(self):
        fields = _table(40, 170, [190, 190, 190], [14, 16], [
            ['주택유형', '재당첨제한', '전매제한'],
            ['민영', '합성 공통 값', None],
        ], [[1, 1, 1, 2]])
        info = _inspect(key_info_spec(fields=fields))[0]['complexInfo']
        self.assertEqual((info['status'], [f['key'] for f in info['fields']]), ('partial', ['housing_kind']))

    def test_missing_schedule_is_partial_and_missing_box_is_not_found(self):
        spec = key_info_spec()
        spec['pages'][0]['tables'] = ['complexHeader', 'complexFields']
        info = _inspect(spec)[0]['complexInfo']
        self.assertEqual((info['status'], len(info['fields']), info['schedule']), ('partial', 8, []))
        info = _inspect(key_info_spec(complex_box=False))[0]['complexInfo']
        self.assertEqual(info, {'status': 'not_found', 'evidence': None, 'fields': [], 'schedule': [],
                                'inquiry': None})

    def test_other_round_document_gives_no_complex_info(self):
        spec = key_info_spec()
        spec['houseManageNo'] = '9900000002'
        result, _ = _inspect(spec)
        self.assertEqual((result['status'], result['complexInfo']), ('rejected', None))

    def test_complex_info_is_combined_only_when_every_version_agrees(self):
        info = _inspect(key_info_spec())[0]['complexInfo']
        same = {'evidence': [], 'issues': [], 'complexInfo': info}
        self.assertEqual(combine_complex_info([same, copy.deepcopy(same)]), info)
        changed = copy.deepcopy(same)
        changed['complexInfo']['schedule'][-1]['value'] = '2026.10.27.(화)'
        changed['complexInfo']['schedule'][-1]['date'] = '2026-10-27'
        merged = combine_complex_info([same, changed])
        self.assertEqual(merged['status'], 'partial')
        self.assertNotIn('contract', [e['key'] for e in merged['schedule']])
        self.assertEqual(len(merged['fields']), 8)
        # 읽지 못한 판본(정정공고 누락 등)이 있거나 한 판본에만 상자가 있으면 내보내지 않는다.
        self.assertIsNone(combine_complex_info([same, {'evidence': [], 'issues': []}]))
        missing = {'evidence': [], 'issues': [], 'complexInfo': dict(info, status='not_found', evidence=None,
                                                                          fields=[], schedule=[], inquiry=None)}
        self.assertIsNone(combine_complex_info([same, missing]))
        self.assertEqual(combine_complex_info([missing])['status'], 'not_found')
        self.assertIsNone(combine_reviews([])['complexInfo'])


class ResupplyPriceTests(unittest.TestCase):
    def test_resupply_table_confirms_a_plus_b_and_keeps_components(self):
        result, merged = _inspect(key_info_spec(grand_total=False))
        sale = _field(result, 'sale_price', '101동 101호')
        self.assertEqual((sale['status'], sale['value']), ('confirmed', '712345678'))
        self.assertEqual({k: sale['checks'][k] for k in ('base_equals_land_plus_building', 'total_equals_base_plus_extra',
                                                          'total_equals_payment_schedule')},
                         {'base_equals_land_plus_building': 'pass', 'total_equals_base_plus_extra': 'pass',
                          'total_equals_payment_schedule': 'pass'})
        components = {'basis': 'resupply_base_plus_resale', 'items': [
            {'key': 'land', 'won': '300000000'}, {'key': 'building', 'won': '400000000'},
            {'key': 'base_price', 'won': '700000000'}, {'key': 'resale_cost', 'won': '12345678'}]}
        self.assertEqual(_room(merged, '101동 101호')['salePrice']['components'], components)
        for row in result['evidence']:
            self.assertIsNone(_record_problem(row))
        schedule = next(s for s in result['paymentSchedules'] if s['room'] == '101동 101호' and s['item'] == 'sale_price')
        self.assertEqual([i['won'] for i in schedule['installments']], ['71234567', '641111111'])

    def test_any_of_the_three_sums_failing_holds_the_price(self):
        base = ['84A', '101', '101', '300,000,000', '400,000,000', '700,000,000', '12,345,678', '712,345,678',
                '71,234,567', '641,111,111']
        cases = {
            'base': (5, '700,000,001', 'sale_price_component_mismatch', 'base_equals_land_plus_building'),
            'a_plus_b': (6, '12,345,679', 'sale_price_component_mismatch', 'total_equals_base_plus_extra'),
            'payment': (9, '641,111,112', 'sale_price_payment_mismatch', 'total_equals_payment_schedule'),
        }
        for name, (column, value, reason, check) in cases.items():
            with self.subTest(name):
                row = list(base)
                row[column] = value
                result, merged = _inspect(key_info_spec(grand_total=False, price_rows=[row]))
                sale = _field(result, 'sale_price', '101동 101호')
                self.assertEqual((sale['status'], sale['checks'][check]), ('conflict', 'fail'))
                self.assertIn(reason, sale['reasons'])
                held = _room(merged, '101동 101호')
                # 화면이 '판본 차이'가 아니라 표 구성·납부 합계 불일치를 말하도록 원문 사유를 전달한다.
                self.assertEqual(held['salePrice']['reasons'], sale['reasons'])
                self.assertNotIn('components', held['salePrice'])
                self.assertEqual(held['subtotal']['reasons'][:1], ['sale_price_conflict'])
                self.assertIn(reason, held['subtotal']['reasons'])

    def test_vat_column_and_dash_vat_are_still_checked_as_before(self):
        result, merged = _inspect(key_info_spec(price='vat', grand_total=False))
        first, second = (_field(result, 'sale_price', room) for room in ('101동 101호', '101동 102호'))
        self.assertEqual((first['status'], first['value'], second['status'], second['value']),
                         ('confirmed', '700000000', 'confirmed', '720000000'))
        self.assertEqual(first['checks']['total_equals_land_plus_building'], 'pass')
        self.assertEqual(_room(merged, '101동 102호')['salePrice']['components']['items'][2], {'key': 'vat', 'won': '0'})
        self.assertEqual(_room(merged, '101동 101호')['salePrice']['components']['basis'], 'land_building_vat')

    def test_manwon_api_top_amount_truncation_is_not_a_conflict(self):
        # 712,345,678원: 만원 미만 버림 71,234 · 반올림 71,235. 둘 중 하나와 같거나 그보다 크면 단위 차이일 뿐이다.
        for top, relation in (('71,234', 'equal_after_truncation'), ('71235', 'equal_after_rounding'),
                              ('80,000', 'below_top_amount')):
            with self.subTest(top=top):
                result, merged = _inspect(key_info_spec(grand_total=False), top_amount=top)
                sale = _field(result, 'sale_price', '101동 101호')
                self.assertEqual((sale['status'], sale['checks']['within_api_top_amount'],
                                  sale['checks']['api_top_amount_relation']), ('confirmed', 'pass', relation))
                self.assertEqual(_room(merged, '101동 101호')['salePrice']['status'], 'confirmed')
                self.assertNotIn('source_value_conflict', {i['code'] for i in merged['issues']})
        result, merged = _inspect(key_info_spec(grand_total=False), top_amount='71,233')
        sale = _field(result, 'sale_price', '101동 101호')
        self.assertEqual((sale['status'], sale['reasons']), ('conflict', ['sale_price_exceeds_api_top_amount']))
        self.assertEqual(_room(merged, '101동 101호')['salePrice']['reasons'], ['sale_price_exceeds_api_top_amount'])


class SuccessionOptionTests(unittest.TestCase):
    def test_dong_ho_option_table_with_succession_statement_is_required(self):
        result, merged = _inspect(key_info_spec(grand_total=False))
        options = _field(result, 'required_options', '101동 101호')
        self.assertEqual((options['status'], options['value'], options['classification']),
                         ('confirmed', '10000000', 'explicit'))
        self.assertEqual((options['checks']['required_statement'], options['checks']['options_equal_columns_total'],
                          options['checks']['options_equal_payment_schedule']), ('required', 'pass', 'pass'))
        self.assertEqual(_room(merged, '101동 101호')['requiredOptions']['components'], {
            'basis': 'succession_required', 'items': [
                {'key': 'balcony_extension', 'label': '발코니확장비', 'won': '9000000'},
                {'key': 'selected_item', 'label': '선택품목-합성 쿡탑', 'won': '1000000'}]})
        self.assertEqual(_room(merged, '101동 101호')['subtotal']['won'], '722345678')

    def test_option_sums_are_checked(self):
        cases = {'a_plus_b': (5, '10,000,001'), 'payment': (7, '9,000,001')}
        for name, (column, value) in cases.items():
            with self.subTest(name):
                row = ['84A', '101', '101', '9,000,000', '1,000,000', '10,000,000', '1,000,000', '9,000,000']
                row[column] = value
                result, _ = _inspect(key_info_spec(grand_total=False, option_rows=[row]))
                options = _field(result, 'required_options', '101동 101호')
                self.assertEqual(options['status'], 'conflict')
                self.assertIn('option_payment_mismatch', options['reasons'])

    def test_separate_contract_without_succession_is_optional_zero(self):
        result, merged = _inspect(key_info_spec(options='separate', grand_total=False))
        options = _field(result, 'required_options', '101동 101호')
        self.assertEqual((options['status'], options['value'], options['classification'], options['page']),
                         ('confirmed', '0', 'optional_only', 3))
        self.assertEqual(_room(merged, '101동 101호')['subtotal']['won'], '712345678')
        self.assertNotIn('components', _room(merged, '101동 101호')['requiredOptions'])

    def test_vertical_item_table_with_option_amount_column_is_not_read_as_wide(self):
        # 세로 품목표('품목명'·'옵션 금액'·소계 행)는 승계 문구가 있어도 품목 행 합과 소계 행으로만 읽는다.
        result, _ = _inspect(_vertical_spec())
        options = _field(result, 'required_options', '101동 101호')
        self.assertEqual((options['status'], options['value'], options['checks']['options_equal_summary_row']),
                         ('confirmed', '10000000', 'pass'))
        self.assertNotIn('options_equal_columns_total', options['checks'])


def _vertical_spec():
    spec = key_info_spec(price='standard', grand_total=False, complex_box=False)
    spec['tables']['options'] = _table(40, 162, [90, 90, 150, 100, 100, 100], [14, 16, 16, 16], [
        ['동호수', '분류', '품목명', '옵션 금액', '계약금 (계약시)', '잔금 (입주지정시)'],
        ['101동 101호', '바닥', '합성 마루', '6,000,000', '600,000', '5,400,000'],
        [None, '주방', '합성 주방', '4,000,000', '400,000', '3,600,000'],
        [None, '소 계', None, '10,000,000', '1,000,000', '9,000,000'],
    ], [[1, 0, 3, 1], [3, 1, 1, 2]])
    return spec


class GrandTotalTests(unittest.TestCase):
    def test_notice_grand_total_matching_subtotal_is_kept_as_evidence(self):
        result, merged = _inspect(key_info_spec())
        for item in ('sale_price', 'required_options'):
            self.assertEqual(_field(result, item, '101동 101호')['checks']['subtotal_equals_notice_grand_total'], 'pass')
        pages = {(e['item'], e['page']) for e in result['evidence'] if e.get('room') == '101동 101호'}
        self.assertEqual(pages, {('sale_price', 2), ('sale_price', 3), ('required_options', 3)})
        subtotal = _room(merged, '101동 101호')['subtotal']
        self.assertEqual(subtotal['won'], '722345678')
        document = synthetic_document()
        # 카탈로그 소계에는 총액이 일치한 쪽만 교차 근거로 남는다(값을 바꾸지 않는다).
        self.assertEqual(subtotal['crosscheck'], {'kind': 'notice_grand_total', 'evidence': [
            {'document': document['id'], 'version': document['version'], 'page': 3}]})
        sale_row = next(r for r in result['evidence'] if r['item'] == 'sale_price' and r['room'] == '101동 101호'
                        and r['check'] == 'confirmed' and r.get('crosscheck'))
        self.assertEqual(sale_row['crosscheck'], {'kind': 'notice_grand_total', 'pages': [3]})
        schedule = next(s for s in result['paymentSchedules'] if s['room'] == '101동 101호' and s['item'] == 'sale_price')
        self.assertEqual([ref['page'] for ref in schedule['evidence']], [2])  # 납부 근거에는 총액 쪽을 넣지 않는다

    def test_notice_grand_total_mismatch_holds_both_items(self):
        result, merged = _inspect(key_info_spec(grand_values=('722345679', '742345678')))
        for item in ('sale_price', 'required_options'):
            field = _field(result, item, '101동 101호')
            self.assertEqual((field['status'], field['checks']['subtotal_equals_notice_grand_total']), ('conflict', 'fail'))
            self.assertIn('notice_grand_total_mismatch', field['reasons'])
        self.assertEqual(_room(merged, '101동 101호')['subtotal']['status'], 'held')
        self.assertIn('notice_grand_total_mismatch', _room(merged, '101동 101호')['subtotal']['reasons'])
        self.assertNotIn('crosscheck', _room(merged, '101동 101호')['subtotal'])
        self.assertFalse(any('crosscheck' in r for r in result['evidence'] if r.get('room') == '101동 101호'))
        # 102호의 총액 742,345,678원도 732,345,678 + 10,000,000과 같으므로 그대로 확인한다.
        self.assertEqual(_room(merged, '101동 102호')['subtotal']['won'], '742345678')

    def test_without_grand_total_row_nothing_changes(self):
        result, merged = _inspect(key_info_spec(grand_total=False))
        self.assertNotIn('subtotal_equals_notice_grand_total', _field(result, 'sale_price', '101동 101호')['checks'])
        self.assertEqual(_room(merged, '101동 101호')['subtotal']['status'], 'confirmed')
        self.assertNotIn('crosscheck', _room(merged, '101동 101호')['subtotal'])

    def test_malformed_crosscheck_records_are_rejected(self):
        result, _ = _inspect(key_info_spec())
        row = next(r for r in result['evidence'] if r['item'] == 'sale_price' and r.get('crosscheck'))
        self.assertIsNone(_record_problem(row))
        for crosscheck in ({'kind': 'guess', 'pages': [3]}, {'kind': 'notice_grand_total', 'pages': []},
                           {'kind': 'notice_grand_total', 'pages': [3, 3]}, {'kind': 'notice_grand_total', 'pages': [0]},
                           {'kind': 'notice_grand_total', 'pages': [3], 'won': '1'}):
            with self.subTest(crosscheck=crosscheck):
                self.assertEqual(_record_problem(dict(row, crosscheck=crosscheck)), 'crosscheck')
        held = dict(row, check='unverified', won=None, reasons=['sale_price_uncrosschecked'])
        held.pop('components')
        self.assertEqual(_record_problem(held), 'crosscheck')  # 확인되지 않은 값에는 교차 근거를 붙이지 않는다

    def test_crosscheck_is_kept_only_when_every_record_has_it(self):
        result, _ = _inspect(key_info_spec())
        target, notice, models, _ = synthetic_catalog_inputs()
        rows = [r for r in result['evidence'] if r.get('room') in (None, '101동 101호')]
        other = copy.deepcopy(next(r for r in rows if r['item'] == 'required_options'))
        other['page'] = 9
        other.pop('crosscheck')
        merged = normalize_catalog(notice, models, target=target, evidence=rows + [other])
        subtotal = _room(merged, '101동 101호')['subtotal']
        self.assertEqual((subtotal['status'], 'crosscheck' in subtotal), ('confirmed', False))


class CatalogComponentTests(unittest.TestCase):
    def test_malformed_components_or_reasons_are_rejected(self):
        result, _ = _inspect(key_info_spec(grand_total=False))
        row = next(r for r in result['evidence'] if r['item'] == 'sale_price' and r['room'] == '101동 101호')
        self.assertIsNone(_record_problem(row))
        bad = [
            dict(row, components={'basis': 'guess', 'items': row['components']['items']}),
            dict(row, components={'basis': 'resupply_base_plus_resale', 'items': [{'key': 'land', 'won': '1.5'}]}),
            dict(row, components={'basis': 'resupply_base_plus_resale', 'items': []}),
            dict(row, check='unverified', won=None),  # 확인되지 않은 값의 구성은 받지 않는다
            dict(row, reasons=['sale_price_component_mismatch']),  # 확인된 값에는 보류 사유가 없다
            dict(row, check='conflict', won=None, components=None, reasons=['Bad Code']),
        ]
        for record in bad:
            with self.subTest(record=record.get('components') or record.get('reasons')):
                self.assertIsNotNone(_record_problem(record))
        self.assertIsNotNone(_record_problem(dict(row, components={'basis': 'resupply_base_plus_resale', 'items': [
            dict(item, won='1') if item['key'] == 'resale_cost' else item for item in row['components']['items']]})))
        option = next(r for r in result['evidence'] if r['item'] == 'required_options')
        self.assertIsNotNone(_record_problem(dict(option, components={'basis': 'succession_required', 'items': [
            {'key': 'selected_item', 'label': '줄\n바꿈', 'won': '1'}]})))

    def test_components_differing_between_records_are_dropped(self):
        result, _ = _inspect(key_info_spec(grand_total=False))
        target, notice, models, _ = synthetic_catalog_inputs()
        rows = [r for r in result['evidence'] if r.get('room') in (None, '101동 101호')]
        other = copy.deepcopy(next(r for r in rows if r['item'] == 'sale_price'))
        other['page'] = 9
        other['components']['items'][0]['won'] = '300000001'  # 합계는 그대로인 다른 구성(대지비+1, 건축비-1)
        other['components']['items'][1]['won'] = '399999999'
        merged = normalize_catalog(notice, models, target=target, evidence=rows + [other])
        sale = _room(merged, '101동 101호')['salePrice']
        self.assertEqual((sale['status'], 'components' in sale), ('confirmed', False))


@unittest.skipUnless(HAS_FITZ, 'PyMuPDF가 필요하다')
class KeyInfoPdfBytesTests(unittest.TestCase):
    def test_pdf_bytes_give_the_same_key_info(self):
        spec = key_info_spec()
        target, notice, models, _ = synthetic_catalog_inputs()
        catalog = normalize_catalog(notice, models, target=target)
        result = inspect_notice_pdf(build_synthetic_notice_pdf(spec), target=target, catalog=catalog,
                                    document=synthetic_document())
        expected, _ = _inspect(spec)
        self.assertEqual(result['complexInfo'], expected['complexInfo'])
        self.assertEqual(result['complexInfo']['status'], 'confirmed')
        self.assertIn(1, result['pages']['tableScan']['scanned'])
        self.assertEqual([(f['item'], f['room'], f['status'], f['value']) for f in result['fields']],
                         [(f['item'], f['room'], f['status'], f['value']) for f in expected['fields']])


if __name__ == '__main__':
    unittest.main()
