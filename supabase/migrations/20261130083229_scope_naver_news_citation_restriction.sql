-- 네이버 뉴스 전용 서비스와 단축 링크를 제외하고, 공공기관의 블로그 등 공개 문서를 인용할 수 있다.
create or replace function private.valid_agent_external_url(p_url text)
returns boolean language plpgsql immutable strict set search_path = '' as $$
declare
  host text;
  escaped text;
  decoded text;
  -- Unicode 제어·형식 문자와 줄 구분자. DB의 UTF-8 텍스트는 고립 surrogate를 허용하지 않는다.
  control_pattern constant text := '[\u0001-\u001f\u007f-\u009f\u00ad\u0600-\u0605\u061c\u06dd\u070f'
    || '\u0890-\u0891\u08e2\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb'
    || '\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0001\U000e0020-\U000e007f]';
begin
  if char_length(p_url) not between 1 and 2048
    or p_url ~ control_pattern
    or p_url ~ '[[:space:]<>"\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]'
    or strpos(p_url, chr(92)) > 0
    or p_url ~ '%(?![0-9a-fA-F]{2})' then
    return false;
  end if;
  -- 다단 ASCII DNS 호스트와 기본 HTTPS 포트만 허용한다. 국제화 도메인은 punycode로 받는다.
  host := lower((regexp_match(p_url collate "C", '\Ahttps://([a-z0-9.-]+)(?::443)?(?:[/?#]|\Z)', 'i'))[1]);
  if host is null or char_length(host) > 253
    or host collate "C" !~ '\A([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,58}[a-z0-9])\Z'
    or host ~ '\.(localhost|local|localdomain|internal|lan|home|corp|onion|arpa|test|invalid|example)\Z'
    or host ~ '(^|\.)((news|newsstand|entertain|sports)\.naver\.com|naver\.me)\Z' then
    return false;
  end if;
  -- 인코딩한 개행·역슬래시를 거르되 국제화 경로, 쿼리, 공백(%20)은 보존한다.
  for escaped in select matches[1] from regexp_matches(p_url, '((?:%[0-9a-fA-F]{2})+)', 'g') as matches loop
    decoded := convert_from(decode(replace(escaped, '%', ''), 'hex'), 'UTF8');
    if decoded ~ control_pattern or strpos(decoded, chr(92)) > 0 then
      return false;
    end if;
  end loop;
  return true;
exception
  when character_not_in_repertoire or untranslatable_character then
    return false;
end;
$$;
