// PDF → 글자. pdf.js 를 처음 필요할 때만 불러온다. (vendor/pdfjs 에 넣어 두면 그것을, 없으면 CDN 을 쓴다.)
// 실패하면 null → 호출한 쪽이 파일명·폴더명만으로 정보를 채운다.
const LOCAL = new URL('../vendor/pdfjs/', import.meta.url).href;
const CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';

let libPromise = null;
async function loadLib() {
  if (libPromise) return libPromise;
  libPromise = (async () => {
    for (const base of [LOCAL, CDN]) {
      try {
        const mod = await import(`${base}pdf.min.mjs`);
        mod.GlobalWorkerOptions.workerSrc = `${base}pdf.worker.min.mjs`;
        return mod;
      } catch { /* 다음 후보 */ }
    }
    return null;
  })();
  return libPromise;
}

// 한 번에 하나씩만 처리 (태블릿 메모리 보호)
let chain = Promise.resolve();
export function pdfToText(data, maxPages = 30) {
  const job = chain.then(() => run(data, maxPages), () => run(data, maxPages));
  chain = job.catch(() => {});
  return job;
}

async function run(data, maxPages) {
  try {
    const lib = await loadLib();
    if (!lib) return null;
    const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : new Uint8Array(data);
    const doc = await lib.getDocument({ data: bytes, isEvalSupported: false, disableFontFace: true, useSystemFonts: false }).promise;
    const out = [];
    const n = Math.min(doc.numPages, maxPages);
    for (let p = 1; p <= n; p += 1) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      // pdftotext -layout 과 비슷하게: 같은 줄(y 좌표)은 한 줄로, 간격이 크면 공백 여러 칸
      let line = '', lastY = null, lastEnd = null;
      for (const it of tc.items) {
        if (!('str' in it)) continue;
        const y = Math.round(it.transform[5]);
        const x = it.transform[4];
        if (lastY !== null && Math.abs(y - lastY) > 3) { out.push(line); line = ''; lastEnd = null; }
        if (lastEnd !== null && x - lastEnd > 12) line += '   ';
        else if (lastEnd !== null && x - lastEnd > 1.5 && line && !line.endsWith(' ')) line += ' ';
        line += it.str;
        lastY = y; lastEnd = x + (it.width || 0);
        if (it.hasEOL) { out.push(line); line = ''; lastY = null; lastEnd = null; }
      }
      if (line) out.push(line);
      out.push('');
      page.cleanup();
    }
    await doc.destroy();
    return out.join('\n');
  } catch {
    return null;
  }
}
