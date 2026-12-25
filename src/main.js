import { loadOpponentCatalog } from './career/opponents.js';
import {
  clearActiveSession,
  loadActiveSession,
  loadCareerState,
  resetCareerState,
  saveActiveSession,
  saveCareerState,
} from './career/state.js';
import { CoopClient, getCoopWorkerUrl } from './net/coopClient.js';
import { DashboardView } from './ui/dashboardView.js';
import { TableView } from './ui/tableView.js';
import { showToast } from './ui/components.js';

/**
 * Hold-em Conspiracy Application Entry Point & Solo/Co-op Router.
 */
class HoldemConspiracyApp {
  constructor() {
    this.rootEl = document.getElementById('app');
    this.state = loadCareerState();
    this.activeTableView = null;
    this.syncSeq = 0;

    document.body.classList.toggle('four-color-deck', Boolean(this.state.settings.fourColorDeck));

    this.coop = new CoopClient({
      workerUrl: getCoopWorkerUrl(),
      onRoomStatus: (status) => this.handleCoopRoomStatus(status),
      onStateSync: (payload) => this.handleCoopStateSync(payload),
      onPartnerAction: (action) => this.handleCoopPartnerAction(action),
      onBanterMessage: (entry) => this.handleCoopBanterMessage(entry),
      onConnectionChange: (info) => this.handleCoopConnectionChange(info),
      onError: (msg) => showToast(msg, 'danger', 5000),
    });

    this.dashboardView = new DashboardView(this.rootEl, {
      getState: () => this.state,
      getCoopClient: () => this.coop,
      onStartEvent: (event, perSeatBuyIn) => this.enterTable(event, perSeatBuyIn),
      onImportSave: ({ careerState, activeSession }) => this.applyImportedSave(careerState, activeSession),
      onResetCareer: () => {
        this.state = resetCareerState({
          p1Name: this.state.teamNames.p1,
          p2Name: this.state.teamNames.p2,
        });
        this.dashboardView.render();
        this.broadcastHostState('lobby');
        showToast('Started a fresh heist with $10,000 combined bankroll!', 'info');
      },
      onCoopHostCreate: async (hostName) => {
        const res = await this.coop.createRoom(hostName);
        this.dashboardView.render();
        showToast(`Co-op room ${res.roomCode} ready! Share the invite link with your friend.`, 'success', 4500);
      },
      onCoopPartnerJoin: (roomCode, partnerName) => {
        this.coop.joinRoom(roomCode, partnerName);
        this.dashboardView.render();
        showToast(`Joining Co-op room ${roomCode.toUpperCase()}…`, 'info');
      },
      onCoopDisconnect: () => {
        const wasPartner = this.coop.isPartner;
        this.coop.disconnect();
        if (wasPartner) {
          // Restore partner's own local career state after leaving someone else's room
          this.state = loadCareerState();
          if (this.activeTableView) {
            this.activeTableView.destroy();
            this.activeTableView = null;
          }
        }
        this.showDashboard();
        showToast('Disconnected from Co-op room.', 'info');
      },
      onBroadcastLobby: () => this.broadcastHostState('lobby'),
    });
  }

  async boot() {
    this.rootEl.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;min-height:100vh;color:var(--text-secondary);">Loading 50 rich opponent dossiers…</div>`;
    try {
      await loadOpponentCatalog();
    } catch (err) {
      this.rootEl.innerHTML = `<div style="padding:32px;color:#fb7185;">Failed to load opponent assets: ${err.message}</div>`;
      return;
    }

    // Check for ?room=CODE invite query param
    const params = new URLSearchParams(window.location.search);
    const inviteRoom = params.get('room');
    if (inviteRoom) {
      this.dashboardView.setModeTab('coop', inviteRoom.toUpperCase());
      this.showDashboard();
      showToast(`Invite detected for Room ${inviteRoom.toUpperCase()} — enter your name and click Join Partner Seat!`, 'info', 5500);
      return;
    }

    const savedSession = loadActiveSession();
    if (savedSession) {
      this.resumeTable(savedSession);
      showToast(`Resumed live heist: ${savedSession.event.name}`, 'info', 4000);
    } else {
      this.showDashboard();
    }
  }

  broadcastHostState(phase = null) {
    if (!this.coop.isHost || !this.coop.connected) return;
    const isTable = phase ? phase === 'table' : Boolean(this.activeTableView && !this.activeTableView.sessionEnded);
    const session = isTable && this.activeTableView ? this.activeTableView.serializeSession() : null;
    this.coop.sendStateSync({
      seq: ++this.syncSeq,
      phase: isTable ? 'table' : 'lobby',
      careerState: this.state,
      activeSession: session,
      chatHistory: this.activeTableView ? this.activeTableView.chatHistory.slice(-40) : [],
    });
  }

  handleCoopConnectionChange({ connected, role }) {
    if (connected && role === 'host') {
      this.broadcastHostState();
    }
    if (!this.activeTableView) {
      this.dashboardView.render();
    } else {
      this.activeTableView.render();
    }
  }

  handleCoopRoomStatus(status) {
    if (this.coop.isHost) {
      if (status.partnerConnected && status.partnerName) {
        if (this.state.teamNames.p2 !== status.partnerName) {
          this.state.teamNames.p2 = status.partnerName;
          saveCareerState(this.state);
          if (this.activeTableView) {
            const p2 = this.activeTableView.table.getPlayer('p2');
            if (p2) p2.name = status.partnerName;
          }
        }
        showToast(`${status.partnerName} joined your AR Glasses Co-op room!`, 'success');
      }
      // Push latest state whenever partner connects or status changes
      this.broadcastHostState();
    }
    if (!this.activeTableView) {
      this.dashboardView.render();
    } else {
      this.activeTableView.render();
    }
  }

  handleCoopStateSync(payload) {
    if (!payload || !payload.careerState) return;
    if (this.coop.isHost) {
      // Host reconnect recovery from Durable Object SQLite snapshot ONLY if we have no active table yet
      if (!this.activeTableView && payload.phase === 'table' && payload.activeSession) {
        this.state = payload.careerState;
        this.resumeTable(payload.activeSession, { syncedChat: payload.chatHistory });
      }
      return;
    }

    // Partner updates mirror Host's authoritative state!
    this.state = payload.careerState;
    document.body.classList.toggle('four-color-deck', Boolean(this.state.settings?.fourColorDeck));

    if (payload.phase === 'table' && payload.activeSession) {
      if (this.activeTableView) {
        this.activeTableView.applySyncedSession(payload.activeSession, payload.chatHistory);
      } else {
        this.resumeTable(payload.activeSession, { syncedChat: payload.chatHistory });
      }
    } else {
      if (this.activeTableView) {
        this.activeTableView.destroy();
        this.activeTableView = null;
      }
      this.dashboardView.render();
    }
  }

  handleCoopPartnerAction(msg) {
    if (!this.coop.isHost || !this.activeTableView) return;
    this.activeTableView.handleRemotePartnerAction(msg);
  }

  handleCoopBanterMessage(entry) {
    if (!this.activeTableView || !entry) return;
    this.activeTableView.receiveSyncedBanter(entry);
  }

  applyImportedSave(careerState, activeSession) {
    this.state = careerState;
    saveCareerState(this.state);
    document.body.classList.toggle('four-color-deck', Boolean(this.state.settings.fourColorDeck));

    if (activeSession) {
      saveActiveSession(activeSession);
      this.resumeTable(activeSession);
      this.broadcastHostState('table');
      showToast(`Loaded save & resumed ${activeSession.event.name}!`, 'success', 4000);
    } else {
      clearActiveSession();
      this.showDashboard();
      this.broadcastHostState('lobby');
      showToast('Heist save imported successfully!', 'success');
    }
  }

  showDashboard() {
    if (this.activeTableView) {
      this.activeTableView.destroy();
      this.activeTableView = null;
    }
    this.dashboardView.render();
    this.broadcastHostState('lobby');
  }

  enterTable(event, perSeatBuyIn) {
    if (this.activeTableView) {
      this.activeTableView.destroy();
    }
    this.activeTableView = new TableView(this.rootEl, {
      event,
      perSeatBuyIn,
      getState: () => this.state,
      getCoopClient: () => this.coop,
      onSyncBroadcast: () => this.broadcastHostState('table'),
      onExitToDashboard: () => {
        saveCareerState(this.state);
        this.showDashboard();
      },
    });
    this.activeTableView.start();
    this.broadcastHostState('table');
  }

  resumeTable(restoredSession, { syncedChat = null } = {}) {
    if (this.activeTableView) {
      this.activeTableView.destroy();
    }
    this.activeTableView = new TableView(this.rootEl, {
      event: restoredSession.event,
      perSeatBuyIn: restoredSession.perSeatBuyIn,
      restoredSession,
      syncedChat,
      getState: () => this.state,
      getCoopClient: () => this.coop,
      onSyncBroadcast: () => this.broadcastHostState('table'),
      onExitToDashboard: () => {
        if (!this.coop.isPartner) saveCareerState(this.state);
        this.showDashboard();
      },
    });
    this.activeTableView.start();
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const app = new HoldemConspiracyApp();
  window.__conspiracyApp = app;
  app.boot();
});
