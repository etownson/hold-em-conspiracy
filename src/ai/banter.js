import { getTraitFull } from '../career/opponents.js';

/**
 * Rich Opponent LLM Banter System for Hold-em Conspiracy.
 *
 * Rules:
 * - Strictly disabled until the user configures an LLM provider.
 * - Supports TWO providers:
 *     1. `openai`: Any OpenAI-compatible endpoint (OpenAI, Ollama, LM Studio, LAN/Cloud) with OPTIONAL API key.
 *     2. `openrouter`: OpenRouter (https://openrouter.ai/api/v1) which ALWAYS REQUIRES an API key.
 * - Calls the configured endpoint directly from the browser (works statically on GitHub Pages).
 * - Stored in a dedicated localStorage key and NEVER included in exported game save JSON files.
 */

export const LLM_SETTINGS_KEY = 'holdem_conspiracy_llm_v1';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export const OPENAI_PRESETS = [
  {
    id: 'openai_cloud',
    label: 'OpenAI API',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    provider: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3.1:8b',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (Local)',
    provider: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    model: 'local-model',
  },
  {
    id: 'lan',
    label: 'LAN Server',
    provider: 'openai',
    baseUrl: 'http://192.168.1.100:11434/v1',
    model: 'llama3.1:8b',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    provider: 'openrouter',
    baseUrl: OPENROUTER_BASE_URL,
    model: 'google/gemini-2.5-flash',
  },
];

export const DEFAULT_LLM_SETTINGS = {
  provider: 'disabled', // 'disabled' | 'openai' | 'openrouter'
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  apiKey: '',
  frequency: 'normal', // 'low' | 'normal' | 'chatty'
  coachMaxTokens: 550, // 320 | 550 | 900 | 0 (unlimited)
};

export function normalizeBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  let clean = trimmed.replace(/\/+$/, '');
  clean = clean.replace(/\/chat\/completions$/i, '');
  clean = clean.replace(/\/models$/i, '');
  return clean;
}

export function loadLLMSettings() {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_LLM_SETTINGS };
    const raw = localStorage.getItem(LLM_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_LLM_SETTINGS };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_LLM_SETTINGS,
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
    };
  } catch {
    return { ...DEFAULT_LLM_SETTINGS };
  }
}

export function saveLLMSettings(settings) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LLM_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Validate LLM configuration rules:
 * - disabled: always valid (opponent chat off)
 * - openai: valid HTTP(S) baseUrl + non-empty model; API key is OPTIONAL
 * - openrouter: non-empty model + REQUIRED non-empty API key
 */
export function validateLLMSettings(settings) {
  if (!settings || settings.provider === 'disabled') {
    return { ok: true, configured: false, error: null };
  }

  const model = String(settings.model || '').trim();
  const apiKey = String(settings.apiKey || '').trim();

  if (settings.provider === 'openrouter') {
    if (!apiKey) {
      return {
        ok: false,
        configured: false,
        error: 'OpenRouter always requires an API key.',
      };
    }
    if (!model) {
      return {
        ok: false,
        configured: false,
        error: 'Enter or fetch an OpenRouter model ID (e.g. google/gemini-2.5-flash).',
      };
    }
    return { ok: true, configured: true, error: null };
  }

  if (settings.provider === 'openai') {
    const cleanUrl = normalizeBaseUrl(settings.baseUrl);
    if (!cleanUrl) {
      return {
        ok: false,
        configured: false,
        error: 'Enter a valid http:// or https:// OpenAI-compatible Base URL.',
      };
    }
    if (!model) {
      return {
        ok: false,
        configured: false,
        error: 'Enter or fetch a model name.',
      };
    }
    return { ok: true, configured: true, error: null };
  }

  return { ok: false, configured: false, error: 'Unknown LLM provider.' };
}

export function isLLMConfigured(settings) {
  const res = validateLLMSettings(settings);
  return Boolean(res.ok && res.configured);
}

export function isBanterEnabled(settings) {
  return isLLMConfigured(settings);
}

export function getEffectiveBaseUrl(settings) {
  if (settings.provider === 'openrouter') {
    return OPENROUTER_BASE_URL;
  }
  return normalizeBaseUrl(settings.baseUrl);
}

export function getLLMConnectionLabel(settings) {
  if (!isLLMConfigured(settings)) return 'Offline';
  const modelShort = String(settings.model || 'model').trim().split('/').pop();
  if (settings.provider === 'openrouter') {
    return `OpenRouter · ${modelShort}`;
  }
  let host = settings.baseUrl || 'OpenAI';
  try {
    host = new URL(settings.baseUrl).host;
  } catch {
    // Keep raw string
  }
  return `${host} · ${modelShort}`;
}

export function buildLLMHeaders(settings) {
  const headers = {
    'Content-Type': 'application/json',
  };
  const key = String(settings.apiKey || '').trim();
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }
  if (settings.provider === 'openrouter') {
    if (typeof window !== 'undefined' && window.location?.origin) {
      headers['HTTP-Referer'] = window.location.origin;
    }
    headers['X-Title'] = 'Hold-em Conspiracy';
  }
  return headers;
}

function buildHeaders(settings) {
  return buildLLMHeaders(settings);
}

/**
 * Strip <think>...</think> or <thought>...</thought> reasoning blocks emitted by local reasoning models.
 */
export function cleanBanterOutput(rawText) {
  let text = String(rawText || '');
  text = text.replace(/<(think|thought)>[\s\S]*?<\/\1>/gi, '');
  text = text.replace(/<(think|thought)>[\s\S]*$/i, '');
  text = text.trim();
  // Strip outer quotation marks if model wrapped dialogue
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith('“') && text.endsWith('”'))
  ) {
    text = text.slice(1, -1).trim();
  }
  // Remove leading "Name: " speaker prefixes if model added one
  text = text.replace(/^[A-Za-zÀ-ÿ0-9 .'-]{2,32}:\s+/, '');
  // Cap runaway length cleanly
  if (text.length > 260) {
    const cut = text.slice(0, 255);
    const lastPunct = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf('!'), cut.lastIndexOf('?'));
    text = lastPunct > 90 ? cut.slice(0, lastPunct + 1) : `${cut.trim()}…`;
  }
  return text;
}

/**
 * Fetch available model IDs from OpenAI-compatible or OpenRouter endpoint directly from browser.
 */
export async function fetchLLMModels(settings, fetchImpl = fetch) {
  const baseUrl = getEffectiveBaseUrl(settings);
  if (!baseUrl) {
    throw new Error('Enter a valid Base URL first.');
  }
  if (settings.provider === 'openrouter' && !String(settings.apiKey || '').trim()) {
    throw new Error('OpenRouter requires an API key before fetching models.');
  }

  const headers = buildHeaders(settings);
  delete headers['Content-Type'];

  const res = await fetchImpl(`${baseUrl}/models`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(15000),
  });

  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // Non-JSON error
  }

  if (!res.ok) {
    const msg = data?.error?.message || data?.message || text.slice(0, 220) || `HTTP ${res.status}`;
    throw new Error(`Model lookup failed (${res.status}): ${msg}`);
  }

  const list = Array.isArray(data?.data)
    ? data.data.map((m) => m.id).filter(Boolean)
    : Array.isArray(data?.models)
      ? data.models.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean)
      : [];

  list.sort((a, b) => a.localeCompare(b));
  return list;
}

const INTENSITY_GUIDANCE = {
  subtle:
    'TONE (Subtle): Deliver quiet, polished, passive-aggressive aristocratic condescension. Sound polite on the surface while dripping with out-of-touch privilege and understated elitism.',
  pointed:
    'TONE (Pointed): Deliver sharp, smug, openly entitled billionaire table talk. Casually flex obscene wealth, dismiss working people, or sneer at small stakes with brazen arrogance.',
  jarring:
    'TONE (Jarring): Deliver shocking, mask-off ultra-wealthy callousness—audacious, darkly satirical sociopathic arrogance or billionaire delusion that makes the players feel deeply justified in taking your chips. Stay witty and satirical (no slurs or graphic violence).',
};

/**
 * Build the system + user prompts for an in-character rich opponent banter line.
 * Never reveals hidden hole cards.
 */
export function buildBanterMessages({
  speaker,
  venueName,
  eventName,
  situation,
  tableSummary,
  recentChat = [],
}) {
  const traitLines = (speaker.traits || []).map((tid) => {
    const t = getTraitFull(tid);
    return `- ${t.label}: ${t.description}`;
  });
  const intensityRule = INTENSITY_GUIDANCE[speaker.banterIntensity] || INTENSITY_GUIDANCE.pointed;

  const systemPrompt = [
    `You are roleplaying an obnoxious ultra-wealthy poker player in a satirical game called "Hold-em Conspiracy".`,
    `Character: ${speaker.name} — ${speaker.title} (Net Worth: ${speaker.netWorthLabel}).`,
    `Bio: ${speaker.bio}`,
    `Defining Traits:\n${traitLines.join('\n')}`,
    intensityRule,
    `Rules:`,
    `- Reply with ONLY 1 to 2 short, punchy spoken sentences of live poker table banter (under 35 words).`,
    `- React directly to the poker moment while weaving in your character's worldview, wealth obsession, or traits.`,
    `- Do NOT include quotation marks around your reply, speaker name prefixes, stage directions, asterisks, or hashtags.`,
    `- Never invent or mention anyone's unrevealed hidden cards.`,
  ].join('\n\n');

  const recentLines = recentChat
    .slice(-4)
    .map((m) => `${m.name}: ${m.text}`)
    .join('\n');

  const userPrompt = [
    `Venue: ${venueName} (${eventName})`,
    `Triggering Moment: ${situation}`,
    `Table Context: ${tableSummary}`,
    recentLines ? `Recent Table Chat:\n${recentLines}` : '',
    `Speak your next brief table remark as ${speaker.name}:`,
  ]
    .filter(Boolean)
    .join('\n');

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
}

/**
 * Generate a single in-character rich opponent chat line via the user's configured LLM.
 */
export async function generateOpponentBanter({
  settings,
  speaker,
  venueName,
  eventName,
  situation,
  tableSummary,
  recentChat = [],
  signal = null,
  fetchImpl = fetch,
}) {
  const check = validateLLMSettings(settings);
  if (!check.ok || !check.configured) {
    return null;
  }

  const baseUrl = getEffectiveBaseUrl(settings);
  const messages = buildBanterMessages({
    speaker,
    venueName,
    eventName,
    situation,
    tableSummary,
    recentChat,
  });

  const payload = {
    model: String(settings.model).trim(),
    messages,
    temperature: 0.9,
    max_tokens: 140,
  };

  const res = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(settings),
    body: JSON.stringify(payload),
    signal: signal || AbortSignal.timeout(20000),
  });

  const rawText = await res.text();
  let data = null;
  try {
    data = JSON.parse(rawText);
  } catch {
    // Non-JSON response
  }

  if (!res.ok) {
    const msg = data?.error?.message || data?.message || rawText.slice(0, 200) || `HTTP ${res.status}`;
    throw new Error(`LLM error (${res.status}): ${msg}`);
  }

  const content = data?.choices?.[0]?.message?.content;
  const cleaned = cleanBanterOutput(content);
  return cleaned || null;
}

/**
 * Stream a chat completion from the shared LLM provider (used by the AI Coach).
 * Supports SSE streaming (`text/event-stream`) with automatic fallback to standard JSON responses.
 */
export async function streamLLMChatCompletion({
  settings,
  messages,
  temperature = 0.35,
  maxTokens = null,
  signal = null,
  fetchImpl = fetch,
  onDelta = null,
}) {
  const check = validateLLMSettings(settings);
  if (!check.ok || !check.configured) {
    throw new Error(check.error || 'Configure an OpenAI-compatible API or OpenRouter in LLM Setup first.');
  }

  const baseUrl = getEffectiveBaseUrl(settings);
  const model = String(settings.model || '').trim();
  const payload = {
    model,
    messages,
    temperature,
    stream: true,
  };
  if (typeof maxTokens === 'number' && maxTokens > 0) {
    payload.max_tokens = Math.round(maxTokens);
  }

  const res = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: buildLLMHeaders(settings),
    body: JSON.stringify(payload),
    signal: signal || AbortSignal.timeout(90000),
  });

  if (!res.ok) {
    const rawText = await res.text().catch(() => '');
    let data = null;
    try {
      data = JSON.parse(rawText);
    } catch {
      // Non-JSON upstream error
    }
    const msg = data?.error?.message || data?.message || rawText.slice(0, 240) || `HTTP ${res.status}`;
    throw new Error(`LLM error (${res.status}): ${msg}`);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  let fullContent = '';
  let resolvedModel = model;

  if (contentType.includes('text/event-stream') && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payloadStr = line.slice(5).trim();
        if (!payloadStr || payloadStr === '[DONE]') continue;

        let chunk;
        try {
          chunk = JSON.parse(payloadStr);
        } catch {
          continue;
        }
        if (chunk.model) {
          resolvedModel = chunk.model;
        }
        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;

        const reasoningChunk = delta.reasoning_content || delta.reasoning || '';
        const contentChunk = typeof delta.content === 'string' ? delta.content : '';
        if (contentChunk) {
          fullContent += contentChunk;
        }
        if ((reasoningChunk || contentChunk) && typeof onDelta === 'function') {
          onDelta({
            content: contentChunk,
            reasoning: reasoningChunk,
            model: resolvedModel,
          });
        }
      }
    }
  } else {
    const rawText = await res.text();
    let data = null;
    try {
      data = JSON.parse(rawText);
    } catch {
      // Non-JSON response
    }
    if (data?.model) resolvedModel = data.model;
    const reply = data?.choices?.[0]?.message?.content;
    if (typeof reply === 'string' && reply) {
      fullContent = reply;
      if (typeof onDelta === 'function') {
        onDelta({ content: reply, reasoning: '', model: resolvedModel });
      }
    }
  }

  return { content: fullContent, model: resolvedModel };
}

/**
 * Pacing thresholds by user-chosen banter frequency.
 */
export function getBanterPacing(frequency = 'normal') {
  if (frequency === 'low') {
    return { minCooldownMs: 36000, actionChance: 0.25, handEndChance: 0.35 };
  }
  if (frequency === 'chatty') {
    return { minCooldownMs: 11000, actionChance: 0.65, handEndChance: 0.85 };
  }
  return { minCooldownMs: 20000, actionChance: 0.42, handEndChance: 0.60 };
}
