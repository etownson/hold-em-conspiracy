import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const opponentsPath = path.join(rootDir, 'assets/opponents/opponents.json');
const avatarsDir = path.join(rootDir, 'assets/opponents/avatars');

const API_KEY = process.env.OPENROUTER_API_KEY || '';
const MODEL = process.env.OPENROUTER_IMAGE_MODEL || 'google/gemini-nano-banana-3';
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY || 5));
const LIMIT = process.env.LIMIT ? Number(process.env.LIMIT) : Infinity;
const FORCE = process.argv.includes('--force');

if (!API_KEY) {
  console.error('Error: set OPENROUTER_API_KEY in the environment before running.');
  process.exit(1);
}

fs.mkdirSync(avatarsDir, { recursive: true });
const opponents = JSON.parse(fs.readFileSync(opponentsPath, 'utf-8'));

const STYLE_PREFIX =
  'Stylized satirical luxury editorial portrait illustration, head-and-shoulders close-up centered cleanly for a circular avatar, rich painterly brushwork with dramatic warm gold and dark moody lighting, expressive charismatic character face, NO text, NO borders, NO watermarks, NO playing cards. Subject: ';

async function generateImageBuffer(prompt) {
  const headers = {
    Authorization: `Bearer ${API_KEY}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': 'https://github.com/hold-em-conspiracy',
    'X-Title': 'Hold-em Conspiracy Asset Generator',
  };

  const useChatCompletions = /gemini|nano-banana|gpt-image/i.test(MODEL);

  let res;
  if (useChatCompletions) {
    res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content: prompt }],
        modalities: ['image', 'text'],
        image_config: { aspect_ratio: '1:1' },
      }),
      signal: AbortSignal.timeout(90000),
    });
  } else {
    res = await fetch('https://openrouter.ai/api/v1/images', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: MODEL,
        prompt,
        n: 1,
        size: '1024x1024',
      }),
      signal: AbortSignal.timeout(90000),
    });
  }

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status} non-JSON: ${text.slice(0, 220)}`);
  }

  if (!res.ok) {
    const msg = data?.error?.message || data?.message || text.slice(0, 240);
    const err = new Error(`HTTP ${res.status}: ${msg}`);
    err.status = res.status;
    throw err;
  }

  // Shape 1: Images API data[0].b64_json or data[0].url
  const item = Array.isArray(data?.data) ? data.data[0] : null;
  if (item?.b64_json) {
    return Buffer.from(item.b64_json, 'base64');
  }
  if (item?.url) {
    return await fetchImageOrDataUrl(item.url);
  }

  // Shape 2: Chat completions choices[0].message.images[0].image_url.url
  const msgImages = data?.choices?.[0]?.message?.images;
  if (Array.isArray(msgImages) && msgImages.length > 0) {
    const imgUrl = msgImages[0]?.image_url?.url || msgImages[0]?.url;
    if (imgUrl) return await fetchImageOrDataUrl(imgUrl);
  }

  // Shape 3: Multimodal content array
  const content = data?.choices?.[0]?.message?.content;
  if (Array.isArray(content)) {
    for (const part of content) {
      const url = part?.image_url?.url || part?.url;
      if (url) return await fetchImageOrDataUrl(url);
    }
  }

  throw new Error(`Unrecognized image response shape: ${JSON.stringify(data).slice(0, 300)}`);
}

async function fetchImageOrDataUrl(url) {
  if (url.startsWith('data:')) {
    const commaIdx = url.indexOf(',');
    return Buffer.from(url.slice(commaIdx + 1), 'base64');
  }
  const imgRes = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!imgRes.ok) {
    throw new Error(`Failed downloading image URL (${imgRes.status})`);
  }
  return Buffer.from(await imgRes.arrayBuffer());
}

async function generateOne(opp) {
  const outPath = path.join(avatarsDir, `${opp.id}.jpg`);
  const tmpPath = path.join(avatarsDir, `${opp.id}.raw.tmp`);
  const fullPrompt = `${STYLE_PREFIX}${opp.visualPrompt}.`;

  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const buf = await generateImageBuffer(fullPrompt);
      fs.writeFileSync(tmpPath, buf);
      execFileSync('/usr/bin/sips', [
        '-Z', '320',
        '-s', 'format', 'jpeg',
        '-s', 'formatOptions', '86',
        tmpPath,
        '--out', outPath,
      ], { stdio: 'ignore' });
      fs.unlinkSync(tmpPath);
      const kb = Math.round(fs.statSync(outPath).size / 1024);
      console.log(`✓ ${opp.id} (${opp.name}) -> ${kb} KB`);
      return;
    } catch (err) {
      lastErr = err;
      if (fs.existsSync(tmpPath)) {
        try { fs.unlinkSync(tmpPath); } catch {}
      }
      console.warn(`  retry ${attempt}/3 for ${opp.id}: ${err.message}`);
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
  throw new Error(`Failed ${opp.id}: ${lastErr?.message}`);
}

const pending = opponents
  .filter((o) => FORCE || !fs.existsSync(path.join(avatarsDir, `${o.id}.jpg`)))
  .slice(0, LIMIT);

console.log(`Generating ${pending.length} avatars with model ${MODEL} (concurrency=${CONCURRENCY})...`);

let idx = 0;
const failures = [];

async function worker() {
  while (idx < pending.length) {
    const current = pending[idx++];
    try {
      await generateOne(current);
    } catch (err) {
      console.error(`✗ ${err.message}`);
      failures.push(current.id);
    }
  }
}

await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, () => worker()));

console.log(`Done. Generated: ${pending.length - failures.length}/${pending.length}. Failures: ${failures.length}`);
if (failures.length > 0) {
  console.error('Failed IDs:', failures.join(', '));
  process.exit(1);
}
