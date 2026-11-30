// 홈시어지 캐릭터(디자인 시안 v1.0의 투명 PNG 7종, 앱용 256px).
// 캐릭터는 상태·수치·다음 행동의 가독성을 보조할 뿐 판단(좋음·나쁨·추천)을 표현하지 않는다.
// 상태는 항상 옆의 아이콘·낱말로도 읽히므로, 장식으로 쓸 때는 대체 텍스트를 비운다(alt="").
import { esc } from './display.js';

const poses = {
  welcome: '01-welcome',
  searching: '02-search-loading',
  thinking: '03-thinking',
  complete: '04-complete',
  empty: '05-empty-result',
  'needs-check': '06-needs-check',
  retry: '07-retry',
};

// 의미를 전달해야 할 때 쓰는 짧은 대체 텍스트. 화면의 상태 낱말과 같은 뜻만 담는다.
const labels = {
  welcome: '인사하는 홈시어지',
  searching: '찾는 중인 홈시어지',
  thinking: '분석 중인 홈시어지',
  complete: '확인을 마친 홈시어지',
  empty: '결과가 없음을 알리는 홈시어지',
  'needs-check': '확인이 필요함을 알리는 홈시어지',
  retry: '다시 시도를 알리는 홈시어지',
};

const sizes = new Set([36, 60, 128]);

export const mascotStates = Object.freeze(Object.keys(poses));

export function mascotSrc(state) {
  return `/app/brand/mascot/${poses[state] ?? poses.welcome}.png`;
}

/**
 * @param {string} state welcome|searching|thinking|complete|empty|needs-check|retry
 * @param {{ size?: number, label?: string | boolean, className?: string }} options
 *   label: 문자열이면 그 대체 텍스트, true면 상태 기본 문구, 비우면 장식(alt="").
 */
export function mascot(state = 'welcome', { size = 36, label = '', className = '' } = {}) {
  const pose = Object.hasOwn(poses, state) ? state : 'welcome';
  const px = sizes.has(size) ? size : 36;
  const alt = label === true ? labels[pose] : typeof label === 'string' ? label : '';
  const extra = className ? ' ' + className : '';
  return `<img class="mascot mascot-${px}${extra}" src="${mascotSrc(pose)}" width="${px}" height="${px}" alt="${esc(alt)}" data-mascot="${pose}" decoding="async" draggable="false"${alt ? '' : ' aria-hidden="true"'}>`;
}
