/**
 * Cloudflare Worker + Durable Object WebSocket Client for Co-op Multiplayer.
 *
 * Host-authoritative architecture with SQLite DO state snapshots:
 * - Host creates a room (gets 6-char roomCode + hostToken) and streams `state_sync`
 *   snapshots & `banter_message` events whenever game state changes.
 * - Partner joins via roomCode or `?room=CODE` invite URL, receives live snapshots,
 *   and sends `partner_action` messages when acting on Seat 2 (`p2`).
 * - Both Host and Partner auto-reconnect on transient drops and recover live state
 *   directly from the Durable Object's SQLite snapshot.
 */

export const COOP_URL_STORAGE_KEY = 'holdem_conspiracy_worker_url_v1';

// Updated automatically once Cloudflare Worker is deployed
export const DEFAULT_COOP_WORKER_URL = 'https://hold-em-conspiracy-coop.arturopius.workers.dev';

export function getCoopWorkerUrl() {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(COOP_URL_STORAGE_KEY);
      if (saved && saved.trim()) return saved.trim().replace(/\/+$/, '');
    }
  } catch {
    // Ignore
  }
  return DEFAULT_COOP_WORKER_URL.replace(/\/+$/, '');
}

export function setCoopWorkerUrl(url) {
  try {
    if (typeof localStorage !== 'undefined') {
      const clean = String(url || '').trim().replace(/\/+$/, '');
      if (clean) localStorage.setItem(COOP_URL_STORAGE_KEY, clean);
      else localStorage.removeItem(COOP_URL_STORAGE_KEY);
    }
  } catch {
    // Ignore
  }
}

export function httpToWsUrl(httpUrl) {
  const clean = String(httpUrl || '').trim().replace(/\/+$/, '');
  if (clean.startsWith('https://')) return `wss://${clean.slice(8)}`;
  if (clean.startsWith('http://')) return `ws://${clean.slice(7)}`;
  return clean;
}

export function buildInviteLink(roomCode) {
  if (typeof window === 'undefined') return `?room=${roomCode}`;
  const url = new URL(window.location.href);
  url.searchParams.set('room', roomCode);
  return url.toString();
}

export class CoopClient {
  constructor({
    workerUrl = getCoopWorkerUrl(),
    onRoomStatus = () => {},
    onStateSync = () => {},
    onPartnerAction = () => {},
    onBanterMessage = () => {},
    onConnectionChange = () => {},
    onError = () => {},
  } = {}) {
    this.workerUrl = workerUrl;
    this.onRoomStatus = onRoomStatus;
    this.onStateSync = onStateSync;
    this.onPartnerAction = onPartnerAction;
    this.onBanterMessage = onBanterMessage;
    this.onConnectionChange = onConnectionChange;
    this.onError = onError;

    this.role = null; // 'host' | 'partner'
    this.roomCode = null;
    this.hostToken = null;
    this.playerName = '';
    this.ws = null;
    this.connected = false;
    this.closedIntentionally = false;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.roomStatus = {
      roomCode: null,
      hostConnected: false,
      partnerConnected: false,
      hostName: 'You',
      partnerName: 'Partner',
    };
  }

  get isActive() {
    return Boolean(this.role && this.roomCode);
  }

  get isHost() {
    return this.role === 'host';
  }

  get isPartner() {
    return this.role === 'partner';
  }

  async createRoom(hostName = 'You') {
    const base = (this.workerUrl || getCoopWorkerUrl()).replace(/\/+$/, '');
    if (!base) {
      throw new Error('Multiplayer Worker URL is not configured.');
    }
    this.workerUrl = base;

    const res = await fetch(`${base}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostName }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.roomCode || !data.hostToken) {
      throw new Error(data.error || `Failed to create co-op room (HTTP ${res.status})`);
    }

    this.role = 'host';
    this.roomCode = data.roomCode;
    this.hostToken = data.hostToken;
    this.playerName = hostName;
    this.closedIntentionally = false;
    this.connectSocket();
    return { roomCode: this.roomCode, inviteUrl: buildInviteLink(this.roomCode) };
  }

  joinRoom(roomCode, partnerName = 'Partner') {
    const base = (this.workerUrl || getCoopWorkerUrl()).replace(/\/+$/, '');
    if (!base) {
      throw new Error('Multiplayer Worker URL is not configured.');
    }
    const cleanCode = String(roomCode || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (cleanCode.length < 4) {
      throw new Error('Enter a valid 6-character room code.');
    }

    this.workerUrl = base;
    this.role = 'partner';
    this.roomCode = cleanCode;
    this.hostToken = null;
    this.playerName = partnerName;
    this.closedIntentionally = false;
    this.connectSocket();
    return { roomCode: this.roomCode };
  }

  connectSocket() {
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }

    const wsBase = httpToWsUrl(this.workerUrl);
    const params = new URLSearchParams({
      role: this.role,
      name: this.playerName || (this.role === 'host' ? 'Host' : 'Partner'),
    });
    if (this.hostToken) params.set('token', this.hostToken);

    const url = `${wsBase}/api/rooms/${encodeURIComponent(this.roomCode)}/ws?${params.toString()}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      this.reconnectAttempts = 0;
      this.onConnectionChange({ connected: true, role: this.role, roomCode: this.roomCode });
      this.pingTimer = setInterval(() => {
        this.send({ type: 'ping', ts: Date.now() });
      }, 25000);
    };

    ws.onmessage = (evt) => {
      let msg;
      try {
        msg = JSON.parse(evt.data);
      } catch {
        return;
      }
      this.handleIncoming(msg);
    };

    ws.onerror = () => {
      // onclose will handle reconnect
    };

    ws.onclose = (evt) => {
      this.connected = false;
      this.clearTimers();
      this.onConnectionChange({ connected: false, role: this.role, roomCode: this.roomCode });

      if (this.closedIntentionally) return;
      if (evt.code === 4001 || evt.code === 4003 || evt.code === 4004) {
        this.onError(evt.reason || 'Room rejected connection.');
        return;
      }

      if (this.reconnectAttempts < 6) {
        this.reconnectAttempts++;
        const waitMs = Math.min(8000, 700 * Math.pow(1.7, this.reconnectAttempts - 1));
        this.reconnectTimer = setTimeout(() => {
          if (!this.closedIntentionally) this.connectSocket();
        }, waitMs);
      } else {
        this.onError('Lost connection to co-op room. Rejoin or refresh to reconnect.');
      }
    };
  }

  handleIncoming(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'room_status') {
      this.roomStatus = {
        ...this.roomStatus,
        ...msg,
        roomCode: this.roomCode,
      };
      this.onRoomStatus(this.roomStatus);
    } else if (msg.type === 'state_sync') {
      this.onStateSync(msg.payload || msg);
    } else if (msg.type === 'partner_action') {
      this.onPartnerAction(msg.payload || msg);
    } else if (msg.type === 'banter_message') {
      this.onBanterMessage(msg.payload || msg);
    } else if (msg.type === 'error') {
      this.onError(msg.message || 'Multiplayer error');
    }
  }

  send(data) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
      return true;
    }
    return false;
  }

  sendStateSync(payload) {
    if (!this.isHost) return false;
    return this.send({ type: 'state_sync', payload });
  }

  sendPartnerAction(actionType, payload = {}) {
    if (!this.isPartner) return false;
    return this.send({ type: 'partner_action', payload: { actionType, ...payload } });
  }

  sendBanterMessage(entry) {
    if (!this.isHost) return false;
    return this.send({ type: 'banter_message', payload: entry });
  }

  clearTimers() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  disconnect() {
    this.closedIntentionally = true;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, 'Left room');
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.connected = false;
    this.role = null;
    this.roomCode = null;
    this.hostToken = null;
    this.roomStatus = {
      roomCode: null,
      hostConnected: false,
      partnerConnected: false,
      hostName: 'You',
      partnerName: 'Partner',
    };
    this.onConnectionChange({ connected: false, role: null, roomCode: null });
  }
}
