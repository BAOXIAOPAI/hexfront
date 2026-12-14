/**
 * 阶段三：Web Audio 轻量桌游音效。
 *
 * 零外部音频文件：全部由振荡器 + 极短噪声合成（木质轻响 / 柔和铃音）。
 *
 * 纪律：
 * - 环境没有 AudioContext（jsdom / 单测 / 老浏览器）或被自动播放策略拦截时静默降级，绝不抛错；
 * - 上下文只负责「被创建」，是否 running 由浏览器说了算；未 running 时丢弃本次声音，
 *   绝不排队 —— 否则恢复后会把积压的声音一串齐响；
 * - 静音状态持久化到 localStorage（默认开启音效），存取失败只在本次会话生效；
 * - 「什么时候响」不由本模块决定：main.ts 只在实时 STATE / OFFERS 推进时调用 play()，
 *   快照同步（WELCOME、空 events 的 STATE）不产生任何声音。
 */

import type { GameEvent } from '@hexfront/engine';

export type SoundName = 'dice' | 'gain' | 'build' | 'offer' | 'turn' | 'robber' | 'win';

export const SOUND_NAMES: readonly SoundName[] = [
  'dice', 'gain', 'build', 'offer', 'turn', 'robber', 'win',
];

/** 静音状态的 localStorage 键；'1' = 静音，其余（含不存在）= 开启 */
export const SOUND_STORAGE_KEY = 'hexfront:sound:muted';

/** 同一音效两次播放的最短间隔：两条紧挨着的广播不会叠成一声爆音 */
export const SOUND_MIN_GAP_MS = 80;

const MASTER_GAIN = 0.5;

export interface SoundStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SoundPlayerOptions {
  /** 注入存储（测试用）；缺省读 globalThis.localStorage，缺失或抛错时按「未静音」处理 */
  storage?: SoundStorage | null;
  /** 注入 AudioContext 工厂（测试用）；缺省读 globalThis.AudioContext / webkitAudioContext */
  contextFactory?: (() => AudioContext | null) | null;
  /** 注入时钟（测试用） */
  now?: () => number;
}

export function readMuted(storage: SoundStorage | null): boolean {
  try {
    return storage?.getItem(SOUND_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeMuted(storage: SoundStorage | null, muted: boolean): void {
  try {
    storage?.setItem(SOUND_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    /* 隐私模式等场景存不了：本次会话内仍然生效 */
  }
}

function defaultStorage(): SoundStorage | null {
  try {
    const ls = (globalThis as { localStorage?: SoundStorage }).localStorage;
    return ls && typeof ls.getItem === 'function' && typeof ls.setItem === 'function' ? ls : null;
  } catch {
    return null;
  }
}

function defaultContextFactory(): AudioContext | null {
  try {
    const g = globalThis as {
      AudioContext?: new () => AudioContext;
      webkitAudioContext?: new () => AudioContext;
    };
    const Ctor = g.AudioContext ?? g.webkitAudioContext;
    return typeof Ctor === 'function' ? new Ctor() : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- 合成

interface ToneSpec {
  freq: number;
  /** 滑音终点频率（可选） */
  to?: number;
  type?: OscillatorType;
  /** 相对当前时刻的延迟（秒） */
  at?: number;
  attack?: number;
  decay?: number;
  peak?: number;
}

interface ClickSpec {
  freq: number;
  q?: number;
  at?: number;
  attack?: number;
  decay?: number;
  peak?: number;
}

type Recipe = (ctx: AudioContext, out: AudioNode, noise: AudioBuffer) => void;

/** 指数包络：起音快、衰减平滑，首尾都落在 0.0001，不产生爆音 */
function envelope(param: AudioParam, t0: number, attack: number, peak: number, decay: number): void {
  param.setValueAtTime(0.0001, t0);
  param.exponentialRampToValueAtTime(peak, t0 + attack);
  param.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
}

function tone(ctx: AudioContext, out: AudioNode, s: ToneSpec): void {
  const attack = s.attack ?? 0.006;
  const decay = s.decay ?? 0.12;
  const t0 = ctx.currentTime + (s.at ?? 0);
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = s.type ?? 'sine';
  osc.frequency.setValueAtTime(s.freq, t0);
  if (s.to !== undefined) osc.frequency.exponentialRampToValueAtTime(s.to, t0 + attack + decay);
  envelope(gain.gain, t0, attack, s.peak ?? 0.18, decay);
  osc.connect(gain);
  gain.connect(out);
  osc.start(t0);
  osc.stop(t0 + attack + decay + 0.03);
}

/** 木质/骨牌式轻响：带通滤波后的极短噪声 */
function click(ctx: AudioContext, out: AudioNode, noise: AudioBuffer, s: ClickSpec): void {
  const attack = s.attack ?? 0.002;
  const decay = s.decay ?? 0.04;
  const t0 = ctx.currentTime + (s.at ?? 0);
  const src = ctx.createBufferSource();
  src.buffer = noise;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(s.freq, t0);
  filter.Q.setValueAtTime(s.q ?? 1.4, t0);
  const gain = ctx.createGain();
  envelope(gain.gain, t0, attack, s.peak ?? 0.2, decay);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(out);
  // 每次从噪声缓冲的不同位置起播，避免四声骰子听起来一模一样
  const span = Math.max(0, noise.duration - (attack + decay + 0.05));
  src.start(t0, Math.random() * span);
  src.stop(t0 + attack + decay + 0.03);
}

const RECIPES: Record<SoundName, Recipe> = {
  /** 掷骰：四下由高到低的木质轻响，最后一下落定 */
  dice(ctx, out, noise) {
    click(ctx, out, noise, { freq: 2300, decay: 0.03, peak: 0.22 });
    click(ctx, out, noise, { freq: 1700, decay: 0.03, peak: 0.18, at: 0.055 });
    click(ctx, out, noise, { freq: 2600, decay: 0.025, peak: 0.15, at: 0.105 });
    click(ctx, out, noise, { freq: 1250, decay: 0.05, peak: 0.2, at: 0.165 });
  },
  /** 获得资源：两声上行短音 */
  gain(ctx, out) {
    tone(ctx, out, { freq: 784, type: 'triangle', decay: 0.09, peak: 0.16 });
    tone(ctx, out, { freq: 1175, type: 'sine', decay: 0.15, peak: 0.13, at: 0.07 });
  },
  /** 建造 / 买发展卡：一声木块落桌 */
  build(ctx, out, noise) {
    tone(ctx, out, { freq: 330, to: 170, type: 'triangle', attack: 0.002, decay: 0.075, peak: 0.26 });
    click(ctx, out, noise, { freq: 1900, decay: 0.018, peak: 0.12 });
  },
  /** 收到报价：柔和的两声铃音 */
  offer(ctx, out) {
    tone(ctx, out, { freq: 988, type: 'sine', decay: 0.2, peak: 0.15 });
    tone(ctx, out, { freq: 1319, type: 'sine', decay: 0.22, peak: 0.11, at: 0.09 });
  },
  /** 轮到自己：两声提醒 */
  turn(ctx, out) {
    tone(ctx, out, { freq: 523, type: 'triangle', decay: 0.16, peak: 0.16 });
    tone(ctx, out, { freq: 784, type: 'triangle', decay: 0.24, peak: 0.16, at: 0.13 });
  },
  /** 掷 7 / 强盗移动：一声低沉的闷响 */
  robber(ctx, out, noise) {
    tone(ctx, out, { freq: 150, to: 62, type: 'sine', attack: 0.004, decay: 0.24, peak: 0.32 });
    click(ctx, out, noise, { freq: 420, q: 0.8, decay: 0.09, peak: 0.1 });
  },
  /** 终局胜利：四声上行琶音 + 高八度泛音 */
  win(ctx, out) {
    [523, 659, 784, 1047].forEach((freq, i) => {
      tone(ctx, out, { freq, type: 'triangle', decay: i === 3 ? 0.5 : 0.22, peak: 0.17, at: i * 0.11 });
    });
    tone(ctx, out, { freq: 2093, type: 'sine', decay: 0.45, peak: 0.05, at: 0.33 });
  },
};

// ---------------------------------------------------------------- 事件 → 音效

/**
 * 一次实时 STATE 推进该响哪些音效（纯函数，单测直接覆盖）。
 *
 * - 桌面公共事件（掷骰、掷 7、强盗移动、终局）全员都听得到；
 * - 获得资源与建造只响自己的，避免八人局里每掷一次骰子响成一片；
 * - 摆位阶段「轮到我」不在事件里（只有下一步的 setup.seat），由前后两个摆位者比较得出。
 *
 * events 为空（重连 / 初次加载的快照同步）时恒返回空数组 —— 快照永远不会误播。
 */
export function soundCues(
  events: readonly GameEvent[],
  viewer: number,
  nextSetupSeat: number | null = null,
  prevSetupSeat: number | null = null,
): SoundName[] {
  if (events.length === 0) return [];
  const cues: SoundName[] = [];
  const add = (name: SoundName): void => { if (!cues.includes(name)) cues.push(name); };
  for (const ev of events) {
    switch (ev.type) {
      case 'DICE_ROLLED': add('dice'); break;
      case 'SEVEN_ROLLED':
      case 'ROBBER_MOVED': add('robber'); break;
      case 'GAME_WON': add('win'); break;
      case 'RESOURCES_GAINED': if (ev.player === viewer) add('gain'); break;
      case 'SETUP_PLACED':
      case 'ROAD_BUILT':
      case 'SETTLEMENT_BUILT':
      case 'CITY_BUILT':
      case 'DEV_CARD_BOUGHT': if (ev.player === viewer) add('build'); break;
      case 'TURN_BEGUN': if (ev.player === viewer) add('turn'); break;
      default: break;
    }
  }
  if (nextSetupSeat === viewer && prevSetupSeat !== viewer) add('turn');
  return cues;
}

// ---------------------------------------------------------------- 播放器

export class SoundPlayer {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private mutedNow: boolean;
  private readonly lastAt = new Map<SoundName, number>();
  private readonly storage: SoundStorage | null;
  private readonly makeContext: () => AudioContext | null;
  private readonly now: () => number;

  constructor(opts: SoundPlayerOptions = {}) {
    this.storage = opts.storage === undefined ? defaultStorage() : opts.storage;
    this.makeContext = opts.contextFactory === undefined || opts.contextFactory === null
      ? defaultContextFactory
      : opts.contextFactory;
    this.now = opts.now ?? (() => Date.now());
    this.mutedNow = readMuted(this.storage);
  }

  get muted(): boolean {
    return this.mutedNow;
  }

  /** 切换静音并持久化；返回切换后的静音状态 */
  toggle(): boolean {
    return this.setMuted(!this.mutedNow);
  }

  setMuted(muted: boolean): boolean {
    this.mutedNow = muted;
    writeMuted(this.storage, muted);
    // 已经排程的声音也立刻掐掉
    try {
      if (this.master) this.master.gain.value = muted ? 0 : MASTER_GAIN;
    } catch {
      /* 上下文异常不影响开关本身 */
    }
    return this.mutedNow;
  }

  /**
   * 在用户手势里调用（pointerdown / keydown）：提前建好并解锁 AudioContext。
   * 自动播放策略要求首次出声必须发生在手势里；没有手势时这里什么都不做，绝不抛错。
   */
  unlock(): void {
    if (this.mutedNow) return;
    const ctx = this.ensureContext();
    if (ctx) this.resume(ctx);
  }

  /** 播放一个音效。返回是否真的排了程；任何失败都静默降级，绝不抛错 */
  play(name: SoundName): boolean {
    try {
      if (this.mutedNow || !SOUND_NAMES.includes(name)) return false;
      const t = this.now();
      const last = this.lastAt.get(name);
      if (last !== undefined && Math.abs(t - last) < SOUND_MIN_GAP_MS) return false;
      const ctx = this.ensureContext();
      if (!ctx || !this.master) return false;
      if (ctx.state !== 'running') {
        // 未解锁：只尝试恢复，本次声音直接丢弃（不排队，避免恢复后一串齐响）
        this.resume(ctx);
        return false;
      }
      RECIPES[name](ctx, this.master, this.noiseBuffer(ctx));
      this.lastAt.set(name, t);
      return true;
    } catch {
      return false;
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    let ctx: AudioContext | null = null;
    try {
      ctx = this.makeContext();
    } catch {
      return null;
    }
    if (!ctx) return null;
    try {
      const master = ctx.createGain();
      master.gain.value = this.mutedNow ? 0 : MASTER_GAIN;
      master.connect(ctx.destination);
      this.master = master;
      this.ctx = ctx;
    } catch {
      this.ctx = null;
      this.master = null;
      return null;
    }
    return ctx;
  }

  private resume(ctx: AudioContext): void {
    if (ctx.state === 'running' || typeof ctx.resume !== 'function') return;
    try {
      void Promise.resolve(ctx.resume()).catch(() => undefined);
    } catch {
      /* 策略拦截：保持静默 */
    }
  }

  private noiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noise && this.noise.sampleRate === ctx.sampleRate) return this.noise;
    const len = Math.max(1, Math.floor(ctx.sampleRate * 0.4));
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
    this.noise = buffer;
    return buffer;
  }
}
