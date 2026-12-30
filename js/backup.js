// 백업/복원. 모든 데이터(시약·사진·MSDS 파일·사용 기록·사이트)를 zip 하나로 묶는다.
//   data.json            표(메타 정보) 전체
//   photos/<번호>.jpg    시약병 사진 / thumbs/<번호>.jpg 미리보기
//   msds-library/<번호>_<파일이름>   MSDS 파일 (압축을 풀면 원본 PDF 를 그대로 꺼낼 수 있음)
//   읽어보세요.txt        설명
// Gemini 키는 백업에 넣지 않는다 (다른 사람에게 파일을 건네도 키가 새지 않도록).
import * as db from './db.js';
import { makeZip, readZip } from './zip.js';

const FORMAT = 'msds-local-backup';
const VERSION = 1;
const LAST_KEY = 'msds.lastBackup';

const pad = (n) => String(n).padStart(2, '0');
export function backupFileName(d = new Date()) {
  return `msds-backup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`;
}

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const cleanFile = (s) => String(s || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120);

export async function dataCounts() {
  const [reagents, images, library, usage] = await Promise.all(['reagents', 'images', 'library', 'usage'].map((t) => db.count(t)));
  return { reagents, images, library, usage };
}

export function lastBackup() {
  try { const v = JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); return v && v.at ? v : null; } catch { return null; }
}
export function markBackup(info = {}) {
  try { localStorage.setItem(LAST_KEY, JSON.stringify({ at: new Date().toISOString(), ...info })); } catch { /* 무시 */ }
  db.setMeta('lastBackup', { at: new Date().toISOString(), ...info }).catch(() => {});
}
/** 마지막 백업 이후 며칠인지. 백업한 적이 없으면 null */
export function daysSinceBackup() {
  const l = lastBackup();
  if (!l) return null;
  return Math.floor((Date.now() - new Date(l.at).getTime()) / 86_400_000);
}

export async function createBackup(onProgress = () => {}) {
  const tables = {};
  for (const t of db.TABLES) tables[t] = await db.getAll(t);
  const counts = { reagents: tables.reagents.length, images: tables.images.length, library: tables.library.length, usage: tables.usage.length };
  const entries = [];
  entries.push({ name: 'data.json', data: JSON.stringify({ format: FORMAT, version: VERSION, created_at: new Date().toISOString(), counts, tables }) });
  entries.push({ name: '읽어보세요.txt', data: [
    '시약 MSDS 관리 — 백업 파일', '',
    '이 파일은 앱의 "설정·백업" 화면에서 "복원"으로 되돌릴 수 있습니다.',
    '압축을 풀어 msds-library 폴더의 PDF 를 그대로 꺼내 쓸 수도 있습니다.',
    'photos 폴더에는 시약병 사진이 들어 있습니다.',
    '학교 시약 정보가 들어 있으니 개인 공유 폴더에 두지 말고 학교 계정 드라이브 등 안전한 곳에 보관하세요.',
  ].join('\r\n') });
  let n = 0;
  const total = tables.images.length * 2 + tables.library.length;
  const step = () => { n += 1; if (n % 10 === 0) onProgress(`파일 모으는 중… ${n}/${total}`); };
  for (const i of tables.images) {
    const b = await db.getBlob(`img:${i.id}`); if (b) entries.push({ name: `photos/${i.id}.${EXT[i.mime] || 'jpg'}`, data: b }); step();
    const t = await db.getBlob(`thumb:${i.id}`); if (t) entries.push({ name: `thumbs/${i.id}.jpg`, data: t }); step();
  }
  for (const l of tables.library) {
    const b = await db.getBlob(`lib:${l.id}`); if (b) entries.push({ name: `msds-library/${l.id}_${cleanFile(l.filename)}`, data: b }); step();
  }
  onProgress('압축 파일 만드는 중…');
  const blob = await makeZip(entries, (i, t) => onProgress(`압축 파일 만드는 중… ${i}/${t}`));
  return { blob, name: backupFileName(), counts, bytes: blob.size };
}

/** 백업 zip 의 내용만 미리 읽어 보여 준다 (아직 바꾸지 않음) */
export async function inspectBackup(file) {
  const entries = await readZip(file);
  const dj = entries.find((e) => e.name === 'data.json');
  if (!dj) throw new Error('이 앱의 백업 파일이 아닙니다. (data.json 이 없습니다)');
  let data;
  try { data = JSON.parse(await (await dj.blob()).text()); } catch { throw new Error('백업 파일의 내용이 손상되었습니다.'); }
  if (data.format !== FORMAT) throw new Error('이 앱의 백업 파일이 아닙니다.');
  if (data.version > VERSION) throw new Error('더 새로운 버전의 앱에서 만든 백업입니다. 앱을 최신으로 업데이트해 주세요.');
  return { entries, data };
}

export async function restoreBackup(file, onProgress = () => {}) {
  const { entries, data } = await inspectBackup(file);
  const byName = new Map(entries.map((e) => [e.name, e]));
  onProgress('기존 데이터 지우는 중…');
  await db.wipeAll({ keepMeta: true });
  for (const t of db.TABLES) await db.bulkPut(t, Array.isArray(data.tables?.[t]) ? data.tables[t] : []);
  const images = data.tables.images || [];
  const lib = data.tables.library || [];
  let n = 0; const total = images.length * 2 + lib.length;
  const tick = () => { n += 1; if (n % 10 === 0) onProgress(`파일 복원 중… ${n}/${total}`); };
  for (const i of images) {
    const e = byName.get(`photos/${i.id}.${EXT[i.mime] || 'jpg'}`);
    if (e) { const b = await e.blob(); await db.putBlob(`img:${i.id}`, new Blob([b], { type: i.mime })); }
    tick();
    const t = byName.get(`thumbs/${i.id}.jpg`);
    if (t) await db.putBlob(`thumb:${i.id}`, new Blob([await t.blob()], { type: 'image/jpeg' }));
    tick();
  }
  const libByPrefix = new Map();
  for (const e of entries) { const m = e.name.match(/^msds-library\/(\d+)_/); if (m) libByPrefix.set(Number(m[1]), e); }
  for (const l of lib) {
    const e = libByPrefix.get(l.id);
    if (e) await db.putBlob(`lib:${l.id}`, new Blob([await e.blob()], { type: l.mime }));
    tick();
  }
  await db.setMeta('seed_sites_v1', true);
  return { counts: data.counts || {}, created_at: data.created_at };
}

/* ---------------- 내보내기 방법들 ---------------- */
export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function canShareFile(file) {
  try { return !!(navigator.canShare && navigator.share && navigator.canShare({ files: [file] })); } catch { return false; }
}
export async function shareBackup(blob, name) {
  const file = new File([blob], name, { type: 'application/zip' });
  if (!canShareFile(file)) throw new Error('이 기기는 파일 공유를 지원하지 않습니다. "내려받기"를 사용해 주세요.');
  try { await navigator.share({ files: [file], title: '시약 MSDS 백업' }); }
  catch (e) { if (e?.name === 'AbortError') return false; throw e; }
  return true;
}

// 컴퓨터(Chrome·Edge): 한 번 폴더를 정해 두면 그 폴더에 바로 저장
export const canPickFolder = () => typeof window.showDirectoryPicker === 'function';
export async function getBackupFolder() { return db.getMeta('backupDir', null); }
export async function pickBackupFolder() {
  const h = await window.showDirectoryPicker({ id: 'msds-backup', mode: 'readwrite' });
  await db.setMeta('backupDir', h);
  return h;
}
export async function saveToFolder(blob, name) {
  const h = await getBackupFolder();
  if (!h) throw new Error('먼저 저장 폴더를 정해 주세요.');
  if ((await h.queryPermission({ mode: 'readwrite' })) !== 'granted' && (await h.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('폴더에 쓰기 권한이 없습니다.');
  const fh = await h.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
  return h.name;
}
