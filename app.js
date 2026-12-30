'use strict';

document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css' }));

/* ============================ 유틸 ============================ */
const root = document.getElementById('app');
const state = { ready: false, setup: true, loggedIn: true, aiConfigured: true };

// replaceChildren/append 에 null·false 가 들어가면 "null" 글자가 화면에 찍히므로 걸러낸다.
for (const fn of ['replaceChildren', 'append']) {
  const orig = Element.prototype[fn];
  Element.prototype[fn] = function (...k) { return orig.apply(this, k.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false)); };
}

/** DOM 생성 헬퍼: 문자열은 항상 textNode 로 넣어 XSS 를 막는다(innerHTML 미사용). */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'value') el.value = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const safeHref = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
const fmtNum = (n) => (n === null || n === undefined ? '-' : Number(n).toLocaleString('ko-KR', { maximumFractionDigits: 3 }));
const today = () => new Date().toLocaleDateString('sv-SE');
const nameOf = (r) => r.name_ko || r.name_en || (r.cas ? `CAS ${r.cas}` : `(이름 없음 #${r.id})`);

// 서버 대신 이 기기 안의 저장소(js/api.js)를 부른다. 주소·응답 모양은 예전 서버와 같다.
async function api(path, { method = 'GET', body, raw } = {}) {
  try { return await window.LocalApi.request(path, { method, body, raw }); }
  catch (e) { throw e instanceof Error ? e : new Error(String(e)); }
}

/* 사진·MSDS 파일은 저장소에서 꺼내 blob 주소로 보여 준다 */
const mediaCache = new Map();
async function mediaUrl(kind, id) {
  const key = `${kind}:${id}`;
  if (mediaCache.has(key)) return mediaCache.get(key);
  const f = await window.LocalApi.getFile(kind, id);
  const url = URL.createObjectURL(f.blob);
  mediaCache.set(key, url);
  return url;
}
function setMedia(img, kind, id) { mediaUrl(kind, id).then((u) => { img.src = u; }).catch(() => { img.alt = '사진을 불러오지 못했습니다'; }); return img; }
async function downloadFile(kind, id) {
  try { const f = await window.LocalApi.getFile(kind, id); window.Backup.downloadBlob(f.blob, f.filename); }
  catch (e) { alert(e.message); }
}
const fileLink = (kind, id, text, cls = '') => h('a', { href: '#', class: cls, text, onclick: (e) => { e.preventDefault(); e.stopPropagation(); downloadFile(kind, id); } });
async function downloadCsv(kind) {
  try { const f = await window.LocalApi.exportCsv(kind); window.Backup.downloadBlob(f.blob, f.name); }
  catch (e) { alert(e.message); }
}
const csvLink = (kind, text, cls = 'btn') => h('a', { class: cls, href: '#', text, onclick: (e) => { e.preventDefault(); downloadCsv(kind); } });

const OCR = {
  ok: ['인식 완료', 'b-ok'], partial: ['용량 확인 필요', 'b-warn'], retake: ['재촬영 필요', 'b-bad'],
  manual: ['직접 입력', 'b-info'], pending: ['대기', 'b-gray'], done: ['인식 완료', 'b-ok'], error: ['인식 실패', 'b-bad'],
};
const MSDS = { saved: ['MSDS 저장됨', 'b-ok'], none: ['MSDS 없음', 'b-gray'] };
const msdsKey = (r) => (r.file_id || r.file_count > 0 ? 'saved' : 'none');
const cleanNote = (t) => { const v = String(t ?? '').trim(); return /^(null|none|undefined|n\/a|없음|-)?$/i.test(v) ? '' : v; };
const badge = (map, key) => { const m = map[key]; return m ? h('span', { class: `badge ${m[1]}`, text: m[0] }) : null; };


/* ============================ PDF 보기 창 ============================ */
async function openViewer(fileId, title, kind = 'file') {
  if (document.getElementById('pdf-viewer')) return;
  let f;
  try { f = await window.LocalApi.getFile(kind === 'lib' ? 'lib' : 'msds', fileId); } catch (e) { alert(e.message); return; }
  const url = URL.createObjectURL(f.blob);
  const isPdfFile = f.mime === 'application/pdf';
  // 안드로이드 Chrome 은 PDF 를 화면 안에서 보여 주지 못한다 → 새 탭(또는 PDF 앱)·다운로드 버튼을 크게 보여 준다.
  const inlineOk = !isPdfFile || navigator.pdfViewerEnabled === true;
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); setTimeout(() => URL.revokeObjectURL(url), 30000); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const body = inlineOk
    ? (isPdfFile ? h('iframe', { class: 'viewer-frame', src: url, title: 'MSDS' }) : h('div', { class: 'viewer-frame', style: 'overflow:auto;text-align:center;background:#fff' }, h('img', { src: url, alt: 'MSDS', style: 'max-width:100%' })))
    : h('div', { class: 'viewer-frame', style: 'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:#fff;padding:24px;text-align:center' },
      h('b', { text: f.filename }),
      h('p', { class: 'muted', style: 'max-width:420px;margin:0', text: '이 브라우저는 PDF 를 화면 안에서 보여 주지 못합니다. 아래 버튼으로 PDF 앱에서 열어 보세요.' }),
      h('a', { class: 'btn primary', href: url, target: '_blank', rel: 'noopener', text: 'PDF 열기' }),
      h('a', { class: 'btn', href: url, download: f.filename, text: '다운로드' }));
  const overlay = h('div', { id: 'pdf-viewer', class: 'viewer', role: 'dialog', 'aria-label': 'MSDS 보기' },
    h('div', { class: 'viewer-bar' },
      h('b', { class: 'viewer-title', text: title || 'MSDS' }),
      h('span', { class: 'spacer' }),
      inlineOk ? h('a', { class: 'btn small', href: url, target: '_blank', rel: 'noopener', text: '새 탭에서 열기' }) : null,
      h('a', { class: 'btn small', href: url, download: f.filename, text: '다운로드' }),
      h('button', { class: 'small primary', text: '닫기', onclick: close })),
    body);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
}
const viewLink = (fileId, title) => h('a', { href: '#', text: '보기', onclick: (e) => { e.preventDefault(); e.stopPropagation(); openViewer(fileId, title); } });

function msdsCell(r) {
  const kids = [badge(MSDS, msdsKey(r))];
  if (r.file_id) {
    kids.push(' ', viewLink(r.file_id, nameOf(r)), ' · ', fileLink('msds', r.file_id, '받기'));
    if (r.file_count > 1) kids.push(h('span', { class: 'muted small', text: ` 외 ${r.file_count - 1}` }));
  }
  return h('span', null, kids);
}

function alertBox(kind, text) { return h('div', { class: `alert ${kind}`, text }); }

/* ============================ 라우팅 ============================ */
function route() {
  const hash = location.hash.replace(/^#\/?/, '');
  const [page, arg] = hash.split('/');
  return { page: page || 'dashboard', arg };
}
window.addEventListener('hashchange', () => render());

async function boot() {
  try { await window.appReady; }
  catch (e) { root.replaceChildren(h('div', { class: 'wrap' }, alertBox('err', e.message || '앱을 시작하지 못했습니다.'))); return; }
  if (!location.hash || /^#\/?(dashboard)?$/.test(location.hash)) prefetchList = api('/api/reagents').catch(() => null);
  state.aiConfigured = window.Gemini.geminiConfigured();
  state.ready = true;
  render();
}

function render() {
  if (!state.ready) return;
  renderShell();
}

/* ============================ 공통 틀 ============================ */
const ICONS = {
  mark: '<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 3h6M12 3v7L5.5 21.2A2.4 2.4 0 0 0 7.6 25h12.8a2.4 2.4 0 0 0 2.1-3.8L16 10V3"/><path d="M8.5 18h11" stroke-width="1.4"/></svg>',
  dashboard: '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/></svg>',
  upload: '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>',
  import: '<svg viewBox="0 0 16 16"><path d="M8 2v8M4.5 6.8 8 10.2l3.5-3.4M3 13h10"/></svg>',
  ledger: '<svg viewBox="0 0 16 16"><path d="M3.5 2.5h8a1 1 0 0 1 1 1v10h-8a1 1 0 0 1-1-1v-10zM5.5 6h5M5.5 8.5h5"/></svg>',
  usage: '<svg viewBox="0 0 16 16"><rect x="3" y="2.5" width="10" height="11.5" rx="1.5"/><path d="M6 2.5V2h4v.5M5.8 7h4.4M5.8 9.5h4.4"/></svg>',
  library: '<svg viewBox="0 0 16 16"><path d="M3 2.5h2.5v11H3zM6.5 2.5H9v11H6.5zM10.2 3.4l2.3-.7 2.2 10-2.3.7z"/></svg>',
  sites: '<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4"/><path d="m10 10 3.5 3.5"/></svg>',
  settings: '<svg viewBox="0 0 16 16"><path d="M2.5 5h11M2.5 11h11"/><circle cx="6" cy="5" r="1.7"/><circle cx="10.5" cy="11" r="1.7"/></svg>',
  google: '<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4"/><path d="m10 10 3.5 3.5"/></svg>',
};
const icon = (name, cls = 'ic') => { const e = document.createElement('span'); e.className = cls; e.innerHTML = ICONS[name] || ''; return e; };
const pctOf = (r) => (r.capacity_value > 0 && r.remaining !== null ? Math.max(0, Math.min(1, r.remaining / r.capacity_value)) : null);
const panel = (title, aside, ...kids) => h('div', { class: 'panel' }, h('div', { class: 'phead' }, h('h3', { text: title }), aside ? h('span', { text: aside }) : null), ...kids);
const emptyNote = (t) => h('div', { class: 'empty', text: t });
const chartBox = (draw) => { const el = h('div', { class: 'chartbox' }); requestAnimationFrame(() => { try { draw(el); } catch { el.replaceChildren(); } }); return el; };

function renderShell() {
  const { page, arg } = route();
  const ITEMS = [['dashboard', 'dashboard', '대시보드', '대시보드'], ['upload', 'upload', '시약 등록', '등록'], ['import', 'import', '파일로 가져오기', '가져오기'], ['library', 'library', 'MSDS 도서관', '도서관'], ['ledger', 'ledger', '관리 대장', '대장'], ['usage', 'usage', '사용 기록', '사용'], ['sites', 'sites', '검색 참고사이트', '참고사이트'], ['settings', 'settings', '설정·백업', '설정']];
  const isOn = (p) => page === p || (p === 'dashboard' && page === 'reagent') || (p === 'ledger' && page === 'stock');
  const links = (long) => ITEMS.map(([p, ic, lg, sh]) => h('a', { href: `#/${p}`, class: isOn(p) ? 'active' : '' }, icon(ic), h('span', { text: long ? lg : sh })));
  const view = h('div', { class: 'wrap' });
  const side = h('aside', { class: 'side' },
    h('div', { class: 'brandrow' }, icon('mark', 'mark'), h('div', null, h('b', { text: '시약 MSDS' }), h('span', { text: '학교 시약 관리' }))),
    h('nav', null, links(true)),
    h('div', { class: 'acct' }, h('span', { class: 'muted small', text: '이 기기에만 저장됩니다' })));
  const mtop = h('header', { class: 'mtop' }, h('div', { class: 'brandrow' }, icon('mark', 'mark'), h('b', { text: '시약 MSDS' })), h('span', { class: 'spacer' }));
  const tabbar = h('nav', { class: 'tabbar' }, links(false));
  root.replaceChildren(h('div', { class: 'shell' }, side, h('div', { class: 'main' }, mtop, view)), tabbar);
  if (page !== 'settings') backupBanner(view);
  if (!state.aiConfigured && page !== 'settings') view.append(h('div', { class: 'alert warn' }, '사진 자동 인식을 쓰려면 Gemini API 키가 필요합니다. ', h('a', { href: '#/settings', text: '설정·백업에서 키 입력하기' }), ' (키 없이도 직접 입력은 됩니다.)'));
  if (page === 'upload') viewUpload(view);
  else if (page === 'import') viewImport(view);
  else if (page === 'library') viewLibrary(view);
  else if (page === 'ledger') viewLedger(view);
  else if (page === 'usage') viewUsage(view);
  else if (page === 'sites') viewSites(view);
  else if (page === 'settings') viewSettings(view);
  else if (page === 'reagent' && arg) viewReagent(view, Number(arg), 'msds');
  else if (page === 'stock' && arg) viewReagent(view, Number(arg), 'stock');
  else viewDashboard(view);
}

/* ============================ 검색 참고사이트 ============================ */
async function viewSites(view) {
  const msg = h('div');
  const say = (kind, text) => msg.replaceChildren(alertBox(kind, text));
  const listBox = h('div', { class: 'table-wrap' });
  let editing = null; // 수정 중인 사이트 id

  const name = h('input', { maxlength: 60, placeholder: '예) 미래과학 MSDS 자료실' });
  const url = h('input', { type: 'url', maxlength: 500, placeholder: 'https://miraes.co.kr/board/free/list.html?board_no=7', required: true });
  const vendor = h('input', { maxlength: 60, placeholder: '예) 태진상사 (선택)' });
  const QT = [['cas', 'CAS'], ['name_ko', '한글 품명'], ['name_en', '영문 품명']];
  const qtBoxes = Object.fromEntries(QT.map(([k]) => [k, h('input', { type: 'checkbox', checked: true })]));
  const setQt = (types) => { const all = !types; for (const [k] of QT) qtBoxes[k].checked = all || types.split(',').includes(k); };
  const searchUrl = h('input', { maxlength: 500, placeholder: 'https://sciencemall.kr/product/search.html?keyword={q}  (선택)' });
  const memo = h('input', { maxlength: 300, placeholder: '메모 (선택)' });
  const submit = h('button', { class: 'primary', type: 'submit', text: '＋ 추가' });
  const cancel = h('button', { type: 'button', class: 'small', text: '수정 취소', style: 'display:none' });

  function resetForm() {
    editing = null;
    for (const el of [name, url, vendor, searchUrl, memo]) el.value = '';
    setQt(null);
    submit.textContent = '＋ 추가';
    cancel.style.display = 'none';
  }
  cancel.onclick = resetForm;

  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); msg.replaceChildren();
    const body = { name: name.value, url: url.value, vendor: vendor.value, search_url: searchUrl.value, query_types: QT.filter(([k]) => qtBoxes[k].checked).map(([k]) => k), memo: memo.value };
    submit.disabled = true;
    try {
      if (editing) await api(`/api/sites/${editing}`, { method: 'PUT', body });
      else await api('/api/sites', { method: 'POST', body });
      say('ok', editing ? '수정했습니다.' : '추가했습니다.');
      resetForm();
      await load();
    } catch (ex) { say('err', ex.message); }
    finally { submit.disabled = false; }
  } },
  h('div', { class: 'grid2' },
    h('div', null, h('label', { text: '사이트 이름' }), name),
    h('div', null, h('label', { text: '주소 (사이트 또는 MSDS 게시판 목록 주소)' }), url),
    h('div', null, h('label', { text: '업체명 (선택)' }), vendor),
    h('div', null, h('label', { text: '검색 주소 (검색어 자리에 {q} 를 넣으면 시약 상세에 검색 링크가 생깁니다)' }), searchUrl),
    h('div', null, h('label', { text: '검색에 쓸 값 (이 사이트가 지원하는 것만 선택)' }),
      h('div', { class: 'row' }, QT.map(([k, label]) => h('label', { style: 'font-weight:400' }, qtBoxes[k], ` ${label}`)))),
    h('div', null, h('label', { text: '메모' }), memo)),
  h('div', { class: 'row', style: 'margin-top:10px' }, submit, cancel));

  async function load() {
    let data;
    try { data = await api('/api/sites'); } catch (ex) { listBox.replaceChildren(alertBox('err', ex.message)); return; }
    if (!data.sites.length) { listBox.replaceChildren(h('p', { class: 'muted', text: '등록한 참고사이트가 없습니다. 위에서 추가해 주세요.' })); return; }
    const rows = data.sites.map((x) => h('tr', { style: x.enabled ? '' : 'opacity:.55' },
      h('td', null, h('input', { type: 'checkbox', checked: x.enabled ? true : null, title: '링크 표시',
        onchange: async (e) => { try { await api(`/api/sites/${x.id}`, { method: 'PATCH', body: { enabled: e.target.checked } }); load(); } catch (ex) { say('err', ex.message); e.target.checked = !e.target.checked; } } })),
      h('td', null, h('strong', { text: x.name }), x.vendor ? h('div', { class: 'muted', text: `업체: ${x.vendor}` }) : null, h('div', { class: 'muted small', text: `${x.search_url ? '자체 검색 링크 사용' : '구글 사이트 검색 링크 사용'}${x.query_types ? ` · 검색값: ${x.query_types.split(',').map((t) => ({ cas: 'CAS', name_ko: '한글 품명', name_en: '영문 품명' }[t])).join(', ')}` : ''}` }), x.memo ? h('div', { class: 'muted', text: x.memo }) : null),
      h('td', null, h('a', { href: x.url, target: '_blank', rel: 'noopener noreferrer', text: x.url })),
      h('td', { class: 'nowrap' },
        h('button', { class: 'small', text: '수정', onclick: () => {
          editing = x.id; name.value = x.name; url.value = x.url; vendor.value = x.vendor || ''; searchUrl.value = x.search_url || ''; setQt(x.query_types); memo.value = x.memo || '';
          submit.textContent = '수정 저장'; cancel.style.display = ''; window.scrollTo({ top: 0, behavior: 'smooth' }); url.focus();
        } }),
        ' ',
        h('button', { class: 'danger small', text: '삭제', onclick: async () => {
          if (!confirm(`"${x.name}" 을(를) 목록에서 삭제할까요?`)) return;
          try { await api(`/api/sites/${x.id}`, { method: 'DELETE' }); if (editing === x.id) resetForm(); load(); } catch (ex) { say('err', ex.message); }
        } }))));
    listBox.replaceChildren(h('table', null,
      h('thead', null, h('tr', null, h('th', { text: '사용' }), h('th', { text: '이름' }), h('th', { text: '주소' }), h('th', { text: '' }))),
      h('tbody', null, rows)));
  }

  view.append(
    h('div', { class: 'card' },
      h('h2', { text: '검색 참고사이트' }),
      h('p', { class: 'muted', text: 'MSDS를 찾을 때 열어 볼 제조·판매업체 사이트나 MSDS 자료실 주소를 등록합니다. 등록한 사이트는 시약 화면의 "업체 사이트에서 직접 찾기" 링크로 나옵니다. 앱이 대신 검색하지는 않으며, 링크를 눌러 직접 찾은 파일을 올리면 됩니다. 정부·공공기관(.go.kr 등) 주소는 등록할 수 없습니다.' }),
      msg, form),
    h('div', { class: 'card' }, listBox));
  await load();
}

/* ============================ 대시보드 ============================ */
const dash = { q: '', filter: '' };

// 목록용 작은 사진. 미리보기가 아직 없으면 원본을 한 번 불러 줄인 뒤 서버에 저장해 다음부터 빠르게 뜬다.
function thumbImg(r) {
  const img = h('img', { class: 'thumb', alt: '', loading: 'lazy', decoding: 'async', width: 46, height: 46 });
  return setMedia(img, 'thumb', r.thumb_id);   // 미리보기는 사진을 올릴 때 만들어 둔다
}

let prefetchList = null; // boot 에서 미리 요청한 목록
let dashCache = (() => { try { return JSON.parse(sessionStorage.getItem('dashCache') || 'null'); } catch { return null; } })(); // 마지막으로 받은 전체 목록 (다시 들어올 때 바로 보여 주고 뒤에서 새로 받음)
async function viewDashboard(view) {
  const listBox = h('div', { class: 'card table-wrap' }, h('span', { class: 'muted', text: '불러오는 중…' }));
  const stats = h('div', { class: 'tiles' });
  const charts = h('div', { class: 'panels' });
  const q = h('input', { type: 'search', placeholder: '품명 · CAS · 제조사 · 제품번호 · 보관장소 검색', value: dash.q });
  let timer;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { dash.q = q.value; load(); }, 300); });
  view.append(
    h('div', { class: 'pagehead' }, h('div', null, h('h2', { text: '대시보드' }), h('div', { class: 'sub', text: '시약 현황을 한눈에 확인합니다.' }))), stats, charts,
    h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { style: 'flex:1;min-width:240px' }, q),
      h('a', { class: 'btn primary', href: '#/upload', text: '시약 등록' }),
      csvLink('reagents', 'CSV 내려받기'))),
    listBox);

  async function load() {
    try {
      const plain = !dash.q && !dash.filter;
      if (plain && dashCache) draw(dashCache, dashCache);   // 저장해 둔 목록을 먼저 표시
      const pre = prefetchList; prefetchList = null;
      const [first, filtered] = await Promise.all([
        pre || api('/api/reagents'),
        plain ? null : api(`/api/reagents?q=${encodeURIComponent(dash.q)}&filter=${dash.filter}`),
      ]);
      const all = first || await api('/api/reagents');   // 미리 요청한 것이 실패했으면 다시 요청
      const same = plain && dashCache && JSON.stringify(dashCache) === JSON.stringify(all);
      dashCache = all;
      try { sessionStorage.setItem('dashCache', JSON.stringify(all)); } catch { /* 용량 초과 무시 */ }
      if (!same) draw(all, filtered);
    } catch (e) { listBox.replaceChildren(alertBox('err', e.message)); }
  }
  function drawCharts(a) {
    const withPct = a.map((r) => [r, pctOf(r)]).filter(([, p]) => p !== null);
    const low = withPct.sort((x, y) => x[1] - y[1]).slice(0, 6);
    const saved = a.filter((r) => msdsKey(r) === 'saved').length;
    const locs = new Map();
    for (const r of a) { const k = (r.location || '').trim() || '장소 미입력'; locs.set(k, (locs.get(k) || 0) + 1); }
    const locRows = [...locs.entries()].sort((x, y) => y[1] - x[1]).slice(0, 6).map(([label, value]) => ({ label, value }));
    const pct = a.length ? Math.round((saved / a.length) * 100) : 0;
    charts.replaceChildren(
      panel('남은 양이 적은 시약', '남은 비율', low.length
        ? chartBox((el) => Charts.barList(el, low.map(([r, p]) => ({ label: nameOf(r), value: Math.round(p * 100) })), { format: (v) => `${v}%`, thin: false }))
        : emptyNote('전체 용량이 입력된 시약이 없습니다.')),
      panel('MSDS 확보 현황', `${saved} / ${a.length}`, a.length
        ? h('div', { class: 'prog' }, h('div', { class: 'pl' }, h('b', { text: `${pct}% 보관 중` }), h('span', { text: `${a.length - saved}종 없음` })), h('div', { class: 'track' }, h('i', { style: `width:${pct}%` })))
        : emptyNote('등록된 시약이 없습니다.')),
      panel('보관 장소별 시약 수', null, locRows.length ? chartBox((el) => Charts.barList(el, locRows, { format: (v) => `${v}종`, thin: true })) : emptyNote('등록된 시약이 없습니다.')));
  }
  function draw(all, filtered) {
    {
      const list = (filtered || all).reagents;
      const a = all.reagents;
      const cnt = {
        '': a.length,
        retake: a.filter((r) => r.ocr_status === 'retake').length,
        partial: a.filter((r) => r.ocr_status === 'partial').length,
        nomsds: a.filter((r) => r.file_count === 0).length,
        empty: a.filter((r) => r.remaining !== null && r.remaining <= 0).length,
      };
      const stat = (key, label, lead) => h('button', { class: `tile ${lead ? 'lead' : ''} ${dash.filter === key ? 'on' : ''}`, type: 'button', onclick: () => { dash.filter = key; stats.replaceChildren(); listBox.replaceChildren(); load(); } }, h('span', { class: 'lbl', text: label }), h('span', { class: 'big', text: cnt[key] }));
      stats.replaceChildren(stat('', '전체 시약', true), stat('retake', '재촬영 필요'), stat('partial', '용량 확인 필요'), stat('nomsds', 'MSDS 없음'), stat('empty', '소진'));
      drawCharts(a);
      if (!list.length) { listBox.replaceChildren(h('p', { class: 'muted', text: '해당하는 시약이 없습니다.' })); return; }
      listBox.replaceChildren(h('table', null,
        h('thead', null, h('tr', null, h('th', { text: '사진' }), h('th', { text: '품명' }), h('th', { text: 'CAS' }), h('th', { text: '제조사' }), h('th', { class: 'num', text: '전체' }), h('th', { class: 'num', text: '남은 양' }), h('th', { text: '인식' }), h('th', { text: 'MSDS' }))),
        h('tbody', null, list.map((r) => h('tr', { class: 'click', onclick: () => { location.hash = `#/reagent/${r.id}`; } },
          h('td', null, r.thumb_id ? thumbImg(r) : h('div', { class: 'thumb' })),
          h('td', null, h('b', { text: nameOf(r) }), r.name_ko && r.name_en ? h('div', { class: 'muted small', text: r.name_en }) : null),
          h('td', { text: r.cas || '-' }),
          h('td', { text: r.manufacturer || '-' }),
          h('td', { class: 'num', text: r.capacity_value === null ? '-' : `${fmtNum(r.capacity_value)} ${r.capacity_unit}` }),
          remCell(r),
          h('td', null, badge(OCR, r.ocr_status)),
          h('td', null, msdsCell(r)))))));
    }
  }
  load();
}

/* ============================ 사진 준비(축소·선명도) ============================ */
function sharpness(srcCanvas) {
  const scale = Math.min(1, 320 / srcCanvas.width);
  const w = Math.max(8, Math.round(srcCanvas.width * scale));
  const hh = Math.max(8, Math.round(srcCanvas.height * scale));
  const c = document.createElement('canvas'); c.width = w; c.height = hh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(srcCanvas, 0, 0, w, hh);
  const d = ctx.getImageData(0, 0, w, hh).data;
  const g = new Float32Array(w * hh);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < hh - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const lap = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
    sum += lap; sum2 += lap * lap; n++;
  }
  const mean = sum / n;
  return sum2 / n - mean * mean; // 라플라시안 분산: 낮을수록 흐림
}

async function prepImage(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new Error(`"${file.name}" 은(는) 읽을 수 없는 형식입니다. JPG 또는 PNG 사진을 사용해 주세요.`); }
  const max = 1600;
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const sharp = sharpness(c);
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
  return { blob, blurry: sharp < 40, url: URL.createObjectURL(blob) };
}

/* ============================ 시약 등록(다중 업로드) ============================ */
const bottles = []; // 화면을 벗어나도 유지
let bottleSeq = 0;
let processing = false;

function viewUpload(view) {
  const list = h('div');
  const msg = h('div');
  const bulk = h('input', { type: 'file', accept: 'image/*', multiple: true, id: 'bulk' });
  bulk.addEventListener('change', async () => {
    msg.replaceChildren();
    for (const f of bulk.files) {
      try { const p = await prepImage(f); bottles.push({ key: ++bottleSeq, photos: [p], state: 'ready', msg: '', reagentId: null, result: null }); }
      catch (e) { msg.append(alertBox('err', e.message)); }
    }
    bulk.value = ''; draw();
  });

  const startBtn = h('button', { class: 'primary', text: '분석 시작 (사진 읽기)', onclick: runAll });
  view.append(
    h('div', { class: 'pagehead' }, h('div', null, h('h2', { text: '시약 등록' }), h('div', { class: 'sub', text: '시약병 사진을 올려 라벨 정보를 자동으로 정리합니다.' }))),
    h('div', { class: 'card' },
      h('p', { class: 'muted', style: 'margin:0 0 14px', text: '시약병 사진을 올리면 라벨을 읽어 정보를 정리합니다. MSDS 파일은 등록 후 시약 화면에서 올려 주세요. 한 병을 여러 장으로 찍었다면 "이 병에 사진 추가"로 같은 병에 모아 주세요.' }),
      h('div', { class: 'grid g2' },
        h('div', null, h('label', { for: 'bulk', text: '여러 병을 한 번에 올리기 (사진 1장 = 시약 1병)' }), bulk),
        h('div', { class: 'row', style: 'align-items:flex-end' }, h('button', { text: '＋ 빈 시약병 추가', onclick: () => { bottles.push({ key: ++bottleSeq, photos: [], state: 'ready', msg: '', reagentId: null, result: null }); draw(); } }),
          h('button', { class: 'danger', text: '완료된 항목 지우기', onclick: () => { for (let i = bottles.length - 1; i >= 0; i--) if (bottles[i].state === 'done') bottles.splice(i, 1); draw(); } }))),
      msg),
    list,
    h('div', { class: 'row' }, startBtn, h('span', { class: 'muted small', text: '병 하나씩 차례로 처리합니다. 이 화면을 닫지 마세요.' })));

  function draw() {
    startBtn.disabled = processing;
    if (!bottles.length) { list.replaceChildren(h('p', { class: 'muted', text: '아직 올린 사진이 없습니다.' })); return; }
    list.replaceChildren(...bottles.map((b, idx) => bottleCard(b, idx, draw)));
  }
  bottles.forEach((b) => { b.redraw = draw; });
  draw();

  async function runAll() {
    if (processing) return;
    processing = true; draw();
    for (const b of bottles) {
      if (b.state === 'done' || !b.photos.length) continue;
      b.redraw = draw;
      await processBottle(b, draw);
    }
    processing = false; draw();
  }
}

function bottleCard(b, idx, draw) {
  const add = h('input', { type: 'file', accept: 'image/*', multiple: true });
  const err = h('div');
  add.addEventListener('change', async () => {
    for (const f of add.files) {
      if (b.photos.length >= 8) { err.replaceChildren(alertBox('warn', '한 병에는 사진을 최대 8장까지 올릴 수 있습니다.')); break; }
      try { b.photos.push(await prepImage(f)); if (b.state === 'retake' || b.state === 'error') b.state = 'ready'; }
      catch (e) { err.replaceChildren(alertBox('err', e.message)); }
    }
    add.value = ''; draw();
  });
  const locked = b.state === 'working';
  const r = b.result;
  return h('div', { class: `bottle ${b.state}` },
    h('div', { class: 'row' },
      h('b', { text: `시약병 ${idx + 1}` }),
      b.state === 'working' ? h('span', { class: 'badge b-info' }, h('span', { class: 'spin' }), b.msg) : null,
      b.state === 'done' ? h('span', { class: 'badge b-ok', text: '완료' }) : null,
      b.state === 'retake' ? h('span', { class: 'badge b-bad', text: '재촬영 필요' }) : null,
      b.state === 'error' ? h('span', { class: 'badge b-bad', text: '오류' }) : null,
      h('span', { class: 'spacer' }),
      b.state !== 'working' ? h('button', { class: 'small', text: '이 병만 분석', disabled: processing || !b.photos.length || b.state === 'done', onclick: async () => { processing = true; draw(); await processBottle(b, draw); processing = false; draw(); } }) : null,
      h('button', { class: 'small danger', text: '목록에서 제거', disabled: locked, onclick: () => { bottles.splice(idx, 1); draw(); } })),
    h('div', { class: 'photos' }, b.photos.map((p, i) => h('div', { class: `photo ${p.blurry ? 'blurry' : ''}` },
      h('img', { src: p.url, alt: `사진 ${i + 1}` }),
      p.blurry ? h('span', { class: 'tag', text: '흐릿함' }) : null,
      h('button', { text: '×', title: '사진 빼기', disabled: locked || b.state === 'done', onclick: () => { b.photos.splice(i, 1); draw(); } })))),
    b.photos.some((p) => p.blurry) ? alertBox('warn', '흐릿해 보이는 사진이 있습니다. 라벨이 선명하게 보이도록 다시 찍으면 인식률이 크게 올라갑니다.') : null,
    b.state !== 'done' ? h('div', null, h('label', { text: '이 병에 사진 추가 (라벨 앞면, 용량이 적힌 면 등)' }), add) : null,
    b.state !== 'done' ? h('div', { style: 'margin-top:8px' }, h('label', { text: '현재 남아 있는 양 (선택 · 이미 쓰던 병이면 입력, 병 라벨 용량과 같은 단위)' }),
      h('input', { type: 'number', step: 'any', min: '0', placeholder: '비우면 미개봉(전체 용량)', value: b.remaining ?? '', disabled: locked, oninput: (e) => { b.remaining = e.target.value; } })) : null,
    err,
    b.state === 'retake' ? alertBox('err', `사진을 다시 올려 주세요. ${b.msg || ''}`) : null,
    b.state === 'error' ? alertBox('err', b.msg) : null,
    b.note ? alertBox('warn', b.note) : null,
    r && b.state === 'done' ? resultSummary(r) : null);
}

function resultSummary(r) {
  return h('div', { class: 'alert ok' },
    h('div', null, h('b', { text: nameOf(r) }), r.cas ? ` · CAS ${r.cas}` : '', r.manufacturer ? ` · ${r.manufacturer}` : '',
      ' · 용량 ', r.capacity_value === null ? '미확인' : `${fmtNum(r.capacity_value)} ${r.capacity_unit}`, r.initial_remaining !== null && r.initial_remaining !== undefined ? ` · 현재 남은 양 ${fmtNum(r.initial_remaining)} ${r.capacity_unit || ''}` : ''),
    cleanNote(r.ocr_note) ? h('div', { class: 'small', text: cleanNote(r.ocr_note) }) : null,
    h('div', { style: 'margin-top:4px' }, 'MSDS: ', msdsCell(r)),
    h('div', { style: 'margin-top:6px' }, h('a', { href: `#/reagent/${r.id}`, text: '상세/수정 보기 →' })));
}

async function processBottle(b, draw) {
  b.state = 'working'; b.msg = '사진 올리는 중…'; draw();
  try {
    if (!b.reagentId) b.reagentId = (await api('/api/reagents', { method: 'POST', body: {} })).id;
    for (let i = 0; i < b.photos.length; i++) {
      await api(`/api/reagents/${b.reagentId}/images${i === 0 ? '?replace=1' : ''}`, { method: 'POST', raw: b.photos[i].blob });
    }
    b.msg = '라벨 글자 읽는 중…'; draw();
    let r = await api(`/api/reagents/${b.reagentId}/analyze`, { method: 'POST' });
    b.result = r;
    if (r.ocr_status === 'retake') { b.state = 'retake'; b.msg = cleanNote(r.ocr_note); b.photos = []; draw(); return; }
    if (b.remaining !== undefined && b.remaining !== '') {
      try { r = await api(`/api/reagents/${b.reagentId}`, { method: 'PUT', body: { remaining_value: b.remaining } }); b.result = r; }
      catch (e) { b.note = `남은 양은 저장하지 못했습니다(${e.message}). 상세 화면에서 입력해 주세요.`; }
    }
    b.result = r; b.state = 'done'; b.msg = '';
  } catch (e) { b.state = 'error'; b.msg = e.message; }
  draw();
}


/* ============================ 가져오기 파일 올리기 ============================ */
// 파일 형식(JSON): { "format": "msds-import", "version": 1, "reagents": [ { name_ko, name_en, cas, formula, manufacturer,
//   product_no, lot_no, purity, capacity_value, capacity_unit, location, memo, note, images: [ { filename, mime, data(base64) } ] } ] }
const IMPORT_MAX_BYTES = 80 * 1024 * 1024;
const IMPORT_MAX_ITEMS = 300;
const IMPORT_FIELDS = ['name_ko', 'name_en', 'cas', 'formula', 'manufacturer', 'product_no', 'lot_no', 'purity', 'capacity_value', 'capacity_unit', 'remaining_value', 'location', 'memo', 'note'];

function b64ToBlob(b64, mime) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime || 'image/jpeg' });
}

function parseImportFile(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('JSON 파일 형식이 올바르지 않습니다.'); }
  if (!data || data.format !== 'msds-import' || !Array.isArray(data.reagents)) throw new Error('이 앱의 가져오기 파일이 아닙니다. (format: msds-import)');
  if (!data.reagents.length) throw new Error('파일에 시약 정보가 없습니다.');
  if (data.reagents.length > IMPORT_MAX_ITEMS) throw new Error(`한 번에 ${IMPORT_MAX_ITEMS}병까지만 가져올 수 있습니다. 파일을 나눠 주세요.`);
  return data.reagents.map((raw) => {
    const item = { images: [] };
    for (const k of IMPORT_FIELDS) item[k] = raw && raw[k] !== undefined ? raw[k] : null;
    for (const im of Array.isArray(raw?.images) ? raw.images.slice(0, 8) : []) {
      if (im && typeof im.data === 'string' && /^[A-Za-z0-9+/=\s]+$/.test(im.data)) item.images.push({ filename: String(im.filename || 'photo.jpg').slice(0, 80), mime: im.mime, data: im.data.replace(/\s/g, '') });
    }
    return item;
  });
}

function viewImport(view) {
  let items = [];
  const msg = h('div');
  const preview = h('div');
  const log = h('div');
  const file = h('input', { type: 'file', accept: '.json,application/json' });
  const optSkip = h('input', { type: 'checkbox', checked: true, id: 'opt-skip' });
  const go = h('button', { class: 'primary', text: '가져오기 시작', disabled: true });

  file.addEventListener('change', async () => {
    msg.replaceChildren(); preview.replaceChildren(); log.replaceChildren(); items = []; go.disabled = true;
    const f = file.files[0];
    if (!f) return;
    if (f.size > IMPORT_MAX_BYTES) { msg.append(alertBox('err', '파일이 너무 큽니다. (최대 80MB) 파일을 나눠 주세요.')); return; }
    try {
      items = parseImportFile(await f.text());
    } catch (e) { msg.append(alertBox('err', e.message)); return; }
    const noPhoto = items.filter((i) => !i.images.length).length;
    preview.replaceChildren(
      alertBox('info', `시약 ${items.length}병을 찾았습니다.${noPhoto ? ` (사진이 없는 항목 ${noPhoto}병)` : ''} 아래 내용을 확인한 뒤 "가져오기 시작"을 누르세요.`),
      h('div', { class: 'card table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', { text: '#' }), h('th', { text: '품명' }), h('th', { text: 'CAS' }), h('th', { text: '제조사' }), h('th', { class: 'num', text: '전체 용량' }), h('th', { class: 'num', text: '사진' }), h('th', { text: '메모' }))),
        h('tbody', null, items.map((i, n) => h('tr', null,
          h('td', { text: n + 1 }), h('td', { text: i.name_ko || i.name_en || '(읽지 못함)' }), h('td', { text: i.cas || '-' }), h('td', { text: i.manufacturer || '-' }),
          h('td', { class: 'num', text: i.capacity_value ? `${fmtNum(Number(i.capacity_value))} ${i.capacity_unit || ''}` : '-' }),
          h('td', { class: 'num', text: i.images.length }), h('td', { class: 'small muted', text: i.note || '' })))))));
    go.disabled = false;
  });

  go.addEventListener('click', async () => {
    go.disabled = true; file.disabled = true;
    const rows = items.map((i, n) => {
      const li = h('div', { class: 'small', text: `${n + 1}. ${i.name_ko || i.name_en || '(이름 없음)'} — 대기` });
      return { li, i };
    });
    log.replaceChildren(h('h3', { text: '진행 상황' }), ...rows.map((r) => r.li));

    let existing = [];
    if (optSkip.checked) { try { existing = (await api('/api/reagents')).reagents; } catch { /* 중복 검사는 생략 */ } }
    const key = (r) => [r.cas, r.product_no, r.lot_no].map((x) => String(x || '').toLowerCase().trim()).join('|');
    const seen = new Set(existing.filter((r) => r.cas && r.product_no).map(key));

    const done = { ok: 0, skip: 0, fail: 0 };
    for (let n = 0; n < rows.length; n++) {
      const { li, i } = rows[n];
      const label = `${n + 1}. ${i.name_ko || i.name_en || '(이름 없음)'}`;
      const setLi = (text, cls) => { li.textContent = `${label} — ${text}`; li.className = `small ${cls || ''}`; };
      try {
        if (optSkip.checked && i.cas && i.product_no && seen.has(key(i))) { done.skip++; setLi('이미 등록되어 건너뜀', 'muted'); continue; }
        setLi('저장 중…');
        const body = { import: true };
        for (const k of IMPORT_FIELDS) if (i[k] !== null) body[k] = i[k];
        let r;
        try { r = await api('/api/reagents', { method: 'POST', body }); }
        catch (e) {
          if (!/CAS/.test(e.message)) throw e;
          // CAS 번호가 틀렸으면 CAS 만 빼고 저장하고 메모에 남김
          const bad = body.cas; delete body.cas; body.note = `가져온 CAS(${bad})가 형식에 맞지 않아 제외했습니다. 확인해 주세요.`;
          r = await api('/api/reagents', { method: 'POST', body });
        }
        for (let p = 0; p < i.images.length; p++) {
          await api(`/api/reagents/${r.id}/images`, { method: 'POST', raw: b64ToBlob(i.images[p].data, i.images[p].mime) });
        }
        done.ok++;
        li.replaceChildren(`${label} — 완료 `, badge(OCR, r.ocr_status), ' ', h('a', { href: `#/reagent/${r.id}`, text: '보기' }));
        li.className = 'small';
        if (r.cas && r.product_no) seen.add(key(r));
      } catch (e) { done.fail++; setLi(`실패: ${e.message}`, 'err'); li.style.color = 'var(--bad)'; }
    }
    log.append(alertBox(done.fail ? 'warn' : 'ok', `완료 ${done.ok}병 · 건너뜀 ${done.skip}병 · 실패 ${done.fail}병`), h('a', { class: 'btn primary', href: '#/dashboard', text: '대시보드로 가기' }));
    file.disabled = false;
  });

  view.append(
    h('h2', { text: '파일로 가져오기' }),
    h('div', { class: 'card' },
      h('p', { class: 'muted', text: '시약병 사진을 Claude에게 주면 라벨을 읽어 "가져오기 파일(.json)"로 만들어 줍니다. 그 파일을 여기에 올리면 사진과 시약 정보가 한꺼번에 등록됩니다.' }),
      h('label', { text: '가져오기 파일 (.json)' }), file,
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('label', { for: 'opt-skip', style: 'display:flex;gap:6px;align-items:center;margin:0' }, optSkip, '이미 등록된 시약(CAS·제품번호 동일)은 건너뛰기')),
      msg),
    preview,
    h('div', { class: 'row' }, go, h('span', { class: 'muted small', text: '진행 중에는 이 화면을 닫지 마세요.' })),
    log);
}

/* ============================ 시약 상세 ============================ */
async function viewReagent(view, id, mode = 'msds') {
  const stock = mode === 'stock';
  const base = stock ? 'stock' : 'reagent';
  view.append(h('p', { class: 'muted', text: '불러오는 중…' }));
  let data;
  try { data = await api(`/api/reagents/${id}`); }
  catch (e) { view.replaceChildren(alertBox('err', e.message), h('a', { href: '#/dashboard', text: '← 대시보드' })); return; }
  const { reagent: r, images, files, usage, bottles = [], search_links = [] } = data;
  const reload = () => render();
  const note = h('div');
  const say = (kind, text) => note.replaceChildren(alertBox(kind, text));
  const busy = (btn, label, fn) => async () => {
    btn.disabled = true; const old = btn.textContent; btn.textContent = label;
    try { await fn(); } catch (e) { say('err', e.message); btn.disabled = false; btn.textContent = old; }
  };

  // --- 정보 폼 ---
  const F = {};
  const field = (key, label, extra = {}) => { F[key] = h('input', { value: r[key] ?? '', ...extra }); return h('div', null, h('label', { text: label }), F[key]); };
  F.capacity_value = h('input', { type: 'number', step: 'any', min: '0', value: r.capacity_value ?? '' });
  F.capacity_unit = h('select', null, ['', 'g', 'kg', 'mg', 'mL', 'L'].map((u) => h('option', { value: u, text: u || '단위', selected: (r.capacity_unit || '') === u })));
  F.remaining_value = h('input', { type: 'number', step: 'any', min: '0', placeholder: '비우면 미개봉(전체 용량)', value: r.initial_remaining ?? '' });
  F.memo = h('textarea', { value: r.memo ?? '' });
  const saveBtn = h('button', { class: 'primary', text: '정보 저장' });
  saveBtn.addEventListener('click', busy(saveBtn, '저장 중…', async () => {
    const body = {};
    for (const k of ['name_ko', 'name_en', 'cas', 'formula', 'manufacturer', 'product_no', 'lot_no', 'purity', 'location']) body[k] = F[k].value;
    body.capacity_value = F.capacity_value.value; body.capacity_unit = F.capacity_unit.value; body.remaining_value = F.remaining_value.value; body.memo = F.memo.value;
    await api(`/api/reagents/${id}`, { method: 'PUT', body }); reload();
  }));

  // --- 사진 ---
  const reFile = h('input', { type: 'file', accept: 'image/*', multiple: true });
  const reBtn = h('button', { text: '사진 교체 후 다시 분석' });
  reBtn.addEventListener('click', async () => {
    if (!reFile.files.length) return say('warn', '교체할 사진을 먼저 선택하세요.');
    reBtn.disabled = true; reBtn.textContent = '처리 중…';
    try {
      const photos = [];
      for (const f of reFile.files) photos.push(await prepImage(f));
      for (let i = 0; i < photos.length; i++) await api(`/api/reagents/${id}/images${i === 0 ? '?replace=1' : ''}`, { method: 'POST', raw: photos[i].blob });
      await api(`/api/reagents/${id}/analyze`, { method: 'POST' });
      reload();
    } catch (e) { say('err', e.message); reBtn.disabled = false; reBtn.textContent = '사진 교체 후 다시 분석'; }
  });
  const reanalyze = h('button', { text: '현재 사진으로 다시 분석', disabled: !images.length });
  reanalyze.addEventListener('click', busy(reanalyze, '분석 중…', async () => { await api(`/api/reagents/${id}/analyze`, { method: 'POST' }); reload(); }));

  // --- MSDS ---
  const upFile = h('input', { type: 'file', accept: 'application/pdf,.pdf,image/jpeg,image/png,image/webp', multiple: true });
  const upBtn = h('button', { text: 'MSDS 파일 올리기 (PDF·사진)' });
  upBtn.addEventListener('click', async () => {
    const list = [...upFile.files];
    if (!list.length) return say('warn', '올릴 파일(PDF 또는 JPG·PNG 사진)을 먼저 선택하세요.');
    if (list.some((f) => f.size > 15 * 1024 * 1024)) return say('err', '파일 하나는 15MB 이하여야 합니다.');
    upBtn.disabled = true;
    let okCount = 0;
    try {
      for (const f of list) {
        upBtn.textContent = `올리는 중… (${okCount + 1}/${list.length})`;
        await api(`/api/reagents/${id}/msds-files?filename=${encodeURIComponent(f.name)}`, { method: 'POST', raw: f });
        okCount++;
      }
      reload();
    } catch (e) {
      say('err', `${okCount ? `${okCount}개 저장 후 ` : ''}${e.message}`);
      upBtn.disabled = false; upBtn.textContent = 'MSDS 파일 올리기 (PDF·사진)';
      if (okCount) reload();
    }
  });

  // --- MSDS 도서관에서 찾기: 검색 결과를 보여 주고, 맞는 것을 사람이 골라 연결 ---
  const linkedIds = new Set(files.map((f) => f.library_id).filter(Boolean));
  const initialQ = [r.name_ko, r.name_en].filter(Boolean).join(' ');
  const libQ = h('input', { type: 'search', value: initialQ, placeholder: '품명 또는 CAS 번호', maxlength: 100 });
  const libList = h('div', { class: 'cands' }, h('span', { class: 'muted small', text: '찾는 중…' }));
  let libLimit = 8;
  const libSearch = async () => {
    const qv = libQ.value.trim();
    const useReagent = qv === initialQ;   // 검색어를 바꿨으면 시약의 CAS·제조사는 쓰지 않는다
    const params = new URLSearchParams({ q: qv, limit: String(libLimit) });
    if (useReagent && r.cas) params.set('cas', r.cas);
    if (useReagent && r.manufacturer) params.set('maker', r.manufacturer);
    let out;
    try { out = await api(`/api/library?${params}`); }
    catch (e) { libList.replaceChildren(alertBox('err', e.message)); return; }
    if (!qv && !r.cas) { libList.replaceChildren(h('p', { class: 'muted small', text: '품명이나 CAS 번호를 입력하고 "찾기"를 누르세요.' })); return; }
    if (!out.total) {
      libList.replaceChildren(h('p', { class: 'muted small', text: out.all
        ? '도서관에서 찾지 못했습니다. 검색어를 바꿔 보거나, 아래 "MSDS 자료"에서 파일을 올려 주세요. 올린 파일은 도서관에도 함께 등록됩니다.'
        : 'MSDS 도서관이 비어 있습니다. 왼쪽 메뉴의 "MSDS 도서관"에서 파일을 먼저 올려 주세요.' }));
      return;
    }
    libList.replaceChildren(
      out.items.map((it) => h('div', { class: 'cand' },
        h('div', { class: 'cand-main' },
          h('div', { class: 'cand-title' }, h('b', { text: it.title_ko || it.title_en || it.filename }), it.title_ko && it.title_en ? h('span', { class: 'muted small', text: it.title_en }) : null,
            it.match === 'cas' ? h('span', { class: 'badge b-ok', text: 'CAS 일치' }) : h('span', { class: 'badge b-info', text: '이름 일치' })),
          h('div', { class: 'muted small', text: [it.cas ? `CAS ${it.cas}` : null, it.manufacturer, it.revised_on ? `개정 ${it.revised_on}` : null].filter(Boolean).join(' · ') || '-' }),
          h('div', { class: 'muted small cand-file', title: it.filename, text: it.filename })),
        h('div', { class: 'cand-act' },
          h('button', { class: 'small', text: '보기', onclick: () => openViewer(it.id, it.title_ko || it.filename, 'lib') }),
          linkedIds.has(it.id) ? h('span', { class: 'badge b-ok', text: '연결됨' })
            : h('button', { class: 'small primary', text: '이 MSDS 연결', onclick: async (e) => {
              const btn = e.currentTarget; btn.disabled = true; btn.textContent = '연결 중…';
              try { await api(`/api/reagents/${id}/library/${it.id}`, { method: 'POST' }); reload(); }
              catch (err) { say('err', err.message); btn.disabled = false; btn.textContent = '이 MSDS 연결'; }
            } })))),
      out.total > out.items.length ? h('button', { class: 'small', style: 'margin-top:8px', text: `더 보기 (${out.items.length}/${out.total})`, onclick: () => { libLimit += 8; libSearch(); } }) : null);
  };
  libQ.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); libLimit = 8; libSearch(); } });
  libSearch();
  const cLib =
    h('div', { class: 'card sec sec-lib' }, h('h3', { text: 'MSDS 도서관에서 찾기' }),
      h('p', { class: 'lede', text: '시약 정보(CAS·품명)로 도서관을 찾았습니다. 사진과 비교해서 맞는 MSDS를 골라 연결하세요.' }),
      h('div', { class: 'searchrow' }, libQ, h('button', { text: '찾기', onclick: () => { libLimit = 8; libSearch(); } })),
      h('div', { class: 'sect' }, libList));

  // --- 사용 기록 ---
  const u = {
    used_on: h('input', { type: 'date', value: today() }),
    grade: h('input', { placeholder: '예: 3학년', maxlength: 30 }),
    experiment: h('input', { placeholder: '실험 내용', maxlength: 300 }),
    amount: h('input', { type: 'number', step: 'any', min: '0', placeholder: `사용량${r.capacity_unit ? ` (${r.capacity_unit})` : ''}` }),
    note: h('input', { placeholder: '비고 (선택)', maxlength: 200 }),
  };
  const useBtn = h('button', { class: 'primary', text: '사용 기록 추가', disabled: r.remaining === null });
  useBtn.addEventListener('click', busy(useBtn, '저장 중…', async () => {
    await api(`/api/reagents/${id}/usage`, { method: 'POST', body: Object.fromEntries(Object.entries(u).map(([k, el]) => [k, el.value])) });
    reload();
  }));

  // --- 같은 시약 병 추가 (같은 MSDS, 병마다 용량·사용기록 따로) ---
  const B = {
    capacity_value: h('input', { type: 'number', step: 'any', min: '0', placeholder: '용량 (예: 500)' }),
    capacity_unit: h('select', null, ['mL', 'L', 'g', 'kg', 'mg'].map((u) => h('option', { value: u, text: u, selected: (r.capacity_unit || 'mL') === u }))),
    count: h('input', { type: 'number', min: '1', max: '20', step: '1', value: '1' }),
    remaining_value: h('input', { type: 'number', step: 'any', min: '0', placeholder: '비우면 미개봉' }),
    lot_no: h('input', { placeholder: 'Lot 번호 (선택)', maxlength: 60 }),
    location: h('input', { placeholder: `보관 장소 (비우면 "${r.location || '-'}")`, maxlength: 100 }),
  };
  const bottleBtn = h('button', { class: 'primary', text: '병 추가' });
  bottleBtn.addEventListener('click', busy(bottleBtn, '추가 중…', async () => {
    const out = await api(`/api/reagents/${id}/bottles`, { method: 'POST', body: Object.fromEntries(Object.entries(B).map(([k, el]) => [k, el.value])) });
    if (out.ids.length === 1) location.hash = `#/${base}/${out.ids[0]}`; else reload();
  }));

  const pct = r.capacity_value ? Math.max(0, Math.min(100, ((r.remaining ?? 0) / r.capacity_value) * 100)) : 0;

  const SECS = stock ? [['bottle', '병'], ['use', '사용 기록']] : [['info', '정보'], ['msds', 'MSDS 자료'], ['photo', '사진'], ['lib', 'MSDS 찾기']];
  view.classList.add('detail'); view.dataset.sec = stock ? 'bottle' : 'info';
  const tile = (label, val, sub, bar) => h('div', { class: 'tile' }, h('div', { class: 'muted small', text: label }), h('div', { class: 'big', text: val }),
    sub ? h('div', { class: 'muted small', text: sub }) : null, bar !== null && bar !== undefined ? h('div', { class: 'bar' }, h('i', { style: `width:${Math.round(bar)}%` })) : null);

  const cInfo =
    h('div', { class: 'card sec sec-info' }, h('h3', { text: '시약 정보' }),
      h('p', { class: 'lede', text: '사진에서 읽은 값입니다. 틀린 부분은 고쳐서 저장하세요.' }),
      h('div', { class: 'grid fgrid' },
        field('name_ko', '품명 (한글)'), field('name_en', '품명 (영문)'), field('cas', 'CAS 번호'), field('formula', '화학식'),
        field('manufacturer', '제조/판매사'), field('product_no', '제품번호'), field('lot_no', 'Lot 번호'), field('purity', '순도/등급'),
        h('div', null, h('label', { text: '전체 용량 (병 라벨 기준)' }), h('div', { class: 'inrow' }, F.capacity_value, F.capacity_unit)),
        h('div', null, h('label', { text: `현재 남은 양 (등록 시점${r.capacity_unit ? `, ${r.capacity_unit}` : ''})` }), F.remaining_value,
          h('div', { class: 'muted small', text: '이미 쓴 시약이면 지금 남아 있는 양을 입력하세요. 이후 사용 기록이 여기서 차감됩니다.' })),
        field('location', '보관 장소'),
        h('div', { class: 'span2' }, h('label', { text: '메모' }), F.memo)),
      h('div', { class: 'sect' }, saveBtn));
  const cPhoto =
    h('div', { class: 'card sec sec-photo' }, h('h3', { text: `사진 (${images.length})` }),
      h('p', { class: 'lede', text: '시약병 라벨 사진입니다. 인식이 틀렸다면 사진을 바꿔 다시 분석하세요.' }),
      images.length ? h('div', { class: 'gallery' }, images.map((im) => h('div', { class: 'photo' },
        h('a', { href: '#', onclick: async (e) => { e.preventDefault(); try { window.open(await mediaUrl('img', im.id), '_blank', 'noopener'); } catch { /* 무시 */ } } }, setMedia(h('img', { alt: '시약병 사진', loading: 'lazy' }), 'img', im.id)),
        h('button', { text: '×', title: '사진 삭제', onclick: async () => { if (!confirm('이 사진을 삭제할까요?')) return; try { await api(`/api/images/${im.id}`, { method: 'DELETE' }); reload(); } catch (e) { say('err', e.message); } } }))))
        : h('p', { class: 'muted', text: '사진이 없습니다.' }),
      h('div', { class: 'sect' }, h('label', { text: '새 사진으로 바꾸기 (기존 사진은 모두 교체됩니다)' }), reFile,
        h('div', { class: 'row', style: 'margin-top:10px' }, reBtn, reanalyze)));
  const cMsds =
    h('div', { class: 'card sec sec-msds' }, h('h3', { text: 'MSDS 자료' }),
      h('p', { class: 'lede', text: '업체 사이트에서 찾거나 파일을 올려 이 시약에 저장합니다.' }),
      h('div', { class: 'row' }, h('a', { class: 'btn primary', href: `https://www.google.com/search?q=${encodeURIComponent([r.name_ko || r.name_en, r.manufacturer].filter(Boolean).join(' '))}`, target: '_blank', rel: 'noopener noreferrer', text: '구글에서 웹 검색' })),
      search_links.length ? h('div', { class: 'sect' },
        h('h4', { text: '업체 사이트에서 직접 찾기' }),
        h('div', { class: 'sitelinks' }, search_links.map((sl) => h('div', { class: 'sl' },
          h('b', { text: sl.site }),
          h('div', { class: 'row' }, sl.links.map((l) => h('a', { class: 'btn small', href: safeHref(l.url), target: '_blank', rel: 'noopener noreferrer', title: l.query, text: l.google ? `${l.label} (구글)` : `${l.label}로 검색` }))))))) : null,
      h('div', { class: 'sect' }, h('h4', { text: `저장된 MSDS 파일 (${files.length})` }),
        files.length ? h('ul', { class: 'filelist' }, files.map((f) => h('li', null,
          h('a', { href: '#', text: f.filename, onclick: (e) => { e.preventDefault(); openViewer(f.id, f.filename); } }), ' ', fileLink('msds', f.id, '[다운로드]', 'small'), h('span', { class: 'muted small', text: ` (${Math.round(f.size / 1024)}KB · ${f.mime && f.mime !== 'application/pdf' ? '사진 · ' : ''}${f.source === 'auto' ? '이전 자동 저장' : f.source === 'library' ? '도서관 연결' : '직접 업로드'}) ` }),
          h('button', { class: 'small danger', text: f.library_id ? '연결 해제' : '삭제', onclick: async () => { if (!confirm(f.library_id ? '이 시약과 MSDS 파일의 연결을 해제할까요? (도서관의 파일은 지워지지 않습니다)' : '이 파일을 삭제할까요?')) return; try { await api(`/api/msds-files/${f.id}`, { method: 'DELETE' }); reload(); } catch (e) { say('err', e.message); } } }))))
          : h('p', { class: 'muted small', text: '저장된 파일이 없습니다. "MSDS 도서관에서 찾기"에서 연결하거나, 파일을 직접 올리세요.' })),
      h('div', { class: 'sect' }, h('h4', { text: '파일 직접 올리기' }),
        h('div', { class: 'row' }, h('div', { style: 'flex:1;min-width:220px' }, upFile), upBtn),
        h('p', { class: 'muted small', style: 'margin-top:8px', text: '올린 파일은 MSDS 도서관에도 함께 등록되어, 다음에 같은 시약을 찾을 때 검색됩니다.' })));
  const cBottle =
    h('div', { class: 'card sec sec-bottle' }, h('h3', { text: `같은 시약의 병 (${Math.max(bottles.length, 1)}병)` }),
      h('p', { class: 'muted small', text: '같은 시약·같은 MSDS인데 용량이 다른 병(또는 같은 병 여러 개)을 따로 등록합니다. 시약 정보와 저장된 MSDS 파일이 복사되고, 용량·사용 기록·남은 양은 병마다 따로 계산됩니다.' }),
      bottles.length > 1 ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', { text: '번호' }), h('th', { text: 'Lot' }), h('th', { text: '보관 장소' }), h('th', { class: 'num', text: '용량' }), h('th', { class: 'num', text: '남은 양' }))),
        h('tbody', null, bottles.map((b) => h('tr', { class: b.id === id ? 'on' : 'click', style: b.id === id ? 'font-weight:700' : '', onclick: () => { if (b.id !== id) location.hash = `#/${base}/${b.id}`; } },
          h('td', { text: b.id === id ? `${b.id} (현재)` : b.id }), h('td', { text: b.lot_no || '-' }), h('td', { text: b.location || '-' }),
          h('td', { class: 'num', text: b.capacity_value === null ? '-' : `${fmtNum(b.capacity_value)} ${b.capacity_unit}` }),
          h('td', { class: 'num', text: b.remaining === null ? '-' : `${fmtNum(b.remaining)} ${b.capacity_unit}` })))))) : null,
      h('div', { class: 'grid g4', style: 'margin-top:10px' },
        h('div', null, h('label', { text: '새 병 용량' }), B.capacity_value),
        h('div', null, h('label', { text: '단위' }), B.capacity_unit),
        h('div', null, h('label', { text: '같은 용량 병 수' }), B.count),
        h('div', null, h('label', { text: '현재 남은 양 (쓰던 병이면)' }), B.remaining_value),
        h('div', null, h('label', { text: 'Lot 번호' }), B.lot_no),
        h('div', null, h('label', { text: '보관 장소' }), B.location)),
      h('div', { style: 'margin-top:10px' }, bottleBtn));
  const cUse =
    h('div', { class: 'card sec sec-use' }, h('h3', { text: '사용 기록' }),
      r.remaining === null ? alertBox('warn', '전체 용량(또는 현재 남은 양)을 먼저 입력해야 사용량을 기록할 수 있습니다.') : null,
      h('div', { class: 'grid g4' },
        h('div', null, h('label', { text: '사용 날짜' }), u.used_on), h('div', null, h('label', { text: '학년' }), u.grade),
        h('div', null, h('label', { text: '사용량' }), u.amount), h('div', null, h('label', { text: '비고' }), u.note)),
      h('div', { style: 'margin-top:10px' }, h('label', { text: '실험 내용' }), u.experiment),
      h('div', { style: 'margin-top:10px' }, useBtn),
      usage.length
        ? h('div', { class: 'table-wrap', style: 'margin-top:12px' }, h('table', null,
          h('thead', null, h('tr', null, h('th', { text: '날짜' }), h('th', { text: '학년' }), h('th', { text: '실험 내용' }), h('th', { class: 'num', text: '사용량' }), h('th', { text: '비고' }), h('th', null))),
          h('tbody', null, usage.map((x) => h('tr', null, h('td', { text: x.used_on }), h('td', { text: x.grade || '-' }), h('td', { text: x.experiment }),
            h('td', { class: 'num', text: `${fmtNum(x.amount)} ${r.capacity_unit || ''}` }), h('td', { text: x.note || '' }),
            h('td', null, h('button', { class: 'small danger', text: '삭제', onclick: async () => { if (!confirm('이 사용 기록을 삭제할까요? 남은 양이 다시 계산됩니다.')) return; try { await api(`/api/usage/${x.id}`, { method: 'DELETE' }); reload(); } catch (e) { say('err', e.message); } } })))))))
        : h('p', { class: 'muted', text: '아직 사용 기록이 없습니다.' }));

  view.replaceChildren(
    h('div', { class: 'row', style: 'margin-bottom:4px' }, h('a', { href: stock ? '#/ledger' : '#/dashboard', text: stock ? '← 관리 대장' : '← 대시보드' }), h('span', { class: 'spacer' }),
      h('a', { class: 'btn small', href: `#/${stock ? 'reagent' : 'stock'}/${id}`, text: stock ? 'MSDS·시약 정보 보기' : '재고·사용 기록 보기' }),
      stock ? null : h('button', { class: 'danger small', text: '이 시약 삭제', onclick: async () => { if (!confirm(`"${nameOf(r)}" 과(와) 사진·MSDS·사용기록을 모두 삭제합니다. 계속할까요?`)) return; try { await api(`/api/reagents/${id}`, { method: 'DELETE' }); location.hash = '#/dashboard'; } catch (e) { say('err', e.message); } } })),
    h('h2', { text: nameOf(r) }),
    stock ? null : h('div', { class: 'row', style: 'margin-bottom:8px' }, badge(OCR, r.ocr_status), badge(MSDS, files.length ? 'saved' : 'none')),
    note,
    stock ? null : r.ocr_status === 'retake' ? alertBox('err', `사진을 다시 올려 주세요. ${cleanNote(r.ocr_note)}`) : (cleanNote(r.ocr_note) ? alertBox('warn', cleanNote(r.ocr_note)) : null),

    // 재고
    stock ? h('div', { class: 'tiles' },
      tile('전체 용량', r.capacity_value === null ? '미입력' : `${fmtNum(r.capacity_value)} ${r.capacity_unit}`, r.initial_remaining !== null && r.initial_remaining !== undefined ? `등록 시 남은 양 ${fmtNum(r.initial_remaining)} ${r.capacity_unit || ''}` : null),
      tile('사용한 양', r.capacity_value === null ? '-' : `${fmtNum(r.used_amount)} ${r.capacity_unit}`),
      tile('남은 양 (자동 계산)', r.remaining === null ? '-' : `${fmtNum(r.remaining)} ${r.capacity_unit}`),
      tile('남은 비율', r.capacity_value ? `${Math.round(pct)}%` : '-', null, r.capacity_value ? pct : null)) : null,

    // 모바일용 구역 탭
    h('div', { class: 'seg' }, SECS.map(([k, label]) => h('button', { class: k === view.dataset.sec ? 'on' : '', text: label, onclick: (e) => { view.dataset.sec = k; for (const x of e.currentTarget.parentNode.children) x.classList.toggle('on', x === e.currentTarget); window.scrollTo({ top: 0 }); } }))),

    stock
      ? h('div', { class: 'dgrid' }, h('div', { class: 'dcol' }, cBottle), h('div', { class: 'dcol' }, cUse))
      : [h('div', { class: 'dgrid' }, cInfo, cMsds), h('div', { class: 'dgrid' }, cPhoto, cLib)]);
}

/* ============================ MSDS 도서관 ============================ */
/** 따옴표가 있는 CSV 를 행 배열로 (폴더의 "MSDS 목록" CSV 에서 게시글 주소를 읽을 때 사용) */
function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let inQ = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) { if (c === '"') { if (src[i + 1] === '"') { cur += '"'; i++; } else inQ = false; } else cur += c; }
    else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

const MB = (n) => (n / 1048576).toFixed(1);

/** 폴더(하위 폴더 포함) 또는 여러 파일을 한꺼번에 도서관에 올리는 상자 */
function bulkUploader(onDone) {
  const dirIn = h('input', { type: 'file', webkitdirectory: true, multiple: true, hidden: true });
  const fileIn = h('input', { type: 'file', accept: 'application/pdf,.pdf,image/jpeg,image/png,image/webp', multiple: true, hidden: true });
  const zipIn = h('input', { type: 'file', accept: '.zip,application/zip,application/x-zip-compressed', multiple: true, hidden: true });
  const canDir = !/Android|iPad|iPhone|iPod/i.test(navigator.userAgent) && !matchMedia('(pointer: coarse)').matches;   // 태블릿 브라우저는 폴더 선택이 안 된다
  const info = h('div', { class: 'muted' });
  const bar = h('i', { style: 'width:0%' });
  const barBox = h('div', { class: 'bar', hidden: true }, bar);
  const live = h('div', { class: 'small' });
  const result = h('div');
  const startBtn = h('button', { class: 'primary', text: '업로드 시작', disabled: true });
  const stopBtn = h('button', { text: '중단', hidden: true });
  let items = [];
  let stopped = false;
  let running = false;

  const pick = async (fileList) => {
    result.replaceChildren(); live.textContent = ''; barBox.hidden = true; bar.style.width = '0%';
    const all = [...fileList];
    const urlMap = new Map();
    const csv = all.find((f) => /\.csv$/i.test(f.name));
    if (csv) {
      try {
        const rows = parseCsv(await csv.text());
        const ip = (rows[0] || []).indexOf('ZIP내경로'); const iu = (rows[0] || []).indexOf('게시글URL');
        if (ip >= 0 && iu >= 0) for (const r of rows.slice(1)) if (r[ip] && r[iu]) urlMap.set(r[ip].normalize('NFC'), r[iu]);
      } catch { /* 목록 파일을 못 읽어도 업로드는 가능 */ }
    }
    items = [];
    let ignored = 0;
    const addItem = (name, size, folder, getBlob, relKey) => {
      if (!/\.(pdf|jpe?g|png|webp)$/i.test(name)) { ignored++; return; }
      items.push({
        name, size, getBlob, folder, url: urlMap.get(relKey.normalize('NFC')) || '',
        skip: size < 1024 ? '내용이 비었거나 오류 페이지' : size > 15 * 1024 * 1024 ? '15MB 초과' : null,
      });
    };
    for (const f of all) {
      if (/\.zip$/i.test(f.name)) {   // zip 안의 파일을 펼쳐서 목록에 넣는다 (파일은 올릴 때 하나씩 푼다)
        try {
          for (const e of await window.Zip.readZip(f)) {
            if (e.dir || /(^|\/)(__MACOSX|\.DS_Store)/.test(e.name)) continue;
            if (/\.csv$/i.test(e.name) && !urlMap.size) {
              try {
                const rows = parseCsv(await (await e.blob()).text());
                const ip = (rows[0] || []).indexOf('ZIP내경로'); const iu = (rows[0] || []).indexOf('게시글URL');
                if (ip >= 0 && iu >= 0) for (const r of rows.slice(1)) if (r[ip] && r[iu]) urlMap.set(r[ip].normalize('NFC'), r[iu]);
              } catch { /* 무시 */ }
              continue;
            }
            const parts = e.name.split('/');
            const base = parts[parts.length - 1];
            addItem(base, e.size, parts.slice(0, -1).join('/'), () => e.blob(), `${parts[parts.length - 2] || ''}/${base}`);
          }
        } catch (err) { result.append(alertBox('err', `${f.name}: ${err.message}`)); }
        continue;
      }
      const parts = (f.webkitRelativePath || f.name).split('/');
      addItem(f.name, f.size, parts.length > 2 ? parts.slice(1, -1).join('/') : '', async () => f, `${parts[parts.length - 2] || ''}/${f.name}`);
    }
    const ok = items.filter((x) => !x.skip);
    const bad = items.filter((x) => x.skip);
    info.replaceChildren(
      h('div', null, h('b', { text: `올릴 파일 ${ok.length}개` }), ` (${MB(ok.reduce((a, x) => a + x.size, 0))}MB)`,
        bad.length ? ` · 제외 ${bad.length}개 (오류 페이지·빈 파일 등)` : '', ignored ? ` · PDF가 아니라서 무시 ${ignored}개` : '', urlMap.size ? ` · 게시글 주소 ${urlMap.size}건 읽음` : ''),
      bad.length ? h('details', { class: 'small', style: 'margin-top:4px' }, h('summary', { text: '제외된 파일 보기' }), h('ul', { class: 'plain' }, bad.slice(0, 60).map((x) => h('li', { text: `${x.name} — ${x.skip}` })))) : null);
    startBtn.disabled = !ok.length;
  };
  dirIn.addEventListener('change', () => pick(dirIn.files));
  fileIn.addEventListener('change', () => pick(fileIn.files));
  zipIn.addEventListener('change', () => pick(zipIn.files));

  const send = async (it) => {
    const qs = new URLSearchParams({ filename: it.name });
    if (it.folder) qs.set('folder', it.folder);
    if (it.url) qs.set('source_url', it.url);
    for (let attempt = 0; ; attempt++) {
      try { return await api(`/api/library?${qs}`, { method: 'POST', raw: await it.getBlob() }); }
      catch (e) {
        if (/\(429\)/.test(e.message) && attempt < 5) { await new Promise((r) => setTimeout(r, 6000)); continue; }   // 요청이 몰리면 잠시 쉬었다가 다시
        throw e;
      }
    }
  };

  startBtn.addEventListener('click', async () => {
    const todo = items.filter((x) => !x.skip);
    if (!todo.length || running) return;
    running = true; stopped = false;
    startBtn.disabled = true; stopBtn.hidden = false; barBox.hidden = false; result.replaceChildren();
    const st = { created: 0, dup: 0, fail: 0 }; const fails = [];
    let next = 0; let done = 0;
    const paint = () => { bar.style.width = `${Math.round((done / todo.length) * 100)}%`; live.textContent = `${done} / ${todo.length}개 처리 · 새로 등록 ${st.created} · 이미 있음 ${st.dup} · 실패 ${st.fail}`; };
    paint();
    const worker = async () => {
      while (!stopped) {
        const i = next++;
        if (i >= todo.length) return;
        try { const out = await send(todo[i]); if (out.duplicate) st.dup++; else st.created++; }
        catch (e) { st.fail++; fails.push(`${todo[i].name}: ${e.message}`); }
        done++; paint();
      }
    };
    await Promise.all([worker(), worker()]);   // 태블릿 메모리를 아끼려고 2개씩
    running = false; stopBtn.hidden = true; startBtn.disabled = false;
    const skipped = items.length - todo.length;
    result.replaceChildren(
      alertBox(st.fail ? 'warn' : 'ok', `${stopped ? '중단했습니다. ' : '완료. '}새로 등록 ${st.created}개 · 이미 도서관에 있어 건너뜀 ${st.dup}개${skipped ? ` · 제외 ${skipped}개` : ''} · 실패 ${st.fail}개`),
      fails.length ? h('details', { class: 'small' }, h('summary', { text: '실패한 파일 보기' }), h('ul', { class: 'plain' }, fails.slice(0, 60).map((t) => h('li', { text: t })))) : null,
      h('p', { class: 'muted small', text: '같은 폴더를 다시 올려도 이미 들어 있는 파일은 건너뛰므로 안전합니다.' }));
    onDone();
  });
  stopBtn.addEventListener('click', () => { stopped = true; stopBtn.disabled = true; });

  return h('details', { class: 'card bulk' },
    h('summary', null, h('b', { text: 'MSDS 파일 올리기' }), h('span', { class: 'muted small', text: '  폴더째 또는 여러 파일을 한꺼번에' })),
    h('p', { class: 'muted small', style: 'margin:10px 0' }, 'PDF에서 품명·CAS 번호·제조사·개정일을 자동으로 읽어 채웁니다. 읽지 못한 값은 파일·폴더 이름에서 채우고, 목록에서 "수정"으로 고칠 수 있습니다.'),
    h('div', { class: 'row' },
      canDir ? h('button', { class: 'primary', text: '폴더 선택 (하위 폴더 포함)', onclick: () => dirIn.click() }) : null,
      h('button', { class: canDir ? '' : 'primary', text: '파일 여러 개 선택', onclick: () => fileIn.click() }),
      h('button', { text: 'zip 파일 선택 (폴더를 압축한 파일)', onclick: () => zipIn.click() }), dirIn, fileIn, zipIn),
    canDir ? null : h('p', { class: 'muted small', style: 'margin:8px 0 0', text: '태블릿에서는 폴더째 올릴 수 없습니다. 컴퓨터에서 MSDS 폴더를 zip 으로 압축해 태블릿으로 옮긴 뒤 "zip 파일 선택"으로 올리면 하위 폴더까지 한 번에 등록됩니다.' }),
    h('div', { style: 'margin-top:10px' }, info),
    h('div', { class: 'row', style: 'margin-top:10px' }, startBtn, stopBtn),
    barBox, live, result);
}

async function viewLibrary(view) {
  const note = h('div');
  const editBox = h('div');
  const count = h('div', { class: 'sub', text: '불러오는 중…' });
  const listBox = h('div', { class: 'card table-wrap' }, h('span', { class: 'muted', text: '불러오는 중…' }));
  const moreBox = h('div');
  const qIn = h('input', { type: 'search', placeholder: '품명·CAS 번호·제조사로 검색 (예: 염산, 7647-01-0)', maxlength: 100 });
  let limit = 50;
  let timer = null;
  let seq = 0;

  const uploader = bulkUploader(() => load());
  view.append(
    h('div', { class: 'pagehead' }, h('div', null, h('h2', { text: 'MSDS 도서관' }), count)),
    note, uploader, editBox,
    h('div', { class: 'row', style: 'margin:12px 0' }, h('div', { style: 'flex:1;min-width:240px' }, qIn)),
    listBox, moreBox);

  const say = (kind, text) => note.replaceChildren(alertBox(kind, text));

  function openEdit(it) {
    const F = {
      title_ko: h('input', { value: it.title_ko ?? '', maxlength: 150 }), title_en: h('input', { value: it.title_en ?? '', maxlength: 150 }),
      cas: h('input', { value: it.cas ?? '', maxlength: 20, placeholder: '예: 7647-01-0' }), cas_list: h('input', { value: it.cas_list ?? '', placeholder: '여러 개면 공백으로 구분' }),
      manufacturer: h('input', { value: it.manufacturer ?? '', maxlength: 80 }), supplier: h('input', { value: it.supplier ?? '', maxlength: 80 }),
      revised_on: h('input', { type: 'date', value: it.revised_on ?? '' }), source_url: h('input', { value: it.source_url ?? '', placeholder: 'https://…' }),
    };
    const fld = (k, label) => h('div', null, h('label', { text: label }), F[k]);
    const save = h('button', { class: 'primary', text: '저장' });
    save.addEventListener('click', async () => {
      save.disabled = true;
      try {
        await api(`/api/library/${it.id}`, { method: 'PUT', body: Object.fromEntries(Object.entries(F).map(([k, el]) => [k, el.value])) });
        editBox.replaceChildren(); say('ok', '저장했습니다.'); load();
      } catch (e) { say('err', e.message); save.disabled = false; }
    });
    editBox.replaceChildren(h('div', { class: 'card' }, h('h3', { text: 'MSDS 정보 수정' }), h('div', { class: 'muted small', style: 'margin-bottom:10px', text: it.filename }),
      h('div', { class: 'grid fgrid' }, fld('title_ko', '품명 (한글)'), fld('title_en', '품명 (영문)'), fld('cas', '대표 CAS 번호'), fld('cas_list', '이 MSDS의 모든 CAS 번호'),
        fld('manufacturer', '제조사'), fld('supplier', '공급사'), fld('revised_on', '개정일'), fld('source_url', '출처 주소 (선택)')),
      h('div', { class: 'row', style: 'margin-top:10px' }, save, h('button', { text: '취소', onclick: () => editBox.replaceChildren() }))));
    editBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function load() {
    const my = ++seq;
    const q = qIn.value.trim();
    let out;
    try { out = await api(`/api/library?${new URLSearchParams({ q, limit: String(limit) })}`); }
    catch (e) { listBox.replaceChildren(alertBox('err', e.message)); return; }
    if (my !== seq) return;
    count.textContent = out.all ? `총 ${out.all}건${q ? ` · 검색 결과 ${out.total}건` : ''}` : '아직 등록된 MSDS가 없습니다.';
    if (!out.all) uploader.open = true;
    if (!out.items.length) { listBox.replaceChildren(emptyNote(out.all ? '검색 결과가 없습니다.' : '위의 "MSDS 파일 올리기"로 폴더나 파일을 올려 주세요.')); moreBox.replaceChildren(); return; }
    listBox.replaceChildren(h('table', { class: 'libtable' },
      h('thead', null, h('tr', null, h('th', { text: '품명' }), h('th', { text: 'CAS' }), h('th', { text: '제조사' }), h('th', { text: '개정일' }), h('th', { class: 'num', text: '연결' }), h('th', null))),
      h('tbody', null, out.items.map((it) => h('tr', null,
        h('td', null, h('b', { text: it.title_ko || it.title_en || it.filename }), it.title_ko && it.title_en ? h('div', { class: 'muted small', text: it.title_en }) : null,
          h('div', { class: 'muted small ellip', title: it.filename, text: it.filename })),
        h('td', { class: 'nowrap', text: it.cas || '-' }), h('td', { text: it.manufacturer || '-' }), h('td', { class: 'nowrap', text: it.revised_on || '-' }),
        h('td', { class: 'num', text: it.link_count ? `${it.link_count}개 시약` : '-' }),
        h('td', { class: 'nowrap act' },
          h('button', { class: 'small', text: '보기', onclick: () => openViewer(it.id, it.title_ko || it.filename, 'lib') }), ' ',
          h('button', { class: 'small', text: '수정', onclick: () => openEdit(it) }), ' ',
          h('button', { class: 'small danger', text: '삭제', onclick: async () => {
            if (!confirm(`"${it.title_ko || it.title_en || it.filename}" 를 도서관에서 삭제할까요?`)) return;
            try { await api(`/api/library/${it.id}`, { method: 'DELETE' }); say('ok', '삭제했습니다.'); load(); } catch (e) { say('err', e.message); }
          } })))))));
    moreBox.replaceChildren(out.total > out.items.length ? h('button', { style: 'margin-top:10px', text: `더 보기 (${out.items.length}/${out.total})`, onclick: () => { limit += 50; load(); } }) : null);
  }
  qIn.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { limit = 50; load(); }, 250); });
  load();
}

/* ============================ 사용 기록 대장 (입력 + 전체 내역) ============================ */
async function viewUsage(view) {
  const note = h('div');
  const usageCharts = h('div', { class: 'panels two' });
  const listBox = h('div', { class: 'card table-wrap' }, h('span', { class: 'muted', text: '불러오는 중…' }));
  const formBox = h('div', { class: 'card' }, h('span', { class: 'muted', text: '불러오는 중…' }));
  view.append(
    h('div', { class: 'pagehead' }, h('div', null, h('h2', { text: '사용 기록 대장' }), h('div', { class: 'sub', text: '실험에 쓴 시약의 양을 기록합니다.' })), h('span', { class: 'spacer' }),
      csvLink('usage', '사용 내역 CSV'), h('a', { class: 'btn', href: '#/ledger', text: '관리 대장' })),
    note, formBox, usageCharts, h('h3', { style: 'margin-top:6px', text: '전체 사용 내역' }), listBox);

  let reagents;
  try { reagents = (await api('/api/reagents')).reagents; }
  catch (e) { formBox.replaceChildren(alertBox('err', e.message)); return; }
  const usable = reagents.filter((r) => r.remaining !== null);
  const byId = new Map(reagents.map((r) => [String(r.id), r]));

  const sel = h('select', null, [h('option', { value: '', text: '시약 선택' }), ...usable.map((r) => h('option', { value: r.id, text: `${nameOf(r)}${r.lot_no ? ` · Lot ${r.lot_no}` : ''} (남은 ${fmtNum(r.remaining)} ${r.capacity_unit || ''})` }))]);
  const u = {
    used_on: h('input', { type: 'date', value: today() }),
    grade: h('input', { placeholder: '예: 3학년', maxlength: 30 }),
    amount: h('input', { type: 'number', step: 'any', min: '0', placeholder: '사용량' }),
    experiment: h('input', { placeholder: '실험 내용', maxlength: 300 }),
    note: h('input', { placeholder: '비고 (선택)', maxlength: 200 }),
  };
  const unitTag = h('span', { class: 'muted small nowrap', text: '' });
  sel.addEventListener('change', () => { const r = byId.get(sel.value); unitTag.textContent = r && r.capacity_unit ? `단위: ${r.capacity_unit}` : ''; });
  const addBtn = h('button', { class: 'primary', text: '사용 기록 추가' });
  addBtn.addEventListener('click', async () => {
    note.replaceChildren();
    if (!sel.value) return note.replaceChildren(alertBox('warn', '시약을 먼저 선택하세요.'));
    addBtn.disabled = true; addBtn.textContent = '저장 중…';
    try {
      await api(`/api/reagents/${sel.value}/usage`, { method: 'POST', body: Object.fromEntries(Object.entries(u).map(([k, el]) => [k, el.value])) });
      const r = byId.get(sel.value);
      note.replaceChildren(alertBox('ok', `"${nameOf(r)}" 사용 기록을 저장했습니다.`));
      u.amount.value = ''; u.experiment.value = ''; u.note.value = '';   // 날짜·학년·시약은 유지해서 연속 입력
      await refresh();
    } catch (e) { note.replaceChildren(alertBox('err', e.message)); }
    addBtn.disabled = false; addBtn.textContent = '사용 기록 추가';
  });
  formBox.replaceChildren(
    h('h3', { text: '사용 기록 입력' }),
    usable.length ? null : alertBox('warn', '사용량을 기록하려면 시약의 전체 용량(또는 현재 남은 양)이 입력되어 있어야 합니다.'),
    h('div', { class: 'ugrid' },
      h('div', null, h('label', { text: '사용 날짜' }), u.used_on),
      h('div', { class: 'u-reagent' }, h('label', { text: '시약' }), sel),
      h('div', null, h('label', { text: '학년' }), u.grade),
      h('div', null, h('label', { text: '사용량' }), u.amount, unitTag),
      h('div', { class: 'u-exp' }, h('label', { text: '실험 내용' }), u.experiment),
      h('div', null, h('label', { text: '비고' }), u.note)),
    h('div', { style: 'margin-top:10px' }, addBtn));

  function drawUsageCharts(list) {
    if (!list.length) { usageCharts.replaceChildren(); return; }
    const now = new Date(); const months = [];
    for (let k = 5; k >= 0; k--) { const d = new Date(now.getFullYear(), now.getMonth() - k, 1); months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); }
    const counts = months.map((m) => list.filter((x) => String(x.used_on).startsWith(m)).length);
    const by = new Map();
    for (const x of list) { const k = x.name_ko || x.name_en || `#${x.reagent_id}`; by.set(k, (by.get(k) || 0) + 1); }
    const top = [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([label, value]) => ({ label, value }));
    usageCharts.replaceChildren(
      panel('월별 사용 횟수', '최근 6개월', chartBox((el) => Charts.bars(el, { labels: months.map((m) => `${Number(m.slice(5))}월`), values: counts, highlight: counts.length - 1, format: (v) => `${v}회`, tickFormat: (v) => (Number.isInteger(v) ? String(v) : ''), height: 160 }))),
      panel('많이 쓴 시약', '사용 횟수', chartBox((el) => Charts.barList(el, top, { format: (v) => `${v}회`, thin: false }))));
  }
  async function refresh() {
    try {
      const [rs, us] = await Promise.all([api('/api/reagents'), api('/api/usage')]);
      reagents = rs.reagents; byId.clear(); for (const r of reagents) byId.set(String(r.id), r);
      const keep = sel.value;   // 남은 양 표시 갱신
      for (const o of [...sel.options]) { const r = byId.get(o.value); if (r) o.textContent = `${nameOf(r)}${r.lot_no ? ` · Lot ${r.lot_no}` : ''} (남은 ${fmtNum(r.remaining)} ${r.capacity_unit || ''})`; }
      sel.value = keep;
      drawUsageCharts(us.usage);
      listBox.replaceChildren(us.usage.length ? h('table', null,
        h('thead', null, h('tr', null, h('th', { text: '날짜' }), h('th', { text: '시약' }), h('th', { text: '학년' }), h('th', { text: '실험 내용' }), h('th', { class: 'num', text: '사용량' }), h('th', { text: '비고' }), h('th', null))),
        h('tbody', null, us.usage.map((x) => h('tr', null,
          h('td', { class: 'nowrap', text: x.used_on }),
          h('td', null, h('a', { href: `#/stock/${x.reagent_id}`, text: x.name_ko || x.name_en || `#${x.reagent_id}` })),
          h('td', { text: x.grade || '-' }), h('td', { text: x.experiment }),
          h('td', { class: 'num nowrap', text: `${fmtNum(x.amount)} ${x.unit || ''}` }), h('td', { text: x.note || '' }),
          h('td', null, h('button', { class: 'small danger', text: '삭제', onclick: async () => {
            if (!confirm('이 사용 기록을 삭제할까요? 남은 양이 다시 계산됩니다.')) return;
            try { await api(`/api/usage/${x.id}`, { method: 'DELETE' }); await refresh(); } catch (e) { note.replaceChildren(alertBox('err', e.message)); }
          } }))))))
        : h('p', { class: 'muted', text: '사용 기록이 없습니다.' }));
    } catch (e) { listBox.replaceChildren(alertBox('err', e.message)); }
  }
  await refresh();
}

/* ============================ 관리 대장 ============================ */
/* 관리 대장: 같은 시약(group_id)의 병은 묶어서 보여주고, 단위가 같은 계열이면 합계 행을 붙인다. */
const UNIT_FACTOR = { mL: ['vol', 1], L: ['vol', 1000], g: ['mass', 1], kg: ['mass', 1000], mg: ['mass', 0.001] };
function sumLine(items) {
  const fam = new Set(items.map((x) => UNIT_FACTOR[x.capacity_unit]?.[0]));
  if (fam.has(undefined) || fam.size !== 1) return null;
  const unit = items[0].capacity_unit;
  const base = UNIT_FACTOR[unit][1];
  const tot = (k) => items.reduce((a, x) => a + (x[k] || 0) * UNIT_FACTOR[x.capacity_unit][1], 0) / base;
  return { unit, cap: tot('capacity_value'), used: tot('used_amount'), rem: tot('remaining') };
}
function remCell(r) {
  const p = pctOf(r);
  return h('td', { class: 'num remcell' }, r.remaining === null ? '-' : `${fmtNum(r.remaining)} ${r.capacity_unit}`,
    p === null ? null : h('div', { class: `bar ${p <= 0.2 ? 'low' : ''}` }, h('i', { style: `width:${Math.round(p * 100)}%` })));
}
function ledgerRows(list) {
  const groups = new Map();
  let no = 0; // 화면용 일련번호 (1부터, 등록 순서)
  for (const r of [...list].sort((a, b) => a.id - b.id)) {
    const key = r.group_id ? `g${r.group_id}` : `s${r.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const rows = [];
  for (const items of groups.values()) {
    items.sort((a, b) => a.id - b.id);
    if (items.length > 1) {
      const sum = sumLine(items.filter((x) => x.capacity_value !== null));
      rows.push(h('tr', { style: 'background:var(--raised)' },
        h('td', { text: '묶음' }), h('td', { colspan: 3 }, h('b', { text: `${nameOf(items[0])} · 같은 시약 ${items.length}병` })),
        h('td', { class: 'num', text: sum ? `합계 ${fmtNum(sum.cap)} ${sum.unit}` : '-' }),
        h('td', { class: 'num', text: sum ? `${fmtNum(sum.used)} ${sum.unit}` : '-' }),
        h('td', { class: 'num', text: sum ? `${fmtNum(sum.rem)} ${sum.unit}` : '-' })));
    }
    for (const r of items) {
      rows.push(h('tr', { class: 'click', onclick: () => { location.hash = `#/stock/${r.id}`; } },
        h('td', { text: ++no }), h('td', null, items.length > 1 ? '└ ' : '', h('b', { text: nameOf(r) }), r.lot_no ? h('span', { class: 'muted small', text: ` · Lot ${r.lot_no}` }) : null),
        h('td', { text: r.cas || '-' }), h('td', { text: r.location || '-' }),
        h('td', { class: 'num', text: r.capacity_value === null ? '-' : `${fmtNum(r.capacity_value)} ${r.capacity_unit}` }),
        h('td', { class: 'num', text: r.capacity_value === null ? '-' : `${fmtNum(r.used_amount)} ${r.capacity_unit}` }),
        remCell(r)));
    }
  }
  return rows;
}

async function viewLedger(view) {
  const box = h('div', { class: 'card table-wrap' }, h('span', { class: 'muted', text: '불러오는 중…' }));
  view.append(
    h('div', { class: 'pagehead' }, h('div', null, h('h2', { text: '시약 관리 대장' }), h('div', { class: 'sub', text: '시약을 누르면 그 시약의 병·사용 기록 화면으로 이동합니다.' }))),
    h('div', { class: 'row', style: 'margin-bottom:16px' },
      csvLink('reagents', '재고 대장 CSV'),
      csvLink('usage', '사용 내역 CSV'),
      h('a', { class: 'btn primary', href: '#/usage', text: '사용 기록 입력·보기' })),
    box);
  try {
    const rs = await api('/api/reagents');
    const list = rs.reagents;
    box.replaceChildren(list.length ? h('table', null,
      h('thead', null, h('tr', null, h('th', { text: '번호' }), h('th', { text: '품명' }), h('th', { text: 'CAS' }), h('th', { text: '보관 장소' }), h('th', { class: 'num', text: '전체 용량' }), h('th', { class: 'num', text: '사용량' }), h('th', { class: 'num', text: '남은 양' }))),
      h('tbody', null, ledgerRows(list)))
      : h('p', { class: 'muted', text: '등록된 시약이 없습니다.' }));
  } catch (e) { box.replaceChildren(alertBox('err', e.message)); }
}

boot();
