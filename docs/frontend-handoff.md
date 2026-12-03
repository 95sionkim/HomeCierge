# 화면 팀의 데이터·API 연결 계약

2026-11-22. 화면 프레임워크는 고정하지 않는다. [인프라 준비 상태](infrastructure.md)와 [PRD](prd/01-product-prd.md)를 함께 읽는다. 개발 DB와 보호된 Preview API가 생성됐다. 키·인증값은 실행 환경으로 전달한다.

**첫 연결 범위는 로그인 → 오늘의 청약 목록 → 공고·주택형 선택 → 분석 진행·재조회다.** `today` 예시에는 오늘 마감·접수 예정·분리 접수 사이의 공고가 함께 있다. `confirmedEmpty`는 조사 범위의 정상 빈 목록이고, `delayed`는 이전 관측과 부분 수집이 겹친 사례다. [목록·선택 계약](api/notice-directory.md) · [디자인·개발용 합성 응답](../tests/fixtures/notice-directory-v1.json) · [진행 상태와 결과](api/analysis-runs.md)

화면 디자인은 2026-11-30에 디자인 브랜치의 Aurora 시안(v1.0 홈·v1.1 분석 레이아웃)을 적용했다. 색 토큰은 `public/app/workspace.css`, 캐릭터는 `public/app/mascot.js`, 분석 화면의 단계 표시·선택 요약·검토 탭·탭 머리는 `public/app/analysis-guide.js`가 만든다. 검토 탭은 **가격 비교 / 내 자금 / 출퇴근 / 지역 뉴스 / 보고서**이며 가격 비교가 기본 주소다. 나머지 탭의 주소 구획은 `/funding`·`/commute`·`/news`·`/report`다. 완료된 같은 실행의 분석 대화를 데스크톱 왼쪽에 두고 모바일에서는 **비교 대화** 버튼으로 연다. 탭을 바꿔도 대화와 작성 중인 내용을 유지한다. [Aurora 앱 적용 기록](design-aurora-app.md)

## 오늘의 청약을 실행한다

기본 주소(`/`)와 `#home`은 채팅 홈을 연다. 각 채팅(`#chat/{chatId}`)은 본문 전체 너비를 사용한다. 공고명이나 공고번호로 회차를 찾는 화면은 `#lookup`에서 열고, 오늘의 청약은 `#notices`에서 연다. 기존 대화에 저장된 호실별 검색 링크는 `#search`에서 다시 연다.

`npm ci`와 `npm run dev`로 [로컬 화면](http://127.0.0.1:3001/)을 엽니다. 처음 방문하면 합성 공고가 표시됩니다. 이메일로 로그인하면 청약홈의 관측 시각과 함께 공식 목록을 읽습니다. 카드와 달력은 같은 공고의 확인된 접수 구간을 사용합니다. 로그인한 상태에서 목록을 불러오지 못하면 다시 조회할 수 있습니다.

주택형을 선택하고 분석 시작을 누르면 `start_notice_workspace(p_request_key, p_input)`가 사용자의 대화·분석·실행을 한 트랜잭션에 저장합니다. 같은 계정에서 재시도하면 처음 실행을 복원하고 선택이 거부되면 새 대화도 저장되지 않습니다. **내 분석**은 현재 계정의 최근 실행 30개를 보여줍니다. 진행·취소와 가격·비교 보류는 기존 실행 API 응답을 따릅니다.

`GET /api/v1/client-config`는 해당 배포의 Supabase 주소와 publishable key를 돌려줍니다. 사용자 인증은 이메일과 비밀번호를 사용하며 이메일 확인이 켜진 프로젝트에서는 인증 메일을 거칩니다. 개발자가 호스팅 설정을 준비할 때는 사용할 개발 화면 주소를 Supabase Auth의 허용 리디렉션 URL에 등록합니다. 발행 전 검수 명령은 `npm run build`와 격리된 Supabase의 `NOTICE_BROWSER_SMOKE=1 BE07_EPHEMERAL_SEARCH_FIXTURE=1 npm run test:auth`입니다.

11월 22일 개발 커밋 `aab6254`의 보호된 미리보기에서 상태 조회는 200, 사용자 세션이 없는 공고 목록 조회는 401 `authentication_required`와 `private, no-store`를 반환했다. 격리된 Supabase에서 두 계정으로 로그인해 목록 선택·분석 실행·소유자의 재로그인 후 결과 조회와 타인 조회 404를 확인했다. 이 인증 검사의 제공기관 응답은 합성이며, 논산 공고의 실제 수집과 저장 검수는 목록 계약에 기록했다. [인증 통합 검사](https://github.com/95sionkim/HomeCierge/actions/runs/44997598855) · [논산 공고 검산](api/notice-directory.md#수집한-범위와-근거를-읽는다)

### 전달받은 화면을 API에 연결한다

2026-11-22 전달본은 원 프로젝트의 `wireframe/homecierge-wireframe-handoff/`와 `HomeCierge-design_system/`에 있다. 와이어프레임 v0.1은 클릭 화면 14개와 상태를 포함한 캡처 18장을 제공한다. 디자인 시스템에는 컴포넌트 18개가 있다. 두 묶음의 `tokens.json`과 컴포넌트 타입 선언은 일치한다. 화면 팀은 독립 디자인 시스템의 토큰과 컴포넌트 문서를 기준으로 삼고, 클릭 동선은 와이어프레임의 `prototype/index.html`에서 확인한다.

| 화면에서 할 일 | 지금 연결할 데이터와 남은 화면 작업 |
| --- | --- |
| S-01 채팅 홈에서 시작하거나 돌아온다 | `#home`에서 `GET /api/v1/chats`로 최근 채팅(제목·최근 활동 시각·연결된 분석 수·최신 실행 상태)을 복원하고 `POST /api/v1/chats`로 새 채팅을 만든다. 시작 카드 세 가지(공고명으로 찾기·공고번호로 찾기·PDF로 보완)와 **오늘의 청약** 진입점을 제공하며, PDF 카드는 공고를 먼저 고른 뒤 분석 화면에서 보완할 수 있다는 안내를 표시한다. `#chat/{chatId}`에서는 규칙 기반 응답을 즉시 표시하고, `private.agent_settings.enabled = true`일 때 비동기 에이전트(`gpt-6.2-sol`)가 자유 대화에서 추출한 탐색 조건을 **AI 응답** 배지·모델 이름·확인 카드("이 조건으로 공고를 찾을까요?")로 보여준다. 사용자가 확인(또는 인라인 수정 후 확인)하면 `POST /api/v1/chats/{chatId}/replies/{replyId}/decision`으로 기존 맞춤 검색 경로를 실행해 결과 요약(조건 충족·확인 필요 건수, 공고 카드 링크)을 기록하고, 거절·취소·미응답은 아무것도 실행하지 않는다. "다음에도 이 조건으로" 요청은 공유 프로필 변경안(`pending`)으로 만들어 기존 O-3 승인 흐름으로 넘긴다. 대기열 작업이 없거나(`null`) `rejected`·`failed`·`expired`이면 `작성 중`을 표시하지 않는다. 비로그인 예시 화면은 합성 자료임을 표시하고 로그인 전 탐색·분석을 실행하지 않는다. [채팅 홈·공고 찾기 계약](api/chat-home.md) · [에이전트 코어](api/agent-core.md) |
| 오늘 접수 중·예정인 공고를 훑는다 | `GET /api/v1/notices`의 접수 구간·한국 기준일·관측 시각을 카드와 달력이 같이 쓴다. 오늘 개발 화면은 이 공고 목록을 카드·달력으로 제공하고 로그인·작은 화면 배치까지 연결했다. |
| S-02에서 회차를 구분하고 S-03에서 주택형을 고른다 | 별도 공고 찾기 화면(`#lookup`)에서 `GET /api/v1/notices/lookup`으로 공유 색인을 조회한다. 채팅에서 이름이나 번호를 메시지로 조회한 경우, 답변의 **조회한 공고 회차 보기**에서 이 화면을 연다. 같은 이름의 회차를 공고일·공고번호·주택관리번호·유형(신규분양·무순위·잔여세대·재공급)·접수 상태로 구분하고 모집공고일 범위와 관측 시각을 표시한다. 회차를 고르면 S-03 주택형 선택(`models[].analysisInput`·`selectionBlockers`)으로 이어진다. Q-52에 따라 평형별(주거전용면적 정수부, 예: 84㎡형)로 묶고 세부 주택형(예: 84A·84B)을 고르게 한다. 채팅에서 열었으면 주택형을 고르는 화면에서도 `POST /api/v1/chats/{chatId}/analyses`(`start_chat_notice_workspace`)로 원래 채팅에 분석을 연결한다. |
| 채팅 홈에서 맞는 공고를 찾는다 | 로그인한 사용자의 `GET /api/v1/notices/recommendations`는 승인된 희망 지역·선택 평형과 분양가 예산을 적용한다. 청약홈 주택형별 최고분양가를 원으로 비교한다. **분석하러 가기**는 선택 모델로 `start_notice_workspace`를 호출하고 `#run/{analysisId}/{runId}`로 이동한다. |
| 자금과 납부 근거를 확인한다 | **내 분석 → 완료된 분석 → 내 자금** 탭(호실별 자금표)에서 기본 자금표 한 개의 호실을 바꾸고, 상단 **자금 관리**에서 보유 잔액과 추가 입금의 날짜·확정 여부를 저장한다. 선택 가능한 호실·가격 구간이 두 개 이상이면 **비교하기**로 A·B 자금표를 나란히 열어 각각 따로 고를 수 있고, 비교를 닫거나 다른 탭을 다녀와도 두 선택을 유지한다. 대상이 하나뿐이면 **비교하기**를 표시하지 않는다. 날짜별 입금 전·후 부족액을 나란히 보며, 날짜 미확정 납부는 따로 확인한다. 호실·일정 자료가 부족해도 자기 분석의 자금 입력은 열려 있다. [자금표 계약](api/funding-plan.md) |
| S-04·S-05에서 비교 범위·가격·보류를 표시한다 | `comparison/v1`의 `regionDecision`, `tradeKinds`, `noticePrice`, `comparables`, `targetReferences`, `candidatePool`, `holds`, `exclusions`, `collections`를 읽는다. S-04 `비교 매물 탐색` 패널은 Q-52 기준을 `"비교 기준: 84㎡형"`, 분석 조건 바는 `84㎡형`으로 짧게 표시하고(`(전용면적 정수부)`는 조건 변경 시트에서 설명) `±5%` 문구를 제거하며, 주변 단지 공급면적(`supplyAreaReference`)은 단일값·범위(`min–max㎡`)·미확인(`—`) 참고 표시로만 나타낸다(이전에 저장된 `basis = "supply"` ±5% 결과도 계속 읽힌다). S-04 패널은 적용 지역(`ScopeBadge`)과 `아파트 매매 · N개 단지` 카드 목록(단지 수와 거래 건수 구분, 카드에는 비교 평형·거리값·유효 거래만 표시, 지역 확대 기준은 정보 아이콘의 호버·포커스·터치 안내)을 보여준다. 우선 지역의 완결된 정상 결과에서는 `같은 동`·`비교 가능` 표기, `비교 대상 판정 근거` 펼침(확인 단지 수·후보 수·보류·제외 집계와 사유·규칙 안내)을 두지 않고, 확대·보류·부분 수집·미확인·정상 0건 결과에서는 확인·보류·제외 건수와 사유별 내역, 우선 지역 전체 정상 0건일 때의 확인 질문 없는 자동 확대 알림, 보류 잔존 시 `'정상 0개 아님 · 확대 보류'`, 거래 종류별 정상 0건·보류·실패를 구분해 표시한다. 비교 보류 화면의 세 칸에 빠진 근거, 다시 비교할 조건, 계속 볼 수 있는 값을 채운다. 비로그인 합성 예시(`#sample/saved`, `#sample/expanded`, `#sample/held`)에서도 같은 동·구 자동 확대·확대 보류 화면을 확인할 수 있다. [비교 응답](api/comparison-v1.md) |
| 공식 PDF 확보 실패 시 업로드로 보완한다 | 완료된 실수집 분석에서 문서 확보 실패·판본 미확인·업로드 보완 필요 사유가 있으면 결과 화면에 **공고 PDF로 보완** 패널을 연다. `GET /api/v1/analyses/{analysisId}/runs/{runId}/upload-supplement`로 사유와 대상 공고·회차를 안내하고, 기존 비공개 버킷 등록·업로드 계약(`register_analysis_upload` → `analysis-uploads`) 후 `POST .../upload-supplement`로 점검 실행을 접수한다. 통과한 값의 근거는 `사용자 업로드 · 파일 ID · 판본 해시 · 쪽`으로 표시하고, 다른 회차·출처 미확인 문서는 보류 사유를 남기며 독립 확인된 기본 정보를 유지한다. 업로드 한 건을 `#privacy`에서 삭제하면 파생 수집본·실행·보고서가 영향 미리보기에 나타나고 함께 정리된다. [업로드 보완 계약](api/notice-documents.md#화면에서-업로드-보완을-접수하고-점검한다) |
| O-1 비교 조건 편집과 S-05 비교 대화에서 조건을 바꾼다 | S-05 분석 조건 바의 **조건 변경** 버튼(또는 비교 보류 패널의 **비교 조건 변경**)에서 O-1 편집 시트를 연다. Q-52에 따라 공급면적 허용 범위 입력은 제거하고 고정 평형 기준을 읽기 전용으로 표시하며, 새 실거래 분석은 아파트 매매로 고정한다(Q-55). 계약 기간·단지 직접 교체(`candidatePool`의 적격 후보만 선택, 적용 지역 밖·다른 평형·미확인 사유 별도 표시)를 편집하면 이전 값→새 값과 영향을 보여주고 바뀐 조건이 없으면 확인 버튼을 끈다. 확인 시 `POST /api/v1/analyses/{analysisId}/runs/{runId}/conversation`에 `{requestId, message, conditions}`를 보내 대화 패널에 승인 카드를 생성하고, 대화 입력(“최근 6개월로 다시 비교해줘”, “매매만 비교해줘”, “A단지를 B단지로 바꿔줘”)도 규칙 기반으로 같은 승인 카드를 만든다. 면적 허용 범위(±%) 변경 요청에는 같은 평형 기준을 안내하고 제안을 만들지 않는다. 승인 시에만 같은 수집본으로 새 실행을 접수해 이동하며, 거절·취소·미응답은 기존 조건을 유지하고 공유 프로필은 바꾸지 않는다. 데스크톱 560px 시트와 모바일 전체 시트를 모두 지원한다. [조건 변경 계약](api/comparison-v1.md#계약-기간거래-종류단지-교체를-변경한다) |
| O-4 단지 상세와 O-5 원문 근거 시트를 연다 | `비교 매물 탐색`의 비교 단지 카드와 대상 단지 자체 거래(별도 참고) 카드의 **단지 상세 · 거래 목록** 버튼을 누르면 O-4 우측 시트가 열려 실거래 가격 비교, 비교 평형·거리·참고 공급면적 값(선정 근거·산정 방식 설명 없음), 단지 특성(실거래 단지 번호·법정동·지번·도로명·사용승인일, 미확인은 `—`, 출처 충돌은 양쪽 값 병기; 사용승인일은 K-apt `approvalDate`만 쓰고 실거래 건축연도로 대신하지 않는다), 거래 내역(기본 `같은 평형 거래`, 다른 평형이 있으면 `다른 평형 보기`; `계약일 / 전용면적 / 층 / 금액` 4열, 해제·보류 거래는 같은 평형 아래 짧은 표기로 구분)을 보여준다(이전 ±5% 결과는 기존 선정 공급면적·차이를 유지). 공고 가격·단지 주요정보 제목 오른쪽의 **공고 원문** 버튼(영역마다 한 번)과 호실 자금표 납부 일정 옆의 `SourceChip`을 누르면 O-5 시트가 열려 문서 식별자·판본 해시 앞부분·쪽·점검 상태·공식 출처 링크를 표시한다. 본인 업로드 PDF는 기존 `/content` 경로로 내려받고, 공식 공고 PDF는 재호스팅하지 않고 청약홈 공식 주소로만 연결한다. O-5 시트의 '이 화면의 다른 근거 항목'에서 공급면적·호실(구간)별 분양가·필수 옵션 쪽으로 이동할 수 있다. 단지별 거래 통계 표의 단지명은 일반 텍스트이며, 행마다 하나인 **실거래 근거** 버튼(`aria-expanded`)이 요약 행 바로 아래 전체 너비에 `계약일 / 층 / 금액` 표를 펼친다. 상세 메타와 원거래 식별 근거는 `GET /api/v1/analyses/{analysisId}/runs/{runId}/evidence`에서 읽는다. [비교 근거 상세](api/comparison-v1.md#단지-식별-근거와-문서-원문-정보를-읽는다) |
| 공고에 적용되는 법령을 질문한다 | **내 분석 → 완료된 분석 → 비교 대화**에서 “이 공고에 적용되는 청약 규정은 어디에서 확인해?”처럼 입력한다. 웹에서 확인한 공식 근거가 있으면 답변의 인용 번호와 웹 출처 제목으로 원문을 연다. [법령 안내와 기존 조회 계약](api/legal-evidence.md) |
| S-06에서 지역 뉴스를 조회한다 | **지역 뉴스** 탭에 들어가면 해당 공고의 시·군·구로 최신순 1쪽(10건)을 조회한다. 제목·검색 발췌·원문 링크·제공 시각·지역 관련성 미확인 안내와 목록 아래 쪽 이동(이전·다음, `n / 마지막`)을 표시하며, 쪽을 넘길 때마다 해당 쪽을 새로 조회한다. 현재 쪽 기사만 메모리에 두고 브라우저 저장소에 남기지 않으며, 탭을 떠나면 기사 목록을 지운다. 게스트 합성 예시(`#sample/saved/news`)도 10건씩 여러 쪽으로 살펴볼 수 있다. [뉴스](api/regional-news.md) |
| 선택한 공고 단지의 출퇴근 경로를 조회한다 | **출퇴근** 탭(출퇴근 경로) 진입 시 `GET /api/v1/analyses/{analysisId}/snapshots/{snapshotId}/commute`로 공고 공급위치(`HSSPLY_ADRES`)에서 추출한 자동 출발지 또는 보류 사유·제안값을 먼저 불러온다(외부 제공자 미호출, 횟수 미증가). 출발지 칸에는 공고 번호를 표시하지 않으며, 자동 출발지면 주소와 **청약홈 공고 공급위치 기준**(원문과 다르면 원문 병기)을, `일원`·`블록`·미보고 등으로 자동 확정이 불가하면 공급위치 원문·사유·`#commute-origin` 입력칸(대표 지번·도로명이 하나 있으면 제안값)을 표시한다. 프로필에 저장된 목적지 주소를 채워 사용자가 경로를 조회할 수 있다. 자동 출발지가 있어도 **출발지 직접 입력**으로 전환할 수 있다. `POST .../commute`는 `{destination}` 또는 `{destination, origin}`을 받아 서버에서 좌표 확인과 자동차 경로 조회를 마치고, 대중교통 권한과 `ODSAY_WEB_API_KEY`가 있으면 `transit.status: "client_query"`와 `transitQuery`를 반환한다(Q-47). 화면은 `transitQuery`의 좌표 범위와 `provider: "odsay_route"`를 검증한 뒤 `GET https://api.odsay.com/v1/api/searchPubTransPathT?SX=…&SY=…&EX=…&EY=…&OPT=0&apiKey=<encodeURIComponent>`를 `credentials: 'omit'`, `cache: 'no-store'`, `redirect: 'error'`, `referrerPolicy: 'strict-origin-when-cross-origin'`, 5초 제한·응답 크기 상한으로 직접 호출한다. 조회 중 대중교통 카드에 진행 상태를 보이고, 입력 영역과 결과 아래 메타 줄에 `powered by www.ODsay.com` 표기를 유지한다(ODsay 상표 가이드의 결과 화면 권리 귀속 문구). 결과는 `출발지 → 목적지` 요약 한 줄과 수단별 카드(캐릭터·소요 시간·이용 수단 또는 도로 거리)로 보이며, 카드 아래 옅은 조건 문구는 실제 상태에 따라 도시 내 추천 경로·도시 간 경로·조회 중·조회 시도 후 경로 없음·외부 조회 미실행을 구분하고 대중교통은 출발 시각 미지정을 함께 적는다. 카드에는 제공자 외부 링크를 두지 않는다. 좌표·ODsay 결과·사용자 입력 출발지는 DB나 `localStorage` 등에 저장하지 않고, 공유 목적지(화면 문구 **청약 프로필에 저장**·**청약 프로필 목적지 해제**) 저장·해제는 기존 확인 흐름을 유지한다. [출퇴근 계약](api/commute.md) |
| S-07 보고서를 보관한다 | 완료된 분석의 보고서 탭에서 호실과 결과를 저장한다. 내 분석의 저장 보고서에서 다시 열고, PDF로 받거나 한 건을 삭제한다. [저장 보고서](api/saved-reports.md) |
| S-08과 확인·근거 패널을 연다 | O-3에서 공유 프로필의 변경 값을 승인하고 S-08에서 검색 조건과 이력을 확인한다. O-4 단지 상세와 O-5 원문 근거는 위 `/evidence`와 `/content` 계약으로 접근 허용된 파일·판본·쪽과 공식 출처에 연결한다. [공유 프로필](#3-공유-프로필-변경을-승인한다) · [비공개 파일](api/ingestion-storage.md) |

전달본은 1440px 데스크톱 예시이며 최소 너비는 1280px다. 본문은 Pretendard, 식별자는 Roboto Mono를 사용한다. `StatusBadge`는 확인됨·정상 0건·일부 수집·미확인·조회 실패·연결 보류를 아이콘과 낱말로 함께 구분한다. 값이 없으면 `—`를 표시하고, 확인한 수치에는 `SourceChip`으로 출처와 시각 또는 쪽을 연결한다. 예를 들어 접수 중으로 확인한 공고가 0개여도 `zeroStatus.open = indeterminate`이면 ‘일정 확인 필요’를 표시한다.

공고 카드에는 공고일·공고번호와 접수 기간을 구분해 표시한다. 분석 조건 바는 펼침 없이 일반 텍스트로 공고 번호·주택형·비교 범위·계약 기간·비교 기준(`84㎡형`)을 보여주며, 필터 아이콘은 가격 비교 탭의 **조건 변경** 버튼에만 둔다(이전 ±5% 결과는 `공급면적 112.40㎡ (±5%)`). 탭을 바꾸면 탭 아래 본문만 교체하고 탭 바의 화면 세로 위치와 키보드 포커스(새로 선택한 탭)를 유지한다. 지역 뉴스·출퇴근 탭에 바로 들어오면 조건 바를 채우려고 실행 결과를 한 번 조회한다. 가격 분포 그래프는 거래 유형별로 공고의 확인된 호실 소계와 주변 단지의 최저·중위·최고가를 같은 축에 놓고, 단지별 거래 통계 표(`단지 / 거래 근거 / 건수 / 최저 / 중위 / 최고`)에는 공고 소계 행을 두지 않는다. 거래 유형 선택기는 여러 유형을 볼 수 있을 때만 표시한다. 한 호실을 지정하지 않았을 때 공고 표식은 확인된 호실들의 범위다. 화면의 만 원 표기는 중위값의 0.5원까지 보존한다. 작은 화면에서는 같은 6열 표를 영역 안에서 가로로 스크롤한다. 공고 금액·공급면적의 문서 판본과 쪽수는 영역 제목 오른쪽 **공고 원문**에서, 개별 거래는 행의 **실거래 근거**에서 확인한다. [비교 계약](api/comparison-v1.md) · [합성 브라우저 검사](../tests/browser/workspace.test.mjs)

뉴스 탭은 완료된 실행에 고정된 수집본을 사용한다. 제목 줄에는 작은 **네이버 검색결과** 링크와 **새로고침**만 두고 매물명·검색 설명·검색어/조건/조회 시각 상자는 표시하지 않는다. 기사 원문 링크·원문 도메인·제공 시각, 결과 아래 뉴스 조회 시각과 네이버 검색 API 출처를 유지하며 0건·일부 누락·조회 실패는 같은 결과 패널 안에 상태로 보인다. 가격 비교 근거가 부족하거나 비교 출처가 제한되어도 뉴스 탭은 독립적으로 열린다. 로그인 없이 로컬 또는 개발 미리보기의 `/#sample/saved/news`에서 합성 화면을 확인할 수 있다. 예전에 저장한 `/law` 탭 주소는 같은 분석의 가격 비교로 열린다. 법령 질문 전송과 원문 링크는 로그인한 합성 브라우저 검사에서 확인한다. [탭 회귀 검사](../tests/browser/workspace.test.mjs) · [대화 회귀 검사](../tests/browser/conversation.test.mjs)

시안의 12개 완료월과 예시 단지의 금액은 고정 화면 값이다. 서비스에서는 실행 기준일과 실제 조사 기간을 표시한다. 비교 대상은 선택한 주택형과 같은 평형(전용면적 정수부, Q-52)이고, 같은 법정동·읍·면이 정상 0건일 때만 같은 구 또는 구 없는 시·군으로 확대한다. 호실 자금표에서 입금 시각을 모르면 같은 날 입금 전·후 부족액을 함께 보여준다. [제품 기준](prd/01-product-prd.md) · [자금표 계약](api/funding-plan.md)

| 연결 대상을 정한다 | 주소·계약을 확인한다 |
| --- | --- |
| Supabase 개발 DB·Auth | `https://jcaelooqogosbzrfyrhe.supabase.co` |
| Vercel Preview API · 개발 브랜치 최신 배포 | `https://homecierge-api-git-codex-backend-b54136-sions-projects-d18fe574.vercel.app` |
| 로컬 API | `npm run dev` → `http://127.0.0.1:3001` |
| 타입 | [원격 DB에서 생성한 Database 타입](../src/db/database.types.ts) |

로컬 API는 `.secrets/backend.env`의 `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `APP_ENV=development`, `ALLOWED_ORIGINS`를 읽는다. 현재 Vercel 허용 origin은 `http://localhost:3000`, `http://127.0.0.1:3000`, `http://localhost:5173`, `http://127.0.0.1:5173`이다. 같은 배포에서 제공하는 화면은 그 배포의 API를 호출한다. 별도 화면을 연결할 때는 정확한 origin을 추가한다. 원격 키는 접근 권한이 있는 프로젝트 설정에서 전달받으며 채팅·Git에 붙여 넣지 않는다.

Preview에는 Vercel 배포 보호가 켜져 있다. Vercel 로그인과 Supabase의 서비스 사용자 로그인은 별개이며, 별도 화면의 자동 API 호출에 배포 보호가 추가로 적용될 수 있다. 로컬 API로 먼저 연동하고 화면 배포 때 접근 방식을 함께 검수한다. 보호 우회 값을 화면 코드에 넣지 않는다.

지역 뉴스 API는 개발 브랜치 `8f0f012`의 Preview에 배포했고, `f62dbeb`에서 요청 버튼과 검색결과 화면을 연결했다. 사용자가 애플리케이션 등록을 확인한 개발 브랜치의 Preview에는 뉴스 검색 키를 설정했다. 격리된 Supabase에서는 두 계정으로 소유자의 검색결과 표시, 타인 조회 404, 출처 권한 회수 직후 같은 공고의 기사 제거를 합성 자료로 검사했다. [개발 미리보기 실조회](api/regional-news.md#검수-결과) · [인증과 브라우저 통합 검사](https://github.com/95sionkim/HomeCierge/actions/runs/45005003148)

11월 22일 개발 브랜치의 `c325134`에서 공고일 기준 법령 조회를 추가했다. 응답이 `available`이면 모집공고일과 법령 시행일을 따로 표시하고 해당 판본의 원문을 연결한다. 격리된 Supabase에서 두 계정으로 로그인해 본인 분석은 200, 다른 계정의 분석은 404임을 확인했다. 법령 출처의 표시 권한을 회수한 뒤에는 같은 본인 분석에서 `source_restricted`와 빈 참조를 받았다. [법령 조회 계약과 실공고 예시](api/legal-evidence.md) · [인증 통합 검사](https://github.com/95sionkim/HomeCierge/actions/runs/44991331159)

11월 22일 개발 브랜치의 `e2c916a`를 보호된 Preview에 배포했다. 공고 검색, 비공개 PDF, 분석 실행·비교와 함께 선택한 호실의 자금표를 조회할 수 있다. 팀 접근으로 `/api/health`는 200, 자금표 경로의 GET은 405와 `Allow: POST, OPTIONS`를 반환했다. 자금표 응답에는 `private, no-store`가 적용된다. [호실별 자금표와 계산 예](api/funding-plan.md) · [공고 검색 계약](api/notice-search.md)

격리 Supabase에 두 계정으로 로그인해 자금표 POST를 검수했다. 계약금 7,100만 원, 보유 잔액 5천만 원, 당일 예상 입금 400만 원에서 예상 자금 포함 시 부족액은 입금 전 2,100만 원과 입금 후 1,700만 원이었다. 예상액을 500만 원으로 수정하면 입금 후 부족액은 1,600만 원이 됐다. 다른 계정의 같은 조회는 404였다. [인증 통합 검사](https://github.com/95sionkim/HomeCierge/actions/runs/44989806440)

## 1. 인증과 API를 연결한다

사용자는 Supabase Auth로 로그인하고 사용자 access token을 `Authorization: Bearer <access_token>` 헤더로 전달한다. API는 쿠키 기반 인증을 가정하지 않는다. 개발 화면은 공식 브라우저 SDK로 이메일 로그인과 세션 갱신을 처리한다. 출시 환경의 인증 수단과 메일 설정은 운영 검수에서 확정한다. 토큰·비밀번호는 채팅 내용이나 로그에 기록하지 않는다.

| 요청을 보낸다 | 의미를 구분한다 | 응답과 실패를 처리한다 |
| --- | --- | --- |
| `GET /api/health` | API 프로세스의 생존 확인 | 200. DB·로그인·분석 기능 완료를 보장하지 않음 |
| `GET /api/ready` | 인증 후 사용자 권한으로 프로필 테이블 조회 | 200은 해당 DB 조회 성공. 미로그인 401, 설정·백엔드 실패 503 |
| `GET /api/v1/me` | 인증한 사용자의 ID·프로필 조회 | `{ user: { id }, profile }`. 최초에는 `profile: null` 가능 |
| `GET /api/v1/notices` | 지역·예산 입력 전 접수 중·예정 공고와 확인된 주택형을 조회 | 카드와 달력은 같은 접수 구간을 사용한다. 마지막 관측 시각, 일정 확인 필요, 다음 페이지를 표시한다. [목록 응답과 선택](api/notice-directory.md) |
| `GET /api/v1/notices/lookup` | 공고명 또는 공고번호로 공유 색인의 회차를 구분해 조회 | 같은 이름의 회차를 합치지 않고 공고일·공고번호·주택관리번호·유형·접수 상태와 조회 범위·관측 시각을 표시한다. [채팅 홈·공고 찾기](api/chat-home.md) |
| `GET/POST /api/v1/chats`, `GET/PATCH /api/v1/chats/{chatId}`, `POST /api/v1/chats/{chatId}/messages`, `POST /api/v1/chats/{chatId}/replies/{replyId}/decision`, `POST /api/v1/chats/{chatId}/analyses` | 본인 계정의 다중 채팅 목록·생성·복원·제목 변경·메시지 기록·탐색 조건 확인 카드 결정(확인 시 기존 맞춤 검색 실행)·채팅 연결 분석 접수 | 다른 계정의 채팅은 404. 비로그인 401. assistant 응답은 서버 함수로만 기록하며, `agentReply`는 `answered`일 때만 ‘AI 응답’과 모델 이름·확인 카드·O-3 변경안을 표시하고 `rejected`/`failed`/`expired`/`null`에서는 `작성 중` 없이 규칙 기반 응답만 유지(A-58). [채팅 홈·공고 찾기](api/chat-home.md) · [에이전트 코어](api/agent-core.md) |
| `POST /api/v1/notices/search` | 희망 지역·예산과 선택 면적·입주월로 공고를 탐색 | 200이면 조건 충족·확인 필요 목록과 수집 범위를 표시. 최신 색인 준비 중은 503. [요청 및 응답](api/notice-search.md) |
| `POST /api/v1/analyses/{analysisId}/funding-plan` | 해당 분석의 수집본·주택형·호실을 선택해 납부일별 자금과 부족액을 조회 | 확정 자금과 예상 포함 금액, 날짜를 알 수 없는 납부와 근거를 표시. [요청과 계산 예](api/funding-plan.md) |
| `GET /api/v1/analyses/{analysisId}/snapshots/{snapshotId}/legal-evidence` | 기존 수집본에서 본인 공고의 모집공고일에 시행된 「주택공급에 관한 규칙」을 조회 | 기존 응답에 공고일·시행일·법제처 원문과 확인 상태를 반환한다. 현재 분석 화면의 법령 질문은 아래 대화 API를 사용한다. [기존 조회 계약과 예시](api/legal-evidence.md) |
| `POST /api/v1/analyses/{analysisId}/snapshots/{snapshotId}/regional-news` | 지역 뉴스 탭을 열거나 쪽을 이동하면 공고 소재지로 최신순 10건 단위 검색 | 본문 없이 호출하거나 JSON 본문 `{"page": n}`(정수 1~100, `{}`는 1쪽)을 보낸다. `search.conditions`(`display: 10`, `start`)와 `search.page`(`number`, `size`, `total`, `lastPage`, `hasPrevious`, `hasNext`)를 반환하며 서버에 저장·캐시하지 않는다. 분당 12회 초과 시 429 `news_rate_limited`(`Retry-After: 60`), 범위 밖·잘못된 본문은 400 `invalid_news_input`. 네이버 검색결과를 독립된 영역에서 원래 순서로 표시하고 기사별 원 출처·원문 링크, 검색 발췌, API 제공 시각, 지역 관련성 미확인을 안내한다. [상태와 표시 계약](api/regional-news.md) |
| `GET/POST /api/v1/analyses/{analysisId}/snapshots/{snapshotId}/commute` | 공고 공급위치 출발지 미리보기(GET)와 출발지·목적지 좌표 확인·자동차 조회·대중교통 위임(POST) | GET은 외부 API를 호출하거나 분당 한도를 쓰지 않고 `commute/v1`의 `origin`(`noticeAddress`, `address`, `basis`, `reason`, `suggestion`)을 반환한다. POST는 `{destination}` 또는 선택 `origin`을 포함한 `{destination, origin}`을 받아 구조 비교로 지점을 확인하고 `origin`·`originAddress`·`transit`·`transitQuery`·`driving`을 반환한다(`private, no-store`). `transit.status === "client_query"`이면 브라우저가 `transitQuery`로 ODsay를 직접 호출한다(Q-47). 타인 404, 입력 오류 400, 분당 6회 초과 429(`Retry-After: 60`). [출퇴근 계약](api/commute.md) |
| `POST /api/v1/analyses/{analysisId}/runs` | 선택한 공고·주택형의 자료 수집이나 기존 수집본의 분석을 접수 | 목록에서 받은 `analysisInput`을 보내면 202와 조회 주소를 받는다. 같은 키로 다른 입력을 보내면 409 |
| `GET /api/v1/analyses/{analysisId}/runs/{runId}` | 실행 상태를 다시 읽음 | 200. 자료가 준비되면 `snapshotId` 제공 |
| `GET /api/v1/analyses/{analysisId}/runs/{runId}/result` | 선택한 주택형과 주변 실거래의 저장된 비교 결과를 읽음 | 200이면 완전성·가격 상태·보류 사유를 표시. 출처 표시 권한이 철회되면 403, 다른 계정이면 404, 저장된 결과가 없으면 409 |
| `GET /api/v1/analyses/{analysisId}/runs/{runId}/evidence` | 비교 결과에 참조된 문서 판본·출처 링크와 거래 식별 근거, 공고 첫머리 단지 주요정보(`complexInfo`)와 확인 호실의 금액 구성(`priceBreakdowns`)을 읽음 | 200이면 O-4 단지 상세·O-5 원문 근거 시트와 결과 화면의 단지 주요정보 카드·금액 구성에 연결(Q-54). `/result`와 같은 소유권·출처 표시 권한(403/404/409)과 `private, no-store`를 적용 |
| `GET/POST /api/v1/analyses/{analysisId}/runs/{runId}/conversation`, `POST .../conversation/{turnId}/decision` | 완료된 실행의 비교 대화 조회·질문·조건 변경 제안(자연어 또는 `conditions`)과 승인·거절·취소 | `analysis-conversation/v1`과 `conditionBounds`를 반환(`private, no-store`). 규칙 기반 `answer`를 즉시 반환하며, 에이전트 기능이 켜진 턴에는 `agentReply`(`status`, `model`, `answer`, `citations`, `completedAt`)를 함께 전달한다. 화면은 질문마다 답변 하나만 보인다(Q-68): `agentReply`가 있으면 규칙 기반 `answer`를 표시하지 않고 `queued`/`leased`는 ‘AI 설명 작성 중’만, `answered`는 ‘AI 설명’·모델 이름과 AI 답변만, `rejected`/`failed`/`expired`는 답변처럼 꾸미지 않은 상태 안내 한 줄만 보인다. `agentReply`가 `null`(에이전트 꺼짐·이전 턴)일 때만 규칙 기반 답변을 보인다. 조건 변경 확인 카드는 상태와 관계없이 유지한다(A-58). 타 계정 404, 조건 불가 409(`conversation_period_unavailable`·`conversation_condition_unavailable`). 같은 요청 ID 재전송은 동일 결과, 중복 승인 시 단일 실행. [에이전트 코어](api/agent-core.md) |
| `POST /api/v1/analyses/{analysisId}/runs/{runId}/cancel` | 해당 실행을 취소 | 200. 이미 준비 또는 실패로 끝났으면 409 |
| `GET/POST /api/v1/analyses/{analysisId}/runs/{runId}/upload-supplement` | 보완 필요 상태·사유·대상 공고 조회(GET)와 등록된 본인 PDF의 보완 점검 실행 접수(POST) | POST는 `Idempotency-Key`와 `{"uploadId"}`만 허용하며 202와 조회 `Location` 반환. 브라우저 해시·채택 필드는 400, 미적재 파일 409, 타 계정 404, `private, no-store` |
| `GET /api/v1/analyses/{analysisId}/upload-supplements/{runId}` | 업로드 보완 실행의 진행 상태와 문서 대조·점검 요약 조회 | 200 `upload-supplement-run/v1`. 완료되면 `snapshotId`와 새 실행 결과로 연결, 타 계정 404, `private, no-store` |
| `GET /api/v1/analyses/{analysisId}/uploads/{uploadId}/content` | 본인 분석의 등록된 PDF 다운로드 | 200은 PDF 본문, 미로그인 401, 타인·미등록·삭제 중 또는 완료 404, 서비스 오류 503 |

분석의 `runs` 경로는 접수와 취소 시 POST, 상태 조회 시 GET을 사용한다. 재전송할 때는 같은 멱등 키를 보낸다. 응답의 `Location`이 해당 실행의 조회 주소다. 허용한 화면 origin만 `ALLOWED_ORIGINS`에 등록한다. 오류 문의에는 응답의 `requestId`를 사용한다. [요청 본문·상태별 표시·재시도 방법](api/analysis-runs.md)

### 수집 진행과 실거래 비교를 표시한다

실행이 `finished`이면 `/result`를 조회한다. 저장된 `comparison/v1`의 `result.completeness`와 `appliedScope`를 읽고, 확인한 범위·가격·건수 옆에 보류 근거를 표시한다. 기존 v0의 세 합성 예시는 정상 0개·부분 수집·실패 문구를 연습할 때 계속 사용할 수 있다. v0의 지역 판정 필드는 `result.regionScopes`다. [저장된 비교 결과 v1](api/comparison-v1.md) · [화면용 합성 예시 v0](../tests/fixtures/analysis-result-v0.json)

| 예시를 선택한다 | 화면에서 전달할 내용 |
| --- | --- |
| `normalZero` (`complete`) | 필요한 조회와 판별을 마친 같은 동에서 비교 단지가 0개다. 이 예시에서는 같은 구로 확대해 확인한 1단지와, 우선 지역의 거래가 제외된 이유를 함께 표시한다. |
| `partialCollection` (`partial`) | 거래 14건 중 10건을 받았고 2페이지가 누락됐다. 확인한 내용과 누락 사유를 표시하고, 현재 지역의 단지 수 확정과 자동 확대는 보류한다. |
| `upstreamFailure` (`unavailable`) | 출처 조회에 실패해 비교 결과를 제공할 수 없다. 실패한 항목과 응답에 명시된 재조회 행동을 표시한다. |

수집 기록의 출처·월·누락 사유가 어떻게 만들어지는지는 [BE-02 재생 명령](api/ingestion-v0.md)으로 확인한다. 출력의 `tradeBatches[].record`는 위 계약의 `collections[]` 원소와 같은 형식이다. 프론트엔드는 한 출처의 빈 응답만으로 지역 확대를 결정하지 않는다.

## 2. Supabase Data API로 사용자 자료를 다룬다

SDK에 publishable key와 로그인 세션을 사용한다. 테이블·열별 허용 작업은 [인프라 권한표](infrastructure.md)의 제한을 따른다. 직접 SQL 관리 권한이나 service-role key를 화면에 전달하지 않는다.

TypeScript 화면에서는 `createClient<Database>(url, publishableKey)`로 생성 타입을 연결한다. 로그인 제공자·이메일 전달·리다이렉트 설정은 아직 화면 팀과 통합하지 않았다. 임시 SQL 역할 검사를 실제 가입·로그인 성공으로 표시하지 않는다.

1. `user_profiles`에 로그인 사용자의 `user_id`만 넣어 빈 프로필을 최초 생성한다. 이미 있으면 기존 프로필을 조회한다.
2. `chats` 생성 뒤 해당 ID로 사용자 메시지를 저장한다. `role: 'user'`만 클라이언트에서 생성 가능하다.
3. 분석은 `analyses`에 자기 `chat_id`를 연결해 `draft`로 만든다. 다른 기기에서 로그인하면 본인의 분석을 읽고 `latest_run_id`가 있는 항목에 실행 조회 주소를 연결한다. `null`이면 실행 접수를 안내한다.
4. 자금은 해당 `analysis_id`의 `funding_entries`에 저장한다. `current`는 분석당 하나이며 추가 자금은 `additional`, 상태는 `confirmed` 또는 `expected`다. 저장 후 같은 분석의 자금표를 조회하면 수정한 금액이 반영된다. 자금 유입과 납부가 같은 날이고 입금 시각을 모르면 입금 전·후 부족액을 모두 표시한다. [호실별 자금표](api/funding-plan.md)
5. 저장 보고서의 목록·본문·PDF는 사용자 API에서 읽는다. 계정별 소유권과 출처 권한을 요청마다 확인한다. [HTTP 요청과 버전](api/saved-reports.md)
6. 이전에 저장한 분석의 조회 조건과 수집 근거는 `analysis_input_snapshots`를 분석 ID로 조회해 표시한다. 비공개 PDF는 등록 시 받은 경로로 업로드하고, 사용자 API의 `/content` 경로로 다운로드한다. 삭제는 요청·객체 제거·완료 확인 순서로 진행한다. [스냅샷 조회와 파일 호출 예시](api/ingestion-storage.md)

## 3. 청약 프로필 변경을 승인한다

데스크톱의 **청약 프로필**과 모바일의 **계정 → 청약 프로필 열기**에서 희망 지역, 분양가 예산, 희망 평형과 출퇴근 목적지 주소를 설정한다. 시·도, 시·군·구, 읍·면·동은 여러 곳을 선택할 수 있다. 필수 옵션을 포함하던 이전 구매 예산은 새 분양가 한도로 확인한 뒤 추천에 사용한다. [출퇴근 계약](api/commute.md)

완료된 분석의 비교 대화에 “다음 검색부터 분양가 예산을 7억 원으로 바꿔줘”라고 입력하면 이전 값과 제안 값, 근거 문장이 담긴 변경안이 열린다. 사용자가 **청약 프로필에 반영**을 누른 뒤 채팅 홈을 열면 새 분양가 한도로 추천 카드를 조회한다. 계약 기간·거래 종류·단지 교체 변경은 같은 분석의 새 실행으로 기록하며 청약 프로필을 바꾸지 않는다. [비교 대화 계약](api/comparison-v1.md#비교-결과에-질문하고-계약-기간을-변경한다)

아래 함수는 publishable key와 로그인한 사용자 세션으로 호출한다.

| 동작 | 호출과 결과 |
| --- | --- |
| 현재 값과 이력 읽기 | `read_search_profile(p_before)`가 버전, 선택한 프로필, 프로필 목록, 검색 조건, 목적지와 최근 검색 변경안 최대 30개를 반환한다. 다음 페이지는 `nextCursor`를 사용한다. |
| 프로필 생성·복사·선택·저장 | `manage_search_profile(p_action, p_request_id, p_base_revision, p_profile_id, p_changes)`로 확인한 항목을 반영한다. 홈은 저장·전환 직후 선택한 조건으로 공고를 다시 조회한다. 해당 프로필에서 시작한 대화에는 시작 당시 조건이 기록된다. |
| 변경안 만들기 | `propose_search_profile_change(p_request_id, p_base_revision, p_patch, p_reason, p_analysis_id, p_run_id)`에 바꿀 키만 넣는다. 비교 대화에서는 출발한 분석과 실행을 함께 지정한다. 프로필에서 직접 작성하면 둘 다 `null`이다. 같은 요청을 재시도할 때는 UUID와 내용을 유지한다. |
| 결정하기 | `decide_search_profile_change(p_change_id, p_decision)`은 `approve`, `reject`, `cancel`을 받는다. 버전이 달라진 변경안은 최신 값을 보며 다시 검토한다. 같은 변경안을 다시 승인해도 프로필 버전은 한 번만 오른다. |

각 응답의 `contractVersion`은 `shared-profile/v1`이다. `conditions`에는 확인된 값이, `proposals[].previous`와 `patch`에는 바꿀 값이 들어간다. 삭제할 키는 변경안에 `null`로 표시한다. 현재 프로필에서 설정하지 않은 값은 `conditions`에 키가 없다.

| 검색 조건 | 화면과 RPC의 값 |
| --- | --- |
| `region_codes` | 시·도 2자리, 시·군·구 5자리, 법정동·읍·면 10자리 중 공식 목록에서 고른 코드 배열 |
| `sale_price_budget_max_won` | 필수 옵션을 제외한 분양가 상한을 원 단위 정수 문자열로 전달한다. 예를 들어 7억 원은 `"700000000"`이다. `budget_max_won`은 이전 구매 예산이다. |
| `exclusive_area_class_min`, `exclusive_area_class_max` | 희망 평형(Q-53). 주택형 표기의 주거전용면적 정수부를 1~999 정수(JSON 숫자)로 두 끝값을 함께 전달하며 양 끝을 포함한다. 예: 59㎡형~84㎡형은 `59`, `84` |
| `supply_area_min_m2`, `supply_area_max_m2` | 이전 기준(공급면적) 저장값. 읽기와 `null` 해제만 받고 새 값은 22023으로 거부한다. 새 평형을 정하면 서버가 이 두 키를 함께 비운다. 이전 기준으로 만든 대기 변경안의 승인은 22023 `search_profile_area_basis_outdated`로 막는다 |
| `move_in_start_month`, `move_in_end_month` | 이전에 저장한 입주월이다. 새 프로필 화면에서 입력하지 않는다. |

대화에서 희망 면적을 제안하려면 “희망 평형을 59㎡형~84㎡형으로”처럼 ㎡형(전용면적 정수부)으로 말한다. 평 단위·공급면적·소수 면적은 평형으로 환산하지 않고 다시 입력을 안내한다. 이전 기준(공급면적)으로 저장된 값은 화면에 “이전 기준(공급면적)으로 저장된 희망 면적 — 다시 입력해 주세요”로 보이고 맞춤 검색 조건에는 넣지 않으며 그 사실을 알린다. 희망 지역은 공식 지역 목록과 대조한다. 목록을 불러오지 못하면 지역 검색을 보류하고, 이미 승인한 분양가 상한과 희망 평형을 프로필에 표시한다.

결정 전 대기·거절·취소 상태는 현재 조건을 유지한다. 프로필을 승인한 뒤에도 저장된 분석의 조건·결과와 자금 항목은 그 분석에서 그대로 복원된다.

2026-11-23 서울 Supabase 개발 프로젝트에서 임시 계정 두 개로 검수했다. 한 계정이 공식 목록의 지역을 승인하고 같은 예산 변경안을 동시에 두 번 승인했을 때 버전은 변경안마다 한 번씩 올랐다. 다른 계정의 결정 요청은 거부됐으며 다시 로그인해 승인·거절·취소 이력과 원래 비교 결과를 조회했다. 실제 개발 인증에 연결한 로컬 브라우저에서는 합성 비교 결과의 대화에서 예산 8억 원을 승인하고 다음 검색을 열어 입력값을 확인했다. [마이그레이션](../supabase/migrations/20261123133946_shared_search_profile.sql) · [인증 검수](../scripts/smoke_shared_profile.mjs)

## 4. 화면별 구현 범위와 남은 검수를 확인한다

- **면적 표시(Q-53)**: 모든 화면의 면적 주 표시는 주거전용면적 평형이다(예: `59㎡형 · 전용 59.9314㎡`). 전용면적은 주택형 표기(`HOUSE_TY`, 바깥 공백 무시)나 확인된 전용면적 값에서만 정하고, 둘 다 없으면 ‘전용면적 미확인’으로 둔다. 공급면적은 `공급 81.55㎡`처럼 보조 줄의 부가 정보로 표시한다. 평 환산 표시는 쓰지 않는다. 공유 화면 함수는 `public/app/display.js`의 `houseTypeArea`·`areaMarkup`이고 저장 보고서(화면·PDF)는 `주거전용면적` 행 다음에 `공급면적(부가 정보)` 행을 둔다.
- **최근 분석(Q-54)**: 사이드바와 내 분석은 `list_recent_analyses(p_limit)` RPC(publishable key·사용자 JWT, 1~50)를 읽는다. 응답 행은 `analysisId`, `runId`, `title`, `status`, `updatedAt`, `modelNo`, `houseType`, `areaClass`다. 새 분석 제목은 게시 공고 목록의 단지명(청약홈 `HOUSE_NM`)이고 없으면 `공고 N · 주택형 M`이다. 제목 아래 보조 줄로 `59㎡형 · 059.9314B`(평형·주택형)를 보여 같은 단지의 분석을 구분한다. 채팅 목록의 최근 분석 줄도 같은 형식이다.
- **지역 칩(Q-54)**: 공고 카드·달력 일정·공고 상세·맞춤 검색 결과·채팅 공고 카드·분석 화면 머리에 지역을 칩으로 항상 표시한다. 확인 지역은 `regionName`, 코드 미확인 공고는 `addressRegion`과 ‘주소 기준’ 표시, 둘 다 없으면 ‘지역 미확인’이다. 공용 함수는 `regionChip`이며 주소 기준 값은 표시 전용이다. [공고 목록 계약](api/notice-directory.md#공고-목록을-읽는다)
- **희망 면적 조건(Q-53)**: 맞춤 검색·채팅 확인 카드의 조건은 `exclusiveArea: {basis: 'exclusive_area_class', min, max}`(정수 ㎡형, 양 끝 포함)다. 이전 공급면적 범위 카드(`supplyArea`)는 읽어서 ‘이전 기준’ 안내를 보이고 그대로 실행하지 않는다. [맞춤 검색 계약](api/notice-search.md)

- **진행 중인 청약 목록 페이지**는 B7 화면 통합 대상으로 등록했다. 로그인한 사용자가 예산 입력 전에도 오늘 접수 중인 공고를 열 수 있게 한다. 화면 착수 전 백엔드가 공고 일정과 범위를 받는 전용 조회 계약을 인계한다. 현재 `POST /api/v1/notices/search`는 지역·예산을 요구하는 맞춤 검색용이다. 카드·달력 시안과 검수 사례는 [개발 계획](development-plan.md#진행-중인-청약-목록-페이지를-준비한다)에서 확인한다.
- 공고 문서 작업자가 처리한 수집본에서는 호실 또는 동·호 라인 × 층 구간(`unit.kind`: `"room"` | `"band"`) 단위로 분양가·필수 옵션과 주택형 공급면적 각각의 확인 상태를 읽을 수 있다. 비교 결과·자금표·보고서·비교 대화 화면은 `unit.kind === "band"`일 때 `'가격 구간'`, 그 외에는 `'호실'` 문구를 표시하고, 개별 호실 번호를 추정하지 않는다. 본문 정정 표지(`in_pdf_correction_unverified`), 공식 색인 해시 변경(`official_document_hash_changed`), 구간 검산 보류(`band_household_count_mismatch`·`band_floor_overlap`) 등 보류 사유와 후속 행동을 함께 표시한다. 지원 서식, LH 외부 첨부 한계와 오프라인 표본 관측 범위는 [공고 문서 작업자](api/notice-documents.md)에서 확인한다.
- 비교 작업자는 공고 실행·업로드 보완 실행에서 대상 주택형의 평형(`HOUSE_TY` 전용면적 정수부)과 계약 기간이 확인되면 행정안전부 법정동코드·청약홈 공고/주택형 참고 공급면적(Q-38·Q-52)·카카오 로컬 도로명주소 좌표(Q-39)로 `comparison-evidence/v1`을 자동 구성해 수집본과 함께 원자 저장한다. 이후 같은 수집본의 기간·조건 변경 재계산은 외부 재조회 없이 저장된 근거를 재사용하며, 공고 부재·복수 공급면적은 참고값 없음/범위로만 표시하고 식별자 충돌·좌표 미확인 항목은 보류 사유를 표시한다. 이 경로는 오프라인 합성 검수까지 마쳤으며, 실제 공고 실검수(`scripts/verify_auto_evidence.py --live`)·개발 DB 마이그레이션 적용은 별도 단계다. [자동 비교 근거 계약](api/auto-comparison-evidence.md)
- 호실별 분양가·필수 옵션 원자료는 `result_snapshot.catalog`, 선택한 호실 또는 주택형의 확인 가격과 보류 사유는 `result.noticePrice`에서 읽는다. 빈 거래 목록의 의미는 `regionDecision`으로 확인한다.
- `#privacy`에서 로그인한 사용자가 삭제할 자료와 영향을 확인한다. 로그아웃 후에도 접수번호로 서비스 삭제와 백업 확인 상태를 따로 읽을 수 있다. [내 데이터 관리 계약](api/data-deletion.md)
- 실제 로그인 제공자, 화면 도메인, Production DB, 사용자 가치 검증과 59개 제품 수락 기준은 아직 별도 완료 조건이다.
