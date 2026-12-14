import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomRegistry, type Room } from '../src/room.js';
import { createAppServer } from '../src/server.js';
import { FakeSocket, driveSetup, FIXTURE_ROOM_OPTIONS, findSetupSpot } from './helpers.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => vi.useRealTimers());

function finish(room: Room) {
  driveSetup(room);
  for (const key of room.board.geo.vertexKeys.slice(0, 5)) room.game!.buildings[key] = { owner: 0, city: true };
  expect(room.command(0, { type: 'ROLL_DICE', seat: 0 }).ok).toBe(true);
  expect(room.game?.phase).toBe('ended');
}

describe('房间生命周期', () => {
  it('在线真人免回收，断线重新起算，重连延续原座，只有 AI 在线也会过期', () => {
    const registry = new RoomRegistry({ sweepIntervalMs: 10, emptyTtlMs: 100 });
    const room = registry.getOrCreate('idle')!;
    const join = room.join('真人', new FakeSocket());
    if (!join.ok) throw new Error(join.reason);
    room.addBot(0, 3);
    vi.advanceTimersByTime(200);
    expect(registry.size).toBe(1);
    room.setReady(0, true);
    expect(room.lastActiveAt).toBe(200);
    room.leave(0);
    vi.advanceTimersByTime(90);
    expect(room.join('真人', new FakeSocket(), join.reconnectToken).ok).toBe(true);
    vi.advanceTimersByTime(100);
    expect(registry.get('idle')).toBe(room);
    room.leave(0);
    expect(room.hasOnlineHuman).toBe(false);
    vi.advanceTimersByTime(99);
    expect(registry.size).toBe(1);
    vi.advanceTimersByTime(1);
    expect(registry.size).toBe(0);
    registry.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('容量满时同步扫描，使用注入时钟，保留未过期房并释放过期名额', () => {
    let now = 0;
    const registry = new RoomRegistry({ now: () => now, maxRooms: 1, emptyTtlMs: 10 });
    const room = registry.getOrCreate('old')!;
    const dispose = vi.spyOn(room, 'dispose');
    now = 9;
    expect(registry.create('new')).toEqual({ ok: false, reason: 'ROOM_LIMIT' });
    now = 10;
    expect(registry.create('new').ok).toBe(true);
    expect(dispose).toHaveBeenCalledOnce();
    expect(registry.get('old')).toBeUndefined();
    now = 20;
    expect(registry.create('new').ok).toBe(true);
    registry.dispose();
  });

  it('终局按首次结束时间清理，重连不续期，重赛后的大厅不受旧期限影响', () => {
    const registry = new RoomRegistry({ ...FIXTURE_ROOM_OPTIONS, capacity: 2, endedTtlMs: 100, sweepIntervalMs: 10 });
    const close = vi.fn();
    for (const name of ['rematch', 'expired']) {
      const room = registry.getOrCreate(name)!;
      room.join('甲', { send() {}, close });
      const guest = room.join('乙', new FakeSocket());
      if (!guest.ok) throw new Error(guest.reason);
      finish(room);
      if (name === 'expired') {
        room.leave(1);
        vi.advanceTimersByTime(10);
        expect(room.join('乙', new FakeSocket(), guest.reconnectToken).ok).toBe(true);
        expect(room.lastActiveAt).toBe(10);
      }
      expect(room.endedAt).toBe(0);
    }
    vi.advanceTimersByTime(80);
    expect(registry.size).toBe(2);
    const ended = registry.get('expired')!;
    ended.sync();
    expect(ended.endedAt).toBe(0);
    expect(registry.get('rematch')!.rematch(0).ok).toBe(true);
    vi.advanceTimersByTime(10);
    expect(registry.get('expired')).toBeUndefined();
    expect(ended.game).toBeNull();
    expect(close).toHaveBeenCalledOnce();
    expect(registry.get('rematch')!.endedAt).toBeNull();
    registry.dispose();
  });

  it('到期即注销选地时钟、报价冷却与 AI 回调，旧房间无法影响同名新房', () => {
    const registry = new RoomRegistry({ emptyTtlMs: 30, sweepIntervalMs: 10, botDelayMs: 100 });
    const old = registry.getOrCreate('solo')!;
    old.join('甲', new FakeSocket());
    old.addBot(0, 3);
    old.setReady(0, true);
    old.start(0);
    old.command(0, { type: 'PLACE_SETTLEMENT', seat: 0, ...findSetupSpot(old, old.game!)! });
    expect(old.makeOffer(0, 1, { wood: 1 }, {}).ok).toBe(true);
    expect(vi.getTimerCount()).toBe(2);
    old.leave(0);
    vi.advanceTimersByTime(30);
    expect(old.currentTimer).toBeNull();
    expect(old.offerSnapshot).toMatchObject({ offers: [], nextSendAt: {} });
    expect(vi.getTimerCount()).toBe(1);
    const next = registry.getOrCreate('solo')!;
    next.join('乙', new FakeSocket());
    vi.advanceTimersByTime(200);
    expect(next).not.toBe(old);
    expect(next.game).toBeNull();
    expect(old.game).toBeNull();
    registry.dispose();
  });

  it('关闭服务释放扫描定时器和所有房间', async () => {
    const app = createAppServer({ heartbeatMs: 0 });
    app.registry.getOrCreate('cleanup');
    expect(vi.getTimerCount()).toBe(1);
    await app.close();
    expect(app.registry.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
