import { exclusiveAreaClass } from '../../public/app/comparison-values.js';
import { compareNotices, projectDirectoryNotice, readDirectoryIndex } from './notice-directory.js';
import { applicationStatus } from './notice-search.js';
import type { CollectionSource, DateRange, Notice, ReasonCode } from './notice-search.js';
import { koreaDate } from './public-fields.js';

const contractVersion = 'home-recommendations/v1';
const regionPattern = /^(?:[0-9]{2}|[0-9]{5}|[0-9]{8}00)$/;
const incompleteDetails: ReasonCode[] = ['source_restricted', 'model_unverified', 'detail_collection_incomplete',
  'detail_budget_exhausted', 'detail_page_limit_reached'];

type Conditions = { regions: Set<string>; budget: bigint; area: { min: number; max: number } | null };
type OpenStatus = 'open' | 'upcoming';
const openStatuses: OpenStatus[] = ['open', 'upcoming'];
type ModelMatch = { modelNo: string; houseType: string; areaClass: number; apiTopPriceWon: string };
type Recommendation = {
  houseManageNo: string; noticeNo: string; edition: string; title: string;
  kind: ReturnType<typeof projectDirectoryNotice>['kind'];
  noticeSource: CollectionSource;
  regionName: string | null;
  applicationStatus: 'open' | 'upcoming';
  application: DateRange;
  models: ModelMatch[];
};

function areaClass(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 999;
}

export function readRecommendationConditions(profile: unknown): Conditions | null {
  if (!profile || typeof profile !== 'object' || !('conditions' in profile)
      || profile.conditions === null || typeof profile.conditions !== 'object') return null;
  const { region_codes, sale_price_budget_max_won, exclusive_area_class_min, exclusive_area_class_max }
    = profile.conditions as Record<string, unknown>;
  if (!Array.isArray(region_codes) || !region_codes.length || region_codes.some(code => typeof code !== 'string' || !regionPattern.test(code))
    || typeof sale_price_budget_max_won !== 'string' || !/^(?:0|[1-9][0-9]{0,19})$/.test(sale_price_budget_max_won)) return null;
  let area = null;
  if (exclusive_area_class_min !== undefined || exclusive_area_class_max !== undefined) {
    if (!areaClass(exclusive_area_class_min) || !areaClass(exclusive_area_class_max)
      || exclusive_area_class_min > exclusive_area_class_max) return null;
    area = { min: exclusive_area_class_min, max: exclusive_area_class_max };
  }
  return { regions: new Set(region_codes), budget: BigInt(sale_price_budget_max_won), area };
}

// 법정동 주소가 대조된 공고만 선택한 읍·면·동에 포함한다. 상위 지역 선택은 확인된 소속만 인정한다.
function regionMatch(notice: Notice, wanted: Set<string>): boolean | null {
  const { regionCode, localityCode, parentRegionCode, reasonCodes } = notice;
  if (!regionCode || reasonCodes.includes('region_unverified')) return null;
  if (wanted.has(regionCode.slice(0, 2)) || wanted.has(regionCode)
    || (parentRegionCode && wanted.has(parentRegionCode)) || (localityCode && wanted.has(localityCode))) return true;
  if (!localityCode && [...wanted].some(code => code.length === 10 && code.startsWith(regionCode))) return null;
  return false;
}

function upcomingOrOpen(notice: Notice, asOf: string): { applicationStatus: 'open' | 'upcoming'; application: DateRange } | null {
  const status = applicationStatus(notice, asOf);
  const application = notice.applicationSegments?.find(segment => segment.end >= asOf)
    ?? (notice.applicationSegments ? null : notice.application);
  if (!application || status === 'closed') return null;
  return { applicationStatus: application.start <= asOf ? 'open' : 'upcoming', application };
}

export function emptyRecommendations() {
  return { contractVersion, status: 'profile_incomplete' as const, notices: [] };
}

export function evaluateHomeRecommendations(value: unknown, conditions: Conditions, asOf: string) {
  return evaluateDirectoryRecommendations(readDirectoryIndex(value), conditions, asOf);
}

export function readChatRecommendationConditions(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { regionCodes, salePriceBudgetMaxWon, exclusiveArea, applicationStatuses } = value as Record<string, unknown>;
  if (!Array.isArray(applicationStatuses) || !applicationStatuses.length || applicationStatuses.length > 2
      || new Set(applicationStatuses).size !== applicationStatuses.length
      || !applicationStatuses.every((s): s is OpenStatus => s === 'open' || s === 'upcoming')) return null;
  if (exclusiveArea !== null && (!exclusiveArea || typeof exclusiveArea !== 'object' || !('basis' in exclusiveArea)
      || exclusiveArea.basis !== 'exclusive_area_class' || !('min' in exclusiveArea) || !('max' in exclusiveArea))) return null;
  const conditions = readRecommendationConditions({ conditions: {
    region_codes: regionCodes, sale_price_budget_max_won: salePriceBudgetMaxWon,
    ...(exclusiveArea && 'min' in exclusiveArea && 'max' in exclusiveArea
      ? { exclusive_area_class_min: exclusiveArea.min, exclusive_area_class_max: exclusiveArea.max } : {}),
  } });
  return conditions && { conditions, applicationStatuses };
}

export function evaluateDirectoryRecommendations(index: ReturnType<typeof readDirectoryIndex>, conditions: Conditions,
  asOf: string, statuses: OpenStatus[] = openStatuses) {
  const { dataOrigin, observedAt, publicationWindow, publicationScope, regionCodes, names, coverage, notices } = index;
  if (dataOrigin !== 'collected') throw new Error('invalid_search_index');
  const results: Recommendation[] = [];
  let incomplete = coverage.status !== 'complete' || asOf !== koreaDate.format(new Date(observedAt));
  for (const notice of notices) {
    const { kind, title, reasonCodes } = notice;
    if (kind === 'unsupported' || (notice.application && notice.application.end < asOf)) continue;
    const inRegion = regionMatch(notice, conditions.regions);
    if (inRegion === false) continue;
    const scheduling = upcomingOrOpen(notice, asOf);
    if (!inRegion || !scheduling || !title || kind === 'unknown') {
      incomplete = true;
      continue;
    }
    if (!statuses.includes(scheduling.applicationStatus)) continue;
    const projected = projectDirectoryNotice(notice, kind, scheduling.applicationStatus,
      { codes: regionCodes, names }, publicationWindow);
    if (!notice.models.length || incompleteDetails.some(reason => reasonCodes.includes(reason))) {
      incomplete = true;
    }
    const eligibleModels = new Map(projected.models.map(model => [model.modelNo, model.analysisInput]));
    const models: ModelMatch[] = [];
    let noticeSource: CollectionSource | null = null;
    for (const { houseType, modelNo, apiTopPriceWon } of notice.models) {
      const area = exclusiveAreaClass(houseType);
      if (area !== null && conditions.area && (area < conditions.area.min || area > conditions.area.max)) continue;
      const analysis = eligibleModels.get(modelNo);
      if (!houseType || area === null || !apiTopPriceWon || !analysis) {
        incomplete = true;
        continue;
      }
      if (BigInt(apiTopPriceWon) > conditions.budget) continue;
      noticeSource = analysis.noticeSource;
      models.push({ modelNo, houseType, areaClass: area, apiTopPriceWon });
    }
    if (noticeSource) {
      const { houseManageNo, noticeNo, edition, regionName } = projected;
      results.push({ houseManageNo, noticeNo, edition, title, kind, noticeSource, regionName, ...scheduling, models });
    }
  }
  results.sort(compareNotices);
  return { contractVersion, status: incomplete ? 'partial' as const : 'ready' as const, asOf, observedAt,
    publicationWindow, ...(publicationScope ? { publicationScope } : {}), notices: results };
}
