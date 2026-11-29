# 개발 시작 안내

## 현재 개발 자산을 확인한다

서울 Supabase 개발 DB와 보호된 Vercel Preview API를 사용한다. 공고·주택형·실거래를 정규화하고, 조회 조건과 결과를 분석별로 저장해 다시 읽을 수 있다. 비공개 PDF의 등록·삭제와 사용자별 접근은 두 시험 계정으로 검수한다. 분석을 접수하면 작업자가 수집본과 근거를 대조해 지역, 비교 단지, 거래 종류별 가격과 보류 사유를 저장한다. 로컬에서 `python3 scripts/run_analysis_worker.py --demo`로 합성 공고 한 건을 재현할 수 있다. [비교 결과 계약](api/comparison-v1.md) · [수집 결과와 파일 저장 계약](api/ingestion-storage.md)

DB·배포 작업은 [인프라 준비](infrastructure.md), 화면 팀의 연결은 [인계 계약](frontend-handoff.md)을 따른다. Node.js 26에서 `npm ci`, `npm run build`, `npm test`, `npm run test:db`로 새 기반을 검사한다. 기본 검사는 실제 클라우드 계정·인증값 없이 실행한다.

2026-11-11의 **기초 개발 우선 실행 순서·첫 작업 5개·실자료 검증과 전체 수락 배치**는 [전체 개발 계획](development-plan.md)을 따른다. 화면은 별도 제작하며 API·정규화·DB·작업 실행과 최소 분석 결과를 먼저 연결한다. 이 문서는 실행 명령과 자산·요구 확인용 안내로 유지한다.

`npm run dev`는 `http://127.0.0.1:3001`에서 배포와 같은 요청 처리기를 실행한다. 인증 DB 조회에는 `.secrets/backend.env`의 연결값이 필요하다. Git 자동 배포는 아직 연결하지 않았으므로 클라우드 프로젝트 생성과 저장소 반영을 구분한다.

기준 문서는 사용자 결정을 반영한 [현행 PRD](prd/01-product-prd.md)이다. 지역 정책은 동·읍·면 우선→전체 정상 0개이면 구 또는 구 없는 시·군 확대다. `validate_comparable_links.py`의 5km·전용면적 ±1㎡는 역사적 시험 조건이며 현행 구현으로 사용하지 않는다.

## 첫 실행을 완료한다

아래 Python 검사는 표준 라이브러리로 실행한다. 로컬 인계 검사는 Python 3.9.6에서 실행하며, GitHub Actions는 Python 3.11·3.13을 대상으로 한다. 지원 런타임의 제품 정책은 아직 미정이다.

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m unittest discover -s scripts -p 'test_*.py' -v
python scripts/check_repository.py
python -m compileall -q scripts
python scripts/collect_recent_trades.py --probe apt_trade --lawd-cd 11215 --start 202511 --end 202610 --dry-run
```

Python 검사에서는 합성 자료로 수집·주소 판정과 조회·가져오기·월별 수집 경로의 인증값 처리를 확인한다. `--dry-run`의 12개월은 과거 수집 범위를 재현하는 예시다. 제품에서는 조회일까지 최근 1년에 걸치는 계약월을 당월까지 수집하고 실제 계약일로 필터링한다.

실제 호출 설정은 [API 안내](api/README.md)를 따른다. `--check-config`는 설정 유무만 확인하며 인증 성공을 검증하지 않는다. 자동 검사에 실제 키를 등록할 필요가 없다.

실제 Supabase Auth·PostgREST·Storage 통합 검사는 `npm run test:auth`로 실행한다. 기본 DB 검사(`npm run test:db`)는 PGlite 합성 Auth 검사이므로 실제 Auth 통합 검사와 구분한다. `SUPABASE_URL`·`SUPABASE_PUBLISHABLE_KEY`·`SUPABASE_WORKER_KEY`(서울 개발 프로젝트 대상이면 `APP_ENV=development` 포함)를 해당 프로세스에만 주입하며 외부 API는 호출하지 않는다.

```sh
npm run test:auth
npm run test:auth -- --saved-reports
npm run test:auth -- --data-deletion
npm run test:auth -- --chat-home
npm run test:auth -- --condition-changes
npm run test:auth -- --upload-supplement
npm run test:auth -- --agent-replies
npm run test:auth -- --chat-agent
npm run test:auth -- --auto-evidence
```

로컬에서 전체 Supabase 스택을 띄우려면 Docker가 필요하며, Docker가 없는 환경에서는 로컬 문법 검사(`node --check scripts/smoke_*.mjs`)와 오프라인 기본 검사를 먼저 확인하고 실제 Auth 실행은 GitHub Actions의 [Supabase 통합 워크플로](../.github/workflows/supabase-integration.yml) 또는 격리된 서울 개발 프로젝트에서 수행한다. 세부 확인 항목과 정리 절차는 [인프라 준비 §5](infrastructure.md#5-재현-가능한-로컬-검사를-실행한다)에 기록한다.

## 코드 역할을 구분한다

| 파일을 찾는다 | 재사용할 역할을 확인한다 | 실행 조건을 확인한다 |
| --- | --- | --- |
| `scripts/probe_apis.py` | 공식 호스트 제한, 인증값 제거, JSON/XML 해석, 오류·정상 0건 구분 | 실호출에는 서비스 인증값 필요 |
| [공고·실거래 재생](api/ingestion-v0.md) · `scripts/replay_ingestion.py` | 공고·주택형·문서 근거와 지역·계약월별 거래를 조회해 정규화한다 | 기본 실행은 합성 자료와 Python 표준 라이브러리 사용 |
| `scripts/collect_recent_trades.py` | 월·페이지 완전성, 만원→원, 계약일·해제·권리 종류 정규화 | `--dry-run`은 무호출; 실제 수집은 공공 API 키 필요 |
| [분석 실행기](api/analysis-runs.md) · `scripts/run_analysis_worker.py` | 대기 작업 인수·입력 준비·임대 확인 후 저장 | 개발 DB와 전용 작업자 프로세스 |
| `scripts/store_api_key.py` | 숨김 입력, 키별 로컬 파일 저장 | 대화형 터미널에서만 사용 |
| `scripts/import_api_response.py` | 직접 저장한 공식 응답을 출처·해시와 등록 | 보관 권한을 확인한 로컬 파일 필요 |
| `scripts/extract_notice_pdf.py` | PDF 페이지·표·셀·현재 공고 식별 문장 추출 | 로컬 PDF와 선택 의존성 필요 |
| `scripts/validate_api_evidence.py` | 과거 19응답의 162개 검사 | 원 프로젝트의 비공개 증거 필요 |
| `scripts/validate_pdf_supplement.py` | 과거 PDF/API 병합 72개 검사 | 원 PDF·추출·검수·API 자료 필요 |
| `scripts/validate_additional_services.py` | 과거 법령·교통·뉴스 80개 검사 | 비공개 증거와 이용 조건 확인 필요 |
| `scripts/validate_comparable_links.py` | 과거 반경 연결 재현, 지역·지번·도로주소 함수 | 전체 실행은 비공개 증거 필요; 경계 함수 테스트는 독립 실행 |
| `scripts/test_*.py` | 부분 수집·취소·권리 종류·주소 오연결 방지 | 합성 자료, 키·네트워크 불필요 |

전체 서비스용 재시도·동시성·캐시·쿼터·운영 로그는 아직 설계되지 않았다. 수집 완료는 조회 시점의 해당 요청 범위가 완료됐다는 뜻이며 지연 신고·정정 종료나 최종 비교 가능을 뜻하지 않는다.

BE-01에서는 원본 응답으로 거래 수와 상태를 해석하고, 보관할 사본에서 인증값 반향을 가린다. 저장한 응답을 다시 읽은 결과와 `parsed.json`이 일치하는지, 저장한 바이트가 정제 사본 해시와 일치하는지를 회귀 검사한다. 과거 5km 연결기의 누락 ID 정렬 결함은 그 도구를 재사용하기 전의 별도 과제다. [원 리뷰 기록](prd/03-review-resolution.md) · [응답 정제 회귀 검사](../scripts/test_credential_sanitization.py)

## 기능별 요구와 완료 조건을 확인한다

아래는 기능별 확인표이며 구현의 선후 순서가 아니다. 실제 착수는 [전체 개발 계획 §10](development-plan.md#10-첫-작업을-다섯-묶음으로-실행한다)의 BE-01~BE-05를 따른다. PRD의 결정과 연결해 변경 이력을 남기고 미정값을 확정하지 않는다.

| 과제를 진행한다 | 만들 결과를 정한다 | 선행 결정과 완료 조건을 확인한다 |
| --- | --- | --- |
| 비교 성립·사용자 흐름 | 대표 공고의 수작업 결과와 공급면적·권리 식별·지역 코드의 근거 표 | D-01·D-02. 연결 성공/보류와 분모를 기록하고 D-05 사용자 이해·보완 부담 확인을 초기 화면 설계와 병행 |
| 데이터 계약 | 공고·주택형·분석 조건·거래 스냅샷·단지 연결의 스키마, 공식 PDF 자동 확보·업로드 보완·값별 자동 점검 | R-01~R-03·R-06~R-09. 출처·단위·충돌·완료 상태 보존. A-30~A-32·A-59와 유형별 자동 점검 검증 |
| 지역 상태 흐름 | 동·읍·면→구 또는 시·군, 전체 5개 자동/직접 선정, 같은 평형(전용면적 정수부, Q-52)·직선거리, 최소 1건·자체 거래·기간·호실 가격 | D-01~D-03. A-03~A-13·A-21~A-26·A-39~A-42·A-53~A-55·A-57을 현행 정책으로 검증 |
| 첫 화면 흐름 | 시·군·구·예산과 선택 희망 평형(주거전용면적, Q-53)·입주 월 범위→접수일 정렬·충족/확인 필요 목록→한 공고·한 주택형 분석 | R-11·R-15·D-04. 같은 주택형·호실에서 모든 조건을 충족하는 항목 확인. A-18~A-20·A-27~A-29·A-33~A-35·A-47~A-50 검증 |
| 대화·프로필·보고서 저장 | 첫 로그인·계정 격리·기기 간 복원·공유/분석별 입력 분리·삭제·보고서 PDF와 설명 일치 | D-06. A-15~A-17·A-43~A-45·A-51·A-56·A-58, 승인·보존·삭제 상태와 출력 정합성 검증 |
| 보조 기능·운영 | 보유·추가 자금과 확정/예상 구분·납부 대조, 법령 근거, 대중교통·도보·자동차 경로 및 배포 준비 | R-16~R-18·A-36~A-38·A-46·A-52. 자동차 경로 소스·연동과 D-04·D-06·D-07의 운영 조건 검증. 기존 API 성공을 자동차·전체 운영 승인으로 확대하지 않음 |

DB·배포 기반은 Supabase·Vercel로 정했고 화면 프레임워크는 미정이다. 운영 LLM은 [PRD §7.6의 모델 비교](prd/01-product-prd.md#76-llm-선택과-비교-기준) 후 결정한다. 출처·단위·실패 상태의 계약과 사용자 흐름 설계는 계속 보완한다. 공급면적 차이 우선·직선거리 차순위를 유지한다. 대표 좌표·완전 동률·거리 미확인 등 미정 세부 기준은 D-03에서 정하며 과거 5km 도구의 반경 제한을 그대로 채택하지 않는다.

## 변경을 검토한다

요구 변경은 관련 R/D/A를 함께 수정하고 미정 결정의 채택 근거를 남긴다. 코드 변경에는 해당 실패·경계 동작을 검증하는 테스트를 적용한다. 제품 수락 기준 59개는 아직 통과한 제품 테스트가 아니며 구현과 함께 별도 검수한다. 소스별 보관·PDF 내보내기 조건, 자동차 경로와 대표 사용자 검토는 [PRD §6.2의 출시 전 검증 항목](prd/01-product-prd.md#62-구현-순서와-출시-전-검증)에 따라 근거를 남긴다.

실제 키·원자료·보고서 생성물은 커밋하지 않는다. 제3자 데이터의 출처·재사용 조건은 [데이터 관리 안내](data-handling.md)에서 확인한다. GitHub Actions의 Action 버전은 [checkout](https://github.com/actions/checkout)·[setup-python](https://github.com/actions/setup-python) 공식 사용법을 참고했다.
