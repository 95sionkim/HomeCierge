# 주변 실거래의 단지·참고 공급면적 근거와 대표 좌표를 자동으로 확보한다

2026-11-26 사용자 결정 Q-38·Q-39 및 2026-11-28 사용자 결정 Q-52(같은 평형 비교·공급면적 참고 표시 분리)를 공고 실행(`kind = "notice"`)과 업로드 보완 실행(`kind = "upload_supplement"`)의 작업자 수집 경로에 연결한 계약이다. [PRD §7.2.3](../prd/01-product-prd.md#723-후보를-선정하고-대상-단지-자체-거래를-구분한다) · [결정 기록](../prd/02-decision-log.md) · [비교 결과 계약](comparison-v1.md)

**이 문서는 구현 계약과 합성 오프라인 검수 범위를 기록한다.** 실제 외부 API를 호출하는 실자료 정확도·연결 가능률 검증과 PRD 수락 기준(A-06~A-57) 통과는 별도 수동 검수 단계다.

## 1. 처리 순서와 지역 경계

공고 수집본(`ingestion/v0`)에서 계약 기간이 확정되고 선택한 주택형(`HOUSE_TY`)의 대상 평형(전용면적 정수부)이 확인되었으며 기존 등록 근거가 없으면, 작업자는 비교 계산 직전에 자동 근거를 구성한다(Q-52에 따라 공고 PDF 공급면적 원문 대조를 비교 전제 조건으로 요구하지 않는다). 대상 평형을 읽을 수 없으면 불필요한 외부 근거 조회를 수행하지 않고 `target_area_class_unverified` 보류 흐름을 유지한다.

1. **출처 권한 조회**: `read_auto_evidence_permissions`로 `public.source_registry`의 현재 허용 상태(`applyhomeApt`, `applyhomeRemainder`, `moisRegions`, `kakaoRuntime`, `kakaoStorage`)를 읽기 전용으로 확인한다. 레지스트리 값은 변경하지 않는다.
2. **공유 캐시 우선 조회**: `read_auto_evidence_cache`로 유효 기한이 남아 있고 출처 권한을 통과한 시·군·구 법정동 사전과 대상 평형 단지·좌표 캐시를 먼저 읽는다. 법정동 사전이 캐시에 없을 때만 행정안전부 법정동코드 전체자료(ZIP/TSV)를 적재한다.
3. **우선 지역·같은 평형 거래 묶기**: 국토부 거래의 읍·면과 리를 붙인 이름은 행안부 원장의 리 코드와 그 상위 읍·면 이름을 함께 대조한다. 공식 법정동코드로 대상 공고가 속한 같은 법정동·읍·면 거래 중 대상과 **같은 평형(전용면적 정수부)** 거래만 먼저 묶는다(다른 평형 거래는 조기 제외해 청약홈 조회를 생략하며, 전용면적 미확인 행은 보류로 남긴다). 아파트 매매(`apt_trade`)는 `aptSeq` 기준으로 묶고 같은 `aptSeq` 안의 법정동·단지명·지번·도로명 충돌은 `complex_identifier_conflict`로 보류한다. `aptSeq`가 없는 분양권·입주권(`apt_rights`)은 검증된 법정동·지번·단지명이 일치하는 매매 단지에 합쳐 고유 단지로 집계하거나 별도 권리 그룹으로 묶는다.
4. **청약홈 공고·주택형 참고 공급면적 대조(Q-38·Q-52)**: 같은 평형 단지별로 청약홈 APT 분양정보(`applyhome_apt`)와 무순위·잔여세대(`applyhome_remainder`)에서 도로명+건물번호, 법정동+지번, 단지명 순으로 후보 공고를 조회한다. **단지명 검색은 후보 탐색에만 사용하며**, 공고의 공급위치(`HSSPLY_ADRES`)가 행정안전부 법정동코드 기준 같은 시·군·구·법정동에 속하고 단지의 도로명+건물번호 또는 법정동+지번(본번·부번)과 정규화 일치할 때만 같은 단지로 인정한다(A-08). 공급면적 대응 결과는 **참고 표시 전용(`supplyAreaReferences[평형]`)** 이며 비교 포함 여부와 순위를 막지 않는다.
5. **확대 지역 조건부 조회**: 모든 월·출처 수집이 완전하고(`complete`/`empty`), 지역 미배정 행·전용면적 미확인 행·단지 식별 충돌이 없고, 우선 지역의 같은 평형 주변 후보가 0개일 때만 확대 지역(구가 있으면 같은 구, 없으면 같은 시·군)의 거래 근거를 추가 조회한다(A-05·A-06·A-55).
6. **대표 좌표 확인(Q-39·Q-60)**. 같은 평형 후보가 있으면 공고와 각 단지의 도로명주소 또는 지번을 카카오 로컬에서 확인한다.
7. **원자 저장과 재계산 재사용**: `finish_notice_with_evidence`(작업자는 같은 본문을 단일 `json` 인자로 받는 `finish_notice_with_evidence_json`으로 호출한다. [분석 실행](analysis-runs.md))가 수집본, `comparison-evidence/v1`, 근거 메타데이터(`comparison-evidence-meta/v1`), 비교 결과(`comparison/v1`), 납부 일정을 한 트랜잭션에 저장하고 `comparison_evidence_pinned = true`로 고정한다. 이후 같은 수집본의 기간·조건 변경 재계산(`kind = "snapshot"`)은 외부 API를 다시 호출하지 않고 저장된 `comparison_evidence`를 재사용한다.

## 2. 평형 단위 참고 공급면적 규칙과 상태(Q-38·Q-52)

구현: [complex_evidence.py](../../scripts/complex_evidence.py)

인정된 모든 공고의 주택형 API(`applyhome_apt_model`, `applyhome_remainder_model`)에서 `HOUSE_TY`(예: `084.7450D` → 전용 `84.7450` → 평형 `84`)와 `SUPLY_AR`를 십진수(`Decimal`)로 읽는다.

- 같은 단지 공고의 주택형 중 거래와 **같은 평형(전용면적 정수부)** 인 주택형들의 `SUPLY_AR`를 모은다.
  - 고유 공급면적이 **하나**면 `status = "single"`(`m2`, `minM2`, `maxM2`, `evidence`)로 참고 표시한다.
  - 고유 공급면적이 **여럿**이면 최소~최대 범위를 `status = "range"`(`m2: null`, `minM2`, `maxM2`, `evidence`)로 참고 표시한다.
  - 공고가 없거나 주소가 일치하지 않거나 같은 평형 주택형이 없거나 조회 실패·예산 초과이면 `status = "unavailable"`(`reasonCode`, `evidence` 생략)로 **참고값 없음** 처리하며, 거래를 비교에서 보류하지 않는다.
- `supplyAreaReferences`의 `evidence`에는 대조한 공고 번호쌍(`HOUSE_MANAGE_NO/PBLANC_NO`), 주택형, 출처 API, 관측 시각이 남는다.
- 대상 단지 자체 거래도 같은 규칙으로 참고 공급면적을 붙이며, 주변 비교 단지 수와 우선 지역 정상 0개 판정에서 분리해 `targetReferences`로 보낸다.

| 상태·사유 코드(`metadata.complexes[]`) | 의미 | `comparison/v1` 결과에서의 처리 |
| --- | --- | --- |
| `supplyAreaReferenceStatus = "single"` | 같은 평형 주택형의 공급면적이 하나로 일치 | 비교 포함 · 참고 공급면적 단일값 표시 |
| `supplyAreaReferenceStatus = "range"` | 같은 평형에 서로 다른 공급면적 주택형이 2개 이상 존재 | 비교 포함 · 참고 공급면적 최소~최대 범위 표시 |
| `unavailable` (`notice_not_found` / `complex_identity_mismatch` / `area_class_not_found` / `lookup_failed` / `lookup_budget_exceeded`) | 공고 부재·주소 불일치(A-08)·같은 평형 주택형 없음·청약홈 조회 실패·예산 도달 | 비교 포함 유지 · 참고 공급면적 없음(보류 아님) |
| `status = "held"`, `reasonCode = "complex_identifier_conflict"` | 같은 `aptSeq` 안의 주소·단지명 충돌 또는 서로 다른 `aptSeq`의 주소 충돌 | `trade_link_conflict` 보류 (정상 0개·확대 차단 유지) |

## 3. 단지 대표 좌표와 출처 권한(Q-39)

구현: [complex_coordinates.py](../../scripts/complex_coordinates.py)

- 카카오 로컬 주소 검색을 `analyze_type=exact`, `size=2`로 요청하고 전체 결과가 하나인지 확인한다.
- 도로명주소는 도로명·건물 본번·부번과 법정동 코드가 일치하는 지상 건물의 도로명주소 좌표를 쓴다. 도로명주소가 없을 때는 법정동·리 코드, 지번 본번·부번, 산 여부를 모두 확인하고 지번 주소의 좌표를 쓴다.
- 공고의 ‘단일 지번 + 일원’은 명시된 지번을 기준점으로 쓴다. 복수 지번·블록만 있는 주소·일대·인근 표기, 복수 응답, 서로 다른 식별자는 보류한다.
- 확인된 거리에는 `targetAddressBasis`와 `candidateAddressBasis`로 각 단지가 사용한 주소 체계를 기록한다. 원좌표 보관은 Q-44에 따른다.
- `KAKAO_REST_API_KEY`가 없으면 실행 오류가 아니라 `kakao_key_missing` 좌표 미확인으로 둔다. 미확인 거리는 0으로 채우지 않으며, 후보가 2개 이상일 때 거리를 확인할 수 없으면 `compare_trades.py`가 `straight_line_distance_unverified` 보류와 `rankingComplete = false`를 반환한다.

| `source_registry`의 `kakao_address` 상태 | 실행 중 거리 계산 | 공유 캐시(`complex_evidence_cache`) 및 `comparison_evidence` 저장 |
| --- | --- | --- |
| `display_permission = 'allowed'`, `storage/reuse != 'allowed'` (기본 보수 상태) | 실행 메모리 안에서만 좌표를 사용해 직선거리(출처·조회 시각 포함)를 `comparison/v1`에 기록 | 원좌표(위·경도)를 저장하지 않음(`strip_kakao_coordinates`), 캐시 저장은 DB가 `42501`로 차단 |
| `storage = reuse = display = 'allowed'` (별도 약관 확인·승인 후) | 실행 중 거리 계산 | `comparison_evidence`와 공유 캐시(`kakao_road_coordinate`, 관측 시각·만료 기한 포함)에 저장·재사용 |
| `display_permission != 'allowed'` | 조회하지 않음(`coordinate_source_restricted`) | 저장하지 않음 |

> **재계산 시 주의**: `kakao_address`의 저장·재사용이 허용되지 않은 상태에서는 `private.comparison_evidence`에 원좌표가 남지 않는다. 따라서 같은 수집본으로 조건 변경 재계산(`kind = "snapshot"`)을 수행할 때 외부 API를 다시 호출하지 않으므로, 후보가 2개 이상인 경우 직선거리 순위는 `straight_line_distance_unverified`(`rankingComplete = false`)로 보류된다. 2026-11-27 카카오 개발자 운영정책(2026-04-20 시행) 제5조 제20호·제30호를 확인해 좌표를 저장·재사용하지 않기로 했다(Q-44, D-07 일부 결정). 그래서 `kakao_address`의 저장·재사용 권한은 바꾸지 않는다. [출처별 약관 검토](be-01-evidence.md#5-v4--출처별-이용-조건) · [데이터 관리](../data-handling.md)

## 4. 호출 상한·공유 캐시·DB 계약

마이그레이션: [20261126150000_auto_comparison_evidence.sql](../../supabase/migrations/20261126150000_auto_comparison_evidence.sql) · [20261128100000_area_class_comparison.sql](../../supabase/migrations/20261128100000_area_class_comparison.sql)

- **기본 호출 상한**: 다른 평형 거래 조회를 건너뛰게 됨에 따라 공고 실행당 청약홈 참고 공급면적 조회 기본 상한을 최대 **60회**(`evidenceApplyhomeRequests`, 기존 120회에서 축소, 요청당 최대 5페이지), 카카오 로컬 주소 검색 최대 30회(`evidenceKakaoRequests`)로 둔다. 청약홈 상한 도달 시 참고 공급면적만 `unavailable`(`lookup_budget_exceeded`)로 두고 비교 포함은 유지하며, 카카오 상한 도달 시 미확인 단지를 `coordinate_budget_exceeded`로 둔다. 실제 호출 수·캐시 적중 수·상한 도달 여부는 `private.comparison_evidence.metadata`(`comparison-evidence-meta/v1`)에 기록한다.
- **공유 캐시 테이블**: `private.legal_region_locality_cache`(행안부 법정동 사전, 기본 TTL 30일)와 `private.complex_evidence_cache`(단지별 `applyhome_supply_area`·허용 시 `kakao_road_coordinate`, 기본 TTL 7일, 최대 90일 제한). 두 테이블 모두 `user_id`·`analysis_id` 등 사용자 식별자를 두지 않고 RLS를 활성화하며 `service_role` 전용 RPC(`read_auto_evidence_cache`, `upsert_auto_evidence_cache`)로만 접근한다. 조회·저장 시마다 `source_registry`의 저장·재사용·표시 허용과 만료 기한(`expires_at > now()`)을 다시 검사하며 원문 페이로드 키는 차단한다.
- **원자 저장과 삭제 연쇄**: `finish_notice_with_evidence`는 수집본·`comparison_evidence`·`comparison_results`·납부 일정을 한 트랜잭션에 기록한다. 사용자가 업로드 보완 파일 1건을 삭제하면(A-56) 파생 스냅샷·비교 근거·비교 결과는 외래 키로 연쇄 삭제되지만, 사용자 식별자가 없는 공유 캐시는 영향받지 않는다.

## 5. 수동 실검수 도구 (기본 검사에서 실행하지 않음)

실제 공공데이터·카카오 API를 호출하는 수동 검수 도구로 [verify_auto_evidence.py](../../scripts/verify_auto_evidence.py)를 제공한다. 기본 테스트와 CI에서는 실행하지 않으며, 총괄이 사용자 승인과 이용 조건·호출 상한을 확인한 뒤 수동 실행한다.

```sh
# 과천 갈현동 사례 공고(2024930022, 모집공고일 2024-04-18, 지역코드 41290) 수동 실검수 예시
python3 scripts/verify_auto_evidence.py --live \
  --max-applyhome-calls 30 \
  --max-kakao-calls 15
```

- **필수 환경변수**: `DATA_GO_KR_SERVICE_KEY` (청약홈·실거래 API).
- **선택 환경변수**: `KAKAO_REST_API_KEY` (없으면 좌표 미확인 상태로 검수 요약만 출력).
- **호출 상한**: 기본 청약홈 30회(허용 범위 1~60), 카카오 15회(허용 범위 0~30). `--live` 없이는 외부 요청을 보내지 않는다.
- **출력 정제**: 응답 원문, API 키, 인증 헤더, 원좌표(위·경도)를 출력하지 않고 호출 수, 단지별 평형·참고 공급면적·좌표 상태·사유 코드, 비교 통계 요약(`auto-evidence-verification/v1`)만 JSON으로 출력한다.
- 공식 공고 PDF 대조까지 포함할 때는 `--allow-official-pdf`, 미리 내려받은 행안부 법정동 파일을 쓸 때는 `--region-codes-file`과 `--region-codes-sha256`을 지정한다.

### 과천 갈현동 실검수 (2026-11-27, Q-52 이전 ±5% 기준 기록)

사용자 승인을 받아 총괄이 개발 Mac에서 `--live --allow-official-pdf --max-applyhome-calls 40 --max-kakao-calls 15`로 한 번 실행했다(PDF 대조 없이 먼저 한 번 실행했을 때는 대상 공급면적이 확인되지 않아 비교가 `unavailable`이었다). 대상은 과천 르센토 데시앙 84B(공고 `2024930022`), 기준일 2026-11-27, 계약일 2025-11-28~2026-11-27이다. 응답 원문·키·원좌표는 저장하지 않았다.

| 항목 | 결과 |
| --- | --- |
| 호출 | 청약홈 40회(상한 도달), 카카오 3회, 행안부 법정동 자료 1회 |
| 우선 지역 판정 | 갈현동 `4129010300`, 매매 후보 확인(`candidates_found`), 분양권·입주권 정상 0개, 확대 없음 |
| Q-38 자동 대응 | 단지 2곳에서 공급면적 확인. `41290-455`(과천 푸르지오 라비엔오)의 전용 84.745㎡ → 공급 110.3239㎡는 공고 `2022930014`·`2023930016`에서 같은 값이며 2026-11-22 수작업 검산값과 같다 |
| 비교 단지 | `41290-480` 공급 109.6339㎡(차이 0.1763㎡, 직선 275.0m), 매매 4건 최저 19억·중위 19억·최고 19억 1천만 원 / `41290-455` 공급 110.3239㎡(차이 0.5137㎡, 직선 285.4m), 매매 4건 최저 20억 5천만·중위 20억 7천만·최고 21억 원 |
| 남은 보류 | 공급면적 미확인 거래 12건(공고 없음·주택형 없음), 호출 상한으로 보류한 단지 1곳. 그래서 결과는 `partial`이고 순위는 미완료(통계는 잠정)다 |
| 좌표 | 대상과 두 비교 단지 좌표 확인(카카오 3회). 운영정책에 따라 저장하지 않았다(Q-44) |

이전 수작업 검산은 같은 동 매매 25건 중 1건만 연결했다. 이번 자동 실행은 두 단지 8건을 연결했다. 두 단지의 거래별 가격·건수는 원문과 따로 수작업 대조하지 않았으며, 한 사례의 결과로 다른 지역의 연결률을 일반화하지 않는다.

## 6. 오프라인 합성 검수 범위

네트워크와 인증값 없이 아래 합성 검사를 제공한다. 실제 API 응답 원문은 저장소에 넣지 않는다.

- 합성 픽스처: [auto-evidence-gwacheon-synthetic.json](../../tests/fixtures/auto-evidence-gwacheon-synthetic.json) (과천 갈현동 84D 전용 84.7450㎡ → 공급 110.3239㎡ 3개 공고 일치 사례를 본뜬 합성 자료)
- Python 단위·작업자 검사: [test_auto_evidence.py](../../scripts/test_auto_evidence.py) (Q-38 전 분기, Q-39 전 분기, A-05·A-06·A-08·A-21·A-22·A-23·A-53·A-55 경계, 행안부 ZIP/CP949 적재, RTMS 공백 필드, 권리 거래 합산, 호출 상한·캐시 적중, 공고·업로드 보완·스냅샷 재계산, 작업자 선택 카카오 키, 수동 CLI 가드)
- DB(PGlite) 권한·캐시·원자 저장·A-56 연쇄 삭제 검사: [auto-comparison-evidence.test.mjs](../../tests/database/auto-comparison-evidence.test.mjs)
