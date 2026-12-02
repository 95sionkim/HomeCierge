// 분석 상단의 선택 요약과 실제 검토 탭의 표시 순서.
// 캐릭터의 질문·안내는 해요체, 데이터·상태 문구는 합니다체를 쓴다. 캐릭터는 판단을 표현하지 않는다.
import { esc, icon, houseTypeArea, supplyLabel } from './display.js';

// 검토 탭의 이름과 순서. 키는 주소의 구획 이름이다(#…/funding 등).
export const reviewSections = Object.freeze({
  comparison: '가격 비교',
  funding: '내 자금',
  commute: '출퇴근',
  news: '지역 뉴스',
  report: '보고서',
});

/**
 * 선택한 단지·평형·공급면적(부가 정보)를 한 줄로 요약한다.
 * @param {{ data: any, input?: any, recent?: any, notice?: any, noticeIndex: number }} options
 */
export function selectionSummary({ data, input, recent, notice }) {
  // 근거 탭의 선택 요약에는 같은 회차·모델이나 같은 실행의 목록 정보를 사용한다.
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
  const change = `<a class="text-button selection-change" href="#notices">다른 공고 보기 ${icon('chevron-right')}</a>`;
  return `<section class="selection-summary" aria-label="선택한 집">
    <span class="selection-icon" aria-hidden="true">${icon('house')}</span>
    <div class="selection-copy"><strong>${esc(name)}</strong>${parts.length ? `<span class="selection-meta">${parts.join('')}</span>` : ''}</div>
    ${change}
  </section>`;
}
