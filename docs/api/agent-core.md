# LLM 총괄 에이전트 코어와 비교 대화·채팅 홈 연결

2026-11-26 작성(2026-11-27 채팅 홈 연결 추가). 사용자 결정(Q-40·Q-42·Q-43, [결정 기록](../prd/02-decision-log.md))에 따라 비교 대화(S-05)와 채팅 홈(S-01)에 연결하는 Python 기반 LLM 총괄 에이전트 코어, 검증기, 비동기 작업자 대기열, 비용 기록 및 운영 키 관리 계약을 기록한다. 이 문서는 구현 구조와 오프라인 합성 검수 범위를 설명하며, 실제 OpenAI 호출 품질 평가와 운영 모델 채택·제품 수락 기준(A-01~A-59) 통과를 뜻하지 않는다.

## 1. 구조와 모듈 구성

서비스 작업자(`manage_notice_services.py`의 `release()`)와 Colab 재현 제출본([Colab 재현 계획](../colab-reproducibility.md))이 같은 코어를 실행할 수 있도록 Python 3.9 표준 라이브러리만 사용하는 평면 모듈을 `scripts/` 바로 아래에 둔다.

| 모듈 | 역할 |
| --- | --- |
| [`scripts/agent_llm.py`](../../scripts/agent_llm.py) | 공급자 인터페이스(`LLMProvider`), OpenAI Responses API(`POST https://api.openai.com/v1/responses`) 어댑터(`OpenAIResponsesProvider`), PRD §7.6.1 단가표 기반 비용 추정, 테스트·오프라인 회귀용 합성 대역(`StubProvider`, 비교 대화·채팅 홈 겸용) |
| [`scripts/agent_data_search.py`](../../scripts/agent_data_search.py) | 분석 대화 자료 검색 도구 `search_analysis_data`(Q-67). 공고·주택형·단지 정보·호실·납부 일정·수집 실거래를 구조화 필드와 키워드로 찾고 미리 찾기(`pre_retrieve`)를 제공한다. 임베딩·외부 API 없음 |
| [`scripts/agent_prompts.py`](../../scripts/agent_prompts.py) | 비교 대화용(`agent-core-v6`, `AGENT_TURN_OUTPUT_SCHEMA`, 공고문 원문 확인 도구 `read_notice_document`, 자료 검색 도구 `search_analysis_data`) 및 채팅 홈용(`chat-agent-v6`, `CHAT_TURN_OUTPUT_SCHEMA`, Q-57의 일회성 공고 추천 조건과 Q-53의 전용 평형, 마크다운·표 금지와 주택형 생략 안내) 한국어 시스템 프롬프트와 외부 자료·질문 구분 태그(`<DATA_JSON>`, `<RECENT_MESSAGES>`, `<USER_MESSAGE>`) |
| [`scripts/agent_tools.py`](../../scripts/agent_tools.py) | 비교 대화 도구 4종(`read_comparison_summary`, `explain_holds`, `propose_period_change`, `propose_condition_change`)과 출처별 `llm_permission` 필터, 채팅 홈 도구 4종(`lookup_notices`, `extract_search_conditions`, `propose_shared_profile_change`, `describe_service_capabilities`). `lookup_notices`는 공고명 키워드를 단어 단위로 대조하고 회차별 접수 일정·입주 예정월·주택형(회차당 최대 20개, 넘으면 `omittedModelCount`)·공급면적·API 최고 분양가를 돌려준다. 제안 도구는 초안만 만들며 검증·실행·저장은 서버와 DB가 수행 |
| [`scripts/agent_orchestrator.py`](../../scripts/agent_orchestrator.py) | 비교 대화 턴(`run_turn`, `validate_turn_output`, 공고문 원문 확인 `_read_notice_document`) 및 채팅 홈 턴(`run_chat_turn`, `validate_chat_turn_output`, 공고명 키워드 대체 조회 `_keyword_lookup_fallback`). 도구 호출 루프, A-58 근거(숫자·금액·면적·날짜·건수·행정구역명) 일치·금지 표현·제안 형식 검증 |
| [`scripts/agent_cli.py`](../../scripts/agent_cli.py) | 합성 또는 고정 `comparison/v1` 파일로 한 턴을 실행해 JSON을 출력하는 CLI(`--provider stub|openai`, `--model`). Colab과 평가셋 비교에서 직접 재사용 |
| [`scripts/agent_worker.py`](../../scripts/agent_worker.py) | DB 대기열에서 비교 대화(`claim_agent_reply`) 및 채팅 홈(`claim_chat_agent_reply`) 에이전트 응답을 임대·실행·검증·저장하는 작업자 모듈(`manage_notice_services.py`의 `agent` 역할이 호출). 기본 임대는 300초이며, 공고문 원문 확인 시 `fetch_official_notice_pdfs`로 청약홈 공식 PDF를 다시 받는다(요청 15초, 전체 40초, 남은 임대 시간으로 상한 제한) |

금액·면적·지역·통계·권한·승인 여부는 기존과 동일하게 서버 코드가 판정한다. LLM은 의도 해석, 조건 변경 제안 초안, 구조화 근거를 연결한 한국어 설명만 맡는다.

## 분석에 없는 공개 정보를 검색한다

분석 대화에서 법령을 물으면 적용 시점에 맞는 공식 원문을 검색해 인용한다. `agent-core-v4`부터 구조화 응답에 `externalQuery`를 둔다. 답을 분석 내부에서 확인한 경우 검색을 생략한다. 분석·공고문 자료로 답할 수 없는 부분이 남으면 "확인할 수 없습니다"로 끝내지 않고 `externalQuery`로 공개 정보를 찾는다. 외부 정보가 필요한 경우 서버는 공개 검색어만 같은 모델의 별도 Responses 요청에 보낸다. 검색을 수행한 뒤 필요하면 원문 열기와 문서 내 찾기를 포함해 최대 세 차례 도구를 사용할 수 있다. 웹 요청의 기본 총 시간 한도는 45초다. 비교 원본·사용자 프로필·업로드를 검색 요청에 첨부하지 않는다. 검색 도구가 조회한 출처 중 URL 인용이 연결된 설명만 원문 링크와 함께 답변에 덧붙인다. `external_web` 인용은 저장 및 다시 열기를 지원한다. 검색 실패와 인용 가능한 결과가 없는 경우에는 각각 그 상태를 알려준다. 검색 지시는 사실 하나마다 한 줄에 200자 이내 문장(최대 4줄)과 마크다운 금지를 요구한다. 인용 문장은 340자(`MAX_WEB_PASSAGE_CHARS`)를 넘으면 버리므로, 2026-12-03 재현에서 여러 사실을 쉼표로 이은 약 350자 한 문장이 버려져 검색은 성공했는데 "공개 출처를 확인하지 못했습니다"로 답한 사례를 막기 위해서다. 웹 응답의 검색·열기 하위 호출 중 일부가 완료되지 않아도(예: 원문 열기 실패) 전체를 닫지 않는다(Q-65, 2026-12-03 사용자 결정). 미완료 하위 호출은 건너뛰고, 완료된 하위 호출이 조회한 출처에 연결된 인용 문장만 쓴다. 미완료 호출에서만 나온 URL이나 출처 목록에 없는 URL을 하나라도 가리키는 문장은 버린다. 완료된 하위 호출이 없으면(`all_subcalls_incomplete`) 또는 완료된 검색(`search`)이 없으면(`no_completed_search`) 지금처럼 형식 오류로 닫아 "외부 검색에 연결하지 못했습니다"로 답하고, 남은 인용 문장이 없으면 "공개 출처를 확인하지 못했습니다"로 답한다. 최상위 응답 `status`가 `completed`가 아니면(`incomplete` 등) 계속 실패로 처리한다. 출력 한도로 끊긴 응답은 최종 메시지와 인용 위치가 잘렸을 수 있고 사용량 기록도 미완료 응답을 거부하기 때문이다(`response_incomplete`). 외부 검색마다 결과 코드와 숫자를 `usage.webDiagnostics`로 작업자 저장 호출에 보내고 `private.analysis_agent_replies.web_diagnostics`에 남긴다(Q-66, 3절). 분석 부분은 기존 검증기로 확인하고 검색 내용은 계산·조건 변경에 사용하지 않는다. [OpenAI 웹 검색](https://developers.openai.com/api/docs/guides/tools-web-search)

같은 채팅에서 지역만 바꾸면 사용자가 해당 발화를 보낸 시점에 이미 받았던 추천 조건을 이어받는다. 워커는 서버가 저장한 조건과 새 발화를 결합한다. 모델에는 이전 추천 결과가 있었다는 표시만 전달한다.

## 분석 자료와 공고문으로 답한다

2026-12-03 사용자 요청(Q-64)에 따라 분석 대화는 분석에 쓴 수집 자료를 직접 읽고 답한다.

- **수집 자료**: 작업자는 `read_agent_reply_context`가 출처 권한(`llmSourcePolicy.allowedSources`)으로 이미 걸러 낸 비교 결과를 그대로 모델에 전달한다. 이전 작업자는 같은 결과를 빈 권한표로 한 번 더 걸러 공고 가격(`noticePrice`)과 비교 단지(`comparables`의 `tradeStats`·`observations`)를 모두 지웠다. 이 때문에 실거래 질문에 답하지 못했다. 작업자 문맥에 `sourcePermissions`가 따로 있으면 이전처럼 그 권한으로 다시 거른다. `noticeDocument`와 `read_notice_document`도 `applyhome_notice_pdf`가 허용된 수집본에서만 전달한다.
- **공고문 자료(`noticeDocument`)**: `applyhome_notice_pdf` 출처가 LLM 입력과 저장·재사용·표시 권한 모두 허용이고 분석 자료가 실수집본(`data_origin = 'collected'`)일 때만 `private.analysis_notice_document`가 만든다. 청약홈 공식 문서(`applyhome:` 4단 식별자, `sha256:` 판본, 같은 공고 대상), 수락·출처 확인된 판본(`(document, version)` 일치) 근거만 쓴다. 담는 값은 단지 주요정보, 분양가와 필수 옵션 근거가 모두 공식 판본으로 확인된 대상 주택형 호실별 가격 구성(최대 40개), 대상 주택형 최소·최대 총액 호실의 공식 판본 납부 일정이다. 업로드 PDF와 구판본·누락 근거는 넣지 않는다. 크기는 120,000바이트로 제한하며 초과 시 존재하는 항목만 납부 일정→호실→단지 정보 순으로 덜어 낸다. 원문을 다시 받는 데 쓰는 `pdf`(문서 식별자·판본·청약홈 공식 상세 URL)는 작업자만 읽고 모델 입력에서 뺀다.
- **공고문 원문 확인(`read_notice_document`)**: `noticeDocument.pdf`(청약홈 `www.applyhome.co.kr` HTTPS URL, 공식 `applyhome:`·`sha256:` 판본)가 있고 `applyhome_notice_pdf`가 허용될 때만 모델에 제공한다. 한 턴에 한 번만 시도할 수 있으며(실패·판본 변경 후 재시도 불가), 작업자가 같은 공고 페이지에서 공식 PDF를 다시 받아 식별자·판본이 일치하는 문서만 남긴다. 판본이 바뀌었으면 `document_version_changed`로 읽지 않는다. 같은 모델의 별도 Responses 요청에 PDF(`input_file`)와 질문만 보낸다. 이 요청은 시간 한도 90초(남은 턴 임대 예산으로 추가 제한, 최종 답변용 35초 확보), 재시도 없음, 출력 2,000토큰이다. 돌려받는 값은 원문 발췌 최대 6개와 쪽 번호다. 발췌와 쪽 번호는 근거 대조(A-58)에 추가한다. 질문에 도로명·동호수 주소, 예산·소득 금액, 키·계좌·주민등록번호 같은 개인 정보가 있으면 외부 검색과 같은 기준(`_PRIVATE_QUERY`)으로 `private_document_question`을 돌려주고 읽지 않는다.

## 분석 자료를 검색해 답한다 (Q-67)

2026-12-03 사용자 요청(Q-67)에 따라 분석 대화는 분석 때 외부 API로 모은 자료(청약 공고, 공식 공고문 PDF에서 확인한 값, 주변 실거래)를 먼저 찾아 답하고, 그 자료로 답할 수 없는 공개 정보만 외부 검색한다. 검색은 구조화 필드와 키워드 대조이며 임베딩·벡터 DB·유료 외부 API를 쓰지 않는다. `agent-core-v6`부터 적용한다.

**문맥에 빠지거나 잘렸던 자료(2026-12-03 운영 재현 기준).** 기존 문맥(`read_agent_reply_context`)은 다음 자료를 모델에 주지 않았다.

| 자료 | 저장 위치 | 기존 대화 문맥 | Q-67 이후 |
|---|---|---|---|
| 공고 API 필드(공고명·위치·공고일·접수일·입주 예정월) | `analysis_input_snapshots.result_snapshot.catalog.notice.fields` | 없음 | 검색 가능(`notice`) |
| 주택형(공급면적·API 최고 분양가) | `catalog.housingTypes` | 없음 | 검색 가능(`housing_type`) |
| 공고문 호실 가격 구성 | `catalog.rooms` | 대상 주택형 확인 호실 최대 40개 | 모든 주택형, 공식 근거가 있는 호실 최대 2,000개. 일부 근거가 공식이 아니면 금액 없이 `held` |
| 단지 주요정보 | `catalog.complexInfo` | 값 300자에서 자름 | 값 400자, 이름 80자 |
| 납부 일정 | `private.analysis_funding_schedule_snapshots` | 대상 주택형 최소·최대 총액 호실 2개 | 공식 판본으로 확인된 모든 일정, 최대 600개 |
| 수집 실거래 전체 행(다른 동·다른 평형·취소 거래 포함) | `catalog.tradeBatches` | 비교 단지 관측값만. 제외 행에는 가격·날짜 없음 | 최대 10,000행 검색 가능. 비교 포함·제외 사유·비교 밖을 표시 |
| 공고문 PDF 전체 원문 | 저장하지 않음 | 없음 | 검색 대상 아님. 계속 `read_notice_document`로 한 턴 한 번 읽음 |
| 통근 시간 | 저장하지 않음 | 없음 | 해당 없음 |
| 뉴스(`naver_news`)·사용자 업로드 | — | 항상 제외 | 항상 제외 |

**DB 함수.** [분석 자료 검색 마이그레이션](../../supabase/migrations/20261203140000_analysis_data_search.sql)은 새 함수 `public.read_agent_reply_search_data(p_reply_id, p_generation, p_lease_token)`만 더한다. `service_role` 전용이고 `security definer`·`volatile`·`search_path = ''`이다. `read_agent_reply_context`와 같은 임대 검사(`private.lock_leased_agent_reply`)를 거쳐 임대가 다르거나 만료되면 `PT409`, 응답이 없으면 `PT404`를 낸다. 그 응답의 기준 분석 실행이 끝난 실수집본(`data_origin = 'collected'`)이 아니면 `{status: 'unavailable'}`이다. 수집본 출처 중 표시 권한이 철회된 출처가 있거나 묶인 업로드가 비활성이면 `{status: 'restricted'}`로 아무 자료도 주지 않는다. 그 밖에는 `{status: 'ok'}`에 다음 구역을 출처별 `private.source_llm_allowed`가 허용할 때만 넣는다.

- `notice`: 위 공고 API 필드 중 `reported` 문자열 값(240자).
- `housingTypes`: 주택형 번호·주택형·공급면적·API 최고 분양가.
- `noticeDocument`: `applyhome_notice_pdf`가 허용될 때만 만든다. 청약홈 공식 문서(`applyhome:` 식별자, `sha256:` 판본, 수락·출처 확인, 같은 공고 대상) 근거만 쓴다. 업로드 PDF 근거 값과 업로드 식별자는 넣지 않는다. 잘린 경우 `roomsTruncated`·`paymentSchedulesTruncated`를 표시한다.
- `trades`: `apt_trade`·`apt_rights` 중 허용된 출처의 수집 행과 월별 수집 상태(`collections`), `totalRows`, `truncated`.

기존 `read_agent_reply_context`는 바꾸지 않는다. 마이그레이션만 먼저 적용되고 작업자가 이전 커밋(`e2e1cab`)이어도 그 작업자는 새 함수를 부르지 않으므로 그대로 동작한다. 반대로 새 작업자가 함수가 없는 DB를 만나면(`PT404`가 아닌 404·형식 오류 등 `WorkerRpcError`) 또는 응답이 8MB(`MAX_AGENT_SEARCH_DATA_BYTES`)를 넘으면 검색 자료 없이 문맥만 검색해 답한다. 임대 상실(`PT409`)과 응답 삭제(`PT404`)는 기존과 같이 턴을 멈춘다.

**검색 도구(`search_analysis_data`, [`scripts/agent_data_search.py`](../../scripts/agent_data_search.py)).** 입력은 모두 필수이며 쓰지 않는 값은 `null`이다(엄격 스키마).

| 입력 | 뜻 |
|---|---|
| `query` | 검색어(200자 이내). 조사·요청어를 빼고 단어 단위로 대조 |
| `kinds` | `notice`·`housing_type`·`complex_info`·`room`·`payment_schedule`·`trade` 중 일부 |
| `room` | `105동 1201호`처럼 동·호 |
| `dateFrom`·`dateTo` | `YYYY-MM` 또는 `YYYY-MM-DD` |
| `minWon`·`maxWon` | 원 단위 정수 문자열. 종류별 대표 금액(호실 분양가, 거래 금액, 일정 총액)만 비교 |
| `complexName` | 거래 단지명 일부 |
| `areaClass` | 전용면적 정수부 평형(Q-52). 공급면적과 섞지 않는다 |

`room`·날짜·평형이 `null`이면 `query`의 `1201호`, `2026년 1월`, `84㎡형` 같은 표현에서 채운다. 결과는 `{ok, dataScope, matchCount, returned, truncated, items, tradeSummary, sourceTruncated}`다. 거래가 아닌 항목은 최대 20개, 거래는 최대 30개를 돌려주고 나머지는 `truncated`로 알린다. `tradeSummary`는 맞는 거래 전체의 건수·취소 건수·비교 포함 건수·최저·중위·최고가와 그 기간의 수집 상태(`complete`·`partial`·`unknown`)다. 거래 항목에는 `comparison`(`comparable:<단지>`, `excluded:<사유 코드>`, `not_in_comparison`)을 붙이고 원본 기록 식별자·쪽·위치는 내보내지 않는다. 한 턴에 3회까지 부를 수 있고 넘으면 `search_limit`이다. 검색 자료는 턴마다 한 번만 읽는다. 검색 자료가 없으면(`unavailable`·`restricted`·이전 DB·크기 초과) 같은 도구가 이미 받은 문맥(비교 관측값·`noticeDocument`)만 찾고 `dataScope: 'context_only'`로 알린다.

**미리 찾기.** 질문에 분양가·호실·동·실거래·납부·전매·입주·주택형·평형 같은 분석 자료 표현이 있으면 작업자가 모델 호출 전에 같은 검색을 한 번 돌려 최대 12개 항목을 `<ANALYSIS_DATA_SEARCH>`로 첫 입력에 붙인다. 결과가 없으면 붙이지 않는다.

**답변 순서와 외부 검색 판단.** 프롬프트 규칙 14는 `DATA_JSON`·`ANALYSIS_DATA_SEARCH` → `search_analysis_data` → `read_notice_document` → 공개 정보에 한한 `externalQuery` 순서다. 규칙 22는 검색 결과 사용법이다. 비교 제외·비교 밖 거래를 비교 통계처럼 말하지 않고, 취소 거래를 구분하며, 수집 상태가 `partial`이면 일부 수집이라고 쓴다. 보류 호실 금액은 추정하지 않고 공급면적과 전용면적을 구분한다. `matchCount`를 세대 수로 쓰지 않는다. 작업자는 모델 응답 뒤 외부 검색 여부만 다듬고 외부 검색 자체(`_answer_with_web`)는 바꾸지 않는다.

- 이번 턴의 자료 검색에 결과가 있고, 질문이 분석 자료 질문이며 교통·학군·개발 계획·세금·제도 같은 공개 정보 질문이 아니고, 답변이 "확인할 수 없습니다"류가 아니면 모델의 `externalQuery`를 버린다(`answered_from_analysis_data`).
- 공개 정보 질문인데 답변이 비었거나 "확인할 수 없습니다"류이고 모델이 `externalQuery`를 두지 않았으면 단지명(없으면 우선 지역명)과 질문의 공개 주제어로 검색어를 만들어 외부 검색한다(`public_info_not_in_analysis_data`). 검색어는 `safe_public_web_query`를 거친다. 사용자가 검색하지 말라고 하면 하지 않는다. 분석 자료 질문에서 자료를 찾지 못한 경우는 외부 검색으로 메우지 않는다.

**근거 대조(A-58).** 이번 턴의 검색 결과(`dataSearches`, 미리 찾기 포함)는 저장하지 않지만 근거 집합에 더한다. 원 단위 금액, `*M2` 면적, 날짜, 층, 거래가 아닌 항목의 쪽수, 식별자(동·호·주택형·단지명·출처 표시)를 넣는다. 거래 전용면적의 정수부는 면적과 `N㎡형` 식별자로 넣는다(Q-52). `tradeSummary`의 건수, 건수−취소 건수, 최저·중위·최고가도 넣는다. 허용 수준은 그대로다. 큰 자리 반올림·차액·비율 파생은 검색 값으로 넓히지 않는다. 고정 시드 합성 조밀 문맥(확인 호실 40개, 비교 단지 5곳×3개 거래유형)에서 같은 방법으로 쟀다. 대상은 변경 전 코드, 검색 없는 턴, 한 턴 최대치(미리 찾기 1회 + 도구 3회, 회당 호실 20개 + 거래 30개, 합성)이다.

| 측정 | 변경 전 | 검색 없음 | 한 턴 최대치 |
|---|---|---|---|
| 무작위 만 원 금액 | 0/995 | 0/995 | 0/995 |
| 100만 원 단위 금액(근거 값 제외) | 38/454 | 38/454 | 38/453 |
| 1원 단위 무작위 금액 | 0/2000 | 0/2000 | 0/2000 |
| 근거 정수 퍼센트(1~100) | 45 | 45 | 45 |
| 근거 소수 퍼센트(0.1~30.0) | 55 | 55 | 55 |

이 측정은 근거 값과 겹치는 100만 원 단위 금액을 분모에서 뺀다. 그래서 2절의 `72/488`과 분모가 다르다. 검색 값이 더해져도 근거에 없는 값의 통과 수는 늘지 않았다.

**실호출 확인(2026-12-03, 수동, `gpt-6.2-sol`, 재시도 없음, 6회).** 키는 실행 환경 변수로만 읽었고 결과 원문은 저장하지 않았다.

- 합성 자료 "105동 1201호 분양가와 전매제한 기간": 미리 찾기로 답했다. 호출 1회, 입력 4,613·출력 332토큰, US$0.0125였다.
- 운영 재현 비교 결과(검색 자료 없이 문맥만) "2026년 1월 홍릉동부 거래 몇 건·가격": 2건과 가격을 답했다. 호출 1회, 입력 55,379토큰, US$0.113였다. 기존 문맥에 제외 행이 약 185KB 들어 있어 입력이 크다.
- 같은 비교 결과 "근처 개통 예정 지하철": 모델이 `externalQuery`를 두었다. 첫 실행은 외부 검색 연결 실패였고(2회), 다시 실행하자 외부 출처 4개로 답했다(2회, `webDiagnostics.code = ok`, US$0.162).

## 2. 검증 규칙과 거절 처리 (A-58)

`agent_orchestrator.validate_turn_output`는 다음 조건 중 하나라도 실패하면 LLM 답변과 제안 초안을 모두 버리고 `status = "rejected"`와 사유 코드만 기록한다.

1. **의도 허용 목록**: `inclusion`, `holds`, `scope`, `price`, `period`, `change_period`, `change_conditions`, `help` 외의 의도를 거부한다.
2. **제안 형식·경계**: `change_period`·`change_conditions` 외 의도에 제안이 붙으면 거부한다. 2026-11-28 사용자 결정(Q-52)에 따라 `propose_condition_change` 도구와 `AGENT_TURN_OUTPUT_SCHEMA`에서 `areaTolerancePercent`를 제거하고, 면적 허용 범위 제안은 `proposal_area_not_supported`로 거부한다. 기간·거래 종류 부분집합·단지 교체(적격 후보·5쌍 이하·충돌 없음)를 검사한다.
3. **숫자·날짜·건수·금액·면적 일치(A-58)**: 답변 문장의 모든 날짜, 원/만 원/억 원 금액, 평형(`84㎡형`)·전용면적·참고 공급면적(단일·범위)·기존 ±5% 결과 면적(`㎡`), 퍼센트(`%`), 거리(`m`/`km`), 쪽수(`p.N`/`쪽`), 층·순위, 구분된 건수(단지 수·호실 수·거래 건수)와 단독 숫자가 구조화 결과나 검증된 제안 값에 존재하는지 대조한다. 근거에 없는 값이 하나라도 있으면 거절한다. 이전 ±5% 저장 결과도 읽기·설명 호환을 유지한다. 2026-12-03(Q-64)부터 다음 파생 값도 근거로 인정한다. 공고 대표 금액(`won`·`minWon`·`maxWon`)과 비교 단지 통계(`minWon`·`medianWon`·`maxWon`)의 차액, 공고 대표 금액과 비교 단지 중위가(`medianWon`)의 차이 비율(`|공고-중위|/중위`, `|공고-중위|/공고`), 같은 단지·같은 거래유형의 최저~최고 폭 및 같은 거래유형 중위가끼리의 차액, 공고문 납부 일정의 단계별 합계와 비율이다. 만 원 단위 반올림(`약 8억 2,383만 원`)은 근거 금액 전체에 허용하고, 10만 원 이상 큰 자리 반올림(`약 1억 9,500만 원`, `약 2억 2천만 원`)은 공고 대표 금액·비교 단지 중위가·그 차액·납부 일정 총액/단계 합계에 한해 원래 값과 3% 이내일 때만 인정한다. 2026-12-03 운영 검증(분석 대화 3a 거절) 후 `agent-core-v5`에서 다음을 바꿨다. A-58 허용 수준은 유지한다(사용자 결정 2026-12-03). (1) 금액은 `[X억] [Y천만|Y만] [Z원]`을 한 값으로 읽는다. `8억 4,138만 975원`·`3,861만 9,025원`처럼 원 단위 끝수가 붙은 복합 표기가 끝수(`975원`)와 단독 숫자(`4,138`)로 쪼개져 `ungrounded_amount`·`ungrounded_number`로 거절되던 문제를 고쳤다. 범위 앞쪽처럼 `원`을 생략한 억·만 표기(`6억 5,500만~6억 7,000만 원`, `6억 6,000만입니다`)도 금액으로 대조한다. 뒤에 다른 단위(명·세대·건·㎡ 등)가 오거나 `만약`·`만큼` 같은 말은 금액으로 읽지 않는다. 억·만 뒤의 숫자에 `원`이 없으면(`6억 5,500만 9건`) 그 숫자는 금액에 합치지 않고 건수로 따로 대조한다. 공고문 발췌 텍스트(`_text_values`)와 답변 검사가 같은 해석기를 쓴다. (2) 대표 분양가(필수 옵션 제외, `confirmedRooms[].salePriceWon`의 최솟값·최댓값)와 비교 단지 **매매(`sale`) 중위가**의 차액(원 단위·만 원 단위 반올림)과 `차액/매매 중위가` 비율을 근거로 추가했다. 이 차액에는 10만 원 이상 큰 자리 반올림, 분양가 대비 비율, 최저·최고 실거래·분양권·입주권 통계와의 쌍을 만들지 않는다. 대표 분양가 자체는 3% 이내 큰 자리 반올림을 허용한다. 확인 호실의 동(`unit.buildings`, 예: `104동`)도 식별자로 인정한다. (3) 고정 시드 합성 조밀 문맥(확인 호실 40개, 비교 단지 5곳×3개 거래유형) 허위 통과 측정: 무작위 만 원 금액 0/995 → 0/995, 100만 원 단위 금액 72/488 → 72/488, 1원 단위 무작위 금액(숫자·복합 한글 표기) 0/2000 → 0/2000, 정수 퍼센트 1~100 중 근거 42 → 45개, 소수 첫째 자리 퍼센트 0.1~30.0 중 근거 47 → 55개.
4. **일반 텍스트 답변(`agent-core-v5`)**: 화면은 답변을 일반 텍스트로 보여 준다. 프롬프트는 마크다운(굵게·표·제목·코드 블록)을 금지하고 문장과 `- ` 목록만 쓰게 한다. 남은 굵게 표시(`**…**`, `__…__`)는 `strip_markdown_emphasis`가 금지 표현·근거 대조 **전에** 벗기므로 `**강력** **추천**`처럼 기호로 끊은 금지 표현도 차단된다. 영문·숫자·밑줄·별표에 붙은 기호(`sale__price__won`, `2**3`)와 안쪽이 공백인 쌍은 그대로 두며 숫자·문장은 바꾸지 않는다. 글자·숫자가 하나도 없는 답변(예: `****`)은 `invalid_answer_text`다. 외부 검색 문장도 같은 함수로 굵게 표시를 벗긴 뒤 안전 검사를 한다. 표(`|`)는 저장 전에 고치지 않고 프롬프트로만 막는다. 채팅 홈 검증기(`validate_chat_turn_output`)도 같은 함수로 강조를 벗긴 뒤 검사·저장한다(`chat-agent-v6`, 3.1).
5. **금지 표현 차단**: 구매 권유(추천·사세요·싸다·저렴하다), 수익·시세 차익 예측, 개인 청약 자격·대출 승인 판정, 공유 프로필·조건 자동 승인 사칭, 분양가+필수 옵션 소계의 총취득비용 오표기, 작업이 없는데 조회·분석 중이라고 쓰는 표현을 차단한다.
6. **보류·순위 정합성**: 보류·일부 수집·미확인 행이 남아 있는데 `정상 0건`으로 단정하거나 `rankingComplete = false`인데 `완전한 순위`라고 쓰면 거절한다.
7. **프롬프트 주입 방어**: 시스템 프롬프트에 결과·문서·사용자 질문 안의 문장이 지시가 아닌 자료임을 명시하고 `<DATA_JSON>`·`<USER_QUESTION>`으로 분리한다. 모델이 주입된 지시에 따르더라도 검증기가 근거 없는 금액·금지 표현·허용 밖 의도를 차단한다.
8. **서버 조건 변경 재검증**: LLM이 만든 조건·기간 제안은 DB `complete_agent_reply` 안에서 기존 사용자·O-1 제출과 같은 서버 검증 함수(`private.prepare_validated_condition_proposal`)를 거친다. 통과한 제안만 사용자의 승인 대기(`proposal_status = 'pending'`)로 첨부되며, LLM은 승인할 수 없다. 서버 검증에 실패하면 답변을 버리고 `rejected`로 기록한다.

## 3. DB 대기열, 출처 권한 및 삭제 연계

[에이전트 응답 마이그레이션](../../supabase/migrations/20261126140000_analysis_agent_replies.sql)은 두 개의 비공개 테이블을 추가한다(RLS 활성, 직접 테이블 권한 전부 회수).

- `private.agent_settings`: 기능 사용 여부(`enabled`, 기본 `false`)와 모델(`model`, 기본 `gpt-6.2-sol` — 2026-11-26 Q-43으로 `gpt-6.1-sol`에서 변경). 꺼져 있으면 기존 규칙 기반 비교 대화와 완전히 동일하게 동작하며 대기열 행을 만들지 않는다.
- `private.analysis_agent_replies`: `turn_id`(FK `private.analysis_chat_turns(id) on delete cascade`), 상태(`queued`/`leased`/`answered`/`rejected`/`failed`/`expired`), 임대 정보, 검증된 `answer_text`와 `citations`, 사용량·비용·지연, 검증 결과(`validation_status`, `validation_reasons`)만 저장한다. **프롬프트 원문과 비교 결과 전체는 따로 저장하지 않는다.**
- 외부 검색 진단(Q-66): [진단 마이그레이션](../../supabase/migrations/20261203130000_agent_web_diagnostics.sql)이 `private.analysis_agent_replies.web_diagnostics`(jsonb)를 더한다. `complete_agent_reply`의 매개변수는 그대로이고 기존 `p_usage`의 선택 키 `webDiagnostics`를 `private.agent_web_diagnostics`로 다시 조립해 저장한다. 남는 값은 `code`(영문 소문자·숫자·밑줄 2~48자)와 범위가 정해진 정수 `elapsedMs`(0~600000)·`completedSubcalls`·`incompleteSubcalls`·`citedPassages`(0~100)·`httpStatus`(100~599)뿐이다. 다른 키·형식이 틀린 값은 버리고 답변 저장은 막지 않는다. 키가 없는 기존 작업자(`e2e1cab`) 호출도 그대로 성공하며 열은 `null`이다. 외부 검색을 하지 않은 턴도 `null`이다. 질문 원문·검색어·응답 본문·URL·키는 받지 않으며 `read_analysis_conversation` 등 사용자 응답에 싣지 않는다. 작업자가 쓰는 코드:

  | 코드 | 뜻 |
  |---|---|
  | `ok` | 완료된 하위 호출로 인용 문장을 얻음(미완료 0) |
  | `partial_incomplete_subcalls` | 일부 하위 호출이 미완료지만 완료 호출의 인용 문장으로 답함 |
  | `no_citations` | 검색은 완료됐으나 남은 인용 문장 0개(근거 없음) |
  | `all_subcalls_incomplete` · `no_completed_search` | 완료된 하위 호출 또는 완료된 검색이 없음(검색 실패) |
  | `response_incomplete` · `format_error` | 최상위 응답 미완료, 응답 형식·JSON 오류 |
  | `timeout` · `http_429` · `http_5xx` · `http_auth` · `http_4xx` · `network_error` · `error` | 호출 실패(`httpStatus`가 있으면 함께 기록) |
  | `blocked_query` · `declined_by_user` · `budget_exhausted` | 개인정보로 검색어 차단, 사용자가 검색 거부, 남은 임대 시간 부족으로 검색하지 않음(`elapsedMs` 없음) |

  운영 조회 예시(읽기 전용):

  ```sql
  select completed_at, status, prompt_version,
         web_diagnostics->>'code' as web_code,
         (web_diagnostics->>'incompleteSubcalls')::int as incomplete_subcalls,
         (web_diagnostics->>'elapsedMs')::int as elapsed_ms,
         (web_diagnostics->>'httpStatus')::int as http_status
    from private.analysis_agent_replies
   where web_diagnostics is not null
     and completed_at >= now() - interval '1 day'
   order by completed_at desc
   limit 50;
  ```
- 작업자 RPC(`configure_agent_settings`, `claim_agent_reply`, `read_agent_reply_context`, `read_agent_reply_search_data`, `complete_agent_reply`, `fail_agent_reply`, `expire_stale_agent_replies`)는 `service_role` 전용이다. `read_agent_reply_search_data`(Q-67)는 같은 임대로 분석 자료 검색용 수집 자료를 읽으며 결과를 저장하지 않는다([분석 자료를 검색해 답한다](#분석-자료를-검색해-답한다-q-67)).
- `read_agent_reply_context`는 `public.source_registry.llm_permission = 'allowed'`인 출처의 값만 문맥에 포함하고, 허용되지 않은 출처의 값은 제외한 뒤 `llmSourcePolicy.restrictedSources`에 표시한다. [자료 접근 마이그레이션](../../supabase/migrations/20261203090000_agent_data_access.sql)부터 이전 함수는 `private.read_legal_analysis_agent_reply_context`로 옮기고 공개 함수가 그 결과에 `noticeDocument`를 더한다. `naver_news`와 사용자 업로드(`user_upload`)는 항상 LLM 입력에서 제외한다.
- 임대가 만료된 행은 소유자 조회(`read_analysis_conversation`) 시 즉시 `expired`로 표시하고, 작업자 정리(`expire_stale_agent_replies`·`claim_agent_reply`)로 `expired` 상태로 확정한다.
- `turn_id`가 `on delete cascade`로 연결돼 있어 기존 개별 턴 삭제(`delete_personal_data('turn', ...)`·`resolve_turn_deletion_scope`)와 계정 삭제 시 에이전트 응답 및 파생 턴의 응답도 함께 삭제되며, 삭제된 턴을 임대하던 작업자의 쓰기는 `PT404`로 차단된다.

### 3.1 채팅 홈(S-01) 대기열과 확인 후 실행 연결

[채팅 에이전트 마이그레이션](../../supabase/migrations/20261126160000_chat_agent_replies.sql)은 같은 `private.agent_settings` 스위치와 모델을 공유하는 비공개 테이블 `private.chat_agent_replies`(RLS 활성, 직접 권한 전부 회수, 프롬프트·색인 원문 비저장)를 추가한다. [채팅 홈·공고 찾기 계약](chat-home.md)

- **대기열·작업자 RPC (`service_role` 전용)**: `claim_chat_agent_reply`, `read_chat_agent_reply_context`, `complete_chat_agent_reply`, `fail_chat_agent_reply`, `expire_stale_chat_agent_replies`. `agent_worker.process_once`는 비교 대화 대기열이 비어 있을 때 `process_chat_once`로 채팅 대기열 한 건을 이어서 처리한다.
- **출처 권한(Q-42)**: `read_chat_agent_reply_context`는 `public.source_registry.llm_permission = 'allowed'`이고 표시 권한이 허용된 출처의 지역·공고 목록만 문맥에 포함하며, `naver_news`는 항상 제외한다. 공고에는 입주 예정월(`moveIn`)과 주택형별 API 최고 분양가(`apiTopPriceWon`)를 더하고, 주택형 공급면적(`supplyAreaM2`)은 `applyhome_notice_pdf`의 LLM·표시 권한이 허용된 경우에만 포함한다. 목록이 1.5MB를 넘으면 메시지의 공고번호·공고명 키워드(`private.chat_lookup_keywords`, 전체 일치 → 공고명 일치 단어 수)와 맞는 공고를 먼저 남기고 접수 중·최근 회차 순으로 자른 뒤 `coverage`를 `partial`로 표시한다.
- **공고명 키워드 조회**: 질의를 NFC·소문자·`[0-9a-z가-힣]` 단어로 나누고 조사, 요청·수식 불용어(정리해줘·알려줘·알려줘요·청약·공고·자세히 등), 붙여 쓴 요청·도메인 접미사(2자 이상 남을 때만 반복 분리, `단지`·`정리`·`아파트`는 제외해 `2단지`·`송정리` 등을 보존), 한 글자 단어를 뺀 뒤 최초 등장 순서대로 중복을 제거한다. 유효 단어가 1개 이상이고(불용어·한 글자만 남으면 0건, 예: `자세히알려줘`·`청약공고알려줘`) 전체 질의가 공고명에 붙어 있거나, 최소 한 단어가 공고명에 있고 모든 단어가 공고명 또는 지역 이름·주소 지역(`addressRegion`)의 단어 앞부분에 있으면 일치로 본다. TypeScript(`lookupKeywordTokens`·`evaluateNoticeLookup`), Python(`lookup_keyword_tokens`·`lookup_notices`), SQL(`private.chat_lookup_keywords`·`private.chat_lookup_name_matches`·`private.post_chat_message`)이 공통 합성 입력 표([`lookup-keyword-tokens.json`](../../tests/fixtures/lookup-keyword-tokens.json))로 토큰화와 일치 판정을 함께 검증한다. 단지·브랜드 이름(예: 원펜타스)을 지역 조건으로 바꾸지 않는다. 추천 요청의 구조화 지역 판정이 비공식 미확인 이름(`unknown`)이나 지역 미기재(`missing`)일 때 키워드와 맞는 공고가 있으면 확인 질문 대신 `lookup` 응답(서버 작성 문구, 부분 수집이면 누락 가능성 단서 포함)으로 바꾸며, 동명 공식 지역(`ambiguous`, 예: 중구)은 확인 질문을 유지한다. 채팅 근거 검증은 전용면적(평형)과 공급면적을 분리 대조하고, 금액 반올림은 조회 API 최고 분양가에만 허용하며 검색·프로필 예산은 정확 일치를 요구한다.
- **질문형 공고명 키워드 라우팅**([마이그레이션 20261203120000](../../supabase/migrations/20261203120000_chat_lookup_routing.sql)): `대광로제비앙 모아엘가 분양 일정 알려줘`처럼 질문·안내형으로 분류되던 메시지는 서버가 `help`와 함께 키워드 후보(유효 단어 1~4개를 공백으로 이은 값, `mode: name`)를 넘기고, `post_chat_message`가 같은 토큰화로 후보를 다시 만들어 일치할 때만 공고명 조회를 시도한다. 단어 가운데 공식 시·도 약칭(서울·부산·…·수도권)이나 `private.profile_region_catalog`의 시·군·구·읍·면·동 이름(행정 접미사를 붙여 같은 이름 포함, `private.chat_lookup_has_region_word`)이 있으면 조회하지 않고 `help`를 유지한다. 예산·자격·대출·전망·추천·상태 목록(접수 중·마감·진행 중)·위치(어디·근처) 요청과 인사·불용어뿐인 메시지는 후보를 만들지 않는다. 맞는 공고가 1건 이상이고 출처 표시·색인 상태가 허용될 때만 응답과 `chat_agent_replies.original_action`을 `lookup`으로 기록하고, 0건·위조 후보·출처 제한이면 기존 `help` 문구로 돌아간다. 서버는 DB가 `lookup`으로 기록한 경우에만 결과 카드를 붙여 즉시 응답 건수와 카드 건수가 같다. `송도 청약 있어?`는 `송도`+`동`이 공식 동 이름(송도동)이라 `help`로 남고 AI 답변의 공고명 대체 조회로 처리한다. 합성 표는 [`lookup-keyword-tokens.json`](../../tests/fixtures/lookup-keyword-tokens.json)의 `routingCases`이며 TypeScript·SQL 검사가 함께 쓴다.
- **채팅 공고 조회 답변의 근거 대조(`chat-agent-v6`)**: `lookup_notices`는 회차당 주택형을 최대 20개까지 돌려주고 나머지 개수를 `omittedModelCount`로 알린다. 답변은 저장 전에 `strip_markdown_emphasis`로 굵게 표시를 벗기며, 금액은 비교 대화와 같은 `_scan_korean_amounts`로 읽는다. 그 앞에서 `2026년 12월 7일~9일`·`12월 7일~9일`처럼 끝 날짜의 연·월을 생략한 범위, `5억 3,200만~5억 8,400만 원`·`5억 3,200만~8,400만 원`처럼 끝 금액의 억을 생략한 범위, `7억 5천`을 먼저 시작 값의 연·월·억으로 채워 대조한다. 공고명의 차수·블록 번호(`2차`, `A-55`, `2BL`)는 그 공고명이 도구 결과에 있을 때만 근거로 인정하고, 공고명에 없는 `N차`와 사용자가 묻지 않은 `N순위`는 근거 없는 숫자로 거절한다. `외 N개`는 1 ≤ N < 주택형 수, `외 N건`은 1 ≤ N < 조회 건수일 때만 인정한다. 공고번호 등 식별자 뒤의 쉼표·마침표(`[2022000757, 신규분양]`)는 문장 부호로 보고, 숫자가 이어지는 천 단위·소수 자리일 때만 다른 숫자로 본다. 색인에 공급 세대수 항목이 없어 세대수는 근거로 쓰지 않는다. 프롬프트는 공고명을 그대로 옮기고 날짜를 연·월·일까지 쓰며, 일수·D-day·순위별 일정·세대수를 계산하지 않고, 생략한 주택형을 `외 N개 주택형`으로 밝히고, 마크다운(`**`·`__`·`#`·표)을 쓰지 않게 한다.
- **도구와 검증기(A-58)**: 채팅 홈 도구(`lookup_notices`, `extract_search_conditions`, `propose_shared_profile_change`, `describe_service_capabilities`)와 `validate_chat_turn_output`은 공식 5자리 지역 코드만 허용(동명·미확인 지역은 코드 생성 대신 확인 질문), 필수 조건(지역·예산) 누락 확인(A-19), 선택 조건(희망 평형·입주월) 비강제(A-18), 희망 면적의 주거전용면적 평형 기준(Q-53: 검색 `exclusiveArea {basis: exclusive_area_class, min, max}`, 프로필 `exclusive_area_class_min/max` 정수 ㎡형, 공급면적·평·소수 면적은 환산 없이 확인 질문, 이전 `supplyArea`·공급면적 새 값은 `legacy_supply_area_basis`로 거부, 이전 공급면적 키는 쌍 해제만 허용), 확인 전 실행 주장·자격 판정·구매 권유·가격 전망 차단, 답변의 모든 숫자·금액·면적·날짜·건수·행정구역명 근거 일치를 검사한다.
- **확인 후 실행과 O-3 연동**: `complete_chat_agent_reply`는 탐색 조건을 `search_proposal_status = 'pending'`으로만 저장하며, 사용자가 확인 카드를 눌렀을 때만 소유자 RPC(`prepare_chat_search_confirmation` → 기존 맞춤 검색 실행 → `decide_chat_search_proposal`)로 결과를 채팅에 기록한다. 공유 프로필 변경안은 `status = 'pending'`으로만 만들고 승인은 기존 O-3(`decide_search_profile_change`)에서만 처리한다.
- **삭제 cascade**: `user_message_id -> public.chat_messages(id)`와 `(chat_id, user_id) -> public.chats(id, user_id)`에 `on delete cascade`가 걸려 있어 메시지·채팅·계정 삭제 시 함께 제거되며 진행 중 작업자는 `PT404`로 차단된다.
- **오프라인 합성 검사**: [채팅 에이전트 Python 검사](../../scripts/test_chat_agent.py) · [채팅 에이전트 DB 검사](../../tests/database/chat-agent.test.mjs) · [채팅 에이전트 브라우저 검사](../../tests/browser/chat-agent.test.mjs)

## 4. 모델·비용 기록과 운영 키 관리

OpenAI Responses API 호출은 `store: false`, HTTPS 고정, 리디렉션 차단, 시간 제한(기본 30초), HTTP `429`·`5xx`에 한정한 재시도(기본 최대 2회)를 적용한다. 호출마다 입력·출력·추론 토큰(`usage.output_tokens_details.reasoning_tokens`), 지연(`latencyMs`), 시도 횟수와 함께 PRD §7.6.1 단가표(기준일 `2026-11-12`, Standard·Short 100만 토큰당 USD)로 추정 비용을 기록한다. 웹 검색 요청 비용은 응답의 `web_search.num_requests`를 우선 사용하고, 이 값이 없으면 완료된 검색 횟수로 추정한다. [OpenAI 도구 요금](https://developers.openai.com/api/docs/pricing#tools)

OpenAI의 `output_tokens`에는 `reasoning_tokens`가 이미 포함되므로 중복 합산하지 않는다. 공고문 원문 확인은 PDF 전체를 입력으로 보내므로 한 번에 공고 PDF 추출 한 번과 비슷한 입력 토큰을 쓴다. 이 사용량도 같은 응답의 비용 기록에 합산한다.

| 모델 ID | 입력 단가 (USD / 1M) | 출력 단가 (USD / 1M) | 비고 |
| --- | --- | --- | --- |
| `gpt-6.2-sol` | $2 | $10 | 기본 기준 모델 (Q-40·Q-43, 2026-11-26 가격 확인) |
| `gpt-6.1-terra` | $1 | $5 | 비용·속도 비교군 |
| `gpt-6-luna` | $0.10 | $0.50 | 저비용 비교군 |
| `gpt-6-astra` | $10 | $50 | 선택적 품질 비교군 |

- 운영 키는 실행 환경의 `OPENAI_API_KEY` 또는 소유자 전용 권한(`0600`)의 `.secrets/OPENAI_API_KEY.env`에서만 읽는다. `python3 scripts/store_api_key.py OPENAI_API_KEY`로 숨김 입력해 저장할 수 있다.
- 키가 없으면 `llm_unavailable`로 명확하게 실패하며, 대역 응답(`StubProvider`)으로 조용히 바꾸지 않는다. 키와 응답 원문은 로그·예외·상태 파일·DB에 남기지 않는다.
- 개발 Mac에서는 `manage_notice_services.py`의 `agent` 역할(`kr.homecierge.development.agent-worker`)이 대기열을 처리한다. 키가 없으면 원격 호출 없이 `waiting_for_llm_key` 상태로 대기한다. [개발 Mac 작업 운영](notice-operations.md)

## 5. 화면 표시와 CLI 재현

- 비교 대화 화면은 질문마다 답변을 하나만 보인다(Q-68, 2026-12-03). 서버 응답의 규칙 기반 `answer`는 계약(`analysis-conversation/v1`)대로 계속 내려오지만, `agentReply`가 있으면 화면에 표시하지 않는다.

| `agentReply` | 화면 표시 |
| --- | --- |
| `queued`·`leased` | `AI 설명 작성 중`만 표시하고 2.5초마다 폴링한다. 규칙 기반 답변은 보이지 않는다 |
| `answered` | **AI 설명** 배지·모델 이름과 AI 답변 하나만 표시한다 |
| `rejected` | 답변 대신 상태 안내 한 줄: `AI 답변을 만들지 못했습니다. 질문을 바꿔 다시 시도해 주세요.` |
| `failed`·`expired` | 답변 대신 상태 안내 한 줄: `AI 답변을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.` |
| `null`(대기열 행 없음: 에이전트 꺼짐·기능 이전 턴·게스트 예시) | 규칙 기반 답변 하나만 표시한다 |

- 상태 안내는 아바타·이름 없는 회색 한 줄이며 챗봇 답변처럼 보이지 않는다. `작성 중`은 `queued`·`leased`에서만 표시한다(A-58).
- 조건 변경 확인 카드(`proposal`)는 턴에 저장된 제안 상태로 그리므로 AI 상태와 관계없이 유지되고, 승인·거절·취소 흐름은 바뀌지 않는다.
- 작성 중이던 답변이 끝나면 화면 낭독용으로 `AI 설명이 도착했습니다.` 또는 `AI 답변을 만들지 못했습니다.`를 한 번 알린다.
- 작업자가 멈춰 대기열이 `queued`로 남으면 규칙 기반 답변 없이 `작성 중`이 계속 보인다. 대기열 행이 남아 있는 한 화면은 이를 진행 중으로 표시한다.

오프라인 합성 실행 예:

```sh
python3 scripts/agent_cli.py \
  --comparison public/app/assets/comparison-example.json \
  --message "왜 이 거래만 포함됐어?" \
  --provider stub \
  --model gpt-6.2-sol
```

## 6. 현재 검수 범위와 한계

- Q-67 분석 자료 검색은 합성 자료의 Python 검사([`test_analysis_data_search.py`](../../scripts/test_analysis_data_search.py))와 PGlite DB 검사([`agent-replies.test.mjs`](../../tests/database/agent-replies.test.mjs))로 확인했고, 실호출은 위 6회뿐이다. 운영 DB에 마이그레이션을 적용하거나 운영 작업자로 실행하지 않았다. 공고문 PDF 전체 원문 검색은 원문 쪽별 텍스트를 저장해야 가능하며(임베딩은 필요 없음) 이번 범위가 아니다. 기존 문맥에 들어가는 비교 제외 행(운영 재현 약 185KB, 턴당 입력 약 55,000토큰)을 줄이는 것은 제안으로 남긴다.
- 이번 작업은 합성 비교 결과, `StubProvider`, 모의 HTTP 응답, PGlite DB, 합성 브라우저 세션으로 검증했다. 실제 OpenAI API 실호출, 모델 4종(`gpt-6.2-sol`/`terra`/`luna`/`astra`) 비교 평가, 원격 Supabase 마이그레이션 적용 및 실제 Auth 통합 검수는 별도 단계다.
- 2026-11-26 총괄이 개발 Mac에서 합성 `comparison-example.json`과 질문 "왜 이 거래만 포함됐어?"로 `--provider openai --model gpt-6.1-sol`을 한 번 실행했다. 상태 `answered`, 의도 `inclusion`, 검증 `passed`(날짜·면적·비율·건수 7개 대조), 입력 3,496·출력 460(추론 74) 토큰, 지연 11.3초, 추정 비용 US$0.0116이었다. 한 번의 합성 실행이며 모델 품질·지연·비용의 평가 결과가 아니다.
- 같은 날 사용자 결정(Q-42)으로 서울 개발 DB에서 `naver_news`를 뺀 11개 출처의 `llm_permission`을 `allowed`로 바꾸고 `configure_agent_settings(true, 'gpt-6.1-sol')`로 기능을 켰다. 이어서 사용자 결정(Q-43)으로 기준 모델을 `gpt-6.2-sol`로 바꾸는 마이그레이션을 적용했고, 같은 합성 질문을 `--model gpt-6.2-sol`로 한 번 실행했다. 상태 `answered`, 검증 `passed`(7개 대조), 입력 3,645·출력 415 토큰, 지연 7.7초, 추정 비용 US$0.0114(단가 확인일 2026-11-26). 아래 문장은 작업 당시 상태다.
- 기존 `public.source_registry.llm_permission` 값은 이번 작업에서 바꾸지 않았다(기본 `unknown`, `naver_news`는 `denied`). 실제 수집 공고·실거래 결과에 LLM 설명을 켜려면 운영 전 출처별 약관 근거를 확인하고 허용할 출처 목록을 사용자 결정으로 확정해야 한다.
