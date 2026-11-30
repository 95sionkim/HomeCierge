import { esc, icon } from './display.js';

const byName = (a, b) => a.name.localeCompare(b.name, 'ko-KR');

// 법정동의 앞 5자리는 직접 소속 시·군·구다. 일반구를 가진 시는 공식 전체
// 지역명을 사용해 소속 일반구까지 표시하고, 세종은 중분류를 건너뛴다.
export function profileRegionGroups(regions, provinceCode, municipalityCode) {
  const provinces = regions.filter(region => region.code.length === 2).sort(byName);
  const province = provinces.find(region => region.code === provinceCode);
  const municipalities = province ? regions.filter(region =>
    region.code.length === 5 && region.code.startsWith(province.code)).sort(byName) : [];
  const direct = municipalities.length === 1 && municipalities[0].name === province.name;
  const municipality = direct ? municipalities[0] : municipalities.find(region => region.code === municipalityCode);
  const members = new Set(municipalities.filter(region => municipality
    && (region.code === municipality.code || region.name.startsWith(municipality.name + ' '))).map(region => region.code));
  const localities = regions.filter(region => region.code.length === 10 && members.has(region.code.slice(0, 5))).sort(byName);
  return { provinces, province, municipalities: direct ? [] : municipalities, municipality, localities, direct };
}

export function renderProfileRegionCards(regions, provinceCode, municipalityCode, selectedCodes, disabled) {
  const groups = profileRegionGroups(regions, provinceCode, municipalityCode);
  const selected = new Set(selectedCodes);
  const locked = disabled ? ' disabled' : '';
  const check = (region, name, separate) => {
    const label = separate ? `${region.name} 전체` : region.name;
    const pressed = selected.has(region.code);
    return `<button type="button" class="profile-region-check" data-profile="toggle-region" data-code="${esc(region.code)}" aria-pressed="${pressed}" aria-label="${esc(label)} 선택"${locked}>
      ${icon(pressed ? 'check' : 'plus')}${separate ? '' : `<span>${esc(name)}</span>`}
    </button>`;
  };
  const branch = (region, active, parentName = '') => {
    const name = parentName ? region.name.slice(parentName.length + 1) : region.name;
    const pressed = region.code === active;
    return `<div class="profile-region-card${pressed ? ' is-browsing' : ''}">
      <button type="button" data-profile="browse-region" data-code="${esc(region.code)}" aria-pressed="${pressed}"${locked}>${esc(name)} ${icon('chevron-right')}</button>
      ${check(region, name, true)}
    </div>`;
  };
  const section = (title, rows, empty, scrollKey) => `<section class="profile-region-level">
      <h3>${title}</h3>
      ${rows.length ? `<div class="profile-region-cards" data-region-scroll-key="${esc(scrollKey)}">${rows.join('')}</div>` : `<p class="field-help">${empty}</p>`}
    </section>`;
  return `<div class="profile-region-picker" role="group" aria-label="희망 지역 선택">
    ${section('시·도', groups.provinces.map(region => branch(region, provinceCode)), '선택할 지역이 없습니다.', 'provinces')}
    ${groups.direct ? '' : section('시·군·구', groups.municipalities.map(region => branch(region, municipalityCode, groups.province.name)),
      '시·도를 선택하면 하위 지역이 표시됩니다.', `municipalities-${provinceCode}`)}
    ${section('읍·면·동', groups.localities.map(region => check(region, region.name.slice(groups.municipality.name.length + 1), false)),
      groups.municipality ? '선택할 하위 지역이 없습니다.' : '시·군·구를 선택하면 하위 지역이 표시됩니다.',
      `localities-${groups.municipality?.code}`)}
  </div>`;
}
