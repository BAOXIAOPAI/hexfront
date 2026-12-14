import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameEvent } from '@hexfront/engine';
import {
  SOUND_MIN_GAP_MS, SOUND_NAMES, SOUND_STORAGE_KEY, SoundPlayer, soundCues, type SoundName,
} from '../src/sound.js';

const g = globalThis as unknown as Record<string, unknown>;
const saved: Record<string, unknown> = {};

class MemoryStorage {
  data = new Map<string, string>();
  getItem(key: string): string | null { return this.data.get(key) ?? null; }
  setItem(key: string, value: string): void { this.data.set(key, value); }
}

function fakeContext(state: AudioContextState = 'running') {
  const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });
  const ctx = {
    state,
    currentTime: 0,
    sampleRate: 8000,
    destination: {},
    resume: vi.fn(() => Promise.resolve()),
    createGain: () => ({ gain: param(), connect: vi.fn() }),
    createOscillator: () => ({ type: 'sine', frequency: param(), connect: vi.fn(), start: vi.fn(), stop: vi.fn() }),
    createBiquadFilter: () => ({ type: 'bandpass', frequency: param(), Q: param(), connect: vi.fn() }),
    createBufferSource: () => ({ buffer: null as unknown, connect: vi.fn(), start: vi.fn(), stop: vi.fn() }),
    createBuffer: (_c: number, length: number, rate: number) => ({
      duration: length / rate, sampleRate: rate, getChannelData: () => new Float32Array(length),
    }),
  };
  return ctx;
}

beforeEach(() => {
  for (const key of ['localStorage', 'AudioContext', 'webkitAudioContext']) saved[key] = g[key];
  delete g['localStorage']; delete g['AudioContext']; delete g['webkitAudioContext'];
});
afterEach(() => {
  for (const key of Object.keys(saved)) {
    if (saved[key] === undefined) delete g[key]; else g[key] = saved[key];
  }
});

describe('音效合成', () => {
  it('七种音效都能排程，上下文只创建一次', () => {
    const ctx = fakeContext();
    let now = 0;
    const player = new SoundPlayer({ storage: new MemoryStorage(), contextFactory: () => ctx as never, now: () => now });
    for (const name of SOUND_NAMES) {
      expect(player.play(name)).toBe(true);
      now += SOUND_MIN_GAP_MS;
    }
    expect(SOUND_NAMES).toEqual(['dice', 'gain', 'build', 'offer', 'turn', 'robber', 'win']);
  });

  it('默认开启音效，切换静音后持久化到 hexfront:sound:muted，重新加载后仍生效', () => {
    const storage = new MemoryStorage();
    const first = new SoundPlayer({ storage, contextFactory: () => null });
    expect(first.muted).toBe(false);
    expect(first.toggle()).toBe(true);
    expect(storage.getItem(SOUND_STORAGE_KEY)).toBe('1');
    expect(new SoundPlayer({ storage, contextFactory: () => null }).muted).toBe(true);
    expect(first.toggle()).toBe(false);
    expect(storage.getItem(SOUND_STORAGE_KEY)).toBe('0');
    expect(new SoundPlayer({ storage, contextFactory: () => null }).muted).toBe(false);
  });

  it('没有 AudioContext、存储不可用或创建失败时静默降级，不抛错', () => {
    const player = new SoundPlayer();
    expect(() => player.unlock()).not.toThrow();
    expect(player.play('dice')).toBe(false);
    g['localStorage'] = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    const blocked = new SoundPlayer({ contextFactory: () => { throw new Error('blocked'); } });
    expect(blocked.muted).toBe(false);
    expect(() => blocked.toggle()).not.toThrow();
    expect(() => blocked.play('win')).not.toThrow();
  });

  it('自动播放策略未解锁时不排队，恢复后也不会补播一串', () => {
    const ctx = fakeContext('suspended');
    const player = new SoundPlayer({ storage: new MemoryStorage(), contextFactory: () => ctx as never });
    expect(player.play('dice')).toBe(false);
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    (ctx as { state: string }).state = 'running';
    expect(player.play('gain')).toBe(true);
  });

  it('静音时不出声且不创建上下文；恢复后重新排程', () => {
    const factory = vi.fn(() => fakeContext() as never);
    const player = new SoundPlayer({ storage: new MemoryStorage(), contextFactory: factory });
    player.setMuted(true);
    expect(player.play('build')).toBe(false);
    expect(factory).not.toHaveBeenCalled();
    player.setMuted(false);
    expect(player.play('build')).toBe(true);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('同一音效在最小间隔内不重复播放，未知名称被忽略', () => {
    let now = 0;
    const player = new SoundPlayer({ storage: new MemoryStorage(), contextFactory: () => fakeContext() as never, now: () => now });
    expect(player.play('offer')).toBe(true);
    now += SOUND_MIN_GAP_MS - 1;
    expect(player.play('offer')).toBe(false);
    expect(player.play('turn')).toBe(true);
    now += 1;
    expect(player.play('offer')).toBe(true);
    expect(player.play('nope' as SoundName)).toBe(false);
  });
});

describe('实时推进才触发音效', () => {
  const ev = <T extends GameEvent>(e: T): T => e;
  const dice = ev({ type: 'DICE_ROLLED', player: 1, dice: [3, 4], sum: 7 });
  const seven = ev({ type: 'SEVEN_ROLLED', player: 1 });
  const mine = ev({ type: 'RESOURCES_GAINED', player: 0, resources: { wood: 1 } });
  const theirs = ev({ type: 'RESOURCES_GAINED', player: 2, resources: { wood: 1 } });
  const road = ev({ type: 'ROAD_BUILT', player: 0, edge: 'a|b' });
  const city = ev({ type: 'CITY_BUILT', player: 1, vertex: '0,0' });
  const dev = ev({ type: 'DEV_CARD_BOUGHT', player: 0, count: 1 });
  const robber = ev({ type: 'ROBBER_MOVED', player: 1, from: '0,0', to: '1,0' });
  const won = ev({ type: 'GAME_WON', player: 3, score: 10 });
  const begun = ev({ type: 'TURN_BEGUN', player: 0, turn: 2 });
  const ended = ev({ type: 'TURN_ENDED', player: 1 });

  it('空事件列表（快照同步与重连）不产生任何音效', () => {
    expect(soundCues([], 0, 0, 1)).toEqual([]);
    expect(soundCues([], 0, null, null)).toEqual([]);
  });

  it('公共事件全员可闻，私有事件只对本人', () => {
    expect(soundCues([dice, seven, robber, won], 0)).toEqual(['dice', 'robber', 'win']);
    expect(soundCues([mine, road, dev], 0)).toEqual(['gain', 'build']);
    expect(soundCues([theirs, city, ended], 0)).toEqual([]);
    expect(soundCues([theirs, city], 2)).toEqual(['gain']); // 城市是别人的，只听到自己的收益
    expect(soundCues([begun], 0)).toEqual(['turn']);
    expect(soundCues([begun], 1)).toEqual([]);
  });

  it('同一次推进里每种音效最多一次', () => {
    expect(soundCues([dice, dice, mine, mine], 0)).toEqual(['dice', 'gain']);
  });

  it('摆位轮到自己时提醒一次，轮不到或仍在等别人时不提醒', () => {
    expect(soundCues([ev({ type: 'SETUP_PLACED', player: 3, vertex: '0,0', edge: 'a|b', round: 1 })], 0, 0, 3)).toEqual(['turn']);
    expect(soundCues([ev({ type: 'SETUP_PLACED', player: 1, vertex: '0,0', edge: 'a|b', round: 1 })], 0, 1, 3)).toEqual([]);
    expect(soundCues([ev({ type: 'SETUP_PLACED', player: 0, vertex: '0,0', edge: 'a|b', round: 2 })], 0, 0, 0)).toEqual(['build']);
    // 摆位收尾：引擎同时给出 SETUP_COMPLETED 与 TURN_BEGUN，首回合提醒来自后者
    const finished = [ev({ type: 'SETUP_COMPLETED', firstPlayer: 0 }), ev({ type: 'TURN_BEGUN', player: 0, turn: 1 })];
    expect(soundCues(finished, 0, null, 0)).toEqual(['turn']);
    expect(soundCues(finished, 1, null, 0)).toEqual([]);
  });
});
