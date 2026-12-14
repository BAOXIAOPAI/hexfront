/**
 * 文档 24 F1（前端侧）：CREATE / JOIN 两条链路的意图管理。
 *
 * 用真实 GameClient + 假 WebSocket，验证：
 * - intent='create' 首次建链发 CREATE（带人数），绝不发 JOIN；
 * - 收到 WELCOME 后降级为 join，重连只发 JOIN，绝不重复 CREATE；
 * - intent='join'（默认）只发 JOIN，绝不隐式创建；
 * - CREATE 失败（ROOM_EXISTS）不会被提前降级成 JOIN，用户可改名重试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION } from '@hexfront/protocol';
import { GameClient, type ClientHandlers } from '../src/net.js';

type Sent = Record<string, unknown>;

class FakeWS {
  static instances: FakeWS[] = [];
  static OPEN = 1;
  static CLOSED = 3;
  static CLOSING = 2;
  readyState = 1;
  sent: string[] = [];
  private listeners = new Map<string, ((ev: unknown) => void)[]>();

  constructor(public url: string) { FakeWS.instances.push(this); }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const l = this.listeners.get(type) ?? [];
    l.push(fn);
    this.listeners.set(type, l);
  }

  emit(type: string, ev: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }

  send(data: string): void { this.sent.push(data); }
  close(): void {
    this.readyState = FakeWS.CLOSED;
    this.emit('close');
  }

  get messages(): Sent[] { return this.sent.map((s) => JSON.parse(s) as Sent); }
}

let restoreGlobals: () => void;
let handlers: ClientHandlers & { messages: unknown[] };

beforeEach(() => {
  vi.useFakeTimers();
  FakeWS.instances = [];
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = { WebSocket: g['WebSocket'] };
  g['WebSocket'] = FakeWS;
  restoreGlobals = () => { g['WebSocket'] = saved.WebSocket; };
  handlers = {
    messages: [],
    onMessage: (m) => { handlers.messages.push(m); },
    onState: () => {},
    onFatal: () => {},
    onDrop: () => {},
  };
});

afterEach(() => {
  restoreGlobals();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function welcome(): string {
  return JSON.stringify({
    t: 'WELCOME', reconnectToken: 'test-seat', roomId: 'r1', seat: 0, capacity: 4, players: [], view: null,
    snapshot: { offers: [], version: 0, serverTime: 1, nextSendAt: {} },
    stateSeq: 0, lobby: null, map: null, timer: null, settings: { setupGrant: true },
  });
}

it('AI 与重赛复用发送闸门，核对中不排队重放', () => {
  const client = new GameClient('ws://x/ws', { roomId: 'r1', name: '甲' }, handlers);
  client.connect();
  const ws = FakeWS.instances[0]!;
  ws.emit('open');
  ws.emit('message', { data: welcome() });
  client.addBot();
  client.addBot(3);
  client.removeBot(1);
  client.rematch();
  expect(ws.messages.slice(1)).toEqual([
    { t: 'ADD_BOT' }, { t: 'ADD_BOT', count: 3 }, { t: 'REMOVE_BOT', seat: 1 }, { t: 'REMATCH' },
  ]);
  client.resume();
  client.rematch();
  expect(ws.messages.at(-1)?.t).toBe('PING');
  client.close();
});

describe('F1 · 前端 CREATE / JOIN 意图', () => {
  it('intent=create：首条消息是 CREATE 且带人数，不是 JOIN', () => {
    const c = new GameClient('ws://x/ws', { roomId: 'r1', name: '甲', players: 6, intent: 'create' }, handlers);
    c.connect();
    const ws = FakeWS.instances[0]!;
    ws.emit('open');
    const [first] = ws.messages;
    expect(first!.t).toBe('CREATE');
    expect(first).toMatchObject({ roomId: 'r1', name: '甲', players: 6, v: PROTOCOL_VERSION });
    expect(ws.messages.some((m) => m.t === 'JOIN')).toBe(false);
  });

  it('收到 WELCOME 后降级：重连只发 JOIN，绝不重复 CREATE', () => {
    const c = new GameClient('ws://x/ws', { roomId: 'r1', name: '甲', players: 6, intent: 'create' }, handlers);
    c.connect();
    const ws = FakeWS.instances[0]!;
    ws.emit('open');
    ws.emit('message', { data: welcome() });
    expect(c.state).toBe('open');

    // 重连（服务端断开）：新连接只应发 JOIN
    ws.readyState = FakeWS.CLOSED;
    ws.emit('close');
    vi.advanceTimersByTime(1000);
    const ws2 = FakeWS.instances[FakeWS.instances.length - 1]!;
    ws2.emit('open');
    const kinds = ws2.messages.map((m) => m.t);
    expect(kinds).toContain('JOIN');
    expect(kinds).not.toContain('CREATE');
    // JOIN 不带人数
    const join = ws2.messages.find((m) => m.t === 'JOIN')!;
    expect(join).not.toHaveProperty('players');
    expect(join.reconnectToken).toBe('test-seat');
  });

  it('刷新后自动读取本房间本昵称的凭证，其他房间、昵称和 CREATE 不携带', () => {
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    });
    function open(roomId: string, name: string, intent: 'join' | 'create' = 'join') {
      const c = new GameClient('ws://x/ws', { roomId, name, intent }, handlers);
      c.connect();
      const ws = FakeWS.instances.at(-1)!;
      ws.emit('open');
      return ws;
    }
    const original = open('r1', '甲');
    expect(original.messages[0]).not.toHaveProperty('reconnectToken');
    original.emit('message', { data: welcome() });
    original.close();
    expect(saved.size).toBe(1);
    const other = open('r1', '乙');
    expect(other.messages[0]).not.toHaveProperty('reconnectToken');
    other.emit('message', { data: JSON.stringify({ ...JSON.parse(welcome()), reconnectToken: 'other-seat' }) });
    expect(open('r1', '甲').messages[0]).toMatchObject({ t: 'JOIN', reconnectToken: 'test-seat' });
    expect(open('r1', '乙').messages[0]).toMatchObject({ t: 'JOIN', reconnectToken: 'other-seat' });
    expect(open('r2', '甲').messages[0]).not.toHaveProperty('reconnectToken');
    expect(open('r1', '甲', 'create').messages[0]).not.toHaveProperty('reconnectToken');
  });

  it('禁用本地存储时，当前页面断线仍可凭内存中的凭证恢复', () => {
    const denied = () => { throw new Error('storage unavailable'); };
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied });
    const c = new GameClient('ws://x/ws', { roomId: 'r1', name: '甲' }, handlers);
    c.connect();
    const first = FakeWS.instances[0]!;
    first.emit('open');
    first.emit('message', { data: welcome() });
    first.close();
    vi.advanceTimersByTime(1000);
    const second = FakeWS.instances[1]!;
    second.emit('open');
    expect(second.messages[0]).toMatchObject({ t: 'JOIN', reconnectToken: 'test-seat' });
  });

  it('intent=join（默认）：只发 JOIN，不隐式创建', () => {
    const c = new GameClient('ws://x/ws', { roomId: 'r1', name: '乙' }, handlers);
    c.connect();
    const ws = FakeWS.instances[0]!;
    ws.emit('open');
    const kinds = ws.messages.map((m) => m.t);
    expect(kinds).toEqual(['JOIN']);
    expect(ws.messages[0]).toMatchObject({ roomId: 'r1', name: '乙', v: PROTOCOL_VERSION });
    expect(ws.messages[0]).not.toHaveProperty('players');
  });

  it('CREATE 失败（ROOM_EXISTS）不会被提前降级，仍可改名重试创建', () => {
    const fatal: string[] = [];
    const h = { ...handlers, onFatal: (r: string) => fatal.push(r) };
    const c = new GameClient('ws://x/ws', { roomId: 'r1', name: '甲', players: 4, intent: 'create' }, h);
    c.connect();
    const ws = FakeWS.instances[0]!;
    ws.emit('open');
    ws.emit('message', { data: JSON.stringify({ t: 'JOIN_FAILED', reason: 'ROOM_EXISTS' }) });
    expect(fatal).toEqual(['ROOM_EXISTS']);
    expect(ws.messages.map((m) => m.t)).not.toContain('JOIN');
  });
});
