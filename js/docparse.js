// hwpx / xlsx 에서 글자만 뽑는 작은 해석기 (브라우저용, 외부 라이브러리 없음). zip 은 js/zip.js 가 읽는다.
import { readZip } from './zip.js';
import { HttpError } from './util.js';

const MAX_ENTRY_BYTES = 40 * 1024 * 1024;
const MAX_TEXT_CHARS = 400_000;

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, g) => {
    if (g[0] === '#') {
      const code = g[1].toLowerCase() === 'x' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
      return Number.isFinite(code) && code > 31 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
    }
    return ENT[g.toLowerCase()] ?? '';
  });
}
const strip = (s) => decode(s.replace(/<[^>]*>/g, ''));
const sortNatural = (a, b) => (a.length - b.length) || (a < b ? -1 : a > b ? 1 : 0);

async function openZip(file) {
  let entries;
  try { entries = await readZip(file); } catch (e) { throw new HttpError(400, `올바른 hwpx/xlsx 파일이 아닙니다. (${e.message})`); }
  const map = new Map(entries.map((e) => [e.name, e]));
  return {
    names: entries.map((e) => e.name),
    async text(name) {
      const e = map.get(name);
      if (!e) return null;
      if (e.size > MAX_ENTRY_BYTES) throw new HttpError(400, '파일 안의 내용이 너무 큽니다.');
      return (await e.blob()).text();
    },
  };
}

async function hwpxText(file) {
  const zip = await openZip(file);
  const sections = zip.names.filter((n) => /^Contents\/section\d+\.xml$/i.test(n)).sort(sortNatural);
  if (!sections.length) throw new HttpError(400, 'hwpx 본문(Contents/section*.xml)을 찾지 못했습니다. 한글에서 "다른 이름으로 저장 → HWPX"로 저장한 파일인지 확인해 주세요.');
  const out = [];
  for (const name of sections) {
    let x = (await zip.text(name)) || '';
    x = x.replace(/<(?:\w+:)?tc\b[\s\S]*?<\/(?:\w+:)?tc>/g, (m) => {
      const paras = m.replace(/<(?:\w+:)?(?:lineBreak|tab)\b[^>]*\/>/g, ' ').split(/<\/(?:\w+:)?p>/).map((q) => strip(q).trim()).filter(Boolean);
      return `${paras.join(' / ')}\t`;
    });
    x = x.replace(/<\/(?:\w+:)?tr>/g, '\n').replace(/<\/(?:\w+:)?p>/g, '\n').replace(/<(?:\w+:)?lineBreak\b[^>]*\/>/g, ' ');
    out.push(`[본문 ${out.length + 1}]`, strip(x));
  }
  return out.join('\n');
}

function colIndex(ref) {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref || '');
  if (!m) return null;
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { col: c - 1, row: Number(m[2]) };
}

async function xlsxText(file) {
  const zip = await openZip(file);
  const wb = await zip.text('xl/workbook.xml');
  if (!wb) throw new HttpError(400, '엑셀(xlsx) 파일 구조를 읽지 못했습니다. .xls 파일이면 xlsx 로 다시 저장해 주세요.');
  const rels = (await zip.text('xl/_rels/workbook.xml.rels')) || '';
  const relTarget = new Map();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]*)"/.exec(m[0])?.[1];
    const t = /\bTarget="([^"]*)"/.exec(m[0])?.[1];
    if (id && t) relTarget.set(id, t.startsWith('/') ? t.slice(1) : `xl/${t}`);
  }
  const shared = [];
  const ss = await zip.text('xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si\b[\s\S]*?<\/si>/g)) shared.push(strip(m[0].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')));

  const out = [];
  let total = 0;
  const sheets = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: decode(/\bname="([^"]*)"/.exec(m[0])?.[1] || ''),
    path: relTarget.get(/\br:id="([^"]*)"/.exec(m[0])?.[1] || ''),
  }));
  for (const sh of sheets) {
    const xml = sh.path ? await zip.text(sh.path) : null;
    if (!xml) continue;
    const grid = new Map();
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1];
        const pos = colIndex(/\br="([^"]*)"/.exec(attrs)?.[1]);
        if (!pos || !cm[2]) continue;
        const t = /\bt="([^"]*)"/.exec(attrs)?.[1];
        let v = null;
        if (t === 'inlineStr') v = strip(cm[2]);
        else {
          const raw = /<v>([\s\S]*?)<\/v>/.exec(cm[2])?.[1];
          if (raw !== undefined) v = t === 's' ? (shared[Number(raw)] ?? '') : decode(raw);
        }
        v = (v ?? '').replace(/\s+/g, ' ').trim();
        if (!v) continue;
        if (!grid.has(pos.row)) grid.set(pos.row, new Map());
        grid.get(pos.row).set(pos.col, v);
      }
    }
    for (const mm of xml.matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+\d+):([A-Z]+\d+)"/g)) {
      const a = colIndex(mm[1]); const b = colIndex(mm[2]);
      const v = a && grid.get(a.row)?.get(a.col);
      if (!a || !b || !v || (b.row - a.row + 1) * (b.col - a.col + 1) > 5000) continue;
      for (let r = a.row; r <= b.row; r++) for (let c = a.col; c <= b.col; c++) {
        if (!grid.has(r)) grid.set(r, new Map());
        if (!grid.get(r).has(c)) grid.get(r).set(c, v);
      }
    }
    out.push(`[시트: ${sh.name}]`);
    for (const r of [...grid.keys()].sort((x, y) => x - y)) {
      const row = grid.get(r);
      const maxC = Math.max(...row.keys());
      const cells = [];
      for (let c = 0; c <= maxC; c++) cells.push(row.get(c) ?? '');
      const line = cells.join('\t');
      total += line.length;
      out.push(line);
      if (total > MAX_TEXT_CHARS) break;
    }
  }
  return out.join('\n');
}

/** File/Blob + 파일 이름 → { kind, text } */
export async function extractDocText(file, filename) {
  if (!file || !file.size || file.size < 22) throw new HttpError(400, '파일이 비어 있습니다.');
  const ext = (/\.([a-z0-9]+)$/i.exec(filename || '')?.[1] || '').toLowerCase();
  if (ext === 'hwp') throw new HttpError(400, '옛 형식(.hwp)은 읽을 수 없습니다. 한글에서 "다른 이름으로 저장" → 파일 형식 "HWPX"로 저장해 올려 주세요.');
  if (ext === 'xls') throw new HttpError(400, '옛 형식(.xls)은 읽을 수 없습니다. 엑셀에서 .xlsx 로 다시 저장해 올려 주세요.');
  const sig = new DataView(await file.slice(0, 4).arrayBuffer());
  if (sig.getUint32(0, true) !== 0x04034b50) throw new HttpError(400, 'hwpx 또는 xlsx 파일만 올릴 수 있습니다.');
  let kind = ext;
  if (kind !== 'hwpx' && kind !== 'xlsx') {
    const names = (await openZip(file)).names;
    kind = names.some((n) => n.startsWith('Contents/section')) ? 'hwpx' : names.includes('xl/workbook.xml') ? 'xlsx' : '';
  }
  if (kind !== 'hwpx' && kind !== 'xlsx') throw new HttpError(400, 'hwpx 또는 xlsx 파일만 올릴 수 있습니다.');
  let text;
  try {
    text = kind === 'hwpx' ? await hwpxText(file) : await xlsxText(file);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, '파일을 읽지 못했습니다. 손상되었거나 암호가 걸린 파일일 수 있습니다.');
  }
  text = text.replace(/[ \u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length < 5) throw new HttpError(400, '파일에서 글자를 찾지 못했습니다.');
  return { kind, text: text.slice(0, MAX_TEXT_CHARS) };
}
