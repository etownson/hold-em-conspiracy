import {
  ALL_EVENTS,
  FORMAT_META,
  WEALTH_TIERS,
  assessBankrollRisk,
  getCombinedMinEntry,
} from '../career/events.js';
import { computePayoutSchedule } from '../career/mtt.js';
import { getLoadedOpponents, getTraitLabel } from '../career/opponents.js';
import {
  HEIST_CONFIG,
  applyBailoutReload,
  formatMoney,
  getHeistProgress,
  loadActiveSession,
  parseImportedSave,
  saveCareerState,
} from '../career/state.js';
import { isBanterEnabled, loadLLMSettings } from '../ai/banter.js';
import {
  buildInviteLink,
  getCoopWorkerUrl,
  setCoopWorkerUrl,
} from '../net/coopClient.js';
import {
  closeModal,
  downloadSaveFile,
  escapeHTML,
  openLLMSettingsModal,
  renderBankrollChartSVG,
  renderDifficultyStars,
  renderGlassesEmblemSVG,
  showModal,
  showToast,
} from './components.js';

/**
 * Hold-em Conspiracy — Heist Headquarters Dashboard.
 */
export class DashboardView {
  constructor(
    rootEl,
    {
      getState,
      getCoopClient,
      onStartEvent,
      onImportSave,
      onResetCareer,
      onCoopHostCreate,
      onCoopPartnerJoin,
      onCoopDisconnect,
      onBroadcastLobby,
    }
  ) {
    this.rootEl = rootEl;
    this.getState = getState;
    this.getCoopClient = getCoopClient;
    this.onStartEvent = onStartEvent;
    this.onImportSave = onImportSave;
    this.onResetCareer = onResetCareer;
    this.onCoopHostCreate = onCoopHostCreate;
    this.onCoopPartnerJoin = onCoopPartnerJoin;
    this.onCoopDisconnect = onCoopDisconnect;
    this.onBroadcastLobby = onBroadcastLobby;

    this.formatFilter = 'all'; // all | cash | sng | bounty | mtt
    this.tierFilter = 'all'; // all | 1..5
    this.modeTab = 'solo'; // solo | coop
    this.joinCodeDraft = '';
  }

  setModeTab(tab, prefillCode = '') {
    this.modeTab = tab === 'coop' ? 'coop' : 'solo';
    if (prefillCode) this.joinCodeDraft = prefillCode;
  }

  render() {
    const state = this.getState();
    const coop = this.getCoopClient();
    const isCoopActive = coop && coop.isActive;
    const isPartner = coop && coop.isPartner;
    if (isCoopActive) this.modeTab = 'coop';

    const progress = getHeistProgress(state);
    const llmSettings = loadLLMSettings();
    const llmActive = isBanterEnabled(llmSettings);
    const opponents = getLoadedOpponents();
    const st = state.stats;

    const cashNet = st.cash.cashOuts - st.cash.buyIns;
    const sngNet = st.sng.cashOuts - st.sng.buyIns;
    const bountyNet = st.bounty.cashOuts - st.bounty.buyIns;
    const mttNet = st.mtt.cashOuts - st.mtt.buyIns;
    const isBroke = state.bankroll < HEIST_CONFIG.bailoutThreshold;

    const modeBadge = isCoopActive
      ? `<span class="badge badge-ar">${coop.isHost ? 'Co-op Host' : 'Co-op Partner'} · ${escapeHTML(coop.roomCode)}</span>`
      : `<span class="badge badge-sng">Solo · Both Seats</span>`;

    this.rootEl.innerHTML = `
      <div class="dash-shell">
        <header class="dash-topbar">
          <div class="brand-lockup">
            <div class="brand-emblem">${renderGlassesEmblemSVG()}</div>
            <div>
              <h1 class="brand-title serif">Hold-em Conspiracy</h1>
              <div class="brand-sub">AR Glasses Heist · $10k → $1M</div>
            </div>
          </div>

          <div class="topbar-metrics">
            <div class="metric-pill metric-bankroll">
              <span class="metric-label">Combined Bankroll</span>
              <span class="metric-value mono text-gold">${formatMoney(state.bankroll)}</span>
            </div>
            <div class="metric-pill">
              <span class="metric-label">Net Heist Profit</span>
              <span class="metric-value mono ${state.netProfit >= 0 ? 'text-green' : 'text-red'}">
                ${formatMoney(state.netProfit, { showSign: true })}
              </span>
            </div>
            <div class="metric-pill">
              <span class="metric-label">Rich Felted</span>
              <span class="metric-value mono text-cyan">${state.richFeltedIds.length} / ${opponents.length || 50}</span>
            </div>
            <div class="metric-pill">
              <span class="metric-label">Play Mode</span>
              <span class="metric-value" style="margin-top:1px;">${modeBadge}</span>
            </div>
          </div>

          <div class="topbar-actions">
            <button class="btn btn-sm" id="btn-target-roster" title="Browse all 50 rich opponent bios & portraits">50 Targets</button>
            <button class="btn btn-sm ${llmActive ? 'btn-toggle-ar active' : ''}" id="btn-llm-settings" title="Configure shared OpenAI or OpenRouter LLM for Opponent Chat & AI Coach">
              ${llmActive ? 'LLM: ON' : 'LLM: OFF'}
            </button>
            <button class="btn btn-sm" id="btn-export-save" title="Export game state as JSON at any time">Export</button>
            <button class="btn btn-sm" id="btn-import-save" ${isPartner ? 'disabled title="Only the Host can import a save in Co-op"' : 'title="Import saved game state JSON"'}>Import</button>
            <input type="file" id="import-save-input" accept=".json,application/json" style="display:none;" />
            <button class="btn btn-ghost btn-sm" id="btn-reset-heist" ${isPartner ? 'disabled' : ''}>Reset</button>
          </div>
        </header>

        <main class="dash-main">
          <!-- LEFT COLUMN: Solo/Co-op Control + Event Circuit -->
          <section class="dash-left">
            ${
              isBroke && !isPartner
                ? `
              <div class="panel" style="border-color:rgba(244,63,94,0.5);background:rgba(136,19,55,0.24);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                  <div>
                    <strong class="text-red">Combined Bankroll Below Minimum Entry ($1,000)</strong>
                    <div class="text-muted" style="font-size:12px;">
                      Your friends can crowdfund an emergency $5,000 reload so you can get back to draining country clubs.
                    </div>
                  </div>
                  <button class="btn btn-gold btn-sm" id="btn-bailout-reload">Crowdfund +$5,000 Bailout</button>
                </div>
              </div>`
                : ''
            }

            ${this.renderModePanel(state, coop)}

            <div class="panel">
              <div class="panel-header">
                <div>
                  <h2 class="panel-title">Rich-People Poker Circuit (5-Max)</h2>
                  <div class="text-muted" style="font-size:12px;">
                    Every table seats You + Your Friend against 3 randomly selected obnoxious rich opponents.
                  </div>
                </div>
              </div>

              <div class="circuit-filters">
                <div class="filter-pills">
                  ${this.renderFormatPill('all', 'All Formats')}
                  ${this.renderFormatPill('cash', 'Private Cash')}
                  ${this.renderFormatPill('sng', '5-Max SNG')}
                  ${this.renderFormatPill('bounty', 'Bounty KO')}
                  ${this.renderFormatPill('mtt', 'Gala MTTs')}
                </div>
                <div class="filter-pills">
                  ${this.renderTierPill('all', 'All Tiers')}
                  ${WEALTH_TIERS.map((t) => this.renderTierPill(String(t.tier), `Tier ${t.tier}`)).join('')}
                </div>
              </div>

              ${this.renderTieredEvents(state, isPartner)}
            </div>
          </section>

          <!-- RIGHT COLUMN: $1M Goal, Bankroll Trajectory, LLM Status, Stats, Ledger -->
          <aside class="dash-right">
            <div class="panel heist-goal-card">
              <div class="panel-header" style="margin-bottom:8px;">
                <div>
                  <h2 class="panel-title text-gold">
                    ${state.heistCompleted ? '★ $1,000,000 Heist Complete!' : 'Mission: Win $1,000,000 From the Rich'}
                  </h2>
                  <div class="text-muted" style="font-size:12px;">
                    ${
                      state.heistCompleted
                        ? 'Wealth successfully redistributed to you and your friends. Keep running up the score!'
                        : 'Start with $10k and custom AR glasses. Climb the high-stakes circuit to $1,000,000.'
                    }
                  </div>
                </div>
              </div>

              <div class="goal-big-row">
                <span class="goal-amount mono">${formatMoney(state.bankroll)}</span>
                <span class="mono text-muted" style="font-size:12px;">
                  ${progress.pct.toFixed(1)}% of $1,000,000
                </span>
              </div>

              <div class="progress-track">
                <div class="progress-fill" style="width:${Math.max(1, progress.pct).toFixed(1)}%"></div>
              </div>

              <div class="goal-substats">
                <div class="mini-stat">
                  <span class="spec-k">Remaining</span>
                  <div class="spec-v mono text-gold">${formatMoney(progress.remaining, { compact: true })}</div>
                </div>
                <div class="mini-stat">
                  <span class="spec-k">Sweeps</span>
                  <div class="spec-v mono text-green">${st.sweeps}</div>
                </div>
                <div class="mini-stat">
                  <span class="spec-k">Bounties</span>
                  <div class="spec-v mono text-red">${formatMoney(state.totalBountiesWon, { compact: true })}</div>
                </div>
              </div>
            </div>

            <div class="panel">
              <div class="panel-header" style="margin-bottom:8px;">
                <h2 class="panel-title">Combined Bankroll Trajectory</h2>
                <div class="chart-legend">
                  <span><span class="legend-dot" style="background:#e5c158;"></span>Bankroll</span>
                  <span><span class="legend-dot" style="background:${state.netProfit >= 0 ? '#34d399' : '#fb7185'};"></span>Profit</span>
                </div>
              </div>
              <div class="chart-wrap">
                ${renderBankrollChartSVG(state.bankrollHistory)}
              </div>
            </div>

            <div class="panel">
              <div class="llm-status-row">
                <div>
                  <h2 class="panel-title" style="margin-bottom:3px;">Shared LLM (Opponent Chat &amp; AI Coach)</h2>
                  <div class="text-muted" style="font-size:12px;">
                    ${
                      llmActive
                        ? `<span class="status-dot online"></span>Active via <strong>${llmSettings.provider === 'openrouter' ? 'OpenRouter' : 'OpenAI API'}</strong> (<span class="mono">${escapeHTML(llmSettings.model)}</span>) — powers both table banter and AR Coach.`
                        : `<span class="status-dot"></span>Disabled — Opponent Chat is off and AI Coach uses Offline mode. Configure one LLM for both.`
                    }
                  </div>
                </div>
                <button class="btn btn-sm ${llmActive ? '' : 'btn-ar'}" id="btn-llm-card-setup">
                  ${llmActive ? 'Settings' : 'Configure LLM'}
                </button>
              </div>
            </div>

            <div class="panel">
              <div class="panel-header" style="margin-bottom:10px;">
                <h2 class="panel-title">Heist Telemetry</h2>
                <span class="mono text-muted" style="font-size:11px;">${st.eventsPlayed} Events · ${st.handsPlayed} Hands</span>
              </div>
              <div class="format-stats-grid">
                <div class="format-stat-box">
                  <span class="format-stat-title text-cyan">Private Cash</span>
                  <span class="format-stat-val mono ${cashNet >= 0 ? 'text-green' : 'text-red'}">${formatMoney(cashNet, { showSign: true, compact: true })}</span>
                  <span class="format-stat-sub">${st.cash.sessions} sess · ${st.cash.hands}h</span>
                </div>
                <div class="format-stat-box">
                  <span class="format-stat-title text-green">5-Max SNG</span>
                  <span class="format-stat-val mono ${sngNet >= 0 ? 'text-green' : 'text-red'}">${formatMoney(sngNet, { showSign: true, compact: true })}</span>
                  <span class="format-stat-sub">${st.sng.played} played · ${st.sng.sweeps} sweeps</span>
                </div>
                <div class="format-stat-box">
                  <span class="format-stat-title text-red">Bounty KO</span>
                  <span class="format-stat-val mono ${bountyNet >= 0 ? 'text-green' : 'text-red'}">${formatMoney(bountyNet, { showSign: true, compact: true })}</span>
                  <span class="format-stat-sub">${st.bounty.knockouts} KOs · ${formatMoney(st.bounty.bountiesWon, { compact: true })}</span>
                </div>
                <div class="format-stat-box">
                  <span class="format-stat-title text-gold">Gala MTTs</span>
                  <span class="format-stat-val mono ${mttNet >= 0 ? 'text-green' : 'text-red'}">${formatMoney(mttNet, { showSign: true, compact: true })}</span>
                  <span class="format-stat-sub">${st.mtt.played} played · Best ${st.mtt.bestFinish ? `#${st.mtt.bestFinish}` : '—'}</span>
                </div>
              </div>
            </div>

            <div class="panel">
              <div class="panel-header" style="margin-bottom:8px;">
                <h2 class="panel-title">Heist Ledger</h2>
                <span class="text-muted" style="font-size:11px;">Latest ${Math.min(20, state.ledger.length)} entries</span>
              </div>
              <div class="ledger-list">
                ${state.ledger
                  .slice(0, 20)
                  .map((entry) => {
                    const netText =
                      entry.type === 'init' || entry.type === 'bailout'
                        ? `+${formatMoney(entry.cashOut)}`
                        : entry.type === 'milestone'
                          ? '★ $1M'
                          : formatMoney(entry.net, { showSign: true });
                    const netClass =
                      entry.type === 'init' || entry.type === 'milestone' || entry.type === 'bailout'
                        ? 'text-gold'
                        : entry.net >= 0
                          ? 'text-green'
                          : 'text-red';
                    return `
                      <div class="ledger-item">
                        <div style="min-width:0;">
                          <div class="ledger-title">${escapeHTML(entry.title)}</div>
                          <div class="ledger-sub">${escapeHTML(entry.details)}</div>
                        </div>
                        <div class="ledger-right">
                          <div class="ledger-net mono ${netClass}">${netText}</div>
                          <div class="ledger-br mono">BR ${formatMoney(entry.bankrollAfter, { compact: true })}</div>
                        </div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            </div>
          </aside>
        </main>
      </div>
    `;

    this.bindEvents();
  }

  renderModePanel(state, coop) {
    const isCoopActive = coop && coop.isActive;
    const isHost = coop && coop.isHost;
    const isPartner = coop && coop.isPartner;
    const workerUrl = getCoopWorkerUrl();

    if (isCoopActive) {
      const rs = coop.roomStatus || {};
      const inviteUrl = buildInviteLink(coop.roomCode);
      return `
        <div class="panel coop-banner">
          <div class="coop-top-row">
            <div>
              <h2 class="panel-title text-cyan">Co-op AR Link Active (${isHost ? 'Host · Seat 1' : 'Partner · Seat 3'})</h2>
              <div class="text-muted" style="font-size:12px;">
                ${
                  isHost
                    ? 'Coordinate with your friend over voice chat. Pick any event below to seat both of you at the table.'
                    : 'Connected to your partner’s shared bankroll. Waiting for Host to launch the next heist event.'
                }
              </div>
            </div>
            <button class="btn btn-sm btn-danger" id="btn-coop-leave">Leave Room</button>
          </div>

          <div class="coop-room-strip">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <span class="room-code-chip mono">${escapeHTML(coop.roomCode)}</span>
              <span style="font-size:12px;">
                <span class="status-dot ${rs.hostConnected ? 'online' : 'waiting'}"></span>
                Host: <strong>${escapeHTML(rs.hostName || state.teamNames.p1)}</strong>
              </span>
              <span style="font-size:12px;">
                <span class="status-dot ${rs.partnerConnected ? 'online' : 'waiting'}"></span>
                Partner: <strong>${rs.partnerConnected ? escapeHTML(rs.partnerName || state.teamNames.p2) : 'Waiting to join…'}</strong>
              </span>
            </div>
            ${
              isHost
                ? `<button class="btn btn-sm btn-ar" id="btn-copy-invite" data-invite="${escapeHTML(inviteUrl)}">Copy Invite Link</button>`
                : ''
            }
          </div>
        </div>
      `;
    }

    return `
      <div class="panel coop-banner">
        <div class="coop-top-row">
          <div>
            <h2 class="panel-title">Conspiracy Setup — Heads-Up AR Glasses</h2>
            <div class="text-muted" style="font-size:12px;">
              ${
                this.modeTab === 'solo'
                  ? 'Solo Mode: Control both seats yourself with live AR card visibility across both hands.'
                  : 'Co-op Mode: Play online with a friend via Cloudflare real-time rooms and coordinate on voice chat.'
              }
            </div>
          </div>

          <div class="mode-switch" role="tablist">
            <button class="mode-switch-btn ${this.modeTab === 'solo' ? 'active' : ''}" data-mode-tab="solo">Solo (2 Seats)</button>
            <button class="mode-switch-btn ${this.modeTab === 'coop' ? 'active' : ''}" data-mode-tab="coop">Online Co-op</button>
          </div>
        </div>

        ${
          this.modeTab === 'solo'
            ? `
          <div class="coop-names-row">
            <div class="form-field">
              <label class="form-label" for="solo-p1-name">Seat 1 Name (You)</label>
              <input id="solo-p1-name" class="form-input" type="text" maxlength="18" value="${escapeHTML(state.teamNames.p1)}" />
            </div>
            <div class="form-field">
              <label class="form-label" for="solo-p2-name">Seat 3 Name (Partner)</label>
              <input id="solo-p2-name" class="form-input" type="text" maxlength="18" value="${escapeHTML(state.teamNames.p2)}" />
            </div>
          </div>`
            : `
          <div style="display:flex;flex-direction:column;gap:10px;margin-top:12px;">
            <div class="coop-names-row" style="margin-top:0;">
              <div style="padding:11px;border-radius:10px;background:rgba(5,11,19,0.62);border:1px solid var(--border-subtle);display:flex;flex-direction:column;gap:8px;">
                <strong style="font-size:13px;" class="text-gold">Host a New Co-op Room</strong>
                <input id="coop-host-name" class="form-input" type="text" maxlength="18" value="${escapeHTML(state.teamNames.p1)}" placeholder="Your name (Host)" />
                <button class="btn btn-gold btn-sm" id="btn-coop-create" ${!workerUrl ? 'title="Set Cloudflare Worker URL below"' : ''}>Create Room & Get Invite Link</button>
              </div>
              <div style="padding:11px;border-radius:10px;background:rgba(5,11,19,0.62);border:1px solid var(--border-subtle);display:flex;flex-direction:column;gap:8px;">
                <strong style="font-size:13px;" class="text-cyan">Join a Friend’s Room</strong>
                <div style="display:flex;gap:6px;">
                  <input id="coop-join-code" class="form-input mono" type="text" maxlength="8" value="${escapeHTML(this.joinCodeDraft)}" placeholder="ROOM CODE" style="text-transform:uppercase;width:110px;" />
                  <input id="coop-partner-name" class="form-input" type="text" maxlength="18" value="${escapeHTML(state.teamNames.p2 === 'Partner' ? '' : state.teamNames.p2)}" placeholder="Your name" style="flex:1;" />
                </div>
                <button class="btn btn-ar btn-sm" id="btn-coop-join">Join Partner Seat</button>
              </div>
            </div>
            <details style="font-size:11.5px;color:var(--text-secondary);">
              <summary style="cursor:pointer;">Cloudflare Co-op Server Settings ${workerUrl ? `<span class="mono text-cyan">(${escapeHTML(workerUrl)})</span>` : '<span class="text-red">(Not configured)</span>'}</summary>
              <div style="display:flex;gap:6px;margin-top:6px;">
                <input id="coop-worker-url" class="form-input mono" type="url" value="${escapeHTML(workerUrl)}" placeholder="https://hold-em-conspiracy-coop.<subdomain>.workers.dev" style="flex:1;" />
                <button class="btn btn-sm" id="btn-save-worker-url">Save URL</button>
              </div>
            </details>
          </div>`
        }
      </div>
    `;
  }

  renderFormatPill(id, label) {
    const active = this.formatFilter === id ? 'active' : '';
    return `<button class="btn btn-sm btn-toggle ${active}" data-format-filter="${id}">${label}</button>`;
  }

  renderTierPill(id, label) {
    const active = this.tierFilter === id ? 'active' : '';
    return `<button class="btn btn-sm btn-toggle-ar ${active}" data-tier-filter="${id}">${label}</button>`;
  }

  renderTieredEvents(state, isPartner) {
    const tiers = WEALTH_TIERS.filter(
      (t) => this.tierFilter === 'all' || String(t.tier) === this.tierFilter
    );

    const sections = tiers
      .map((t) => {
        const events = ALL_EVENTS.filter(
          (ev) =>
            ev.tier === t.tier &&
            (this.formatFilter === 'all' || ev.format === this.formatFilter)
        );
        if (events.length === 0) return '';

        return `
          <div class="tier-section">
            <div class="tier-heading">
              <h3 class="tier-title" style="color:${t.badgeColor};">${escapeHTML(t.name)}</h3>
              <span class="tier-sub">${escapeHTML(t.subtitle)}</span>
            </div>
            <div class="event-list">
              ${events.map((ev) => this.renderEventCard(ev, state, isPartner)).join('')}
            </div>
          </div>
        `;
      })
      .filter(Boolean);

    if (sections.length === 0) {
      return `<div class="text-muted" style="padding:18px;text-align:center;">No events match the active filters.</div>`;
    }
    return sections.join('');
  }

  renderEventCard(ev, state, isPartner) {
    const meta = FORMAT_META[ev.format];
    const minCombined = getCombinedMinEntry(ev);
    const risk = assessBankrollRisk(minCombined, state.bankroll);
    const canAfford = state.bankroll >= minCombined;

    let specsHTML = '';
    if (ev.format === 'cash') {
      specsHTML = `
        <div class="spec-cell">
          <span class="spec-k">Blinds</span>
          <span class="spec-v mono">${formatMoney(ev.smallBlind)}/${formatMoney(ev.bigBlind)}</span>
        </div>
        <div class="spec-cell">
          <span class="spec-k">2-Seat Min</span>
          <span class="spec-v mono">${formatMoney(minCombined, { compact: true })}</span>
        </div>
        <div class="spec-cell">
          <span class="spec-k">Table / Rake</span>
          <span class="spec-v">5-Max · ${ev.rakePercent > 0 ? `${Math.round(ev.rakePercent * 100)}%` : '0%'}</span>
        </div>
      `;
    } else if (ev.format === 'bounty') {
      const payouts = computePayoutSchedule(ev);
      const mainPool = payouts.reduce((a, b) => a + b, 0);
      specsHTML = `
        <div class="spec-cell">
          <span class="spec-k">2-Seat Entry</span>
          <span class="spec-v mono">${formatMoney(minCombined, { compact: true })}</span>
        </div>
        <div class="spec-cell">
          <span class="spec-k">Per-KO Bounty</span>
          <span class="spec-v mono text-red">${formatMoney(ev.bountyPerPlayer, { compact: true })}</span>
        </div>
        <div class="spec-cell">
          <span class="spec-k">Sweep Pool</span>
          <span class="spec-v mono text-gold">${formatMoney(mainPool, { compact: true })}</span>
        </div>
      `;
    } else {
      const payouts = computePayoutSchedule(ev);
      const sweepPrize = (payouts[0] || 0) + (payouts[1] || 0);
      specsHTML = `
        <div class="spec-cell">
          <span class="spec-k">2-Seat Entry</span>
          <span class="spec-v mono">${formatMoney(minCombined, { compact: true })}</span>
        </div>
        <div class="spec-cell">
          <span class="spec-k">Field / Pays</span>
          <span class="spec-v">${ev.totalPlayers}p · Top ${payouts.length}</span>
        </div>
        <div class="spec-cell">
          <span class="spec-k">${ev.format === 'sng' ? 'Sweep Pool' : '1st / Sweep'}</span>
          <span class="spec-v mono text-gold">${formatMoney(ev.format === 'sng' ? sweepPrize : payouts[0], { compact: true })}</span>
        </div>
      `;
    }

    const ctaLabel = isPartner
      ? 'Host Launches'
      : !canAfford
        ? `Need ${formatMoney(minCombined, { compact: true })}`
        : ev.format === 'cash'
          ? 'Sit Both Seats'
          : 'Enter Heist';

    return `
      <article class="event-card ${!canAfford ? 'event-unaffordable' : ''}">
        <div class="event-card-top">
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="badge badge-${ev.format}">${meta.shortLabel}</span>
              <span class="text-muted" style="font-size:11px;">Tier ${ev.tier}</span>
            </div>
            <h4 class="event-name">${escapeHTML(ev.name)}</h4>
            <div class="event-venue">${escapeHTML(ev.venue)}</div>
          </div>
          ${renderDifficultyStars(ev.difficulty, ev.difficultyLabel)}
        </div>

        <div class="event-specs">${specsHTML}</div>
        <p class="event-desc">${escapeHTML(ev.description)}</p>

        <div class="event-meta-row">
          <span class="risk-pill" style="color:${risk.color}">${risk.label}</span>
          <button
            class="btn btn-sm ${ev.tier >= 4 ? 'btn-gold' : 'btn-primary'}"
            data-play-event="${ev.id}"
            ${!canAfford || isPartner ? 'disabled' : ''}
          >
            ${ctaLabel}
          </button>
        </div>
      </article>
    `;
  }

  bindEvents() {
    const state = this.getState();

    // Mode switch
    this.rootEl.querySelectorAll('[data-mode-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.modeTab = btn.dataset.modeTab;
        this.render();
      });
    });

    // Solo player names
    const p1Input = document.getElementById('solo-p1-name');
    const p2Input = document.getElementById('solo-p2-name');
    p1Input?.addEventListener('change', () => {
      state.teamNames.p1 = p1Input.value.trim() || 'You';
      saveCareerState(state);
    });
    p2Input?.addEventListener('change', () => {
      state.teamNames.p2 = p2Input.value.trim() || 'Partner';
      saveCareerState(state);
    });

    // Co-op Room buttons
    document.getElementById('btn-save-worker-url')?.addEventListener('click', () => {
      const val = document.getElementById('coop-worker-url')?.value.trim() || '';
      setCoopWorkerUrl(val);
      showToast(val ? `Saved Co-op server URL.` : 'Cleared custom Co-op URL.', 'info');
      this.render();
    });

    document.getElementById('btn-coop-create')?.addEventListener('click', async () => {
      const nameInput = document.getElementById('coop-host-name');
      const hostName = nameInput?.value.trim() || state.teamNames.p1 || 'You';
      state.teamNames.p1 = hostName;
      saveCareerState(state);
      const btn = document.getElementById('btn-coop-create');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Creating Room…';
      }
      try {
        await this.onCoopHostCreate(hostName);
      } catch (err) {
        showToast(err.message || 'Could not create Co-op room.', 'danger', 4500);
        this.render();
      }
    });

    document.getElementById('btn-coop-join')?.addEventListener('click', () => {
      const code = document.getElementById('coop-join-code')?.value.trim() || '';
      const partnerName = document.getElementById('coop-partner-name')?.value.trim() || 'Partner';
      this.joinCodeDraft = code;
      try {
        this.onCoopPartnerJoin(code, partnerName);
      } catch (err) {
        showToast(err.message || 'Could not join Co-op room.', 'danger', 4500);
      }
    });

    document.getElementById('btn-coop-leave')?.addEventListener('click', () => {
      this.onCoopDisconnect();
    });

    document.getElementById('btn-copy-invite')?.addEventListener('click', async (e) => {
      const url = e.currentTarget.dataset.invite;
      try {
        await navigator.clipboard.writeText(url);
        showToast('Invite link copied! Send it to your friend and hop on voice chat.', 'success');
      } catch {
        prompt('Copy and send this invite link to your friend:', url);
      }
    });

    // Filters
    this.rootEl.querySelectorAll('[data-format-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.formatFilter = btn.dataset.formatFilter;
        this.render();
      });
    });
    this.rootEl.querySelectorAll('[data-tier-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.tierFilter = btn.dataset.tierFilter;
        this.render();
      });
    });

    // Event launch
    this.rootEl.querySelectorAll('[data-play-event]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ev = ALL_EVENTS.find((e) => e.id === btn.dataset.playEvent);
        if (ev) this.openRegistrationModal(ev);
      });
    });

    // Bailout reload
    document.getElementById('btn-bailout-reload')?.addEventListener('click', () => {
      if (applyBailoutReload(state)) {
        saveCareerState(state);
        this.onBroadcastLobby?.();
        showToast('Friends crowdfunded +$5,000! Back to robbing the rich.', 'gold');
        this.render();
      }
    });

    // 50 Targets Gallery
    document.getElementById('btn-target-roster')?.addEventListener('click', () => {
      this.openTargetRosterModal();
    });

    // LLM Settings
    const openLLM = () => {
      const sample = getLoadedOpponents()[0] || null;
      openLLMSettingsModal(loadLLMSettings(), {
        sampleOpponent: sample,
        onSave: () => this.render(),
      });
    };
    document.getElementById('btn-llm-settings')?.addEventListener('click', openLLM);
    document.getElementById('btn-llm-card-setup')?.addEventListener('click', openLLM);

    // Export
    document.getElementById('btn-export-save')?.addEventListener('click', () => {
      saveCareerState(state);
      downloadSaveFile(state, loadActiveSession());
    });

    // Import
    const fileInput = document.getElementById('import-save-input');
    document.getElementById('btn-import-save')?.addEventListener('click', () => {
      if (fileInput) {
        fileInput.value = '';
        fileInput.click();
      }
    });
    fileInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const imported = parseImportedSave(text);
        this.openImportConfirmModal(imported, file.name);
      } catch (err) {
        showToast(err.message || 'Could not import save file.', 'danger', 4500);
      }
    });

    // Reset Heist
    document.getElementById('btn-reset-heist')?.addEventListener('click', () => {
      showModal({
        title: 'Reset Hold-em Conspiracy Campaign?',
        subtitle: 'Resets combined bankroll back to $10,000 and clears ledger & felted target progress.',
        bodyHTML: `<p class="text-muted" style="margin:0;">Your LLM banter settings are stored separately and will NOT be cleared. Export a save first if you want a backup.</p>`,
        footerHTML: `
          <button class="btn" id="cancel-reset">Cancel</button>
          <button class="btn btn-danger" id="confirm-reset">Reset to $10,000</button>
        `,
        onMount: () => {
          document.getElementById('cancel-reset')?.addEventListener('click', closeModal);
          document.getElementById('confirm-reset')?.addEventListener('click', () => {
            closeModal();
            this.onResetCareer();
          });
        },
      });
    });
  }

  openRegistrationModal(ev) {
    const state = this.getState();
    const isCash = ev.format === 'cash';

    if (isCash) {
      const maxPerSeat = Math.min(ev.maxBuyIn, Math.floor(state.bankroll / 2 / ev.chipUnit) * ev.chipUnit);
      const defaultPerSeat = Math.max(ev.minBuyIn, Math.min(maxPerSeat, ev.defaultBuyIn));
      const step = Math.max(ev.bigBlind, ev.chipUnit);

      showModal({
        title: `Sit Both Seats — ${escapeHTML(ev.name)}`,
        subtitle: `${escapeHTML(ev.venue)} • ${formatMoney(ev.smallBlind)}/${formatMoney(ev.bigBlind)} 5-Max No-Limit`,
        bodyHTML: `
          <div style="display:flex;flex-direction:column;gap:13px;">
            <p class="text-muted" style="margin:0;">${escapeHTML(ev.description)}</p>
            <div style="background:rgba(0,0,0,0.3);padding:14px;border-radius:10px;border:1px solid var(--border-subtle);">
              <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px;">
                <span class="text-muted">Stack Per Conspirator Seat</span>
                <span class="mono text-gold" style="font-size:20px;font-weight:800;" id="cash-buyin-val">${formatMoney(defaultPerSeat)}</span>
              </div>
              <input type="range" id="cash-buyin-slider" style="width:100%;"
                min="${ev.minBuyIn}" max="${maxPerSeat}" step="${step}" value="${defaultPerSeat}" />
              <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-secondary);margin-top:6px;">
                <span>Min ${formatMoney(ev.minBuyIn)}/seat</span>
                <span id="cash-buyin-combined" class="mono text-cyan">Total: ${formatMoney(defaultPerSeat * 2)} (${Math.round(defaultPerSeat / ev.bigBlind)} BB each)</span>
                <span>Max ${formatMoney(maxPerSeat)}/seat</span>
              </div>
            </div>
            <div class="text-muted" style="font-size:12px;">
              Both <strong>${escapeHTML(state.teamNames.p1)}</strong> (Seat 1) and <strong>${escapeHTML(state.teamNames.p2)}</strong> (Seat 3) buy in from your combined bankroll against 3 randomly drawn rich opponents.
            </div>
          </div>
        `,
        footerHTML: `
          <button class="btn" id="cancel-reg">Cancel</button>
          <button class="btn btn-primary" id="confirm-reg">Sit In & Activate AR Glasses</button>
        `,
        onMount: () => {
          const slider = document.getElementById('cash-buyin-slider');
          const valEl = document.getElementById('cash-buyin-val');
          const combEl = document.getElementById('cash-buyin-combined');
          slider?.addEventListener('input', () => {
            const perSeat = Number(slider.value);
            valEl.textContent = formatMoney(perSeat);
            combEl.textContent = `Total: ${formatMoney(perSeat * 2)} (${Math.round(perSeat / ev.bigBlind)} BB each)`;
          });
          document.getElementById('cancel-reg')?.addEventListener('click', closeModal);
          document.getElementById('confirm-reg')?.addEventListener('click', () => {
            const perSeat = Number(slider.value);
            const totalCombined = perSeat * 2;
            if (state.bankroll < totalCombined) {
              showToast('Insufficient combined bankroll.', 'danger');
              return;
            }
            state.bankroll -= totalCombined;
            saveCareerState(state);
            closeModal();
            this.onStartEvent(ev, perSeat);
          });
        },
      });
      return;
    }

    // SNG, Bounty, or Gala MTT
    const combinedEntry = ev.buyIn * 2;
    const payouts = computePayoutSchedule(ev);
    const sweepTotal = (payouts[0] || 0) + (payouts[1] || 0);
    const risk = assessBankrollRisk(combinedEntry, state.bankroll);

    showModal({
      title: `Enter ${escapeHTML(ev.name)}`,
      subtitle: `${escapeHTML(ev.venue)} • ${FORMAT_META[ev.format].label}`,
      gold: ev.tier >= 4,
      bodyHTML: `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <p class="text-muted" style="margin:0;">${escapeHTML(ev.description)}</p>
          <div class="event-specs">
            <div class="spec-cell"><span class="spec-k">2-Seat Cost</span><span class="spec-v mono">${formatMoney(combinedEntry)}</span></div>
            <div class="spec-cell"><span class="spec-k">Entrants</span><span class="spec-v">${ev.totalPlayers} (5-Max)</span></div>
            <div class="spec-cell"><span class="spec-k">1st+2nd Sweep</span><span class="spec-v mono text-gold">${formatMoney(sweepTotal)}</span></div>
          </div>
          ${
            ev.format === 'bounty'
              ? `<div class="badge badge-bounty" style="padding:5px 10px;justify-content:center;">Live Bounty: +${formatMoney(ev.bountyPerPlayer)} instant cash for every rich opponent eliminated!</div>`
              : ''
          }
          <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;padding:8px 10px;border-radius:8px;background:rgba(255,255,255,0.03);">
            <span>Bankroll Risk: <strong style="color:${risk.color}">${risk.label}</strong></span>
            <span class="mono text-muted">After entry: ${formatMoney(state.bankroll - combinedEntry)}</span>
          </div>
          <div class="text-muted" style="font-size:11.5px;">
            Starting stacks: <strong>${ev.startingStack.toLocaleString()}</strong> chips each · Blinds rise every ${ev.handsPerLevel} hands · Eliminate all rich players to trigger an instant 1st & 2nd Conspiracy Sweep!
          </div>
        </div>
      `,
      footerHTML: `
        <button class="btn" id="cancel-reg">Cancel</button>
        <button class="btn btn-gold" id="confirm-reg">Pay ${formatMoney(combinedEntry)} & Deal</button>
      `,
      onMount: () => {
        document.getElementById('cancel-reg')?.addEventListener('click', closeModal);
        document.getElementById('confirm-reg')?.addEventListener('click', () => {
          if (state.bankroll < combinedEntry) {
            showToast('Insufficient combined bankroll.', 'danger');
            return;
          }
          state.bankroll -= combinedEntry;
          saveCareerState(state);
          closeModal();
          this.onStartEvent(ev, ev.buyIn);
        });
      },
    });
  }

  openTargetRosterModal() {
    const state = this.getState();
    const opponents = getLoadedOpponents();
    const feltedSet = new Set(state.richFeltedIds || []);

    const cardsHTML = opponents
      .map((o) => {
        const felted = feltedSet.has(o.id);
        return `
          <div class="target-gallery-card ${felted ? 'is-felted' : ''}">
            <img class="target-gallery-avatar" src="${escapeHTML(o.avatarPath)}" alt="${escapeHTML(o.name)}" loading="lazy" />
            <div class="target-gallery-body">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <strong style="font-size:13px;">${escapeHTML(o.name)}</strong>
                <span class="mono text-gold" style="font-size:11.5px;font-weight:700;">${escapeHTML(o.netWorthLabel)}</span>
              </div>
              <div class="text-muted" style="font-size:11px;">
                ${escapeHTML(o.title)} ${felted ? '· <span class="text-green">✓ FELTED</span>' : ''}
              </div>
              <div style="display:flex;gap:4px;flex-wrap:wrap;margin:2px 0;">
                ${o.traits.map((tid) => `<span class="trait-pill">${escapeHTML(getTraitLabel(tid))}</span>`).join('')}
                <span class="intensity-pill intensity-${o.banterIntensity}">${escapeHTML(o.banterIntensity)}</span>
              </div>
              <div style="font-size:11.5px;color:#cbd5e1;line-height:1.35;">${escapeHTML(o.bio)}</div>
            </div>
          </div>
        `;
      })
      .join('');

    showModal({
      title: `Rich Target Dossiers (${opponents.length} Profiles)`,
      subtitle: `${feltedSet.size} of ${opponents.length} knocked out in this campaign · Three are randomly seated at every table.`,
      wide: true,
      bodyHTML: `<div class="target-gallery-grid">${cardsHTML}</div>`,
      footerHTML: `<button class="btn btn-primary" id="close-roster">Close Dossiers</button>`,
      onMount: () => {
        document.getElementById('close-roster')?.addEventListener('click', closeModal);
      },
    });
  }

  openImportConfirmModal(imported, filename) {
    const cs = imported.careerState;
    const hasSession = Boolean(imported.activeSession);
    showModal({
      title: 'Import Hold-em Conspiracy Save?',
      subtitle: escapeHTML(filename),
      gold: true,
      bodyHTML: `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="event-specs">
            <div class="spec-cell"><span class="spec-k">Bankroll</span><span class="spec-v mono text-gold">${formatMoney(cs.bankroll)}</span></div>
            <div class="spec-cell"><span class="spec-k">Net Profit</span><span class="spec-v mono ${cs.netProfit >= 0 ? 'text-green' : 'text-red'}">${formatMoney(cs.netProfit, { showSign: true })}</span></div>
            <div class="spec-cell"><span class="spec-k">Events</span><span class="spec-v mono">${cs.stats.eventsPlayed}</span></div>
          </div>
          ${
            hasSession
              ? `<div class="badge badge-ar" style="padding:5px 10px;justify-content:center;">Includes active live table: ${escapeHTML(imported.activeSession.event.name)}</div>`
              : `<div class="text-muted" style="font-size:12px;">Campaign HQ save (no active table in progress).</div>`
          }
          <div class="text-muted" style="font-size:11.5px;">Importing replaces your current local campaign state. Your LLM API settings are unaffected.</div>
        </div>
      `,
      footerHTML: `
        <button class="btn" id="cancel-import">Cancel</button>
        <button class="btn btn-gold" id="confirm-import">Load Save</button>
      `,
      onMount: () => {
        document.getElementById('cancel-import')?.addEventListener('click', closeModal);
        document.getElementById('confirm-import')?.addEventListener('click', () => {
          closeModal();
          this.onImportSave(imported);
        });
      },
    });
  }
}
