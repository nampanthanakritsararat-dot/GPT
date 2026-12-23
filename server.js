'use strict';
// เว็บแชท AI: ไม่ต้องติดตั้งแพ็กเกจเพิ่ม ใช้ Node.js 20 ขึ้นไป
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const env = process.env;
const PORT = env.PORT || 3000;
const APP_NAME = env.APP_NAME || 'แชท AI ของฉัน';
const APP_PASSWORD = env.APP_PASSWORD || '';
const GEMINI_API_KEY = env.GEMINI_API_KEY || '';
// เรียงจากฉลาดสุดก่อน ถ้าตัวแรกโควตาเต็มจะสลับไปตัวถัดไปเอง
const MODELS = (env.GEMINI_MODELS || 'gemini-4-hydrogen,gemini-3.8-flash,gemini-3.5-flash-lite')
  .split(',').map((s) => s.trim()).filter(Boolean);
const CF_ACCOUNT_ID = env.CF_ACCOUNT_ID || '';
const CF_API_TOKEN = env.CF_API_TOKEN || '';
const GEMINI_BASE = env.GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta';
const CF_BASE = env.CF_BASE || 'https://api.cloudflare.com/client/v4';
const IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';
const MAX_BODY = 8 * 1024 * 1024;

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const PAGE = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8')
  .split('__APP_NAME__').join(escapeHtml(APP_NAME));

class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ---------- จำกัดความถี่ กันคนอื่นเดารหัสหรือยิงจนโควตาหมด ----------
const buckets = new Map();
function hit(key, limit, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.n += 1;
  return b.n <= limit;
}
const blocked = (key, limit) => {
  const b = buckets.get(key);
  return Boolean(b && b.reset > Date.now() && b.n >= limit);
};
setInterval(() => {
  for (const [k, b] of buckets) if (b.reset < Date.now()) buckets.delete(k);
}, 60000).unref();

const digest = (s) => crypto.createHash('sha256').update(s).digest();
function checkAccess(req) {
  if (!APP_PASSWORD) throw new AppError(500, 'ยังไม่ได้ตั้งค่า APP_PASSWORD ใน Render');
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  if (blocked(`bad:${ip}`, 10) || blocked('bad:all', 100)) {
    throw new AppError(429, 'ใส่รหัสผิดหลายครั้ง รอ 10 นาทีแล้วลองใหม่');
  }
  let given = '';
  try { given = decodeURIComponent(req.headers['x-app-password'] || ''); } catch { /* รหัสเพี้ยน */ }
  if (!crypto.timingSafeEqual(digest(given), digest(APP_PASSWORD))) {
    hit(`bad:${ip}`, 10, 600000);
    hit('bad:all', 100, 600000);
    throw new AppError(401, 'รหัสผ่านไม่ถูกต้อง');
  }
  if (!hit(`use:${ip}`, 30, 60000)) throw new AppError(429, 'ส่งถี่เกินไป รอสักครู่');
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new AppError(413, 'ข้อมูลใหญ่เกินไป ลองเริ่มแชทใหม่')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new AppError(400, 'ข้อมูลไม่ถูกต้อง')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

// ---------- Gemini ----------
function systemText() {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
  return `You are a capable, friendly assistant on a personal chat website. Today is ${today}. `
    + 'Reply in the language the user writes in. Be accurate, thorough when needed, and direct. '
    + 'If you are not sure, say so instead of making things up. Use search for recent information when available. '
    + 'Use Markdown, and put code in fenced code blocks with the language name.';
}

function toContents(messages) {
  if (!Array.isArray(messages) || !messages.length) throw new AppError(400, 'ไม่มีข้อความ');
  return messages.slice(-30).map((m) => {
    const parts = [];
    const img = m && m.image;
    if (img && /^image\/(jpeg|png|webp)$/.test(img.mime) && typeof img.data === 'string') {
      parts.push({ inline_data: { mime_type: img.mime, data: img.data } });
    }
    parts.push({ text: String((m && m.text) || ' ').slice(0, 100000) });
    return { role: m && m.role === 'model' ? 'model' : 'user', parts };
  });
}

function geminiCall(model, method, body, signal) {
  return fetch(`${GEMINI_BASE}/models/${model}:${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
    body: JSON.stringify(body),
    signal,
  });
}

function geminiError(status) {
  if (status === 429) return new AppError(429, 'โควตาฟรีเต็มแล้ว รอสักครู่หรือลองใหม่พรุ่งนี้');
  if (status === 401 || status === 403) return new AppError(502, 'GEMINI_API_KEY ใช้งานไม่ได้ ตรวจใน Render อีกครั้ง');
  if (status === 404) return new AppError(502, 'ไม่พบรุ่น AI นี้แล้ว แก้ค่า GEMINI_MODELS ใน Render');
  return new AppError(502, `AI ตอบกลับผิดพลาด (${status}) ลองใหม่อีกครั้ง`);
}

const noSearchUntil = new Map(); // รุ่นที่ใช้การค้นเว็บไม่ได้ในตอนนี้

async function openChatStream(contents, signal) {
  if (!GEMINI_API_KEY) throw new AppError(500, 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY ใน Render');
  let lastStatus = 502;
  for (const model of MODELS) {
    const canSearch = (noSearchUntil.get(model) || 0) < Date.now();
    let searchFailed = false;
    for (const search of canSearch ? [true, false] : [false]) {
      const body = { systemInstruction: { parts: [{ text: systemText() }] }, contents };
      if (search) body.tools = [{ google_search: {} }];
      const r = await geminiCall(model, 'streamGenerateContent?alt=sse', body, signal);
      if (r.ok) {
        if (searchFailed) noSearchUntil.set(model, Date.now() + 3600000);
        return { r, model };
      }
      const detail = await r.text();
      console.error('Gemini', model, search ? '(search)' : '', r.status, detail.slice(0, 300));
      if (detail.includes('API key not valid')) throw geminiError(401);
      lastStatus = r.status;
      if (search) searchFailed = true;
    }
  }
  throw geminiError(lastStatus);
}

const BLOCK_REASONS = ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY'];

async function handleChat(req, res) {
  const { messages } = await readJson(req);
  const contents = toContents(messages);
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const { r, model } = await openChatStream(contents, abort.signal);

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    'x-accel-buffering': 'no',
  });
  const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
  const sources = new Map();
  let searchHtml = '';
  let gotText = false;
  let note = '';

  const onLine = (line) => {
    if (!line.startsWith('data:')) return;
    let data;
    try { data = JSON.parse(line.slice(5)); } catch { return; }
    if (data.promptFeedback && data.promptFeedback.blockReason) note = 'blocked';
    const c = data.candidates && data.candidates[0];
    if (!c) return;
    for (const p of (c.content && c.content.parts) || []) {
      if (p.text && !p.thought) { gotText = true; send({ type: 'text', text: p.text }); }
    }
    const g = c.groundingMetadata;
    if (g) {
      for (const chunk of g.groundingChunks || []) {
        if (chunk.web && chunk.web.uri) sources.set(chunk.web.uri, chunk.web.title || chunk.web.uri);
      }
      if (g.searchEntryPoint && g.searchEntryPoint.renderedContent) searchHtml = g.searchEntryPoint.renderedContent;
    }
    if (BLOCK_REASONS.includes(c.finishReason)) note = 'blocked';
    if (c.finishReason === 'MAX_TOKENS') note = 'long';
  };

  try {
    const decoder = new TextDecoder();
    let buf = '';
    for await (const chunk of r.body) {
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      lines.forEach(onLine);
    }
    onLine(buf);
    if (note === 'blocked') send({ type: 'text', text: '\n\n_ระบบความปลอดภัยของ AI ไม่อนุญาตให้ตอบเรื่องนี้_' });
    else if (note === 'long') send({ type: 'text', text: '\n\n_คำตอบยาวเกิน พิมพ์ "ต่อ" เพื่อให้ตอบต่อ_' });
    else if (!gotText) send({ type: 'error', message: 'AI ไม่ได้ส่งคำตอบมา ลองใหม่อีกครั้ง' });
    if (sources.size) {
      send({ type: 'sources', list: [...sources].slice(0, 8).map(([url, title]) => ({ url, title })), searchHtml });
    }
    send({ type: 'done', model });
  } catch (err) {
    if (!abort.signal.aborted) {
      console.error(err);
      send({ type: 'error', message: 'การเชื่อมต่อกับ AI ขาดกลางทาง ลองใหม่' });
    }
  }
  res.end();
}

// ---------- สร้างรูป ----------
// ให้ Gemini แปลคำสั่งเป็นภาษาอังกฤษ (โมเดลรูปเข้าใจไทยได้ไม่ดี) และคัดคำขอที่ไม่เหมาะสมออก
async function toImagePrompt(request) {
  const body = {
    systemInstruction: { parts: [{ text:
      'Rewrite the user request as one detailed English prompt for a text-to-image model. Output only the prompt. '
      + 'If the request asks for sexual or nude imagery, any sexualised depiction of a young person, graphic gore, '
      + 'self-harm, or a degrading or deceptive picture of a real person, output only the word REFUSE.' }] },
    contents: [{ role: 'user', parts: [{ text: request }] }],
  };
  let lastStatus = 502;
  for (const model of [...MODELS].reverse()) { // ใช้รุ่นเบาก่อน ประหยัดโควตารุ่นฉลาด
    const r = await geminiCall(model, 'generateContent', body);
    if (!r.ok) {
      lastStatus = r.status;
      console.error('Gemini image prompt', model, r.status);
      continue;
    }
    const data = await r.json();
    const c = data.candidates && data.candidates[0];
    const text = ((c && c.content && c.content.parts) || []).filter((p) => !p.thought).map((p) => p.text || '').join('').trim();
    if (!text || /^REFUSE\b/.test(text) || BLOCK_REASONS.includes(c.finishReason)) {
      throw new AppError(400, 'สร้างรูปนี้ให้ไม่ได้ ลองเปลี่ยนคำขอ');
    }
    return text.slice(0, 2048);
  }
  throw geminiError(lastStatus);
}

async function handleImage(req, res) {
  const { prompt } = await readJson(req);
  if (typeof prompt !== 'string' || !prompt.trim()) throw new AppError(400, 'พิมพ์ก่อนว่าอยากได้รูปอะไร');
  if (!CF_ACCOUNT_ID || !CF_API_TOKEN) throw new AppError(500, 'ยังไม่ได้ตั้งค่า CF_ACCOUNT_ID และ CF_API_TOKEN ใน Render');
  if (!GEMINI_API_KEY) throw new AppError(500, 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY ใน Render');
  const english = await toImagePrompt(prompt.slice(0, 2000));
  const r = await fetch(`${CF_BASE}/accounts/${CF_ACCOUNT_ID}/ai/run/${IMAGE_MODEL}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${CF_API_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: english, steps: 8 }),
  });
  const data = await r.json().catch(() => null);
  const b64 = data && ((data.result && data.result.image) || data.image);
  if (!r.ok || !b64) {
    console.error('Cloudflare', r.status, JSON.stringify(data && data.errors));
    if (r.status === 401 || r.status === 403) throw new AppError(502, 'CF_API_TOKEN หรือ CF_ACCOUNT_ID ไม่ถูกต้อง');
    if (r.status === 429) throw new AppError(429, 'โควตาสร้างรูปวันนี้เต็มแล้ว');
    throw new AppError(502, 'สร้างรูปไม่สำเร็จ ลองใหม่อีกครั้ง');
  }
  sendJson(res, 200, { image: `data:image/jpeg;base64,${b64}`, prompt: english });
}

// ---------- เว็บเซิร์ฟเวอร์ ----------
const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  try {
    if (req.method === 'GET' && url === '/') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
      });
      return res.end(PAGE);
    }
    if (req.method === 'GET' && url === '/healthz') return res.end('ok');
    if (req.method === 'POST' && url.startsWith('/api/')) {
      checkAccess(req);
      if (url === '/api/login') return sendJson(res, 200, { ok: true });
      if (url === '/api/chat') return await handleChat(req, res);
      if (url === '/api/image') return await handleImage(req, res);
    }
    res.writeHead(404);
    res.end('Not found');
  } catch (err) {
    if (res.destroyed) return;
    if (!(err instanceof AppError)) console.error(err);
    sendJson(res, err.status || 500, { error: err instanceof AppError ? err.message : 'เซิร์ฟเวอร์ผิดพลาด ลองใหม่' });
  }
});

server.listen(PORT, '0.0.0.0', () => console.log(`พร้อมใช้งานที่พอร์ต ${PORT}`));
