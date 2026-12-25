import { ARCHETYPES } from '../ai/archetypes.js';
import {
  CONSPIRACY_COACH_SYSTEM_PROMPT,
  buildAnalystContext,
  formatContextBriefing,
  generateOfflineAnalysis,
  parseStreamingContent,
} from '../ai/analyst.js';
import {
  generateOpponentBanter,
  getBanterPacing,
  getLLMConnectionLabel,
  isBanterEnabled,
  isLLMConfigured,
  loadLLMSettings,
  streamLLMChatCompletion,
} from '../ai/banter.js';
import { decideAIAction } from '../ai/decision.js';
import { TableHUD } from '../ai/hud.js';
import { formatCards } from '../engine/cards.js';
import { describeConspiratorHand } from '../engine/equity.js';
import { PokerTable } from '../engine/table.js';
import { FORMAT_META } from '../career/events.js';
import { pokerAudio } from '../career/audio.js';
import { TournamentManager } from '../career/mtt.js';
import {
  getTraitFull,
  getTraitLabel,
  sampleRichOpponents,
  toSeatedRichPlayer,
} from '../career/opponents.js';
import {
  clearActiveSession,
  formatMoney,
  formatTableAmount,
  recordEventResult,
  saveActiveSession,
  saveCareerState,
} from '../career/state.js';
import {
  closeModal,
  downloadSaveFile,
  escapeHTML,
  openLLMSettingsModal,
  renderCardHTML,
  showModal,
  showToast,
} from './components.js';

/**
 * Balanced 5-seat oval geometry:
 * visualSlot 0 = bottom-center (local player), clockwise around the felt.
 */
const VISUAL_SLOTS_5 = [
  { x: 50, y: 88, betX: 50, betY: 67, isTop: false },
  { x: 11.5, y: 61, betX: 28, betY: 55, isTop: false },
  { x: 24, y: 15, betX: 34, betY: 32, isTop: true },
  { x: 76, y: 15, betX: 66, betY: 32, isTop: true },
  { x: 88.5, y: 61, betX: 72, betY: 55, isTop: false },
];

const SPEED_DELAYS = {
  normal: { ai: 580, runout: 750 },
  fast: { ai: 260, runout: 400 },
  turbo: { ai: 110, runout: 200 },
};

/**
 * Live 5-Seat Hold-em Conspiracy Table Controller & Renderer.
 * Supports Solo (dual-seat control), Co-op Host (authoritative), and Co-op Partner (synced).
 */
export class TableView {
  constructor(
    rootEl,
    {
      event,
      perSeatBuyIn,
      restoredSession = null,
      syncedChat = null,
      getState,
      getCoopClient,
      onSyncBroadcast = () => {},
      onExitToDashboard,
    }
  ) {
    this.rootEl = rootEl;
    this.event = restoredSession ? restoredSession.event : event;
    this.getState = getState;
    this.getCoopClient = getCoopClient;
    this.onSyncBroadcast = onSyncBroadcast;
    this.onExitToDashboard = onExitToDashboard;
    this.isRestored = Boolean(restoredSession);

    this.isCash = this.event.format === 'cash';
    this.isTournament = !this.isCash;
    this.isBounty = this.event.format === 'bounty';
    this.chipUnit = this.isCash ? this.event.chipUnit || 500 : 1;

    // Session accounting (combined across both conspirators)
    this.perSeatBuyIn = restoredSession ? restoredSession.perSeatBuyIn : perSeatBuyIn;
    this.totalBuyInCents = restoredSession ? restoredSession.totalBuyInCents : perSeatBuyIn * 2;
    this.sessionHands = restoredSession ? restoredSession.sessionHands || 0 : 0;
    this.sessionNetBB = restoredSession ? restoredSession.sessionNetBB || 0 : 0;
    this.cashFeltedOpponentIds = [...(restoredSession?.cashFeltedOpponentIds || [])];
    this.cashKnockouts = restoredSession?.cashKnockouts || 0;
    this.leaveAfterHand = restoredSession ? Boolean(restoredSession.leaveAfterHand) : false;
    this.sessionEnded = false;

    this.hud = restoredSession?.hud ? TableHUD.deserialize(restoredSession.hud) : new TableHUD();
    this.usedCashOpponentIds = new Set(restoredSession?.usedCashOpponentIds || []);
    this.nextCashSeq = restoredSession?.nextCashSeq || 1;

    this.llmSettings = loadLLMSettings();
    this.drawerTab =
      restoredSession?.drawerTab || (isBanterEnabled(this.llmSettings) ? 'chat' : 'dossiers');
    this.drawerCollapsed = Boolean(restoredSession?.drawerCollapsed);
    this.chatHistory = Array.isArray(syncedChat)
      ? [...syncedChat]
      : Array.isArray(restoredSession?.chatHistory)
        ? [...restoredSession.chatHistory]
        : [];
    this.unreadChatCount = 0;
    this.activeBubbles = new Map(); // playerId -> { text, expiresAt }
    this.lastBanterAt = 0;
    this.banterInFlight = false;
    this.banterAbortController = null;
    this.lastBanterError = null;
    this.greetingSent = Boolean(restoredSession?.greetingSent);

    // AI Conspiracy Coach state (shares the exact same LLM settings as Opponent Chat)
    this.coachMessages = [];
    this.coachLoading = false;
    this.coachAbortController = null;
    this.coachDraft = '';

    this.handNotices = [...(restoredSession?.handNotices || [])];
    this.pendingRaiseValue = null;
    this.aiTimer = null;
    this.bubbleCleanupTimer = null;
    this.destroyed = false;

    const state = this.getState();
    pokerAudio.setEnabled(state.settings.soundEnabled);

    const amountFormatter = this.isCash
      ? (amt) => formatMoney(amt)
      : (amt) => Math.round(amt).toLocaleString('en-US');

    if (restoredSession) {
      this.tm = restoredSession.tm ? TournamentManager.deserialize(restoredSession.tm) : null;
      this.table = PokerTable.deserialize(restoredSession.table, {
        formatAmount: amountFormatter,
      });
    } else if (this.isTournament) {
      this.tm = new TournamentManager(this.event);
      const blinds = this.tm.getCurrentBlinds();
      this.table = new PokerTable({
        maxSeats: 5,
        smallBlind: blinds.sb,
        bigBlind: blinds.bb,
        ante: blinds.ante,
        chipUnit: 1,
        formatAmount: amountFormatter,
      });
      const initialSeats = this.tm.initializeField({
        p1Name: state.teamNames.p1,
        p2Name: state.teamNames.p2,
      });
      for (const { seatIndex, player } of initialSeats) {
        this.table.seatPlayer(player, seatIndex);
      }
    } else {
      this.tm = null;
      this.table = new PokerTable({
        maxSeats: 5,
        smallBlind: this.event.smallBlind,
        bigBlind: this.event.bigBlind,
        ante: 0,
        chipUnit: this.chipUnit,
        rakePercent: this.event.rakePercent || 0,
        rakeCap: this.event.rakeCap || 0,
        formatAmount: amountFormatter,
      });

      this.table.seatPlayer(
        {
          id: 'p1',
          name: state.teamNames.p1 || 'You',
          isHuman: true,
          team: 'conspiracy',
          controller: 'p1',
          stack: perSeatBuyIn,
        },
        0
      );
      this.table.seatPlayer(
        {
          id: 'p2',
          name: state.teamNames.p2 || 'Partner',
          isHuman: true,
          team: 'conspiracy',
          controller: 'p2',
          stack: perSeatBuyIn,
        },
        2
      );

      const initialRich = sampleRichOpponents(3, { excludeIds: this.usedCashOpponentIds });
      const richSeatSlots = [1, 3, 4];
      initialRich.forEach((opp, i) => {
        this.usedCashOpponentIds.add(opp.id);
        this.table.seatPlayer(this.buildCashRichSeat(opp), richSeatSlots[i]);
      });
    }

    this.keyHandler = (e) => this.handleKeydown(e);
    document.addEventListener('keydown', this.keyHandler);
  }

  get isCoopHost() {
    const c = this.getCoopClient();
    return Boolean(c && c.isHost);
  }

  get isCoopPartner() {
    const c = this.getCoopClient();
    return Boolean(c && c.isPartner);
  }

  get myPlayerId() {
    return this.isCoopPartner ? 'p2' : 'p1';
  }

  get partnerPlayerId() {
    return this.isCoopPartner ? 'p1' : 'p2';
  }

  get myLogicalSeat() {
    return this.isCoopPartner ? 2 : 0;
  }

  canControlSeat(player) {
    if (!player || player.team !== 'conspiracy') return false;
    if (this.isCoopPartner) return player.id === 'p2';
    if (this.isCoopHost) return player.id === 'p1';
    return true; // Solo mode controls both conspirators!
  }

  getControllableLegalActions() {
    if (!this.table.inHand || this.table.actionSeat === -1) return null;
    const actor = this.table.seats[this.table.actionSeat];
    if (!this.canControlSeat(actor)) return null;
    return this.table.getLegalActions(actor.id);
  }

  buildCashRichSeat(opp) {
    const min = this.event.minBuyIn;
    const max = this.event.maxBuyIn;
    let frac = 0.5 + Math.random() * 0.5;
    if (opp.archetypeId === 'vip_whale' || opp.archetypeId === 'icm_shark') {
      frac = 0.78 + Math.random() * 0.22;
    }
    const rawStack = min + (max - min) * frac;
    const stack = Math.max(min, Math.round(rawStack / this.chipUnit) * this.chipUnit);
    return toSeatedRichPlayer(opp, {
      id: `cash_rich_${this.nextCashSeq++}`,
      stack,
    });
  }

  serializeSession() {
    return {
      version: 1,
      savedAt: new Date().toISOString(),
      event: structuredClone(this.event),
      perSeatBuyIn: this.perSeatBuyIn,
      totalBuyInCents: this.totalBuyInCents,
      sessionHands: this.sessionHands,
      sessionNetBB: this.sessionNetBB,
      cashFeltedOpponentIds: [...this.cashFeltedOpponentIds],
      cashKnockouts: this.cashKnockouts,
      leaveAfterHand: this.leaveAfterHand,
      usedCashOpponentIds: [...this.usedCashOpponentIds],
      nextCashSeq: this.nextCashSeq,
      drawerTab: this.drawerTab,
      drawerCollapsed: this.drawerCollapsed,
      handNotices: [...this.handNotices],
      chatHistory: this.chatHistory.slice(-40),
      greetingSent: this.greetingSent,
      table: this.table.serialize(),
      tm: this.tm ? this.tm.serialize() : null,
      hud: this.hud.serialize(),
    };
  }

  persistSession() {
    if (this.destroyed || this.sessionEnded) return;
    if (!this.isCoopPartner) {
      saveActiveSession(this.serializeSession());
      this.onSyncBroadcast();
    }
  }

  applySyncedSession(sessionData, syncedChat = null) {
    if (!sessionData || !sessionData.table) return;
    const amountFormatter = this.isCash
      ? (amt) => formatMoney(amt)
      : (amt) => Math.round(amt).toLocaleString('en-US');

    this.event = structuredClone(sessionData.event);
    this.perSeatBuyIn = sessionData.perSeatBuyIn;
    this.totalBuyInCents = sessionData.totalBuyInCents;
    this.sessionHands = sessionData.sessionHands || 0;
    this.sessionNetBB = sessionData.sessionNetBB || 0;
    this.leaveAfterHand = Boolean(sessionData.leaveAfterHand);
    this.handNotices = [...(sessionData.handNotices || [])];
    this.table = PokerTable.deserialize(sessionData.table, { formatAmount: amountFormatter });
    this.tm = sessionData.tm ? TournamentManager.deserialize(sessionData.tm) : null;
    this.hud = sessionData.hud ? TableHUD.deserialize(sessionData.hud) : new TableHUD();

    if (Array.isArray(syncedChat) && syncedChat.length > this.chatHistory.length) {
      this.chatHistory = [...syncedChat];
    }

    this.initDefaultRaiseInput();
    this.render();
  }

  handleRemotePartnerAction(msg) {
    if (!this.isCoopHost || this.destroyed || this.sessionEnded) return;
    if (!msg) return;

    if (msg.actionType === 'act' && msg.action) {
      const actor = this.table.seats[this.table.actionSeat];
      if (!actor || actor.id !== 'p2') return;
      this.executeHumanAction('p2', msg.action);
    } else if (msg.actionType === 'next_hand') {
      if (!this.table.inHand) this.startNextHand();
    }
  }

  receiveSyncedBanter(entry) {
    if (!entry || !entry.text) return;
    if (this.chatHistory.some((m) => m.id === entry.id)) return;
    this.chatHistory.push(entry);
    if (this.drawerTab !== 'chat') this.unreadChatCount++;
    this.setBanterBubble(entry.playerId, entry.text);
    this.render();
  }

  handleExportSave() {
    const state = this.getState();
    if (!this.isCoopPartner) saveCareerState(state);
    const activeSession = !this.sessionEnded && !this.destroyed ? this.serializeSession() : null;
    if (activeSession && !this.isCoopPartner) {
      saveActiveSession(activeSession);
    }
    downloadSaveFile(state, activeSession);
  }

  start() {
    if (this.isCoopPartner) {
      this.initDefaultRaiseInput();
      this.render();
      return;
    }

    if (this.isRestored) {
      if (this.table.inHand) {
        this.initDefaultRaiseInput();
        this.render();
        this.scheduleTurnIfAI();
      } else {
        this.render();
        if (this.isCash) this.checkCashBusts();
      }
      return;
    }

    this.startNextHand();
  }

  destroy() {
    this.destroyed = true;
    this.clearAITimer();
    if (this.bubbleCleanupTimer) {
      clearTimeout(this.bubbleCleanupTimer);
      this.bubbleCleanupTimer = null;
    }
    if (this.banterAbortController) {
      this.banterAbortController.abort();
      this.banterAbortController = null;
    }
    if (this.coachAbortController) {
      this.coachAbortController.abort();
      this.coachAbortController = null;
    }
    document.removeEventListener('keydown', this.keyHandler);
  }

  clearAITimer() {
    if (this.aiTimer) {
      clearTimeout(this.aiTimer);
      this.aiTimer = null;
    }
  }

  startNextHand() {
    if (this.destroyed || this.sessionEnded) return;
    if (this.isCoopPartner) {
      this.getCoopClient()?.sendPartnerAction('next_hand');
      return;
    }

    this.clearAITimer();
    this.handNotices = [];
    this.pendingRaiseValue = null;

    if (this.isCash) {
      this.maintainCashRichSeats();
      if (this.checkCashBusts()) return;
    }

    const eligible = this.table.getEligibleForNextHand();
    if (eligible.length < 2) {
      this.render();
      return;
    }

    this.table.startHand();
    pokerAudio.playCard();
    this.initDefaultRaiseInput();
    this.persistSession();
    this.render();
    this.scheduleTurnIfAI();

    // Opening table banter once seated if LLM is configured
    if (!this.greetingSent && this.table.handNumber === 1) {
      this.greetingSent = true;
      setTimeout(() => {
        if (!this.destroyed && !this.sessionEnded) {
          const rich = this.table.getRichOpponents();
          if (rich.length > 0) {
            const speaker = rich[Math.floor(Math.random() * rich.length)];
            this.maybeTriggerBanter(
              speaker,
              `Hand #1 just started at ${this.event.venue}. You're sizing up ${this.getState().teamNames.p1} and ${this.getState().teamNames.p2} who just sat down at your exclusive table.`,
              { force: true }
            );
          }
        }
      }, 1800);
    }
  }

  maintainCashRichSeats() {
    const richSlots = [1, 3, 4];
    for (const slot of richSlots) {
      const p = this.table.seats[slot];
      if (!p) {
        const [opp] = sampleRichOpponents(1, { excludeIds: this.usedCashOpponentIds });
        if (opp) {
          this.usedCashOpponentIds.add(opp.id);
          this.table.seatPlayer(this.buildCashRichSeat(opp), slot);
        }
      } else if (p.stack < this.event.bigBlind * 5) {
        const rebuyProb =
          p.archetypeId === 'vip_whale' || p.archetypeId === 'maniac' ? 0.62 : 0.42;
        if (Math.random() < rebuyProb) {
          const reloadAmt =
            Math.round(
              (this.event.minBuyIn + Math.random() * (this.event.maxBuyIn - this.event.minBuyIn)) /
                this.chipUnit
            ) * this.chipUnit;
          p.stack = reloadAmt;
          p.tilt = Math.min(1, (p.tilt || 0) + 0.25);
          this.handNotices.push(`${p.name} indignantly reloaded to ${formatMoney(reloadAmt)}.`);
        } else {
          this.table.removePlayer(p.id);
          const [opp] = sampleRichOpponents(1, { excludeIds: this.usedCashOpponentIds });
          if (opp) {
            this.usedCashOpponentIds.add(opp.id);
            const newcomer = this.buildCashRichSeat(opp);
            this.table.seatPlayer(newcomer, slot);
            this.handNotices.push(`${p.name} stormed off; ${newcomer.name} (${newcomer.netWorthLabel}) took the seat.`);
          }
        }
      }
    }
  }

  checkCashBusts() {
    const p1 = this.table.getPlayer('p1');
    const p2 = this.table.getPlayer('p2');
    const p1Out = !p1 || p1.stack <= 0;
    const p2Out = !p2 || p2.stack <= 0;
    if (!p1Out && !p2Out) return false;

    this.openCashRebuyOrLeaveModal({ p1Out, p2Out });
    return true;
  }

  scheduleTurnIfAI() {
    if (this.destroyed || this.sessionEnded || this.isCoopPartner) return;
    this.clearAITimer();

    if (!this.table.inHand) {
      this.onHandFinished();
      return;
    }

    const actor = this.table.seats[this.table.actionSeat];
    if (!actor || actor.team === 'conspiracy') {
      this.initDefaultRaiseInput();
      this.render();
      return;
    }

    const speed = this.getState().settings.speed || 'normal';
    const delay = (SPEED_DELAYS[speed] || SPEED_DELAYS.normal).ai;

    this.aiTimer = setTimeout(() => {
      if (this.destroyed || !this.table.inHand) return;
      const snap = this.table.getSnapshot();
      const tState = this.tm ? this.tm.getTelemetry(this.table) : null;
      const decision = decideAIAction(snap, actor.id, {
        tournamentState: tState,
        chipUnit: this.chipUnit,
      });

      this.playSoundForAction(decision.type);
      this.table.act(actor.id, decision);

      // Periodic LLM banter on dramatic rich-player moves
      if (decision.type === 'allin') {
        this.maybeTriggerBanter(
          actor,
          `${actor.name} just shoved ALL-IN on the ${snap.street}!`,
          { chanceBoost: 0.45 }
        );
      } else if (decision.type === 'raise' || decision.type === 'bet') {
        const pacing = getBanterPacing(this.llmSettings.frequency);
        if (Math.random() < pacing.actionChance * 0.45) {
          this.maybeTriggerBanter(
            actor,
            `${actor.name} just made an aggressive ${decision.type} to ${this.fmtRaw(decision.amount || 0)} on the ${snap.street}.`
          );
        }
      }

      this.persistSession();
      this.render();
      this.scheduleTurnIfAI();
    }, delay);
  }

  performLocalAction(action) {
    if (this.destroyed || !this.table.inHand) return;
    const actor = this.table.seats[this.table.actionSeat];
    if (!this.canControlSeat(actor)) return;

    if (this.isCoopPartner) {
      this.getCoopClient()?.sendPartnerAction('act', { action });
      this.playSoundForAction(action.type);
      return;
    }

    this.executeHumanAction(actor.id, action);
  }

  executeHumanAction(playerId, action) {
    try {
      this.playSoundForAction(action.type);
      this.table.act(playerId, action);
      this.pendingRaiseValue = null;
      this.persistSession();
      this.render();
      this.scheduleTurnIfAI();
    } catch (err) {
      showToast(err.message || 'Illegal action', 'danger');
    }
  }

  playSoundForAction(type) {
    if (type === 'fold') pokerAudio.playFold();
    else if (type === 'check') pokerAudio.playCheck();
    else if (type === 'allin') pokerAudio.playAllIn();
    else pokerAudio.playChip();
  }

  setBanterBubble(playerId, text) {
    const expiresAt = Date.now() + 6200;
    this.activeBubbles.set(playerId, { text, expiresAt });
    if (this.bubbleCleanupTimer) clearTimeout(this.bubbleCleanupTimer);
    this.bubbleCleanupTimer = setTimeout(() => {
      if (!this.destroyed) this.render();
    }, 6400);
  }

  /**
   * Asynchronously generate an in-character obnoxious LLM banter remark from a rich opponent.
   * Strictly no-op when LLM is not configured!
   */
  async maybeTriggerBanter(speaker, situation, { force = false, chanceBoost = 0 } = {}) {
    if (this.destroyed || this.sessionEnded || this.isCoopPartner) return;
    this.llmSettings = loadLLMSettings();
    if (!isBanterEnabled(this.llmSettings)) return;
    if (!speaker || speaker.team !== 'rich') return;
    if (this.banterInFlight) return;

    const pacing = getBanterPacing(this.llmSettings.frequency);
    const now = Date.now();
    if (!force && now - this.lastBanterAt < pacing.minCooldownMs) return;
    if (!force && Math.random() > Math.min(0.95, pacing.handEndChance + chanceBoost)) return;

    this.banterInFlight = true;
    this.lastBanterAt = now;
    this.banterAbortController = new AbortController();

    const snap = this.table.getSnapshot();
    const stacksSummary = snap.seats
      .filter(Boolean)
      .map((s) => `${s.name} (${this.fmtRaw(s.stack)})`)
      .join(', ');
    const tableSummary = `Hand #${snap.handNumber}, Pot ${this.fmtRaw(snap.totalPot)}, Board: ${snap.board.length ? formatCards(snap.board) : 'Preflop'}. Stacks: ${stacksSummary}.`;

    try {
      const text = await generateOpponentBanter({
        settings: this.llmSettings,
        speaker,
        venueName: this.event.venue,
        eventName: this.event.name,
        situation,
        tableSummary,
        recentChat: this.chatHistory.slice(-4),
        signal: this.banterAbortController.signal,
      });

      if (text && !this.destroyed) {
        const entry = {
          id: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          playerId: speaker.id,
          opponentId: speaker.opponentId,
          name: speaker.name,
          title: speaker.title,
          netWorthLabel: speaker.netWorthLabel,
          avatarUrl: speaker.avatarUrl,
          banterIntensity: speaker.banterIntensity,
          text,
          handNumber: snap.handNumber,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        };
        this.lastBanterError = null;
        this.chatHistory.push(entry);
        if (this.drawerTab !== 'chat') this.unreadChatCount++;
        this.setBanterBubble(speaker.id, text);
        if (this.isCoopHost) {
          this.getCoopClient()?.sendBanterMessage(entry);
        }
        this.persistSession();
        this.render();
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        this.lastBanterError = err.message || 'LLM banter request failed';
        if (!this.destroyed && this.drawerTab === 'chat') this.render();
      }
    } finally {
      this.banterInFlight = false;
      this.banterAbortController = null;
    }
  }

  onHandFinished() {
    const snap = this.table.getSnapshot();
    this.hud.recordHand(snap);

    const p1 = this.table.getPlayer('p1');
    const p2 = this.table.getPlayer('p2');
    const teamInHand = (p1 && p1.inCurrentHand) || (p2 && p2.inCurrentHand);
    if (teamInHand) {
      this.sessionHands++;
      if (this.isCash) {
        const start1 = p1 && p1.inCurrentHand ? (this.table.startingStacksThisHand.get('p1') || p1.stack) : 0;
        const start2 = p2 && p2.inCurrentHand ? (this.table.startingStacksThisHand.get('p2') || p2.stack) : 0;
        const end1 = p1 && p1.inCurrentHand ? p1.stack : 0;
        const end2 = p2 && p2.inCurrentHand ? p2.stack : 0;
        this.sessionNetBB += (end1 + end2 - start1 - start2) / this.event.bigBlind;
      }
    }

    const summary = snap.handSummary;
    if (summary) {
      const teamWon = summary.winnerIds.some((id) => id === 'p1' || id === 'p2');
      if (teamWon) {
        pokerAudio.playWin();
      }

      // Track rich opponents felted in cash games too!
      if (this.isCash && summary.busted?.length) {
        for (const b of summary.busted) {
          if (b.team === 'rich' && b.eliminatedByIds?.some((id) => id === 'p1' || id === 'p2')) {
            this.cashKnockouts++;
            if (b.opponentId && !this.cashFeltedOpponentIds.includes(b.opponentId)) {
              this.cashFeltedOpponentIds.push(b.opponentId);
            }
            this.handNotices.push(`FELTED! Took ${b.name}'s entire stack!`);
          }
        }
      }

      // Trigger contextual rich-opponent LLM banter after hand completes
      const bustedRich = (summary.busted || []).find((b) => b.team === 'rich');
      if (bustedRich) {
        const fullSpeaker = snap.seats.find((s) => s && s.id === bustedRich.id);
        if (fullSpeaker) {
          this.maybeTriggerBanter(
            fullSpeaker,
            `${fullSpeaker.name} just lost their ENTIRE stack and busted out of the hand! Deliver a salty, entitled exit remark.`,
            { chanceBoost: 0.5 }
          );
        }
      } else {
        const richWinnerId = summary.winnerIds.find((id) => id !== 'p1' && id !== 'p2');
        if (richWinnerId) {
          const wp = snap.seats.find((s) => s && s.id === richWinnerId);
          if (wp) {
            this.maybeTriggerBanter(
              wp,
              `${wp.name} just won a pot of ${this.fmtRaw(summary.payouts[richWinnerId] || 0)}! Gloat condescendingly.`
            );
          }
        } else if (teamWon) {
          // A rich player who lost chips to the conspiracy team reacts
          const richInHand = snap.seats.filter((s) => s && s.team === 'rich' && s.inCurrentHand);
          if (richInHand.length > 0) {
            const speaker = richInHand[Math.floor(Math.random() * richInHand.length)];
            this.maybeTriggerBanter(
              speaker,
              `${this.getState().teamNames.p1} & ${this.getState().teamNames.p2} just dragged another pot away from the table. React with rich-person annoyance or arrogance.`
            );
          }
        }
      }
    }

    // Tournament / SNG / Bounty progression
    if (this.tm) {
      const outcome = this.tm.onHandComplete(this.table);
      this.handNotices.push(...outcome.notices);
      if (outcome.handBounties?.length) {
        for (const hb of outcome.handBounties) {
          showToast(`BOUNTY! +${formatMoney(hb.amount)} for busting ${hb.targetName}!`, 'gold', 4500);
        }
      }
      if (outcome.levelUp) {
        showToast(outcome.notices[outcome.notices.length - 1], 'info', 4000);
      }
      if (outcome.finished) {
        this.persistSession();
        this.render();
        setTimeout(() => {
          if (!this.destroyed) this.concludeTournament(outcome);
        }, 1200);
        return;
      }
    }

    if (this.isCash && this.leaveAfterHand) {
      this.render();
      setTimeout(() => {
        if (!this.destroyed) this.concludeCashSession();
      }, 650);
      return;
    }

    if (this.isCash && this.checkCashBusts()) {
      this.persistSession();
      this.render();
      return;
    }

    this.persistSession();
    this.render();
  }

  concludeTournament(outcome) {
    if (this.sessionEnded) return;
    this.clearAITimer();
    this.sessionEnded = true;
    clearActiveSession();
    const state = this.getState();

    const rec = recordEventResult(state, {
      event: this.event,
      totalBuyIn: this.totalBuyInCents,
      cashOut: outcome.payout,
      bountiesWon: outcome.bountiesWon || 0,
      knockouts: outcome.knockouts || 0,
      feltedOpponentIds: outcome.feltedOpponentIds || [],
      handsPlayed: this.sessionHands,
      bestPlace: outcome.bestPlace,
      totalEntrants: this.tm.totalEntrants,
      swept: outcome.swept,
    });
    saveCareerState(state);

    const title = outcome.swept
      ? `🏆 CONSPIRACY SWEEP — ${escapeHTML(this.event.name)}!`
      : outcome.teamWon
        ? `🏆 HEIST VICTORY — ${escapeHTML(this.event.name)}!`
        : rec.totalReturned > 0
          ? `Cashed #${outcome.bestPlace} of ${this.tm.totalEntrants}`
          : `Busted Out — #${outcome.bestPlace} of ${this.tm.totalEntrants}`;

    showModal({
      title,
      subtitle: `${escapeHTML(this.event.venue)} • ${FORMAT_META[this.event.format].label}`,
      gold: rec.totalReturned > 0,
      dismissible: false,
      bodyHTML: `
        <div style="display:flex;flex-direction:column;gap:13px;">
          ${
            outcome.swept
              ? `<div class="badge badge-ar" style="padding:6px 10px;justify-content:center;">All rich opponents eliminated! Automatically swept 1st & 2nd Place!</div>`
              : ''
          }
          <div class="event-specs">
            <div class="spec-cell"><span class="spec-k">2-Seat Entry</span><span class="spec-v mono">${formatMoney(this.totalBuyInCents)}</span></div>
            <div class="spec-cell"><span class="spec-k">Prizes + Bounties</span><span class="spec-v mono text-gold">${formatMoney(rec.totalReturned)}</span></div>
            <div class="spec-cell"><span class="spec-k">Net Heist P&L</span><span class="spec-v mono ${rec.net >= 0 ? 'text-green' : 'text-red'}">${formatMoney(rec.net, { showSign: true })}</span></div>
          </div>
          ${
            outcome.bountiesWon > 0
              ? `<div style="font-size:12px;color:#fda4af;">Bounties Collected: <strong class="mono">${formatMoney(outcome.bountiesWon)}</strong> (${outcome.knockouts} rich target KO${outcome.knockouts === 1 ? '' : 's'})</div>`
              : ''
          }
          <div style="display:flex;justify-content:space-between;font-size:13px;padding:10px 12px;border-radius:8px;background:rgba(255,255,255,0.04);">
            <span class="text-muted">Combined Bankroll</span>
            <strong class="mono text-gold">${formatMoney(state.bankroll)}</strong>
          </div>
          ${
            rec.justCompletedHeist
              ? `<div class="badge badge-gold" style="padding:8px 12px;justify-content:center;font-size:12px;">★ MISSION ACCOMPLISHED: YOU HIT $1,000,000 FROM THE RICH! ★</div>`
              : ''
          }
        </div>
      `,
      footerHTML: `
        <button class="btn" id="btn-end-export">Export Save</button>
        <button class="btn btn-gold" id="btn-back-hq">Return to Heist HQ</button>
      `,
      onMount: () => {
        document.getElementById('btn-end-export')?.addEventListener('click', () => {
          downloadSaveFile(state, null);
        });
        document.getElementById('btn-back-hq')?.addEventListener('click', () => {
          closeModal();
          this.exitToDashboard();
        });
      },
    });
  }

  concludeCashSession() {
    if (this.sessionEnded) return;
    this.clearAITimer();
    this.sessionEnded = true;
    clearActiveSession();
    const state = this.getState();
    const p1 = this.table.getPlayer('p1');
    const p2 = this.table.getPlayer('p2');
    const cashOut = (p1 ? p1.stack : 0) + (p2 ? p2.stack : 0);

    const rec = recordEventResult(state, {
      event: this.event,
      totalBuyIn: this.totalBuyInCents,
      cashOut,
      knockouts: this.cashKnockouts,
      feltedOpponentIds: this.cashFeltedOpponentIds,
      handsPlayed: this.sessionHands,
      netBB: this.sessionNetBB,
    });
    saveCareerState(state);

    showModal({
      title: `Cashed Out — ${escapeHTML(this.event.name)}`,
      subtitle: `${this.sessionHands} hands (${this.sessionNetBB >= 0 ? '+' : ''}${this.sessionNetBB.toFixed(1)} BB combined)`,
      gold: rec.net > 0,
      dismissible: false,
      bodyHTML: `
        <div style="display:flex;flex-direction:column;gap:13px;">
          <div class="event-specs">
            <div class="spec-cell"><span class="spec-k">Total Buy-In</span><span class="spec-v mono">${formatMoney(this.totalBuyInCents)}</span></div>
            <div class="spec-cell"><span class="spec-k">Both Stacks Out</span><span class="spec-v mono text-gold">${formatMoney(cashOut)}</span></div>
            <div class="spec-cell"><span class="spec-k">Session P&L</span><span class="spec-v mono ${rec.net >= 0 ? 'text-green' : 'text-red'}">${formatMoney(rec.net, { showSign: true })}</span></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:13px;padding:10px 12px;border-radius:8px;background:rgba(255,255,255,0.04);">
            <span class="text-muted">Combined Bankroll</span>
            <strong class="mono text-gold">${formatMoney(state.bankroll)}</strong>
          </div>
          ${
            rec.justCompletedHeist
              ? `<div class="badge badge-gold" style="padding:8px 12px;justify-content:center;font-size:12px;">★ MISSION ACCOMPLISHED: YOU HIT $1,000,000 FROM THE RICH! ★</div>`
              : ''
          }
        </div>
      `,
      footerHTML: `
        <button class="btn" id="btn-end-export">Export Save</button>
        <button class="btn btn-primary" id="btn-back-hq">Return to Heist HQ</button>
      `,
      onMount: () => {
        document.getElementById('btn-end-export')?.addEventListener('click', () => {
          downloadSaveFile(state, null);
        });
        document.getElementById('btn-back-hq')?.addEventListener('click', () => {
          closeModal();
          this.exitToDashboard();
        });
      },
    });
  }

  openCashTopUpModal() {
    const state = this.getState();
    const p1 = this.table.getPlayer('p1');
    const p2 = this.table.getPlayer('p2');
    const need1 = p1 ? Math.max(0, this.event.maxBuyIn - p1.stack) : 0;
    const need2 = p2 ? Math.max(0, this.event.maxBuyIn - p2.stack) : 0;

    if (need1 < this.chipUnit && need2 < this.chipUnit) {
      showToast('Both conspirator seats are already at table max!', 'info');
      return;
    }
    if (state.bankroll < this.chipUnit) {
      showToast('Insufficient combined bankroll to top up.', 'info');
      return;
    }

    const add1Max = Math.min(need1, state.bankroll);
    const add2Max = Math.min(need2, Math.max(0, state.bankroll - add1Max));

    showModal({
      title: 'Top Up Conspirator Stacks',
      subtitle: `Combined Bankroll: ${formatMoney(state.bankroll)} · Table Max: ${formatMoney(this.event.maxBuyIn)}/seat`,
      bodyHTML: `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div style="padding:10px;border-radius:8px;background:rgba(255,255,255,0.03);display:flex;justify-content:space-between;align-items:center;">
            <span><strong>${escapeHTML(p1?.name || 'Seat 1')}</strong> (${formatMoney(p1?.stack || 0)})</span>
            <span class="mono text-gold">+${formatMoney(add1Max)}</span>
          </div>
          <div style="padding:10px;border-radius:8px;background:rgba(34,211,238,0.06);display:flex;justify-content:space-between;align-items:center;">
            <span><strong>${escapeHTML(p2?.name || 'Seat 3')}</strong> (${formatMoney(p2?.stack || 0)})</span>
            <span class="mono text-cyan">+${formatMoney(add2Max)}</span>
          </div>
          <div class="text-muted" style="font-size:12px;">
            Total deducted from combined bankroll: <strong class="mono text-gold">${formatMoney(add1Max + add2Max)}</strong>
          </div>
        </div>
      `,
      footerHTML: `
        <button class="btn" id="cancel-topup">Cancel</button>
        <button class="btn btn-primary" id="confirm-topup">Top Up Both Seats</button>
      `,
      onMount: () => {
        document.getElementById('cancel-topup')?.addEventListener('click', closeModal);
        document.getElementById('confirm-topup')?.addEventListener('click', () => {
          const total = add1Max + add2Max;
          if (total <= 0 || state.bankroll < total) return;
          state.bankroll -= total;
          if (p1) p1.stack += add1Max;
          if (p2) p2.stack += add2Max;
          this.totalBuyInCents += total;
          saveCareerState(state);
          this.persistSession();
          closeModal();
          showToast(`Topped up conspirator stacks (+${formatMoney(total)}).`, 'success');
          this.render();
        });
      },
    });
  }

  openCashRebuyOrLeaveModal({ p1Out, p2Out }) {
    const state = this.getState();
    const p1 = this.table.getPlayer('p1');
    const p2 = this.table.getPlayer('p2');
    const seatsNeeded = (p1Out ? 1 : 0) + (p2Out ? 1 : 0);
    const minRebuyTotal = this.event.minBuyIn * seatsNeeded;
    const canRebuy = state.bankroll >= minRebuyTotal;
    const perSeatDefault = Math.min(
      this.event.defaultBuyIn,
      Math.floor(state.bankroll / seatsNeeded / this.chipUnit) * this.chipUnit
    );
    const bustedNames = [p1Out ? p1?.name || 'Seat 1' : null, p2Out ? p2?.name || 'Seat 3' : null]
      .filter(Boolean)
      .join(' & ');

    showModal({
      title: `${escapeHTML(bustedNames)} Stacked Off!`,
      subtitle: `Combined Bankroll Remaining: ${formatMoney(state.bankroll)}`,
      dismissible: false,
      bodyHTML: canRebuy
        ? `<p class="text-muted" style="margin:0;">Rebuy <strong>${escapeHTML(bustedNames)}</strong> for <strong>${formatMoney(perSeatDefault)}</strong>${seatsNeeded === 2 ? ' each' : ''} (${formatMoney(perSeatDefault * seatsNeeded)} total) from your shared bankroll, or cash out and leave the table.</p>`
        : `<p class="text-muted" style="margin:0;">Combined bankroll (${formatMoney(state.bankroll)}) is below the ${formatMoney(minRebuyTotal)} minimum rebuy. Cash out to return to HQ.</p>`,
      footerHTML: `
        <button class="btn" id="btn-leave-busted">Cash Out & Leave</button>
        ${canRebuy ? `<button class="btn btn-primary" id="btn-confirm-rebuy">Rebuy (${formatMoney(perSeatDefault * seatsNeeded)})</button>` : ''}
      `,
      onMount: () => {
        document.getElementById('btn-leave-busted')?.addEventListener('click', () => {
          closeModal();
          this.concludeCashSession();
        });
        document.getElementById('btn-confirm-rebuy')?.addEventListener('click', () => {
          const total = perSeatDefault * seatsNeeded;
          if (state.bankroll < total) return;
          state.bankroll -= total;
          if (p1Out && p1) p1.stack = perSeatDefault;
          if (p2Out && p2) p2.stack = perSeatDefault;
          this.totalBuyInCents += total;
          saveCareerState(state);
          closeModal();
          showToast(`Rebought ${bustedNames} for ${formatMoney(total)}.`, 'info');
          this.startNextHand();
        });
      },
    });
  }

  openTargetDossierModal(player) {
    const read = this.hud.getPlayerRead(player.id);
    const arch = ARCHETYPES[player.archetypeId];
    const showHint = this.getState().settings.showArchetypeHints || read.hands >= 12;
    const isBB = this.getState().settings.showBB;

    const traitsHTML = (player.traits || [])
      .map((tid) => {
        const t = getTraitFull(tid);
        return `
          <div style="padding:7px 9px;border-radius:7px;background:rgba(244,63,94,0.08);border:1px solid rgba(244,63,94,0.25);">
            <strong style="font-size:12px;color:#fda4af;">${escapeHTML(t.label)}</strong>
            <div class="text-muted" style="font-size:11.5px;">${escapeHTML(t.description)}</div>
          </div>`;
      })
      .join('');

    showModal({
      title: escapeHTML(player.name),
      subtitle: `${escapeHTML(player.title)} · Net Worth ${escapeHTML(player.netWorthLabel)} · Stack ${formatTableAmount(player.stack, { isCash: this.isCash, showBB: isBB, bigBlind: this.table.bigBlind })}`,
      bodyHTML: `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div style="display:flex;gap:14px;align-items:center;">
            <img src="${escapeHTML(player.avatarUrl)}" alt="${escapeHTML(player.name)}" style="width:92px;height:92px;border-radius:50%;object-fit:cover;border:2px solid var(--gold);flex-shrink:0;" />
            <div style="display:flex;flex-direction:column;gap:6px;">
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                <span class="badge badge-gold">${escapeHTML(player.netWorthLabel)}</span>
                <span class="intensity-pill intensity-${player.banterIntensity}">Banter: ${escapeHTML(player.banterIntensity)}</span>
                ${this.isBounty && player.bountyAmount ? `<span class="badge badge-bounty">Bounty ${formatMoney(player.bountyAmount)}</span>` : ''}
              </div>
              <p style="margin:0;font-size:13px;color:#e2e8f0;line-height:1.42;">${escapeHTML(player.bio)}</p>
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:6px;">
            <div class="text-muted" style="font-size:10.5px;text-transform:uppercase;letter-spacing:0.06em;">Obnoxious Traits</div>
            ${traitsHTML}
          </div>

          <div class="event-specs" style="grid-template-columns:repeat(4,minmax(0,1fr));">
            <div class="spec-cell"><span class="spec-k">Hands</span><span class="spec-v mono">${read.hands}</span></div>
            <div class="spec-cell"><span class="spec-k">VPIP</span><span class="spec-v mono">${read.hands ? `${read.vpip}%` : '—'}</span></div>
            <div class="spec-cell"><span class="spec-k">PFR</span><span class="spec-v mono">${read.hands ? `${read.pfr}%` : '—'}</span></div>
            <div class="spec-cell"><span class="spec-k">Agg (AF)</span><span class="spec-v mono">${read.hands ? read.af : '—'}</span></div>
          </div>

          ${
            arch && showHint
              ? `
            <div class="read-card" style="border-color:${arch.color}55;">
              <strong style="color:${arch.color};font-size:13px;">Poker Style: ${escapeHTML(arch.name)} (${escapeHTML(arch.category)})</strong>
              <div style="font-size:12px;color:#cbd5e1;">${escapeHTML(arch.description)}</div>
              <div style="font-size:12px;color:var(--gold);">Team Exploit: ${escapeHTML(arch.exploitTip)}</div>
            </div>`
              : `<div class="text-muted" style="font-size:11.5px;">Observed Read: <strong style="color:${read.readColor}">${escapeHTML(read.readLabel)}</strong> · Play ${Math.max(1, 12 - read.hands)} more hands (or toggle Hints) to reveal poker archetype.</div>`
          }
        </div>
      `,
      footerHTML: `<button class="btn btn-primary" id="close-dossier">Close Dossier</button>`,
      onMount: () => {
        document.getElementById('close-dossier')?.addEventListener('click', closeModal);
      },
    });
  }

  initDefaultRaiseInput() {
    const legal = this.getControllableLegalActions();
    if (!legal || (!legal.canBet && !legal.canRaise)) {
      this.pendingRaiseValue = null;
      return;
    }
    const defaultTarget =
      legal.street === 'preflop' && legal.currentBet === this.table.bigBlind
        ? Math.min(
            legal.maxRaiseTo,
            Math.max(
              legal.minRaiseTo,
              Math.round((this.table.bigBlind * 2.5) / this.chipUnit) * this.chipUnit
            )
          )
        : legal.minRaiseTo;
    this.pendingRaiseValue = Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, defaultTarget));
  }

  fmt(amount) {
    const st = this.getState();
    return formatTableAmount(amount, {
      isCash: this.isCash,
      showBB: st.settings.showBB,
      bigBlind: this.table.bigBlind,
    });
  }

  fmtRaw(amount) {
    return this.isCash ? formatMoney(amount) : Math.round(amount).toLocaleString('en-US');
  }

  render() {
    if (this.destroyed) return;
    const activeEl = document.activeElement;
    const restoreCoachFocus =
      activeEl && activeEl.id === 'coach-input'
        ? {
            start: activeEl.selectionStart ?? this.coachDraft.length,
            end: activeEl.selectionEnd ?? this.coachDraft.length,
          }
        : null;

    const state = this.getState();
    const snap = this.table.getSnapshot();
    const legal = this.getControllableLegalActions();
    const tInfo = this.tm ? this.tm.getTelemetry(this.table) : null;
    const coop = this.getCoopClient();
    const now = Date.now();

    document.body.classList.toggle('four-color-deck', Boolean(state.settings.fourColorDeck));

    const p1 = this.table.getPlayer('p1');
    const p2 = this.table.getPlayer('p2');
    const combinedTableStack = (p1 ? p1.stack : 0) + (p2 ? p2.stack : 0);

    // Telemetry header pills
    let telemetryHTML = '';
    if (tInfo) {
      const b = tInfo.blinds;
      telemetryHTML = `
        <span class="tele-pill">
          Lvl <strong>${b.level}</strong> · <span class="mono">${b.sb}/${b.bb}${b.ante ? ` (${b.ante})` : ''}</span>
          <span class="text-muted">· ${b.handsUntilNext}h</span>
        </span>
        <span class="tele-pill">
          Rich Left <strong class="mono text-red">${tInfo.richRemaining}</strong> · Total <span class="mono">${tInfo.remaining}/${tInfo.totalEntrants}</span>
        </span>
        ${
          tInfo.isBounty
            ? `<span class="tele-pill tele-bounty">Bounties <strong class="mono">${formatMoney(tInfo.teamBountiesWon)}</strong></span>`
            : ''
        }
        ${
          tInfo.isFinalTable && tInfo.isMTT
            ? `<span class="tele-pill tele-ft">★ FINAL TABLE</span>`
            : tInfo.inTheMoney
              ? `<span class="tele-pill tele-itm">IN THE MONEY</span>`
              : `<span class="tele-pill">Pays Top <strong>${tInfo.paidPlaces}</strong></span>`
        }
      `;
    } else {
      const sessionNet = combinedTableStack - this.totalBuyInCents;
      telemetryHTML = `
        <span class="tele-pill">
          Stakes <strong class="mono">${formatMoney(this.event.smallBlind)}/${formatMoney(this.event.bigBlind)}</strong>
        </span>
        <span class="tele-pill">
          Session <strong class="mono ${sessionNet >= 0 ? 'text-green' : 'text-red'}">${formatMoney(sessionNet, { showSign: true })}</strong>
        </span>
        <span class="tele-pill">
          Bankroll <strong class="mono text-gold">${formatMoney(state.bankroll)}</strong>
        </span>
      `;
    }

    if (coop && coop.isActive) {
      telemetryHTML += `<span class="tele-pill tele-ar">CO-OP · ${escapeHTML(coop.roomCode)}</span>`;
    }

    // Central Pots
    const potsToDisplay =
      snap.livePots && snap.livePots.length > 0
        ? snap.livePots
        : snap.totalPot > 0
          ? [{ name: 'Pot', amount: snap.totalPot }]
          : [];
    const potsHTML = potsToDisplay
      .map(
        (p) => `
        <div class="pot-pill">
          <span class="pot-chip-icon"></span>
          <span>${potsToDisplay.length > 1 ? `${escapeHTML(p.name)}: ` : 'Pot '}</span>
          <span class="mono">${this.fmt(p.amount)}</span>
        </div>`
      )
      .join('');

    const winSet = new Set(snap.handSummary?.winningCards || []);
    const isShowdown = Boolean(snap.handSummary?.showdown);

    const boardSlots = [];
    for (let i = 0; i < 5; i++) {
      const card = snap.board[i];
      if (card) {
        boardSlots.push(
          renderCardHTML(card, {
            size: 'md',
            winning: isShowdown && winSet.has(card),
            dimmed: isShowdown && winSet.size > 0 && !winSet.has(card),
          })
        );
      } else {
        boardSlots.push('<div class="board-placeholder"></div>');
      }
    }

    let bannerHTML = '';
    if (!snap.inHand && snap.handSummary) {
      const msgs = [];
      for (const pb of snap.handSummary.potBreakdowns) {
        for (const w of pb.winners) {
          const wp = this.table.getPlayer(w.id);
          const name = wp ? wp.name : w.id;
          msgs.push(
            `${name} ${name === 'You' ? 'win' : 'wins'} ${this.fmtRaw(w.amount)}${snap.handSummary.showdown ? ` (${w.handLabel})` : ''}`
          );
        }
      }
      if (msgs.length) {
        bannerHTML = `<div class="hand-banner">${escapeHTML(msgs.join(' • '))}</div>`;
      }
    }

    // 5 Seat Pods + Bet Chips (rotated cleanly so local player anchors bottom-center)
    const seatsHTML = [];
    const betChipsHTML = [];
    for (let i = 0; i < 5; i++) {
      const p = snap.seats[i];
      if (!p) continue;

      const visualSlot = (i - this.myLogicalSeat + 5) % 5;
      const geo = VISUAL_SLOTS_5[visualSlot];

      const isSelf = p.id === this.myPlayerId;
      const isPartnerSeat = p.id === this.partnerPlayerId;
      const isRich = p.team === 'rich';
      const isActive = snap.inHand && snap.actionSeat === i;
      const isWinner = !snap.inHand && snap.handSummary?.winnerIds.includes(p.id);
      const isRevealed = Boolean(snap.handSummary?.revealedCards?.[p.id]);
      const showFace = p.team === 'conspiracy' || isRevealed;

      const cardSize = isSelf ? 'lg' : isPartnerSeat ? 'md' : 'sm';
      const cardsInner = p.holeCards
        .map((c) =>
          renderCardHTML(c, {
            size: cardSize,
            faceDown: !showFace,
            arShared: isPartnerSeat && showFace,
            winning: isShowdown && showFace && winSet.has(c),
            dimmed: isShowdown && showFace && winSet.size > 0 && !winSet.has(c),
          })
        )
        .join('');

      const cardsWrapHTML =
        isPartnerSeat && p.holeCards.length > 0
          ? `<div class="ar-cards-frame"><span class="ar-frame-tag">AR GLASSES</span>${cardsInner}</div>`
          : `<div class="seat-cards-row">${cardsInner}</div>`;

      const roles = [];
      if (snap.dealerSeat === i) roles.push('<span class="seat-role-chip role-btn">BTN</span>');
      if (snap.sbSeat === i && snap.dealerSeat !== i) roles.push('<span class="seat-role-chip role-sb">SB</span>');
      if (snap.bbSeat === i) roles.push('<span class="seat-role-chip role-bb">BB</span>');

      let subTagHTML = '';
      if (isSelf) {
        subTagHTML = `<span class="seat-hud-pill text-gold">${this.isCoopPartner ? 'Partner Seat' : 'Your Seat'}</span>`;
      } else if (isPartnerSeat) {
        subTagHTML = `<span class="seat-hud-pill text-cyan">AR Partner</span>`;
      } else {
        const read = this.hud.getPlayerRead(p.id);
        const arch = ARCHETYPES[p.archetypeId];
        if (this.isBounty && p.bountyAmount) {
          subTagHTML = `<span class="seat-bounty-tag">KO ${formatMoney(p.bountyAmount, { compact: true })}</span>`;
        } else if (state.settings.showArchetypeHints && arch) {
          subTagHTML = `<span class="seat-hud-pill" style="color:${arch.color};">${escapeHTML(arch.shortTag)} · ${escapeHTML(p.netWorthLabel)}</span>`;
        } else {
          subTagHTML = `<span class="seat-hud-pill">${escapeHTML(p.netWorthLabel)}${read.hands ? ` · ${read.vpip}/${read.pfr}` : ''}</span>`;
        }
      }

      let actionBadgeHTML = '';
      if (p.lastAction) {
        const la = p.lastAction;
        const label =
          la.type === 'fold'
            ? 'Fold'
            : la.type === 'check'
              ? 'Check'
              : la.type === 'allin'
                ? 'ALL-IN'
                : la.type === 'sb'
                  ? 'SB'
                  : la.type === 'bb'
                    ? 'BB'
                    : `${la.type === 'bet' ? 'Bet' : la.type === 'raise' ? 'Raise' : 'Call'} ${this.fmt(la.totalBet || la.amount)}`;
        actionBadgeHTML = `<span class="seat-action-badge act-${la.type}">${escapeHTML(label)}</span>`;
      }

      const bubbleObj = this.activeBubbles.get(p.id);
      const bubbleAlignClass =
        visualSlot === 1 || visualSlot === 2
          ? 'bubble-left-anchor'
          : visualSlot === 3 || visualSlot === 4
            ? 'bubble-right-anchor'
            : '';
      const bubbleHTML =
        bubbleObj && bubbleObj.expiresAt > now
          ? `<div class="seat-banter-bubble ${geo.isTop ? 'bubble-below' : ''} ${bubbleAlignClass}">“${escapeHTML(bubbleObj.text)}”</div>`
          : '';

      const showdownEval = snap.handSummary?.revealedCards?.[p.id]?.evaluation;
      const showdownLabelHTML = showdownEval
        ? `<div class="seat-showdown-label">${escapeHTML(showdownEval.shortLabel)}</div>`
        : '';

      const avatarHTML = isRich
        ? `<img class="seat-avatar-img" src="${escapeHTML(p.avatarUrl)}" alt="${escapeHTML(p.name)}" />`
        : `<div class="seat-avatar-badge">${escapeHTML(p.name.slice(0, 2).toUpperCase())}</div>`;

      const podClasses = [
        'seat-pod',
        isSelf ? 'seat-self' : '',
        isPartnerSeat ? 'seat-partner' : '',
        p.folded ? 'seat-folded' : '',
        isActive ? 'seat-active' : '',
        isWinner ? 'seat-winner' : '',
      ]
        .filter(Boolean)
        .join(' ');

      seatsHTML.push(`
        <div class="${podClasses}" data-vslot="${visualSlot}" style="left:${geo.x}%;top:${geo.y}%;">
          ${bubbleHTML}
          ${cardsWrapHTML}
          <div class="seat-plate" data-dossier-id="${isRich ? p.id : ''}" title="${isRich ? 'Click to view Target Dossier & HUD' : ''}">
            ${actionBadgeHTML}
            ${avatarHTML}
            <div class="seat-meta">
              <div class="seat-head-row">
                <span class="seat-name">${escapeHTML(p.name)}</span>
                <span class="seat-stack mono">${this.fmt(p.stack)}</span>
              </div>
              <div class="seat-sub-row">
                ${subTagHTML}
                <div style="display:flex;gap:3px;">${roles.join('')}</div>
              </div>
              ${showdownLabelHTML}
            </div>
          </div>
        </div>
      `);

      if (p.streetBet > 0 && snap.inHand) {
        betChipsHTML.push(`
          <div class="seat-bet-chip mono" style="left:${geo.betX}%;top:${geo.betY}%;">
            <span class="pot-chip-icon" style="width:10px;height:10px;"></span>
            ${this.fmt(p.streetBet)}
          </div>
        `);
      }
    }

    const llmActive = isBanterEnabled(this.llmSettings);

    this.rootEl.innerHTML = `
      <div class="table-shell felt-${this.event.feltTheme || 'emerald'}">
        <header class="table-topbar">
          <div class="table-event-info">
            <span class="badge badge-${this.event.format}">${FORMAT_META[this.event.format].shortLabel}</span>
            <span class="table-event-name">${escapeHTML(this.event.name)}</span>
            <div class="table-telemetry-pills">${telemetryHTML}</div>
          </div>

          <div class="table-controls-right">
            <button class="btn btn-sm btn-toggle ${state.settings.showBB ? 'active' : ''}" id="tog-bb" title="Show stacks in Big Blinds">BB</button>
            <button class="btn btn-sm btn-toggle ${state.settings.fourColorDeck ? 'active' : ''}" id="tog-4color" title="4-Color Deck">4-Clr</button>
            <button class="btn btn-sm btn-toggle ${state.settings.showArchetypeHints ? 'active' : ''}" id="tog-hints" title="Show poker style hints">Hints</button>
            ${
              !this.isCoopPartner
                ? `<button class="btn btn-sm" id="tog-speed" title="Cycle AI speed">Speed: ${state.settings.speed.toUpperCase()}</button>`
                : ''
            }
            <button class="btn btn-sm btn-toggle ${state.settings.soundEnabled ? 'active' : ''}" id="tog-sfx">${state.settings.soundEnabled ? 'SFX' : 'Muted'}</button>
            <button class="btn btn-sm btn-toggle ${!this.drawerCollapsed ? 'active' : ''}" id="tog-drawer">
              Panel${this.unreadChatCount > 0 ? ` (${this.unreadChatCount})` : ''}
            </button>
            <button class="btn btn-sm" id="btn-table-export" title="Export full game state JSON at any time">Export</button>
            ${
              this.isCoopPartner
                ? `<button class="btn btn-sm btn-ghost" id="btn-partner-hq">Lobby</button>`
                : this.isCash
                  ? `
                    <button class="btn btn-sm" id="btn-cash-topup" ${snap.inHand ? 'disabled title="Wait until hand ends"' : ''}>Top Up</button>
                    <button class="btn btn-sm ${this.leaveAfterHand ? 'btn-gold' : 'btn-danger'}" id="btn-cash-leave">
                      ${snap.inHand ? (this.leaveAfterHand ? 'Leaving Next' : 'Leave After Hand') : 'Cash Out'}
                    </button>`
                  : `<button class="btn btn-sm btn-ghost" id="btn-tourney-forfeit">Forfeit</button>`
            }
          </div>
        </header>

        <div class="table-body">
          <div class="table-arena-col">
            <div class="table-stage">
              <div class="poker-felt-wrapper">
                <div class="poker-table-oval">
                  <div class="poker-table-felt">
                    <div class="felt-watermark">${escapeHTML(this.event.venue)} · 5-Max NLHE</div>
                    <div class="pot-cluster">${potsHTML}</div>
                    <div class="board-row">${boardSlots.join('')}</div>
                    ${bannerHTML}
                  </div>
                </div>
                ${betChipsHTML.join('')}
                ${seatsHTML.join('')}
              </div>
            </div>

            ${this.renderARIntelStrip(snap, p1, p2, combinedTableStack)}
            ${this.renderActionConsole(snap, legal)}
          </div>

          <aside class="table-drawer ${this.drawerCollapsed ? 'collapsed' : ''} ${this.drawerTab === 'coach' ? 'drawer-coach' : ''}">
            <div class="drawer-tabs">
              <button class="drawer-tab ${this.drawerTab === 'chat' ? 'active' : ''}" data-dtab="chat">
                Chat${llmActive ? (this.unreadChatCount ? ` (${this.unreadChatCount})` : ' ●') : ''}
              </button>
              <button class="drawer-tab ${this.drawerTab === 'coach' ? 'active' : ''}" data-dtab="coach">Coach</button>
              <button class="drawer-tab ${this.drawerTab === 'dossiers' ? 'active' : ''}" data-dtab="dossiers">Dossiers</button>
              <button class="drawer-tab ${this.drawerTab === 'log' ? 'active' : ''}" data-dtab="log">Log</button>
              <button class="drawer-tab ${this.drawerTab === 'info' ? 'active' : ''}" data-dtab="info">${this.isTournament ? 'Payouts' : 'Table'}</button>
            </div>
            <div class="drawer-content ${this.drawerTab === 'coach' ? 'drawer-content-coach' : ''}" id="drawer-scroll-body">
              ${this.renderDrawerContent(snap, tInfo)}
            </div>
          </aside>
        </div>
      </div>
    `;

    this.bindTableEvents(legal);
    const scrollEl = document.getElementById('drawer-scroll-body');
    if (scrollEl && (this.drawerTab === 'log' || this.drawerTab === 'chat')) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
    const coachScroll = document.getElementById('coach-messages');
    if (coachScroll && this.drawerTab === 'coach') {
      coachScroll.scrollTop = coachScroll.scrollHeight;
    }
    if (restoreCoachFocus) {
      const inputEl = document.getElementById('coach-input');
      if (inputEl) {
        inputEl.focus();
        inputEl.setSelectionRange(restoreCoachFocus.start, restoreCoachFocus.end);
      }
    }
  }

  renderARIntelStrip(snap, p1, p2, combinedTableStack) {
    const renderHandSummary = (player, isPartnerDisplay) => {
      if (!player) {
        return `<span class="ar-hand-chip text-muted">Eliminated</span>`;
      }
      const cardsText = player.holeCards.length ? formatCards(player.holeCards) : '—';
      const evalText =
        player.holeCards.length === 2 && !player.folded
          ? describeConspiratorHand(player.holeCards, snap.board)
          : player.folded
            ? 'Folded'
            : '';
      const isActing = snap.inHand && snap.seats[snap.actionSeat]?.id === player.id;
      return `
        <span class="ar-hand-chip ${isPartnerDisplay ? 'is-partner' : ''} ${isActing ? 'is-acting' : ''}">
          <strong>${escapeHTML(player.name)}:</strong>
          <span class="mono">${escapeHTML(cardsText)}</span>
          ${evalText ? `<span class="text-muted">· ${escapeHTML(evalText)}</span>` : ''}
        </span>
      `;
    };

    const selfPlayer = this.isCoopPartner ? p2 : p1;
    const partnerPlayer = this.isCoopPartner ? p1 : p2;

    return `
      <div class="ar-intel-strip">
        <div class="ar-intel-group">
          <span class="badge badge-ar">AR GLASSES LINK</span>
          ${renderHandSummary(selfPlayer, false)}
          ${renderHandSummary(partnerPlayer, true)}
        </div>
        <div class="mono text-gold" style="font-size:11.5px;font-weight:700;">
          Team Stack: ${this.fmt(combinedTableStack)}
        </div>
      </div>
    `;
  }

  renderActionConsole(snap, legal) {
    if (!snap.inHand) {
      return `
        <div class="action-console">
          <div class="console-status-row">
            <span class="text-muted">Hand #${snap.handNumber} complete</span>
            <span class="text-muted">Press <kbd>Space</kbd> for next hand</span>
          </div>
          <div class="console-controls" style="justify-content:center;">
            <button class="btn btn-gold btn-lg" id="btn-next-hand" ${this.sessionEnded ? 'disabled' : ''}>
              Deal Next Hand <span class="kbd-hint">Space</span>
            </button>
          </div>
        </div>
      `;
    }

    if (!legal) {
      const actingPlayer = snap.seats[snap.actionSeat];
      const waitingPartner = actingPlayer && actingPlayer.team === 'conspiracy';
      return `
        <div class="action-console">
          <div class="console-status-row">
            <span class="acting-turn-badge ${waitingPartner ? 'is-partner-turn' : ''}">
              ${
                actingPlayer
                  ? waitingPartner
                    ? `Waiting for ${escapeHTML(actingPlayer.name)} (Partner) to act…`
                    : `${escapeHTML(actingPlayer.name)} is thinking…`
                  : 'Dealing…'
              }
            </span>
            <span class="text-muted" style="font-size:11.5px;">
              ${waitingPartner ? 'Talk it over on voice chat!' : 'Watch their sizing & HUD reads'}
            </span>
          </div>
          <div class="console-controls" style="opacity:0.42;pointer-events:none;">
            <div class="action-btn-group">
              <button class="btn btn-act btn-fold" disabled>Fold</button>
              <button class="btn btn-act btn-call" disabled>Check / Call</button>
              <button class="btn btn-act btn-raise" disabled>Bet / Raise</button>
            </div>
          </div>
        </div>
      `;
    }

    const actingPlayer = snap.seats[legal.seatIndex];
    const isActingAsPartnerInSolo = !this.isCoopPartner && !this.isCoopHost && actingPlayer.id === 'p2';
    const handDesc =
      actingPlayer.holeCards.length === 2
        ? describeConspiratorHand(actingPlayer.holeCards, snap.board)
        : '';

    const potOddsPct =
      legal.callAmount > 0
        ? ((legal.callAmount / (legal.pot + legal.callAmount)) * 100).toFixed(1)
        : null;

    const canRaiseOrBet = legal.canBet || legal.canRaise;
    const raiseVal =
      this.pendingRaiseValue !== null
        ? Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, this.pendingRaiseValue))
        : legal.minRaiseTo;

    const presets = [];
    if (canRaiseOrBet) {
      if (legal.street === 'preflop' && legal.currentBet <= this.table.bigBlind) {
        presets.push(
          { label: 'Min', val: legal.minRaiseTo },
          { label: '2.5x', val: Math.round((this.table.bigBlind * 2.5) / this.chipUnit) * this.chipUnit },
          { label: '3x', val: Math.round((this.table.bigBlind * 3) / this.chipUnit) * this.chipUnit },
          { label: '4x', val: Math.round((this.table.bigBlind * 4) / this.chipUnit) * this.chipUnit },
          { label: 'Pot', val: legal.pot + legal.toCall + legal.playerStreetBet }
        );
      } else {
        const potRaiseBase = legal.pot + legal.toCall;
        presets.push(
          { label: 'Min', val: legal.minRaiseTo },
          { label: '33%', val: legal.currentBet + Math.round((potRaiseBase * 0.33) / this.chipUnit) * this.chipUnit },
          { label: '50%', val: legal.currentBet + Math.round((potRaiseBase * 0.5) / this.chipUnit) * this.chipUnit },
          { label: '75%', val: legal.currentBet + Math.round((potRaiseBase * 0.75) / this.chipUnit) * this.chipUnit },
          { label: 'Pot', val: legal.currentBet + Math.round(potRaiseBase / this.chipUnit) * this.chipUnit }
        );
      }
    }

    const inputDisplayVal = this.isCash
      ? (raiseVal / 100).toFixed(2).replace(/\.00$/, '')
      : raiseVal;

    return `
      <div class="action-console ${isActingAsPartnerInSolo ? 'acting-partner' : ''}">
        <div class="console-status-row">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="acting-turn-badge ${isActingAsPartnerInSolo ? 'is-partner-turn' : ''}">
              ${isActingAsPartnerInSolo ? `ACTING AS PARTNER: ${escapeHTML(actingPlayer.name)}` : `YOUR TURN: ${escapeHTML(actingPlayer.name)}`}
            </span>
            ${handDesc ? `<span class="mono text-green" style="font-weight:700;">${escapeHTML(formatCards(actingPlayer.holeCards))} · ${escapeHTML(handDesc)}</span>` : ''}
          </div>
          <div class="pot-odds-pill mono">
            ${
              potOddsPct
                ? `Call ${this.fmtRaw(legal.callAmount)} to win ${this.fmtRaw(legal.pot + legal.callAmount)} · Pot Odds <strong>${potOddsPct}%</strong>`
                : `Check or Bet up to ${this.fmtRaw(legal.maxRaiseTo)}`
            }
          </div>
        </div>

        <div class="console-controls">
          <div class="action-btn-group">
            ${
              legal.canFold
                ? `<button class="btn btn-act btn-fold" id="act-fold">Fold <span class="kbd-hint">F</span></button>`
                : ''
            }
            ${
              legal.canCheck
                ? `<button class="btn btn-act btn-call" id="act-check">Check <span class="kbd-hint">C</span></button>`
                : `<button class="btn btn-act btn-call" id="act-call">Call ${this.fmt(legal.callAmount)} <span class="kbd-hint">C</span></button>`
            }
            ${
              canRaiseOrBet
                ? `
                  <button class="btn btn-act btn-raise" id="act-raise">
                    ${legal.canBet ? 'Bet' : 'Raise'} <span id="raise-btn-amt" class="mono">${this.fmt(raiseVal)}</span> <span class="kbd-hint">R</span>
                  </button>
                  <button class="btn btn-act btn-danger" id="act-allin">
                    All-In <span class="mono">${this.fmt(legal.maxRaiseTo)}</span> <span class="kbd-hint">A</span>
                  </button>`
                : ''
            }
          </div>

          ${
            canRaiseOrBet
              ? `
            <div class="sizing-dock">
              <div class="preset-row">
                ${presets
                  .map((pr) => {
                    const clamped = Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, pr.val));
                    return `<button class="btn-preset" data-preset="${clamped}">${pr.label}</button>`;
                  })
                  .join('')}
              </div>
              <input
                type="range"
                class="bet-slider"
                id="bet-slider"
                min="${legal.minRaiseTo}"
                max="${legal.maxRaiseTo}"
                step="${this.chipUnit}"
                value="${raiseVal}"
              />
              <input
                type="number"
                class="bet-number-input"
                id="bet-input"
                step="${this.isCash ? this.chipUnit / 100 : 1}"
                value="${inputDisplayVal}"
                aria-label="Exact bet amount"
              />
            </div>`
              : ''
          }
        </div>
      </div>
    `;
  }

  renderDrawerContent(snap, tInfo) {
    if (this.drawerTab === 'chat') {
      return this.renderChatTab();
    }

    if (this.drawerTab === 'coach') {
      return this.renderCoachTab(snap, tInfo);
    }

    if (this.drawerTab === 'dossiers') {
      const rich = snap.seats.filter((s) => s && s.team === 'rich');
      const showHints = this.getState().settings.showArchetypeHints;
      if (rich.length === 0) {
        return `<div class="text-muted" style="padding:16px;text-align:center;">All rich opponents eliminated!</div>`;
      }
      return rich
        .map((p) => {
          const r = this.hud.getPlayerRead(p.id);
          const arch = ARCHETYPES[p.archetypeId];
          return `
            <div class="read-card" data-dossier-id="${p.id}" style="cursor:pointer;">
              <div style="display:flex;gap:9px;align-items:center;">
                <img src="${escapeHTML(p.avatarUrl)}" alt="${escapeHTML(p.name)}" style="width:42px;height:42px;border-radius:50%;object-fit:cover;border:1.5px solid var(--border-gold);flex-shrink:0;" />
                <div style="min-width:0;flex:1;">
                  <div style="display:flex;justify-content:space-between;gap:6px;">
                    <strong style="font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHTML(p.name)}</strong>
                    <span class="mono text-gold" style="font-size:11.5px;">${escapeHTML(p.netWorthLabel)}</span>
                  </div>
                  <div class="text-muted" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHTML(p.title)}</div>
                </div>
              </div>
              <div style="display:flex;gap:4px;flex-wrap:wrap;">
                ${(p.traits || []).map((tid) => `<span class="trait-pill">${escapeHTML(getTraitLabel(tid))}</span>`).join('')}
              </div>
              <div style="font-size:11.5px;color:#cbd5e1;line-height:1.35;">${escapeHTML(p.bio)}</div>
              <div style="display:flex;justify-content:space-between;font-size:10.5px;padding-top:4px;border-top:1px solid var(--border-subtle);" class="mono text-muted">
                <span>${r.hands}h · VPIP ${r.hands ? `${r.vpip}%` : '—'} · PFR ${r.hands ? `${r.pfr}%` : '—'}</span>
                <span style="color:${showHints && arch ? arch.color : r.readColor};font-weight:700;">
                  ${showHints && arch ? escapeHTML(arch.shortTag) : escapeHTML(r.readLabel)}
                </span>
              </div>
            </div>
          `;
        })
        .join('');
    }

    if (this.drawerTab === 'log') {
      const items = (snap.actionLog || []).map((ev) => {
        const cls =
          ev.kind === 'street' ? 'log-street' : ev.kind === 'win' ? 'log-win' : '';
        return `<div class="log-entry ${cls}">${escapeHTML(ev.text)}</div>`;
      });
      const noticeItems = this.handNotices.map(
        (n) => `<div class="log-entry log-notice">★ ${escapeHTML(n)}</div>`
      );
      return [...items, ...noticeItems].join('') || '<div class="text-muted">Hand starting…</div>';
    }

    // Info / Payouts tab
    if (tInfo) {
      const payoutsHTML = tInfo.payouts
        .map(
          (amt, idx) => `
          <div class="payout-row ${idx < 2 ? 'is-highlight' : ''}">
            <span>#${idx + 1} Place${idx < 2 ? ' (Sweep)' : ''}</span>
            <strong class="mono ${idx === 0 ? 'text-gold' : ''}">${formatMoney(amt)}</strong>
          </div>`
        )
        .join('');

      const leadersHTML = tInfo.topStacks
        .map(
          (s, i) => `
          <div class="payout-row ${s.team === 'conspiracy' ? 'is-highlight' : ''}">
            <span>${i + 1}. ${escapeHTML(s.name)}</span>
            <strong class="mono">${this.fmt(s.stack)}</strong>
          </div>`
        )
        .join('');

      return `
        ${
          tInfo.isBounty
            ? `
          <div class="read-card" style="border-color:rgba(244,63,94,0.4);">
            <strong class="text-red">Live Bounty Pool</strong>
            <div style="font-size:12px;">Per Rich Knockout: <strong class="mono text-gold">${formatMoney(tInfo.bountyPerPlayer)}</strong></div>
            <div style="font-size:12px;">Bounties Pocketed: <strong class="mono text-green">${formatMoney(tInfo.teamBountiesWon)}</strong> (${tInfo.teamKnockouts} KOs)</div>
          </div>`
            : ''
        }
        <div class="text-muted" style="font-size:11px;text-transform:uppercase;">Chip Leaders</div>
        ${leadersHTML}
        <div class="text-muted" style="font-size:11px;text-transform:uppercase;margin-top:6px;">
          Payout Ladder (${formatMoney(tInfo.totalPrizePool)} Pool)
        </div>
        ${payoutsHTML}
      `;
    }

    const p1 = this.table.getPlayer('p1');
    const p2 = this.table.getPlayer('p2');
    return `
      <div class="read-card">
        <strong>${escapeHTML(this.event.name)}</strong>
        <div class="text-muted" style="font-size:12px;">${escapeHTML(this.event.venue)}</div>
        <div style="font-size:12px;">Blinds: <strong class="mono">${formatMoney(this.event.smallBlind)} / ${formatMoney(this.event.bigBlind)}</strong></div>
        <div style="font-size:12px;">Buy-In: <strong class="mono">${formatMoney(this.event.minBuyIn)}–${formatMoney(this.event.maxBuyIn)}</strong> / seat</div>
        <div style="font-size:12px;">Rake: <strong>${this.event.rakePercent > 0 ? `${Math.round(this.event.rakePercent * 100)}% (cap ${formatMoney(this.event.rakeCap)})` : '0%'}</strong></div>
      </div>
      <div class="read-card">
        <div class="text-muted" style="font-size:10.5px;text-transform:uppercase;">Conspiracy Session</div>
        <div style="font-size:12px;">Hands Played: <strong class="mono">${this.sessionHands}</strong></div>
        <div style="font-size:12px;">Total Buy-In: <strong class="mono">${formatMoney(this.totalBuyInCents)}</strong></div>
        <div style="font-size:12px;">Combined Stacks: <strong class="mono text-gold">${formatMoney((p1?.stack || 0) + (p2?.stack || 0))}</strong></div>
        <div style="font-size:12px;">Winrate: <strong class="mono">${this.sessionNetBB >= 0 ? '+' : ''}${this.sessionNetBB.toFixed(1)} BB</strong></div>
      </div>
    `;
  }

  renderChatTab() {
    const enabled = isBanterEnabled(this.llmSettings);

    const toolbarHTML = `
      <div class="chat-toolbar">
        <div style="min-width:0;font-size:11.5px;">
          <span class="status-dot ${enabled ? 'online' : ''}"></span>
          ${
            this.isCoopPartner
              ? 'Synced from Host LLM'
              : enabled
                ? `<span class="mono">${escapeHTML((this.llmSettings.model || '').split('/').pop())}</span>`
                : 'Opponent Chat Disabled'
          }
        </div>
        ${
          !this.isCoopPartner
            ? `<button class="btn btn-sm ${enabled ? '' : 'btn-ar'}" id="btn-chat-llm-setup">⚙ LLM Setup</button>`
            : ''
        }
      </div>
    `;

    if (!enabled && this.chatHistory.length === 0) {
      return `
        ${toolbarHTML}
        <div class="read-card" style="text-align:center;padding:18px 14px;gap:10px;">
          <strong style="font-size:13.5px;">Rich Opponent Banter is Off</strong>
          <div class="text-muted" style="font-size:12px;line-height:1.45;">
            Configure one shared <strong>OpenAI-compatible API</strong> (optional key) or <strong>OpenRouter</strong> (key required) to power both rich opponent banter and the live <strong>AI Coach</strong>.
          </div>
          ${
            !this.isCoopPartner
              ? `<button class="btn btn-ar btn-sm" id="btn-chat-llm-cta" style="align-self:center;">Configure Shared LLM</button>`
              : `<div class="text-muted" style="font-size:11px;">Ask the Host to configure an LLM to broadcast live billionaire banter.</div>`
          }
        </div>
      `;
    }

    const feedHTML =
      this.chatHistory.length === 0
        ? `<div class="text-muted" style="padding:18px;text-align:center;font-size:12px;">Listening for obnoxious rich-people table talk…</div>`
        : this.chatHistory
            .map(
              (m) => `
            <div class="chat-msg-card">
              <img class="chat-msg-avatar" src="${escapeHTML(m.avatarUrl)}" alt="${escapeHTML(m.name)}" />
              <div class="chat-msg-body">
                <div class="chat-msg-head">
                  <span class="chat-msg-name">${escapeHTML(m.name)}</span>
                  <span class="intensity-pill intensity-${m.banterIntensity || 'pointed'}">${escapeHTML(m.banterIntensity || '')}</span>
                </div>
                <div class="chat-msg-text">“${escapeHTML(m.text)}”</div>
                <div class="text-muted" style="font-size:10px;margin-top:3px;">Hand #${m.handNumber || 1} · ${escapeHTML(m.timestamp || '')}</div>
              </div>
            </div>
          `
            )
            .join('');

    const errHTML = this.lastBanterError
      ? `<div style="font-size:11px;color:#fb7185;padding:6px 8px;border-radius:6px;background:rgba(244,63,94,0.12);">Last LLM call failed: ${escapeHTML(this.lastBanterError)}</div>`
      : '';

    return `
      ${toolbarHTML}
      ${errHTML}
      <div class="chat-feed">${feedHTML}</div>
    `;
  }

  getCoachConnectionBadge() {
    if (!isLLMConfigured(this.llmSettings)) {
      return { label: 'Offline Coach', tone: 'offline' };
    }
    return { label: getLLMConnectionLabel(this.llmSettings), tone: 'online' };
  }

  renderCoachMarkdown(text) {
    const escaped = escapeHTML(text || '');
    const lines = escaped.split('\n');
    const htmlParts = [];
    let inList = false;

    const formatInline = (str) =>
      str
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>');

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        if (inList) {
          htmlParts.push('</ul>');
          inList = false;
        }
        continue;
      }
      if (/^#{1,3}\s+/.test(line)) {
        if (inList) {
          htmlParts.push('</ul>');
          inList = false;
        }
        htmlParts.push(`<div class="coach-md-heading">${formatInline(line.replace(/^#{1,3}\s+/, ''))}</div>`);
      } else if (/^[-*•]\s+/.test(line)) {
        if (!inList) {
          htmlParts.push('<ul class="coach-md-list">');
          inList = true;
        }
        htmlParts.push(`<li>${formatInline(line.replace(/^[-*•]\s+/, ''))}</li>`);
      } else {
        if (inList) {
          htmlParts.push('</ul>');
          inList = false;
        }
        htmlParts.push(`<p class="coach-md-p">${formatInline(line)}</p>`);
      }
    }
    if (inList) htmlParts.push('</ul>');
    return htmlParts.join('');
  }

  buildCurrentAnalystContext(snap = null, tInfo = null) {
    const currentSnap = snap || this.table.getSnapshot();
    const currentTInfo = tInfo !== null ? tInfo : this.tm ? this.tm.getTelemetry(this.table) : null;
    const playMode = this.isCoopPartner ? 'coop_partner' : this.isCoopHost ? 'coop_host' : 'solo';

    let actingPlayerId = null;
    let legalActions = null;
    if (currentSnap.inHand && currentSnap.actionSeat >= 0) {
      const actor = currentSnap.seats[currentSnap.actionSeat];
      if (actor && actor.team === 'conspiracy') {
        actingPlayerId = actor.id;
        legalActions = this.table.getLegalActions(actor.id);
      }
    }

    return buildAnalystContext({
      snapshot: currentSnap,
      hud: this.hud,
      event: this.event,
      tournamentInfo: currentTInfo,
      legalActions,
      actingPlayerId,
      myPlayerId: this.myPlayerId,
      playMode,
      isCash: this.isCash,
      showArchetypeHints: Boolean(this.getState().settings.showArchetypeHints),
      formatAmount: (amt) => this.fmt(amt),
      formatMoney,
    });
  }

  renderCoachTab(snap, tInfo) {
    const ctx = this.buildCurrentAnalystContext(snap, tInfo);
    const badge = this.getCoachConnectionBadge();

    const heroCardsStr = ctx.hero?.cards?.length ? ctx.hero.cards.join('') : '—';
    const partnerCardsStr = ctx.partner?.cards?.length ? ctx.partner.cards.join('') : '—';
    const heroSummary = ctx.hero
      ? `${ctx.hero.name} [${ctx.hero.position}] ${heroCardsStr}`
      : 'No seat';
    const partnerSummary = ctx.partner
      ? `${ctx.partner.name} [${ctx.partner.position}${ctx.partner.folded ? ',F' : ''}] ${partnerCardsStr}`
      : 'Partner out';

    const ctxSummary = ctx.inHand
      ? `H#${ctx.handNumber} ${ctx.street.toUpperCase()} · ${heroSummary} · AR ${partnerSummary}`
      : `H#${ctx.handNumber} Done · ${heroSummary} · AR ${partnerSummary}`;

    const quickPrompts = ctx.inHand
      ? [
          {
            label: 'Analyze spot',
            prompt:
              'Analyze this spot for our team and recommend the best play for the acting conspirator (plus any partner coordination).',
          },
          {
            label: 'AR intel',
            prompt:
              'Break down our 4-card AR glasses intel: dead outs, combined blockers, and which conspirator holds the stronger hand.',
          },
          {
            label: 'Team play',
            prompt:
              'How should both conspirator seats coordinate (squeeze, trap, isolate, or stay out of each other’s way) against the rich opponents here?',
          },
          {
            label: 'Pot odds',
            prompt:
              'Break down the pot odds, implied odds, and any bounty or Sweep ICM considerations here.',
          },
        ]
      : [
          {
            label: 'Review hand',
            prompt:
              'Review how both conspirators played this hand and how we could extract more chips from the rich opponents.',
          },
          {
            label: 'AR & position',
            prompt: 'Explain how our AR card intel and seat positions affected this hand.',
          },
        ];

    const messagesHTML =
      this.coachMessages.length === 0
        ? `
          <div class="coach-empty">
            <div class="coach-empty-title">AR Conspiracy Coach</div>
            <p class="text-muted">Sees both conspirators’ AR hole cards (never hidden rich cards), dead outs, team blockers, and Sweep/Bounty math.</p>
            <p class="text-muted" style="font-size:11px;">Uses the <strong>same LLM</strong> as Opponent Chat via <strong>⚙ LLM Setup</strong> (or instant Offline Coach when LLM is off).</p>
          </div>`
        : this.coachMessages
            .map((m) => {
              if (m.role === 'user') {
                return `<div class="coach-msg coach-msg-user">${escapeHTML(m.text)}</div>`;
              }
              if (m.role === 'error') {
                return `<div class="coach-msg coach-msg-error">${escapeHTML(m.text)}</div>`;
              }
              if (m.streaming) {
                const bodyHTML = m.text
                  ? this.renderCoachMarkdown(m.text)
                  : `<span class="coach-msg-loading">${m.isThinking ? 'Thinking…' : 'Coach is analyzing…'}</span>`;
                return `
                  <div class="coach-msg coach-msg-assistant coach-msg-streaming">
                    ${m.meta ? `<div class="coach-msg-meta" id="coach-streaming-meta">${escapeHTML(m.meta)}</div>` : ''}
                    <div id="coach-streaming-body">${bodyHTML}</div>
                  </div>`;
              }
              return `
                <div class="coach-msg coach-msg-assistant">
                  ${m.meta ? `<div class="coach-msg-meta">${escapeHTML(m.meta)}</div>` : ''}
                  ${this.renderCoachMarkdown(m.text)}
                </div>`;
            })
            .join('');

    return `
      <div class="coach-shell">
        <div class="coach-header">
          <span class="coach-status-pill coach-status-${badge.tone}" title="${escapeHTML(badge.label)}">
            <span class="coach-status-dot"></span>
            <span class="coach-status-text">${escapeHTML(badge.label)}</span>
          </span>
          <div class="coach-header-actions">
            <button class="btn btn-sm coach-icon-btn" id="btn-coach-settings" title="Configure shared LLM for Opponent Chat & AI Coach">⚙ LLM Setup</button>
            <button class="btn btn-sm coach-icon-btn" id="btn-coach-clear" title="Clear coach history" ${this.coachMessages.length === 0 || this.coachLoading ? 'disabled' : ''}>Clear</button>
          </div>
        </div>

        <div class="coach-context-strip mono" title="${escapeHTML(ctxSummary)}">${escapeHTML(ctxSummary)}</div>

        <div class="coach-quick-row">
          ${quickPrompts
            .map(
              (qp) =>
                `<button class="coach-chip" data-coach-prompt="${escapeHTML(qp.prompt)}" ${this.coachLoading ? 'disabled' : ''}>${escapeHTML(qp.label)}</button>`
            )
            .join('')}
        </div>

        <div class="coach-messages" id="coach-messages">
          ${messagesHTML}
        </div>

        <div class="coach-composer">
          <textarea
            id="coach-input"
            class="coach-textarea"
            rows="2"
            placeholder="Ask about both hands, blockers, or team lines… (Enter to send)"
            ${this.coachLoading ? 'disabled' : ''}
          >${escapeHTML(this.coachDraft)}</textarea>
          ${
            this.coachLoading
              ? `<button class="btn btn-danger btn-sm coach-send-btn" id="btn-coach-stop">Stop</button>`
              : `<button class="btn btn-gold btn-sm coach-send-btn" id="btn-coach-send">Send</button>`
          }
        </div>
      </div>
    `;
  }

  async sendCoachPrompt(rawText) {
    const text = String(rawText || '').trim();
    if (!text || this.coachLoading) return;

    this.llmSettings = loadLLMSettings();
    const ctx = this.buildCurrentAnalystContext();
    this.coachDraft = '';
    this.coachMessages.push({
      role: 'user',
      text,
      handNumber: ctx.handNumber,
      street: ctx.street,
    });
    this.coachLoading = true;
    this.render();

    if (!isLLMConfigured(this.llmSettings)) {
      const reply = generateOfflineAnalysis(ctx, text);
      this.coachMessages.push({
        role: 'assistant',
        text: reply,
        handNumber: ctx.handNumber,
        street: ctx.street,
        meta: `Offline Coach · Hand #${ctx.handNumber}`,
      });
      this.coachLoading = false;
      this.render();
      return;
    }

    const s = this.llmSettings;
    const streamingMsg = {
      role: 'assistant',
      text: '',
      rawText: '',
      isThinking: false,
      streaming: true,
      handNumber: ctx.handNumber,
      street: ctx.street,
      meta: `${String(s.model || 'AI').split('/').pop()} · Hand #${ctx.handNumber}`,
    };
    this.coachMessages.push(streamingMsg);
    this.coachAbortController = new AbortController();
    this.render();

    const updateStreamingDOM = () => {
      const bodyEl = document.getElementById('coach-streaming-body');
      const metaEl = document.getElementById('coach-streaming-meta');
      if (metaEl && streamingMsg.meta) {
        metaEl.textContent = streamingMsg.meta;
      }
      if (bodyEl) {
        bodyEl.innerHTML = streamingMsg.text
          ? this.renderCoachMarkdown(streamingMsg.text)
          : `<span class="coach-msg-loading">${streamingMsg.isThinking ? 'Thinking…' : 'Coach is analyzing…'}</span>`;
      }
      const scrollEl = document.getElementById('coach-messages');
      if (scrollEl) {
        scrollEl.scrollTop = scrollEl.scrollHeight;
      }
    };

    try {
      const briefing = formatContextBriefing(ctx);
      const recentHistory = this.coachMessages
        .filter((m) => !m.streaming && (m.role === 'user' || m.role === 'assistant') && m.handNumber === ctx.handNumber)
        .slice(-10)
        .map((m) => ({ role: m.role, content: m.text }));

      const apiMessages = [
        {
          role: 'system',
          content: `${CONSPIRACY_COACH_SYSTEM_PROMPT}\n\n---\nCURRENT TABLE STATE:\n${briefing}`,
        },
        ...recentHistory,
      ];

      const maxTokens = s.coachMaxTokens === undefined ? 550 : Number(s.coachMaxTokens);

      await streamLLMChatCompletion({
        settings: s,
        messages: apiMessages,
        temperature: 0.35,
        maxTokens: maxTokens > 0 ? maxTokens : null,
        signal: this.coachAbortController.signal,
        onDelta: ({ content, reasoning, model }) => {
          if (model) {
            streamingMsg.meta = `${String(model).split('/').pop()} · Hand #${ctx.handNumber}`;
          }
          if (reasoning) {
            streamingMsg.isThinking = true;
            updateStreamingDOM();
          }
          if (content) {
            streamingMsg.rawText += content;
            const parsed = parseStreamingContent(streamingMsg.rawText);
            streamingMsg.text = parsed.visible;
            streamingMsg.isThinking = parsed.isThinking;
            updateStreamingDOM();
          }
        },
      });

      streamingMsg.streaming = false;
      streamingMsg.isThinking = false;
      if (!streamingMsg.text.trim()) {
        this.coachMessages = this.coachMessages.filter((m) => m !== streamingMsg);
        this.coachMessages.push({
          role: 'error',
          text: 'Model finished without emitting visible text (it may have hit max tokens during thinking). Try increasing AI Coach Response Length in ⚙ LLM Setup.',
          handNumber: ctx.handNumber,
          street: ctx.street,
        });
      }
    } catch (err) {
      streamingMsg.streaming = false;
      streamingMsg.isThinking = false;
      if (err?.name === 'AbortError') {
        if (!streamingMsg.text.trim()) {
          this.coachMessages = this.coachMessages.filter((m) => m !== streamingMsg);
        } else {
          streamingMsg.text += '\n\n*(stopped)*';
        }
      } else {
        this.coachMessages = this.coachMessages.filter((m) => m !== streamingMsg);
        this.coachMessages.push({
          role: 'error',
          text: `${err.message || 'Request failed'} — Open ⚙ LLM Setup to check your Base URL / Model / API Key, or disable the LLM to use Offline Coach.`,
          handNumber: ctx.handNumber,
          street: ctx.street,
        });
      }
    } finally {
      this.coachAbortController = null;
      this.coachLoading = false;
      if (!this.destroyed) this.render();
    }
  }

  bindTableEvents(legal) {
    const state = this.getState();

    document.getElementById('tog-bb')?.addEventListener('click', () => {
      state.settings.showBB = !state.settings.showBB;
      saveCareerState(state);
      this.render();
    });
    document.getElementById('tog-4color')?.addEventListener('click', () => {
      state.settings.fourColorDeck = !state.settings.fourColorDeck;
      saveCareerState(state);
      this.render();
    });
    document.getElementById('tog-hints')?.addEventListener('click', () => {
      state.settings.showArchetypeHints = !state.settings.showArchetypeHints;
      saveCareerState(state);
      this.render();
    });
    document.getElementById('tog-speed')?.addEventListener('click', () => {
      const order = ['normal', 'fast', 'turbo'];
      const next = order[(order.indexOf(state.settings.speed) + 1) % order.length];
      state.settings.speed = next;
      saveCareerState(state);
      this.render();
    });
    document.getElementById('tog-sfx')?.addEventListener('click', () => {
      state.settings.soundEnabled = !state.settings.soundEnabled;
      pokerAudio.setEnabled(state.settings.soundEnabled);
      saveCareerState(state);
      this.render();
    });
    document.getElementById('tog-drawer')?.addEventListener('click', () => {
      this.drawerCollapsed = !this.drawerCollapsed;
      if (!this.drawerCollapsed && this.drawerTab === 'chat') this.unreadChatCount = 0;
      this.render();
    });
    document.getElementById('btn-table-export')?.addEventListener('click', () => {
      this.handleExportSave();
    });

    // Drawer tabs
    this.rootEl.querySelectorAll('[data-dtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.drawerTab = btn.dataset.dtab;
        if (this.drawerTab === 'chat') this.unreadChatCount = 0;
        this.render();
      });
    });

    // Shared LLM Settings (used by both Chat tab and AI Coach tab)
    const openLLM = () => {
      const sample = this.table.getRichOpponents()[0] || null;
      openLLMSettingsModal(this.llmSettings, {
        sampleOpponent: sample,
        onSave: (next) => {
          this.llmSettings = next;
          this.lastBanterError = null;
          this.render();
        },
      });
    };
    document.getElementById('btn-chat-llm-setup')?.addEventListener('click', openLLM);
    document.getElementById('btn-chat-llm-cta')?.addEventListener('click', openLLM);

    // AI Conspiracy Coach tab events
    if (this.drawerTab === 'coach') {
      document.getElementById('btn-coach-settings')?.addEventListener('click', openLLM);
      document.getElementById('btn-coach-clear')?.addEventListener('click', () => {
        this.coachMessages = [];
        this.render();
      });
      this.rootEl.querySelectorAll('[data-coach-prompt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.sendCoachPrompt(btn.dataset.coachPrompt);
        });
      });
      const coachInput = document.getElementById('coach-input');
      coachInput?.addEventListener('input', () => {
        this.coachDraft = coachInput.value;
      });
      coachInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this.sendCoachPrompt(coachInput.value);
        }
      });
      document.getElementById('btn-coach-send')?.addEventListener('click', () => {
        this.sendCoachPrompt(coachInput ? coachInput.value : this.coachDraft);
      });
      document.getElementById('btn-coach-stop')?.addEventListener('click', () => {
        this.coachAbortController?.abort();
      });
    }

    // Rich Target Dossier clicks (on seat plates or drawer cards)
    this.rootEl.querySelectorAll('[data-dossier-id]').forEach((el) => {
      const id = el.dataset.dossierId;
      if (!id) return;
      el.addEventListener('click', () => {
        const p = this.table.getPlayer(id);
        if (p) this.openTargetDossierModal(p);
      });
    });

    // Cash Top-Up & Leave
    document.getElementById('btn-cash-topup')?.addEventListener('click', () => {
      this.openCashTopUpModal();
    });
    document.getElementById('btn-cash-leave')?.addEventListener('click', () => {
      if (this.table.inHand) {
        this.leaveAfterHand = !this.leaveAfterHand;
        this.persistSession();
        showToast(
          this.leaveAfterHand
            ? 'Both seats will cash out once this hand ends.'
            : 'Cancelled auto-leave.',
          'info'
        );
        this.render();
      } else {
        this.concludeCashSession();
      }
    });

    // Partner return to lobby
    document.getElementById('btn-partner-hq')?.addEventListener('click', () => {
      this.getCoopClient()?.disconnect();
      this.exitToDashboard();
    });

    // Tournament Forfeit
    document.getElementById('btn-tourney-forfeit')?.addEventListener('click', () => {
      const rem = this.tm.getRemainingCount(this.table);
      showModal({
        title: 'Abandon Heist Tournament?',
        subtitle: `${rem} players currently remaining.`,
        bodyHTML: `<p class="text-muted" style="margin:0;">Forfeiting eliminates both remaining conspirators at current standing and returns any locked-in prizes or bounties.</p>`,
        footerHTML: `
          <button class="btn" id="cancel-forfeit">Keep Playing</button>
          <button class="btn btn-danger" id="confirm-forfeit">Forfeit & Return to HQ</button>
        `,
        onMount: () => {
          document.getElementById('cancel-forfeit')?.addEventListener('click', closeModal);
          document.getElementById('confirm-forfeit')?.addEventListener('click', () => {
            closeModal();
            const payout = this.tm.getTotalTeamPayout() + this.tm.getPayoutForPlace(rem);
            this.concludeTournament({
              swept: false,
              teamWon: false,
              bestPlace: this.tm.getBestTeamPlace() || rem,
              payout,
              bountiesWon: this.tm.teamBountiesWon,
              knockouts: this.tm.teamKnockouts,
              feltedOpponentIds: [...this.tm.feltedOpponentIds],
            });
          });
        },
      });
    });

    // Next Hand
    document.getElementById('btn-next-hand')?.addEventListener('click', () => {
      this.startNextHand();
    });

    // Betting Actions
    if (legal) {
      document.getElementById('act-fold')?.addEventListener('click', () => {
        this.performLocalAction({ type: 'fold' });
      });
      document.getElementById('act-check')?.addEventListener('click', () => {
        this.performLocalAction({ type: 'check' });
      });
      document.getElementById('act-call')?.addEventListener('click', () => {
        this.performLocalAction({ type: 'call' });
      });
      document.getElementById('act-allin')?.addEventListener('click', () => {
        this.performLocalAction({ type: 'allin' });
      });

      const slider = document.getElementById('bet-slider');
      const numInput = document.getElementById('bet-input');
      const raiseAmtLabel = document.getElementById('raise-btn-amt');

      const syncAmount = (rawChips) => {
        const clamped = Math.max(
          legal.minRaiseTo,
          Math.min(legal.maxRaiseTo, Math.round(rawChips))
        );
        this.pendingRaiseValue = clamped;
        if (slider) slider.value = String(clamped);
        if (numInput && document.activeElement !== numInput) {
          numInput.value = this.isCash
            ? (clamped / 100).toFixed(2).replace(/\.00$/, '')
            : String(clamped);
        }
        if (raiseAmtLabel) raiseAmtLabel.textContent = this.fmt(clamped);
      };

      slider?.addEventListener('input', () => syncAmount(Number(slider.value)));

      numInput?.addEventListener('input', () => {
        const parsed = Number(numInput.value);
        if (Number.isNaN(parsed)) return;
        const asUnits = this.isCash ? Math.round(parsed * 100) : Math.round(parsed);
        const clamped = Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, asUnits));
        this.pendingRaiseValue = clamped;
        if (slider) slider.value = String(clamped);
        if (raiseAmtLabel) raiseAmtLabel.textContent = this.fmt(clamped);
      });

      this.rootEl.querySelectorAll('[data-preset]').forEach((btn) => {
        btn.addEventListener('click', () => syncAmount(Number(btn.dataset.preset)));
      });

      document.getElementById('act-raise')?.addEventListener('click', () => {
        const amt = this.pendingRaiseValue ?? legal.minRaiseTo;
        if (amt >= legal.maxRaiseTo) {
          this.performLocalAction({ type: 'allin' });
        } else {
          this.performLocalAction({
            type: legal.canBet ? 'bet' : 'raise',
            amount: amt,
          });
        }
      });
    }
  }

  handleKeydown(e) {
    if (this.destroyed || this.sessionEnded) return;
    if (document.getElementById('active-modal-backdrop')) return;
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;

    const k = e.key.toLowerCase();
    if (!this.table.inHand && (k === ' ' || k === 'enter')) {
      e.preventDefault();
      this.startNextHand();
      return;
    }

    const legal = this.getControllableLegalActions();
    if (!legal) return;

    if (k === 'f' && legal.canFold) {
      e.preventDefault();
      this.performLocalAction({ type: 'fold' });
    } else if (k === 'c') {
      e.preventDefault();
      this.performLocalAction({ type: legal.canCheck ? 'check' : 'call' });
    } else if (k === 'r' && (legal.canBet || legal.canRaise)) {
      e.preventDefault();
      const amt = this.pendingRaiseValue ?? legal.minRaiseTo;
      if (amt >= legal.maxRaiseTo) this.performLocalAction({ type: 'allin' });
      else this.performLocalAction({ type: legal.canBet ? 'bet' : 'raise', amount: amt });
    } else if (k === 'a' && (legal.canBet || legal.canRaise)) {
      e.preventDefault();
      this.performLocalAction({ type: 'allin' });
    }
  }

  exitToDashboard() {
    this.destroy();
    this.onExitToDashboard();
  }
}
