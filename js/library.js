// MSDS 도서관: PDF 에서 품명·CAS·제조사·개정일을 읽고, 도서관 검색 점수를 매긴다. (브라우저판)
import { isValidCas, validDate } from './util.js';
import { pdfToText } from './pdftext.js';

export { pdfToText };
const WATER = '7732-18-5';

/* ------------------------------------------------------------------ */
/* 글자 정리 · 구역 자르기 */
/* ------------------------------------------------------------------ */
const tidy = (s) => String(s ?? '').replace(/[ 　​]/g, ' ').replace(/[ \t]+/g, ' ').trim();

function between(text, startRe, endRe, max = 5000) {
  const s = text.search(startRe);
  if (s < 0) return '';
  const rest = text.slice(s);
  const e = rest.slice(6).search(endRe);
  return rest.slice(0, e < 0 ? max : Math.min(e + 6, max));
}

/** "가. 제품명   값" 형태에서 값을 꺼낸다. 값이 다음 줄이면 다음 줄을 쓴다. */
function labelValue(block, labelRe) {
  const lines = block.split('\n');
  const re = new RegExp(`(?:${labelRe.source})\\s*[:：]?\\s*(.*)$`, 'i');
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(re);
    if (!m) continue;
    let v = tidy(m[1]);
    if (!v) {
      for (let j = i + 1; j < Math.min(i + 3, lines.length); j += 1) {
        const nxt = tidy(lines[j]);
        if (!nxt) continue;
        if (/^[가-하]\s*\./.test(nxt) || /^\d+\s*[.)]/.test(nxt)) break;   // 다음 항목 제목
        v = nxt;
        break;
      }
    }
    v = v.replace(/^[가-하]\s*\.\s*/, '');
    if (v) return v;
  }
  return null;
}

const cutColumn = (v) => (v ? tidy(tidy(v).replace(/^(?:회사명|업체명|상호)\s*[:：]\s*/, '').split(/\s{3,}|\s주소|\s전화|\s(?:Tel|TEL|tel)\b/)[0]) : null);

function splitName(v) {
  const s = tidy(v).replace(/^[가-하]\s*\.\s*/, '');
  if (!s) return { ko: null, en: null };
  const cutEn = (x) => tidy(String(x).split(/[;,]/)[0]).slice(0, 120) || null;
  if (!/[가-힣]/.test(s)) return { ko: null, en: cutEn(s) };
  const p = s.match(/^(.*?)\s*[([]([^()[\]]*[A-Za-z]{3,}[^()[\]]*)[)\]]/);
  if (p) return { ko: tidy(p[1]).slice(0, 120) || null, en: cutEn(p[2]) };
  return { ko: tidy(s.replace(/\s*[([].*$/, '').split(/[;,]/)[0]).slice(0, 120) || null, en: null };
}

function findCas(block) {
  const out = [];
  for (const m of block.matchAll(/(?<![\d-])(\d{2,7}-\d{2}-\d)(?![\d-])/g)) {
    if (isValidCas(m[1]) && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

function toIso(y, m, d) {
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const yr = Number(y);
  return validDate(iso) && yr >= 1990 && yr <= new Date().getFullYear() + 1 ? iso : null;
}

function findRevision(text) {
  let best = null;
  for (const m of text.matchAll(/(?:최종\s*)?개정\s*(?:일자|일)|Revision\s*date|Date\s*of\s*revision/gi)) {
    // 값이 라벨 앞 줄에 있는 양식도 있어 앞뒤를 함께 본다. 여러 날짜면 가장 늦은 날짜가 개정일.
    const win = text.slice(Math.max(0, m.index - 70), m.index + 140);
    for (const d of win.matchAll(/((?:19|20)\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/g)) {
      const iso = toIso(d[1], d[2], d[3]);
      if (iso && (!best || iso > best)) best = iso;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* 파일명·폴더명에서 얻는 힌트 (예: "001_나프탈렌 Naphthalene 97% [91-20-3] MSDS/나프탈렌(삼전).pdf") */
/* ------------------------------------------------------------------ */
export function pathHints(filename, folder) {
  const stem = String(filename || '').replace(/\.[A-Za-z0-9]{2,4}$/, '').trim();
  const dir = String(folder || '').split('/').filter(Boolean).pop() || '';
  const casM = dir.match(/\[(\d{2,7}-\d{2}-\d)\]/);
  const cas = casM && isValidCas(casM[1]) ? casM[1] : null;
  let date = null;
  const dm = stem.match(/\((\d{2})(\d{2})(\d{2})\)/);
  if (dm) date = toIso(2000 + Number(dm[1]), Number(dm[2]), Number(dm[3]));
  let maker = null;
  const mm = stem.match(/\(([^()\d][^()]*)\)\s*(?:R\d+)?$/);
  if (mm && !/요약서|msds|시약정보/i.test(mm[1])) maker = tidy(mm[1]).slice(0, 40);
  const nameStem = tidy(stem.replace(/\([^()]*\)\s*(?:R\d+)?$/, '')) || stem;
  const folderTitle = tidy(dir.replace(/^\d+_/, '').replace(/\[[^\]]*\]/g, '').replace(/\s*MSDS.*$/i, ''));
  return { cas, date, maker, nameStem, folderTitle, dir };
}

/* ------------------------------------------------------------------ */
/* 메타데이터 추출: 글자(PDF) → 힌트(파일·폴더 이름) → 호출한 쪽이 준 기본값 순서로 채운다 */
/* ------------------------------------------------------------------ */
export async function extractMeta(buf, { filename, folder, mime = 'application/pdf', fallback = {} } = {}) {
  const hint = pathHints(filename, folder);
  const meta = { title_ko: null, title_en: null, cas: null, cas_list: [], manufacturer: null, supplier: null, revised_on: null, extracted: false };

  const raw = mime === 'application/pdf' ? await pdfToText(buf) : null;
  if (raw && raw.replace(/\s/g, '').length > 80) {
    meta.extracted = true;
    const text = raw.replace(/\r/g, '');
    const sec1 = between(text, /(?:^|\n)\s*1\s*[.)]\s*화학\s*제품/, /\n\s*2\s*[.)]\s*유해/, 3500) || text.slice(0, 3500);
    const sec3 = between(text, /\n\s*3\s*[.)]\s*구성\s*성분/, /\n\s*4\s*[.)]\s*응급/, 4000);

    const name = labelValue(sec1, /제품\s*명|제품\s*식별자|Product\s*(?:name|identifier)/);
    if (name) Object.assign(meta, (({ ko, en }) => ({ title_ko: ko, title_en: en }))(splitName(name)));

    meta.manufacturer = cutColumn(labelValue(sec1, /제조자\s*(?:정보)?|제조\s*회사|제조\s*업체|제조사|Manufacturer/));
    let sup = cutColumn(labelValue(sec1, /공급자\s*(?:정보)?|공급\s*회사|Supplier/));
    if (!sup) { const m = sec1.match(/업체명\s*[:：]\s*([^\n]+)/); sup = m ? cutColumn(m[1]) : null; }
    meta.supplier = sup;
    for (const k of ['manufacturer', 'supplier']) {
      if (meta[k] && (meta[k].length < 2 || meta[k].length > 60)) meta[k] = null;
    }

    let cas = findCas(sec3);
    if (!cas.length) cas = findCas(text).slice(0, 6);   // 3항을 못 찾았을 때 본문에서 일부만
    meta.cas_list = cas;
    meta.revised_on = findRevision(text);
  }

  // 힌트·기본값으로 빈 칸 채우기
  const isHangul = (s) => /[가-힣]/.test(s);
  if (!meta.title_ko && !meta.title_en) {
    const t = hint.nameStem || hint.folderTitle;
    if (t) { if (isHangul(t)) meta.title_ko = t.slice(0, 120); else meta.title_en = t.slice(0, 120); }
  }
  if (!meta.title_ko && fallback.title_ko) meta.title_ko = fallback.title_ko;
  if (!meta.title_en && fallback.title_en) meta.title_en = fallback.title_en;

  const list = [...meta.cas_list];
  const addCas = (c) => { if (c && isValidCas(c) && !list.includes(c)) list.push(c); };
  addCas(hint.cas); addCas(fallback.cas);
  const prefer = [hint.cas, fallback.cas].find((c) => c && list.includes(c));
  meta.cas = prefer || list.find((c) => c !== WATER) || list[0] || null;
  meta.cas_list = list;

  if (!meta.manufacturer) meta.manufacturer = hint.maker || fallback.manufacturer || null;
  if (!meta.revised_on) meta.revised_on = hint.date;
  return meta;
}

/* ------------------------------------------------------------------ */
/* 검색용 글자 모음 + 점수 */
/* ------------------------------------------------------------------ */
export function buildSearchText(m, { filename, folder } = {}) {
  const h = pathHints(filename, folder);
  return [m.title_ko, m.title_en, (m.cas_list || []).join(' '), m.cas, m.manufacturer, m.supplier, h.nameStem, h.folderTitle]
    .filter(Boolean).join(' ').toLowerCase().slice(0, 1500);
}

const GENERIC = new Set(['acid', 'chloride', 'oxide', 'hydroxide', 'sulfate', 'nitrate', 'carbonate', 'sodium', 'potassium', 'calcium', 'ammonium', 'water', 'dilute', 'diluted', 'anhydrous', '나트륨', '칼륨', '칼슘', '암모늄', '수화물', '무수']);
const STOP = new Set(['msds', '용액', 'solution', 'soln', 'of', 'and', 'the', 'mol', '몰', '시약', '분말', 'powder', 'reagent']);
const compact = (s) => String(s || '').toLowerCase().replace(/[\s\-_.,;:()[\]/·+]+/g, '');

export function tokenize(q) {
  const toks = String(q || '').toLowerCase().split(/[\s,;:()[\]/·+]+/)
    .map((t) => t.replace(/^[-–]+|[-–]+$/g, ''))
    .filter((t) => t.length >= 2 && !STOP.has(t) && !/^[\d.%~-]+(?:mol|m|ml|l|g|%)?$/.test(t));
  return [...new Set(toks)];
}

export function casFrom(...texts) {
  const set = new Set();
  for (const t of texts) for (const c of findCas(String(t || ''))) set.add(c);
  return set;
}

/** rows: 도서관 행 배열. 일치하는 것만 점수순으로 돌려준다. */
export function rankLibrary(rows, { q = '', cas = null, maker = null } = {}) {
  const casSet = casFrom(q, cas);
  const tokens = tokenize(q);
  const qc = compact(q);
  const mk = compact(maker);
  const out = [];
  for (const row of rows) {
    let score = 0;
    let match = null;
    const list = String(row.cas_list || '').split(/\s+/).filter(Boolean);
    if (casSet.size && list.some((c) => casSet.has(c))) {
      score += 100; match = 'cas';
      if (row.cas && casSet.has(row.cas)) score += 20;   // 이 MSDS 의 주 성분
    }
    const title = compact(`${row.title_ko || ''} ${row.title_en || ''}`);
    const all = compact(row.search_text);
    if (qc.length >= 2 && title.includes(qc)) { score += 40; match = match || 'name'; }
    let generic = 0;
    for (const t of tokens) {
      const tc = compact(t);
      if (!tc) continue;
      if (GENERIC.has(t)) { if (title.includes(tc)) generic += 3; continue; }   // acid·sodium 같은 흔한 단어만 겹치는 것은 후보로 치지 않음
      if (title.includes(tc)) { score += 15; match = match || 'name'; }
      else if (all.includes(tc)) { score += 4; match = match || 'name'; }
    }
    if (match) score += generic;
    if (!match) continue;
    if (mk && compact(`${row.manufacturer || ''} ${row.supplier || ''} ${row.search_text || ''}`).includes(mk)) score += 8;
    out.push({ row, score, match });
  }
  // CAS 로 찾은 것이 있으면, 이름이 조금만 겹치는 다른 물질은 숨긴다.
  const strong = out.some((x) => x.match === 'cas');
  const kept = strong ? out.filter((x) => x.match === 'cas' || x.score >= 40) : out;
  kept.sort((a, b) => b.score - a.score || String(b.row.revised_on || '').localeCompare(String(a.row.revised_on || '')) || a.row.id - b.row.id);
  return kept;
}
