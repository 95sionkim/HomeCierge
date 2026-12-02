import { ApiError, isUuid, readBody, readJsonRequest, uuidPattern } from './http-input.js';
import { parseUploadSupplementInput } from './upload-supplement.js';
import type { UploadSupplementInput } from './upload-supplement.js';
export { uuidPattern };
const runStatuses = ['queued', 'running', 'retry_wait', 'finished', 'failed', 'cancelled'] as const;

type NoticeInput = {
  kind: 'notice';
  noticeSource: 'applyhome_apt' | 'applyhome_remainder';
  houseManageNo: string;
  noticeNo: string;
  edition: string;
  modelNo: string;
};
type EnqueueableRunInput = NoticeInput | { kind: 'snapshot'; snapshotId: string } | { kind: 'synthetic'; fixture: 'ingestion-v0' };
type AnalysisRunInput = EnqueueableRunInput | UploadSupplementInput;
type RunStatus = typeof runStatuses[number];
const noticeFailureCodes = [
  'notice_selection_unverified', 'notice_feed_unavailable', 'notice_source_restricted', 'notice_capture_limit',
] as const;
type RunFailureCode = 'run_internal_error' | 'run_deadline_exceeded' | typeof noticeFailureCodes[number] | 'upload_unavailable';
export type AnalysisRunOperation =
  | { action: 'enqueue'; analysisId: string; idempotencyKey: string; input: EnqueueableRunInput }
  | { action: 'get' | 'cancel'; analysisId: string; runId: string };
type AnalysisRunSelection = {
  title: string | null;
  modelNo: string | null;
  houseType: string | null;
  regionName: string | null;
  addressRegion: string | null;
};
export type AnalysisRun = {
  runId: string;
  analysisId: string;
  status: RunStatus;
  attempt: number;
  submittedAt: string;
  finishedAt: string | null;
  input: AnalysisRunInput;
  snapshotId: string | null;
  errorCode: RunFailureCode | null;
  selection?: AnalysisRunSelection;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// 결과는 저장된 버전으로 읽는다. 실행 상태만으로 비교 가능 여부를 결정하지 않는다.
export function parseComparisonSnapshot(value: unknown, analysisId: string, runId: string) {
  if (!isRecord(value) || value.analysisId !== analysisId || value.runId !== runId
    || !isUuid(value.snapshotId) || typeof value.rulesVersion !== 'string' || !value.rulesVersion
    || !isRecord(value.result)) return null;
  const { contractVersion, dataOrigin, completeness, appliedScope, rankingComplete,
    target, conditions, noticePrice, regionDecision, tradeKinds, collections,
    comparables, targetReferences, candidatePool, holds, exclusions } = value.result;
  if (contractVersion !== 'comparison/v1' || (dataOrigin !== 'synthetic' && dataOrigin !== 'collected')
    || (completeness !== 'complete' && completeness !== 'partial' && completeness !== 'unavailable')
    || (appliedScope !== null && appliedScope !== 'priority' && appliedScope !== 'expansion')
    || typeof rankingComplete !== 'boolean'
    || (target !== null && !isRecord(target)) || !isRecord(conditions)
    || (noticePrice !== null && !isRecord(noticePrice))
    || ((target === null || noticePrice === null) && completeness !== 'unavailable')
    || !isRecord(regionDecision) || !isRecord(tradeKinds) || !Array.isArray(collections)
    || !Array.isArray(comparables) || comparables.length > 5 || !Array.isArray(targetReferences)
    || (candidatePool !== undefined && !Array.isArray(candidatePool))
    || !Array.isArray(holds) || !Array.isArray(exclusions)) return null;
  const candidateIds = new Set<string>();
  for (const candidate of comparables) {
    if (!isRecord(candidate) || typeof candidate.complexId !== 'string' || !candidate.complexId
      || candidateIds.has(candidate.complexId) || appliedScope === null || completeness === 'unavailable') return null;
    candidateIds.add(candidate.complexId);
  }
  if (targetReferences.some(row => !isRecord(row) || typeof row.complexId !== 'string'
    || candidateIds.has(row.complexId))) return null;
  const resolvedOrigin: 'synthetic' | 'collected' = dataOrigin;
  return { analysisId, runId, snapshotId: value.snapshotId, rulesVersion: value.rulesVersion,
    result: { contractVersion: 'comparison/v1' as const, dataOrigin: resolvedOrigin, completeness, appliedScope, rankingComplete, target, conditions, noticePrice,
      regionDecision, tradeKinds, collections, comparables, targetReferences,
      ...(candidatePool !== undefined ? { candidatePool } : {}), holds, exclusions } };
}

export type ComparisonSnapshot = NonNullable<ReturnType<typeof parseComparisonSnapshot>>;

export type EvidenceDocumentDetail = {
  id: string;
  version: string;
  versionShort: string;
  source: 'official' | 'upload' | 'unknown';
  originCheck: 'confirmed' | 'unverified' | 'conflict' | 'unknown';
  status: 'accepted' | 'held' | 'rejected' | 'unknown';
  reasons: string[];
  houseManageNo: string | null;
  noticeNo: string | null;
  edition: string | null;
  officialUrl: string | null;
  uploadId: string | null;
  uploadContentPath: string | null;
  uploadStatus: 'registered' | 'deleted' | 'unavailable' | null;
};

export type EvidenceTradeObservation = {
  recordId: string;
  source: 'apt_trade' | 'apt_rights';
  page: number;
  position: number;
  tradeKind: 'sale' | 'presale_right' | 'occupancy_right' | null;
  contractDate: string | null;
  amountWon: string | null;
  exclusiveAreaM2: string | null;
  floor: string | null;
  buildYear: string | null;
  dealingGbn: string | null;
  cancellationStatus: 'cancelled' | 'not_marked' | 'unverified' | null;
  cancellationDate: string | null;
  identifiers: Record<string, string>;
};

export type EvidencePageRef = { document: string; version: string; page: number };

const complexFieldKeys = [
  'housing_kind', 'regulated_area', 'residence_requirement', 'eligibility', 'rewin_restriction',
  'resale_restriction', 'residence_obligation', 'price_cap', 'land_type', 'other',
] as const;
const complexScheduleKeys = [
  'first_notice_date', 'notice_date', 'special_supply', 'first_priority', 'second_priority', 'general_supply',
  'application', 'winner_announcement', 'document_submission', 'contract', 'other',
] as const;

// 공고 첫머리 '단지 주요정보'(Q-54). 원문을 다듬은 값이며 해석·축약하지 않는다. date는 확실히 읽힌 날짜만 ISO.
export type EvidenceComplexInfo = {
  status: 'confirmed' | 'partial' | 'not_found';
  evidence: EvidencePageRef | null;
  fields: Array<{ key: typeof complexFieldKeys[number]; label: string; value: string }>;
  schedule: Array<{ key: typeof complexScheduleKeys[number]; label: string; value: string; date: string | null }>;
  inquiry: { label: string; value: string } | null;
};

const saleComponentBases = ['resupply_base_plus_resale', 'land_building_resale', 'land_building_vat', 'land_building'] as const;
const optionComponentBases = ['succession_required', 'option_table'] as const;
const saleComponentKeys = ['land', 'building', 'vat', 'base_price', 'resale_cost'] as const;
const optionComponentKeys = ['balcony_extension', 'selected_item', 'other_option'] as const;

export type EvidencePriceComponents = {
  won: string;
  basis: typeof saleComponentBases[number] | typeof optionComponentBases[number];
  items: Array<{ key: typeof saleComponentKeys[number] | typeof optionComponentKeys[number]; label: string | null; won: string }>;
  evidence: EvidencePageRef[];
};

// 확인된 호실·가격 구간의 금액 구성과 공고 '분양가 총액' 교차 확인(Q-54). 비교 결과의 확인 호실에만 붙인다.
export type EvidencePriceBreakdown = {
  room: string;
  salePrice: EvidencePriceComponents | null;
  requiredOptions: EvidencePriceComponents | null;
  subtotalCrosscheck: { kind: 'notice_grand_total'; evidence: EvidencePageRef[] } | null;
};

export type ComparisonEvidenceDetail = {
  contractVersion: 'comparison-evidence-detail/v1';
  analysisId: string;
  runId: string;
  snapshotId: string;
  dataOrigin: 'synthetic' | 'collected';
  noticeLink: string | null;
  documents: EvidenceDocumentDetail[];
  tradeObservations: EvidenceTradeObservation[];
  complexInfo: EvidenceComplexInfo | null;
  priceBreakdowns: EvidencePriceBreakdown[];
};

const officialDocIdPattern = /^applyhome:([0-9]{10}):([0-9]{10}):([0-9]{1,20}):([0-9]{1,20})$/;
const uploadDocIdPattern = new RegExp(`^upload:(${uuidPattern})$`, 'i');
const sha256VersionPattern = /^sha256:([0-9a-f]{13,})$/i;
const hexVersionPattern = /^[0-9a-f]{16,}$/i;
const safeNoticePaths = new Set([
  '/ai/aia/selectAPTLttotPblancDetail.do',
  '/ai/aia/selectAPTRemndrLttotPblancDetailView.do',
]);
const tradeIdentifierAllowlist = [
  'aptNm', 'aptSeq', 'aptDong', 'sggCd', 'sggNm', 'umdCd', 'umdNm',
  'jibun', 'bonbun', 'bubun', 'roadNm', 'roadNmBonbun', 'roadNmBubun',
] as const;

// 앞뒤 공백·제어문자·줄 구분 문자가 없는 1..max 글자(카탈로그 DB 검증과 같은 규칙).
function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.length < 1 || [...value].length > max || value !== value.trim()) return null;
  return /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value) ? null : value;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function hasKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isWonText(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value);
}

function oneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

function nonEmptyText(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function shortenDocumentVersion(version: string): string {
  const sha = version.match(sha256VersionPattern);
  if (sha) return `sha256:${sha[1]!.slice(0, 12)}…`;
  if (hexVersionPattern.test(version)) return `${version.slice(0, 12)}…`;
  if (version.length > 24) return `${version.slice(0, 20)}…`;
  return version;
}

function safeOfficialNoticeLink(link: unknown, dataOrigin: 'synthetic' | 'collected'): string | null {
  if (dataOrigin !== 'collected' || !isRecord(link)) return null;
  if (link.status !== 'reported' || link.kind !== 'notice_page' || typeof link.value !== 'string') return null;
  try {
    const parsed = new URL(link.value);
    if (parsed.origin !== 'https://www.applyhome.co.kr' || !safeNoticePaths.has(parsed.pathname)
      || parsed.username || parsed.password || parsed.hash) return null;
    return parsed.origin + parsed.pathname + parsed.search;
  } catch {
    return null;
  }
}

function officialAttachmentUrl(
  docId: string,
  dataOrigin: 'synthetic' | 'collected',
  source: EvidenceDocumentDetail['source'],
  originCheck: EvidenceDocumentDetail['originCheck'],
  target: Record<string, unknown> | null,
): string | null {
  if (dataOrigin !== 'collected' || source !== 'official' || originCheck !== 'confirmed' || !target) return null;
  const match = docId.match(officialDocIdPattern);
  if (!match) return null;
  const [, houseManageNo, pblancNo, seqNo, sn] = match;
  if (target.houseManageNo !== houseManageNo || target.noticeNo !== pblancNo) return null;
  const params = new URLSearchParams({
    houseManageNo: houseManageNo!,
    pblancNo: pblancNo!,
    atchmnflSeqNo: seqNo!,
    atchmnflSn: sn!,
  });
  return `https://static.applyhome.co.kr/ai/aia/getAtchmnfl.do?${params.toString()}`;
}

function parseUploadDocId(docId: string): string | null {
  const match = docId.match(uploadDocIdPattern);
  return match ? match[1]!.toLowerCase() : null;
}

function collectCitedDocRefs(result: ComparisonSnapshot['result']): Array<{ document: string; version: string }> {
  const refs: Array<{ document: string; version: string }> = [];
  const pushFrom = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (isRecord(item) && typeof item.document === 'string' && item.document
        && typeof item.version === 'string' && item.version) {
        refs.push({ document: item.document, version: item.version });
      }
    }
  };
  if (isRecord(result.target) && isRecord(result.target.supplyArea)) {
    pushFrom(result.target.supplyArea.evidence);
  }
  if (isRecord(result.noticePrice) && Array.isArray(result.noticePrice.confirmedRooms)) {
    for (const room of result.noticePrice.confirmedRooms) {
      if (isRecord(room) && isRecord(room.evidence)) {
        pushFrom(room.evidence.salePrice);
        pushFrom(room.evidence.requiredOptions);
      }
    }
  }
  return refs;
}

export function extractComparisonUploadIds(snapshot: ComparisonSnapshot, resultSnapshot: unknown): string[] {
  const ids = new Set<string>();
  const maybeAdd = (docId: unknown, source?: unknown) => {
    if (typeof docId !== 'string') return;
    if (source !== undefined && source !== 'upload') return;
    const uploadId = parseUploadDocId(docId);
    if (uploadId) ids.add(uploadId);
  };
  if (isRecord(resultSnapshot) && isRecord(resultSnapshot.catalog) && Array.isArray(resultSnapshot.catalog.documents)) {
    for (const doc of resultSnapshot.catalog.documents) {
      if (isRecord(doc)) maybeAdd(doc.id, doc.source);
    }
  }
  for (const ref of collectCitedDocRefs(snapshot.result)) {
    maybeAdd(ref.document);
  }
  return [...ids];
}

function locatorKey(recordId: unknown, source: unknown, page: unknown, position: unknown): string | null {
  if (typeof recordId !== 'string' || !recordId || (source !== 'apt_trade' && source !== 'apt_rights')
    || typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1
    || typeof position !== 'number' || !Number.isSafeInteger(position) || position < 1) {
    return null;
  }
  return `${recordId}\0${source}\0${page}\0${position}`;
}

function collectReferencedTradeLocators(result: ComparisonSnapshot['result']): Set<string> {
  const keys = new Set<string>();
  const addRef = (ref: unknown) => {
    if (!isRecord(ref)) return;
    const key = locatorKey(ref.recordId, ref.source, ref.page, ref.position);
    if (key) keys.add(key);
  };
  for (const group of [result.comparables, result.targetReferences]) {
    for (const candidate of group) {
      if (!isRecord(candidate) || !isRecord(candidate.tradeStats)) continue;
      for (const stat of Object.values(candidate.tradeStats)) {
        if (!isRecord(stat) || !Array.isArray(stat.observations)) continue;
        for (const obs of stat.observations) addRef(obs);
      }
    }
  }
  for (const row of result.exclusions) {
    if (isRecord(row)) addRef(row.reference);
  }
  for (const hold of result.holds) {
    if (!isRecord(hold)) continue;
    addRef(hold.reference);
    if (Array.isArray(hold.references)) {
      for (const ref of hold.references) addRef(ref);
    }
  }
  return keys;
}

function pageRef(value: unknown): EvidencePageRef | null {
  if (!isRecord(value) || typeof value.document !== 'string' || !value.document
    || typeof value.version !== 'string' || !value.version
    || typeof value.page !== 'number' || !Number.isSafeInteger(value.page) || value.page < 1) return null;
  return { document: value.document, version: value.version, page: value.page };
}

const docKey = (document: string, version: string) => `${document}\0${version}`;

// 카탈로그 DB 검증(private.ingestion_v0_complex_info)과 같은 형태만 내보낸다. 어긋나면 표시하지 않는다(null).
function readComplexInfo(raw: unknown, sourceDocs: Set<string>): EvidenceComplexInfo | null {
  if (!isRecord(raw) || !hasKeys(raw, ['status', 'evidence', 'fields', 'schedule', 'inquiry'])) return null;
  const { status, fields, schedule, inquiry } = raw;
  if ((status !== 'confirmed' && status !== 'partial' && status !== 'not_found')
    || !Array.isArray(fields) || !Array.isArray(schedule) || fields.length > 40 || schedule.length > 24) return null;
  if (status === 'not_found') {
    return raw.evidence === null && inquiry === null && fields.length === 0 && schedule.length === 0
      ? { status, evidence: null, fields: [], schedule: [], inquiry: null } : null;
  }
  const evidence = isRecord(raw.evidence) && hasKeys(raw.evidence, ['document', 'version', 'page'])
    ? pageRef(raw.evidence) : null;
  if (!evidence || !sourceDocs.has(docKey(evidence.document, evidence.version))) return null;
  const outFields: EvidenceComplexInfo['fields'] = [];
  for (const entry of fields) {
    if (!isRecord(entry) || !hasKeys(entry, ['key', 'label', 'value']) || !oneOf(complexFieldKeys, entry.key)) return null;
    const label = cleanText(entry.label, 80);
    const value = cleanText(entry.value, 400);
    if (!label || !value) return null;
    outFields.push({ key: entry.key, label, value });
  }
  const outSchedule: EvidenceComplexInfo['schedule'] = [];
  for (const entry of schedule) {
    if (!isRecord(entry) || !hasKeys(entry, ['key', 'label', 'value', 'date']) || !oneOf(complexScheduleKeys, entry.key)
      || (entry.date !== null && !isIsoDate(entry.date))) return null;
    const label = cleanText(entry.label, 80);
    const value = cleanText(entry.value, 400);
    if (!label || !value) return null;
    outSchedule.push({ key: entry.key, label, value, date: entry.date as string | null });
  }
  if (!outFields.length && !outSchedule.length) return null;
  let outInquiry: EvidenceComplexInfo['inquiry'] = null;
  if (inquiry !== null) {
    if (!isRecord(inquiry) || !hasKeys(inquiry, ['label', 'value'])) return null;
    const label = cleanText(inquiry.label, 40);
    const value = cleanText(inquiry.value, 40);
    if (!label || !value) return null;
    outInquiry = { label, value };
  }
  return { status, evidence, fields: outFields, schedule: outSchedule, inquiry: outInquiry };
}

// 확인된 금액의 구성. 비교 결과의 같은 호실 금액과 같고 항목 합계(재공급은 A 구성·A+B)가 맞을 때만 내보낸다.
function readPriceComponents(
  item: 'sale_price' | 'required_options', part: unknown, expectedWon: unknown, acceptedDocs: Set<string>,
): EvidencePriceComponents | null {
  if (!isRecord(part) || part.status !== 'confirmed' || !isWonText(part.won) || part.won !== expectedWon
    || !isRecord(part.components) || !hasKeys(part.components, ['basis', 'items'])) return null;
  const { basis, items } = part.components;
  const sale = item === 'sale_price';
  if (!(sale ? oneOf(saleComponentBases, basis) : oneOf(optionComponentBases, basis))
    || !Array.isArray(items) || items.length < 1 || items.length > 12) return null;
  const out: EvidencePriceComponents['items'] = [];
  const amounts = new Map<string, bigint>();
  let total = 0n;
  for (const entry of items) {
    if (!isRecord(entry) || !isWonText(entry.won)) return null;
    if (sale) {
      if (!hasKeys(entry, ['key', 'won']) || !oneOf(saleComponentKeys, entry.key) || amounts.has(entry.key)) return null;
      out.push({ key: entry.key, label: null, won: entry.won });
    } else {
      const label = cleanText(entry.label, 80);
      if (!hasKeys(entry, ['key', 'label', 'won']) || !oneOf(optionComponentKeys, entry.key) || !label) return null;
      out.push({ key: entry.key, label, won: entry.won });
    }
    amounts.set(String(entry.key), BigInt(entry.won));
    total += BigInt(entry.won);
  }
  const won = BigInt(part.won);
  const get = (key: string) => amounts.get(key) ?? 0n;
  const sumsOk = !sale ? total === won
    : basis === 'resupply_base_plus_resale'
      ? ['land', 'building', 'base_price', 'resale_cost'].every(key => amounts.has(key))
        && get('land') + get('building') + get('vat') === get('base_price') && get('base_price') + get('resale_cost') === won
      : amounts.has('land') && amounts.has('building') && !amounts.has('base_price') && total === won;
  if (!sumsOk) return null;
  const evidence = (Array.isArray(part.evidence) ? part.evidence : []).map(pageRef)
    .filter((ref): ref is EvidencePageRef => !!ref && acceptedDocs.has(docKey(ref.document, ref.version)));
  if (!evidence.length) return null;
  return { won: part.won, basis: basis as EvidencePriceComponents['basis'], items: out, evidence };
}

function readSubtotalCrosscheck(subtotal: unknown, expectedWon: unknown): EvidencePriceBreakdown['subtotalCrosscheck'] {
  if (!isRecord(subtotal) || subtotal.status !== 'confirmed' || subtotal.won !== expectedWon
    || !isRecord(subtotal.crosscheck) || !hasKeys(subtotal.crosscheck, ['kind', 'evidence'])
    || subtotal.crosscheck.kind !== 'notice_grand_total' || !Array.isArray(subtotal.crosscheck.evidence)
    || !Array.isArray(subtotal.documents)) return null;
  const allowed = new Set(subtotal.documents.filter(isRecord)
    .filter(ref => typeof ref.id === 'string' && typeof ref.version === 'string')
    .map(ref => docKey(ref.id as string, ref.version as string)));
  const refs = subtotal.crosscheck.evidence.map(pageRef);
  if (!refs.length || refs.length > 8 || refs.some(ref => !ref || !allowed.has(docKey(ref.document, ref.version)))) return null;
  return { kind: 'notice_grand_total', evidence: refs as EvidencePageRef[] };
}

function readPriceBreakdowns(
  result: ComparisonSnapshot['result'], catalog: Record<string, unknown> | null, acceptedDocs: Set<string>,
): EvidencePriceBreakdown[] {
  const target = isRecord(result.target) ? result.target : null;
  const price = isRecord(result.noticePrice) ? result.noticePrice : null;
  if (!catalog || !target || !price || !Array.isArray(price.confirmedRooms) || !Array.isArray(catalog.rooms)) return [];
  const own = new Map<string, Record<string, unknown> | null>();
  for (const row of catalog.rooms) {
    if (!isRecord(row) || row.modelNo !== target.modelNo || row.houseType !== target.houseType
      || typeof row.room !== 'string') continue;
    own.set(row.room, own.has(row.room) ? null : row);  // 같은 이름의 호실이 둘이면 어느 쪽인지 단정하지 않는다
  }
  const out: EvidencePriceBreakdown[] = [];
  const seen = new Set<string>();
  for (const room of price.confirmedRooms) {
    if (!isRecord(room) || typeof room.room !== 'string' || seen.has(room.room)) continue;
    seen.add(room.room);
    const row = own.get(room.room);
    if (!row || row.status !== 'confirmed') continue;
    const entry: EvidencePriceBreakdown = {
      room: room.room,
      salePrice: readPriceComponents('sale_price', row.salePrice, room.salePriceWon, acceptedDocs),
      requiredOptions: readPriceComponents('required_options', row.requiredOptions, room.requiredOptionsWon, acceptedDocs),
      subtotalCrosscheck: readSubtotalCrosscheck(row.subtotal, room.subtotalWon),
    };
    if (entry.salePrice || entry.requiredOptions || entry.subtotalCrosscheck) out.push(entry);
  }
  return out;
}

export type SnapshotEvidenceRow = {
  id: string;
  analysis_id: string;
  data_origin: string;
  result_snapshot: unknown;
};

export function isSnapshotEvidenceRow(value: unknown): value is SnapshotEvidenceRow {
  return isRecord(value) && typeof value.id === 'string' && typeof value.analysis_id === 'string'
    && typeof value.data_origin === 'string' && Object.hasOwn(value, 'result_snapshot');
}

export type UploadRegistrationRow = {
  id: string;
  status: string;
};

export function buildComparisonEvidenceDetail(
  snapshot: ComparisonSnapshot,
  snapRow: SnapshotEvidenceRow | null,
  uploadRows: UploadRegistrationRow[],
): ComparisonEvidenceDetail | null {
  if (snapRow) {
    if (snapRow.id !== snapshot.snapshotId || snapRow.analysis_id !== snapshot.analysisId
      || snapRow.data_origin !== snapshot.result.dataOrigin) {
      return null;
    }
  }
  const resultSnapshot = snapRow && isRecord(snapRow.result_snapshot) ? snapRow.result_snapshot : null;
  const catalog = resultSnapshot && isRecord(resultSnapshot.catalog) ? resultSnapshot.catalog : null;
  const notice = catalog && isRecord(catalog.notice) ? catalog.notice : null;
  const target = isRecord(snapshot.result.target) ? snapshot.result.target : null;
  const uploadMap = new Map<string, string>();
  for (const row of uploadRows) {
    if (isUuid(row.id) && typeof row.status === 'string') {
      uploadMap.set(row.id.toLowerCase(), row.status);
    }
  }

  const documents: EvidenceDocumentDetail[] = [];
  const seenDocs = new Set<string>();
  const addDocument = (
    id: string,
    version: string,
    source: EvidenceDocumentDetail['source'],
    originCheck: EvidenceDocumentDetail['originCheck'],
    status: EvidenceDocumentDetail['status'],
    reasons: string[],
    houseManageNo: string | null,
    noticeNo: string | null,
    edition: string | null,
  ) => {
    const key = `${id}\0${version}`;
    if (seenDocs.has(key)) return;
    seenDocs.add(key);
    const parsedUploadId = source === 'upload' || (source === 'unknown' && uploadDocIdPattern.test(id))
      ? parseUploadDocId(id)
      : null;
    let uploadId: string | null = null;
    let uploadContentPath: string | null = null;
    let uploadStatus: EvidenceDocumentDetail['uploadStatus'] = null;
    if (parsedUploadId) {
      const regStatus = uploadMap.get(parsedUploadId);
      if (regStatus === 'registered') {
        uploadId = parsedUploadId;
        uploadContentPath = `/api/v1/analyses/${snapshot.analysisId}/uploads/${parsedUploadId}/content`;
        uploadStatus = 'registered';
      } else if (regStatus === 'deleted') {
        uploadStatus = 'deleted';
      } else {
        uploadStatus = 'unavailable';
      }
    }
    documents.push({
      id,
      version,
      versionShort: shortenDocumentVersion(version),
      source,
      originCheck,
      status,
      reasons,
      houseManageNo,
      noticeNo,
      edition,
      officialUrl: officialAttachmentUrl(id, snapshot.result.dataOrigin, source, originCheck, target),
      uploadId,
      uploadContentPath,
      uploadStatus,
    });
  };

  if (catalog && Array.isArray(catalog.documents)) {
    for (const rawDoc of catalog.documents) {
      if (!isRecord(rawDoc)) continue;
      const id = nonEmptyText(rawDoc.id);
      const version = nonEmptyText(rawDoc.version);
      if (!id || !version) continue;
      const source = rawDoc.source === 'official' || rawDoc.source === 'upload' ? rawDoc.source : 'unknown';
      const originCheck = rawDoc.originCheck === 'confirmed' || rawDoc.originCheck === 'unverified'
        || rawDoc.originCheck === 'conflict' ? rawDoc.originCheck : 'unknown';
      const status = rawDoc.status === 'accepted' || rawDoc.status === 'held' || rawDoc.status === 'rejected'
        ? rawDoc.status : 'unknown';
      const reasons = Array.isArray(rawDoc.reasons)
        ? rawDoc.reasons.filter((r): r is string => typeof r === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(r))
        : [];
      addDocument(
        id,
        version,
        source,
        originCheck,
        status,
        reasons,
        nonEmptyText(rawDoc.houseManageNo),
        nonEmptyText(rawDoc.noticeNo),
        nonEmptyText(rawDoc.edition),
      );
    }
  }

  for (const ref of collectCitedDocRefs(snapshot.result)) {
    addDocument(
      ref.document,
      ref.version,
      parseUploadDocId(ref.document) ? 'upload' : 'unknown',
      'unknown',
      'unknown',
      [],
      nonEmptyText(target?.houseManageNo),
      nonEmptyText(target?.noticeNo),
      nonEmptyText(target?.edition),
    );
  }

  const wantedLocators = collectReferencedTradeLocators(snapshot.result);
  const tradeObservations: EvidenceTradeObservation[] = [];
  const seenObs = new Set<string>();
  if (resultSnapshot && Array.isArray(resultSnapshot.tradeBatches) && wantedLocators.size > 0) {
    for (const batch of resultSnapshot.tradeBatches) {
      if (!isRecord(batch) || !isRecord(batch.record) || !Array.isArray(batch.trades)) continue;
      const recordId = batch.record.recordId;
      const source = batch.record.source;
      if (typeof recordId !== 'string' || (source !== 'apt_trade' && source !== 'apt_rights')) continue;
      for (const row of batch.trades) {
        if (!isRecord(row) || !isRecord(row.provenance)) continue;
        const page = row.provenance.page;
        const position = row.provenance.position;
        const key = locatorKey(recordId, source, page, position);
        if (!key || !wantedLocators.has(key) || seenObs.has(key)) continue;
        seenObs.add(key);
        const tradeKind = row.tradeKind === 'sale' || row.tradeKind === 'presale_right'
          || row.tradeKind === 'occupancy_right' ? row.tradeKind : null;
        const contractObj = isRecord(row.contractDate) ? row.contractDate : null;
        const contractDate = contractObj?.status === 'parsed' && typeof contractObj.date === 'string'
          ? contractObj.date : null;
        const amountObj = isRecord(row.amount) ? row.amount : null;
        const amountWon = amountObj?.status === 'parsed' && typeof amountObj.won === 'string'
          ? amountObj.won : null;
        const areaObj = isRecord(row.exclusiveArea) ? row.exclusiveArea : null;
        const exclusiveAreaM2 = areaObj?.status === 'parsed' && typeof areaObj.m2 === 'string'
          ? areaObj.m2 : null;
        const attrs = isRecord(row.attributes) ? row.attributes : null;
        const cancelObj = isRecord(row.cancellation) ? row.cancellation : null;
        const cancellationStatus = cancelObj?.status === 'cancelled' || cancelObj?.status === 'not_marked'
          || cancelObj?.status === 'unverified' ? cancelObj.status : null;
        const cdealDay = cancelObj && isRecord(cancelObj.cdealDay) ? cancelObj.cdealDay : null;
        const cancellationDate = cdealDay?.state === 'date' ? nonEmptyText(cdealDay.value) : null;
        const identifiers: Record<string, string> = {};
        if (isRecord(row.identifiers)) {
          for (const field of tradeIdentifierAllowlist) {
            const val = nonEmptyText(row.identifiers[field]);
            if (val !== null) identifiers[field] = val;
          }
        }
        tradeObservations.push({
          recordId,
          source,
          page: page as number,
          position: position as number,
          tradeKind,
          contractDate,
          amountWon,
          exclusiveAreaM2,
          floor: nonEmptyText(attrs?.floor),
          buildYear: nonEmptyText(attrs?.buildYear),
          dealingGbn: nonEmptyText(attrs?.dealingGbn),
          cancellationStatus,
          cancellationDate,
          identifiers,
        });
      }
    }
  }

  // 단지 주요정보·금액 구성은 같은 공고·회차에서 출처를 확인한 공식·업로드 판본의 값만 내보낸다(Q-48·Q-54).
  const catalogTarget = catalog && isRecord(catalog.target) ? catalog.target : null;
  const sourceDocs = new Set<string>();
  const acceptedDocs = new Set<string>();
  if (catalog && catalogTarget && Array.isArray(catalog.documents)) {
    for (const doc of catalog.documents) {
      if (!isRecord(doc) || typeof doc.id !== 'string' || typeof doc.version !== 'string'
        || (doc.source !== 'official' && doc.source !== 'upload') || doc.originCheck !== 'confirmed'
        || doc.houseManageNo !== catalogTarget.houseManageNo || doc.noticeNo !== catalogTarget.noticeNo
        || doc.edition !== catalogTarget.edition || doc.status === 'rejected') continue;
      sourceDocs.add(docKey(doc.id, doc.version));
      if (doc.status === 'accepted') acceptedDocs.add(docKey(doc.id, doc.version));
    }
  }

  return {
    contractVersion: 'comparison-evidence-detail/v1',
    analysisId: snapshot.analysisId,
    runId: snapshot.runId,
    snapshotId: snapshot.snapshotId,
    dataOrigin: snapshot.result.dataOrigin,
    noticeLink: safeOfficialNoticeLink(notice?.link, snapshot.result.dataOrigin),
    documents,
    tradeObservations,
    complexInfo: catalog && 'complexInfo' in catalog ? readComplexInfo(catalog.complexInfo, sourceDocs) : null,
    priceBreakdowns: readPriceBreakdowns(snapshot.result, catalog, acceptedDocs),
  };
}

function parseInput(value: unknown, allowSupplement = false): AnalysisRunInput | null {
  if (!isRecord(value)) return null;
  if (allowSupplement && value.kind === 'upload_supplement') {
    return parseUploadSupplementInput(value);
  }
  if (value.kind === 'notice') {
    const { noticeSource, houseManageNo, noticeNo, edition, modelNo } = value;
    if (Object.keys(value).length !== 6 || (noticeSource !== 'applyhome_apt' && noticeSource !== 'applyhome_remainder')
      || typeof houseManageNo !== 'string' || !/^[0-9]{10}$/.test(houseManageNo)
      || typeof noticeNo !== 'string' || !/^[0-9]{10}$/.test(noticeNo)
      || typeof edition !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(edition)
      || typeof modelNo !== 'string' || !/^[0-9]{1,20}$/.test(modelNo)) return null;
    return { kind: 'notice', noticeSource, houseManageNo, noticeNo, edition, modelNo };
  }
  if (Object.keys(value).length !== 2) return null;
  if (value.kind === 'synthetic' && value.fixture === 'ingestion-v0') {
    return { kind: value.kind, fixture: value.fixture };
  }
  if (value.kind === 'snapshot' && isUuid(value.snapshotId)) {
    return { kind: value.kind, snapshotId: value.snapshotId.toLowerCase() };
  }
  return null;
}

export async function readAnalysisRunOperation(
  request: Request, analysisId: string, runId: string | undefined, cancel: boolean,
): Promise<AnalysisRunOperation> {
  if (!isUuid(analysisId)) throw new ApiError('invalid_run_input');
  const analysis = { analysisId: analysisId.toLowerCase() };
  if (runId !== undefined) {
    if (!isUuid(runId) || (cancel && await readBody(request, 0, 'invalid_run_input') === null)) {
      throw new ApiError('invalid_run_input');
    }
    return { ...analysis, action: cancel ? 'cancel' : 'get', runId: runId.toLowerCase() };
  }

  const key = request.headers.get('idempotency-key');
  if (!isUuid(key)) throw new ApiError('invalid_run_input');
  const body = await readJsonRequest(request, 'invalid_run_input');
  const input = isRecord(body) && Object.keys(body).length === 1 ? parseInput(body.input, false) : null;
  if (!input || input.kind === 'upload_supplement') throw new ApiError('invalid_run_input');
  return { ...analysis, action: 'enqueue', idempotencyKey: key.toLowerCase(), input };
}

function isRunStatus(value: unknown): value is RunStatus {
  return runStatuses.some(status => status === value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isRunFailure(code: unknown, input: AnalysisRunInput): code is RunFailureCode {
  return code === 'run_internal_error' || code === 'run_deadline_exceeded'
    || ((input.kind === 'notice' || input.kind === 'upload_supplement') && noticeFailureCodes.some(known => known === code))
    || (input.kind === 'upload_supplement' && code === 'upload_unavailable');
}

export function parseAnalysisRun(value: unknown): AnalysisRun | null {
  if (!isRecord(value)) return null;
  const { runId, analysisId, status, attempt, submittedAt, finishedAt, snapshotId, errorCode } = value;
  const input = parseInput(value.input, true);
  if (!isUuid(runId) || !isUuid(analysisId) || !isRunStatus(status) || !input
    || typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 0
    || !isTimestamp(submittedAt) || (finishedAt !== null && !isTimestamp(finishedAt))
    || (snapshotId !== null && !isUuid(snapshotId))
    || (errorCode !== null && !isRunFailure(errorCode, input))) {
    return null;
  }
  const terminal = status === 'finished' || status === 'failed' || status === 'cancelled';
  if ((finishedAt !== null) !== terminal
    || (snapshotId !== null) !== (status === 'finished')
    || (errorCode !== null) !== (status === 'failed')
    || (status === 'finished' && input.kind === 'snapshot' && snapshotId !== input.snapshotId)) {
    return null;
  }
  let selection: AnalysisRunSelection | undefined;
  if (value.selection !== undefined) {
    if (!isRecord(value.selection)) return null;
    const { title, modelNo, houseType, regionName, addressRegion } = value.selection;
    if ((title !== null && typeof title !== 'string')
      || (modelNo !== null && typeof modelNo !== 'string')
      || (houseType !== null && typeof houseType !== 'string')
      || (regionName !== null && typeof regionName !== 'string')
      || (addressRegion !== null && typeof addressRegion !== 'string')) return null;
    selection = { title, modelNo, houseType, regionName, addressRegion };
  }
  // 공개 응답에는 DB가 추가로 반환한 작업자 필드가 포함되지 않는다.
  return { runId, analysisId, status, attempt, submittedAt, finishedAt, input, snapshotId, errorCode,
    ...(selection ? { selection } : {}) };
}
