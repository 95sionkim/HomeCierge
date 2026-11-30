// 비교 화면과 저장 보고서는 같은 근거와 원 단위 금액을 표시한다.
// 짝수 건의 중위값은 0.5원까지 보존한다. 표와 차트는 같은 원 단위 값을 읽는다.
export function halfWon(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,19})(\.5)?$/.test(value)) return null;
  return BigInt(value.split('.')[0]) * 2n + (value.endsWith('.5') ? 1n : 0n);
}

export function won(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,20})(\.5)?$/.test(value)) return '—';
  const integer = BigInt(value.split('.')[0]),
    fraction = value.endsWith('.5');
  const parts = [];
  const hundredMillion = integer / 100000000n;
  const tenThousand = (integer % 100000000n) / 10000n;
  const units = integer % 10000n;
  if (hundredMillion) parts.push(hundredMillion.toLocaleString('ko-KR') + '억');
  if (tenThousand) parts.push(tenThousand.toLocaleString('ko-KR') + '만');
  if (units || fraction || !parts.length) parts.push(units.toLocaleString('ko-KR') + (fraction ? '.5' : ''));
  return parts.join(' ') + (units || fraction || (!hundredMillion && !tenThousand) ? '원' : ' 원');
}

export function noticeRange(price) {
  if (price?.status !== 'confirmed' || price.basis !== 'sale_price_plus_required_options' ||
      !['selected_room', 'confirmed_rooms'].includes(price.scope)) return null;
  const min = price.scope === 'selected_room' ? price.won : price.minWon;
  const max = price.scope === 'selected_room' ? price.won : price.maxWon;
  if (halfWon(min) === null || halfWon(max) === null || halfWon(min) > halfWon(max)) return null;
  return { min, max };
}

export function heldNoticeRooms(price) {
  const rooms = price?.heldRooms ?? [];
  return price?.scope === 'selected_room' ? rooms.filter(room => room.room === price.room) : rooms;
}

export function confirmedNoticePrice(price) {
  return Boolean(noticeRange(price) && !heldNoticeRooms(price).length);
}

const marketSubjects = new Set(['collection', 'trade', 'trade_kind', 'trade_evidence', 'region', 'ranking', 'period']);

function marketHold(hold) {
  return marketSubjects.has(hold?.subject) ||
    ['trade_region_membership_unverified', 'straight_line_distance_unverified'].includes(hold?.reasonCode);
}

export function hasMarketHolds(data) {
  return data?.completeness !== 'complete' && Boolean(data?.holds?.some(marketHold));
}

export function marketOnlyHolds(data) {
  return hasMarketHolds(data) && confirmedNoticePrice(data.noticePrice) && data.holds.every(marketHold);
}

export function distanceBasisLabel(distance) {
  if (distance?.status !== 'confirmed') return '';
  const targetParcel = distance?.targetAddressBasis === 'parcel_address';
  const candidateParcel = distance?.candidateAddressBasis === 'parcel_address';
  if (targetParcel && candidateParcel) return '공고·비교 단지 지번 기준 직선거리';
  if (targetParcel) return '공고 지번 기준 직선거리';
  return candidateParcel ? '비교 단지 지번 기준 직선거리' : '';
}

export function priceLabel(range) {
  if (!range) return '—';
  return range.min === range.max ? won(range.min) : won(range.min) + ' – ' + won(range.max);
}

export function tradeRange(stat) {
  if (!['confirmed', 'provisional'].includes(stat?.status) || !Number.isSafeInteger(stat.count) || stat.count < 1) return null;
  const values = [stat.minWon, stat.medianWon, stat.maxWon].map(halfWon);
  if (values.some(v => v === null) || values[0] > values[1] || values[1] > values[2]) return null;
  return { min: stat.minWon, mid: stat.medianWon, max: stat.maxWon };
}

export function reasonText(code) {
  const labels = {
    notice_source_ambiguous: '공고 출처를 한 곳으로 식별할 수 없습니다.',
    notice_metadata_conflict: '공고 식별 정보가 출처마다 다릅니다.',
    region_unverified: '공식 소재지를 확인할 수 없습니다.',
    kind_unverified: '공고 유형을 확인할 수 없습니다.',
    edition_unverified: '공고 회차를 확인할 수 없습니다.',
    house_type_unverified: '주택형 표기를 확인할 수 없습니다.',
    model_unverified: '공식 주택형 자료를 확인할 수 없습니다.',
    target_area_class_unverified: '선택한 주택형의 평형(전용면적 정수부) 근거를 확인할 수 없습니다.',
    target_supply_area_unverified: '선택한 주택형의 공급면적 근거가 부족합니다.',
    comparison_evidence_unverified: '주변 거래를 단지와 주택형에 연결하는 근거가 부족합니다.',
    no_confirmed_room_subtotal: '분양가와 필수 옵션을 함께 확인한 호실이 없습니다.',
    notice_room_price_unverified: '선택한 호실의 가격 근거가 부족합니다.',
    required_options_unverified: '필수 옵션 금액을 확인할 수 없습니다.',
    subtotal_documents_differ: '분양가와 옵션이 서로 다른 문서 판본에서 확인됐습니다.',
    notice_identity_unverified: '동일 공고와 회차를 확인할 수 없습니다.',
    target_identity_unverified: '선택한 공고와 수집본의 대응을 확인할 수 없습니다.',
    target_complex_identity_unverified: '대상 공고와 단지의 연결을 확인할 수 없습니다.',
    contract_period_unverified: '계약 기간의 시작일을 확인해야 합니다.',
    trade_supply_area_unverified: '거래 당시 주택형의 공급면적 근거가 필요합니다.',
    trade_supply_area_conflict: '같은 단지의 같은 전용면적에 서로 다른 공급면적이 보고되어 보류했습니다.',
    trade_link_unverified: '거래가 어느 단지·주택형인지 확인할 근거가 부족합니다.',
    trade_link_conflict: '거래의 단지 식별자가 서로 충돌해 연결을 보류했습니다.',
    closest_supply_area_tie: '동일하게 가까운 공급면적 후보가 있습니다.',
    housing_type_unverified: '공고와 주택형의 연결을 확인할 수 없습니다.',
    housing_type_conflict: '출처 사이에 주택형 표기가 서로 다릅니다.',
    collection_request_regions_unverified: '수집한 지역의 범위를 확인해야 합니다.',
    collection_incomplete: '일부 수집 자료가 도착하지 않았습니다.',
    collection_not_replayed: '해당 지역·계약월의 수집 기록이 없습니다.',
    priority_region_unverified: '우선 지역의 법정동·읍·면을 확인할 수 없습니다.',
    expansion_region_unverified: '확대할 구 또는 시·군의 소속을 확인할 수 없습니다.',
    trade_region_membership_unverified: '거래가 어느 법정동·읍·면에 속하는지 확인해야 합니다.',
    trade_complex_identity_unverified: '거래와 단지를 연결하는 근거가 부족합니다.',
    trade_complex_identity_conflict: '같은 주소·지번에 서로 다른 단지가 연결되어 보류했습니다.',
    trade_exclusive_area_binding_unverified: '거래의 전용면적과 주택형의 대응을 확인해야 합니다.',
    trade_amount_unverified: '거래의 신고금액을 확인해야 합니다.',
    trade_validity_unverified: '거래의 유효 여부를 확인해야 합니다.',
    trade_kinds_unverified: '수집된 거래의 유형을 확인해야 합니다.',
    straight_line_distance_unverified: '단지 좌표가 확인되지 않아 거리 순위를 정할 수 없습니다.',
    straight_line_coordinate_conflict: '출처마다 단지 좌표가 달라 거리 순위를 정할 수 없습니다.',
    straight_line_distance_tie: '직선거리가 같아 단지 순위를 정할 수 없습니다.',
    room_model_conflict: '같은 호실이 서로 다른 주택형에 연결되어 있습니다.',
    house_type_mismatch: '공고문과 API의 주택형 표기가 일치하지 않습니다.',
    sale_price_unverified: '호실의 분양가를 확인할 수 없습니다.',
    // 충돌 상태 자체는 원인을 말하지 않는다. 원인(구성 합계·납부 합계·판본 관계 등)은 뒤따르는 사유 코드가 말한다.
    required_options_conflict: '필수 옵션 금액의 근거가 서로 맞지 않아 보류했습니다.',
    sale_price_conflict: '분양가 근거가 서로 맞지 않아 보류했습니다.',
    source_value_conflict: '같은 항목을 읽은 기록끼리 값이 달라 보류했습니다.',
    sale_price_component_mismatch: '공급금액표의 구성 금액(대지비·건축비 등)을 더한 값이 표의 합계와 맞지 않아 분양가를 보류했습니다.',
    sale_price_payment_mismatch: '공급금액표의 계약금·중도금·잔금을 더한 값이 분양가와 맞지 않아 보류했습니다.',
    sale_price_uncrosschecked: '분양가를 구성 금액이나 납부 금액의 합계로 검산할 수 없어 보류했습니다.',
    sale_price_unreadable: '공급금액표에서 분양가 칸을 읽지 못했습니다.',
    sale_price_exceeds_api_top_amount: '공고문의 분양가가 청약홈 주택형 최고금액보다 커서 보류했습니다.',
    notice_grand_total_mismatch: "공고의 '분양가 총액'이 분양가와 필수 옵션을 더한 값과 달라 두 금액을 보류했습니다.",
    price_row_not_per_room: '가격표가 호실별로 나뉘어 있지 않아 호실 가격을 정할 수 없습니다.',
    price_rows_not_per_room: '가격표가 호실별로 나뉘어 있지 않아 호실 가격을 정할 수 없습니다.',
    room_type_column_missing: '가격표에 주택형 열이 없어 어느 주택형의 가격인지 확인할 수 없습니다.',
    room_count_mismatch: '가격표에서 읽은 호실 수가 공급 세대수와 맞지 않아 보류했습니다.',
    amount_unit_unverified: '가격표의 금액 단위(원·천원·만원)를 확인할 수 없습니다.',
    amount_unit_ambiguous: '가격표에 서로 다른 금액 단위가 함께 적혀 있어 보류했습니다.',
    price_table_continuation_unverified: '다음 쪽으로 이어진 가격표의 연결을 확인할 수 없습니다.',
    table_scan_incomplete: '공고문 일부 쪽의 표를 끝까지 읽지 못했습니다.',
    options_table_not_found: '공고문에서 이 호실의 옵션표나 옵션 포함 여부를 알리는 문구를 찾지 못했습니다.',
    option_requirement_unverified: '옵션이 필수인지 선택인지 공고 문구로 확정할 수 없습니다.',
    option_room_in_multiple_tables: '같은 호실이 여러 옵션표에 있어 적용할 옵션 금액을 정할 수 없습니다.',
    room_not_in_options_table: '옵션표에서 이 호실을 찾지 못했습니다.',
    option_item_duplicated: '옵션표에 같은 품목이 두 번 적혀 있어 보류했습니다.',
    option_table_continuation_unverified: '다음 쪽으로 이어진 옵션표의 연결을 확인할 수 없습니다.',
    required_options_uncrosschecked: '필수 옵션 금액을 합계나 납부 금액으로 검산할 수 없습니다.',
    option_payment_mismatch: '옵션 품목 금액을 더한 값이 옵션표의 합계와 맞지 않습니다.',
    option_amount_missing: '옵션표에서 금액을 읽지 못한 유상 품목이 있습니다.',
    option_charge_unverified: '옵션표 품목이 유상인지 무상인지 확인할 수 없습니다.',
    option_room_type_mismatch: '옵션표의 주택형이 가격표의 주택형과 다릅니다.',
    free_option_with_amount: '무상으로 표시된 옵션에 금액이 적혀 있어 보류했습니다.',
    payment_amount_mismatch: '납부 금액을 더한 값이 총액과 맞지 않습니다.',
    payment_amount_missing: '납부 금액 중 읽지 못한 칸이 있습니다.',
    room_subtotal_unverified: '같은 판본에서 호실의 분양가와 필수 옵션을 함께 확인해야 합니다.',
    document_origin_unverified: '금액 근거로 쓰인 문서의 출처를 확인해야 합니다.',
    document_origin_conflict: '금액 근거로 쓰인 문서의 출처가 서로 일치하지 않습니다.',
    notice_selection_unverified: '공고와 선택 주택형이 일치하는지 현재 자료로 확인할 수 없습니다.',
    notice_feed_unavailable: '공고 또는 주택형 자료를 수집할 수 없습니다.',
    notice_source_restricted: '해당 출처의 이용 조건을 확인 중입니다.',
    notice_capture_limit: '이번 수집의 시간 또는 조회 횟수 한도에 도달했습니다.',
    upload_unavailable: '등록된 업로드 PDF를 확인할 수 없습니다. 파일을 다시 올려 점검을 요청하세요.',
    official_document_missing: '공식 모집공고문 PDF를 확보하지 못했습니다.',
    payment_schedule_missing: '납부 일정을 확인할 수 있는 공고문 근거가 없습니다.',
    detail_url_missing: '공식 공고 상세 주소를 확인할 수 없습니다.',
    detail_url_not_allowed: '허용된 공식 출처의 공고 상세 주소가 아닙니다.',
    detail_not_found: '공식 공고 상세 페이지를 찾지 못했습니다.',
    access_restricted: '공식 출처 접근이 제한되어 자동 확보를 보류했습니다.',
    upstream_unavailable: '공식 공고 서버 응답이 일시적으로 불안정합니다.',
    timeout: '공식 공고문 응답 시간이 초과되었습니다.',
    connection: '공식 공고 서버에 연결하지 못했습니다.',
    tls: '공식 공고 서버의 보안 연결을 확인할 수 없습니다.',
    deadline_exceeded: '공고문 확보 제한 시간이 초과되었습니다.',
    attachment_not_found: '공식 공고 페이지에서 모집공고문 첨부를 찾지 못했습니다.',
    attachment_url_not_supported: '자동 내려받기를 지원하지 않는 첨부 형식입니다.',
    attachment_link_without_url: '직접 내려받을 수 있는 공식 첨부 주소가 없습니다.',
    attachment_identity_unverified: '공고 번호가 확인되지 않는 첨부 링크입니다.',
    attachment_type_not_pdf: '공식 첨부가 PDF 형식이 아닙니다.',
    attachment_length_mismatch: '공식 첨부의 크기가 일치하지 않아 보류했습니다.',
    too_large: '공식 첨부 파일이 크기 한도(50MiB)를 초과했습니다.',
    not_pdf: '내려받은 파일이 유효한 PDF 형식이 아닙니다.',
    pdf_truncated: '내려받은 PDF가 손상되었거나 불완전합니다.',
    correction_document_missing: '정정공고문을 확보하지 못해 원본 단독 반영을 보류했습니다.',
    original_document_missing: '최초 모집공고문을 확보하지 못했습니다.',
    correction_scope_unverified: '원본과 정정공고문의 적용 범위를 확정할 수 없어 보류했습니다.',
    multiple_notice_documents: '모집공고문이 여러 개여서 단독 반영을 보류했습니다.',
    multiple_correction_documents: '정정공고문이 여러 개여서 단독 반영을 보류했습니다.',
    attachment_role_unclassified: '첨부 문서의 역할을 구분할 수 없어 보류했습니다.',
    attachment_set_unverified: '현재 공식 첨부 목록을 확인할 수 없어 업로드 단독 반영을 보류했습니다.',
    upload_origin_unverified: '업로드한 PDF가 서버의 공식 공고 기록과 일치하는지 확인할 수 없어 반영을 보류했습니다.',
    upload_matches_other_notice: '업로드한 PDF가 다른 공고 또는 다른 회차의 공식 문서와 일치해 반영을 거부했습니다.',
    upload_differs_from_official: '업로드한 PDF가 현재 공식 첨부와 달라 반영을 보류했습니다.',
    upload_not_in_current_attachments: '업로드한 PDF가 현재 공고의 첨부 목록에 없어 반영을 보류했습니다.',
    upload_version_differs_from_current: '업로드한 PDF가 현재 공식 판본과 달라 반영을 보류했습니다.',
    upload_duplicates_official: '업로드한 PDF가 공식 공고 첨부와 동일한 판본이어서 공식 판본을 그대로 사용했습니다.',
    superseded_by_full_replacement: '전량 대체 정정공고문이 확인되어 이전 원본은 참고로만 남겼습니다.',
    upload_not_pdf: '업로드한 파일이 유효한 PDF 형식이 아닙니다.',
    upload_too_large: '업로드한 파일이 크기 한도(50MiB)를 초과했습니다.',
    upload_read_failed: '업로드한 PDF를 읽지 못했습니다.',
    document_inspection_failed: 'PDF 본문을 판독하지 못해 해당 값을 보류했습니다.',
    no_checked_document_fields: 'PDF에서 확인된 면적·가격·납부 일정 항목이 없습니다.',
    pdf_notice_mismatch: 'PDF 본문의 공고·회차 정보가 선택한 공고와 일치하지 않습니다.',
    run_internal_error: '분석을 마치지 못했습니다. 공고를 다시 선택해 시작하세요.',
    run_deadline_exceeded: '분석 시간이 지나 종료됐습니다. 공고를 다시 선택해 시작하세요.',
    area_tolerance_invalid: '공급면적 허용 범위는 0% 초과 5% 이하의 양수(소수 4자리 이하)여야 합니다.',
    area_change_confirmation_required: '공급면적 허용 범위 변경은 사용자 확인이 필요합니다.',
    replacement_target_required: '교체할 기존 비교 단지를 지정해야 합니다.',
    replacement_candidate_ineligible: '선택한 단지가 현재 비교 기준을 통과하지 못해 교체하지 않았습니다.',
    replacement_request_conflict: '중복되거나 충돌하는 단지 교체 요청을 보류했습니다.',
    band_household_count_mismatch: '가격 구간의 해당세대수 합이 공급세대수와 일치하지 않아 보류했습니다.',
    band_floor_overlap: '같은 동·호 라인의 층 구간이 겹쳐 가격을 보류했습니다.',
    band_location_unreadable: '동·호 라인 표기를 확인할 수 없어 가격을 보류했습니다.',
    band_floor_unreadable: '층 구간 표기를 확인할 수 없어 가격을 보류했습니다.',
    band_households_unreadable: '구간의 해당세대수를 확인할 수 없어 보류했습니다.',
    room_unit_conflict: '같은 가격 단위의 범위 정보가 서로 달라 보류했습니다.',
    in_pdf_correction_unverified: '공고문 본문에 정정 내용이 포함되어 있고 전량 대체가 명시되지 않아 정정 대상 항목을 보류했습니다.',
    official_document_hash_changed: '같은 공고·회차의 공식 첨부 판본이 변경되어 이전 판본과 대조가 필요합니다.',
    prior_official_revision_unavailable: '이전 공식 판본 원문을 확보할 수 없어 두 판본을 대조해야 합니다.',
    correction_relation_unverified: '같은 회차의 여러 판본 사이 적용 관계가 확정되지 않아 충돌 항목을 보류했습니다.',
  };
  return typeof code === 'string' && Object.hasOwn(labels, code) ? labels[code] : null;
}

// 가격 보류 사유를 화면 문구로 바꾼다. 'sale_price_conflict'처럼 상태만 말하는 코드 뒤에 원인 코드가 이어지면
// (카탈로그는 상태 코드 다음에 원문 점검 사유를 붙인다) 상태 문구는 빼고 실제 원인을 말한다.
const PRICE_STATE_REASONS = new Set([
  'sale_price_conflict', 'sale_price_unverified', 'required_options_conflict', 'required_options_unverified',
]);
export function priceHoldReasonTexts(codes) {
  const list = Array.isArray(codes) ? codes.filter((code) => typeof code === 'string') : [];
  const explained = new Set();
  let state = null;
  for (const code of list) {
    if (PRICE_STATE_REASONS.has(code)) state = code;
    else if (state && reasonText(code)) explained.add(state);
  }
  return [...new Set(list.filter((code) => !explained.has(code)).map(reasonText).filter(Boolean))];
}

export function priceUnitNoun(price) {
  if (price?.unit?.kind === 'band') return '가격 구간';
  if (price?.unit?.kind === 'room') return '호실';
  const items = [...(price?.confirmedRooms ?? []), ...(price?.heldRooms ?? [])];
  if (items.length && items.every(item => item?.unit?.kind === 'band')) return '가격 구간';
  return '호실';
}

const HOUSE_TYPE_AREA_RE =
  /^\s*0*([1-9][0-9]*(?:\.[0-9]+)?|0\.[0-9]*[1-9][0-9]*)\s*(?:[A-Za-z][A-Za-z0-9_-]*|\([A-Za-z0-9_-]+\))?\s*$/;

// Q-52: 평형은 주거전용면적의 정수부(소수점 버림)다. 84.9800 -> 84, 102.7700 -> 102, 59.9926 -> 59.
export function exclusiveAreaClass(value) {
  if (typeof value !== 'string' || value.length > 64) return null;
  const match = value.match(HOUSE_TYPE_AREA_RE);
  if (!match || match[1].length > 24) return null;
  const whole = Number(match[1].split('.')[0]);
  return Number.isSafeInteger(whole) && whole >= 1 ? whole : null;
}

// Q-53: 주택형 표기(바깥 공백 무시)의 주거전용면적 문자열. '059.9314B' -> '59.9314'. 평형을 정할 수 없으면 null.
export function exclusiveAreaM2(value) {
  if (exclusiveAreaClass(value) === null) return null;
  return value.match(HOUSE_TYPE_AREA_RE)[1];
}

export function areaClassLabel(areaClass) {
  return Number.isSafeInteger(areaClass) && areaClass >= 1 ? `${areaClass}㎡형` : '평형 미확인';
}

export function groupModelsByAreaClass(models) {
  const groups = new Map();
  (models ?? []).forEach((model, index) => {
    const areaClass = exclusiveAreaClass(model?.houseType);
    const key = areaClass !== null ? String(areaClass) : 'unknown';
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        areaClass,
        label: areaClass !== null ? `${areaClass}㎡형` : '평형 미확인',
        models: [],
      });
    }
    groups.get(key).models.push({ model, index });
  });
  return [...groups.values()].sort((a, b) => {
    if (a.areaClass === null && b.areaClass === null) return 0;
    if (a.areaClass === null) return 1;
    if (b.areaClass === null) return -1;
    return a.areaClass - b.areaClass;
  });
}

export function comparisonAreaCriterion(data) {
  const area = data?.conditions?.area;
  if (area?.basis === 'exclusive_area_class' && Number.isSafeInteger(area.class) && area.class >= 1) {
    const short = `${area.class}㎡형`;
    const full = `${area.class}㎡형(전용면적 정수부)`;
    return {
      basis: 'exclusive_area_class',
      areaClass: area.class,
      short,
      full,
      banner: `비교 기준: ${full}`,
    };
  }
  if (area?.basis === 'supply') {
    const tol = typeof area.tolerancePercent === 'string' && /^\d+(?:\.\d+)?$/.test(area.tolerancePercent)
      ? `±${area.tolerancePercent}%`
      : null;
    const short = tol ? `공급면적 ${tol}` : '공급면적 기준';
    return {
      basis: 'supply',
      areaClass: null,
      tolerancePercent: area.tolerancePercent ?? null,
      minM2: area.minM2 ?? null,
      maxM2: area.maxM2 ?? null,
      short,
      full: short,
      banner: `비교 기준: ${short}`,
    };
  }
  const targetClass = Number.isSafeInteger(data?.target?.areaClass) && data.target.areaClass >= 1
    ? data.target.areaClass
    : exclusiveAreaClass(data?.target?.houseType);
  if (targetClass !== null) {
    const short = `${targetClass}㎡형`;
    const full = `${targetClass}㎡형(전용면적 정수부)`;
    return {
      basis: 'exclusive_area_class',
      areaClass: targetClass,
      short,
      full,
      banner: `비교 기준: ${full}`,
    };
  }
  return {
    basis: 'unknown',
    areaClass: null,
    short: '기준 미확인',
    full: '기준 미확인',
    banner: '비교 기준: 미확인',
  };
}
