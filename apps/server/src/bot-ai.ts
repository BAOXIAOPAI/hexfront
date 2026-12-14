/** AI 只读取本座位的视图和公共几何，每次给出一条意图，裁决仍交给引擎。 */
import {
  BANK_RATIO, COSTS, LIMITS, RESOURCES, roadConnected, tileVertexKeys,
  type Command, type Geometry, type PlayerView, type ResourceCount,
} from '@hexfront/engine';

function pips(number: number | null): number {
  return number === null ? 0 : 6 - Math.abs(7 - number);
}

function best(keys: readonly string[], score: (key: string) => number): string | undefined {
  let value = -Infinity;
  let choice: string | undefined;
  for (const key of keys) {
    const current = score(key);
    if (current > value) { choice = key; value = current; }
  }
  return choice;
}

function discard(hand: ResourceCount, count: number): Partial<ResourceCount> {
  const resources: Partial<ResourceCount> = {};
  for (const r of [...RESOURCES].sort((a, b) => hand[b] - hand[a])) {
    const n = Math.min(hand[r], count);
    if (n > 0) resources[r] = n;
    count -= n;
    if (!count) break;
  }
  return resources;
}

function moveRobber(geo: Geometry, view: PlayerView): Command {
  const seat = view.viewer;
  const options = view.tiles.filter((t) => !t.hasRobber).map((tile) => {
    let own = false;
    let threat = 0;
    let victim: number | undefined;
    for (const key of tileVertexKeys(geo, tile.key)) {
      const b = view.buildings[key];
      if (!b) continue;
      if (b.owner === seat) { own = true; continue; }
      const other = view.players[b.owner]!;
      threat += (b.city ? 2 : 1) * pips(tile.number) + other.score;
      if (other.handSize && (victim === undefined || other.score > view.scores[victim]!)) victim = b.owner;
    }
    return { tile: tile.key, own, threat, victim };
  });
  options.sort((a, b) => Number(a.own) - Number(b.own)
    || Number(b.victim !== undefined) - Number(a.victim !== undefined) || b.threat - a.threat);
  const { tile, victim } = options[0]!;
  return { type: 'MOVE_ROBBER', seat, tile, ...(victim === undefined ? {} : { stealFrom: victim }) };
}

/** 调度器已确认轮到 AI 行动（弃牌可在他人回合）。保底路径跳过可选动作。 */
export function botCommand(geo: Geometry, view: PlayerView, fallback = false): Command | null {
  const seat = view.viewer;
  const hand = view.me.resources;
  if (view.phase === 'ended') return null;
  if (view.pendingDiscards.length) {
    const due = view.pendingDiscards.find((d) => d.player === seat);
    return due ? { type: 'DISCARD', seat, resources: discard(hand, due.count) } : null;
  }
  if (view.phase === 'play') {
    if (view.current !== seat) return null;
    if (!view.hasRolled) return { type: 'ROLL_DICE', seat };
    if (view.pendingRobber) return moveRobber(geo, view);
    if (fallback) return { type: 'END_TURN', seat };
  }

  const weights = new Map(view.tiles.map((t) => [t.key, pips(t.number)]));
  const yieldAt = (key: string) => geo.vertices[key]!.tiles.reduce((n, t) => n + weights.get(t)!, 0);
  const vacant = (key: string) => !view.buildings[key] && !geo.vertices[key]!.neighbors.some((n) => view.buildings[n]);
  const free = (edge: string) => view.roads[edge] === undefined;
  if (view.phase === 'setup') {
    if (view.setup?.seat !== seat) return null;
    const vertex = best(geo.vertexKeys.filter((v) => vacant(v) && geo.vertices[v]!.edges.some(free)), yieldAt);
    if (!vertex) return null;
    const edge = best(geo.vertices[vertex]!.edges.filter(free), (key) => {
      const e = geo.edges[key]!;
      return yieldAt(e.a === vertex ? e.b : e.a);
    });
    return edge ? { type: 'PLACE_SETTLEMENT', seat, vertex, edge } : null;
  }

  const owned = Object.keys(view.buildings).filter((k) => view.buildings[k]!.owner === seat);
  const villages = owned.filter((k) => !view.buildings[k]!.city);
  const city = owned.length - villages.length < LIMITS.city ? best(villages, yieldAt) : undefined;
  const linked = (v: string) => geo.vertices[v]!.edges.some((e) => view.roads[e] === seat);
  const village = villages.length < LIMITS.settlement
    ? best(geo.vertexKeys.filter((v) => vacant(v) && linked(v)), yieldAt) : undefined;
  const afford = (cost: Partial<ResourceCount>) => RESOURCES.every((r) => hand[r] >= (cost[r] ?? 0));
  if (city && afford(COSTS.city)) return { type: 'BUILD_CITY', seat, vertex: city };
  if (village && afford(COSTS.settlement)) return { type: 'BUILD_SETTLEMENT', seat, vertex: village };

  const road = Object.values(view.roads).filter((owner) => owner === seat).length < LIMITS.road
    ? best(geo.edgeKeys.filter((k) => free(k) && roadConnected({ geo }, view, k, seat)), (key) => {
        const { a, b } = geo.edges[key]!;
        // 优先把路修向空旷、可落村的新路口。
        const expansion = (v: string) => view.buildings[v] || linked(v) ? -1 : yieldAt(v) + (vacant(v) ? 20 : 0);
        return Math.max(expansion(a), expansion(b));
      }) : undefined;
  if (road && afford(COSTS.road)) return { type: 'BUILD_ROAD', seat, edge: road };

  // 只用目标成本以外的余粮。每次兑换至少减少三张手牌，不会往返兑换。
  const goals: Partial<ResourceCount>[] = [];
  if (city) goals.push(COSTS.city);
  if (village) goals.push(COSTS.settlement);
  if (road) goals.push(COSTS.road);
  const shortage = (cost: Partial<ResourceCount>) => RESOURCES.reduce(
    (n, r) => n + Math.max(0, (cost[r] ?? 0) - hand[r]), 0);
  // 同样缺一张时仍然优先城、村、路。
  goals.sort((a, b) => shortage(a) - shortage(b));
  for (const cost of goals) {
    const get = RESOURCES.find((r) => hand[r] < (cost[r] ?? 0));
    const give = RESOURCES.find((r) => hand[r] >= BANK_RATIO + (cost[r] ?? 0));
    if (give && get) return { type: 'TRADE_BANK', seat, give, get };
  }
  return { type: 'END_TURN', seat };
}
