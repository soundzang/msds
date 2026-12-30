'use strict';
/* 설정·백업 화면 + 백업 알림. app.js 보다 먼저 불러오고, 함수는 화면을 그릴 때 호출된다. */

const fmtBytes = (n) => (n === null || n === undefined ? '-' : n >= 1073741824 ? `${(n / 1073741824).toFixed(2)}GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
const fmtWhen = (iso) => { try { return new Date(iso).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }); } catch { return iso; } };

/** 오래 백업하지 않았으면 모든 화면 위쪽에 알린다. */
async function backupBanner(view) {
  try {
    const c = await window.Backup.dataCounts();
    if (!(c.reagents + c.library)) return;
    const d = window.Backup.daysSinceBackup();
    if (d !== null && d < 7) return;
    if (!view.isConnected) return;
    view.prepend(h('div', { class: 'alert warn' },
      d === null ? '아직 백업한 적이 없습니다. 데이터는 이 기기에만 있어서, 기기를 초기화하거나 브라우저 데이터를 지우면 사라집니다. ' : `마지막 백업이 ${d}일 전입니다. `,
      h('a', { href: '#/settings', text: '지금 백업하기' })));
  } catch { /* 알림 실패는 무시 */ }
}

function viewSettings(view) {
  const B = window.Backup;
  const G = window.Gemini;
  const say = (box, kind, text) => box.replaceChildren(alertBox(kind, text));

  view.append(h('div', { class: 'pagehead' }, h('div', null, h('h2', { text: '설정·백업' }), h('div', { class: 'sub', text: '이 앱의 모든 데이터는 이 기기의 브라우저 안에만 저장됩니다. 서버가 없습니다.' }))));

  /* ---------- 1. AI 키 ---------- */
  const gs = G.getGeminiSettings();
  const keyIn = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'AIza… 로 시작하는 키', value: gs.key });
  const modelIn = h('input', { value: gs.model, placeholder: G.DEFAULT_MODEL, spellcheck: 'false' });
  const showKey = h('input', { type: 'checkbox', onchange: () => { keyIn.type = showKey.checked ? 'text' : 'password'; } });
  const aiMsg = h('div');
  const save = () => { G.setGeminiSettings({ key: keyIn.value, model: modelIn.value }); state.aiConfigured = G.geminiConfigured(); };
  view.append(h('div', { class: 'card' },
    h('h3', { text: '사진 자동 인식 (Gemini API 키)' }),
    h('p', { class: 'muted', style: 'margin:0 0 12px', text: '시약병 사진의 라벨을 읽으려면 본인의 Gemini API 키가 필요합니다. 키는 이 기기에만 저장되고, 백업 파일에도 들어가지 않습니다. 키가 없어도 정보를 직접 입력해 쓸 수 있습니다.' }),
    h('div', { class: 'grid g2' },
      h('div', null, h('label', { text: 'Gemini API 키' }), keyIn, h('label', { class: 'small muted', style: 'display:flex;gap:6px;align-items:center;margin-top:6px;font-weight:400' }, showKey, '키 보이기')),
      h('div', null, h('label', { text: '모델 이름 (바꾸지 않아도 됩니다)' }), modelIn)),
    h('div', { class: 'row', style: 'margin-top:12px' },
      h('button', { class: 'primary', text: '저장', onclick: () => { save(); say(aiMsg, 'ok', keyIn.value.trim() ? '저장했습니다.' : '키를 비웠습니다. 사진 자동 인식은 꺼집니다.'); } }),
      h('button', { text: '연결 시험', onclick: async (e) => {
        save();
        if (!G.geminiConfigured()) { say(aiMsg, 'warn', '먼저 키를 입력해 주세요.'); return; }
        e.target.disabled = true; say(aiMsg, 'ok', '확인하는 중…');
        try { await G.testGemini(); say(aiMsg, 'ok', '연결되었습니다. 이제 시약병 사진을 올리면 자동으로 읽습니다.'); }
        catch (ex) { say(aiMsg, 'err', ex.message); } finally { e.target.disabled = false; }
      } }),
      h('a', { class: 'btn', href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener noreferrer', text: '키 발급받는 곳 (구글 AI 스튜디오)' })),
    aiMsg,
    h('ul', { class: 'small muted', style: 'margin:12px 0 0;padding-left:18px' },
      h('li', { text: '사진은 구글의 AI 서버로 전송되어 읽힙니다. 학생 얼굴·이름이 찍히지 않게 시약병 라벨만 촬영하세요.' }),
      h('li', { text: '무료 사용량에는 분당·하루당 한도가 있고 모델마다 다릅니다. 한도를 넘으면 잠시 뒤 다시 시도하세요. 한도와 데이터 이용 조건은 구글 AI 스튜디오에서 확인하세요.' }),
      h('li', { text: '키는 다른 사람과 공유하지 마세요. 학교 공용 태블릿이라면 사용 후 키를 비우는 것이 안전합니다.' }))));

  /* ---------- 2. 백업 ---------- */
  const stat = h('div', { class: 'small muted' });
  const last = h('div');
  const prog = h('div', { class: 'small muted' });
  const ready = h('div');
  const bkMsg = h('div');
  const refreshStat = async () => {
    const [c, si] = await Promise.all([B.dataCounts(), window.Db.storageInfo()]);
    stat.textContent = `시약 ${c.reagents}병 · 사진 ${c.images}장 · MSDS 파일 ${c.library}개 · 사용 기록 ${c.usage}건 · 저장 공간 ${fmtBytes(si.usage)} 사용`;
    const l = B.lastBackup();
    const d = B.daysSinceBackup();
    last.replaceChildren(l ? alertBox(d >= 7 ? 'warn' : 'ok', `마지막 백업: ${fmtWhen(l.at)} (${d === 0 ? '오늘' : `${d}일 전`})${l.how ? ` · ${l.how}` : ''}`) : alertBox('warn', '아직 백업한 적이 없습니다.'));
  };
  refreshStat();

  const canShare = B.canShareFile(new File([new Blob(['x'])], 'a.zip', { type: 'application/zip' }));
  const makeBtn = h('button', { class: 'primary', text: '① 백업 파일 만들기' });
  makeBtn.addEventListener('click', async () => {
    makeBtn.disabled = true; ready.replaceChildren(); bkMsg.replaceChildren();
    try {
      const out = await B.createBackup((t) => { prog.textContent = t; });
      prog.textContent = '';
      const done = (how) => { B.markBackup({ how }); refreshStat(); };
      const row = h('div', { class: 'row' },
        h('button', { class: 'primary', text: '② 기기에 내려받기', onclick: () => { B.downloadBlob(out.blob, out.name); done('내려받기'); say(bkMsg, 'ok', `"${out.name}" 을(를) 내려받았습니다. 다운로드 폴더를 확인해 학교 드라이브나 USB 로 옮겨 두세요.`); } }),
        canShare ? h('button', { text: '② 공유로 보내기 (드라이브·메일 등)', onclick: async () => {
          try { if (await B.shareBackup(out.blob, out.name)) { done('공유'); say(bkMsg, 'ok', '공유 창으로 보냈습니다. 받는 곳에 파일이 올라갔는지 확인해 주세요.'); } }
          catch (ex) { say(bkMsg, 'err', ex.message); }
        } }) : null,
        B.canPickFolder() ? h('button', { text: '② 정해 둔 폴더에 저장', onclick: async () => {
          try {
            if (!(await B.getBackupFolder())) await B.pickBackupFolder();
            const where = await B.saveToFolder(out.blob, out.name);
            done(`폴더 ${where}`); say(bkMsg, 'ok', `"${where}" 폴더에 저장했습니다.`);
          } catch (ex) { if (ex?.name !== 'AbortError') say(bkMsg, 'err', ex.message); }
        } }) : null,
        B.canPickFolder() ? h('button', { class: 'small', text: '저장 폴더 바꾸기', onclick: async () => { try { const f = await B.pickBackupFolder(); say(bkMsg, 'ok', `저장 폴더: ${f.name}`); } catch { /* 취소 */ } } }) : null);
      ready.replaceChildren(alertBox('ok', `백업 파일을 만들었습니다 (${out.name}, ${fmtBytes(out.bytes)}). 아래 버튼으로 내보내야 백업이 끝납니다.`), row);
    } catch (ex) { say(bkMsg, 'err', ex.message || '백업을 만들지 못했습니다.'); prog.textContent = ''; }
    finally { makeBtn.disabled = false; }
  });
  view.append(h('div', { class: 'card' },
    h('h3', { text: '백업' }),
    h('p', { class: 'muted', style: 'margin:0 0 8px', text: '시약 정보·사진·MSDS 파일·사용 기록을 zip 파일 하나로 저장합니다. 기기를 바꾸거나 데이터를 잃었을 때 이 파일로 되돌립니다. 일주일에 한 번, 또는 많이 등록한 날 백업하세요.' }),
    stat, h('div', { style: 'margin:10px 0' }, last),
    h('div', { class: 'row' }, makeBtn, prog), h('div', { style: 'margin-top:10px' }, ready), bkMsg));

  /* ---------- 3. 복원 ---------- */
  const rsFile = h('input', { type: 'file', accept: '.zip,application/zip,application/x-zip-compressed' });
  const rsBox = h('div');
  rsFile.addEventListener('change', async () => {
    rsBox.replaceChildren();
    const f = rsFile.files[0];
    if (!f) return;
    say(rsBox, 'ok', '백업 파일을 확인하는 중…');
    try {
      const { data } = await B.inspectBackup(f);
      const c = data.counts || {};
      const go = h('button', { class: 'danger', text: '이 백업으로 되돌리기 (현재 데이터는 모두 지워집니다)' });
      const prog2 = h('div', { class: 'small muted' });
      go.addEventListener('click', async () => {
        if (!confirm('지금 이 기기에 있는 데이터가 모두 지워지고 백업 내용으로 바뀝니다. 계속할까요?')) return;
        go.disabled = true;
        try {
          const r = await B.restoreBackup(f, (t) => { prog2.textContent = t; });
          try { sessionStorage.removeItem('dashCache'); } catch { /* 무시 */ }
          say(rsBox, 'ok', `복원했습니다. (시약 ${r.counts.reagents ?? '?'}병, MSDS ${r.counts.library ?? '?'}개) 잠시 뒤 새로 고칩니다.`);
          setTimeout(() => { location.hash = '#/dashboard'; location.reload(); }, 1200);
        } catch (ex) { say(rsBox, 'err', `복원하지 못했습니다: ${ex.message}`); go.disabled = false; }
      });
      rsBox.replaceChildren(alertBox('warn', `백업 시각 ${fmtWhen(data.created_at)} · 시약 ${c.reagents ?? 0}병 · 사진 ${c.images ?? 0}장 · MSDS ${c.library ?? 0}개 · 사용 기록 ${c.usage ?? 0}건`), h('div', { class: 'row', style: 'margin-top:8px' }, go), prog2);
    } catch (ex) { say(rsBox, 'err', ex.message); }
  });
  view.append(h('div', { class: 'card' },
    h('h3', { text: '복원' }),
    h('p', { class: 'muted', style: 'margin:0 0 10px', text: '백업 zip 파일을 고르면 내용을 먼저 보여 주고, 확인한 뒤에 되돌립니다. 복원하면 이 기기의 현재 데이터는 백업 내용으로 완전히 바뀝니다.' }),
    rsFile, h('div', { style: 'margin-top:10px' }, rsBox)));

  /* ---------- 4. 데이터 보호 ---------- */
  const persistBox = h('div');
  const showPersist = async () => {
    const si = await window.Db.storageInfo();
    persistBox.replaceChildren(
      alertBox(si.persisted ? 'ok' : 'warn', si.persisted ? '브라우저가 이 앱의 데이터를 임의로 지우지 않도록 보호하고 있습니다.' : '아직 보호 요청을 하지 않았거나 브라우저가 허용하지 않았습니다. 저장 공간이 부족할 때 브라우저가 데이터를 정리할 수 있으니 백업을 꼭 해 두세요.'),
      h('div', { class: 'small muted', style: 'margin-top:6px', text: `사용 중 ${fmtBytes(si.usage)} / 사용 가능 한도 약 ${fmtBytes(si.quota)}` }));
  };
  showPersist();
  const inst = window.__installPrompt;
  view.append(h('div', { class: 'card' },
    h('h3', { text: '데이터 보호와 설치' }),
    persistBox,
    h('div', { class: 'row', style: 'margin-top:10px' },
      h('button', { text: '데이터 보호 요청', onclick: async () => { await window.Db.requestPersist(); showPersist(); } }),
      inst ? h('button', { class: 'primary', text: '홈 화면에 앱으로 설치', onclick: async () => { try { inst.prompt(); await inst.userChoice; } catch { /* 무시 */ } } }) : null),
    h('ul', { class: 'small muted', style: 'margin:12px 0 0;padding-left:18px' },
      h('li', { text: '안드로이드 Chrome: 오른쪽 위 ⋮ 메뉴 → "홈 화면에 추가" 또는 "앱 설치"를 하면 앱처럼 열리고 데이터도 더 안전하게 유지됩니다.' }),
      h('li', { text: '"사이트 데이터 삭제"·"브라우저 데이터 삭제"를 하면 이 앱의 데이터도 함께 지워집니다. 삭제 전에 꼭 백업하세요.' }),
      h('li', { text: '컴퓨터와 태블릿은 서로 자동으로 맞춰지지 않습니다. 옮기려면 백업 파일을 만들어 다른 기기에서 복원하세요.' }))));

  /* ---------- 5. 초기화 ---------- */
  view.append(h('div', { class: 'card' },
    h('h3', { text: '이 기기의 데이터 모두 지우기' }),
    h('p', { class: 'muted', style: 'margin:0 0 10px', text: '공용 기기를 반납하거나 처음부터 다시 시작할 때 사용합니다. 지운 데이터는 되돌릴 수 없으니 먼저 백업하세요.' }),
    h('button', { class: 'danger', text: '모든 데이터 지우기', onclick: async () => {
      const t = prompt('모든 시약·사진·MSDS 파일·사용 기록이 지워집니다. 계속하려면 "삭제" 라고 입력하세요.');
      if (t !== '삭제') return;
      await window.Db.wipeAll({ keepMeta: false });
      try { localStorage.removeItem('msds.lastBackup'); sessionStorage.removeItem('dashCache'); } catch { /* 무시 */ }
      location.hash = '#/dashboard'; location.reload();
    } })));
}
