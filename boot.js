// 앱 시작: 저장소·API 모듈을 불러와 화면(app.js)이 쓸 수 있게 window 에 연결한다.
import * as Api from './js/api.js';
import * as Backup from './js/backup.js';
import * as Gemini from './js/gemini.js';
import * as Zip from './js/zip.js';
import * as Db from './js/db.js';

window.LocalApi = { request: Api.request, getFile: Api.getFile, exportCsv: Api.exportCsv };
window.Backup = Backup;
window.Gemini = Gemini;
window.Zip = Zip;
window.Db = Db;

window.appReady = Api.initApi().then(() => { Db.requestPersist(); });
window.appReady.catch(() => {});   // 화면 쪽(boot)이 오류를 보여 준다

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); window.__installPrompt = e; });

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
