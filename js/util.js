/** 브라우저용 SHA-256 (hex). Blob/ArrayBuffer/Uint8Array 모두 받는다. */
export async function sha256(data) {
  const buf = data instanceof Blob ? await data.arrayBuffer() : (data.buffer ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data);
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function cleanStr(v, max = 200) {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}

/** 길이 제한만 두고 줄바꿈은 유지 (메모용) */
export function cleanText(v, max = 1000) {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return s ? s.slice(0, max) : null;
}

export function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

export const round3 = (n) => Math.round(n * 1000) / 1000;

const UNIT_MAP = {
  g: 'g', gram: 'g', grams: 'g', '그램': 'g',
  kg: 'kg', '킬로그램': 'kg',
  mg: 'mg',
  ml: 'mL', cc: 'mL', '밀리리터': 'mL',
  l: 'L', liter: 'L', litre: 'L', '리터': 'L',
};
export function normUnit(u) {
  if (!u) return null;
  return UNIT_MAP[String(u).trim().toLowerCase()] || null;
}

/** CAS 번호 형식 + 검증숫자(check digit) 확인 */
export function isValidCas(s) {
  if (!s || !/^\d{2,7}-\d{2}-\d$/.test(s)) return false;
  const digits = s.replace(/-/g, '');
  const check = Number(digits.slice(-1));
  const body = digits.slice(0, -1).split('').reverse();
  let sum = 0;
  body.forEach((c, i) => { sum += (i + 1) * Number(c); });
  return sum % 10 === check;
}

const ascii = (b, from, to) => String.fromCharCode(...b.subarray(from, to));
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && ascii(buf, 1, 4) === 'PNG' && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'image/png';
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export const isPdf = (buf) => !!buf && buf.length > 5 && ascii(buf, 0, 5) === '%PDF-';

export function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** CSV 수식 주입 방지 + 따옴표 처리 */
export function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'number' ? String(v) : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/* ---------------- 검색 참고사이트 입력 검증 (sites.js) ---------------- */
// 검색 참고사이트 입력 검증 (관리자가 등록하는 사이트)

// 정부·공공기관 사이트는 등록할 수 없다 (정부 제공 MSDS는 사용하지 않음)
const BLOCKED_SUFFIXES = ['go.kr', 'kosha.or.kr', 'kosha.net', 'gov', 'gov.kr', 'mil.kr', 'korea.kr'];
export function isGovHost(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  return BLOCKED_SUFFIXES.some((x) => h === x || h.endsWith(`.${x}`));
}

export const MAX_SITES = 100;
const isIpHost = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':');

/** 요청 본문 → { name, url, host, vendor, memo, enabled }. 잘못되면 HttpError(400). */
export function parseSiteInput(body, { partial = false } = {}) {
  const b = body && typeof body === 'object' ? body : {};

  let raw = cleanStr(b.url, 500);
  if (!raw) throw new HttpError(400, '사이트 주소를 입력해 주세요.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;

  let u;
  try { u = new URL(raw); } catch { throw new HttpError(400, '주소 형식이 올바르지 않습니다. 예) https://example.co.kr/board/list.html'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new HttpError(400, 'http 또는 https 주소만 등록할 수 있습니다.');
  if (u.username || u.password) throw new HttpError(400, '주소에 아이디/비밀번호를 넣을 수 없습니다.');
  if (u.port && u.port !== '80' && u.port !== '443') throw new HttpError(400, '기본 포트(80/443)가 아닌 주소는 등록할 수 없습니다.');
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (isIpHost(host) || !host.includes('.') || host.startsWith('[')) throw new HttpError(400, 'IP 주소나 내부 주소는 등록할 수 없습니다. 도메인 주소를 입력해 주세요.');
  if (isGovHost(host)) throw new HttpError(400, '정부·공공기관 사이트는 등록할 수 없습니다. 제조·판매업체 사이트만 등록해 주세요.');
  u.hash = '';
  const url = u.toString();
  if (url.length > 500) throw new HttpError(400, '주소가 너무 깁니다.');

  const name = cleanStr(b.name, 60) || host;
  const vendor = cleanStr(b.vendor, 60);
  const memo = cleanText(b.memo, 300);
  let searchUrl = cleanStr(b.search_url, 500);
  if (searchUrl) {
    if (!searchUrl.includes('{q}')) throw new HttpError(400, '검색 주소에는 검색어가 들어갈 자리 {q} 가 있어야 합니다. 예) https://example.co.kr/search?keyword={q}');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(searchUrl)) searchUrl = `https://${searchUrl}`;
    let su;
    try { su = new URL(searchUrl.replace('{q}', 'test')); } catch { throw new HttpError(400, '검색 주소 형식이 올바르지 않습니다.'); }
    if (su.protocol !== 'https:' && su.protocol !== 'http:') throw new HttpError(400, '검색 주소는 http 또는 https 여야 합니다.');
    if (su.username || su.password) throw new HttpError(400, '검색 주소에 아이디/비밀번호를 넣을 수 없습니다.');
    const sh = su.hostname.toLowerCase();
    const base = host.replace(/^www\./, '');
    if (!(sh === base || sh === `www.${base}` || sh.endsWith(`.${base}`))) throw new HttpError(400, '검색 주소는 위 사이트 주소와 같은 도메인이어야 합니다.');
    if (isGovHost(sh)) throw new HttpError(400, '정부·공공기관 사이트는 등록할 수 없습니다.');
  }
  const ALLOWED = ['cas', 'name_ko', 'name_en'];
  let types = b.query_types;
  if (typeof types === 'string') types = types.split(',');
  types = Array.isArray(types) ? [...new Set(types.map((t) => String(t).trim()).filter((t) => ALLOWED.includes(t)))] : [];
  const queryTypes = types.length && types.length < ALLOWED.length ? ALLOWED.filter((t) => types.includes(t)).join(',') : null;
  const enabled = partial && b.enabled === undefined ? undefined : b.enabled !== false;
  return { name, url, host, vendor, memo, enabled, search_url: searchUrl || null, query_types: queryTypes };
}
