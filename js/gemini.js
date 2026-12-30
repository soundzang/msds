// Gemini 직접 호출 (브라우저판). 키는 사용자가 이 기기의 설정에 넣은 것만 쓰며, 서버를 거치지 않고 구글로만 전송된다.
import { cleanStr, toNum, normUnit, isValidCas } from './util.js';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
export const DEFAULT_MODEL = 'gemini-flash-latest';

const LS = 'msds.gemini';
export function getGeminiSettings() {
  try { const v = JSON.parse(localStorage.getItem(LS) || '{}'); return { key: String(v.key || ''), model: String(v.model || DEFAULT_MODEL) }; }
  catch { return { key: '', model: DEFAULT_MODEL }; }
}
export function setGeminiSettings({ key, model }) {
  localStorage.setItem(LS, JSON.stringify({ key: String(key || '').trim(), model: String(model || '').trim() || DEFAULT_MODEL }));
}
export const geminiConfigured = () => !!getGeminiSettings().key;

export async function call(body, timeoutMs, modelOverride) {
  const { key, model: savedModel } = getGeminiSettings();
  const model = modelOverride || savedModel;
  if (!key) throw new Error('Gemini API 키가 없습니다. 설정 화면에서 키를 입력해 주세요.');
  let res;
  try {
    res = await fetch(`${API_BASE}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },   // 키는 주소가 아니라 헤더로 전달
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(err?.name === 'TimeoutError' ? 'AI 응답이 너무 늦습니다. 잠시 후 다시 시도하세요.' : '구글 AI 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.');
  }
  if (!res.ok) {
    const msg = res.status === 429 ? 'AI 사용 한도를 초과했습니다. 잠시 후 다시 시도하세요. (무료 한도는 분당·하루당 횟수가 정해져 있습니다)'
      : (res.status === 400 || res.status === 403) ? `AI 키 또는 모델 이름을 확인해 주세요. (오류 ${res.status})`
        : res.status === 404 ? 'AI 모델 이름을 찾을 수 없습니다. 설정에서 모델 이름을 확인해 주세요.'
          : `AI 서버 오류(${res.status})`;
    const e = new Error(msg); e.status = res.status; throw e;
  }
  return res.json();
}

export function textOf(json) {
  const parts = json?.candidates?.[0]?.content?.parts || [];
  return parts.map((p) => p.text || '').join('');
}

export function parseJson(text) {
  if (!text) return null;
  const cleaned = text.replace(/```json|```/gi, '');
  const a = cleaned.indexOf('{');
  const b = cleaned.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(cleaned.slice(a, b + 1)); } catch { return null; }
}

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** 키·모델이 맞는지 아주 작은 요청으로 확인 */
export async function testGemini() {
  const json = await call({ contents: [{ role: 'user', parts: [{ text: '숫자 1만 답하세요.' }] }], generationConfig: { temperature: 0, maxOutputTokens: 8 } }, 20_000);
  return !!json?.candidates?.length;
}

const ANALYZE_PROMPT = `당신은 학교 과학실 시약병의 라벨을 읽는 도우미입니다.
첨부된 사진들은 "같은 시약병 1병"을 여러 방향에서 찍은 것일 수 있습니다. 사진에 실제로 보이는 글자만 근거로 아래 JSON 하나만 출력하세요(설명 문장 금지).
보이지 않거나 확실하지 않은 값은 절대 추측하지 말고 null 로 두세요.

{
  "readable": true/false,         // 품명 또는 CAS 번호를 확실히 읽을 수 있으면 true. 사진이 흐리거나 너무 어둡거나 라벨이 잘렸거나 빛 반사로 글자를 읽을 수 없으면 false
  "problem": "문제가 있으면 이유를 한국어 한 문장으로(예: 라벨이 흐려서 글자가 읽히지 않습니다), 없으면 null",
  "name_ko": "한글 품명",
  "name_en": "영문 품명",
  "cas": "CAS 번호 (예: 7647-14-5)",
  "formula": "화학식",
  "manufacturer": "제조사 또는 판매사",
  "product_no": "제품번호 / 카탈로그 번호 (Cat. No., 제품코드)",
  "lot_no": "Lot 번호",
  "purity": "순도 또는 등급 (예: 99.5%, GR, EP, 특급)",
  "capacity_value": 숫자만 (병에 표기된 전체 내용량. 500 g 이면 500),
  "capacity_unit": "g, kg, mg, mL, L 중 하나"
}

주의:
- 전체 내용량은 '내용량', '용량', 'Net', 'Contents', 'Size', 'Vol.' 근처의 수치입니다. 농도(%), 분자량(g/mol), 비중, Cat. No. 숫자와 혼동하지 마세요.
- 한글과 영문이 함께 있으면 각각 해당 필드에 넣으세요.
- 여러 사진에서 같은 항목이 보이면 가장 선명한 것을 기준으로 하세요.`;

/**
 * images: [{ mime, blob }]
 * 반환: 정리된 라벨 정보 + 상태(ocr_status, ocr_note)
 */
export async function identifyReagent(images) {
  const parts = [{ text: ANALYZE_PROMPT }];
  for (const img of images) parts.push({ inlineData: { mimeType: img.mime, data: await toBase64(img.blob) } });
  const json = await call(
    { contents: [{ role: 'user', parts }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } },
    90_000,
  );
  const raw = parseJson(textOf(json));
  if (!raw) throw new Error('AI 응답을 해석하지 못했습니다. 다시 시도해 주세요.');

  const out = {
    name_ko: cleanStr(raw.name_ko, 120),
    name_en: cleanStr(raw.name_en, 160),
    cas: cleanStr(raw.cas, 20),
    formula: cleanStr(raw.formula, 60),
    manufacturer: cleanStr(raw.manufacturer, 100),
    product_no: cleanStr(raw.product_no, 60),
    lot_no: cleanStr(raw.lot_no, 60),
    purity: cleanStr(raw.purity, 60),
    capacity_value: toNum(raw.capacity_value),
    capacity_unit: normUnit(raw.capacity_unit),
  };
  const notes = [];

  if (out.cas && !isValidCas(out.cas)) {
    notes.push(`CAS 번호(${out.cas})가 형식/검증숫자에 맞지 않아 제외했습니다. 확인해 주세요.`);
    out.cas = null;
  }
  if (!(out.capacity_value > 0) || !out.capacity_unit) {
    out.capacity_value = null;
    out.capacity_unit = null;
  }

  const hasId = !!(out.name_ko || out.name_en || out.cas);
  let status;
  if (raw.readable === false || !hasId) {
    status = 'retake';
    notes.unshift(cleanStr(raw.problem, 200) || '라벨 글자를 읽을 수 없습니다. 더 밝은 곳에서 라벨이 선명하게 보이도록 다시 촬영해 주세요.');
  } else if (out.capacity_value === null) {
    status = 'partial';
    notes.push('전체 용량을 읽지 못했습니다. 용량이 보이는 부분을 다시 촬영하거나 직접 입력해 주세요.');
  } else {
    status = 'ok';
    if (raw.problem) notes.push(cleanStr(raw.problem, 200));
  }
  return { fields: out, ocr_status: status, ocr_note: notes.filter((n) => n && !/^(null|none|n\/a|없음|-)$/i.test(String(n).trim())).join(' ') || null };
}
