import { DurableObject } from "cloudflare:workers";

export interface Env {
  ASSETS: Fetcher;
  FOCUS_ROOM: DurableObjectNamespace<FocusRoom>;
}

type MemberRow = {
  user_id: string;
  nickname: string;
  avatar_color: string;
  avatar_json: string;
  status: string;
  session_type: string;
  deposit: number;
  remaining: number;
  loss: number;
  points: number;
  streak: number;
  started_at: number;
  ends_at: number;
  duration_ms: number;
  away_since: number;
  away_kind: string;
  used_exception: number;
  online: number;
  last_seen: number;
};

type EventRow = {
  id: string;
  user_id: string;
  nickname: string;
  kind: string;
  text: string;
  amount: number;
  created_at: number;
};

interface SocketAttachment {
  userId: string;
  nickname: string;
  avatarColor: string;
}

interface ClientSyncPayload {
  nickname?: string;
  avatarColor?: string;
  avatar?: Record<string, unknown>;
  status?: string;
  sessionType?: string;
  deposit?: number;
  remaining?: number;
  loss?: number;
  points?: number;
  streak?: number;
  startedAt?: number;
  endsAt?: number;
  durationMs?: number;
  awaySince?: number;
  awayKind?: string;
  usedException?: boolean;
}

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateRoomCode(len = 6): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return out;
}

function sanitizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
}

function sanitizeText(raw: unknown, maxLen: number, fallback = ""): string {
  if (typeof raw !== "string") return fallback;
  return raw.trim().slice(0, maxLen) || fallback;
}

function safeInt(raw: unknown, fallback = 0): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.round(n));
}

function safeJson(raw: unknown, maxLen = 280): string {
  try {
    const s = JSON.stringify(raw || {});
    return s.length <= maxLen ? s : "{}";
  } catch {
    return "{}";
  }
}

export class FocusRoom extends DurableObject<Env> {
  // Ephemeral live face states (in-memory only for zero-latency ~3Hz relay)
  private faceStates = new Map<string, Record<string, unknown>>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS room_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS members (
          user_id TEXT PRIMARY KEY,
          nickname TEXT NOT NULL,
          avatar_color TEXT NOT NULL DEFAULT '#5B7CFA',
          avatar_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'idle',
          session_type TEXT NOT NULL DEFAULT 'idle',
          deposit INTEGER NOT NULL DEFAULT 0,
          remaining INTEGER NOT NULL DEFAULT 0,
          loss INTEGER NOT NULL DEFAULT 0,
          points INTEGER NOT NULL DEFAULT 1000,
          streak INTEGER NOT NULL DEFAULT 0,
          started_at INTEGER NOT NULL DEFAULT 0,
          ends_at INTEGER NOT NULL DEFAULT 0,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          away_since INTEGER NOT NULL DEFAULT 0,
          away_kind TEXT NOT NULL DEFAULT '',
          used_exception INTEGER NOT NULL DEFAULT 0,
          online INTEGER NOT NULL DEFAULT 1,
          last_seen INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS events (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          nickname TEXT NOT NULL,
          kind TEXT NOT NULL,
          text TEXT NOT NULL,
          amount INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_events_created ON events (created_at DESC);
      `);
      // Safe migrations for existing rooms created before v3
      const migrations = [
        "ALTER TABLE members ADD COLUMN avatar_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE members ADD COLUMN points INTEGER NOT NULL DEFAULT 1000",
        "ALTER TABLE members ADD COLUMN streak INTEGER NOT NULL DEFAULT 0",
      ];
      for (const sql of migrations) {
        try {
          this.ctx.storage.sql.exec(sql);
        } catch {
          // Column already exists
        }
      }
    });
  }

  async initRoom(code: string, name: string): Promise<{ code: string; name: string; createdAt: number }> {
    const cleanName = sanitizeText(name, 28, "함께 집중 스터디룸");
    const now = Date.now();
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO room_meta (key, value) VALUES ('code', ?), ('name', ?), ('createdAt', ?)",
      code,
      cleanName,
      String(now)
    );
    return { code, name: cleanName, createdAt: now };
  }

  async getRoomInfo(code: string): Promise<{ exists: boolean; code: string; name: string; memberCount: number; onlineCount: number }> {
    const metaRows = this.ctx.storage.sql.exec<{ key: string; value: string }>("SELECT key, value FROM room_meta").toArray();
    const meta: Record<string, string> = {};
    for (const row of metaRows) meta[row.key] = row.value;

    const counts = this.ctx.storage.sql
      .exec<{ total: number; online: number }>(
        "SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN online = 1 THEN 1 ELSE 0 END), 0) AS online FROM members"
      )
      .one();

    return {
      exists: Boolean(meta.name) || counts.total > 0,
      code: meta.code || code,
      name: meta.name || `${code} 스터디룸`,
      memberCount: counts.total,
      onlineCount: counts.online,
    };
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const url = new URL(request.url);
    const code = sanitizeRoomCode(url.searchParams.get("code") || "STUDY");
    const userId = sanitizeText(url.searchParams.get("userId"), 64, crypto.randomUUID());
    const nickname = sanitizeText(url.searchParams.get("nickname"), 18, "집중러");
    const avatarColor = sanitizeText(url.searchParams.get("color"), 20, "#5B7CFA");
    const roomNameParam = sanitizeText(url.searchParams.get("roomName"), 28, "");

    const existingName = this.ctx.storage.sql
      .exec<{ value: string }>("SELECT value FROM room_meta WHERE key = 'name'")
      .toArray();
    if (existingName.length === 0) {
      const now = Date.now();
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO room_meta (key, value) VALUES ('code', ?), ('name', ?), ('createdAt', ?)",
        code,
        roomNameParam || `${code} 스터디룸`,
        String(now)
      );
    }

    for (const oldWs of this.ctx.getWebSockets(userId)) {
      try {
        oldWs.close(1000, "Replaced by new connection");
      } catch {
        // ignore
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server, [userId]);
    const attachment: SocketAttachment = { userId, nickname, avatarColor };
    server.serializeAttachment(attachment);

    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO members (user_id, nickname, avatar_color, online, last_seen)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         nickname = excluded.nickname,
         avatar_color = excluded.avatar_color,
         online = 1,
         last_seen = excluded.last_seen`,
      userId,
      nickname,
      avatarColor,
      now
    );

    const cutoff = now - 24 * 60 * 60 * 1000;
    this.ctx.storage.sql.exec("DELETE FROM members WHERE online = 0 AND last_seen < ?", cutoff);

    this.sendToSocket(server, {
      type: "snapshot",
      serverNow: now,
      room: this.readRoomMeta(code),
      members: this.readMembers(),
      events: this.readEvents(),
    });
    this.broadcast({
      type: "members",
      serverNow: now,
      members: this.readMembers(),
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(message) as Record<string, unknown>;
    } catch {
      return;
    }

    const attachment = (ws.deserializeAttachment() as SocketAttachment | null) || {
      userId: "unknown",
      nickname: "집중러",
      avatarColor: "#5B7CFA",
    };
    const now = Date.now();

    if (data.type === "ping") {
      this.sendToSocket(ws, {
        type: "pong",
        t: typeof data.t === "number" ? data.t : now,
        serverNow: now,
      });
      return;
    }

    // Zero-latency ephemeral face/expression relay (never touches disk)
    if (data.type === "face") {
      const f = (data.face || {}) as Record<string, unknown>;
      const compactFace = {
        enabled: Boolean(f.enabled),
        present: Boolean(f.present),
        eyesClosed: Boolean(f.eyesClosed),
        sleepy: Boolean(f.sleepy),
        smile: typeof f.smile === "number" ? Math.max(0, Math.min(1, Number(f.smile.toFixed(2)))) : 0,
        yaw: typeof f.yaw === "number" ? Math.max(-1, Math.min(1, Number(f.yaw.toFixed(2)))) : 0,
        pitch: typeof f.pitch === "number" ? Math.max(-1, Math.min(1, Number(f.pitch.toFixed(2)))) : 0,
        at: now,
      };
      if (compactFace.enabled) {
        this.faceStates.set(attachment.userId, compactFace);
      } else {
        this.faceStates.delete(attachment.userId);
      }
      this.broadcast({
        type: "face",
        userId: attachment.userId,
        face: compactFace,
      });
      return;
    }

    if (data.type === "sync") {
      const payload = (data.state || {}) as ClientSyncPayload;
      const nickname = sanitizeText(payload.nickname, 18, attachment.nickname);
      const avatarColor = sanitizeText(payload.avatarColor, 20, attachment.avatarColor);
      if (nickname !== attachment.nickname || avatarColor !== attachment.avatarColor) {
        ws.serializeAttachment({ ...attachment, nickname, avatarColor });
      }

      this.ctx.storage.sql.exec(
        `INSERT INTO members (
          user_id, nickname, avatar_color, avatar_json, status, session_type,
          deposit, remaining, loss, points, streak, started_at, ends_at, duration_ms,
          away_since, away_kind, used_exception, online, last_seen
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          nickname = excluded.nickname,
          avatar_color = excluded.avatar_color,
          avatar_json = excluded.avatar_json,
          status = excluded.status,
          session_type = excluded.session_type,
          deposit = excluded.deposit,
          remaining = excluded.remaining,
          loss = excluded.loss,
          points = excluded.points,
          streak = excluded.streak,
          started_at = excluded.started_at,
          ends_at = excluded.ends_at,
          duration_ms = excluded.duration_ms,
          away_since = excluded.away_since,
          away_kind = excluded.away_kind,
          used_exception = excluded.used_exception,
          online = 1,
          last_seen = excluded.last_seen`,
        attachment.userId,
        nickname,
        avatarColor,
        safeJson(payload.avatar),
        sanitizeText(payload.status, 24, "idle"),
        sanitizeText(payload.sessionType, 24, "idle"),
        safeInt(payload.deposit),
        safeInt(payload.remaining),
        safeInt(payload.loss),
        safeInt(payload.points, 1000),
        safeInt(payload.streak, 0),
        safeInt(payload.startedAt),
        safeInt(payload.endsAt),
        safeInt(payload.durationMs),
        safeInt(payload.awaySince),
        sanitizeText(payload.awayKind, 24, ""),
        payload.usedException ? 1 : 0,
        now
      );

      this.broadcast({
        type: "members",
        serverNow: now,
        members: this.readMembers(),
      });
      return;
    }

    if (data.type === "event") {
      const kind = sanitizeText(data.kind, 32, "info");
      const text = sanitizeText(data.text, 120, "");
      const amount = safeInt(data.amount);
      if (!text) return;

      const event: EventRow = {
        id: crypto.randomUUID(),
        user_id: attachment.userId,
        nickname: sanitizeText(data.nickname, 18, attachment.nickname),
        kind,
        text,
        amount,
        created_at: now,
      };
      this.insertEvent(event);
      this.broadcast({
        type: "event",
        serverNow: now,
        event: this.formatEvent(event),
      });
      return;
    }

    if (data.type === "nudge") {
      const targetUserId = sanitizeText(data.targetUserId, 64, "");
      const targetName = sanitizeText(data.targetName, 18, "친구");
      const label = sanitizeText(data.label, 40, "화이팅!");
      const icon = sanitizeText(data.icon, 16, "cheer");
      const fromName = sanitizeText(data.fromName, 18, attachment.nickname);

      const event: EventRow = {
        id: crypto.randomUUID(),
        user_id: attachment.userId,
        nickname: fromName,
        kind: "nudge",
        text: `${fromName} → ${targetName}: "${label}"`,
        amount: 0,
        created_at: now,
      };
      this.insertEvent(event);

      this.broadcast({
        type: "nudge",
        serverNow: now,
        nudge: {
          id: event.id,
          fromUserId: attachment.userId,
          fromName,
          targetUserId,
          targetName,
          label,
          icon,
          createdAt: now,
        },
        event: this.formatEvent(event),
      });
      return;
    }

    if (data.type === "leave") {
      this.faceStates.delete(attachment.userId);
      this.ctx.storage.sql.exec("DELETE FROM members WHERE user_id = ?", attachment.userId);
      this.broadcast({
        type: "members",
        serverNow: now,
        members: this.readMembers(),
      });
      try {
        ws.close(1000, "Left room");
      } catch {
        // ignore
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.handleDisconnect(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.handleDisconnect(ws);
  }

  private handleDisconnect(ws: WebSocket): void {
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;
    if (!attachment?.userId) return;

    const remainingSockets = this.ctx.getWebSockets(attachment.userId).filter((s) => s !== ws);
    if (remainingSockets.length > 0) return;

    this.faceStates.delete(attachment.userId);
    const now = Date.now();
    this.ctx.storage.sql.exec(
      "UPDATE members SET online = 0, last_seen = ? WHERE user_id = ?",
      now,
      attachment.userId
    );
    this.broadcast({
      type: "members",
      serverNow: now,
      members: this.readMembers(),
    });
  }

  private insertEvent(event: EventRow): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO events (id, user_id, nickname, kind, text, amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      event.id,
      event.user_id,
      event.nickname,
      event.kind,
      event.text,
      event.amount,
      event.created_at
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY created_at DESC LIMIT 40)"
    );
  }

  private readRoomMeta(fallbackCode = "STUDY") {
    const rows = this.ctx.storage.sql.exec<{ key: string; value: string }>("SELECT key, value FROM room_meta").toArray();
    const meta: Record<string, string> = {};
    for (const r of rows) meta[r.key] = r.value;
    return {
      code: meta.code || fallbackCode,
      name: meta.name || `${meta.code || fallbackCode} 스터디룸`,
      createdAt: Number(meta.createdAt || Date.now()),
    };
  }

  private readMembers() {
    const rows = this.ctx.storage.sql
      .exec<MemberRow>("SELECT * FROM members ORDER BY online DESC, points DESC, last_seen DESC LIMIT 32")
      .toArray();
    return rows.map((r) => {
      let avatar: Record<string, unknown> = {};
      try {
        avatar = JSON.parse(r.avatar_json || "{}") as Record<string, unknown>;
      } catch {
        avatar = {};
      }
      return {
        userId: r.user_id,
        nickname: r.nickname,
        avatarColor: r.avatar_color,
        avatar,
        face: this.faceStates.get(r.user_id) || null,
        status: r.status,
        sessionType: r.session_type,
        deposit: r.deposit,
        remaining: r.remaining,
        loss: r.loss,
        points: r.points,
        streak: r.streak,
        startedAt: r.started_at,
        endsAt: r.ends_at,
        durationMs: r.duration_ms,
        awaySince: r.away_since,
        awayKind: r.away_kind,
        usedException: Boolean(r.used_exception),
        online: Boolean(r.online),
        lastSeen: r.last_seen,
      };
    });
  }

  private formatEvent(r: EventRow) {
    return {
      id: r.id,
      userId: r.user_id,
      nickname: r.nickname,
      kind: r.kind,
      text: r.text,
      amount: r.amount,
      createdAt: r.created_at,
    };
  }

  private readEvents() {
    const rows = this.ctx.storage.sql
      .exec<EventRow>("SELECT * FROM events ORDER BY created_at DESC LIMIT 30")
      .toArray();
    return rows.map((r) => this.formatEvent(r));
  }

  private sendToSocket(ws: WebSocket, payload: unknown): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // ignore
    }
  }

  private broadcast(payload: unknown): void {
    const text = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {
        // ignore
      }
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({ ok: true, time: Date.now() });
    }

    if (url.pathname === "/api/rooms" && request.method === "POST") {
      let body: { name?: string; code?: string } = {};
      try {
        body = (await request.json()) as { name?: string; code?: string };
      } catch {
        // ignore
      }
      const code = body.code ? sanitizeRoomCode(body.code) : generateRoomCode(6);
      const finalCode = code.length >= 3 ? code : generateRoomCode(6);
      const stub = env.FOCUS_ROOM.getByName(finalCode);
      const info = await stub.initRoom(finalCode, body.name || `${finalCode} 스터디룸`);
      return Response.json(info, { status: 201 });
    }

    const roomInfoMatch = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9_-]{2,16})$/);
    if (roomInfoMatch && request.method === "GET") {
      const code = sanitizeRoomCode(roomInfoMatch[1]);
      const stub = env.FOCUS_ROOM.getByName(code);
      const info = await stub.getRoomInfo(code);
      return Response.json(info);
    }

    const wsMatch = url.pathname.match(/^\/ws\/rooms\/([A-Za-z0-9_-]{2,16})$/);
    if (wsMatch) {
      const code = sanitizeRoomCode(wsMatch[1]);
      const stub = env.FOCUS_ROOM.getByName(code);
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set("code", code);
      return stub.fetch(new Request(forwardUrl.toString(), request));
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
