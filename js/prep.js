// 준비물 정리: 파일에서 뽑은 글자를 AI 로 학년·학기별로 정리하고, 시약과 자동으로 연결한다.
import * as db from './db.js';
import { call, textOf, parseJson, geminiConfigured } from './gemini.js';
import { cleanStr, isValidCas, toNum, HttpError } from './util.js';

const CHUNK_CHARS = 9000;
const MAX_CHUNKS = 45;

/* ---------------- 글자 → 조각 ---------------- */
export function chunkText(text) {
  const lines = text.split('\n');
  const chunks = [];
  let head = '';           // 시트 이름 + 첫 줄(열 제목) 은 모든 조각 앞에 붙여 열의 의미를 유지
  let cur = [];
  let len = 0;
  let expectHead = false;
  const flush = () => { if (cur.length) chunks.push(cur.join('\n')); cur = head ? [head] : []; len = head.length; };
  for (const ln of lines) {
    if (/^\[(시트|본문)/.test(ln)) { flush(); head = ln; cur = [ln]; len = ln.length; expectHead = true; continue; }
    if (expectHead && ln.trim()) { head = `${head}\n${ln}`; expectHead = false; }
    if (len + ln.length > CHUNK_CHARS && cur.length > (head ? head.split('\n').length : 0)) flush();
    cur.push(ln); len += ln.length + 1;
  }
  if (cur.length > (head ? head.split('\n').length : 0) || !chunks.length) chunks.push(cur.join('\n'));
  return chunks;
}

/* ---------------- AI 정리 ---------------- */
const ORGANIZE_PROMPT = (ctx) => `당신은 초등학교 교과 준비물을 정리하는 도우미입니다.
아래는 "${ctx.subject}" 과목, "${ctx.publisher}" 출판사 교과서와 관련된 파일(${ctx.filename})에서 뽑은 글자입니다. (진도표, 준비물 목록, 지도서 일부일 수 있습니다. 표는 칸 사이가 탭으로 구분되어 있습니다.)
${ctx.grade ? `이 파일은 ${ctx.grade}학년 자료입니다.\n` : ''}${ctx.semester ? `이 파일은 ${ctx.semester}학기 자료입니다.\n` : ''}
글자에 실제로 적힌 내용만 근거로, 실험·활동에 쓰는 준비물을 하나씩 뽑아 아래 JSON 하나만 출력하세요(설명 문장 금지).

{
  "items": [
    {
      "grade": 3~6 사이 정수 또는 null,        // 학년. 글자에 학년 표시(예: 3학년, 3-1, 5-2)가 있으면 그것을 따르고, 없고 위에도 지정이 없으면 null
      "semester": 1 또는 2 또는 null,          // 학기. 같은 방식
      "unit": "단원 이름 또는 번호(없으면 null)",
      "supply": "준비물 하나의 이름 (수량·단위·괄호 속 설명은 빼고 이름만)",
      "chem_name": "그 준비물이 시약·약품(화학물질)이면 한국어 표준 이름, 아니면 null",
      "cas": "글자에 CAS 번호가 직접 적혀 있을 때만, 아니면 null"
    }
  ]
}

규칙:
- 한 칸에 여러 준비물이 쉼표·줄바꿈으로 나열되어 있으면 하나씩 나누어 각각 항목으로 만드세요.
- 시약·약품 예: 염산, 수산화 나트륨, 에탄올, BTB 용액, 페놀프탈레인 용액, 아이오딘-아이오딘화 칼륨 용액, 석회수, 황산 구리 등. 비커·돋보기·초시계 같은 기구, 식초·소금·설탕 같은 생활용품은 chem_name 을 null 로 두세요. (식초·소금처럼 시약으로도 쓰이는 물질은 chem_name 에 초산(아세트산)·염화 나트륨처럼 적어도 됩니다.)
- 같은 학년·학기·단원에서 같은 준비물이 반복되면 한 번만 쓰세요.
- 준비물이 아닌 내용(학습 목표, 평가 문구, 쪽수 등)은 넣지 마세요. 확실하지 않은 값은 추측하지 말고 null 로 두세요.
- 준비물이 하나도 없으면 {"items": []} 를 출력하세요.

--- 글자 시작 ---
`;

function cleanItem(raw, ctx) {
  const supply = cleanStr(raw?.supply, 120);
  if (!supply) return null;
  const g = Number(raw.grade ?? ctx.grade);
  const s = Number(raw.semester ?? ctx.semester);
  const cas = cleanStr(raw.cas, 20);
  return {
    grade: Number.isInteger(g) && g >= 3 && g <= 6 ? g : (ctx.grade || null),
    semester: Number.isInteger(s) && s >= 1 && s <= 2 ? s : (ctx.semester || null),
    unit: cleanStr(raw.unit, 120),
    supply,
    chem_name: cleanStr(raw.chem_name, 120),
    cas: cas && isValidCas(cas) ? cas : null,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RETRY_WAIT = [5000, 10000, 20000, 30000, 45000];   // AI 서버가 바쁠 때(503·429) 천천히 다시 시도
async function askOnce(prompt) {
  const fallback = 'gemini-flash-lite-latest';
  let lastErr = null;
  for (let attempt = 0; attempt <= RETRY_WAIT.length; attempt++) {
    // 3번 실패하면 다른(가벼운) 모델로 바꿔서 시도
    const modelName = attempt >= 3 ? fallback : undefined;
    try {
      const json = await call({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json' },
      }, 120_000, modelName);
      const out = parseJson(textOf(json));
      if (out) return out;
      lastErr = new Error('AI 응답을 읽지 못했습니다.');
    } catch (e) {
      lastErr = e;
      if (e.status && e.status < 500 && e.status !== 429) throw e;   // 키 오류 등은 재시도해도 소용없음
    }
    if (attempt < RETRY_WAIT.length) await sleep(RETRY_WAIT[attempt]);
  }
  throw lastErr || new Error('AI 응답이 없습니다.');
}

/* ---------------- 이미 표로 정리된 파일은 AI 없이 바로 읽기 ---------------- */
/** 첫 줄이 학년·학기·준비물 열을 가진 표(탭 구분)이면 항목 목록을, 아니면 null 을 돌려준다. */
export function parseStructured(text) {
  const lines = text.split('\n');
  const hi = lines.findIndex((l) => { const c = l.split('\t').map((x) => x.trim()); return c.includes('학년') && c.includes('학기') && c.includes('준비물'); });
  if (hi < 0) return null;
  const head = lines[hi].split('\t').map((x) => x.trim());
  const ix = (k) => head.indexOf(k);
  const iG = ix('학년'); const iS = ix('학기'); const iP = ix('준비물');
  const iU = ix('단원'); const iC = ix('시약 이름'); const iA = ix('CAS'); const iK = ix('구분');
  const seen = new Set();
  const items = [];
  for (const ln of lines.slice(hi + 1)) {
    if (/^\[(시트|본문)/.test(ln)) continue;
    const c = ln.split('\t').map((x) => x.trim());
    const supply = cleanStr(c[iP], 120);
    if (!supply) continue;
    const g = Number(c[iG]); const s = Number(c[iS]);
    const it = {
      grade: Number.isInteger(g) && g >= 3 && g <= 6 ? g : null,
      semester: Number.isInteger(s) && s >= 1 && s <= 2 ? s : null,
      unit: iU >= 0 ? cleanStr(c[iU], 120) : null, supply,
      chem_name: iC >= 0 ? cleanStr(c[iC], 120) : null, cas: iA >= 0 && isValidCas(c[iA] || '') ? c[iA] : null,
      kind: iK >= 0 ? c[iK] : null,
    };
    const key = [it.grade, it.semester, it.unit, it.supply].join('|').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key); items.push(it);
  }
  return items.length ? items : null;
}

/** 준비물 이름들 중 시약·약품인 것에 표준 이름을 붙인다. AI 가 끝내 실패해도 항목은 그대로 둔다. 실패한 조각 수를 돌려준다. */
export async function tagChemicals(items, onProgress = () => {}) {
  const names = [...new Set(items.map((i) => i.supply))];
  const map = new Map();
  let failed = 0;
  const size = 120;
  for (let i = 0; i < names.length; i += size) {
    onProgress(`AI가 시약·약품을 가려내는 중… (${Math.min(i + size, names.length)}/${names.length})`);
    const part = names.slice(i, i + size);
    try {
      const out = await askOnce(`초등학교 과학 교과서 준비물 목록입니다. 이 중 "시약·약품(화학물질)"인 것만 골라, 한국어 표준 이름을 붙여 아래 JSON 하나만 출력하세요.
시약·약품 예: 염산, 수산화 나트륨 용액, 에탄올, BTB 용액, 페놀프탈레인 용액, 아이오딘-아이오딘화 칼륨 용액, 석회수, 과산화 수소수, 황산 구리, 붉은 양배추 지시약.
비커·돋보기·초시계 같은 기구, 점토·종이·건전지 같은 일반 물품은 넣지 마세요. 식초·소금·베이킹 소다처럼 시약으로도 쓰이는 물질은 넣고 표준 이름(초산(아세트산), 염화 나트륨, 탄산수소 나트륨)을 적으세요.
"여러 가지 용액(…)"처럼 괄호 안에 여러 물질이 나열된 항목은 넣지 마세요(괄호 속 물질은 따로 줄이 있습니다).
{"chemicals":[{"supply":"목록에 있는 이름 그대로","chem_name":"표준 이름"}]}

목록:
${part.map((n) => `- ${n}`).join('\n')}`);
      for (const c of Array.isArray(out?.chemicals) ? out.chemicals : []) {
        const sName = cleanStr(c?.supply, 120); const cn = cleanStr(c?.chem_name, 120);
        if (sName && cn && part.includes(sName)) map.set(sName, cn);
      }
    } catch (e) { failed++; console.warn('[prep] 시약 표시 실패:', e.message); }
  }
  for (const it of items) if (map.has(it.supply)) it.chem_name = map.get(it.supply);
  return failed;
}

/** 글자 전체를 조각으로 나누어 AI 로 정리한 뒤 중복을 없앤 항목 목록을 돌려준다. */
export async function organizeText(text, ctx, onProgress = () => {}) {
  const chunks = chunkText(text);
  if (chunks.length > MAX_CHUNKS) throw new Error('파일이 너무 깁니다. 학년별로 나누어 올려 주세요.');
  const seen = new Set();
  const items = [];
  for (let i = 0; i < chunks.length; i++) {
    onProgress(`AI가 준비물을 정리하는 중… (${i + 1}/${chunks.length})`);
    const out = await askOnce(ORGANIZE_PROMPT(ctx) + chunks[i]);
    for (const raw of Array.isArray(out?.items) ? out.items : []) {
      const it = cleanItem(raw, ctx);
      if (!it) continue;
      const key = [it.grade, it.semester, it.unit, it.supply].join('|').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(it);
    }
  }
  return items;
}

/* ---------------- 시약 ↔ 준비물 이름 비교 ---------------- */
const STOP = ['묽은', '진한', '포화', '수용액', '용액', '시약', '특급', '일급', '무수', '소독용'];
function compact(s) {
  let t = String(s || '').toLowerCase();
  t = t.replace(/\d+(\.\d+)?\s*(%|mol\/l|ppm|mm|ml|㎖|kg|mg|m\b|n\b|l\b|g\b)/g, ' ');
  for (const w of STOP) t = t.split(w).join(' ');
  return t.replace(/[^가-힣a-z0-9]/g, '');
}
/** 이름 하나에서 비교용 키들을 만든다 (괄호 안·밖을 따로) */
function keysOf(s) {
  if (!s) return [];
  const str = String(s);
  const parts = [str.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')];
  for (const m of str.matchAll(/\(([^)]*)\)|\[([^\]]*)\]/g)) parts.push(m[1] || m[2]);
  return [...new Set(parts.map(compact).filter((k) => k.length >= 2))];
}
const FORM_TAIL = new Set(['수', '액', '가루', '분말', '시험지', '종이', '지시약', '약', '용', '알', '조각', '병', '물']);
const ASCII = /^[\x00-\x7f]+$/;
function sameName(a, b) {
  if (a === b) return true;
  if (ASCII.test(a) && ASCII.test(b)) return false;   // 영문은 완전히 같을 때만 (ethanol ≠ ethanolamine)
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  // 앞부분이 같고 나머지가 '액·가루·종이' 같은 형태 표현일 때만 같은 물질로 본다 (아세트산 ≠ 아세트산카민)
  return s.length >= 2 && l.startsWith(s) && (FORM_TAIL.has(l.slice(s.length)) || /^[가-힣]?수화물$|^무수물$/.test(l.slice(s.length)));
}

export function nameMatches(reagent, item) {
  if (reagent.cas && item.cas && reagent.cas === item.cas) return true;
  const rk = [...keysOf(reagent.name_ko), ...keysOf(reagent.name_en)];
  if (!rk.length) return false;
  const ik = [...keysOf(item.chem_name), ...keysOf(item.supply)];
  return rk.some((a) => ik.some((b) => sameName(a, b)));
}


/* ---------------- 저장소(IndexedDB) 연결 ---------------- */
const nowIso = () => new Date().toISOString();
const REAGENT_ID_OK = (r) => !!(r.name_ko || r.name_en || r.cas);

/** 비교용 키를 미리 만들어 둔 준비물 목록 (시약마다 다시 계산하지 않도록) */
function prepared(items) {
  return items.map((it) => ({ id: it.id, cas: it.cas, keys: [...keysOf(it.chem_name), ...keysOf(it.supply)] }));
}
function matchPrepared(reagent, pit, rk) {
  if (reagent.cas && pit.cas && reagent.cas === pit.cas) return true;
  return rk.some((a) => pit.keys.some((b) => sameName(a, b)));
}
const reagentKeys = (r) => [...keysOf(r.name_ko), ...keysOf(r.name_en)];

/** 시약에 준비물 연결을 만든다(이미 있거나 사용자가 지운 자동 연결은 제외). 새로 만든 수를 돌려준다. */
async function insertLinks(reagentId, itemIds) {
  if (!itemIds.length) return 0;
  const [have, blocked] = await Promise.all([db.getByIndex('reagent_prep', 'reagent_id', reagentId), db.getByIndex('reagent_prep_block', 'reagent_id', reagentId)]);
  const skip = new Set([...have.map((x) => x.item_id), ...blocked.map((x) => x.item_id)]);
  let n = 0;
  for (const id of new Set(itemIds)) {
    if (skip.has(id)) continue;
    await db.add('reagent_prep', { reagent_id: reagentId, item_id: id, origin: 'auto' });
    n++;
  }
  return n;
}

async function linkByName(reagent, pitems) {
  const rk = reagentKeys(reagent);
  const ids = pitems.filter((it) => matchPrepared(reagent, it, rk)).map((it) => it.id);
  return insertLinks(reagent.id, ids);
}

/** AI 에게 시약 목록과 준비물 시약 이름표 목록을 주고 같은 물질끼리 짝지어 달라고 한다. */
async function linkByAi(reagents) {
  if (!geminiConfigured() || !reagents.length) return 0;
  const items = await db.getAll('prep_items');
  const count = new Map();
  for (const it of items) if (it.chem_name) count.set(it.chem_name, (count.get(it.chem_name) || 0) + 1);
  const labels = [...count.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 400).map((x) => x[0]);
  if (!labels.length) return 0;
  let made = 0;
  for (let i = 0; i < reagents.length; i += 30) {
    const group = reagents.slice(i, i + 30);
    const prompt = `학교 과학실 시약 목록과, 교과서 준비물에 나온 약품 이름표 목록이 있습니다.
각 시약이 이름표 중 어느 것과 "같은 물질"인지 짝지어 주세요. 이름이 달라도(예: 초산=아세트산, 염화 나트륨=소금=NaCl, 영문명·화학식) 같은 물질이면 짝지으세요.
농도만 다른 같은 물질은 같은 물질로 봅니다. 확실하지 않으면 짝짓지 마세요. 아래 JSON 하나만 출력하세요.
{"matches":[{"reagent":시약번호,"labels":[이름표번호,...]}]}

시약 목록:
${group.map((r) => `${r.id}: ${[r.name_ko, r.name_en, r.cas ? `CAS ${r.cas}` : null, r.formula].filter(Boolean).join(' / ')}`).join('\n')}

이름표 목록:
${labels.map((l, k) => `${k}: ${l}`).join('\n')}`;
    let out;
    try { out = await askOnce(prompt); } catch (e) { console.warn('[prep] AI 연결 실패:', e.message); continue; }
    for (const m of Array.isArray(out?.matches) ? out.matches : []) {
      const r = group.find((x) => x.id === Number(m?.reagent));
      if (!r || !Array.isArray(m.labels)) continue;
      const chosen = new Set(m.labels.map((k) => labels[Number(k)]).filter(Boolean));
      if (!chosen.size) continue;
      made += await insertLinks(r.id, items.filter((x) => chosen.has(x.chem_name)).map((x) => x.id));
    }
  }
  return made;
}

/** 시약 하나에 준비물을 자동으로 연결한다. (이름·CAS 비교 → 연결이 하나도 없으면 AI) */
export async function linkReagent(reagentId, { ai = false } = {}) {
  const r = await db.get('reagents', reagentId);
  if (!r || !REAGENT_ID_OK(r)) return 0;
  const pitems = prepared(await db.getAll('prep_items'));
  if (!pitems.length) return 0;
  let made = await linkByName(r, pitems);
  if (ai) {
    const has = (await db.getByIndex('reagent_prep', 'reagent_id', reagentId)).length;
    if (!has) made += await linkByAi([r]);
  }
  return made;
}

/** 모든 시약에 준비물을 연결한다. (등록된 시약, 새로 올린 준비물 모두 대상) */
export async function relinkAll(onProgress = () => {}) {
  const pitems = prepared(await db.getAll('prep_items'));
  const reagents = (await db.getAll('reagents')).sort((a, b) => a.id - b.id);
  let made = 0;
  for (let i = 0; i < reagents.length; i++) {
    if (i % 25 === 0) { onProgress(`시약과 준비물을 연결하는 중… (${i}/${reagents.length})`); await new Promise((r) => setTimeout(r, 0)); }
    if (REAGENT_ID_OK(reagents[i])) made += await linkByName(reagents[i], pitems);
  }
  if (geminiConfigured()) {
    const linked = new Set((await db.getAll('reagent_prep')).map((x) => x.reagent_id));
    const rest = reagents.filter((r) => !linked.has(r.id) && REAGENT_ID_OK(r)).slice(0, 300);
    if (rest.length) { onProgress(`이름이 다른 시약은 AI가 확인하는 중… (${rest.length}종)`); made += await linkByAi(rest); }
  }
  return made;
}

/* ---------------- API (js/api.js 의 라우터가 부른다) ---------------- */
const PREP_MAX_BYTES = 12 * 1024 * 1024;
const jobs = { relink: null };      // { state: 'working'|'done'|'error', text }
const running = new Set();           // 이 탭에서 정리 중인 파일 번호

const numId = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0 || n > 2_000_000_000) throw new HttpError(400, '잘못된 번호입니다.'); return n; };

/** 앱을 열 때: 이전에 정리하다 멈춘 파일은 오류로 바꿔 둔다. */
export async function resetStuckSources() {
  for (const s of await db.getAll('prep_sources')) {
    if (s.status === 'working') await db.put('prep_sources', { ...s, status: 'error', progress: null, note: '정리 도중에 앱이 닫혀 중단되었습니다. 파일을 삭제하고 다시 올려 주세요.' });
  }
}

export async function listSources() {
  const [sources, items, links] = await Promise.all([db.getAll('prep_sources'), db.getAll('prep_items'), db.getAll('reagent_prep')]);
  const linkedItems = new Set(links.map((l) => l.item_id));
  const reagentsBySource = new Map();
  const itemSource = new Map(items.map((i) => [i.id, i.source_id]));
  for (const l of links) {
    const sid = itemSource.get(l.item_id);
    if (sid === undefined) continue;
    if (!reagentsBySource.has(sid)) reagentsBySource.set(sid, new Set());
    reagentsBySource.get(sid).add(l.reagent_id);
  }
  const missing = new Map();
  for (const i of items) if (i.chem_name && !linkedItems.has(i.id)) missing.set(i.source_id, (missing.get(i.source_id) || 0) + 1);
  const out = sources.sort((a, b) => (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : a.publisher < b.publisher ? -1 : a.publisher > b.publisher ? 1 : a.id - b.id))
    .map((s) => ({ id: s.id, subject: s.subject, publisher: s.publisher, filename: s.filename, size: s.size, status: s.status, note: s.note, progress: s.progress, item_count: s.item_count || 0, created_at: s.created_at, reagent_count: reagentsBySource.get(s.id)?.size || 0, missing_count: missing.get(s.id) || 0 }));
  return { sources: out, relink: jobs.relink, ai: geminiConfigured() };
}

async function patchSource(id, patch) {
  const cur = await db.get('prep_sources', id);
  if (cur) await db.put('prep_sources', { ...cur, ...patch });
}

/** 파일을 올린다. 글자 읽기까지 끝낸 뒤 바로 돌려주고, AI 정리는 뒤에서 이어간다. */
export async function uploadSource(file, query, extractDocText) {
  const subject = cleanStr(query.get('subject'), 40);
  const publisher = cleanStr(query.get('publisher'), 40);
  const filename = cleanStr(query.get('filename'), 200) || '준비물 파일';
  if (!subject || !publisher) throw new HttpError(400, '과목과 출판사를 입력해 주세요.');
  const gr = toNum(query.get('grade')); const se = toNum(query.get('semester'));
  const grade = gr >= 3 && gr <= 6 && Number.isInteger(gr) ? gr : null;
  const semester = (se === 1 || se === 2) ? se : null;
  if (!(file instanceof Blob) || !file.size) throw new HttpError(400, '파일이 비어 있습니다.');
  if (file.size > PREP_MAX_BYTES) throw new HttpError(413, '파일은 12MB 이하여야 합니다.');
  if (running.size >= 1) throw new HttpError(409, '정리 중인 파일이 있습니다. 끝난 뒤에 올려 주세요.');
  const { text } = await extractDocText(file, filename);   // 형식 오류는 여기서 바로 알려 줌
  const sid = await db.add('prep_sources', { subject, publisher, filename, size: file.size, status: 'working', note: null, progress: '글자를 읽었습니다. 정리를 시작합니다…', item_count: 0, created_at: nowIso() });
  running.add(sid);
  (async () => {
    try {
      const progress = (msg) => patchSource(sid, { progress: msg }).catch(() => {});
      let tagFailed = 0;
      // 학년·학기·준비물 열이 이미 있는 표는 AI 없이 바로 읽고, AI 는 시약 이름 표시에만 쓴다.
      let items = parseStructured(text);
      if (items) {
        if (!items.some((i) => i.chem_name)) {
          if (!geminiConfigured()) throw new Error('이 파일에는 시약 이름 열이 없어 AI가 필요합니다. 설정 화면에서 Gemini API 키를 입력하거나, "시약 이름" 열이 있는 파일을 올려 주세요.');
          tagFailed = await tagChemicals(items, progress);
        }
      } else {
        if (!geminiConfigured()) throw new Error('Gemini API 키가 없어 준비물을 정리할 수 없습니다. 설정 화면에서 키를 입력해 주세요. (학년·학기·준비물·시약 이름 열이 있는 표 파일은 키 없이도 올릴 수 있습니다)');
        items = await organizeText(text, { subject, publisher, filename, grade, semester }, progress);
      }
      let sort = 0;
      for (const it of items) await db.add('prep_items', { source_id: sid, grade: it.grade, semester: it.semester, unit: it.unit, supply: it.supply, chem_name: it.chem_name, cas: it.cas, sort: sort++ });
      await patchSource(sid, { progress: '시약과 연결하는 중…' });
      const made = await relinkAll();
      await patchSource(sid, {
        status: 'ok', item_count: items.length, progress: null,
        note: items.length ? `시약과 ${made}건 새로 연결했습니다.${tagFailed ? ' (AI가 바빠 시약 표시를 일부 하지 못했습니다. 잠시 후 이 파일을 삭제하고 다시 올려 주세요.)' : ''}` : '파일에서 준비물을 찾지 못했습니다. 올린 파일이 맞는지 확인해 주세요.',
      });
    } catch (err) {
      console.warn('[prep] 정리 실패:', err.message);
      await patchSource(sid, { status: 'error', progress: null, note: cleanStr(err.message, 200) || '정리 중 오류가 발생했습니다.' }).catch(() => {});
    } finally { running.delete(sid); }
  })();
  return { id: sid };
}

export async function deleteSource(id) {
  const s = await db.get('prep_sources', id);
  if (!s || s.status === 'working') throw new HttpError(404, '삭제할 수 없습니다. (정리 중이거나 없는 항목입니다)');
  const items = await db.getByIndex('prep_items', 'source_id', id);
  for (const it of items) await removeItemRows(it.id);
  await db.del('prep_sources', id);
  return { ok: true };
}

async function removeItemRows(itemId) {
  for (const l of await db.getByIndex('reagent_prep', 'item_id', itemId)) await db.del('reagent_prep', l.id);
  await db.del('prep_items', itemId);
}

export async function sourceItems(sid) {
  const items = (await db.getByIndex('prep_items', 'source_id', sid));
  const [links, reagents] = await Promise.all([db.getAll('reagent_prep'), db.getAll('reagents')]);
  const rmap = new Map(reagents.map((r) => [r.id, r]));
  const by = new Map();
  for (const l of links) { if (!by.has(l.item_id)) by.set(l.item_id, []); by.get(l.item_id).push(l.reagent_id); }
  const nul = (v) => (v === null || v === undefined ? 99 : v);
  const str = (v) => v ?? '\uffff';
  items.sort((a, b) => nul(a.grade) - nul(b.grade) || nul(a.semester) - nul(b.semester) || (str(a.unit) < str(b.unit) ? -1 : str(a.unit) > str(b.unit) ? 1 : 0) || a.id - b.id);
  return {
    items: items.map((i) => ({
      id: i.id, grade: i.grade, semester: i.semester, unit: i.unit, supply: i.supply, chem_name: i.chem_name, cas: i.cas,
      reagents: (by.get(i.id) || []).sort((a, b) => a - b).filter((id) => rmap.has(id)).map((id) => { const r = rmap.get(id); return { id, name: r.name_ko || r.name_en || r.cas || `시약 ${id}` }; }),
    })),
  };
}

export async function updateItem(id, b = {}) {
  const cur = await db.get('prep_items', id);
  if (!cur) throw new HttpError(404, '항목을 찾을 수 없습니다.');
  const next = { ...cur };
  let any = false;
  if ('grade' in b) { const g = toNum(b.grade); if (g !== null && !(Number.isInteger(g) && g >= 3 && g <= 6)) throw new HttpError(400, '학년은 3~6 입니다.'); next.grade = g; any = true; }
  if ('semester' in b) { const s = toNum(b.semester); if (s !== null && s !== 1 && s !== 2) throw new HttpError(400, '학기는 1 또는 2 입니다.'); next.semester = s; any = true; }
  if ('unit' in b) { next.unit = cleanStr(b.unit, 120); any = true; }
  if ('supply' in b) { const v = cleanStr(b.supply, 120); if (!v) throw new HttpError(400, '준비물 이름을 입력해 주세요.'); next.supply = v; any = true; }
  if ('chem_name' in b) { next.chem_name = cleanStr(b.chem_name, 120); any = true; }
  if (!any) throw new HttpError(400, '바꿀 내용이 없습니다.');
  await db.put('prep_items', next);
  return { ok: true };
}

export async function deleteItem(id) {
  if (!(await db.get('prep_items', id))) throw new HttpError(404, '항목을 찾을 수 없습니다.');
  await removeItemRows(id);
  return { ok: true };
}

export async function searchItems(q) {
  const t = cleanStr(q, 60)?.toLowerCase();
  if (!t) return { items: [] };
  const [items, sources] = await Promise.all([db.getAll('prep_items'), db.getAll('prep_sources')]);
  const smap = new Map(sources.map((s) => [s.id, s]));
  const nul = (v) => (v === null || v === undefined ? 99 : v);
  const hit = items.filter((i) => smap.has(i.source_id) && (String(i.supply).toLowerCase().includes(t) || String(i.chem_name ?? '').toLowerCase().includes(t)))
    .sort((a, b) => nul(a.grade) - nul(b.grade) || nul(a.semester) - nul(b.semester) || a.id - b.id).slice(0, 30);
  return { items: hit.map((i) => ({ id: i.id, grade: i.grade, semester: i.semester, unit: i.unit, supply: i.supply, subject: smap.get(i.source_id).subject, publisher: smap.get(i.source_id).publisher })) };
}

export async function startRelink() {
  if (jobs.relink?.state === 'working') throw new HttpError(409, '이미 연결 중입니다.');
  if ((await db.count('prep_items')) === 0) throw new HttpError(400, '먼저 준비물 파일을 올려 주세요.');
  jobs.relink = { state: 'working', text: '시작하는 중…' };
  relinkAll((t) => { jobs.relink = { state: 'working', text: t }; })
    .then((made) => { jobs.relink = { state: 'done', text: `새로 ${made}건을 연결했습니다.` }; })
    .catch((e) => { console.warn('[prep] 다시 연결 실패:', e.message); jobs.relink = { state: 'error', text: '연결 중 오류가 발생했습니다.' }; });
  return { ok: true };
}

/** 시약 화면용: 이 시약에 연결된 준비물 */
export async function prepsOfReagent(reagentId) {
  const links = await db.getByIndex('reagent_prep', 'reagent_id', reagentId);
  if (!links.length) return [];
  const [items, sources] = await Promise.all([db.getAll('prep_items'), db.getAll('prep_sources')]);
  const imap = new Map(items.map((i) => [i.id, i]));
  const smap = new Map(sources.map((s) => [s.id, s]));
  const nul = (v) => (v === null || v === undefined ? 99 : v);
  return links.map((l) => ({ l, i: imap.get(l.item_id) })).filter((x) => x.i && smap.has(x.i.source_id)).map(({ l, i }) => ({
    item_id: i.id, origin: l.origin, grade: i.grade, semester: i.semester, unit: i.unit, supply: i.supply, subject: smap.get(i.source_id).subject, publisher: smap.get(i.source_id).publisher,
  })).sort((a, b) => nul(a.grade) - nul(b.grade) || nul(a.semester) - nul(b.semester) || (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0) || (a.publisher < b.publisher ? -1 : a.publisher > b.publisher ? 1 : 0) || a.item_id - b.item_id);
}

/** 목록용: 시약마다 "3-1,4-2" 같은 학년-학기 문자열 */
export async function termsByReagent() {
  const [links, items] = await Promise.all([db.getAll('reagent_prep'), db.getAll('prep_items')]);
  if (!links.length) return new Map();
  const imap = new Map(items.map((i) => [i.id, i]));
  const sets = new Map();
  for (const l of links) {
    const i = imap.get(l.item_id); if (!i) continue;
    if (!sets.has(l.reagent_id)) sets.set(l.reagent_id, new Set());
    sets.get(l.reagent_id).add(`${i.grade ?? '?'}-${i.semester ?? '?'}`);
  }
  const out = new Map();
  for (const [rid, s] of sets) out.set(rid, [...s].sort().join(','));
  return out;
}

export async function addManual(reagentId, itemId) {
  if (!(await db.get('prep_items', itemId))) throw new HttpError(404, '준비물을 찾을 수 없습니다.');
  for (const b of await db.getByIndex('reagent_prep_block', 'reagent_id', reagentId)) if (b.item_id === itemId) await db.del('reagent_prep_block', b.id);
  const have = (await db.getByIndex('reagent_prep', 'reagent_id', reagentId)).find((x) => x.item_id === itemId);
  if (have) await db.put('reagent_prep', { ...have, origin: 'manual' });
  else await db.add('reagent_prep', { reagent_id: reagentId, item_id: itemId, origin: 'manual' });
  return { ok: true };
}

export async function removeLink(reagentId, itemId) {
  const have = (await db.getByIndex('reagent_prep', 'reagent_id', reagentId)).find((x) => x.item_id === itemId);
  if (!have) throw new HttpError(404, '연결을 찾을 수 없습니다.');
  await db.del('reagent_prep', have.id);
  if (have.origin === 'auto') await db.add('reagent_prep_block', { reagent_id: reagentId, item_id: itemId });
  return { ok: true };
}

/** 시약이 지워질 때 연결 정리 */
export async function dropReagentLinks(reagentId) {
  for (const l of await db.getByIndex('reagent_prep', 'reagent_id', reagentId)) await db.del('reagent_prep', l.id);
  for (const b of await db.getByIndex('reagent_prep_block', 'reagent_id', reagentId)) await db.del('reagent_prep_block', b.id);
}
export { numId as prepNumId };
