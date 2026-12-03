import { dateText, esc, icon, todayKst } from './display.js';


const footsteps = [
  [151.13, 309.01, 83.96, 1.378],
  [246.43, 277.06, 63.64, 1.238],
  [349.34, 244.83, 87.75, 1.086],
  [467.97, 243.21, 81.30, 0.925],
  [555.05, 212.49, 62.47, 0.764],
  [657.45, 166.79, 73.02, 0.609],
  [744.54, 143.86, 74.51, 0.475],
  [805.08, 122.89, 70.07, 0.372],
  [831.61, 114.34, 75.60, 0.298],
  [846.11, 111.53, 82.43, 0.240],
  [858.02, 110.15, 83.40, 0.199],
];
const pathMarks = footsteps.map(([x, y, angle, scale]) =>
  `<g class="journey-footprint" transform="translate(${x} ${y}) rotate(${angle}) scale(${scale})">
    <ellipse cx="-5" cy="0" rx="4" ry="8"/><ellipse cx="7" cy="9" rx="4" ry="8"/>
  </g>`).join('');

let animationRun;
let detailsOpen = false;
let startedAt;
let observedScene;
let frame;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

// 발자국은 캐릭터가 지나간 영역에만 남기며, 장식의 재생 시간은 실행 상태와 독립적이다.
export function trackRunJourney(root) {
  const scene = root.querySelector('.journey-scene');
  if (observedScene === scene) return;
  cancelAnimationFrame(frame);
  observedScene = scene;
  if (!scene) return;
  const content = scene.closest('.journey-content');
  const information = content.querySelector('.journey-run-info');
  if (!information.dataset.journeyToggleBound) {
    information.dataset.journeyToggleBound = '1';
    information.addEventListener('toggle', () => {
      if (information.isConnected) detailsOpen = information.open;
    });
  }
  const traveler = scene.querySelector('.journey-traveler');
  const marks = [...scene.querySelectorAll('.journey-footprint')].map(mark => {
    const matrix = mark.transform.baseVal.consolidate().matrix;
    return { mark, x: matrix.e, edge: matrix.e + 10 * Math.hypot(matrix.a, matrix.b) };
  });
  function syncFootprints(reduced) {
    if (!scene.clientWidth) return false;
    const start = (parseFloat(getComputedStyle(content).getPropertyValue('--journey-start')) || 12) * 10;
    const left = parseFloat(getComputedStyle(traveler).left);
    if (!Number.isFinite(left)) return false;
    const reached = left / scene.clientWidth * 1000;
    let active = reduced;
    if (!reduced) {
      const travel = traveler.getAnimations().find(animation => animation.animationName === 'journey-walk');
      const progress = travel?.effect?.getComputedTiming().progress;
      active = progress != null && progress < .96;
    }
    for (const { mark, x, edge } of marks) {
      mark.classList.toggle('is-passed', active && x >= start && edge + 8 < reached);
    }
    return true;
  }
  if (reducedMotion.matches) {
    if (!syncFootprints(true)) {
      for (const { mark } of marks) mark.classList.remove('is-passed');
    }
    return;
  }
  function update() {
    if (!scene.isConnected) return;
    // 모션 감소로 바뀌면 정지 위치 기준으로 한 번 맞추고 반복을 멈춘다(change 이벤트가 늦거나 없어도 남은 발자국을 정리).
    if (reducedMotion.matches) {
      syncFootprints(true);
      return;
    }
    syncFootprints(false);
    frame = requestAnimationFrame(update);
  }
  update();
}

// 모션 설정이 바뀐 직후에는 이전 애니메이션 위치가 남아 있을 수 있어 다음 프레임의 계산된 위치로 다시 맞춘다.
reducedMotion.addEventListener('change', () => {
  observedScene = null;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => trackRunJourney(document));
});

export function runJourney(run, title, caption, region, originLink) {
  if (animationRun !== run.runId) {
    animationRun = run.runId;
    detailsOpen = false;
    startedAt = performance.now();
  }
  const property = title === '청약 분석' ? '선택한 공고' : title;
  const ending = property.trim().slice(-1);
  const particle = /[가-힣]/u.test(ending) ? (ending.charCodeAt(0) - 0xac00) % 28 ? '을' : '를' : ' 공고를';
  const elapsed = (performance.now() - startedAt) / 1000;
  const task = { queued: '분석 접수 대기', running: '공고·주택형 및 공식 출처 확인', retry_wait: '다시 시도 대기' }[run.status] ?? '실행 상태 확인 중';
  return `<section class="journey-page" data-run-status="${esc(run.status)}" aria-labelledby="journey-title">
  <div class="journey-content" data-frame="auto" style="--walk-delay:-${elapsed.toFixed(2)}s"><div aria-hidden="true" class="journey-aurora"><span class="aurora-veil aurora-blue"></span><span class="aurora-veil aurora-lilac"></span><span class="aurora-veil aurora-mint"></span></div>
    <div aria-hidden="true" class="journey-scene" >
<div class="journey-glow glow-blue"></div><div class="journey-glow glow-pink"></div>
<span aria-hidden="true" class="journey-cloud cloud-one"></span><span aria-hidden="true" class="journey-cloud cloud-two"></span>
<img class="journey-road" src="/app/brand/keypage/journey-road.svg" alt="" aria-hidden="true">
<svg aria-hidden="true" class="journey-road" preserveAspectRatio="none" viewBox="0 0 1000 360"><g class="journey-footprints" fill="#b9aad8">${pathMarks}</g></svg>
<div aria-hidden="true" class="journey-home home-first"><span class="journey-apartment"></span></div>
<div aria-hidden="true" class="journey-traveler"><span class="journey-traveler-shadow"></span><div class="journey-character"><span class="journey-pose"></span></div></div>
<span aria-hidden="true" class="journey-star star-one">✧</span><span aria-hidden="true" class="journey-star star-two">✧</span>
</div>
    <div class="journey-copy"><h1 id="journey-title"><span class="journey-property">${esc(property)}</span>${particle}<br>꼼꼼하게 분석 중이에요.</h1>
      <p class="journey-current-task"><span class="journey-status-dot" aria-hidden="true"></span><span id="journey-status" role="status" aria-live="polite" aria-atomic="true">${esc(task)}</span></p></div>
    <div class="journey-actions"><button class="journey-cancel" type="button" data-action="cancel">분석 취소</button>${originLink}</div>
    <details class="journey-run-info"${detailsOpen ? ' open' : ''}><summary>분석 정보 ${icon('chevron-down')}</summary><p>${esc(caption)}</p>${region || ''}
      <dl><div><dt>접수일</dt><dd>${esc(dateText(todayKst(run.submittedAt)))}</dd></div><div><dt>공고 번호</dt><dd>${esc(run.input?.noticeNo ?? '—')}</dd></div><div><dt>모델 번호</dt><dd>${esc(run.input?.modelNo ?? run.selection?.modelNo ?? '—')}</dd></div></dl></details>
  </div></section>`;
}
