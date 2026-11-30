export const profileRegionCode = /^(?:\d{2}|\d{5}|\d{10})$/;
export const salePriceBudget = /^(?:0|[1-9]\d{0,19})$/;

// 추천에 필요한 승인된 값만 보고 설정 상태를 판단한다.
export function isSharedProfileConfigured(profile) {
  const conditions = profile?.conditions;
  return Array.isArray(conditions?.region_codes) && conditions.region_codes.length > 0
    && conditions.region_codes.every(code => typeof code === 'string' && profileRegionCode.test(code))
    && typeof conditions.sale_price_budget_max_won === 'string'
    && salePriceBudget.test(conditions.sale_price_budget_max_won);
}
