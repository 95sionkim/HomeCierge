// 선택한 청약 프로필의 표시와 저장 전 확인을 담당한다.
import * as api from './client.js';
import { errorText, esc, icon, won } from './display.js';
import { mascot } from './mascot.js';
import { parseSharedProfileMessage } from './profile-language.js';
import { profileRegionGroups } from './profile-regions.js';
import { isSharedProfileConfigured, salePriceBudget } from './profile-settings.js';

const DEFAULT_NAME = '나의 청약 프로필';
const MAX_REGIONS = 50;
const HUNDRED_MILLION = 100000000n;
const LABELS = {
  name: '프로필 이름',
  regions: '희망 지역',
  budget: '분양가 예산',
  area: '희망 평형',
  destination: '출퇴근 목적지',
};
const EXAMPLES = ['예산을 8억으로 바꿔줘', '희망 지역을 성동구로 바꿔줘'];
const HISTORY_ACTIONS = { create: '프로필 만들기', copy: '프로필 복사', save: '직접 수정' };
const when = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function profileValues(profile) {
  const c = profile?.conditions ?? {};
  return {
    name: profile?.selectedProfile?.name ?? profile?.name ?? '',
    regions: [...new Set(c.region_codes ?? [])].sort(),
    budget: c.sale_price_budget_max_won ?? null,
    area: [c.exclusive_area_class_min ?? null, c.exclusive_area_class_max ?? null],
    destination: profile?.destination ?? null,
  };
}

function regionName(code, names) {
  const name = names.get(code);
  if (!name) return `코드 ${code}`;
  return code.length === 2 ? `${name} 전체` : name;
}

function fieldText(key, value, names) {
  if (key === 'regions') return value.length ? value.map(code => regionName(code, names)).join(' · ') : '미설정';
  if (key === 'budget') return value !== null ? won(value) + ' 이하' : '미설정';
  if (key === 'area') {
    const [min, max] = value;
    if (min && max) return min === max ? `${min}㎡형` : `${min}–${max}㎡형`;
    if (min) return `${min}㎡형 이상`;
    if (max) return `${max}㎡형 이하`;
    return '평형 상관없음';
  }
  return value || '미설정';
}

function budgetInput(value) {
  if (value === null) return '';
  const amount = BigInt(value);
  const fraction = String(amount % HUNDRED_MILLION).padStart(8, '0').replace(/0+$/, '');
  return String(amount / HUNDRED_MILLION) + (fraction ? '.' + fraction : '');
}

function budgetValue(value) {
  if (!value) return null;
  if (!/^\d{1,12}(?:\.\d{1,8})?$/.test(value)) throw new Error('분양가 예산을 억 원 단위로 입력해 주세요. 소수점 아래 8자리까지 입력할 수 있어요.');
  const [whole, fraction = ''] = value.split('.');
  const wonValue = String(BigInt(whole) * HUNDRED_MILLION + BigInt(fraction.padEnd(8, '0')));
  if (!salePriceBudget.test(wonValue)) throw new Error('분양가 예산의 범위를 확인해 주세요.');
  return wonValue;
}

function included(parent, code, names) {
  return parent === code || (parent.length === 2 && code.startsWith(parent))
    || (parent.length === 5 && (code.startsWith(parent)
      || (names.has(parent) && names.get(code)?.startsWith(names.get(parent) + ' '))));
}

function profileMascot() {
  return `<span class="conv-mascot" aria-hidden="true">${mascot('welcome', { size: 60 })}</span>`;
}

function selectOption(value, label, active) {
  return `<option value="${esc(value)}"${value === active ? ' selected' : ''}>${esc(label)}</option>`;
}

function changedFields(base, next) {
  return Object.keys(LABELS).filter(key => JSON.stringify(base[key]) !== JSON.stringify(next[key]));
}

export function createNamedProfilePage({
  root, user, snapshot, catalog, sync, announce, isLocked, onSaved, reload, reloadRegions, openDraft, onStartSearch,
}) {
  let editor = null;
  let dialog = null;
  let mutation = null;
  let startAttempt = null;
  let lastRequest = null;
  let notice = '';
  let hasError = false;

  function regionMap() {
    return new Map(catalog().regions.map(({ code, name }) => [code, name]));
  }

  function message(text, error = false) {
    notice = text;
    hasError = error;
    announce(text);
  }

  function header() {
    const available = snapshot();
    return `<header class="subscription-profile-heading"><div>
      <h1 id="subscription-profile-title" tabindex="-1">청약 프로필</h1>
      <p>원하는 집의 조건을 저장하고, 필요할 때 골라서 시작해요.</p></div>
      ${available?.selectedProfile ? `<button class="profile-secondary" data-named-profile="create" type="button"${isLocked() ? ' disabled' : ''}>${icon('plus')}새 프로필</button>` : ''}
    </header>`;
  }

  function profileHistory(legacyHistory) {
    const history = snapshot().namedHistory ?? [];
    const historyRows = history.flatMap(entry => {
      const timestamp = Date.parse(entry.createdAt);
      if (!Number.isFinite(timestamp)) return [];
      const changes = Object.entries(entry.changes ?? {}).flatMap(([key, values]) => {
        if (!LABELS[key] || !Array.isArray(values) || values.length !== 2) return [];
        return [`<div><dt>${esc(LABELS[key])}</dt><dd><span class="old">${esc(values[0] ?? '미설정')}</span>
          <span aria-label="에서">→</span><span>${esc(values[1] ?? '미설정')}</span></dd></div>`];
      }).join('');
      if (!changes) return [];
      return [`<li><h3><time datetime="${esc(entry.createdAt)}">${esc(when.format(timestamp))}</time>
        <small>${esc(HISTORY_ACTIONS[entry.action] ?? '프로필 수정')}</small></h3>
        <dl class="profile-history-changes">${changes}</dl></li>`];
    }).join('');
    return `<details class="profile-history" data-preserve-profile-details><summary><span>변경 이력</span>${icon('chevron-down')}</summary>
      ${historyRows ? `<ol class="profile-history-list">${historyRows}</ol>` : ''}
      ${legacyHistory || '<p class="profile-history-footnote">프로필을 수정해도 기존 분석과 보고서의 조건은 유지돼요.</p>'}
    </details>`;
  }

  function view({ returnLink, feedback, draft, pending, history, hasPending, hasDraft }) {
    const saved = snapshot();
    const names = regionMap();
    const disabled = isLocked() || Boolean(startAttempt) ? ' disabled' : '';
    const feedbackHtml = notice ? `<p class="profile-live${hasError ? ' is-error' : ''}">${esc(notice)}</p>` : '';
    const tools = `<div class="profile-page-bottom">${returnLink}
      ${saved.selectedProfile && !hasDraft ? `<button type="button" class="profile-text-button" data-profile="toggle-draft">${icon('message-square')}문장으로 제안</button>` : ''}
      <a class="profile-text-button" href="#privacy">내 데이터 관리 ${icon('arrow-right')}</a></div>`;
    if (!saved.selectedProfile) {
      return `<div class="subscription-profile-page">
        ${header()}${feedbackHtml}${feedback}${draft}${pending}
        <section class="profile-empty">${profileMascot()}<h2>어떤 집을 찾고 계세요?</h2>
          <p>지역과 예산을 한 번 저장해 두면<br>다음에도 같은 조건으로 이어서 찾을 수 있어요.</p>
          <button type="button" class="profile-primary" data-named-profile="create"${disabled}>첫 청약 프로필 만들기 ${icon('arrow-right')}</button>
        </section>${tools}</div>`;
    }
    const selected = saved.selectedProfile.id;
    const value = profileValues(saved);
    const configured = isSharedProfileConfigured(saved);
    const { budget_max_won: previousBudget, supply_area_min_m2: oldMin, supply_area_max_m2: oldMax } = saved.conditions;
    const previousBudgetLabel = value.budget === null && previousBudget ? won(previousBudget) : null;
    const legacyAreaHint = oldMin != null || oldMax != null
      ? '공급면적으로 저장된 희망 면적이 있어요. 전용면적 기준으로 다시 입력해 주세요.' : '';
    const partialAreaHint = value.area.filter(bound => bound !== null).length === 1
      ? '최소·최대 중 하나만 저장되어 있어요.' : '';
    const text = (key, conditions = value) => esc(fieldText(key, conditions[key], names));
    const choices = saved.profiles.length > 1 ? `<h2 class="profile-chooser-heading">탐색에 사용할 프로필 <span>${saved.profiles.length}개</span></h2>
      <div class="profile-chooser" role="group" aria-label="청약 프로필 선택">${saved.profiles.map(profile => {
        const values = profileValues(profile);
        return `<button type="button" class="profile-choice" data-named-profile="select" data-profile-id="${esc(profile.id)}" aria-pressed="${profile.id === selected}"${disabled}>
          <strong>${esc(profile.name)}</strong>${icon('check')}<span class="profile-choice-conditions">${text('regions', values)}<br>
          ${text('budget', values)} · ${text('area', values)}</span></button>`;
      }).join('')}</div>` : '';
    const pendingDisclosure = hasPending ? `<details class="profile-proposal-disclosure" data-preserve-profile-details>
      <summary class="profile-proposal">${profileMascot()}<span><strong>청약이가 조건 수정을 제안했어요.</strong>
        <span>저장하기 전에 바뀐 항목을 확인해 주세요.</span></span><span class="profile-secondary">변경 내용 보기 ${icon('arrow-right')}</span></summary>
      ${pending}</details>` : '';

    return `<div class="subscription-profile-page">
      ${header()}${feedbackHtml}${feedback}${draft}${choices}${pendingDisclosure}
      <section class="profile-summary-card" aria-labelledby="profile-selected-name">
        <header class="profile-summary-head">
          <div class="profile-summary-identity">
            <span class="profile-identity-icon" aria-hidden="true">${icon('user-round')}</span>
            <div><h2 id="profile-selected-name">${esc(value.name)}</h2><p>이 프로필에 저장한 탐색 조건이에요.</p></div>
          </div>
          <button type="button" class="profile-secondary" data-named-profile="edit"${disabled}>조건 수정</button>
        </header>
        <div class="profile-summary-body">
          <dl class="profile-facts">
            <div><dt>희망 지역</dt><dd>${text('regions')}</dd></div>
            <div><dt>분양가 예산</dt><dd>${text('budget')}<small>필수 옵션은 제외한 금액이에요.</small>
              ${previousBudgetLabel ? `<small>이전 구매 예산 ${esc(previousBudgetLabel)}을 확인하고 분양가 예산을 정해 주세요.</small>` : ''}</dd></div>
            <div><dt>희망 평형</dt><dd>${text('area')}<small>전용면적 기준</small>
              ${legacyAreaHint ? `<small>${legacyAreaHint}</small>` : ''}
              ${partialAreaHint ? `<small>${partialAreaHint}</small>` : ''}</dd></div>
          </dl>
          <section class="profile-destination"><h3>${icon('map-pin')}출퇴근 목적지 · 선택</h3>
            <strong${value.destination ? '' : ' class="profile-destination-empty"'}>${esc(value.destination ?? '아직 저장한 목적지가 없어요.')}</strong>
            <p>분석의 출퇴근 탭에서 불러올 수 있어요.</p>
            <button type="button" class="profile-text-button" data-named-profile="destination"${disabled}>${value.destination ? '목적지 수정' : '목적지 추가'} ${icon('arrow-right')}</button>
          </section>
        </div>
        <footer class="profile-summary-footer"><p>${configured ? '이 조건으로 새 탐색을 시작해요.' : '탐색을 시작하려면 희망 지역과 예산을 설정해 주세요.'}<br>보유·추가 자금은 각 분석에서 관리해요.</p>
          <button type="button" class="profile-primary" data-named-profile="explore"${configured ? disabled : ' disabled'}>${startAttempt ? '새 탐색을 준비하고 있어요' : '이 프로필로 탐색 시작'} ${icon('arrow-right')}</button>
        </footer>
      </section>
      <div class="profile-management-actions"><button type="button" class="profile-text-button" data-named-profile="rename"${disabled}>이름 바꾸기</button>
        <button type="button" class="profile-text-button" data-named-profile="copy"${disabled}>프로필 복사</button></div>
      ${profileHistory(history)}${tools}
    </div>`;
  }

  function removeDialog() {
    if (dialog?.open) dialog.close();
    dialog?.remove();
    dialog = null;
    editor = null;
  }

  function reset() {
    mutation?.controller.abort();
    mutation = startAttempt = lastRequest = null;
    notice = '';
    hasError = false;
    removeDialog();
  }

  function closeEditor() {
    const opener = editor?.opener;
    removeDialog();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    else root.querySelector('#subscription-profile-title')?.focus({ preventScroll: true });
  }

  function openEditor(action, opener) {
    const saved = snapshot();
    if (!saved || isLocked() || startAttempt) return;
    const creating = action === 'create';
    const base = profileValues(creating ? null : saved);
    editor = {
      action, opener, base, revision: saved.revision, profileId: creating ? null : saved.selectedProfile?.id, regions: base.regions.slice(),
      initialName: creating ? DEFAULT_NAME : action === 'copy' ? Array.from(base.name).slice(0, 27).join('') + ' 복사' : base.name,
      budget: budgetInput(base.budget), min: base.area[0] ?? '', max: base.area[1] ?? '', destination: base.destination ?? '',
      previousBudget: creating ? null : saved.conditions.budget_max_won,
      stage: 'edit', method: 'direct', province: '', municipality: '', locality: '', request: '', search: '', error: '',
    };
    editor.name = editor.initialName;
    dialog = document.createElement('dialog');
    dialog.id = 'profile-editor-dialog';
    dialog.setAttribute('aria-labelledby', 'profile-editor-title');
    dialog.addEventListener('click', editorClick);
    dialog.addEventListener('input', editorInput);
    dialog.addEventListener('change', editorChange);
    dialog.addEventListener('submit', editorSubmit);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      requestClose();
    });
    document.body.append(dialog);
    renderEditor();
    dialog.showModal();
    dialog.querySelector(action === 'destination' ? '#named-profile-destination' : '#named-profile-name')?.focus({ preventScroll: true });
  }

  function requestClose() {
    if (mutation || !editor) return;
    const d = editor;
    const changed = d.name !== d.initialName || d.budget !== budgetInput(d.base.budget)
      || String(d.min) !== String(d.base.area[0] ?? '') || String(d.max) !== String(d.base.area[1] ?? '')
      || d.destination !== (d.base.destination ?? '') || d.request.trim()
      || JSON.stringify(d.regions) !== JSON.stringify(d.base.regions);
    if (!changed && d.stage !== 'review') return closeEditor();
    if (!dialog.querySelector('.profile-discard')) {
      dialog.insertAdjacentHTML('beforeend', `<div class="profile-discard" role="alert"><p>수정한 내용을 저장하지 않고 닫을까요?</p>
        <div><button type="button" class="profile-secondary" data-profile-editor="continue">계속 수정</button>
        <button type="button" class="profile-secondary" data-profile-editor="discard">수정 취소</button></div></div>`);
    }
    dialog.querySelector('[data-profile-editor="continue"]').focus();
  }

  function regionSearchResults(names = regionMap()) {
    const normalize = value => value.normalize('NFC').toLocaleLowerCase('ko');
    const term = normalize(editor.search.trim());
    if (!term) return '';
    const query = term.split(/\s+/);
    const results = [];
    const compact = term.replace(/\s+/g, '');
    if (['전국', '전지역', '전체지역'].some(label => label.includes(compact))) {
      results.push(['', '전국 · 지역 제한 없음']);
    }
    for (const region of catalog().regions) {
      const label = regionName(region.code, names);
      const shortened = label.replace(/특별자치(시|도)/g, '$1').replace(/(?:특별|광역)시/g, '시');
      const range = region.code.length < 10 ? ' 전체' : '';
      const matchable = normalize(`${label} ${shortened}${range}`);
      if (query.every(part => matchable.includes(part) || region.code.includes(part))) {
        results.push([region.code, label]);
      }
      if (results.length === 12) break;
    }
    return results.length ? `<ul class="profile-region-results" aria-label="지역 검색 결과">${results.map(([code, label]) =>
      `<li><button type="button" data-profile-editor="add-region" data-code="${esc(code)}">${esc(label)} ${icon('plus')}</button></li>`).join('')}</ul>`
      : '<p class="profile-region-status" role="status">일치하는 지역이 없어요.</p>';
  }

  function regionPicker() {
    const { regions, loading, error } = catalog();
    const d = editor;
    const names = regionMap();
    const groups = profileRegionGroups(regions, d.province, d.municipality);
    const chips = d.regions.map(code => `<span class="profile-region-chip">${esc(regionName(code, names))}
      <button type="button" data-profile-editor="remove-region" data-code="${esc(code)}" aria-label="${esc(regionName(code, names))} 삭제">${icon('x')}</button></span>`).join('');
    const picked = d.locality || (groups.direct ? '' : groups.municipality?.code) || groups.province?.code || '';
    return `<div class="profile-region-chips">${chips || '<span class="profile-region-chip">전국 · 지역 제한 없음</span>'}</div>
      ${error ? `<p class="profile-region-status" role="status">${esc(errorText(error))}
        <button type="button" class="profile-text-button" data-profile-editor="retry-regions">지역 목록 다시 불러오기</button></p>` : ''}
      ${loading ? '<p role="status" class="profile-region-status">지역 목록을 불러오고 있어요.</p>' : ''}
      ${regions.length ? `<div class="profile-region-picker">
        <label for="named-profile-region-query">지역 검색</label>
        <input id="named-profile-region-query" type="search" name="search" value="${esc(d.search)}" placeholder="예: 성동구, 성수동, 경기도" autocomplete="off">
        <div id="named-profile-region-results">${regionSearchResults(names)}</div>
        <div class="profile-region-picker-fields">
          <label>시·도<select name="province">${selectOption('', '전국', d.province)}
            ${groups.provinces.map(region => selectOption(region.code, region.name, d.province)).join('')}</select></label>
          ${groups.direct ? '' : `<label>시·군·구<select name="municipality"${groups.province ? '' : ' disabled'}>${selectOption('', '전체', d.municipality)}
            ${groups.municipalities.map(region => selectOption(region.code, region.name.slice(groups.province.name.length + 1), d.municipality)).join('')}</select></label>`}
          <label>읍·면·동<select name="locality"${groups.localities.length ? '' : ' disabled'}>${selectOption('', '전체', d.locality)}
            ${groups.localities.map(region => selectOption(region.code, region.name.slice(groups.municipality.name.length + 1), d.locality)).join('')}</select></label>
        </div>
        <button type="button" class="profile-secondary" data-profile-editor="add-region" data-code="${esc(picked)}">${icon('plus')}지역 추가</button>
      </div>` : ''}`;
  }

  function directFields() {
    const d = editor;
    const name = `<div class="profile-field"><label for="named-profile-name">프로필 이름</label>
      <input id="named-profile-name" name="name" value="${esc(d.name)}" placeholder="예: 나의 첫 집" autocomplete="off"></div>`;
    if (d.action === 'rename' || d.action === 'copy') return name;
    return `${name}<section class="profile-field"><div class="profile-field-heading">희망 지역
      <button type="button" data-profile-editor="clear-regions">모두 지우기</button></div><div id="named-profile-region-picker">${regionPicker()}</div>
      </section>
      <div class="profile-field"><div class="profile-field-heading"><label for="named-profile-budget">분양가 예산</label>
        <button type="button" data-profile-editor="clear-budget">미설정</button></div>
        <div class="profile-input-suffix"><input id="named-profile-budget" name="budget" inputmode="decimal" value="${esc(d.budget)}" placeholder="예: 7"><span>억 원 이하</span></div>
        <small>필수 옵션을 제외한 분양가 기준이에요.</small>
        ${d.base.budget === null && salePriceBudget.test(d.previousBudget) ? `<button type="button" class="profile-text-button profile-previous-budget"
          data-profile-editor="previous-budget">이전 구매 예산 ${esc(won(d.previousBudget))} 입력</button>` : ''}</div>
      <section class="profile-field"><div class="profile-field-heading">희망 평형 · 전용
        <button type="button" data-profile-editor="clear-area">상관없음</button></div>
        <div class="profile-area-quick" role="group" aria-label="희망 평형 빠른 선택">
        ${[[59, 59, '59㎡'], [74, 74, '74㎡'], [84, 84, '84㎡'], [59, 84, '59–84㎡']].map(([min, max, label]) =>
          `<button type="button" data-profile-editor="quick-area" data-min="${min}" data-max="${max}" aria-pressed="${String(d.min) === String(min) && String(d.max) === String(max)}">${label}</button>`).join('')}
        </div>
        <div class="profile-area-inputs"><label><span>최소</span><input name="min" inputmode="numeric" value="${esc(d.min)}" placeholder="상관없음" aria-label="최소 전용 평형"></label><span>–</span>
        <label><span>최대</span><input name="max" inputmode="numeric" value="${esc(d.max)}" placeholder="상관없음" aria-label="최대 전용 평형"></label><span>㎡</span></div></section>
      <div class="profile-field"><label for="named-profile-destination">출퇴근 목적지 · 선택</label>
        <input id="named-profile-destination" name="destination" value="${esc(d.destination)}" placeholder="도로명과 건물번호 또는 지번" autocomplete="off">
        <small>분석의 출퇴근 탭에서 불러와요.</small></div>`;
  }

  function requestFields() {
    return `<div class="profile-request-intro">${profileMascot()}<p>바꾸고 싶은 조건을 알려 주세요.</p></div>
      <label class="sr-only" for="named-profile-request">청약이에게 조건 수정 요청</label>
      <textarea id="named-profile-request" name="request" rows="4" placeholder="예: 예산을 8억으로 바꿔줘">${esc(editor.request)}</textarea>
      <div class="profile-request-examples">${EXAMPLES.map(example =>
        `<button type="button" data-profile-editor="example" data-value="${esc(example)}">${esc(example)}</button>`).join('')}</div>`;
  }

  function editContent() {
    const title = { create: '새 청약 프로필', rename: '프로필 이름 바꾸기', copy: '청약 프로필 복사' }[editor.action]
      ?? '청약 프로필 수정';
    const copy = {
      create: '찾고 싶은 집의 조건을 정해 주세요.',
      rename: '프로필을 알아보기 쉬운 이름으로 바꿔 주세요.',
      copy: '저장된 탐색 조건을 새 프로필에 복사해요.',
    }[editor.action] ?? '수정한 내용은 저장할 때 변경돼요.';
    const request = editor.method === 'request';
    const methods = editor.action === 'edit' || editor.action === 'destination' ? `<div class="profile-editor-methods" role="group" aria-label="프로필 수정 방식">
      <button type="button" data-profile-editor="method" data-value="direct" aria-pressed="${!request}">직접 수정</button>
      <button type="button" data-profile-editor="method" data-value="request" aria-pressed="${request}">청약이에게 요청</button></div>` : '';
    return {
      title, copy, body: `${methods}<form id="named-profile-edit" class="${request ? '' : 'profile-editor-form'}" novalidate>
        ${request ? requestFields() : directFields()}</form>`,
      note: '프로필 조건은 새 탐색에 적용돼요.',
      actions: `<button type="button" class="profile-text-button" data-profile-editor="close">취소</button>
        <button type="submit" class="profile-primary" form="named-profile-edit">변경 내용 확인 ${icon('arrow-right')}</button>`,
    };
  }

  function reviewContent() {
    const d = editor;
    const names = regionMap();
    const disabled = mutation ? ' disabled' : '';
    const canCopy = !['create', 'copy', 'rename'].includes(d.action);
    const requireName = ['create', 'copy'].includes(d.action);
    return {
      title: '변경 내용 확인',
      copy: d.action === 'create' ? '새 프로필에 저장할 조건이에요.' : '저장할 항목을 확인해 주세요.',
      body: `<p class="profile-diff-intro">선택한 항목만 저장해요.</p><div class="profile-diffs">${d.keys.map(key => `<label class="profile-editor-diff">
        <input type="checkbox" data-profile-field="${key}"${d.fields.has(key) ? ' checked' : ''}${(requireName && key === 'name') ? ' disabled' : disabled}>
        <span><strong>${LABELS[key]}</strong><span class="profile-diff-values">
          <span class="old">${esc(fieldText(key, d.action === 'copy' && key === 'name' ? null : d.base[key], names))}</span>
          <span aria-label="에서">→</span><span>${esc(fieldText(key, d.next[key], names))}</span></span></span></label>`).join('')}</div>
        ${canCopy ? `<fieldset class="profile-save-as"${disabled}><legend>저장 방법</legend>
          <label><input type="radio" name="profile-save-as" value="current"${d.saveAs === 'current' ? ' checked' : ''}>현재 프로필 수정</label>
          <label><input type="radio" name="profile-save-as" value="new"${d.saveAs === 'new' ? ' checked' : ''}>새 프로필로 저장</label>
          <input id="named-profile-copy-name" aria-label="새 프로필 이름" name="copyName" value="${esc(d.copyName)}"${d.saveAs === 'new' ? '' : ' hidden'}></fieldset>` : ''}`,
      note: '저장 후 새 탐색부터 사용할 수 있어요.',
      actions: `<button type="button" class="profile-text-button" data-profile-editor="back"${disabled}>이전으로</button>
        <button type="button" class="profile-primary" data-profile-editor="save"${disabled}>${mutation ? '저장 중' : '저장하기'} ${icon('check')}</button>`,
    };
  }

  function renderEditor(focus) {
    if (!dialog || !editor) return;
    const scroll = dialog.querySelector('.profile-editor-body')?.scrollTop ?? 0;
    const { title, copy, body, note, actions } = editor.stage === 'edit' ? editContent() : reviewContent();
    dialog.innerHTML = `<header class="profile-editor-head"><div><h2 id="profile-editor-title" tabindex="-1">${title}</h2><p>${copy}</p></div>
      <button type="button" class="profile-editor-close" data-profile-editor="close" aria-label="프로필 편집 닫기"${mutation ? ' disabled' : ''}>${icon('x')}</button></header>
      <div class="profile-editor-body"><p class="profile-editor-validation" role="alert"${editor.error ? '' : ' hidden'}>${esc(editor.error)}</p>${body}</div>
      <footer class="profile-editor-footer"><small>${note}</small><div>${actions}</div></footer>`;
    const content = dialog.querySelector('.profile-editor-body');
    content.scrollTop = focus === '#profile-editor-title' || editor.error ? 0 : scroll;
    if (focus) dialog.querySelector(focus)?.focus({ preventScroll: true });
  }

  function editorError(text, focus) {
    editor.error = text;
    const alert = dialog.querySelector('.profile-editor-validation');
    alert.hidden = false;
    alert.textContent = text;
    alert.scrollIntoView({ block: 'nearest' });
    if (focus) dialog.querySelector(focus)?.focus({ preventScroll: true });
  }

  function validateName(value) {
    const name = value.trim();
    if (!name || Array.from(name).length > 30 || /[\p{Cc}]/u.test(name)) {
      throw new Error('프로필 이름을 1~30자로 입력해 주세요.');
    }
    return name;
  }

  function validatedValues() {
    const d = editor;
    const name = validateName(d.name);
    if (d.action === 'rename' || d.action === 'copy') return { ...d.base, name };
    const budget = budgetValue(d.budget.trim());
    const areaInput = [String(d.min).trim(), String(d.max).trim()];
    const area = areaInput.map(value => value ? Number(value) : null);
    const unchangedArea = areaInput.every((value, index) => value === String(d.base.area[index] ?? ''));
    if (!unchangedArea) {
      if (areaInput.some(value => value && !/^[1-9]\d{0,2}$/.test(value))) throw new Error('희망 평형을 1~999 사이의 정수로 입력해 주세요.');
      if (area.includes(null) && area.some(value => value !== null)) throw new Error('최소와 최대 희망 평형을 함께 입력해 주세요.');
      if (area[0] > area[1]) throw new Error('최소 평형은 최대 평형보다 작거나 같아야 해요.');
    }
    const destination = d.destination.trim() || null;
    if (destination && (Array.from(destination).length > 2000 || /[\p{Cc}]/u.test(destination))) {
      throw new Error('출퇴근 목적지를 한 줄로 2,000자까지 입력해 주세요.');
    }
    return { name, budget, area, destination, regions: d.regions };
  }

  function editorSubmit(event) {
    event.preventDefault();
    const d = editor;
    if (!d || mutation) return;
    if (d.method === 'request') {
      if (!d.request.trim() || Array.from(d.request.trim()).length > 800) {
        editorError('바꾸고 싶은 조건을 1~800자로 입력해 주세요.', '#named-profile-request');
        return;
      }
      const request = d.request.trim();
      const regions = catalog().regions;
      const parsed = parseSharedProfileMessage(request, regions) ?? parseSharedProfileMessage('청약 프로필 ' + request, regions);
      if (!parsed?.patch) {
        editorError(parsed?.error || '바꿀 희망 지역, 분양가 예산 또는 희망 평형을 입력해 주세요.', '#named-profile-request');
        return;
      }
      closeEditor();
      openDraft(request);
      return;
    }
    try {
      d.next = validatedValues();
      d.keys = changedFields(d.base, d.next);
      if (d.action === 'copy' && !d.keys.includes('name')) d.keys.unshift('name');
      if (!d.keys.length) throw new Error('변경한 조건이 없어요. 바꾸고 싶은 항목을 수정해 주세요.');
      d.fields = new Set(d.keys);
      d.saveAs = 'current';
      d.copyName = Array.from(d.next.name).slice(0, 27).join('') + ' 복사';
      d.stage = 'review';
      d.error = '';
      renderEditor('#profile-editor-title');
    } catch (error) {
      editorError(error.message);
    }
  }

  function editorInput({ target }) {
    const d = editor;
    if (!d || !['name', 'budget', 'min', 'max', 'destination', 'search', 'request', 'copyName'].includes(target.name)) return;
    d[target.name] = target.value;
    if (target.name === 'search') {
      dialog.querySelector('#named-profile-region-results').innerHTML = regionSearchResults();
    }
    if (target.name === 'min' || target.name === 'max') {
      for (const button of dialog.querySelectorAll('[data-profile-editor="quick-area"]')) {
        button.setAttribute('aria-pressed', String(d.min) === button.dataset.min && String(d.max) === button.dataset.max);
      }
    }
  }

  function editorChange({ target }) {
    const d = editor;
    if (!d || mutation) return;
    const field = target.dataset.profileField;
    if (field) {
      if (target.checked) d.fields.add(field);
      else d.fields.delete(field);
    }
    if (target.name === 'profile-save-as') {
      d.saveAs = target.value;
      dialog.querySelector('#named-profile-copy-name').hidden = d.saveAs !== 'new';
    }
    if (['province', 'municipality', 'locality'].includes(target.name)) {
      d[target.name] = target.value;
      if (target.name === 'province') d.municipality = '';
      if (target.name !== 'locality') d.locality = '';
      refreshRegions(target.name);
    }
  }

  function refreshRegions(focus) {
    const node = dialog?.querySelector('#named-profile-region-picker');
    if (!node) return;
    const targetName = focus ?? node.querySelector(':focus')?.name;
    node.innerHTML = regionPicker();
    if (targetName) node.querySelector(`[name="${targetName}"]`)?.focus({ preventScroll: true });
    else if (focus === '') node.querySelector('input')?.focus({ preventScroll: true });
  }

  function addRegion(code) {
    const d = editor;
    const names = regionMap();
    if (!code) d.regions = [];
    else {
      if (!names.has(code)) return;
      if (d.regions.some(parent => included(parent, code, names))) {
        editorError('이미 선택한 범위에 포함된 지역이에요.');
        return;
      }
      const remaining = d.regions.filter(child => !included(code, child, names));
      if (remaining.length >= MAX_REGIONS) {
        editorError('희망 지역은 최대 50곳까지 선택할 수 있어요.');
        return;
      }
      d.regions = [...remaining, code].sort();
    }
    d.search = '';
    d.error = '';
    refreshRegions('');
    const alert = dialog.querySelector('.profile-editor-validation');
    alert.hidden = true;
  }

  function editorClick(event) {
    const button = event.target.closest('[data-profile-editor]');
    if (!button || !editor || mutation) return;
    const d = editor;
    const { profileEditor: action, code, value, min, max } = button.dataset;
    switch (action) {
      case 'close': requestClose(); return;
      case 'discard': closeEditor(); return;
      case 'continue':
        dialog.querySelector('.profile-discard')?.remove();
        dialog.querySelector('.profile-editor-close').focus();
        return;
      case 'save': void save(); return;
      case 'back': d.stage = 'edit'; renderEditor('#profile-editor-title'); return;
      case 'method':
        d.method = value; d.error = '';
        renderEditor(value === 'request' ? '#named-profile-request' : '#named-profile-name');
        return;
      case 'example':
        d.request = value;
        dialog.querySelector('#named-profile-request').value = value;
        dialog.querySelector('#named-profile-request').focus();
        return;
      case 'retry-regions': void reloadRegions(); return;
      case 'remove-region': d.regions = d.regions.filter(region => region !== code); refreshRegions(''); return;
      case 'clear-regions': d.regions = []; refreshRegions(''); return;
      case 'add-region': addRegion(code); return;
      case 'quick-area': d.min = min; d.max = max; break;
      case 'clear-area': d.min = d.max = ''; break;
      case 'clear-budget': d.budget = ''; break;
      case 'previous-budget': d.budget = budgetInput(d.previousBudget); break;
      default: return;
    }
    const selector = action === 'quick-area' ? `[data-min="${min}"][data-max="${max}"]` : `[data-profile-editor="${action}"]`;
    renderEditor(selector);
  }

  async function save() {
    const d = editor;
    const sameSourceCopy = d.saveAs === 'new';
    if (!d.fields.size && !sameSourceCopy) {
      editorError('저장할 항목을 하나 이상 선택해 주세요.');
      return;
    }
    const action = sameSourceCopy || d.action === 'copy' ? 'copy' : d.action === 'create' ? 'create' : 'save';
    const changes = {};
    const conditions = {};
    if (sameSourceCopy) {
      try { changes.name = validateName(d.copyName); } catch (error) {
        editorError(error.message, '#named-profile-copy-name');
        return;
      }
    } else if (d.fields.has('name')) changes.name = d.next.name;
    if (d.fields.has('regions')) conditions.region_codes = d.next.regions.length ? d.next.regions : null;
    if (d.fields.has('budget')) conditions.sale_price_budget_max_won = d.next.budget;
    if (d.fields.has('area')) [conditions.exclusive_area_class_min, conditions.exclusive_area_class_max] = d.next.area;
    if (d.fields.has('destination')) changes.destination = d.next.destination;
    if (Object.keys(conditions).length) changes.conditions = conditions;
    await mutate({ action, profileId: d.profileId, baseRevision: d.revision, changes });
  }

  async function mutate(input) {
    const owner = user()?.id;
    if (!owner || isLocked() || startAttempt) return;
    const signature = JSON.stringify(input);
    if (lastRequest?.signature !== signature) lastRequest = { signature, id: crypto.randomUUID() };
    const controller = new AbortController();
    const operation = { controller };
    mutation = operation;
    const current = () => mutation === operation && user()?.id === owner;
    if (editor) {
      editor.error = '';
      renderEditor();
    } else sync();
    try {
      const data = await api.manageSearchProfile({ ...input, requestId: lastRequest.id }, controller.signal);
      if (!current()) return;
      lastRequest = null;
      mutation = null;
      removeDialog();
      onSaved(data);
      const name = data.selectedProfile?.name ?? DEFAULT_NAME;
      const selected = input.action === 'select';
      message(`‘${name}’ 프로필을 ${selected ? '선택했어요' : '저장했어요'}.`);
      sync({ focusSelector: selected ? `[data-profile-id="${input.profileId}"]` : '#subscription-profile-title' });
    } catch (error) {
      if (!current()) return;
      if (error?.code === 'profile_changed' || error?.code === 'profile_proposal_not_found') {
        lastRequest = null;
        removeDialog();
        const latest = await reload();
        if (!current()) return;
        message(latest ? '최신 프로필을 불러왔어요. 조건을 다시 확인해 주세요.' : '프로필이 변경됐어요. 최신 조건을 다시 불러와 주세요.', !latest);
      } else if (editor) {
        editor.error = errorText(error);
      } else {
        message(errorText(error), true);
      }
      mutation = null;
      if (editor) renderEditor('[data-profile-editor="save"]');
      else sync({ focusSelector: '#subscription-profile-title' });
    } finally {
      if (mutation === operation) mutation = null;
    }
  }

  async function explore() {
    const owner = user()?.id;
    const saved = snapshot();
    if (startAttempt || isLocked() || !owner || !isSharedProfileConfigured(saved)) return;
    const attempt = {};
    startAttempt = attempt;
    const current = () => startAttempt === attempt && user()?.id === owner;
    sync();
    try {
      await onStartSearch(saved);
    } catch (error) {
      if (!current()) return;
      if (error?.status === 409 || ['profile_changed', 'chat_profile_changed'].includes(error?.code)) {
        const latest = await reload();
        if (!current()) return;
        message(latest ? '최신 프로필을 불러왔어요. 탐색 조건을 다시 확인해 주세요.' : '최신 프로필을 다시 불러와 주세요.', !latest);
      } else {
        message(errorText(error), true);
      }
    } finally {
      if (current()) {
        startAttempt = null;
        sync({ focusSelector: '[data-named-profile="explore"]' });
      }
    }
  }

  root.addEventListener('click', event => {
    const button = event.target.closest('[data-named-profile]');
    if (!button || !user() || !snapshot() || isLocked() || startAttempt) return;
    const action = button.dataset.namedProfile;
    if (action === 'explore') void explore();
    else if (action === 'select') {
      const saved = snapshot();
      const profileId = button.dataset.profileId;
      if (profileId !== saved.selectedProfile?.id) {
        void mutate({ action, profileId, baseRevision: saved.revision, changes: {} });
      }
    } else openEditor(action, button);
  });

  return { view, reset, refreshRegions, isBusy: () => Boolean(mutation || startAttempt) };
}
