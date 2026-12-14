import { describe, expect, it } from 'vitest';
import {
  decodeClientMessage,
  decodeServerMessage,
  encodeClient,
  PROTOCOL_VERSION,
  type ClientMessage,
} from '../src/index.js';

describe('ClientMessage 编解码', () => {
  it('JOIN 往返一致', () => {
    const msg: ClientMessage = { t: 'JOIN', roomId: 'main', name: '甲', v: PROTOCOL_VERSION };
    expect(decodeClientMessage(encodeClient(msg))).toMatchObject({
      t: 'JOIN',
      roomId: 'main',
      name: '甲',
    });
  });

  it('缺少 roomId / name 时回落默认值，不抛异常', () => {
    expect(decodeClientMessage('{"t":"JOIN"}')).toEqual({ t: 'JOIN', roomId: 'main', name: '' });
  });

  it('COMMAND 保留原始 cmd', () => {
    const cmd = { type: 'ROLL_DICE', seat: 2 };
    expect(decodeClientMessage(JSON.stringify({ t: 'COMMAND', cmd }))).toEqual({ t: 'COMMAND', cmd });
  });

  it('COMMAND 没有 type 字段视为畸形', () => {
    expect(decodeClientMessage('{"t":"COMMAND","cmd":{"seat":0}}')).toBeNull();
  });

  it('非 JSON / 非对象 / 未知类型一律 null', () => {
    expect(decodeClientMessage('not json')).toBeNull();
    expect(decodeClientMessage('null')).toBeNull();
    expect(decodeClientMessage('{"t":"DROP_TABLE"}')).toBeNull();
  });
});

describe('v4 运行时校验', () => {
  const edge = '-1,2|3,4';
  const decode = (msg: unknown) => decodeClientMessage(JSON.stringify(msg));
  const command = (type: string, fields: Record<string, unknown>) =>
    decode({ t: 'COMMAND', cmd: { type, seat: 0, ...fields } });

  it('JOIN 可选凭证往返，拒绝非法类型，CREATE 不接收指定凭证', () => {
    const msg = { t: 'JOIN', roomId: 'r', name: '甲', v: 4, reconnectToken: 'test-token' };
    expect(decode(msg)).toEqual(msg);
    expect(decode({ ...msg, t: 'CREATE' })).not.toHaveProperty('reconnectToken');
    for (const reconnectToken of [null, 1, [], {}, '', ' '.repeat(10), 'x'.repeat(129)]) {
      expect(decode({ ...msg, reconnectToken })).toBeNull();
    }
  });

  it('部分资源、显式零和单侧赠予合法', () => {
    expect(command('DISCARD', { resources: { wood: 1, ore: 0 } })).not.toBeNull();
    expect(command('TRADE_PORT', { port: edge, give: { ore: 2 }, get: 'wood' })).not.toBeNull();
    expect(decode({ t: 'OFFER', to: 2, give: {}, get: { sheep: 1 } })).not.toBeNull();
  });

  it('缺袋、非对象、非法键和无效数量使整条弃牌、港口或报价消息失效', () => {
    for (const bag of [undefined, null, true, 2, [], 'wood', { gold: 0 }, { ore: null }, { ore: '1' },
      { wood: 3, ore: -1 }, { wood: 1.5 }, { wood: Number.MAX_SAFE_INTEGER + 1 }]) {
      expect(command('DISCARD', { resources: bag })).toBeNull();
      expect(command('TRADE_PORT', { port: edge, give: bag, get: 'ore' })).toBeNull();
      expect(command('TRADE_PLAYER', { withPlayer: 1, give: {}, get: bag })).toBeNull();
      expect(decode({ t: 'OFFER', to: 1, give: bag, get: { wood: 1 } })).toBeNull();
      expect(decode({ t: 'OFFER', to: 1, give: { wood: 1 }, get: bag })).toBeNull();
    }
    expect(decodeClientMessage('{"t":"OFFER","to":1,"give":{"wood":1e999},"get":{}}')).toBeNull();
  });

  it('交易、垄断、骰子、座位和必要字段按命令类型校验', () => {
    expect(command('TRADE_BANK', { give: 'wood', get: 'ore' })).not.toBeNull();
    expect(command('TRADE_BANK', { give: 'wood' })).toBeNull();
    expect(command('TRADE_BANK', { give: { wood: 4 }, get: 'ore' })).toBeNull();
    expect(command('PLAY_MONOPOLY', { resource: 'gold' })).toBeNull();
    expect(command('MOVE_ROBBER', { tile: '0,0', stealFrom: 0.5 })).toBeNull();
    expect(command('BUILD_ROAD', {})).toBeNull();
    expect(command('UNKNOWN', {})).toBeNull();
    expect(decode({ t: 'COMMAND', cmd: { type: 'END_TURN' } })).toBeNull();
    expect(decode({ t: 'SET_ORDER', order: [0, -1] })).toBeNull();
    for (const dice of [null, [1], [1, 2, 3], [1, 7], [1.5, 2]]) expect(command('ROLL_DICE', { dice })).toBeNull();
  });

  it('丰饶严格两项，筑路一至两项且边标识格式正确', () => {
    for (const resources of [undefined, null, [], ['wood'], ['wood', 'gold'], ['ore', 'ore', 'ore']]) {
      expect(command('PLAY_PLENTY', { resources })).toBeNull();
    }
    expect(command('PLAY_PLENTY', { resources: ['ore', 'ore'] })).not.toBeNull();
    for (const edges of [undefined, null, [], [null], [''], ['bad'], [edge, null], [edge, edge, edge]]) {
      expect(command('PLAY_ROAD_BUILDING', { edges })).toBeNull();
    }
    expect(command('PLAY_ROAD_BUILDING', { edges: [edge] })).not.toBeNull();
    expect(command('PLAY_ROAD_BUILDING', { edges: [edge, '3,4|5,6'] })).not.toBeNull();
  });
});

describe('ServerMessage 解码', () => {
  it('识别全部合法类型', () => {
    for (const t of [
      'WELCOME', 'LOBBY', 'LOBBY_CONFIG', 'SETTINGS', 'STATE', 'SETUP_TIMER',
      'SETUP_AUTO_PLACED', 'OFFERS', 'REJECT', 'JOIN_FAILED', 'PONG',
    ]) {
      expect(decodeServerMessage(JSON.stringify({ t }))?.t).toBe(t);
    }
  });

  it('脏数据返回 null，不让界面崩掉', () => {
    expect(decodeServerMessage('<<<')).toBeNull();
    expect(decodeServerMessage('"hello"')).toBeNull();
    expect(decodeServerMessage('{"t":"MYSTERY"}')).toBeNull();
  });
});

describe('房间设置消息', () => {
  it('SET_SETTINGS 往返一致，非 boolean 一律拒绝', () => {
    expect(decodeClientMessage(encodeClient({ t: 'SET_SETTINGS', setupGrant: false }))).toEqual({
      t: 'SET_SETTINGS',
      setupGrant: false,
    });
    expect(decodeClientMessage('{"t":"SET_SETTINGS","setupGrant":"false"}')).toBeNull();
    expect(decodeClientMessage('{"t":"SET_SETTINGS"}')).toBeNull();
  });

  it('服务端 SETTINGS 广播可被解析', () => {
    const raw = JSON.stringify({ t: 'SETTINGS', settings: { setupGrant: false }, locked: true });
    expect(decodeServerMessage(raw)).toMatchObject({ t: 'SETTINGS', locked: true });
  });
});
