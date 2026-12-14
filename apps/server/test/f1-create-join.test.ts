/**
 * 文档 24 F1：显式创建 / 加入分离、创建者即房主。
 *
 * 用真实 WebSocket 走 CREATE → JOIN 两段路径，不调用 RoomRegistry.getOrCreate。
 * 验收：加入不存在房间不产生房间；两人并发创建同名只有一人成功；随后加入者
 * 不抢房主；创建已有房间不静默加入；断线重连与既有房主移交不回归。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createAppServer, type AppServer } from '../src/server.js';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/protocol.js';

let app: AppServer;
let wsUrl = '';

beforeAll(async () => {
  app = createAppServer({ port: 0, host: '127.0.0.1', heartbeatMs: 0, capacity: 4 });
  const port = await app.listen();
  wsUrl = `ws://127.0.0.1:${port}/`;
});
afterAll(async () => { await app.close(); });

class C {
  readonly ws: WebSocket;
  private queue: ServerMessage[] = [];
  private waiters: { pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void;
    timer: ReturnType<typeof setTimeout> }[] = [];
  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (raw) => this.push(JSON.parse(raw.toString()) as ServerMessage));
  }
  static async connect(): Promise<C> {
    const ws = new WebSocket(`${wsUrl}?sharecode=f1`);
    await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    return new C(ws);
  }
  private push(msg: ServerMessage): void {
    const i = this.waiters.findIndex((w) => w.pred(msg));
    if (i >= 0) {
      const w = this.waiters.splice(i, 1)[0]!;
      clearTimeout(w.timer); w.resolve(msg); return;
    }
    this.queue.push(msg);
  }
  wait<T extends ServerMessage['t']>(t: T, timeout = 4000): Promise<Extract<ServerMessage, { t: T }>> {
    const pred = (m: ServerMessage): boolean => m.t === t;
    const hit = this.queue.findIndex(pred);
    if (hit >= 0) return Promise.resolve(this.queue.splice(hit, 1)[0]! as Extract<ServerMessage, { t: T }>);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等待 ${t} 超时`)), timeout);
      this.waiters.push({ pred, resolve: (m) => resolve(m as Extract<ServerMessage, { t: T }>), timer });
    });
  }
  send(obj: Record<string, unknown>): void { this.ws.send(JSON.stringify(obj)); }
  create(roomId: string, name: string, players = 4): void {
    this.send({ t: 'CREATE', roomId, name, v: PROTOCOL_VERSION, players });
  }
  join(roomId: string, name: string, reconnectToken?: string): void {
    this.send({ t: 'JOIN', roomId, name, v: PROTOCOL_VERSION, reconnectToken });
  }
  close(): void { this.ws.terminate(); }
}

describe('AI 与重赛 WebSocket 集成', () => {
  it('移除中间 AI 后连接跟随真人，双人补满开局，终局重连后双方回大厅', async () => {
    const host = await C.connect();
    const guest = await C.connect();
    guest.send({ t: 'ADD_BOT' });
    expect((await guest.wait('REJECT')).reason).toBe('NOT_SEATED');
    host.create('ai-mixed', '甲');
    const initial = await host.wait('WELCOME');
    await host.wait('LOBBY');
    host.send({ t: 'ADD_BOT' });
    expect((await host.wait('LOBBY')).players[1]?.isBot).toBe(true);
    guest.join('ai-mixed', '乙');
    expect((await guest.wait('WELCOME')).seat).toBe(2);
    await guest.wait('LOBBY');
    guest.send({ t: 'REMOVE_BOT', seat: 1 });
    expect((await guest.wait('REJECT')).reason).toBe('NOT_HOST');
    host.send({ t: 'REMOVE_BOT', seat: 1 });
    expect((await guest.wait('LOBBY')).seat).toBe(1);
    host.send({ t: 'ADD_BOT', count: 9 });
    const filled = await guest.wait('LOBBY');
    expect(filled.players.map((p) => p.name)).toEqual(['甲', '乙', 'AI-1', 'AI-2']);
    guest.send({ t: 'READY', ready: true });
    expect((await guest.wait('LOBBY_CONFIG')).lobby.ready).toEqual([false, true, true, true]);
    host.send({ t: 'READY', ready: true });
    expect((await guest.wait('LOBBY_CONFIG')).lobby.canStart).toBe(true);
    host.send({ t: 'START', configVersion: filled.lobby.configVersion });
    const start = await guest.wait('STATE');
    expect(start.view.me).toMatchObject({ index: 1, name: '乙' });
    const room = app.registry.get('ai-mixed')!;
    room.game!.phase = 'ended';
    room.game!.winner = 1;
    guest.send({ t: 'REMATCH' });
    expect((await guest.wait('REJECT')).reason).toBe('NOT_HOST');
    host.close();
    expect((await guest.wait('STATE')).view.phase).toBe('ended');
    const back = await C.connect();
    back.join('ai-mixed', '甲', initial.reconnectToken);
    expect(await back.wait('WELCOME')).toMatchObject({ lobby: null, hostSeat: 0, view: { phase: 'ended' } });
    back.send({ t: 'REMATCH' });
    for (const c of [guest, back]) {
      const lobby = await c.wait('LOBBY');
      expect(lobby).toMatchObject({ view: null, lobby: { ready: [false, false, true, true] } });
      expect(lobby.map.seed).not.toBe(filled.map.seed);
      c.close();
    }
  });
});

describe('F1 · 创建与加入严格分开', () => {
  it('JOIN 不存在的房间返回 ROOM_NOT_FOUND，且不会在 /health 里留下房间', async () => {
    const c = await C.connect();
    c.join('f1-ghost', '路人');
    const failed = await c.wait('JOIN_FAILED');
    expect(failed.reason).toBe('ROOM_NOT_FOUND');

    const health = await (await fetch(`http://127.0.0.1:${(app.httpServer.address() as { port: number }).port}/health`)).json() as { rooms: { id: string }[] };
    expect(health.rooms.some((r) => r.id === 'f1-ghost')).toBe(false);
    c.close();
  });

  it('CREATE 成功者是房主（hostSeat=自己的 seat）；随后 JOIN 者不抢房主', async () => {
    const a = await C.connect();
    a.create('f1-host', '房主', 4);
    const wa = await a.wait('WELCOME');
    expect(wa.seat).toBe(0);
    // CREATE 会推 LOBBY（含房主配置）
    const lobbyA = await a.wait('LOBBY');
    expect(lobbyA.lobby.hostSeat).toBe(0);

    const b = await C.connect();
    b.join('f1-host', '客人');
    const wb = await b.wait('WELCOME');
    expect(wb.seat).toBe(1);
    const lobbyB = await b.wait('LOBBY');
    expect(lobbyB.lobby.hostSeat).toBe(0);   // 加入者不抢房主
    expect(wa.reconnectToken).toEqual(expect.any(String));
    expect(wb.reconnectToken).toEqual(expect.any(String));
    expect(wb.reconnectToken).not.toBe(wa.reconnectToken);
    expect(JSON.stringify(wb)).not.toContain(wa.reconnectToken);
    expect(JSON.stringify([lobbyA, lobbyB, wa.players, wb.players])).not.toContain('reconnectToken');
    a.close(); b.close();
  });

  it('创建重名房间返回 ROOM_EXISTS，不会静默加入', async () => {
    const a = await C.connect();
    a.create('f1-dup', '甲', 4);
    await a.wait('WELCOME');

    const b = await C.connect();
    b.create('f1-dup', '乙', 6);
    const failed = await b.wait('JOIN_FAILED');
    expect(failed.reason).toBe('ROOM_EXISTS');
    // 乙没有被入座（没有 WELCOME）
    expect(b.ws.readyState).toBe(b.ws.OPEN);
    a.close(); b.close();
  });

  it('两人并发 CREATE 同名房间只有一人成功（原子创建）', async () => {
    const a = await C.connect();
    const b = await C.connect();
    const first = (c: C): Promise<string> => Promise.race([
      c.wait('WELCOME').then(() => 'welcome'),
      c.wait('JOIN_FAILED').then((m) => m.reason),
    ]);
    a.create('f1-race', '甲', 4);
    b.create('f1-race', '乙', 4);
    const [ra, rb] = await Promise.all([first(a), first(b)]);
    expect(ra === 'welcome' || rb === 'welcome').toBe(true);
    expect([ra, rb].filter((r) => r === 'welcome')).toHaveLength(1);
    expect([ra, rb]).toContain('ROOM_EXISTS');
    a.close(); b.close();
  });

  it('旧客户端把 players 混进 JOIN 不会隐式创建，也不会改人数', async () => {
    const c = await C.connect();
    c.send({ t: 'JOIN', roomId: 'f1-legacy', name: '甲', v: PROTOCOL_VERSION, players: 8 });
    expect((await c.wait('JOIN_FAILED')).reason).toBe('ROOM_NOT_FOUND');

    const a = await C.connect();
    a.create('f1-legacy', '房主', 4);
    await a.wait('WELCOME');
    const lobby = await a.wait('LOBBY');
    expect(lobby.lobby.targetPlayers).toBe(4);
    a.close(); c.close();
  });

  it('房主断线重连回到原座位且仍是房主（既有移交规则不回归）', async () => {
    const a = await C.connect();
    a.create('f1-reconnect', '房主', 4);
    const first = await a.wait('WELCOME');
    const guest = await C.connect();
    guest.join('f1-reconnect', '客人');
    await guest.wait('WELCOME');
    await guest.wait('LOBBY');
    a.close();
    // 以广播的离线状态为准，避免依赖固定等待时间。
    expect((await guest.wait('LOBBY')).players[0]?.connected).toBe(false);
    const back = await C.connect();
    back.join('f1-reconnect', '房主');
    expect((await back.wait('JOIN_FAILED')).reason).toBe('NAME_TAKEN');
    back.join('f1-reconnect', '房主', 'wrong-seat-token');
    expect((await back.wait('JOIN_FAILED')).reason).toBe('NAME_TAKEN');
    back.join('f1-reconnect', '房主', first.reconnectToken);
    guest.close();
    const w = await back.wait('WELCOME');
    expect(w.seat).toBe(0);
    const lobby = await back.wait('LOBBY');
    expect(lobby.lobby.hostSeat).toBe(0);
    back.close();
  });
});
