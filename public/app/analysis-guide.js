// 분석 화면의 안내 틀(디자인 시안 v1.1): 단계 표시 → 선택 요약 → (조건 바·검토 탭) → 탭 머리 → 본문 → 다음 행동.
// 캐릭터의 질문·안내는 해요체, 데이터·상태 문구는 합니다체를 쓴다. 캐릭터는 판단을 표현하지 않는다.
import { esc, icon, houseTypeArea, supplyLabel } from './display.js';
import { noticeRange, priceLabel, priceUnitNoun } from './comparison-values.js';
import { mascot } from './mascot.js';

// 검토 탭의 이름과 순서. 키는 주소의 구획 이름이다(#…/funding 등).
export const reviewSections = Object.freeze({
  comparison: '가격 비교',
  funding: '내 자금',
  commute: '출퇴근',
  law: '법령 근거',
  news: '지역 뉴스',
  report: '보고서',
});

const journeySteps = ['조건 정하기', '공고 고르기', '가격·생활 확인', '검토 정리'];

export function analysisJourney(section) {
  const current = section === 'report' ? 3 : 2;
  return `<ol class="analysis-journey" aria-label="검토 단계">${journeySteps.map((label, index) => {
    const state = index < current ? 'done' : index === current ? 'current' : 'todo';
    return `<li class="${state}"${state === 'current' ? ' aria-current="step"' : ''}><span class="journey-num" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><span class="journey-label">${esc(label)}</span>${state === 'done' ? '<span class="sr-only"> (완료)</span>' : ''}</li>`;
  }).join('')}</ol>`;
}

function priceSummary(price) {
  const noun = priceUnitNoun(price);
  const range = noticeRange(price);
  if (!range) return { text: `${noun} 소계 미확인`, unverified: true };
  const count = (price.confirmedRooms ?? []).length;
  const label = price.scope === 'selected_room'
    ? `${price.room || '선택한 ' + noun} 소계`
    : `확인 ${noun} ${count > 1 ? '범위' : '소계'}`;
  return { text: `${label} ${priceLabel(range)}`, unverified: false };
}

/**
 * 선택한 단지·평형·공급면적(부가 정보)·확인 호실 범위를 한 줄로 요약한다.
 * @param {{ data: any, input?: any, recent?: any, notice?: any, noticeIndex: number }} options
 */
export function selectionSummary({ data, input, recent, notice, noticeIndex }) {
  // 근거 탭에 바로 들어오면 비교 결과를 읽지 않는다. 같은 회차·모델이나 같은 실행의 목록 정보로 표시한다.
  const modelNo = input?.modelNo || recent?.modelNo;
  const target = data?.target ?? notice?.models?.find(m => m.modelNo === modelNo) ?? recent;
  const name = data?.target?.name || recent?.title || notice?.title || (input?.noticeNo ? `공고 ${input.noticeNo}` : '선택한 공고');
  const parts = [];
  if (target?.houseType || target?.areaClass) {
    const area = houseTypeArea(target.houseType, { exclusiveM2: target.exclusiveAreaM2, areaClass: target.areaClass });
    parts.push(`<span class="selection-area">${esc(area.primary)}</span>`);
    if (target.houseType) parts.push(`<span class="selection-type">주택형 <span class="code">${esc(target.houseType)}</span></span>`);
    if (target.supplyArea?.status === 'confirmed') {
      parts.push(`<span class="selection-supply">공급 ${esc(supplyLabel(target.supplyArea.m2))} <small>(부가 정보)</small></span>`);
    }
  } else if (modelNo) {
    parts.push(`<span>모델 <span class="code">${esc(modelNo)}</span></span>`);
  }
  if (data?.noticePrice) {
    const price = priceSummary(data.noticePrice);
    parts.push(`<span class="selection-price${price.unverified ? ' is-unverified' : ''}">${esc(price.text)}${price.unverified ? '' : ' <small>분양가 + 필수 옵션</small>'}</span>`);
  }
  const change = noticeIndex >= 0
    ? `<button type="button" class="text-button selection-change" data-notice="${noticeIndex}" title="같은 공고에서 다른 주택형을 골라 새 분석을 시작합니다">선택 변경</button>`
    : `<a class="text-button selection-change" href="#notices" title="오늘의 청약에서 다른 공고를 고릅니다">선택 변경</a>`;
  return `<section class="selection-summary" aria-label="선택한 집">
    <span class="selection-icon" aria-hidden="true">${icon('house')}</span>
    <div class="selection-copy"><strong>${esc(name)}</strong>${parts.length ? `<span class="selection-meta">${parts.join('')}</span>` : ''}</div>
    ${change}
  </section>`;
}

const guides = {
  comparison: {
    question: '선택한 집의 가격을 근거와 함께 볼게요.',
    detail: '주변 거래는 같은 평형·지역·기간 기준으로 나눠 보여 드려요.',
  },
  funding: {
    question: '계약금부터 잔금까지, 준비할 돈을 날짜순으로 볼게요.',
    detail: '보유 자금은 이 분석에서만 쓰고 공유 프로필에 옮기지 않아요.',
  },
  commute: {
    question: '이 집에서 목적지까지 얼마나 걸리는지 볼게요.',
    detail: '대중교통과 자동차 경로를 따로 조회하고, 조회하지 못한 수단은 이유와 함께 보여 드려요.',
  },
  law: {
    question: '공고 조건의 법령 근거를 원문과 함께 볼게요.',
    detail: '개인의 청약 자격은 판정하지 않고, 근거 조문과 확인 범위를 함께 보여 드려요.',
  },
  news: {
    question: '이 지역의 최근 뉴스를 원문 링크와 함께 볼게요.',
    detail: '기사 내용은 홈시어지가 검증한 자료가 아니에요. 제목과 원문 링크로 확인해 주세요.',
  },
  report: {
    question: '지금까지 확인한 내용을 한곳에 정리할게요.',
    detail: '저장한 보고서는 이후 조건이 바뀌어도 그대로 남아요.',
  },
};

// 탭 머리의 캐릭터 상태: 가격 비교는 결과 완결성(완료 → complete, 보류 → needs-check), 정리 단계는 complete.
function guideMascot(section, data) {
  if (section === 'comparison') {
    if (!data) return 'thinking';
    return data.completeness === 'complete' ? 'complete' : 'needs-check';
  }
  return section === 'report' ? 'complete' : 'welcome';
}

export function tabGuide(section, data) {
  const guide = guides[section];
  if (!guide) return '';
  const held = section === 'comparison' && data && data.completeness !== 'complete';
  const detail = held
    ? '확인하지 못한 근거가 있어 일부 비교를 보류했어요. 빠진 근거와 지금 볼 수 있는 값을 나눠 보여 드려요.'
    : guide.detail;
  return `<div class="tab-guide" data-guide="${esc(section)}">
    ${mascot(guideMascot(section, data), { size: 60, className: 'tab-guide-mascot' })}
    <div><span class="tab-guide-speaker">홈시어지</span><p class="tab-guide-question">${esc(guide.question)}</p><p class="tab-guide-detail">${esc(detail)}</p></div>
  </div>`;
}

const nextSteps = {
  comparison: { to: 'funding', prompt: '다음으로 준비할 돈을 살펴볼까요?', label: '내 자금·납부 일정 확인', symbol: 'wallet' },
  funding: { to: 'commute', prompt: '생활 동선도 확인해 볼까요?', label: '출퇴근 확인', symbol: 'map-pin' },
  commute: { to: 'law', prompt: '공고 조건의 근거도 살펴볼까요?', label: '법령 근거 확인', symbol: 'library-big' },
  law: { to: 'news', prompt: '지역 소식도 함께 볼까요?', label: '지역 뉴스 보기', symbol: 'file-text' },
  news: { to: 'report', prompt: '확인한 내용을 정리해 둘까요?', label: '검토 내용 정리', symbol: 'file-text' },
};

// 본문 아래 다음 행동. base는 구획을 뺀 분석 주소(#run/…/… 또는 #sample/…)다.
export function nextStep(section, base) {
  const step = nextSteps[section];
  if (!step) return '';
  return `<div class="next-step"><span>${esc(step.prompt)}</span><a class="action primary next-step-action" href="${esc(base + '/' + step.to)}">${icon(step.symbol)}${esc(step.label)}${icon('arrow-right')}</a></div>`;
}
