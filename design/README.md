# 홈시어지 대화형 디자인 시안

> **합성 시안 참고 자료(2026-11-30 가져옴).** 디자인 브랜치 `backup/backend-foundation-20261123`의 합성 시안 기록이다. 제품 규칙은 [PRD v1.3](../docs/prd/01-product-prd.md)과 [결정 기록](../docs/prd/02-decision-log.md)의 Q-52~Q-54가 우선한다. 이 문서의 '공급면적 ±5%', '최근접 면적', '㎡/평 공급면적 단위' 같은 옛 규칙은 같은 평형(전용면적 정수부) 비교와 주거전용면적 기준(공급면적은 부가 정보)으로 대체됐다. 시안 페이지는 운영에 배포하지 않으며 원본은 [design/source](source/)에 있다. 실제 앱에 적용한 범위와 시안과 다르게 한 부분은 [Aurora 앱 적용 기록](../docs/design-aurora-app.md)을 따른다.

## 12월 2일 통합 시안

[통합 HTML](reviews/HomeCierge-analysis-captured.html)을 다운로드해 브라우저에서 열면 상단 메뉴로 홈·채팅·청약 프로필·분석·로딩을 확인할 수 있습니다. HTML과 [디자인 반영 안내](reviews/DESIGN-HANDOFF.md)를 함께 검토해 주세요. 데이터는 화면 검토용 합성 예시입니다.

이전 대화 레이아웃 검토안: **[v1.1 단독 HTML](homecierge-guided.html)** · [흐름·버튼·옵션 검토](../docs/conversation-layout-review.md). 생성 명령은 `node design/source/export_conversation_design.mjs --guided`입니다.

![v1.1 단일 대화 본문과 검토 항목 배치](layout-review-preview.png)

현재 선택한 디자인 기준: **[와이어프레임 v1.0 · Aurora](WIREFRAME-V1.md)**.

캐릭터의 Periwinkle 컬러를 적용한 21개 화면이다. PRD v1.2와 사용자 제공 Understand → Find → Verify → Explain → Alert 구성도를 기준으로 만들었다. Alert는 정기 탐색·알림의 **확장 제안**이며 실제 발송을 하지 않는다. 모든 자료는 합성 예시이고 실제 인증·AI·외부 API를 실행하지 않는다.

## 바로 열어보기

그라데이션 대안: [Aurora · AI 청약 탐색 HTML](homecierge-aurora.html). [표현·기능 경계 설명](../docs/conversation-aurora-design.md)을 참고한다. 재생성은 `node design/source/export_conversation_design.mjs --aurora`로 실행한다.

1. [v1.0 단독 HTML](homecierge-aurora.html)을 다운로드해 브라우저에서 연다. GitHub 파일 화면에서는 원본 파일 다운로드 버튼을 사용한다.
2. 왼쪽 **단계별 화면 목차**를 선택하면 각 단계의 예시 화면으로 이동할 수 있다. 상단의 화면 선택 메뉴도 사용할 수 있다.
3. 시안 페이지(`/conversation-aurora.html`)는 운영에 배포하지 않는다. 원본은 [source](source/)에 있고 단독 HTML의 `?view=flow`로 단계 목차를 연다. 실제 연결 기능은 앱 기본 페이지에서 사용한다.

![와이어프레임 v1.0 홈 미리보기](aurora-preview.png)

이전 비교용: [Periwinkle HTML](homecierge-conversation.html) · [이전 단계별 화면 보드](conversation-overview.png)

## 계속 수정하기

작업 브랜치: `backup/backend-foundation-20261123`.

| 수정할 것 | 원본 |
| --- | --- |
| v1.0 HTML 골격 | [conversation-aurora.html](source/conversation-aurora.html) |
| 공통 레이아웃 | [conversation.css](source/app/conversation.css) |
| 그라데이션·v1.0 시작 화면·모션 | [conversation-aurora.css](source/app/conversation-aurora.css) |
| 단계별 화면·선택·승인·합성 자료 | [conversation.js](source/app/conversation.js) |
| 투명 캐릭터 PNG 7종 | [mascot](mascot/) |
| 화면별 기능·PRD 연결·검증 범위 | [UX 문서](../docs/conversation-mascot-ux.md) |

원본을 수정한 뒤 다음 명령으로 이 폴더의 단독 HTML을 다시 만든다. Node의 기본 모듈만 사용하며 네트워크·인증값은 필요 없다.

```sh
node design/source/export_conversation_design.mjs --aurora
```

원본과 생성된 HTML을 함께 커밋하면 다음 버전에서도 계속 수정할 수 있다. 생성된 HTML은 배포용이므로 페이지·공통 스크립트·공통/그라데이션 CSS를 우선 편집한다. 내장 폰트의 이용 조건은 [Pretendard OFL](../public/app/licenses/Pretendard-OFL.txt)을 따른다.

보고서 보관은 탭 메모리에서만 시연하고 PDF는 브라우저 인쇄를 사용한다. 새로고침하면 시안 입력이 초기화된다. 제품 API 통합·계정 저장·실제 삭제·전체 PRD 수락 검수와 화면 시안을 구분한다.
