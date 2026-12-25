import { SUIT_SYMBOLS } from '../engine/cards.js';
import { exportSaveBundle, formatMoney } from '../career/state.js';
import {
  DEFAULT_LLM_SETTINGS,
  OPENAI_PRESETS,
  fetchLLMModels,
  generateOpponentBanter,
  saveLLMSettings,
  validateLLMSettings,
} from '../ai/banter.js';

/**
 * Reusable UI helpers: playing cards, bankroll SVG chart, modals, LLM settings dialog,
 * toasts, and anytime save download.
 */

export function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderGlassesEmblemSVG() {
  return `
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2" y="8" width="8.5" height="6" rx="2" stroke="currentColor" stroke-width="1.8" fill="rgba(34,211,238,0.16)"/>
      <rect x="13.5" y="8" width="8.5" height="6" rx="2" stroke="currentColor" stroke-width="1.8" fill="rgba(34,211,238,0.16)"/>
      <path d="M10.5 10.5H13.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
      <circle cx="6.2" cy="11" r="1.2" fill="#e5c158"/>
      <circle cx="17.8" cy="11" r="1.2" fill="#e5c158"/>
    </svg>
  `;
}

export function renderCardHTML(
  code,
  { size = 'md', faceDown = false, winning = false, dimmed = false, arShared = false } = {}
) {
  const sizeClass =
    size === 'lg' ? 'card-lg' : size === 'sm' ? 'card-sm' : size === 'md' ? 'card-md' : '';
  if (faceDown || !code) {
    return `<div class="card card-back ${sizeClass}" aria-label="Hidden card"></div>`;
  }
  const rank = code[0] === 'T' ? '10' : code[0];
  const suit = code[1];
  const sym = SUIT_SYMBOLS[suit] || '';
  const extra = [
    winning ? 'winning-card' : '',
    dimmed ? 'dimmed-card' : '',
    arShared ? 'card-ar-shared' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return `
    <div class="card ${sizeClass} card-suit-${suit} ${extra}" aria-label="${rank}${sym}">
      <div class="card-corner">
        <span class="card-rank">${rank}</span>
        <span class="card-suit-mini">${sym}</span>
      </div>
      <div class="card-center-pip">${sym}</div>
    </div>
  `;
}

export function renderDifficultyStars(level, label = '') {
  const filled = '★'.repeat(Math.max(1, Math.min(5, level)));
  const empty = '☆'.repeat(Math.max(0, 5 - level));
  return `
    <div class="difficulty-stars" title="Difficulty ${level}/5 — ${escapeHTML(label)}">
      <span>${filled}<span style="opacity:0.32">${empty}</span></span>
      ${label ? `<span class="difficulty-label">${escapeHTML(label)}</span>` : ''}
    </div>
  `;
}

/**
 * Responsive SVG bankroll chart scaling cleanly from $10k to $1,000,000+.
 */
export function renderBankrollChartSVG(history) {
  if (!history || history.length === 0) {
    return '<div class="text-muted" style="padding:24px;text-align:center;">No heist history yet.</div>';
  }

  const pts = history.length === 1 ? [history[0], history[0]] : history;
  const W = 440;
  const H = 140;
  const padL = 62;
  const padR = 14;
  const padT = 16;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const allVals = pts.flatMap((p) => [p.bankroll, p.pokerProfit, 0]);
  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals, 1000000);
  const span = Math.max(500000, rawMax - rawMin);

  let step = 250000;
  if (span > 50000000) step = 25000000;
  else if (span > 15000000) step = 10000000;
  else if (span > 5000000) step = 2500000;
  else if (span > 1500000) step = 1000000;

  const minV = Math.floor(rawMin / step) * step;
  const maxV = Math.max(minV + step * 2, Math.ceil(rawMax / step) * step);

  const xOf = (idx) => padL + (pts.length === 1 ? plotW : (idx / (pts.length - 1)) * plotW);
  const yOf = (val) => padT + plotH - ((val - minV) / (maxV - minV)) * plotH;

  const brLine = pts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.bankroll).toFixed(1)}`).join(' ');
  const profitLine = pts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.pokerProfit).toFixed(1)}`).join(' ');
  const areaPath =
    `M ${xOf(0).toFixed(1)},${yOf(pts[0].bankroll).toFixed(1)} ` +
    pts.map((p, i) => `L ${xOf(i).toFixed(1)},${yOf(p.bankroll).toFixed(1)}`).join(' ') +
    ` L ${xOf(pts.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} L ${xOf(0).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

  const zeroY = yOf(0);
  const last = pts[pts.length - 1];
  const profitColor = last.pokerProfit >= 0 ? '#34d399' : '#fb7185';

  const tickVals = [maxV, Math.round((maxV + minV) / 2 / 100) * 100, minV];
  const ticksHTML = tickVals
    .map((v) => {
      const y = yOf(v);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.07)" />
        <text x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="#94a3b8" font-size="10" font-family="ui-monospace, monospace">
          ${formatMoney(v, { compact: true })}
        </text>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
      <defs>
        <linearGradient id="brAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#e5c158" stop-opacity="0.3" />
          <stop offset="100%" stop-color="#e5c158" stop-opacity="0.01" />
        </linearGradient>
      </defs>
      ${ticksHTML}
      ${
        zeroY >= padT && zeroY <= padT + plotH
          ? `<line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${W - padR}" y2="${zeroY.toFixed(1)}" stroke="rgba(255,255,255,0.2)" stroke-dasharray="3,3" />`
          : ''
      }
      <path d="${areaPath}" fill="url(#brAreaGrad)" />
      <polyline points="${profitLine}" fill="none" stroke="${profitColor}" stroke-width="1.8" stroke-dasharray="4,3" />
      <polyline points="${brLine}" fill="none" stroke="#e5c158" stroke-width="2.4" stroke-linejoin="round" />
      <circle cx="${xOf(pts.length - 1).toFixed(1)}" cy="${yOf(last.bankroll).toFixed(1)}" r="3.5" fill="#e5c158" />
      <circle cx="${xOf(pts.length - 1).toFixed(1)}" cy="${yOf(last.pokerProfit).toFixed(1)}" r="3" fill="${profitColor}" />
      <text x="${padL}" y="${H - 4}" fill="#64748b" font-size="10">${escapeHTML(pts[0].label)}</text>
      <text x="${W - padR}" y="${H - 4}" text-anchor="end" fill="#94a3b8" font-size="10">${escapeHTML(last.label)}</text>
    </svg>
  `;
}

let activeEscHandler = null;

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
  if (activeEscHandler) {
    document.removeEventListener('keydown', activeEscHandler);
    activeEscHandler = null;
  }
}

export function showModal({
  title,
  subtitle = '',
  bodyHTML = '',
  footerHTML = '',
  gold = false,
  wide = false,
  dismissible = true,
  onMount = null,
}) {
  closeModal();
  const root = document.getElementById('modal-root');
  if (!root) return;

  root.innerHTML = `
    <div class="modal-backdrop" id="active-modal-backdrop">
      <div class="modal-card ${gold ? 'modal-gold' : ''} ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <h2 class="modal-title">${title}</h2>
            ${subtitle ? `<div class="text-muted" style="font-size:12px;margin-top:2px;">${subtitle}</div>` : ''}
          </div>
          ${dismissible ? `<button class="btn btn-ghost btn-sm" id="modal-close-x" aria-label="Close">✕</button>` : ''}
        </div>
        <div class="modal-body">${bodyHTML}</div>
        ${footerHTML ? `<div class="modal-actions">${footerHTML}</div>` : ''}
      </div>
    </div>
  `;

  if (dismissible) {
    const backdrop = document.getElementById('active-modal-backdrop');
    const closeBtn = document.getElementById('modal-close-x');
    closeBtn?.addEventListener('click', closeModal);
    backdrop?.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });
    activeEscHandler = (e) => {
      if (e.key === 'Escape') closeModal();
    };
    document.addEventListener('keydown', activeEscHandler);
  }

  if (typeof onMount === 'function') {
    onMount(root);
  }
}

export function showToast(message, type = 'gold', durationMs = 3600) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, durationMs);
}

/**
 * Download portable JSON game state at any time (never contains LLM API keys).
 */
export function downloadSaveFile(careerState, activeSession = null) {
  const json = exportSaveBundle(careerState, activeSession);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const suffix = activeSession ? `session${careerState.sessionNum}-live` : `session${careerState.sessionNum}`;
  const filename = `hold-em-conspiracy-${suffix}.json`;
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Exported game state (${filename}). LLM API keys are never included.`, 'success');
  return filename;
}

/**
 * Shared LLM Settings modal powering BOTH Rich Opponent Chat (Banter) and AR AI Coach.
 * Accessible from HQ, Table Chat tab, and Table Coach tab.
 */
export function openLLMSettingsModal(currentSettings, { sampleOpponent = null, onSave }) {
  const s = { ...DEFAULT_LLM_SETTINGS, ...(currentSettings || {}) };

  const presetsHTML = OPENAI_PRESETS.map(
    (p) =>
      `<button type="button" class="btn btn-sm" data-llm-preset="${p.id}">${escapeHTML(p.label)}</button>`
  ).join('');

  showModal({
    title: 'Shared LLM Settings (Chat & AI Coach)',
    subtitle:
      'One LLM powers both Rich Opponent Banter and the AR Conspiracy AI Coach. Keys stay strictly in local browser storage and are never exported.',
    bodyHTML: `
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div class="form-field">
          <label class="form-label">Quick Presets</label>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">${presetsHTML}</div>
        </div>

        <div class="form-field">
          <label class="form-label" for="llm-provider">Provider</label>
          <select id="llm-provider" class="form-input">
            <option value="disabled" ${s.provider === 'disabled' ? 'selected' : ''}>Disabled (Opponent Chat Off · AI Coach Uses Offline Mode)</option>
            <option value="openai" ${s.provider === 'openai' ? 'selected' : ''}>OpenAI-Compatible API (API Key Optional — OpenAI, Ollama, LM Studio, LAN)</option>
            <option value="openrouter" ${s.provider === 'openrouter' ? 'selected' : ''}>OpenRouter (API Key Required)</option>
          </select>
        </div>

        <div id="llm-config-fields" style="${s.provider === 'disabled' ? 'display:none;' : ''}display:flex;flex-direction:column;gap:11px;">
          <div class="form-field" id="llm-baseurl-wrap" style="${s.provider === 'openrouter' ? 'display:none;' : ''}">
            <label class="form-label" for="llm-baseurl">OpenAI-Compatible Base URL</label>
            <input id="llm-baseurl" class="form-input mono" type="url" value="${escapeHTML(s.baseUrl)}" placeholder="https://api.openai.com/v1 or http://localhost:11434/v1" />
            <div class="form-hint">For local Ollama/LM Studio in the browser, ensure CORS is enabled (e.g. <code>OLLAMA_ORIGINS=*</code>).</div>
          </div>

          <div class="form-field">
            <label class="form-label" for="llm-apikey">
              API Key <span id="llm-key-req" class="${s.provider === 'openrouter' ? 'text-red' : 'text-muted'}">${s.provider === 'openrouter' ? '(Required for OpenRouter)' : '(Optional for OpenAI-compatible servers)'}</span>
            </label>
            <input id="llm-apikey" class="form-input mono" type="password" value="${escapeHTML(s.apiKey)}" placeholder="${s.provider === 'openrouter' ? 'sk-or-v1-...' : 'Optional — leave blank for local Ollama/LM Studio'}" autocomplete="off" />
          </div>

          <div class="form-field">
            <label class="form-label" for="llm-model">Model (Used by Opponent Chat &amp; AI Coach)</label>
            <div style="display:flex;gap:6px;">
              <input id="llm-model" class="form-input mono" type="text" value="${escapeHTML(s.model)}" placeholder="gpt-4o-mini or google/gemini-2.5-flash" style="flex:1;" />
              <button type="button" class="btn btn-sm" id="llm-fetch-models">Fetch Models</button>
            </div>
            <select id="llm-model-select" class="form-input mono" style="display:none;margin-top:4px;"></select>
            <div id="llm-fetch-status" class="form-hint"></div>
          </div>

          <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;">
            <div class="form-field">
              <label class="form-label" for="llm-freq">Opponent Banter Frequency</label>
              <select id="llm-freq" class="form-input">
                <option value="low" ${s.frequency === 'low' ? 'selected' : ''}>Low (Occasional digs)</option>
                <option value="normal" ${!s.frequency || s.frequency === 'normal' ? 'selected' : ''}>Normal (Balanced)</option>
                <option value="chatty" ${s.frequency === 'chatty' ? 'selected' : ''}>Chatty (Frequent)</option>
              </select>
            </div>

            <div class="form-field">
              <label class="form-label" for="llm-coach-tokens">AI Coach Response Length</label>
              <select id="llm-coach-tokens" class="form-input">
                <option value="320" ${Number(s.coachMaxTokens) === 320 ? 'selected' : ''}>Fast &amp; Concise (320 tokens)</option>
                <option value="550" ${s.coachMaxTokens === undefined || Number(s.coachMaxTokens) === 550 ? 'selected' : ''}>Balanced (550 tokens)</option>
                <option value="900" ${Number(s.coachMaxTokens) === 900 ? 'selected' : ''}>Detailed (900 tokens)</option>
                <option value="0" ${Number(s.coachMaxTokens) === 0 ? 'selected' : ''}>Unlimited (provider default)</option>
              </select>
            </div>
          </div>

          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm btn-ar" id="llm-test-btn">Test LLM Connection</button>
            <span id="llm-test-output" class="form-hint" style="flex:1;"></span>
          </div>
        </div>

        <div id="llm-validation-err" class="text-red" style="font-size:12px;display:none;"></div>
      </div>
    `,
    footerHTML: `
      <button class="btn" id="llm-cancel">Cancel</button>
      <button class="btn btn-gold" id="llm-save">Save Shared LLM Settings</button>
    `,
    onMount: () => {
      const providerEl = document.getElementById('llm-provider');
      const fieldsEl = document.getElementById('llm-config-fields');
      const baseUrlWrap = document.getElementById('llm-baseurl-wrap');
      const baseUrlEl = document.getElementById('llm-baseurl');
      const apiKeyEl = document.getElementById('llm-apikey');
      const keyReqEl = document.getElementById('llm-key-req');
      const modelEl = document.getElementById('llm-model');
      const freqEl = document.getElementById('llm-freq');
      const coachTokensEl = document.getElementById('llm-coach-tokens');
      const fetchBtn = document.getElementById('llm-fetch-models');
      const modelSelectEl = document.getElementById('llm-model-select');
      const fetchStatusEl = document.getElementById('llm-fetch-status');
      const testBtn = document.getElementById('llm-test-btn');
      const testOutEl = document.getElementById('llm-test-output');
      const errEl = document.getElementById('llm-validation-err');

      const readDraft = () => ({
        provider: providerEl.value,
        baseUrl: providerEl.value === 'openrouter' ? 'https://openrouter.ai/api/v1' : baseUrlEl.value.trim(),
        model: modelEl.value.trim(),
        apiKey: apiKeyEl.value.trim(),
        frequency: freqEl.value || 'normal',
        coachMaxTokens: Number(coachTokensEl?.value ?? 550),
      });

      const syncUI = () => {
        const p = providerEl.value;
        fieldsEl.style.display = p === 'disabled' ? 'none' : 'flex';
        baseUrlWrap.style.display = p === 'openrouter' ? 'none' : 'flex';
        if (p === 'openrouter') {
          keyReqEl.textContent = '(Required for OpenRouter)';
          keyReqEl.className = 'text-red';
          apiKeyEl.placeholder = 'sk-or-v1-... (Required)';
        } else {
          keyReqEl.textContent = '(Optional for OpenAI-compatible servers)';
          keyReqEl.className = 'text-muted';
          apiKeyEl.placeholder = 'Optional — leave blank for local Ollama/LM Studio';
        }
        errEl.style.display = 'none';
      };

      providerEl.addEventListener('change', syncUI);
      syncUI();

      document.querySelectorAll('[data-llm-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const preset = OPENAI_PRESETS.find((p) => p.id === btn.dataset.llmPreset);
          if (!preset) return;
          providerEl.value = preset.provider;
          baseUrlEl.value = preset.baseUrl;
          modelEl.value = preset.model;
          syncUI();
          fetchStatusEl.textContent = '';
          modelSelectEl.style.display = 'none';
        });
      });

      fetchBtn?.addEventListener('click', async () => {
        const draft = readDraft();
        fetchBtn.disabled = true;
        fetchBtn.textContent = 'Fetching…';
        fetchStatusEl.textContent = '';
        try {
          const models = await fetchLLMModels(draft);
          if (models.length === 0) {
            fetchStatusEl.textContent = 'Connected, but no models were listed. Type model ID manually.';
            modelSelectEl.style.display = 'none';
          } else {
            fetchStatusEl.textContent = `Loaded ${models.length} models:`;
            modelSelectEl.innerHTML = models
              .slice(0, 300)
              .map(
                (m) =>
                  `<option value="${escapeHTML(m)}" ${m === modelEl.value.trim() ? 'selected' : ''}>${escapeHTML(m)}</option>`
              )
              .join('');
            modelSelectEl.style.display = '';
            if (!modelEl.value.trim() || !models.includes(modelEl.value.trim())) {
              modelEl.value = models[0];
            }
          }
        } catch (err) {
          fetchStatusEl.textContent = err.message || 'Could not fetch models.';
          modelSelectEl.style.display = 'none';
        } finally {
          fetchBtn.disabled = false;
          fetchBtn.textContent = 'Fetch Models';
        }
      });

      modelSelectEl?.addEventListener('change', () => {
        if (modelSelectEl.value) modelEl.value = modelSelectEl.value;
      });

      testBtn?.addEventListener('click', async () => {
        const draft = readDraft();
        const check = validateLLMSettings(draft);
        if (!check.ok || !check.configured) {
          errEl.textContent = check.error || 'Enable OpenAI or OpenRouter first.';
          errEl.style.display = '';
          return;
        }
        errEl.style.display = 'none';
        testBtn.disabled = true;
        testBtn.textContent = 'Testing…';
        testOutEl.textContent = 'Generating sample rich-opponent remark…';
        try {
          const speaker = sampleOpponent || {
            name: 'Preston Sterling III',
            title: 'Leveraged Buyout Heir',
            netWorthLabel: '$1.9B',
            traits: ['yacht_victimhood', 'old_money_snob'],
            banterIntensity: 'pointed',
            bio: 'Fourth-generation Greenwich legacy who calls critics of tax loopholes the modern Jacobin mob.',
          };
          const line = await generateOpponentBanter({
            settings: draft,
            speaker,
            venueName: 'Monte Carlo Salon Privé',
            eventName: '$35,000 Port Hercule 5-Max',
            situation: `${speaker.name} just sat down at the poker table and noticed two outsiders buying in.`,
            tableSummary: 'Starting stacks even; blinds 25/50.',
          });
          testOutEl.textContent = line ? `${speaker.name}: “${line}”` : 'Empty response from model.';
        } catch (err) {
          testOutEl.textContent = `Failed: ${err.message}`;
        } finally {
          testBtn.disabled = false;
          testBtn.textContent = 'Test LLM Connection';
        }
      });

      document.getElementById('llm-cancel')?.addEventListener('click', closeModal);
      document.getElementById('llm-save')?.addEventListener('click', () => {
        const draft = readDraft();
        const check = validateLLMSettings(draft);
        if (!check.ok) {
          errEl.textContent = check.error;
          errEl.style.display = '';
          return;
        }
        saveLLMSettings(draft);
        closeModal();
        showToast(
          check.configured
            ? `Shared LLM enabled for Opponent Chat & AI Coach (${draft.provider === 'openrouter' ? 'OpenRouter' : 'OpenAI API'} · ${draft.model}).`
            : 'Shared LLM disabled (Opponent Chat off · AI Coach in Offline mode).',
          'success'
        );
        if (onSave) onSave(draft);
      });
    },
  });
}
