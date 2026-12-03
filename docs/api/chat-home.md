# 채팅 홈(S-01)과 공고 찾기(S-02) 계약

로그인한 사용자가 여러 채팅을 만들고 이어서 검토하며, 채팅 안에서 공고명이나 공고번호로 같은 이름의 회차를 구분해 고르는 계약이다. 비로그인 상태에서는 탐색과 분석을 실행하지 않고 로그인으로 안내하며, 예시 화면은 합성 자료임을 표시한다. [제품 기준](../prd/01-product-prd.md) · [오늘의 청약 목록](notice-directory.md) · [분석 실행 계약](analysis-runs.md)


## 프로필로 주택형을 추천한다

로그인한 사용자가 채팅 홈을 열면 `GET /api/v1/notices/recommendations`가 공유 프로필과 청약홈 공고 목록을 읽는다. 시·도, 시·군·구, 법정 읍·면·동 중 선택한 지역에 속하고, 같은 주택형의 전용 평형과 최고분양가가 조건을 모두 만족해야 한다. 평형을 비워 두면 전체 평형을 조회한다. 청약홈의 분양최고금액은 만원 단위이며, 저장한 분양가 상한과 원 단위로 비교해 같은 금액까지 포함한다. [청약홈 분양정보 조회 서비스](https://www.data.go.kr/data/15098547/openapi.do)

응답의 `status`는 조회 완료 `ready`, 일부 자료 미확인 `partial`, 프로필 설정 필요 `profile_incomplete` 중 하나다. `notices[].models`에는 선택 가능한 주택형과 `apiTopPriceWon`이 담긴다. 사용자가 **분석하러 가기**를 누르면 공고·회차·모델을 묶어 분석을 시작하고 내 분석으로 이동한다. PDF 확보와 호실 가격 비교는 분석 단계에서 진행한다.

일반 채팅에서도 청약 공고를 요청할 수 있다. 에이전트가 `recommendations` 의도로 지역·예산·희망 평형·접수 상태를 해석하고, 검증된 `recommendationConditions`를 해당 사용자 메시지에 저장한다. 첫 추천은 승인된 프로필에서 생략한 조건을 채운다. 같은 채팅에서 지역만 좁히면 직전 추천 카드에 적용한 분양가 상한·전용 평형·접수 상태를 이어받는다. `GET /api/v1/chats/{chatId}`는 현재 권한으로 목록을 읽어 `messages[].agentReply.recommendations`로 같은 주택형 카드를 돌려준다. 목록을 읽을 수 없으면 `unavailable`을 표시하며 대화는 계속 열 수 있다. 기존 조건 변경 제안과 프로필 승인은 별도 흐름이다.

## 1. HTTP 경로와 권한을 확인한다

모든 경로는 사용자 세션의 `Authorization: Bearer <access_token>`과 publishable key를 사용해 행 수준 보안(RLS)을 유지한다. 관리 키로 사용자 요청의 권한 검사를 우회하지 않는다. 응답에는 `Cache-Control: private, no-store`와 `Vary: Authorization, Origin`을 적용한다.

| 요청 | 동작 | 응답과 주요 오류 |
| --- | --- | --- |
| `GET /api/v1/chats?before=<UUID>&limit=<1..50>` | 최근 활동 시각 내림차순으로 본인 채팅 목록을 조회 | 200 `chat-home/v1`. 제목, 최근 활동 시각(`lastActivityAt`), 연결된 분석 수(`analysisCount`), 최신 분석·실행 상태(`latestAnalysis`: 제목·`houseType`·`modelNo`·`areaClass` 포함), 다음 커서(`nextCursor`). 잘못된 커서 404 |
| `POST /api/v1/chats` | 멱등 키(`requestId`)와 선택 제목(`title`, 생략 시 `새 채팅`)으로 새 채팅 생성 | 201 `chat-home/v1` + `Location`. 같은 키·같은 제목 재시도는 같은 채팅 반환, 같은 키·다른 제목은 409 `chat_conflict` |
| `GET /api/v1/chats/{chatId}` | 본인 채팅의 메타데이터, 메시지(`messages`), 연결된 분석(`analyses`) 조회 | 200 `chat-detail/v1`. 에이전트 기능이 켜진 메시지는 `agentReply`(`status`, `model`, `intent`, `answer`, `citations`, `searchProposal`, `profileProposal`, `lookupQuery`, `completedAt`)를 함께 반환. 없거나 다른 계정의 채팅은 404 `chat_not_found` |
| `PATCH /api/v1/chats/{chatId}` | 본인 채팅 제목(`title`, 1~200자) 변경 | 200 `chat-home/v1`. 빈 문자열·제어문자는 400 `invalid_chat_input`, 타인·없는 채팅은 404 `chat_not_found` |
| `POST /api/v1/chats/{chatId}/messages` | 규칙 기반 분류로 사용자 메시지(`role: user`)와 정형 응답(`role: assistant`)을 즉시 기록하고, 공고 찾기 의도면 조회 결과를 함께 반환. `private.agent_settings.enabled = true`면 채팅 에이전트 대기열(`queued`)을 함께 적재 | 200 `chat-message/v1`. `{ userMessage, assistantMessage, agentReply, action, lookup, lookupError }`. 기능이 꺼져 있으면 `agentReply: null`. 같은 `requestId` 재전송은 멱등 복원, 본문 불일치는 409 `chat_conflict` |
| `POST /api/v1/chats/{chatId}/replies/{replyId}/decision` | 채팅 에이전트가 제안한 탐색 조건 확인 카드를 `confirm`·`reject`·`cancel`로 결정. `confirm`일 때만 선택 수정 조건(`conditions`)을 포함해 기존 맞춤 검색 경로(`read_notice_search_index` + `evaluateNoticeSearch`)를 실행하고 결과 요약을 채팅에 기록 | 200 `chat-search-decision/v1` + `searchResult`. `reject`·`cancel`은 검색 색인을 조회하지 않고 미실행으로 기록. 잘못된 수정 조건 400 `invalid_search_input`, 타인·없는 채팅/응답 404 `chat_not_found`, 이미 다른 상태로 결정·조건 충돌 409 `chat_conflict`, 출처 제한 403 `search_source_restricted`, 색인 미준비 503 `search_index_not_ready` |
| `POST /api/v1/chats/{chatId}/analyses` | 선택한 공고·회차·주택형(`input`)의 분석을 현재 채팅에 연결해 실행 접수 | 202 + `Location: /api/v1/analyses/{analysisId}/runs/{runId}`. 타인 채팅 404, 다른 채팅으로 같은 키 재사용 409 `chat_conflict`, 공고·주택형 검증 실패 409, 속도 제한 429 `Retry-After: 60` |
| `GET /api/v1/notices/lookup?q=<질의>&mode=<auto\|name\|number>` | 공유 공고 색인에서 공고명·공고번호로 회차를 구분해 검색 | 200 `notice-lookup/v1`. 잘못된 질의 400 `invalid_lookup_input`, 출처 제한 403 `search_source_restricted`, 색인 미준비·만료 503 `search_index_not_ready` |

미로그인·만료·익명 세션은 모든 경로에서 401 `authentication_required`를 반환한다. 허용 목록에 없는 `Origin`은 403 `origin_not_allowed`, 허용하지 않는 메서드는 405 `method_not_allowed`와 `Allow` 헤더를 반환한다.

## 2. 규칙 기반 즉시 응답과 LLM 총괄 에이전트를 구분한다

채팅 입력창(`POST /api/v1/chats/{chatId}/messages`)은 먼저 결정적 규칙으로 동작을 분류해 정형 응답을 즉시 기록한다.

- **공고번호 찾기(`lookup` / `number`)**: 10자리 숫자 또는 `공고번호 9900000040 찾아줘` 같은 숫자 질의. `noticeNo`와 `houseManageNo`를 대조한다.
- **공고명 찾기(`lookup` / `name`)**: 공백·NFC 정규화 기준으로 게시된 공고명을 부분 일치 검색한다. 2026-12-03(Q-64)부터 질의를 NFC·소문자·한글/영문/숫자 단어로 나눠 조사, 요청·수식 불용어(정리해줘·알려줘·알려줘요·청약·공고·자세히 등)와 붙여 쓴 요청·도메인 접미사(2자 이상 남을 때만 반복 분리, `단지`·`정리`·`아파트` 제외), 한 글자 단어를 뺀다. 유효 단어가 없으면 일치시키지 않으며, 최소 한 단어가 공고명에 있고 나머지 단어가 공고명 또는 지역 이름·주소 지역(`addressRegion`)의 단어 앞부분과 일치할 때만 일치로 본다. 예를 들어 `래미안 원펜타스 청약 일정 알려줘`, `래미안원펜타스청약`, `래미안원펜타스찾아줘`, `원펜타스분양일정알려줘`는 핵심 단지명으로 찾고, `2단지`·`e편한세상`·`송정리`는 훼손하지 않으며, `청약 공고 알려줘`·`자세히알려줘`·`청약공고알려줘`·`중`·`동`이나 지역명 단독 질의는 과다 일치하지 않는다. `private.post_chat_message`의 규칙 기반 응답(`assistantMessage`)과 `evaluateNoticeLookup`, 채팅 에이전트의 `lookup_notices` 도구 및 작업자 문맥 정렬이 모두 같은 규칙을 써서 조회 건수와 응답 문구가 어긋나지 않는다(A-58). [에이전트 코어](agent-core.md)
- **PDF 보완 안내(`pdf_guide`)**: `PDF 올리기`·`공고문 업로드` 등 PDF 보완 질문에는 공고를 먼저 고른 뒤 분석 화면에서 PDF로 보완할 수 있다는 정형 안내를 반환한다.
- **자유 대화·탐색 조건·안내(`help`)**: 자연어 탐색 조건("광진구랑 성동구에서 7억 이하, 84㎡ 정도로 찾아줘"), 공유 프로필 반영 요청("다음에도 이 조건으로 써줘"), `?`로 끝나는 질문, 청약 자격·가점·대출·시세 전망·매수 여부 등 지원 범위 밖 질문에는 규칙 기반 안내를 즉시 반환한다.
- **질문형 공고명 키워드(`help` → `lookup`)**: 2026-12-03부터 `대광로제비앙 모아엘가 분양 일정 알려줘`·`원펜타스 청약 일정 언제야?`처럼 `?`·`알려줘`로 끝나는 질문이라도 유효 단어가 1~4개이고 자격·가점·대출·전망·추천·비교·접수 상태(접수 중·마감·진행 중)·위치(어디·근처) 요청이 아니며 탐색 조건·공유 프로필·인사 요청도 아니면, 서버가 그 단어를 공고명 조회 후보로 함께 보낸다. `private.post_chat_message`([마이그레이션 20261203120000](../../supabase/migrations/20261203120000_chat_lookup_routing.sql))는 메시지에서 같은 규칙으로 후보를 다시 만들어 대조하고, 단어 가운데 공식 시·도 약칭이나 시·군·구·읍·면·동 이름(행정 접미사를 붙였을 때 같은 이름 포함)이 없고 게시 공고명과 1건 이상 맞을 때만 `lookup`으로 기록한다. 이때 응답의 `action`은 `lookup`이고 공고명 조회와 같은 문구·결과 카드(`lookup`)가 붙으며 즉시 응답의 건수와 카드 건수는 같다. 맞는 공고가 없거나 지역 이름이 섞였거나 출처가 제한되면 기존 `help` 안내를 그대로 반환한다. 예: `서울 청약 있어?`·`광진구 센트럴 알려줘`는 `help`이고, `송도 청약 있어?`도 `송도동`이 공식 동 이름이므로 `help`로 남아 AI 답변(공고명 대체 조회)이 처리한다. 에이전트 대기열의 `original_action`도 실제 기록한 동작(`lookup` 또는 `help`)이다.

`private.agent_settings.enabled = true`이면 같은 메시지에 대해 비동기 에이전트 응답 작업(`private.chat_agent_replies`, 기준 모델 `gpt-6.2-sol`)을 대기열에 적재한다. [에이전트 코어](agent-core.md) · [맞춤 검색 계약](notice-search.md)

- **확인 전 미실행(R-12·A-15·A-16)**: 에이전트는 맞춤 검색을 직접 실행하지 않는다. 공식 5자리 지역 코드·원 단위 예산(필수, A-19)과 희망 평형·입주 시기(선택, A-18)를 추출해 확인 대기(`searchProposal.status = 'pending'`) 카드만 만든다. 희망 평형은 `exclusiveArea: {basis: 'exclusive_area_class', min, max}`(주거전용면적 정수부, 정수 ㎡형, 양 끝 포함, Q-53)다. 공급면적·평 단위·소수 면적은 평형으로 환산하지 않고 확인 질문을 만든다. 이전 계약의 `supplyArea` 카드는 서버 검증이 거부하고(`legacy_supply_area_basis`), 이미 저장된 이전 카드는 화면에서 ‘이전 기준(공급면적)’ 안내와 다시 입력 버튼만 보인다. 동명 지역(예: 중구)이나 목록에 없는 지역은 코드를 지어내지 않고 확인 질문을 만든다.
- **확인 시 기존 맞춤 검색 실행**: 사용자가 확인 카드에서 확인(또는 인라인 수정 후 확인)을 누르면 `POST /api/v1/chats/{chatId}/replies/{replyId}/decision`이 기존 `read_notice_search_index` + `evaluateNoticeSearch`를 실행해 결과 요약(`chat-search-summary/v1`, 조건 충족·확인 필요 건수 및 공고 카드 최대 10건씩)을 저장하고 채팅에 요약 메시지를 기록한다. 거절·취소·미응답은 아무것도 실행하지 않는다.
- **공유 프로필 변경안(R-13·A-28)**: "다음에도 이 조건으로" 같은 요청은 `private.create_chat_profile_proposal`로 기존 `public.profile_change_requests`·`private.search_profile_proposals`에 `status = 'pending'`(`analysis_id = null`, `run_id = null`) 행만 생성한다. 승인은 기존 O-3(`decide_search_profile_change`)에서만 하며 에이전트는 승인하지 않는다.
- **화면 표시와 폴백(A-58)**: 대기열 작업이 `queued`·`leased`일 때만 `AI 응답 작성 중`을 표시하고 폴링한다. `answered`가 도착하면 `AI 응답` 배지와 모델 이름을 표시하고, `null`·`rejected`·`failed`·`expired`에서는 `작성 중`을 표시하지 않고 규칙 기반 응답만 유지한다.

클라이언트는 `public.chat_messages`에 `role: 'user'`만 직접 삽입할 수 있도록 기존 RLS 정책(`user_message_only`)을 유지한다. `role: 'assistant'` 응답은 `security definer` 서버 함수(`private.post_chat_message`, `private.decide_chat_search_proposal`)가 정형 문구와 검증된 조회·검색 결과로만 생성·기록한다.

## 3. 같은 이름 회차 구분과 조회 범위 밖을 표시한다

별도 공고 찾기 화면(`#lookup`)의 `GET /api/v1/notices/lookup`과 채팅에서 메시지로 요청한 회차 조회는 게시된 공유 색인의 **접수 중·접수 예정·접수 종료·일정 확인 필요** 공고를 조회한다(지원 대상 외 `unsupported` 유형은 제외하고 건수를 `counts.excludedUnsupported`에 남긴다). 채팅의 **조회한 공고 회차 보기**에서 별도 화면으로 이동해 회차와 주택형을 고를 수 있다.

- **미병합 원칙**: 공고명이 같은 여러 회차를 하나로 합치지 않는다. 각 항목마다 `edition`(모집공고일), `noticeNo`(공고번호), `houseManageNo`(주택관리번호), `kind`(`new_sale` 신규분양·`unranked` 무순위·`remaining` 잔여세대·`resupply` 재공급·`unknown` 유형 확인 필요), `applicationStatus`(접수 상태), `regionName`, `models`와 `sameTitleCount`를 함께 반환한다.
- **조회 범위·관측 시각**: 응답의 `publicationWindow`, `observedAt`, `coverage`, `scopeIssues`, `outOfScopeNotice`를 화면에 표시한다. 일치하는 항목이 없으면 해당 모집공고일 구간과 관측 시각 안에서 찾지 못했으며 그 밖의 회차는 **조회 범위 밖**임을 안내한다.
- **부분 수집 보류**: 색인의 `coverage.status`가 `complete`가 아니면 0건을 정상 0건으로 확정하지 않는다. 화면은 "수집이 완전하지 않아 0건으로 확정하지 않습니다"로 보류하고, 서버 함수가 기록하는 assistant 응답도 0건 확정 문구 대신 누락 가능성을 안내하며 찾은 건수에도 같은 단서를 붙인다.
- **S-03 및 채팅 연결**: 사용자가 회차를 고르면 기존 주택형 선택 다이얼로그(`models[].analysisInput`·`selectionBlockers`)로 이어진다. 채팅 공고 카드에서 바로 분석을 시작하거나 채팅에서 회차 조회 화면을 열어 시작하면 `start_chat_notice_workspace(p_chat_id, p_request_key, p_input)`가 새 분석을 해당 채팅에 연결하고 `enqueue_analysis_run`을 같은 트랜잭션에서 실행한다.
- **분석 제목(Q-54)**: 새 분석의 제목은 게시 공고 목록의 단지명(청약홈 `HOUSE_NM`, 예: `청량리 롯데캐슬 하이루체`)이고, 단지명을 찾지 못하면 이전 자동 라벨 `공고 N · 주택형 M`이다. 마이그레이션 `20261128120000_exclusive_area_basis.sql`은 이전 자동 라벨과 정확히 같은 분석·채팅 제목만, 입력 스냅샷 카탈로그의 `HOUSE_NM` 보고값이나 연결 공고 행에서 확실히 얻은 단지명으로 바꾼다. 사용자가 바꾼 제목은 그대로 둔다. 목록에서는 제목 아래 `59㎡형 · 059.9314B`(평형·주택형) 보조 줄로 같은 단지의 분석을 구분한다.
- **지역 칩(Q-54)**: 공고 찾기 결과와 검색 요약의 공고 카드에는 지역 칩을 항상 표시한다. 코드가 확인되지 않은 공고는 `addressRegion`(주소 기준, 표시 전용)을, 그것도 없으면 ‘지역 미확인’을 보인다.

## 4. DB 영속 구조와 삭제 범위 연동을 확인한다

[채팅 홈·공고 찾기 마이그레이션](../../supabase/migrations/20261126080318_chat_home_and_lookup.sql)은 기존 `public.chats`, `public.chat_messages`, `public.analyses`를 사용하고, [채팅 에이전트 마이그레이션](../../supabase/migrations/20261126160000_chat_agent_replies.sql)은 비공개 대기열 테이블 `private.chat_agent_replies`(RLS 활성, 직접 권한 0건, 프롬프트 원문·색인 원문 비저장)와 작업자·확인 RPC를 추가한다.

- `public.chats.request_key`, `public.chat_messages.request_key`, `public.chat_messages.message_order`를 추가해 중복 요청 멱등성과 동일 시각 메시지의 시간순 정렬을 보장한다.
- `private.chat_agent_replies`는 `user_message_id -> public.chat_messages(id)`와 `(chat_id, user_id) -> public.chats(id, user_id)`에 `on delete cascade`로 연결돼 있어, 기존 개인 자료 삭제 범위(`chat`, `analysis`, `message`, `account`)와 계정 삭제 시 함께 삭제되며 진행 중 작업자의 쓰기는 `PT404`로 차단된다.
- 로컬 검사는 합성 자료와 `StubProvider`·PGlite·로컬 HTTP 서버·Playwright 브라우저에서 수행한다. 실제 OpenAI 실호출, 원격 Supabase 적용, 실제 Auth 기기 전환 통합 검수, PRD 수락 기준 최종 검수는 별도 절차다. [DB 검사](../../tests/database/chat-home.test.mjs) · [채팅 에이전트 DB 검사](../../tests/database/chat-agent.test.mjs) · [채팅 에이전트 Python 검사](../../scripts/test_chat_agent.py) · [API 검사](../../tests/backend/notice-lookup.test.ts) · [브라우저 검사](../../tests/browser/chat-home.test.mjs) · [채팅 에이전트 브라우저 검사](../../tests/browser/chat-agent.test.mjs)

## 청약 프로필로 새 대화를 시작하고 탐색을 중지한다

로그인한 사용자는 `manage_search_profile`로 프로필을 만들거나 복사·선택·저장한다. 각 요청에는 멱등 키와 현재 revision을 보낸다. 확인한 이름·목적지·조건을 한 트랜잭션으로 저장하며 다른 버전을 편집한 경우 409를 반환한다. 프로필 선택과 저장 후 홈은 선택한 프로필 기준으로 추천을 다시 조회한다.

프로필 화면에서 시작할 때 첫 `POST /api/v1/chats/{chatId}/messages`에 `profileId`와 `profileRevision`을 함께 보낸다. 서버가 선택값과 버전을 대조한 뒤 해당 시점의 추천 조건을 대화에 연결한다. 이후 다른 프로필을 선택해도 먼저 시작한 대화는 저장된 조건을 사용한다.

대기·실행 중인 탐색은 소유자가 `POST /api/v1/chats/{chatId}/replies/{replyId}/stop`에 빈 JSON 객체를 보내 중지한다. 응답에는 `chat-stop/v1`의 현재 `agentReply`가 들어 있다. 같은 요청을 재시도할 수 있다. 응답 작성이 먼저 끝났으면 해당 답변을 반환한다. 중지가 먼저 처리되면 작업자가 진행 중 요청의 연결을 닫고 뒤늦게 도착한 답을 저장하지 않는다.
