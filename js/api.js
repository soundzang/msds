// 서버 대신 이 기기 안에서 동작하는 API. 기존 화면(app.js)이 부르던 주소와 응답 모양을 그대로 흉내 낸다.
import * as db from './db.js';
import {
  HttpError, cleanStr, cleanText, toNum, round3, normUnit, isValidCas, sniffImage, isPdf, validDate, csvCell, sha256, parseSiteInput, MAX_SITES,
} from './util.js';
import { extractMeta, buildSearchText, rankLibrary } from './library.js';
import { identifyReagent, geminiConfigured } from './gemini.js';
import { extractDocText } from './docparse.js';
import * as Prep from './prep.js';

const MAX_IMAGES_PER_REAGENT = 8;
const nowIso = () => new Date().toISOString();
const ymdSeoul = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

const REAGENT_TEXT = ['name_ko', 'name_en', 'cas', 'formula', 'manufacturer', 'product_no', 'lot_no', 'purity', 'capacity_unit', 'location', 'memo', 'ocr_note', 'msds_url', 'msds_title', 'msds_site', 'msds_note', 'msds_checked_at'];

/* ------------------------------------------------------------------ */
/* 기본 참고사이트 (처음 한 번만) */
/* ------------------------------------------------------------------ */
const SEED_SITES = [
  ['키트랩 MSDS 게시판', 'https://kitlab.co.kr/board/list.php?bdId=msds&mypageFl=', 'kitlab.co.kr', null, '기본 등록', null],
  ['태진상사 사이언스몰', 'https://sciencemall.kr/board/free/list.html?board_no=7', 'sciencemall.kr', '태진상사', '기본 등록 (MSDS 자료실 · 상품 검색)', 'https://sciencemall.kr/product/search.html?banner_action=&keyword={q}'],
  ['미래과학 MSDS 자료실', 'https://miraes.co.kr/board/free/list.html?board_act=list&board_no=7', 'miraes.co.kr', null, '기본 등록 (자료실 제목 검색)', 'https://miraes.co.kr/board/free/list.html?board_no=7&page=1&board_sort=&search_date=all&search_key=subject&search={q}'],
  ['삼전순약 MSDS 검색', 'https://www.samchun.com/en/sub/product/msds.asp', 'samchun.com', '삼전', '기본 등록 (CAS·품명 검색, 한글/영문 PDF 제공). 검색 옵션 값은 미확인', 'https://www.samchun.com/en/sub/product/msds.asp?s_keyword={q}&s_opt1=&s_opt2='],
  ['덕산약품공업', 'https://duksan.kr/page/03/msds.php', 'duksan.kr', '덕산', '기본 등록 (MSDS 품명 검색)', 'https://duksan.kr/page/03/msds.php?s_type=B.MSDSItemName&keyword={q}'],
  ['대정화금 (M)SDS 검색', 'https://daejungchem.co.kr/02_product/search/?cNav=7', 'daejungchem.co.kr', '대정', '기본 등록 (품명·CAS·품번 검색, 영문 품명/CAS 권장)', 'https://daejungchem.co.kr/02_product/search/?cNav=7&S_STR1={q}'],
  ['더랩케미칼 MSDS 모음', 'https://msds.thelabchemical.com/', 'msds.thelabchemical.com', '덕산', '기본 등록: 덕산 등 MSDS PDF가 올라와 있음 (운영 주체는 확인 못 함)', null],
];

export async function initApi() {
  await db.openDb();
  if (!(await db.getMeta('seed_sites_v1', false))) {
    for (const [name, url, host, vendor, memo, search_url] of SEED_SITES) {
      try { await db.add('sites', { name, url, host, vendor, memo, enabled: true, search_url, query_types: null, created_at: nowIso() }); } catch { /* 중복이면 건너뜀 */ }
    }
    await db.setMeta('seed_sites_v1', true);
  }
  await Prep.resetStuckSources().catch(() => {});
}

/** 준비물 자동 연결은 덤이다. 실패해도 시약 저장은 그대로 성공시킨다. */
const autoLink = (id, opt) => Prep.linkReagent(id, opt).catch((e) => console.warn('[prep] 자동 연결 실패:', e.message));

/* ------------------------------------------------------------------ */
/* 시약 */
/* ------------------------------------------------------------------ */
function numId(v) {
  const id = Number(v);
  if (!Number.isInteger(id) || id <= 0 || id > 2_000_000_000) throw new HttpError(400, '잘못된 번호입니다.');
  return id;
}

function shape(row) {
  const logged = round3(row.logged_raw || 0);
  const init = row.initial_remaining;
  let used = logged;
  let remaining = row.capacity_value === null ? null : round3(row.capacity_value - logged);
  if (init !== null && init !== undefined) {
    remaining = round3(init - logged);
    used = row.capacity_value === null ? logged : round3(row.capacity_value - remaining);
  }
  const { logged_raw: _l, ...rest } = row;
  return { ...rest, logged_amount: logged, used_amount: used, remaining };
}

function blankReagent() {
  const o = {};
  for (const k of REAGENT_TEXT) o[k] = null;
  return { ...o, capacity_value: null, ocr_status: 'pending', msds_status: 'pending', group_id: null, initial_remaining: null, created_at: nowIso(), updated_at: nowIso() };
}

/** 목록용 요약(사진·파일·사용량)을 모아 붙인다. */
async function listRows(filterFn) {
  const [rs, imgs, files, usage, terms] = await Promise.all([db.getAll('reagents'), db.getAll('images'), db.getAll('msds_files'), db.getAll('usage'), Prep.termsByReagent()]);
  const firstImg = new Map(); const imgCount = new Map();
  for (const i of imgs) {
    imgCount.set(i.reagent_id, (imgCount.get(i.reagent_id) || 0) + 1);
    const cur = firstImg.get(i.reagent_id);
    if (!cur || i.id < cur.id) firstImg.set(i.reagent_id, i);
  }
  const fileCount = new Map(); const lastFile = new Map();
  for (const f of files) {
    fileCount.set(f.reagent_id, (fileCount.get(f.reagent_id) || 0) + 1);
    const cur = lastFile.get(f.reagent_id);
    if (!cur || f.id > cur) lastFile.set(f.reagent_id, f.id);
  }
  const used = new Map();
  for (const u of usage) used.set(u.reagent_id, (used.get(u.reagent_id) || 0) + u.amount);
  return rs.filter(filterFn || (() => true)).map((r) => shape({
    ...r,
    logged_raw: used.get(r.id) || 0,
    thumb_id: firstImg.get(r.id)?.id ?? null,
    thumb_ready: !!firstImg.get(r.id)?.has_thumb,
    image_count: imgCount.get(r.id) || 0,
    file_count: fileCount.get(r.id) || 0,
    file_id: lastFile.get(r.id) ?? null,
    prep_terms: terms.get(r.id) ?? null,
  }));
}

async function getReagent(id) {
  const rows = await listRows((r) => r.id === id);
  return rows[0] || null;
}
async function mustReagent(id) {
  const r = await getReagent(id);
  if (!r) throw new HttpError(404, '시약을 찾을 수 없습니다.');
  return r;
}

function assertRemaining(cap, unit, rem, logged = 0) {
  if (rem === null || rem === undefined) return;
  if (!unit) throw new HttpError(400, '현재 남은 양을 입력하려면 전체 용량과 단위를 먼저 입력해야 합니다.');
  if (cap !== null && cap !== undefined && rem > cap + 0.0005) throw new HttpError(400, `현재 남은 양이 전체 용량(${cap} ${unit})보다 클 수 없습니다.`);
  if (rem + 0.0005 < logged) throw new HttpError(400, `이미 기록된 사용량(${logged} ${unit})보다 작게 입력할 수 없습니다. 사용 기록을 먼저 확인해 주세요.`);
}

function readFields(body, { partial }) {
  const f = {};
  const has = (k) => !partial || Object.prototype.hasOwnProperty.call(body, k);
  if (has('name_ko')) f.name_ko = cleanStr(body.name_ko, 120);
  if (has('name_en')) f.name_en = cleanStr(body.name_en, 160);
  if (has('cas')) {
    const cas = cleanStr(body.cas, 20);
    if (cas && !isValidCas(cas)) throw new HttpError(400, 'CAS 번호 형식이 올바르지 않습니다. (예: 7647-14-5)');
    f.cas = cas;
  }
  if (has('formula')) f.formula = cleanStr(body.formula, 60);
  if (has('manufacturer')) f.manufacturer = cleanStr(body.manufacturer, 100);
  if (has('product_no')) f.product_no = cleanStr(body.product_no, 60);
  if (has('lot_no')) f.lot_no = cleanStr(body.lot_no, 60);
  if (has('purity')) f.purity = cleanStr(body.purity, 60);
  if (has('location')) f.location = cleanStr(body.location, 100);
  if (has('memo')) f.memo = cleanText(body.memo, 1000);
  if (has('remaining_value')) {
    const rv = toNum(body.remaining_value);
    if (rv !== null && !(rv >= 0 && rv < 1e9)) throw new HttpError(400, '현재 남은 양은 0 이상의 숫자여야 합니다.');
    f.initial_remaining = rv;
  }
  if (has('capacity_value') || has('capacity_unit')) {
    const v = toNum(body.capacity_value);
    const u = normUnit(body.capacity_unit);
    if (v !== null && !(v > 0 && v < 1e9)) throw new HttpError(400, '전체 용량은 0보다 큰 숫자여야 합니다.');
    if (v !== null && !u) throw new HttpError(400, '용량 단위는 g, kg, mg, mL, L 중에서 선택하세요.');
    f.capacity_value = v;
    f.capacity_unit = v === null ? null : u;
  }
  return f;
}

async function updateFields(id, f) {
  const cur = await db.get('reagents', id);
  if (!cur) throw new HttpError(404, '시약을 찾을 수 없습니다.');
  await db.put('reagents', { ...cur, ...f, updated_at: nowIso() });
}

async function settleStatusAfterManualEdit(id) {
  const r = await db.get('reagents', id);
  if (r && ['pending', 'retake', 'partial'].includes(r.ocr_status) && (r.name_ko || r.name_en || r.cas) && r.capacity_value > 0) {
    await db.put('reagents', { ...r, ocr_status: 'manual', ocr_note: null });
  }
}

async function listReagents(query) {
  const q = cleanStr(query.get('q'), 80);
  let list = await listRows();
  if (q) {
    const t = q.toLowerCase();
    const cols = ['name_ko', 'name_en', 'cas', 'manufacturer', 'product_no', 'location', 'memo', 'formula'];
    list = list.filter((r) => cols.some((c) => String(r[c] ?? '').toLowerCase().includes(t)));
  }
  list.sort((a, b) => b.id - a.id);
  list = list.slice(0, 2000);
  switch (query.get('filter')) {
    case 'retake': list = list.filter((r) => r.ocr_status === 'retake'); break;
    case 'partial': list = list.filter((r) => r.ocr_status === 'partial'); break;
    case 'nomsds': list = list.filter((r) => r.file_count === 0); break;
    case 'empty': list = list.filter((r) => r.remaining !== null && r.remaining <= 0); break;
    default: break;
  }
  return { reagents: list };
}

async function reagentDetail(id) {
  const r = await mustReagent(id);
  const [imgs, files, usage, sites] = await Promise.all([db.getByIndex('images', 'reagent_id', id), db.getByIndex('msds_files', 'reagent_id', id), db.getByIndex('usage', 'reagent_id', id), db.getAll('sites')]);
  const images = imgs.sort((a, b) => a.id - b.id).map((i) => ({ id: i.id, mime: i.mime, size: i.size }));
  const filesOut = files.sort((a, b) => a.id - b.id).map((f) => ({ id: f.id, filename: f.filename, size: f.size, source: f.source, mime: f.mime, created_at: f.created_at, library_id: f.library_id }));
  const usageOut = usage.sort((a, b) => (a.used_on < b.used_on ? 1 : a.used_on > b.used_on ? -1 : b.id - a.id))
    .map((u) => ({ id: u.id, used_on: u.used_on, grade: u.grade, experiment: u.experiment, amount: u.amount, note: u.note }));
  let bottles = [];
  if (r.group_id) {
    bottles = (await listRows((x) => x.group_id === r.group_id)).sort((a, b) => a.id - b.id)
      .map((b) => ({ id: b.id, lot_no: b.lot_no, location: b.location, capacity_value: b.capacity_value, capacity_unit: b.capacity_unit, used_amount: b.used_amount, remaining: b.remaining }));
  }
  const allKeys = [['cas', 'CAS', r.cas], ['name_ko', '한글 품명', r.name_ko], ['name_en', '영문 품명', r.name_en]].filter(([, , v]) => v);
  const search_links = sites.filter((x) => x.enabled).sort((a, b) => a.id - b.id).map((x) => ({
    site: x.name,
    vendor: x.vendor,
    links: allKeys.filter(([t]) => !x.query_types || x.query_types.split(',').includes(t)).map(([, label, v]) => ({
      label, query: v, google: !x.search_url,
      url: x.search_url ? x.search_url.replace('{q}', encodeURIComponent(v)) : `https://www.google.com/search?lr=lang_ko&q=${encodeURIComponent(`site:${x.host} MSDS ${v}`)}`,
    })),
  })).filter((x) => x.links.length);
  return { reagent: r, images, files: filesOut, usage: usageOut, bottles, search_links, preps: await Prep.prepsOfReagent(id) };
}

async function createReagent(body) {
  const f = readFields(body || {}, { partial: true });
  assertRemaining(f.capacity_value ?? null, f.capacity_unit ?? null, f.initial_remaining ?? null);
  const id = await db.add('reagents', blankReagent());
  if (Object.keys(f).length) {
    await updateFields(id, f);
    if (body?.import === true) {
      const hasId = !!(f.name_ko || f.name_en || f.cas);
      const hasCap = f.capacity_value > 0;
      const status = !hasId ? 'retake' : !hasCap ? 'partial' : 'ok';
      const cur = await db.get('reagents', id);
      await db.put('reagents', { ...cur, ocr_status: status, ocr_note: cleanText(body.note, 300) });
    } else {
      await settleStatusAfterManualEdit(id);
    }
    await autoLink(id);
  } else if (body?.import === true) {
    const cur = await db.get('reagents', id);
    await db.put('reagents', { ...cur, ocr_status: 'retake', ocr_note: cleanText(body.note, 300) || '라벨 정보를 읽지 못했습니다. 다시 촬영해 주세요.' });
  }
  return getReagent(id);
}

async function updateReagent(id, body) {
  const cur = await mustReagent(id);
  const f = readFields(body || {}, { partial: true });
  if ('initial_remaining' in f || 'capacity_value' in f || 'capacity_unit' in f) {
    assertRemaining(
      'capacity_value' in f ? f.capacity_value : cur.capacity_value,
      'capacity_unit' in f ? f.capacity_unit : cur.capacity_unit,
      'initial_remaining' in f ? f.initial_remaining : cur.initial_remaining,
      cur.logged_amount,
    );
  }
  await updateFields(id, f);
  await settleStatusAfterManualEdit(id);
  await autoLink(id);
  return getReagent(id);
}

async function deleteReagent(id) {
  const r = await db.get('reagents', id);
  if (!r) throw new HttpError(404, '시약을 찾을 수 없습니다.');
  const [imgs, files, usage] = await Promise.all([db.getByIndex('images', 'reagent_id', id), db.getByIndex('msds_files', 'reagent_id', id), db.getByIndex('usage', 'reagent_id', id)]);
  await db.delBlobs(imgs.flatMap((i) => [`img:${i.id}`, `thumb:${i.id}`]));
  for (const i of imgs) await db.del('images', i.id);
  for (const f of files) await db.del('msds_files', f.id);
  for (const u of usage) await db.del('usage', u.id);
  await Prep.dropReagentLinks(id);
  await db.del('reagents', id);
  return { ok: true };
}

async function addBottles(srcId, b = {}) {
  const v = toNum(b.capacity_value);
  if (!(v > 0 && v < 1e9)) throw new HttpError(400, '새 병의 용량을 0보다 큰 숫자로 입력해 주세요.');
  const unit = normUnit(b.capacity_unit);
  if (!unit) throw new HttpError(400, '용량 단위는 g, kg, mg, mL, L 중에서 선택하세요.');
  const count = b.count === undefined || b.count === '' ? 1 : Number(b.count);
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new HttpError(400, '병 수는 1~20 사이의 정수여야 합니다.');
  const lot = cleanStr(b.lot_no, 60);
  const loc = cleanStr(b.location, 100);
  const memo = cleanText(b.memo, 1000);
  const rem = toNum(b.remaining_value);
  assertRemaining(v, unit, rem);
  const src = await db.get('reagents', srcId);
  if (!src) throw new HttpError(404, '시약을 찾을 수 없습니다.');
  const gid = src.group_id || srcId;
  if (!src.group_id) await db.put('reagents', { ...src, group_id: gid });
  const srcFiles = await db.getByIndex('msds_files', 'reagent_id', srcId);
  const created = [];
  for (let i = 0; i < count; i += 1) {
    const nid = await db.add('reagents', {
      name_ko: src.name_ko, name_en: src.name_en, cas: src.cas, formula: src.formula, manufacturer: src.manufacturer, product_no: src.product_no, purity: src.purity,
      lot_no: lot, location: loc ?? src.location, memo, capacity_value: v, capacity_unit: unit, initial_remaining: rem, ocr_status: 'manual', ocr_note: null,
      msds_status: src.msds_status === 'searching' ? 'pending' : src.msds_status, msds_url: src.msds_url, msds_title: src.msds_title, msds_site: src.msds_site,
      msds_note: src.msds_note, msds_checked_at: src.msds_checked_at, group_id: gid, created_at: nowIso(), updated_at: nowIso(),
    });
    for (const f of srcFiles) {
      await db.add('msds_files', { reagent_id: nid, filename: f.filename, size: f.size, source: f.source, source_url: f.source_url, mime: f.mime, library_id: f.library_id, created_at: nowIso() });
    }
    created.push(nid);
    await autoLink(nid);
  }
  return { ids: created, group_id: gid };
}

/* ------------------------------------------------------------------ */
/* 사진 */
/* ------------------------------------------------------------------ */
async function head(blob, n = 16) { return new Uint8Array(await blob.slice(0, n).arrayBuffer()); }

async function makeThumb(blob) {
  try {
    const bmp = await createImageBitmap(blob);
    const size = 96;
    const side = Math.min(bmp.width, bmp.height);
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    c.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
    bmp.close?.();
    return await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.8));
  } catch { return null; }
}

async function addImage(id, blob, query) {
  await mustReagent(id);
  if (!(blob instanceof Blob) || !blob.size) throw new HttpError(400, '사진 파일이 비어 있습니다.');
  if (blob.size > 8 * 1024 * 1024) throw new HttpError(413, '사진 한 장은 8MB 이하여야 합니다.');
  const mime = sniffImage(await head(blob));
  if (!mime) throw new HttpError(400, 'JPG, PNG, WEBP 사진만 올릴 수 있습니다.');
  if (query.get('replace') === '1') {
    const old = await db.getByIndex('images', 'reagent_id', id);
    await db.delBlobs(old.flatMap((i) => [`img:${i.id}`, `thumb:${i.id}`]));
    for (const i of old) await db.del('images', i.id);
  }
  const n = (await db.getByIndex('images', 'reagent_id', id)).length;
  if (n >= MAX_IMAGES_PER_REAGENT) throw new HttpError(400, `시약 1병당 사진은 최대 ${MAX_IMAGES_PER_REAGENT}장입니다.`);
  const imgId = await db.add('images', { reagent_id: id, mime, size: blob.size, has_thumb: false, created_at: nowIso() });
  try {
    await db.putBlob(`img:${imgId}`, new Blob([blob], { type: mime }));
  } catch (e) { await db.del('images', imgId); throw e; }
  const th = await makeThumb(blob);
  if (th) { await db.putBlob(`thumb:${imgId}`, th); await db.put('images', { ...(await db.get('images', imgId)), has_thumb: true }); }
  return { id: imgId };
}

async function deleteImage(id) {
  await db.delBlobs([`img:${id}`, `thumb:${id}`]);
  await db.del('images', id);
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* AI 분석 */
/* ------------------------------------------------------------------ */
const busy = new Set();
async function exclusive(key, fn) {
  if (busy.has(key)) throw new HttpError(409, '이미 처리 중입니다. 잠시만 기다려 주세요.');
  busy.add(key);
  try { return await fn(); } finally { busy.delete(key); }
}

async function analyze(id) {
  await mustReagent(id);
  if (!geminiConfigured()) throw new HttpError(503, 'Gemini API 키가 아직 없습니다. 왼쪽 메뉴의 "설정·백업"에서 키를 입력해 주세요. 키 없이도 정보는 직접 입력할 수 있습니다.');
  const result = await exclusive(`analyze:${id}`, async () => {
    const imgs = (await db.getByIndex('images', 'reagent_id', id)).sort((a, b) => a.id - b.id).slice(0, MAX_IMAGES_PER_REAGENT);
    if (!imgs.length) throw new HttpError(400, '먼저 사진을 올려 주세요.');
    const list = [];
    for (const i of imgs) list.push({ mime: i.mime, blob: await db.getBlob(`img:${i.id}`) });
    try { return await identifyReagent(list); } catch (err) { throw new HttpError(502, err.message || '사진 인식 중 오류가 발생했습니다.'); }
  });
  const f = {};
  for (const [k, v] of Object.entries(result.fields)) if (v !== null) f[k] = v;
  const cur = await db.get('reagents', id);
  await db.put('reagents', { ...cur, ...f, ocr_status: result.ocr_status, ocr_note: result.ocr_note, updated_at: nowIso() });
  await autoLink(id, { ai: true });
  return getReagent(id);
}

/* ------------------------------------------------------------------ */
/* 같은 시약의 기존 사진 재사용 */
/* ------------------------------------------------------------------ */
async function sharedImages(id) {
  const me = await mustReagent(id);
  const lc = (v) => (v ? String(v).toLowerCase() : null);
  const [rs, imgs] = await Promise.all([db.getAll('reagents'), db.getAll('images')]);
  const same = new Map();
  for (const r of rs) {
    if (r.id === me.id) continue;
    if ((me.cas && r.cas === me.cas) || (me.name_ko && lc(r.name_ko) === lc(me.name_ko)) || (me.name_en && lc(r.name_en) === lc(me.name_en))) same.set(r.id, r);
  }
  const list = imgs.filter((i) => same.has(i.reagent_id)).sort((a, b) => b.reagent_id - a.reagent_id || a.id - b.id).slice(0, 24);
  return { images: list.map((i) => { const r = same.get(i.reagent_id); return { id: i.id, reagent_id: i.reagent_id, name_ko: r.name_ko, name_en: r.name_en, lot_no: r.lot_no, location: r.location, has_thumb: !!i.has_thumb }; }) };
}

async function copyImages(id, body) {
  await mustReagent(id);
  const ids = [...new Set((Array.isArray(body?.image_ids) ? body.image_ids : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0).slice(0, MAX_IMAGES_PER_REAGENT);
  if (!ids.length) throw new HttpError(400, '가져올 사진을 선택해 주세요.');
  const have = (await db.getByIndex('images', 'reagent_id', id)).length;
  if (have + ids.length > MAX_IMAGES_PER_REAGENT) {
    throw new HttpError(400, `시약 1병당 사진은 최대 ${MAX_IMAGES_PER_REAGENT}장입니다. 현재 ${have}장이라 ${Math.max(0, MAX_IMAGES_PER_REAGENT - have)}장까지 가져올 수 있습니다.`);
  }
  let copied = 0;
  for (const src of ids) {
    const m = await db.get('images', src);
    if (!m || m.reagent_id === id) continue;
    const full = await db.getBlob(`img:${src}`);
    if (!full) continue;
    const nid = await db.add('images', { reagent_id: id, mime: m.mime, size: m.size, has_thumb: false, created_at: nowIso() });
    try {
      await db.putBlob(`img:${nid}`, full);
      const th = await db.getBlob(`thumb:${src}`);
      if (th) { await db.putBlob(`thumb:${nid}`, th); await db.put('images', { ...(await db.get('images', nid)), has_thumb: true }); }
      copied++;
    } catch (e) { await db.del('images', nid); await db.delBlobs([`img:${nid}`, `thumb:${nid}`]); throw e; }
  }
  return { copied };
}

/* ------------------------------------------------------------------ */
/* 검색 참고사이트 */
/* ------------------------------------------------------------------ */
const siteOut = (s) => ({ id: s.id, name: s.name, url: s.url, host: s.host, vendor: s.vendor, memo: s.memo, enabled: s.enabled, search_url: s.search_url, query_types: s.query_types, created_at: s.created_at });

async function siteDup(url, exceptId) {
  const all = await db.getAll('sites');
  return all.some((x) => x.url === url && x.id !== exceptId);
}

/* ------------------------------------------------------------------ */
/* MSDS 도서관 */
/* ------------------------------------------------------------------ */
const FILE_EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const safeName = (n, mime) => {
  const ext = FILE_EXT[mime];
  let name = (cleanStr(n, 150) || `msds.${ext}`).replace(/[\\/:*?"<>|]/g, '_');
  if (!new RegExp(`\\.${ext === 'jpg' ? '(jpe?g)' : ext}$`, 'i').test(name)) name += `.${ext}`;
  return name;
};
const safeUrl = (u) => { const v = cleanStr(u, 500); return v && /^https?:\/\//i.test(v) ? v : null; };

async function sniffMsds(blob) {
  const h = await head(blob);
  return isPdf(h) ? 'application/pdf' : sniffImage(h);
}

async function registerLibrary(blob, { filename, folder = null, mime, sourceUrl = null, fallback = {} }) {
  const hash = await sha256(blob);
  const found = (await db.getByIndex('library', 'sha256', hash))[0];
  if (found) return { id: found.id, created: false };
  const meta = await extractMeta(blob, { filename, folder, mime, fallback });
  const text = buildSearchText(meta, { filename, folder });
  const row = {
    filename, size: blob.size, sha256: hash, mime, title_ko: cleanStr(meta.title_ko, 150), title_en: cleanStr(meta.title_en, 150), cas: meta.cas,
    cas_list: meta.cas_list.join(' ') || null, manufacturer: cleanStr(meta.manufacturer, 80), supplier: cleanStr(meta.supplier, 80), revised_on: meta.revised_on,
    source_url: sourceUrl, folder_hint: cleanStr(folder, 300), search_text: text, created_at: nowIso(),
  };
  const id = await db.add('library', row);
  try { await db.putBlob(`lib:${id}`, new Blob([blob], { type: mime })); } catch (e) { await db.del('library', id); throw e; }
  return { id, created: true, extracted: meta.extracted };
}

async function libRows() {
  const [rows, files] = await Promise.all([db.getAll('library'), db.getAll('msds_files')]);
  const links = new Map();
  for (const f of files) if (f.library_id) links.set(f.library_id, (links.get(f.library_id) || 0) + 1);
  return rows.sort((a, b) => a.id - b.id).map((l) => ({
    id: l.id, filename: l.filename, size: l.size, mime: l.mime, title_ko: l.title_ko, title_en: l.title_en, cas: l.cas, cas_list: l.cas_list, manufacturer: l.manufacturer,
    supplier: l.supplier, revised_on: l.revised_on, source_url: l.source_url, search_text: l.search_text, created_on: ymdSeoul(l.created_at), link_count: links.get(l.id) || 0,
  }));
}
const libPublic = ({ search_text: _s, ...row }) => row;

async function libraryList(query) {
  const q = cleanStr(query.get('q'), 100) || '';
  const cas = cleanStr(query.get('cas'), 40);
  const maker = cleanStr(query.get('maker'), 60);
  const limit = Math.min(Math.max(Number(query.get('limit')) || 50, 1), 200);
  const offset = Math.max(Number(query.get('offset')) || 0, 0);
  const rows = await libRows();
  let list;
  if (q || cas) list = rankLibrary(rows, { q, cas, maker }).map(({ row, score, match }) => ({ ...row, score, match }));
  else list = [...rows].sort((a, b) => String(a.title_ko || a.title_en || '').localeCompare(String(b.title_ko || b.title_en || ''), 'ko') || a.id - b.id);
  return { all: rows.length, total: list.length, items: list.slice(offset, offset + limit).map(libPublic) };
}

async function libraryUpload(blob, query) {
  if (!(blob instanceof Blob) || !blob.size) throw new HttpError(400, '파일이 비어 있습니다.');
  if (blob.size > 15 * 1024 * 1024) throw new HttpError(413, 'MSDS 파일은 15MB 이하여야 합니다.');
  const mime = await sniffMsds(blob);
  if (!mime) throw new HttpError(400, 'PDF 또는 이미지(JPG, PNG, WEBP) 파일이 아닙니다.');
  const out = await registerLibrary(blob, { filename: safeName(query.get('filename'), mime), folder: cleanStr(query.get('folder'), 300), mime, sourceUrl: safeUrl(query.get('source_url')) });
  return { id: out.id, duplicate: !out.created };
}

async function libraryUpdate(id, b = {}) {
  const cur = await db.get('library', id);
  if (!cur) throw new HttpError(404, '파일을 찾을 수 없습니다.');
  const cas = cleanStr(b.cas, 20);
  if (cas && !isValidCas(cas)) throw new HttpError(400, 'CAS 번호 형식이 올바르지 않습니다. (예: 7647-01-0)');
  const list = [];
  for (const c of String(b.cas_list || '').split(/[\s,;]+/).filter(Boolean)) {
    if (!isValidCas(c)) throw new HttpError(400, `"${cleanStr(c, 20)}" 는 올바른 CAS 번호가 아닙니다.`);
    if (!list.includes(c)) list.push(c);
  }
  if (cas && !list.includes(cas)) list.unshift(cas);
  const revised = cleanStr(b.revised_on, 10);
  if (revised && !validDate(revised)) throw new HttpError(400, '개정일 형식이 올바르지 않습니다. (예: 2025-07-26)');
  const m = { title_ko: cleanStr(b.title_ko, 150), title_en: cleanStr(b.title_en, 150), cas, cas_list: list, manufacturer: cleanStr(b.manufacturer, 80), supplier: cleanStr(b.supplier, 80) };
  const text = buildSearchText(m, { filename: cur.filename, folder: cur.folder_hint });
  await db.put('library', { ...cur, ...m, cas_list: list.join(' ') || null, revised_on: revised || null, source_url: safeUrl(b.source_url), search_text: text });
  return { ok: true };
}

async function libraryDelete(id) {
  const n = (await db.getByIndex('msds_files', 'library_id', id)).length;
  if (n > 0) throw new HttpError(409, `이 MSDS 는 시약 ${n}개에 연결되어 있어 삭제할 수 없습니다. 시약에서 연결을 먼저 해제하세요.`);
  const cur = await db.get('library', id);
  if (!cur) throw new HttpError(404, '파일을 찾을 수 없습니다.');
  await db.delBlobs([`lib:${id}`]);
  await db.del('library', id);
  return { ok: true };
}

async function linkLibrary(reagentId, libId) {
  await mustReagent(reagentId);
  const dup = (await db.getByIndex('msds_files', 'reagent_id', reagentId)).find((f) => f.library_id === libId);
  if (dup) return { id: dup.id, duplicate: true };
  if ((await db.getByIndex('msds_files', 'reagent_id', reagentId)).length >= 20) throw new HttpError(400, '시약 1병당 MSDS 파일은 최대 20개입니다.');
  const lib = await db.get('library', libId);
  if (!lib) throw new HttpError(404, '도서관에서 파일을 찾을 수 없습니다.');
  const id = await db.add('msds_files', { reagent_id: reagentId, filename: lib.filename, size: lib.size, source: 'library', source_url: lib.source_url, mime: lib.mime, library_id: libId, created_at: nowIso() });
  return { id };
}

async function uploadMsdsFile(reagentId, blob, query) {
  const reagent = await mustReagent(reagentId);
  if (!(blob instanceof Blob) || !blob.size) throw new HttpError(400, '파일이 비어 있습니다.');
  if (blob.size > 15 * 1024 * 1024) throw new HttpError(413, 'MSDS 파일은 15MB 이하여야 합니다.');
  const mime = await sniffMsds(blob);
  if (!mime) throw new HttpError(400, 'PDF 또는 이미지(JPG, PNG, WEBP) 파일만 올릴 수 있습니다.');
  const n = (await db.getByIndex('msds_files', 'reagent_id', reagentId)).length;
  if (n >= 20) throw new HttpError(400, '시약 1병당 MSDS 파일은 최대 20개입니다.');
  const reg = await registerLibrary(blob, {
    filename: safeName(query.get('filename'), mime), mime,
    fallback: { title_ko: reagent.name_ko, title_en: reagent.name_en, cas: isValidCas(reagent.cas) ? reagent.cas : null, manufacturer: reagent.manufacturer },
  });
  const dup = (await db.getByIndex('msds_files', 'reagent_id', reagentId)).find((f) => f.library_id === reg.id);
  if (dup) return { id: dup.id, duplicate: true };
  const lib = await db.get('library', reg.id);
  const id = await db.add('msds_files', { reagent_id: reagentId, filename: lib.filename, size: lib.size, source: 'upload', source_url: null, mime: lib.mime, library_id: lib.id, created_at: nowIso() });
  return { id };
}

/* ------------------------------------------------------------------ */
/* 사용 기록 */
/* ------------------------------------------------------------------ */
async function addUsage(id, b = {}) {
  const usedOn = String(b.used_on || '');
  if (!validDate(usedOn)) throw new HttpError(400, '사용 날짜를 올바르게 입력하세요.');
  const experiment = cleanStr(b.experiment, 300);
  if (!experiment) throw new HttpError(400, '실험 내용을 입력하세요.');
  const amount = toNum(b.amount);
  if (!(amount > 0) || amount >= 1e9) throw new HttpError(400, '사용량은 0보다 큰 숫자여야 합니다.');
  return exclusive(`usage:${id}`, async () => {
    const r = await db.get('reagents', id);
    if (!r) throw new HttpError(404, '시약을 찾을 수 없습니다.');
    const start = r.initial_remaining ?? r.capacity_value;
    if (start === null || start === undefined) throw new HttpError(400, '전체 용량(또는 현재 남은 양)을 먼저 입력해야 사용량을 기록할 수 있습니다.');
    const used = (await db.getByIndex('usage', 'reagent_id', id)).reduce((s, u) => s + u.amount, 0);
    const remaining = round3(start - used);
    if (amount > remaining + 0.0005) throw new HttpError(400, `남은 양(${remaining})보다 많이 사용할 수 없습니다.`);
    await db.add('usage', { reagent_id: id, used_on: usedOn, grade: cleanStr(b.grade, 30), experiment, amount, note: cleanStr(b.note, 200), created_at: nowIso() });
    return getReagent(id);
  });
}

async function deleteUsage(id) {
  const u = await db.get('usage', id);
  if (!u) throw new HttpError(404, '기록을 찾을 수 없습니다.');
  await db.del('usage', id);
  return getReagent(u.reagent_id);
}

async function usageList(query) {
  const rid = Number(query.get('reagent')) || 0;
  const [usage, rs] = await Promise.all([db.getAll('usage'), db.getAll('reagents')]);
  const byId = new Map(rs.map((r) => [r.id, r]));
  const out = usage.filter((u) => !rid || u.reagent_id === rid).filter((u) => byId.has(u.reagent_id))
    .sort((a, b) => (a.used_on < b.used_on ? 1 : a.used_on > b.used_on ? -1 : b.id - a.id)).slice(0, 3000)
    .map((u) => { const r = byId.get(u.reagent_id); return { id: u.id, reagent_id: u.reagent_id, used_on: u.used_on, grade: u.grade, experiment: u.experiment, amount: u.amount, note: u.note, name_ko: r.name_ko, name_en: r.name_en, cas: r.cas, unit: r.capacity_unit }; });
  return { usage: out };
}

/* ------------------------------------------------------------------ */
/* CSV (엑셀에서 한글이 깨지지 않도록 BOM 포함) */
/* ------------------------------------------------------------------ */
function csvBlob(header, rows) {
  const lines = [header.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))];
  return new Blob([`\ufeff${lines.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' });
}

export async function exportCsv(kind) {
  if (kind === 'reagents') {
    const rows = (await listRows()).sort((a, b) => a.id - b.id);
    return { name: 'reagent-ledger.csv', blob: csvBlob(
      ['번호', '품명(한글)', '품명(영문)', 'CAS', '제조사', '제품번호', '순도/등급', '단위', '전체용량', '등록 시 남은 양', '사용량 합계', '남은 양', '보관 장소', 'MSDS 파일 수'],
      rows.map((r) => [r.id, r.name_ko, r.name_en, r.cas, r.manufacturer, r.product_no, r.purity, r.capacity_unit, r.capacity_value, r.initial_remaining, r.used_amount, r.remaining, r.location, r.file_count]),
    ) };
  }
  const u = (await usageList(new URLSearchParams('reagent=0'))).usage.sort((a, b) => (a.used_on < b.used_on ? -1 : a.used_on > b.used_on ? 1 : a.id - b.id));
  return { name: 'reagent-usage.csv', blob: csvBlob(
    ['날짜', '시약번호', '품명(한글)', '품명(영문)', 'CAS', '학년', '실험 내용', '사용량', '단위', '비고'],
    u.map((r) => [r.used_on, r.reagent_id, r.name_ko, r.name_en, r.cas, r.grade, r.experiment, r.amount, r.unit, r.note]),
  ) };
}

/* ------------------------------------------------------------------ */
/* 파일(사진·MSDS) 꺼내기 — 화면이 blob 주소를 만들 때 쓴다 */
/* ------------------------------------------------------------------ */
export async function getFile(kind, id) {
  if (kind === 'img' || kind === 'thumb') {
    const m = await db.get('images', id);
    if (!m) throw new HttpError(404, '사진을 찾을 수 없습니다.');
    if (kind === 'thumb') { const t = await db.getBlob(`thumb:${id}`); if (t) return { blob: t, filename: `thumb-${id}.jpg`, mime: 'image/jpeg' }; }
    const b = await db.getBlob(`img:${id}`);
    if (!b) throw new HttpError(404, '사진 파일을 찾을 수 없습니다.');
    return { blob: b, filename: `photo-${id}`, mime: m.mime };
  }
  let libId = id;
  if (kind === 'msds') {
    const f = await db.get('msds_files', id);
    if (!f || !f.library_id) throw new HttpError(404, '파일을 찾을 수 없습니다.');
    libId = f.library_id;
  }
  const l = await db.get('library', libId);
  const b = l && await db.getBlob(`lib:${libId}`);
  if (!b) throw new HttpError(404, '파일을 찾을 수 없습니다.');
  return { blob: b, filename: l.filename, mime: l.mime };
}

/* ------------------------------------------------------------------ */
/* 라우터 */
/* ------------------------------------------------------------------ */
export async function request(path, { method = 'GET', body, raw } = {}) {
  const u = new URL(path, 'http://local');
  const p = u.pathname;
  const q = u.searchParams;
  const m = (re) => p.match(re);
  let g;

  if (p === '/api/auth/status') return { setup: true, loggedIn: true, aiConfigured: geminiConfigured() };

  if (p === '/api/reagents') {
    if (method === 'GET') return listReagents(q);
    if (method === 'POST') return createReagent(body);
  }
  if ((g = m(/^\/api\/reagents\/(\d+)$/))) {
    const id = numId(g[1]);
    if (method === 'GET') return reagentDetail(id);
    if (method === 'PUT') return updateReagent(id, body);
    if (method === 'DELETE') return deleteReagent(id);
  }
  if ((g = m(/^\/api\/reagents\/(\d+)\/(bottles|images|analyze|msds-files|usage)$/))) {
    const id = numId(g[1]);
    const what = g[2];
    if (what === 'bottles' && method === 'POST') return addBottles(id, body);
    if (what === 'images' && method === 'POST') return addImage(id, raw, q);
    if (what === 'analyze' && method === 'POST') return analyze(id);
    if (what === 'msds-files' && method === 'POST') return uploadMsdsFile(id, raw, q);
    if (what === 'usage' && method === 'POST') return addUsage(id, body);
  }
  if ((g = m(/^\/api\/reagents\/(\d+)\/library\/(\d+)$/)) && method === 'POST') return linkLibrary(numId(g[1]), numId(g[2]));
  if ((g = m(/^\/api\/reagents\/(\d+)\/shared-images$/)) && method === 'GET') return sharedImages(numId(g[1]));
  if ((g = m(/^\/api\/reagents\/(\d+)\/images\/copy$/)) && method === 'POST') return copyImages(numId(g[1]), body);
  if ((g = m(/^\/api\/reagents\/(\d+)\/prep$/)) && method === 'POST') { const id = numId(g[1]); await mustReagent(id); return Prep.addManual(id, numId(body?.item_id)); }
  if ((g = m(/^\/api\/reagents\/(\d+)\/prep\/rematch$/)) && method === 'POST') {
    const id = numId(g[1]); await mustReagent(id);
    const made = await exclusive(`prep:${id}`, () => Prep.linkReagent(id, { ai: true }));
    return { made };
  }
  if ((g = m(/^\/api\/reagents\/(\d+)\/prep\/(\d+)$/)) && method === 'DELETE') return Prep.removeLink(numId(g[1]), numId(g[2]));

  if (p === '/api/prep/sources') {
    if (method === 'GET') return Prep.listSources();
    if (method === 'POST') return Prep.uploadSource(raw, q, extractDocText);
  }
  if ((g = m(/^\/api\/prep\/sources\/(\d+)$/)) && method === 'DELETE') return Prep.deleteSource(numId(g[1]));
  if ((g = m(/^\/api\/prep\/sources\/(\d+)\/items$/)) && method === 'GET') return Prep.sourceItems(numId(g[1]));
  if ((g = m(/^\/api\/prep\/items\/(\d+)$/))) {
    if (method === 'PUT') return Prep.updateItem(numId(g[1]), body);
    if (method === 'DELETE') return Prep.deleteItem(numId(g[1]));
  }
  if (p === '/api/prep/search' && method === 'GET') return Prep.searchItems(q.get('q'));
  if (p === '/api/prep/relink' && method === 'POST') return Prep.startRelink();
  if ((g = m(/^\/api\/images\/(\d+)$/)) && method === 'DELETE') return deleteImage(numId(g[1]));
  if (m(/^\/api\/images\/(\d+)\/thumb$/) && method === 'PUT') return { ok: true };   // 미리보기는 사진을 올릴 때 이미 만들어 둔다
  if ((g = m(/^\/api\/msds-files\/(\d+)$/)) && method === 'DELETE') { await db.del('msds_files', numId(g[1])); return { ok: true }; }

  if (p === '/api/sites') {
    if (method === 'GET') return { sites: (await db.getAll('sites')).sort((a, b) => a.id - b.id).map(siteOut), max: MAX_SITES };
    if (method === 'POST') {
      const s = parseSiteInput(body);
      if ((await db.count('sites')) >= MAX_SITES) throw new HttpError(400, `참고사이트는 최대 ${MAX_SITES}개까지 등록할 수 있습니다.`);
      if (await siteDup(s.url)) throw new HttpError(409, '이미 등록된 주소입니다.');
      const id = await db.add('sites', { name: s.name, url: s.url, host: s.host, vendor: s.vendor, memo: s.memo, enabled: s.enabled, search_url: s.search_url, query_types: s.query_types, created_at: nowIso() });
      return siteOut(await db.get('sites', id));
    }
  }
  if ((g = m(/^\/api\/sites\/(\d+)$/))) {
    const id = numId(g[1]);
    const cur = await db.get('sites', id);
    if (!cur) throw new HttpError(404, '사이트를 찾을 수 없습니다.');
    if (method === 'PUT') {
      const s = parseSiteInput(body, { partial: true });
      if (await siteDup(s.url, id)) throw new HttpError(409, '이미 등록된 주소입니다.');
      await db.put('sites', { ...cur, name: s.name, url: s.url, host: s.host, vendor: s.vendor, memo: s.memo, enabled: s.enabled ?? cur.enabled, search_url: s.search_url, query_types: s.query_types });
      return siteOut(await db.get('sites', id));
    }
    if (method === 'PATCH') {
      if (typeof body?.enabled !== 'boolean') throw new HttpError(400, '잘못된 요청입니다.');
      await db.put('sites', { ...cur, enabled: body.enabled });
      return siteOut(await db.get('sites', id));
    }
    if (method === 'DELETE') { await db.del('sites', id); return { ok: true }; }
  }

  if (p === '/api/library') {
    if (method === 'GET') return libraryList(q);
    if (method === 'POST') return libraryUpload(raw, q);
  }
  if ((g = m(/^\/api\/library\/(\d+)$/))) {
    const id = numId(g[1]);
    if (method === 'PUT') return libraryUpdate(id, body);
    if (method === 'DELETE') return libraryDelete(id);
  }

  if ((g = m(/^\/api\/usage\/(\d+)$/)) && method === 'DELETE') return deleteUsage(numId(g[1]));
  if (p === '/api/usage' && method === 'GET') return usageList(q);

  throw new HttpError(404, '찾을 수 없는 요청입니다.');
}
