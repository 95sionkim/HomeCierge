# 개발 Mac에서 청약 목록·분석·삭제·에이전트 작업 운영

개발 프로젝트 `homecierge-dev`(`jcaelooqogosbzrfyrhe`)와 운영 프로젝트 `homecierge-prod`(`rwomqnyhqpnejytdzwfn`)의 목록 갱신, 분석 실행, 삭제 정리, 에이전트 응답 작업자는 모두 **개발 Mac의 독립된 macOS 로그인 서비스**로 실행한다. `launchd`가 로그인 때 시작하고 프로세스가 종료되면 다시 띄운다. Mac이 켜져 있고 사용자가 로그인한 동안 동작하며, 잠들어 있으면 깨어난 뒤 처리를 재개한다. [Apple의 launchd 실행 안내](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html)

개발 서비스와 운영 서비스는 `launchd` 라벨, 플리스트, 상태 파일, 작업자 키, 릴리스 경로가 완전히 분리되어 서로 덮어쓰지 않는다. 운영 작업자는 Vercel 함수 환경(`VERCEL_ENV`·`VERCEL_TARGET_ENV` 값이 있는 프로세스)에서 실행되지 않으며, `WorkerRpc`는 `APP_ENV=development`+(로컬 또는 개발 프로젝트 주소)와 `APP_ENV=production`+운영 프로젝트 주소(`https://rwomqnyhqpnejytdzwfn.supabase.co`, HTTPS 443) 두 조합만 허용하고 교차 조합은 거부한다. **실제 운영 서비스 설치와 운영 키 등록은 총괄이 수행한다.**

| 역할 (`--role`) | 개발 서비스 (`--environment development`, 기본) | 운영 서비스 (`--environment production`) | 처리 시점 및 동작 |
| --- | --- | --- | --- |
| `directory` | `kr.homecierge.development.notice-directory` | `kr.homecierge.production.notice-directory` | 매일 한국 시각 09:00과 17:00 두 회차(Q-69), 각 회차 시각부터 30초 안에 확인(대기 주기 30초). 두 아파트 공고 목록에서 전체 기간을 먼저 갱신하고, 60초 이상 걸린 시도마다 최근 60일과 최근 30일을 차례로 적용한다. 회차마다 한 번만 실행한다. 회차 시각을 놓치면 깨어난 뒤 그날 이미 시작한 가장 최근 회차 하나만 실행한다(예: 18:30에 깨어나면 17:00 회차 한 번). 전날 놓친 회차는 다음 날 09:00 회차가 대신한다. 수집이 불완전하면 최근 정상 게시본을 유지한다. |
| `worker` | `kr.homecierge.development.notice-worker` | `kr.homecierge.production.notice-worker` | 대기열이 비면 5초마다 조회. 새 분석을 한 건씩 임대한다. 완료 뒤 곧바로 다음 실행을 확인한다. 실행 상태와 결과는 소유자 API에서 조회한다. |
| `deletion` | `kr.homecierge.development.data-deletion` | `kr.homecierge.production.data-deletion` | 대기열이 비면 30초마다 조회. 접수된 소유자 파일을 정리한다. 계정 전체 삭제는 파일 부재를 확인한 뒤 Auth 계정까지 정리한다. [삭제 처리](data-deletion.md) |
| `agent` | `kr.homecierge.development.agent-worker` | `kr.homecierge.production.agent-worker` | 대기열이 비면 5초마다 조회. 비교 대화(`private.analysis_agent_replies`)와 채팅 홈(`private.chat_agent_replies`)의 비동기 에이전트 응답을 임대·실행·검증하고 만료 임대를 `expired`로 정리한다. [에이전트 코어](agent-core.md) |

## 설치와 자격 설정

HomeCierge 저장소에서 다음 명령을 실행한다. 모든 하위 명령(`install`, `set-key`, `status`, `uninstall`)은 `--environment {development,production}` 옵션을 받으며 기본값은 `development`다. 설치 시점의 커밋을 환경별 릴리스 폴더에 고정하므로 작업자 코드 변경을 적용할 때도 해당 환경으로 `install`을 다시 실행한다. PDF를 사용하는 실행은 이 Python 환경에 `requirements-pdf.txt`의 의존성이 필요하다.

### 개발 서비스(기본 `development`)

```sh
python3 scripts/manage_notice_services.py install --api-env /path/to/private/api.env
python3 scripts/manage_notice_services.py set-key
python3 scripts/manage_notice_services.py status
```

첫 명령은 지정한 파일의 `DATA_GO_KR_SERVICE_KEY`를 `.secrets/DATA_GO_KR_SERVICE_KEY.env`에 복사하며, 같은 파일에 `KAKAO_REST_API_KEY`가 있으면 `.secrets/KAKAO_REST_API_KEY.env`에도 함께 복사한다. 이미 등록했으면 `install`만 실행해도 된다. `KAKAO_REST_API_KEY`는 비교 작업자(`worker`)의 단지 대표 좌표 조회(Q-39)에 쓰는 **선택** 키다. 따로 등록하려면 `python3 scripts/store_api_key.py KAKAO_REST_API_KEY`를 사용한다. 키가 없어도 `worker`는 정상 기동하며 단지 대표 좌표만 미확인 상태로 둔다(`deletion`·`agent` 서비스에는 전달하지 않는다). `set-key`에는 Supabase Dashboard에서 같은 개발 프로젝트의 **secret key**를 터미널 숨김 입력으로 전달한다. 작업자 전용 읽기 RPC로 권한을 확인한 뒤 `.secrets/worker.env`에 저장한다. 자격 파일의 접근 권한은 모두 소유자 읽기·쓰기(`0600`)다. 기존 서비스가 다음 확인 주기(`worker`·`agent` 5초, `deletion`·`directory` 30초)에 자격을 읽는다. [Supabase 공식 API 키 안내](https://supabase.com/docs/guides/getting-started/api-keys) · [자동 비교 근거](auto-comparison-evidence.md)

기존 개발 작업자 자격으로 삭제 서비스만 설치·갱신할 때는 `python3 scripts/manage_notice_services.py install --role deletion`을 실행한다. 이 서비스에는 공공데이터 API 키가 필요 없다.

비교 대화·채팅 에이전트 작업자(`--role agent`)는 `SUPABASE_WORKER_KEY`와 `.secrets/OPENAI_API_KEY.env`의 `OPENAI_API_KEY`를 사용하며 공공데이터 API 키는 요구하지 않는다. OpenAI 키는 `python3 scripts/store_api_key.py OPENAI_API_KEY`로 숨김 입력해 저장한다.

공고 분석 작업자(`--role worker`)는 공식 PDF의 상세 값에 모델 판독이 필요할 때 현재 실행의 `read_notice_pdf_llm_permission`을 조회한다. 허용되면 같은 환경의 OpenAI 키를 읽어 기존 기준 모델 `gpt-6.2-sol`로 한 번 요청한다. 요청에는 해당 공식 PDF를 직접 넣고 도구 호출과 응답 저장을 끈다. 키 누락, 권한 미확인, 시간 초과, 응답 미완료 시 작업자는 독립적으로 확인한 값을 계속 처리한다.

서비스 상태의 `lastPdfRead`는 최근 모델 요청의 시각·상태·모델을 담는다. 구조화 응답을 받으면 입출력 토큰 수, 기존 가격표 기준 추정 비용과 지연 시간도 기록한다. `response_received`는 모델이 후보를 반환한 상태다. 각 값의 검산 결과는 분석 결과의 `evidence`와 `reasons`에서 확인한다. 응답 원문·PDF·프롬프트는 이 상태에 쓰지 않는다.

### 비교 근거를 준비한다

먼저 074000의 문서 출처 이관을 완료한다. 이관되지 않은 스냅샷은 권한 검사 때 원본에서 문서 출처를 읽는다. DB에 075000을 적용한 뒤 공고 분석 작업자를 새 코드로 재시작한다. 작업자는 완료 응답을 확인한 다음 별도 트랜잭션으로 해당 실행의 문서·거래 근거를 준비한다. `lastEvidenceCache`가 `ready`이면 준비가 끝났고, `restricted`는 현재 출처 또는 업로드 권한이 철회된 상태다. `deferred`이거나 완료 직후 작업자가 재시작된 실행은 기존 실행 ID로 다시 준비할 수 있다.

관리자는 해당 환경의 PostgreSQL에 연결된 psql에서 `\i scripts/backfill_comparison_evidence.sql`을 실행한다. 스크립트는 현재 허용되고 준비되지 않은 실행만 한 건씩 별도 트랜잭션으로 처리한다. `eligible_remaining_count`가 0이면 현재 허용된 이관 대상은 모두 준비됐다. 잠금 등으로 남은 건이 있으면 같은 스크립트를 다시 실행한다. `restricted_count`는 현재 권한 때문에 제외한 건수다. [이관 스크립트](../../scripts/backfill_comparison_evidence.sql)

### 운영 서비스(`--environment production`, 총괄이 설치)

운영 서비스는 개발 서비스를 건드리지 않고 개발 Mac에 따로 설치한다. 실제 운영 서비스 설치와 운영 키 등록은 총괄이 수행한다.

```sh
python3 scripts/manage_notice_services.py install --environment production
python3 scripts/manage_notice_services.py set-key --environment production
python3 scripts/manage_notice_services.py status --environment production
```

- **비밀 폴더와 권한**: 운영 비밀 폴더는 `.secrets/production/`(`0700`), 각 키 파일은 소유자 전용(`0600`)이다.
- **운영 작업자 키(`SUPABASE_WORKER_KEY`)**: `set-key --environment production`은 운영 프로젝트(`https://rwomqnyhqpnejytdzwfn.supabase.co`)로 `verify_worker` 권한 확인을 거친 뒤 `.secrets/production/worker.env`에 저장한다(터미널 숨김 입력). 운영 서비스는 `worker.env`를 `.secrets/production/worker.env`에서만 읽으며 개발 `.secrets/worker.env`로 대체하지 않는다.
- **외부 API 키 대체 규칙**: 데이터포털(`DATA_GO_KR_SERVICE_KEY`), 카카오(`KAKAO_REST_API_KEY`), OpenAI(`OPENAI_API_KEY`) 키는 `.secrets/production/<이름>.env`가 있으면 그것을 읽고, 파일이 없으면 `.secrets/<이름>.env`를 읽는다(같은 계정 키를 함께 쓰는 경우). 운영 전용 데이터포털·카카오 키를 따로 쓰려면 `install --environment production --api-env /path/to/private/prod-api.env`로 `.secrets/production/`에 저장한다(개발 `.secrets/` 파일을 덮어쓰지 않는다). 운영 전용 OpenAI 키를 따로 쓰려면 `.secrets/production/OPENAI_API_KEY.env`를 `0600`으로 둔다.
- **플리스트·상태·릴리스 분리**: 운영 플리스트는 `~/Library/LaunchAgents/kr.homecierge.production.*.plist`, 상태·잠금·릴리스는 `.secrets/production/notice-services/` 아래에 저장한다. 같은 환경 이름의 다른 체크아웃 서비스가 이미 있으면 설치·제거를 거부한다.

## 상태 확인과 재시작

`status`는 지정한 환경의 서비스 4개만 한 줄씩 JSON으로 출력한다(`--environment` 생략 시 개발, `--environment production` 지정 시 운영). `launchd`의 `running`은 프로세스가 실행 중임을 뜻한다. 최근 실행 내용은 `status`와 `checkedAt`으로 확인한다.

| 상태 | 확인할 내용 |
| --- | --- |
| `waiting_for_worker_key`, `waiting_for_provider_key`, `waiting_for_llm_key` | 해당 자격을 등록하면 자동으로 재개한다. |
| `worker_key_rejected` | 작업자 키 인증이 401·403으로 거절됐다. 60초 대기 후 다시 확인하므로 해당 환경 프로젝트의 작업자 권한을 점검한다. |
| `rpc_unavailable` | 일시 RPC·네트워크 오류가 발생했다. 15초 대기 후 다시 시도한다. `worker`에서 저장 재시도 후 실패한 경우 `lastSaveRetries`·`lastSaveRetryReasons`에 재시도 횟수와 사유 코드만 남는다. |
| `idle` | 작업자가 해당 환경 DB에 연결해 대기 작업이 없음을 확인했다(`worker`·`agent`는 5초, `deletion`·`directory`는 30초 간격). 직전에 처리한 실행의 상태는 `lastJobStatus`에, 저장 재시도가 있었던 경우 `lastSaveRetries`·`lastSaveRetryReasons`에 남는다. |
| `scheduled`, `refreshing` | 다음 회차를 기다리거나 이번 회차 갱신을 실행 중이다. `directory` 줄의 `refreshSlotsKst`(`["09:00","17:00"]`)와 `nextRefreshSlot`(지금 실행할 회차 또는 다음 회차), 상태 파일의 `attemptedSlot`(마지막으로 시작한 회차)으로 일정을 확인한다. |
| `published` | `publishedAt`과 `noticeCount`로 최근 정상 게시 시점과 공고 수를 확인한다. |
| `kept_previous`, `publication_unconfirmed` | 수집이 불완전하거나 게시 응답을 확인할 수 없었다. 마지막 정상 게시 시점과 공고 수를 확인하고, 이유는 아래 `lastReason`·`lastStage`로 구분한다. |
| `processing`, `live_deleted`, `storage_review_required` | 삭제를 처리 중이거나 해당 요청의 서비스 삭제를 완료했다. 마지막 상태는 자동으로 정리할 수 없는 파일의 소유관계를 운영자가 확인해야 함을 뜻한다. |

갱신 회차(`attemptedSlot`, 예: `2026-12-03T17:00+09:00`)와 날짜(`attemptedOn`)는 실조회 전에 개발 Mac의 환경별 상태 파일에 먼저 기록한다. 프로세스가 수집 중 중단되면 자동 재시작 때 `publication_unconfirmed`로 기록하고 같은 회차를 다시 실행하지 않은 채 다음 회차를 기다린다. 시계가 되돌아가도 기록한 회차 이전 회차는 다시 실행하지 않는다. `attemptedOn`만 있는 이전 상태 파일은 그날 오전 회차를 마친 것으로 읽으므로 새 작업자를 설치한 날 09:00 회차를 다시 돌리지 않고 17:00 회차부터 실행한다. 같은 회차에 즉시 재게시가 필요하면 해당 환경 권한과 최근 게시 시각을 확인한 뒤 [수동 갱신 명령](notice-directory.md)을 사용한다.

### 목록 갱신 회차의 결과 이유

`directory` 서비스는 회차마다 결과 이유를 상태 파일에 남기고 `status` 줄에도 보여 준다. 값은 정해진 코드 문자열(소문자·숫자·밑줄)과 숫자뿐이며 응답 본문·URL·키·검색어·예외 문장은 쓰지 않는다. 코드 형식이 아닌 값은 `unrecognized_reason`·`unrecognized_stage`로 바꿔 남긴다. 회차를 시작할 때 이전 회차의 이 값들을 모두 지우므로 성공한 회차에는 `lastReason`이 없다.

| 필드 | 내용 |
| --- | --- |
| `lastReason` | 이전 목록을 유지하거나 게시를 확인하지 못한 이유. `refresh_notice_index.py` 보고서의 `reason`(`collection_deadline_exceeded`·`list_collection_incomplete`·`model_feed_collection_incomplete`·`observation_expired`·`index_size_limit_reached`·`rpc_error`·`worker_configuration`·`unexpected_<예외 종류>`)이거나, 보고서를 읽지 못했을 때의 구분 코드다: `subprocess_timeout`(31분 제한 초과), `invalid_report`(출력이 JSON 객체가 아니거나 게시 보고서에 관측 시각·공고 수가 없음), `exit_<코드>`(보고서 없이 비정상 종료), `signal_<번호>`(신호로 종료), `os_error`·`subprocess_error`(실행 실패), `process_restarted`(회차 도중 서비스가 재시작됨). 이유가 없는 `kept_previous`는 보고서가 이유를 담지 않은 경우다. |
| `lastStage` | 보고서가 마지막으로 기록한 단계(`worker_configuration`·`api_configuration`·`region_input`·`collect`·`publish_directory`). |
| `lastDurationSeconds` | 회차 시작부터 끝까지 시계상 경과 초(절전 시간 포함). |
| `lastActiveSeconds` | 같은 구간에서 절전 시간을 뺀 가동 초. macOS의 단조 시계 기준이며 수집 마감 60초와 요청 시간 제한이 이 시계를 따른다. 두 값이 크게 다르면(예: 3,840초 대 83초) 실행 중 Mac이 절전했다. 관측 만료(`observation_expired`, 시작에서 30분)는 시계상 시간을 기준으로 하므로 절전한 회차는 수집이 끝나도 게시되지 않는다. |
| `lastCollectionAttempts` | 범위별 `{scope, status, elapsedSeconds}` 목록(최대 5개). `all_available`·`recent_60_days`·`recent_30_days`가 어디까지 시도됐고 각각 몇 초 걸렸는지 보여 준다. |
| `lastRpcHttpStatus`, `lastRpcCode` | 게시 RPC가 실패한 경우의 HTTP 상태와 오류 코드. |
| `lastApiAttempts` | 회차별 청약홈 요청 수(재시도 포함). |

## 서비스 제거

GitHub Actions로 목록 예약을 옮기거나 특정 서비스만 중지할 때는 `--role`과 `--environment`를 지정해 해제할 수 있다.

```sh
# 개발 목록 갱신 서비스만 해제
python3 scripts/manage_notice_services.py uninstall --role directory

# 운영 서비스 전체 해제(개발 서비스는 유지)
python3 scripts/manage_notice_services.py uninstall --environment production

# 운영 목록 갱신 서비스만 해제
python3 scripts/manage_notice_services.py uninstall --environment production --role directory
```

`--role`을 생략하면 지정한 환경에 등록된 네 서비스(`worker`, `directory`, `deletion`, `agent`)를 함께 해제한다. 개발·운영은 서로의 플리스트·상태·자격 파일을 건드리지 않는다. 마지막 상태와 자격 파일은 체크아웃의 `.secrets/`(개발)와 `.secrets/production/`(운영)에서 소유자가 관리한다.
