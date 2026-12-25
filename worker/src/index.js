import { DurableObject } from 'cloudflare:workers';

/**
 * Hold-em Conspiracy — Free-Tier Cloudflare Workers Co-op Multiplayer Backend.
 *
 * Uses SQLite-backed Durable Objects (new_sqlite_classes) + WebSocket Hibernation API
 * so rooms cost 0 GB-s while idle and fit comfortably within Cloudflare's Free Plan.
 */

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours idle cleanup
const MAX_MESSAGE_BYTES = 512 * 1024; // 512 KB sanity cap per WS frame

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    ...extra,
  };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
  });
}

function generateRoomCode(length = 6) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return out;
}

function generateHostToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(str) {
  const enc = new TextEncoder().encode(String(str || ''));
  const digest = await crypto.subtle.digest('SHA-256', enc);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(bufA, bufB);
  }
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

function sanitizeName(raw, fallback) {
  const clean = String(raw || '').trim().slice(0, 24);
  return clean || fallback;
}

export class ConspiracyRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS room_meta (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          room_code TEXT NOT NULL,
          host_token_hash TEXT NOT NULL,
          host_name TEXT NOT NULL,
          partner_name TEXT NOT NULL DEFAULT 'Partner',
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS room_snapshot (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          payload TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
    });
  }

  getMeta() {
    const rows = this.ctx.storage.sql
      .exec('SELECT room_code, host_token_hash, host_name, partner_name, created_at FROM room_meta WHERE id = 1')
      .toArray();
    return rows[0] || null;
  }

  getSnapshot() {
    const rows = this.ctx.storage.sql
      .exec('SELECT payload, updated_at FROM room_snapshot WHERE id = 1')
      .toArray();
    return rows[0] || null;
  }

  /**
   * RPC method invoked by Worker router to initialize a brand-new room.
   */
  async initRoom({ roomCode, hostTokenHash, hostName }) {
    const existing = this.getMeta();
    if (existing) {
      return { ok: false, error: 'Room already exists' };
    }
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO room_meta (id, room_code, host_token_hash, host_name, partner_name, created_at)
       VALUES (1, ?, ?, ?, 'Partner', ?)`,
      roomCode,
      hostTokenHash,
      sanitizeName(hostName, 'You'),
      now
    );
    await this.ctx.storage.setAlarm(now + ROOM_TTL_MS);
    console.log(JSON.stringify({ event: 'room_created', roomCode }));
    return { ok: true };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return jsonResponse({ error: 'Expected WebSocket upgrade' }, 426);
    }

    const meta = this.getMeta();
    if (!meta) {
      return jsonResponse({ error: 'Room not found or expired' }, 404);
    }

    const role = url.searchParams.get('role');
    if (role !== 'host' && role !== 'partner') {
      return jsonResponse({ error: 'Invalid role' }, 400);
    }

    const playerName = sanitizeName(
      url.searchParams.get('name'),
      role === 'host' ? meta.host_name : meta.partner_name
    );

    if (role === 'host') {
      const token = url.searchParams.get('token') || '';
      const tokenHash = await sha256Hex(token);
      if (!constantTimeEqualHex(tokenHash, meta.host_token_hash)) {
        return jsonResponse({ error: 'Invalid host token' }, 403);
      }
      this.ctx.storage.sql.exec('UPDATE room_meta SET host_name = ? WHERE id = 1', playerName);
    } else {
      // Allow a single partner (kick stale partner socket if reconnecting)
      this.ctx.storage.sql.exec('UPDATE room_meta SET partner_name = ? WHERE id = 1', playerName);
    }

    // Close any previous socket for the same role cleanly (handles browser refresh!)
    for (const existingWs of this.ctx.getWebSockets(role)) {
      try {
        existingWs.close(1000, 'Replaced by new connection');
      } catch {
        // Ignore already-closed sockets
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, name: playerName });

    // Refresh idle cleanup alarm
    await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);

    // Send latest persisted snapshot immediately to the newly connected client
    const snapRow = this.getSnapshot();
    if (snapRow && snapRow.payload) {
      try {
        server.send(JSON.stringify({ type: 'state_sync', payload: JSON.parse(snapRow.payload) }));
      } catch {
        // Ignore malformed legacy payload
      }
    }

    // Notify both seats of current connection status
    this.broadcastRoomStatus();

    console.log(JSON.stringify({ event: 'ws_connected', roomCode: meta.room_code, role }));
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcastRoomStatus() {
    const meta = this.getMeta();
    if (!meta) return;
    const hostSockets = this.ctx.getWebSockets('host');
    const partnerSockets = this.ctx.getWebSockets('partner');

    const statusMsg = JSON.stringify({
      type: 'room_status',
      roomCode: meta.room_code,
      hostConnected: hostSockets.length > 0,
      partnerConnected: partnerSockets.length > 0,
      hostName: meta.host_name,
      partnerName: meta.partner_name,
    });

    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(statusMsg);
      } catch {
        // Ignore broken sockets
      }
    }
  }

  async webSocketMessage(ws, rawMessage) {
    if (typeof rawMessage !== 'string' || rawMessage.length > MAX_MESSAGE_BYTES) {
      return;
    }

    let msg;
    try {
      msg = JSON.parse(rawMessage);
    } catch {
      return;
    }

    const att = ws.deserializeAttachment() || {};
    const role = att.role;

    if (msg.type === 'ping') {
      try {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      } catch {
        // Ignore
      }
      return;
    }

    if (role === 'host' && msg.type === 'state_sync' && msg.payload) {
      // Persist snapshot to SQLite FIRST before broadcasting (DO best practice!)
      const serialized = JSON.stringify(msg.payload);
      this.ctx.storage.sql.exec(
        `INSERT INTO room_snapshot (id, payload, updated_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
        serialized,
        Date.now()
      );
      const out = JSON.stringify({ type: 'state_sync', payload: msg.payload });
      for (const partnerWs of this.ctx.getWebSockets('partner')) {
        try {
          partnerWs.send(out);
        } catch {
          // Ignore
        }
      }
      return;
    }

    if (role === 'host' && msg.type === 'banter_message' && msg.payload) {
      const out = JSON.stringify({ type: 'banter_message', payload: msg.payload });
      for (const partnerWs of this.ctx.getWebSockets('partner')) {
        try {
          partnerWs.send(out);
        } catch {
          // Ignore
        }
      }
      return;
    }

    if (role === 'partner' && msg.type === 'partner_action' && msg.payload) {
      const out = JSON.stringify({ type: 'partner_action', payload: msg.payload });
      for (const hostWs of this.ctx.getWebSockets('host')) {
        try {
          hostWs.send(out);
        } catch {
          // Ignore
        }
      }
    }
  }

  async webSocketClose(ws) {
    try {
      ws.close();
    } catch {
      // Already closed
    }
    this.broadcastRoomStatus();
  }

  async webSocketError(ws) {
    try {
      ws.close(1011, 'Socket error');
    } catch {
      // Ignore
    }
    this.broadcastRoomStatus();
  }

  async alarm() {
    // Clean up abandoned rooms after 24h of inactivity when nobody is connected
    if (this.ctx.getWebSockets().length === 0) {
      this.ctx.storage.sql.exec('DELETE FROM room_snapshot');
      this.ctx.storage.sql.exec('DELETE FROM room_meta');
      console.log(JSON.stringify({ event: 'room_expired_cleanup' }));
    } else {
      await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname === '/health' && request.method === 'GET') {
      return jsonResponse({ ok: true, service: 'hold-em-conspiracy-coop' });
    }

    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      let body = {};
      try {
        body = await request.json();
      } catch {
        // Optional body
      }
      const hostName = sanitizeName(body.hostName, 'You');

      // Try up to 5 generated codes to avoid collision
      for (let attempt = 0; attempt < 5; attempt++) {
        const roomCode = generateRoomCode(6);
        const hostToken = generateHostToken();
        const hostTokenHash = await sha256Hex(hostToken);
        const stub = env.CONSPIRACY_ROOM.getByName(roomCode);
        const res = await stub.initRoom({ roomCode, hostTokenHash, hostName });
        if (res.ok) {
          return jsonResponse({ roomCode, hostToken }, 201);
        }
      }
      return jsonResponse({ error: 'Could not allocate unique room code, please retry' }, 503);
    }

    const wsMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{4,10})\/ws$/i);
    if (wsMatch && request.method === 'GET') {
      const roomCode = wsMatch[1].toUpperCase();
      const stub = env.CONSPIRACY_ROOM.getByName(roomCode);
      return stub.fetch(request);
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  },
};
