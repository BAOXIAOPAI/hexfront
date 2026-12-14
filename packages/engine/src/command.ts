import type { GameState } from './state.js';
import type { GameEvent } from './events.js';
import { RESOURCES, type Resource, type ResourceCount } from './types.js';

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isResource(value: unknown): value is Resource {
  return typeof value === 'string' && RESOURCES.some((r) => r === value);
}

/** v4 的袋子可以只写部分资源，也允许零对价。已写入的每一项都必须合法。 */
export function isResourceBag(value: unknown): value is Partial<ResourceCount> {
  return isPlainRecord(value) && Object.entries(value).every(([key, n]) =>
    isResource(key) && typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);
}

export function isDice(value: unknown): value is [number, number] {
  const die = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 6;
  return Array.isArray(value) && value.length === 2 && die(value[0]) && die(value[1]);
}

export function isPlentySelection(value: unknown): value is [Resource, Resource] {
  return Array.isArray(value) && value.length === 2 && isResource(value[0]) && isResource(value[1]);
}

/** 协议只校验两个端点的格式，当前地图上的边由引擎核对。 */
export function isEdgeKey(value: unknown): value is string {
  return typeof value === 'string' && /^-?\d+,-?\d+\|-?\d+,-?\d+$/.test(value);
}

export function isRoadSelection(value: unknown): value is [string] | [string, string] {
  return Array.isArray(value) && (value.length === 1 || value.length === 2)
    && isEdgeKey(value[0]) && (value.length === 1 || isEdgeKey(value[1]));
}

/** 玩家意图。可能非法，需经引擎裁决。 */
export type Command =
  | { type: 'PLACE_SETTLEMENT'; seat: number; vertex: string; edge: string }
  | { type: 'ROLL_DICE'; seat: number; dice?: [number, number] }
  | { type: 'BUILD_ROAD'; seat: number; edge: string }
  | { type: 'BUILD_SETTLEMENT'; seat: number; vertex: string }
  | { type: 'BUILD_CITY'; seat: number; vertex: string }
  | { type: 'BUY_DEV_CARD'; seat: number }
  | { type: 'PLAY_KNIGHT'; seat: number; tile: string; stealFrom?: number }
  | { type: 'PLAY_MONOPOLY'; seat: number; resource: Resource }
  | { type: 'PLAY_PLENTY'; seat: number; resources: [Resource, Resource] }
  | { type: 'PLAY_ROAD_BUILDING'; seat: number; edges: [string, string?] }
  | { type: 'TRADE_PLAYER'; seat: number; withPlayer: number; give: Partial<ResourceCount>; get: Partial<ResourceCount> }
  /**
   * F5：银行严格 4 张同类换 1 张指定资源；不因玩家拥有港口自动降比例。
   * give = 交出的同类资源，get = 想要的资源，二者不能相同。
   */
  | { type: 'TRADE_BANK'; seat: number; give: Resource; get: Resource }
  /**
   * F5：自有港口兑换。port 为港口边 key（与 view.ports[].edge 一致），
   * 服务端依据该边端点上的己方村庄/城市判所有权（道路不算）。
   * 通用港：give 任意组合恰好 3 张；专用港：give 只能含对应资源恰好 2 张。
   * get 为换入的 1 张指定资源。
   */
  | { type: 'TRADE_PORT'; seat: number; port: string; give: Partial<ResourceCount>; get: Resource }
  | { type: 'DISCARD'; seat: number; resources: Partial<ResourceCount> }
  | { type: 'MOVE_ROBBER'; seat: number; tile: string; stealFrom?: number }
  | { type: 'END_TURN'; seat: number };

export type RejectReason =
  | 'WRONG_PHASE'
  | 'NOT_YOUR_TURN'
  | 'UNKNOWN_VERTEX'
  | 'UNKNOWN_EDGE'
  | 'UNKNOWN_TILE'
  | 'OCCUPIED'
  | 'TOO_CLOSE'
  | 'EDGE_TAKEN'
  | 'EDGE_NOT_ADJACENT'
  | 'ALREADY_ROLLED'
  | 'NOT_YET_ROLLED'
  | 'BAD_DICE'
  | 'INSUFFICIENT_RESOURCES'
  | 'BUILD_LIMIT'
  | 'NOT_CONNECTED'
  | 'NOT_YOUR_BUILDING'
  | 'NOT_A_VILLAGE'
  | 'CARD_NOT_AVAILABLE'
  | 'DEV_ALREADY_PLAYED'
  | 'DECK_EMPTY'
  | 'INVALID_TARGET'
  | 'ROBBER_SAME_TILE'
  | 'NOT_INVOLVED'
  | 'EMPTY_TRADE'
  | 'SAME_TARGET'
  /** F5：港口不存在 / 不归操作者 / 给出资源种类或总数不符 */
  | 'NO_PORT'
  | 'BAD_PORT'
  | 'NOTHING_TO_DISCARD'
  | 'WRONG_DISCARD_COUNT'
  | 'DISCARD_PENDING'
  | 'ROBBER_PENDING'
  | 'ROBBER_NOT_PENDING'
  | 'UNKNOWN_COMMAND';

export type ApplyResult =
  | { ok: true; state: GameState; events: GameEvent[] }
  | { ok: false; reason: RejectReason; detail?: string };
