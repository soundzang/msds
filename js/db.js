// IndexedDB 저장소. 표(메타 정보)와 큰 파일(blobs)을 따로 두어, 목록을 읽을 때 사진·PDF 를 건드리지 않는다.
const NAME = 'msds-local';
const VERSION = 2;
export const TABLES = ['reagents', 'images', 'msds_files', 'library', 'usage', 'sites', 'prep_sources', 'prep_items', 'reagent_prep', 'reagent_prep_block'];

let dbp = null;
export function openDb() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const mk = (name, idx = []) => {
        if (db.objectStoreNames.contains(name)) return;   // 버전 업그레이드: 이미 있는 저장소는 그대로 둔다
        const s = db.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
        for (const [n, path, opt] of idx) s.createIndex(n, path, opt);
      };
      mk('reagents', [['group_id', 'group_id']]);
      mk('images', [['reagent_id', 'reagent_id']]);
      mk('msds_files', [['reagent_id', 'reagent_id'], ['library_id', 'library_id']]);
      mk('library', [['sha256', 'sha256', { unique: true }]]);
      mk('usage', [['reagent_id', 'reagent_id']]);
      mk('sites', [['url', 'url', { unique: true }]]);
      // 준비물(학년·학기) — 버전 2 에서 추가
      mk('prep_sources');
      mk('prep_items', [['source_id', 'source_id']]);
      mk('reagent_prep', [['reagent_id', 'reagent_id'], ['item_id', 'item_id']]);
      mk('reagent_prep_block', [['reagent_id', 'reagent_id']]);
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');   // key: 'img:12' | 'thumb:12' | 'lib:5'
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');     // key: 문자열
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbp = null; };
      resolve(db);
    };
    req.onerror = () => reject(new Error('이 브라우저에서 저장소(IndexedDB)를 열 수 없습니다. 시크릿 모드가 아닌지 확인해 주세요.'));
    req.onblocked = () => reject(new Error('다른 탭에서 이 앱이 열려 있습니다. 모두 닫고 다시 열어 주세요.'));
  });
  return dbp;
}

const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('저장 중 오류가 났습니다.')); });

function quotaError(err) {
  if (err && (err.name === 'QuotaExceededError' || /quota/i.test(String(err.message)))) return new Error('기기의 저장 공간이 부족합니다. 백업한 뒤 사진·파일을 정리해 주세요.');
  return err;
}

export async function getAll(store) { const db = await openDb(); return wrap(db.transaction(store).objectStore(store).getAll()); }
export async function get(store, key) { const db = await openDb(); return wrap(db.transaction(store).objectStore(store).get(key)); }
export async function getByIndex(store, index, value) { const db = await openDb(); return wrap(db.transaction(store).objectStore(store).index(index).getAll(value)); }
export async function count(store) { const db = await openDb(); return wrap(db.transaction(store).objectStore(store).count()); }

/** 새 행 추가 → id */
export async function add(store, obj) {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const rec = { ...obj }; delete rec.id;
  const p = wrap(tx.objectStore(store).add(rec));
  try { const id = await p; await done(tx); return id; } catch (e) { throw quotaError(e); }
}
export async function put(store, obj) {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const p = wrap(tx.objectStore(store).put(obj));
  try { const id = await p; await done(tx); return id; } catch (e) { throw quotaError(e); }
}
export async function del(store, key) {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  await done(tx);
}

export async function putBlob(key, blob) {
  const db = await openDb();
  const tx = db.transaction('blobs', 'readwrite');
  tx.objectStore('blobs').put(blob, key);
  try { await done(tx); } catch (e) { throw quotaError(e); }
}
export async function getBlob(key) { const db = await openDb(); return wrap(db.transaction('blobs').objectStore('blobs').get(key)); }
export async function delBlobs(keys) {
  if (!keys.length) return;
  const db = await openDb();
  const tx = db.transaction('blobs', 'readwrite');
  for (const k of keys) tx.objectStore('blobs').delete(k);
  await done(tx);
}
export async function allBlobKeys() { const db = await openDb(); return wrap(db.transaction('blobs').objectStore('blobs').getAllKeys()); }

export async function getMeta(key, fallback = null) { const db = await openDb(); const v = await wrap(db.transaction('meta').objectStore('meta').get(key)); return v === undefined ? fallback : v; }
export async function setMeta(key, value) {
  const db = await openDb();
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put(value, key);
  await done(tx);
}

/** 모든 데이터 지우기 (복원 전 / 초기화) */
export async function wipeAll({ keepMeta = false } = {}) {
  const db = await openDb();
  const names = [...TABLES, 'blobs', ...(keepMeta ? [] : ['meta'])];
  const tx = db.transaction(names, 'readwrite');
  for (const n of names) tx.objectStore(n).clear();
  await done(tx);
}

/** 백업에서 복원: id 를 그대로 유지해서 넣는다(연결 관계 보존). */
export async function bulkPut(store, rows) {
  if (!rows.length) return;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const s = tx.objectStore(store);
  for (const r of rows) s.put(r);
  try { await done(tx); } catch (e) { throw quotaError(e); }
}

export async function storageInfo() {
  const out = { usage: null, quota: null, persisted: null };
  try { const e = await navigator.storage.estimate(); out.usage = e.usage ?? null; out.quota = e.quota ?? null; } catch { /* 무시 */ }
  try { out.persisted = await navigator.storage.persisted(); } catch { /* 무시 */ }
  return out;
}
export async function requestPersist() {
  try { return await navigator.storage.persist(); } catch { return false; }
}
