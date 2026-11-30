"""합성 법정동 원장과 거래만으로 자동 근거 및 비교 엔진의 관할 대조를 검증한다."""
import unittest

from compare_trades import _observed_region, _regions
from complex_evidence import LegalRegionCatalog, _build_region_index, _trade_locality


TSV = (
    '법정동코드\t법정동명\t폐지여부\n'
    '4900000000\t합성도\t존재\n'
    '4912300000\t합성도 별빛군\t존재\n'
    '4912310800\t합성도 별빛군 솔샘동\t존재\n'
    '4912324100\t합성도 별빛군 푸른읍\t존재\n'
    '4912324101\t합성도 별빛군 푸른읍 가람리\t존재\n'
    '4912324102\t합성도 별빛군 푸른읍 버들리\t존재\n'
    '4912336200\t합성도 별빛군 노을면\t존재\n'
    '4912336201\t합성도 별빛군 노을면 가람리\t존재\n'
    '4912336202\t합성도 별빛군 노을면 새들리\t폐지\n'
)


class TradeLocalityTests(unittest.TestCase):
    def setUp(self):
        catalog = LegalRegionCatalog.from_mois_tsv_text(TSV)
        regions = catalog.localities_by_sgg['49123']
        _, self.build_codes, self.build_names = _build_region_index(regions)
        _, self.compare_codes, self.compare_names, unresolved = _regions({'regions': regions})
        self.assertEqual(unresolved, [])

    def assertLocality(self, code, name, expected, *, source='apt_trade', reported='49123'):
        identifiers = {'sggCd': reported, 'umdCd': code, 'umdNm': name}
        self.assertEqual(_trade_locality(source, '49123', identifiers, self.build_codes, self.build_names), expected)
        self.assertEqual(_observed_region(source, '49123', identifiers, self.compare_codes, self.compare_names), expected[0])

    def test_qualified_ri_confirms_only_the_official_township_and_exact_ri_code(self):
        with self.subTest('읍+리'):
            self.assertLocality('24101', '푸른읍 가람리', ('4912324100', '가람리'))
        with self.subTest('면+리 및 공백'):
            self.assertLocality('36201', ' 노을면  가람리 ', ('4912336200', '가람리'))
        with self.subTest('동 및 리 단독명은 기존 방식대로 확인'):
            self.assertLocality('10800', '솔샘동', ('4912310800', None))
            self.assertLocality('24101', '가람리', ('4912324100', '가람리'))

    def test_conflicts_and_partial_names_remain_unverified(self):
        for code, name in (
            ('24101', '노을면 가람리'),              # 같은 리라도 코드와 다른 공식 관할
            ('24101', '푸른읍 버들리'),              # 같은 읍이라도 코드와 다른 리
            ('24101', '푸른읍'),                    # 읍만으로 리 코드를 교차 확인할 수 없음
            ('24100', '푸른읍 가람리'),              # 읍 코드가 하위 리 코드로 대체되지 않음
            ('24101', '다른시 푸른읍 가람리'),       # 주소 꼬리표만 일치시키지 않음
            ('36202', '노을면 새들리'),              # 폐지된 리
            ('99999', '푸른읍 가람리'),              # 알려지지 않은 코드를 이름으로 덮지 않음
            (24101, '푸른읍 가람리'),                # 문자열 코드의 자리와 형식 보존
            (None, '가람리'),                       # 읍과 면에 동명의 리가 모두 존재
        ):
            with self.subTest(code=code, name=name):
                self.assertLocality(code, name, (None, None))
        self.assertLocality('24101', '푸른읍 가람리', (None, None), reported='49124')

    def test_missing_trade_code_requires_a_unique_official_name(self):
        self.assertLocality(None, '푸른읍 가람리', ('4912324100', '가람리'))
        self.assertLocality(None, '노을면 가람리', ('4912336200', '가람리'), source='apt_rights')
        self.assertLocality(None, '가람리', (None, None), source='apt_rights')


if __name__ == '__main__':
    unittest.main()
