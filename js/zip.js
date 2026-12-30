// 아주 작은 ZIP 도구 (외부 라이브러리 없음).
// 쓰기: 압축 없이 저장(PDF·JPG 는 이미 압축되어 있음). 읽기: 저장 + deflate(윈도우·안드로이드 압축 파일).
// 큰 파일은 Blob 조각으로만 이어 붙여 자바스크립트 메모리를 거의 쓰지 않는다. (4GB·65535개 이하)
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

let CRC_TABLE = null;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c >>> 0;
  }
  return CRC_TABLE;
}
function crcUpdate(crc, bytes) {
  const t = crcTable();
  let c = crc;
  for (let i = 0; i < bytes.length; i += 1) c = t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return c;
}
async function crcOfBlob(blob) {
  let c = 0xffffffff;
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    c = crcUpdate(c, value);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time: time & 0xffff, date: date & 0xffff };
}

/** entries: [{ name, data: Blob | Uint8Array | string }] → Blob(application/zip) */
export async function makeZip(entries, onProgress) {
  const parts = [];
  const central = [];
  let offset = 0;
  const { time, date } = dosDateTime();
  let i = 0;
  for (const e of entries) {
    const blob = e.data instanceof Blob ? e.data : new Blob([typeof e.data === 'string' ? enc.encode(e.data) : e.data]);
    const nameBytes = enc.encode(e.name);
    const crc = await crcOfBlob(blob);
    const size = blob.size;
    if (size > 0xfffffffe || offset > 0xfffffffe) throw new Error('백업 파일이 4GB 를 넘어 만들 수 없습니다. 사진·MSDS 를 줄여 주세요.');
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, time, true); lh.setUint16(12, date, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, nameBytes.length, true); lh.setUint16(28, 0, true);
    parts.push(lh.buffer, nameBytes, blob);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, time, true); ch.setUint16(14, date, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, nameBytes.length, true);
    ch.setUint32(42, offset, true);
    central.push(ch.buffer, nameBytes);
    offset += 30 + nameBytes.length + size;
    i += 1;
    if (onProgress && i % 20 === 0) onProgress(i, entries.length);
  }
  if (entries.length > 0xfffe) throw new Error('백업 파일 안의 항목이 너무 많습니다.');
  const cdSize = central.reduce((n, p) => n + (p.byteLength ?? p.length), 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

/** zip(File/Blob) → [{ name, size, dir, blob() }] */
export async function readZip(file) {
  const tailLen = Math.min(file.size, 65557);
  const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
  let p = -1;
  for (let i = tailLen - 22; i >= 0; i -= 1) { if (tail.getUint32(i, true) === 0x06054b50) { p = i; break; } }
  if (p < 0) throw new Error('zip 파일이 아니거나 손상되었습니다.');
  const count = tail.getUint16(p + 10, true);
  const cdSize = tail.getUint32(p + 12, true);
  const cdOff = tail.getUint32(p + 16, true);
  if (cdOff === 0xffffffff || count === 0xffff) throw new Error('너무 큰 zip(zip64)은 읽을 수 없습니다. 폴더를 나누어 다시 압축해 주세요.');
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const out = [];
  let o = 0;
  for (let n = 0; n < count; n += 1) {
    if (cd.getUint32(o, true) !== 0x02014b50) throw new Error('zip 파일 목록이 손상되었습니다.');
    const flags = cd.getUint16(o + 8, true);
    const method = cd.getUint16(o + 10, true);
    const csize = cd.getUint32(o + 20, true);
    const usize = cd.getUint32(o + 24, true);
    const nlen = cd.getUint16(o + 28, true);
    const elen = cd.getUint16(o + 30, true);
    const clen = cd.getUint16(o + 32, true);
    const lho = cd.getUint32(o + 42, true);
    const nameBytes = new Uint8Array(cd.buffer, cd.byteOffset + o + 46, nlen);
    const name = (flags & 0x0800) ? dec.decode(nameBytes) : decodeLegacy(nameBytes);
    o += 46 + nlen + elen + clen;
    out.push({
      name, size: usize, dir: name.endsWith('/'),
      async blob() {
        const lh = new DataView(await file.slice(lho, lho + 30).arrayBuffer());
        if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('zip 안의 파일이 손상되었습니다.');
        const start = lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
        const raw = file.slice(start, start + csize);
        if (method === 0) return raw;
        if (method === 8) {
          if (typeof DecompressionStream === 'undefined') throw new Error('이 브라우저는 압축 해제를 지원하지 않습니다. Chrome 을 최신으로 업데이트해 주세요.');
          return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
        }
        throw new Error('지원하지 않는 압축 방식입니다.');
      },
    });
  }
  return out;
}

// 윈도우 기본 압축은 한글 이름을 CP949 로 넣는 경우가 있다. UTF-8 로 읽고 깨지면 EUC-KR 로 다시 읽는다.
function decodeLegacy(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* 다음 */ }
  try { return new TextDecoder('euc-kr').decode(bytes); } catch { return dec.decode(bytes); }
}
