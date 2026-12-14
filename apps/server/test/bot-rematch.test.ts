import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyResources, tileVertexKeys, type GameEvent } from '@hexfront/engine';
import { HOST_GRACE_MS } from '../src/protocol.js';
import { Room, type RoomOptions } from '../src/room.js';
import { FakeSocket, findSetupSpot } from './helpers.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function table(options: RoomOptions = {}) {
  const room = new Room('ai', { seed: 'ai-test', botDelayMs: 10, ...options });
  const socket = new FakeSocket();
  const host = room.join('AI-1', socket);
  if (!host.ok) throw new Error(host.reason);
  return { room, socket, host };
}

function solo(options: RoomOptions = {}) {
  const fixture = table(options);
  const { room } = fixture;
  expect(room.addBot(0, 7)).toEqual({ ok: true });
  expect(room.setReady(0, true).ok).toBe(true);
  expect(room.start(0, room.lobbyConfig().configVersion).ok).toBe(true);
  return fixture;
}

function humanPlacement(room: Room) {
  expect(room.game!.setup?.seat).toBe(0);
  const spot = findSetupSpot(room, room.game!)!;
  expect(room.command(0, { type: 'PLACE_SETTLEMENT', seat: 0, ...spot }).ok).toBe(true);
}

function play(options: RoomOptions = {}) {
  const fixture = solo(options);
  humanPlacement(fixture.room);
  vi.advanceTimersByTime(60);
  humanPlacement(fixture.room);
  expect(fixture.room.game?.phase).toBe('play');
  return fixture;
}

function events(socket: FakeSocket): GameEvent[] {
  return socket.states.flatMap((s) => s.events);
}

describe('AI 席位', () => {
  it('房主添加、补满，不重名、不发凭证、不允许冒领及踢真人', () => {
    const { room, socket } = table();
    room.join('朋友', new FakeSocket());
    expect(room.addBot(1)).toEqual({ ok: false, reason: 'NOT_HOST' });
    expect(room.addBot(0, 0).ok).toBe(false);
    expect(room.addBot(0).ok).toBe(true);
    expect(room.lobbyPlayers()[2]).toEqual({ seat: 2, name: 'AI-2', isBot: true, connected: true, ready: true });
    expect(room.join('AI-2', new FakeSocket()).ok).toBe(false);
    expect(room.removeBot(1, 2)).toEqual({ ok: false, reason: 'NOT_HOST' });
    expect(room.removeBot(0, 1)).toEqual({ ok: false, reason: 'NOT_BOT' });
    expect(room.addBot(0, 99).ok).toBe(true);
    expect(room.addBot(0)).toEqual({ ok: false, reason: 'ROOM_FULL' });
    expect(room.lobbyConfig().actionOrder).toEqual([0, 1, 2, 3]);
    expect(JSON.stringify(socket.sent)).not.toContain('reconnectToken');
    room.setReady(0, true);
    room.rerollMap(0);
    expect(room.lobbyConfig().ready).toEqual([false, false, true, true]);
    expect(room.setReady(2, false).ok).toBe(false);
    room.leave(2);
    expect(room.lobbyPlayers()[2]?.connected).toBe(true);
    room.setReady(0, true);
    room.setReady(1, true);
    expect(room.start(0).ok).toBe(true);
    expect(room.addBot(0)).toEqual({ ok: false, reason: 'GAME_ALREADY_STARTED' });
    expect(room.removeBot(0, 2)).toEqual({ ok: false, reason: 'GAME_ALREADY_STARTED' });
    expect(room.command(2, { type: 'END_TURN', seat: 2 }).ok).toBe(false);
  });

  it('离线房主只移交真人，移除中间 AI 时房主和顺序一起前移，凭证仍匹配', () => {
    const { room, host } = table();
    room.addBot(0, 2);
    room.leave(0);
    vi.advanceTimersByTime(HOST_GRACE_MS);
    room.advanceClock();
    expect(room.lobbyConfig().hostSeat).toBe(0);
    const friend = room.join('乙', new FakeSocket());
    if (!friend.ok) throw new Error(friend.reason);
    room.advanceClock();
    expect(room.lobbyConfig().hostSeat).toBe(3);
    room.setOrder(3, [2, 3, 1, 0]);
    const version = room.lobbyConfig().configVersion;
    expect(room.removeBot(3, 1).ok).toBe(true);
    expect(room.lobbyConfig()).toMatchObject({ hostSeat: 2, actionOrder: [1, 2, 0], configVersion: version + 1 });
    room.leave(2);
    expect(room.join('乙', new FakeSocket(), host.reconnectToken).ok).toBe(false);
    expect(room.join('乙', new FakeSocket(), friend.reconnectToken)).toMatchObject({ ok: true, seat: 2 });
    expect(room.addBot(2).ok).toBe(true);
    expect(room.lobbyConfig().actionOrder).toEqual([1, 2, 0, 3]);
  });
});

describe('1 真人 + 3 AI 自动推进', () => {
  it('蛇形摆位每步只执行一次，三名 AI 掷骰后把回合交还真人', () => {
    const { room, socket } = solo();
    humanPlacement(room);
    vi.advanceTimersByTime(9);
    expect(room.game?.setup?.step).toBe(1);
    vi.advanceTimersByTime(51);
    expect(events(socket).filter((e) => e.type === 'SETUP_PLACED').map((e) => e.player)).toEqual([1, 2, 3, 3, 2, 1]);
    humanPlacement(room);
    expect(room.currentTimer).toBeNull();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect(room.command(0, { type: 'ROLL_DICE', seat: 0 }).ok).toBe(true);
    expect(room.command(0, { type: 'END_TURN', seat: 0 }).ok).toBe(true);
    vi.advanceTimersByTime(500);
    expect(events(socket).filter((e) => e.type === 'DICE_ROLLED').map((e) => e.player)).toEqual([1, 2, 3]);
    expect(room.game).toMatchObject({ current: 0, turn: 5, hasRolled: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('AI 掷七后跨座弃牌，等待真人，移到非己方地块并从有牌邻居抢劫', () => {
    const { room, socket } = play();
    const game = room.game!;
    game.players.forEach((p) => { p.resources = { ...emptyResources(), sheep: 9 }; });
    game.hasRolled = true;
    room.command(0, { type: 'END_TURN', seat: 0 });
    vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.99).mockReturnValue(0);
    vi.advanceTimersByTime(200);
    expect(room.game?.dice).toEqual([1, 6]);
    expect(room.game?.pendingDiscards).toEqual({ 0: 5 });
    expect(room.game?.players.slice(1).map((p) => p.resources.sheep)).toEqual([4, 4, 4]);
    expect(vi.getTimerCount()).toBe(0);
    expect(room.command(0, { type: 'DISCARD', seat: 0, resources: { sheep: 5 } }).ok).toBe(true);
    vi.advanceTimersByTime(10);
    const target = room.game!.robberTile;
    const adjacent = tileVertexKeys(room.board.geo, target).map((v) => room.game!.buildings[v]?.owner);
    const theft = events(socket).find((e) => e.type === 'CARD_STOLEN');
    expect(theft?.thief).toBe(1);
    expect(adjacent).toContain(theft!.victim);
    expect(adjacent).not.toContain(1);
    expect(room.game?.pendingRobber).toBe(false);
    vi.advanceTimersByTime(500);
    expect(room.game?.current).toBe(0);
  });

  it('建城优先，银行按同类四换一，后续修路建村并正常结束', () => {
    const { room, socket } = play();
    const game = room.game!;
    game.hasRolled = true;
    game.players[1]!.resources = { ...emptyResources(), ore: 3, wheat: 2, sheep: 4, wood: 1 };
    vi.spyOn(Math, 'random').mockReturnValue(0);
    room.command(0, { type: 'END_TURN', seat: 0 });
    vi.advanceTimersByTime(10);
    // 隔离骰子产出，使资源恰好够一次升级和一次银行补砖。
    room.game!.players[1]!.resources = { ...emptyResources(), ore: 3, wheat: 2, sheep: 4, wood: 1 };
    vi.advanceTimersByTime(30);
    expect(events(socket)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'CITY_BUILT', player: 1 }),
      expect.objectContaining({ type: 'BANK_TRADED', player: 1, give: 'sheep', get: 'brick', ratio: 4 }),
      expect.objectContaining({ type: 'ROAD_BUILT', player: 1 }),
    ]));
    room.game!.players[1]!.resources = { ...emptyResources(), wood: 5, brick: 5, sheep: 1, wheat: 1 };
    vi.advanceTimersByTime(500);
    expect(events(socket).some((e) => e.type === 'SETTLEMENT_BUILT' && e.player === 1)).toBe(true);
    expect(room.game?.current).toBe(0);
  });
});

describe('重赛与计时器', () => {
  it('仅终局房主允许重开，保留席位、设置、顺序与凭证，重置地图准备和报价', () => {
    const { room, socket, host } = play();
    expect(room.rematch(0)).toEqual({ ok: false, reason: 'GAME_NOT_ENDED' });
    const before = room.lobbyConfig();
    const original = room.map;
    const names = room.lobbyPlayers().map((p) => p.name);
    expect(room.makeOffer(0, 1, {}, { sheep: 1 }).ok).toBe(true);
    // 用引擎实际触发 10 分结算。
    for (const key of room.board.geo.vertexKeys.slice(0, 5)) room.game!.buildings[key] = { owner: 0, city: true };
    expect(room.command(0, { type: 'ROLL_DICE', seat: 0 }).ok).toBe(true);
    expect(room.endedAt).toBe(Date.now());
    expect(room.rematch(1)).toEqual({ ok: false, reason: 'NOT_HOST' });
    const seq = room.version;
    expect(room.rematch(0)).toEqual({ ok: true });
    expect(room.game).toBeNull();
    expect(room.endedAt).toBeNull();
    expect(room.currentTimer).toBeNull();
    expect(room.offerSnapshot).toMatchObject({ offers: [], nextSendAt: {} });
    expect(room.lobbyPlayers().map((p) => p.name)).toEqual(names);
    expect(room.map.kind).toBe(original.kind);
    expect(room.map.seed).not.toBe(original.seed);
    expect(room.lobbyConfig()).toMatchObject({
      ready: [false, true, true, true], actionOrder: before.actionOrder, configVersion: before.configVersion + 1,
    });
    expect(socket.sent.at(-1)).toMatchObject({ t: 'LOBBY', view: null, stateSeq: seq + 1 });
    expect(room.start(0, before.configVersion).ok).toBe(false);
    room.leave(0);
    expect(room.join('AI-1', socket, host.reconnectToken).ok).toBe(true);
    room.setReady(0, true);
    expect(room.start(0, room.lobbyConfig().configVersion).ok).toBe(true);
    expect(room.game?.setup?.step).toBe(0);
    humanPlacement(room);
    vi.advanceTimersByTime(10);
    expect(room.game?.setup?.step).toBe(2);
    room.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('地图生成失败时完整保留终局，重赛与销毁均清除未触发的 AI 动作和摆位截止时间', () => {
    const failed = solo({ mapFactory: () => null }).room;
    failed.game!.phase = 'ended';
    const old = failed.map;
    expect(failed.rematch(0)).toEqual({ ok: false, reason: 'BOARD_NOT_READY' });
    expect(failed.map).toBe(old);
    expect(failed.game?.phase).toBe('ended');
    for (const method of ['rematch', 'dispose'] as const) {
      const { room } = solo();
      humanPlacement(room);
      expect(vi.getTimerCount()).toBe(1);
      if (method === 'rematch') {
        room.game!.phase = 'ended';
        expect(room.rematch(0).ok).toBe(true);
      } else room.dispose();
      const seq = room.version;
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(1000);
      expect(room.version).toBe(seq);
      expect(room.currentTimer).toBeNull();
    }
  });
});
