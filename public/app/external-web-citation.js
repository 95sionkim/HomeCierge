// API와 화면에서 같은 공개 웹 링크 규칙을 적용한다.
const httpsAuthority = /^https:\/\/([a-z0-9.-]+)(?::443)?(?=[/?#]|$)/i;
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const dnsSuffix = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,58}[a-z0-9])$/i;
const reservedSuffix = /^(?:local|localhost|localdomain|internal|lan|home|corp|onion|arpa|test|invalid|example)$/i;
const restrictedNewsHost = /(?:^|\.)(?:(?:news|newsstand|entertain|sports)\.naver\.com|naver\.me)$/i;
const unsafeUrlCharacters = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029\\]/u;
const nonPublicTitle = /\p{Cc}|\p{Cs}|:\/\/|\/\/[a-z0-9]|www\.|https?:|ftp:|file:|javascript:|data:|blob:|mailto:|tel:|analysis-uploads|upload[:/]|@/iu;

export function isExternalWebUrl(value) {
  if (typeof value !== 'string' || [...value].length > 2048 ||
      /[\s<>"]/u.test(value) || unsafeUrlCharacters.test(value)) return false;
  const host = httpsAuthority.exec(value)?.[1];
  if (!host || host.length > 253 || restrictedNewsHost.test(host)) return false;
  const labels = host.split('.');
  const suffix = labels.at(-1);
  if (labels.length < 2 || !dnsSuffix.test(suffix) || reservedSuffix.test(suffix) ||
      !labels.every(label => dnsLabel.test(label))) return false;
  try {
    if (unsafeUrlCharacters.test(decodeURIComponent(value))) return false;
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === host.toLowerCase() &&
      !url.username && !url.password && !url.port;
  } catch {
    return false;
  }
}

export function isExternalWebTitle(value) {
  return typeof value === 'string' && value.length > 0 && value === value.trim() &&
    value.length <= 120 && !nonPublicTitle.test(value);
}
