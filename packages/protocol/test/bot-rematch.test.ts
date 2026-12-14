import { describe, expect, it } from 'vitest';
import { decodeClientMessage, encodeClient, PROTOCOL_VERSION, type ClientMessage } from '../src/index.js';

describe('v4 AI 补位与重赛', () => {
  it('复用 v4 消息格式，数量可省略或超过房间空位', () => {
    expect(PROTOCOL_VERSION).toBe(4);
    const messages: ClientMessage[] = [
      { t: 'ADD_BOT' }, { t: 'ADD_BOT', count: 1 }, { t: 'ADD_BOT', count: 100 },
      { t: 'REMOVE_BOT', seat: 0 }, { t: 'REMOVE_BOT', seat: 7 }, { t: 'REMATCH' },
    ];
    for (const msg of messages) expect(decodeClientMessage(encodeClient(msg))).toEqual(msg);
  });

  it('不对非法数量取整、不默认替换显式空值', () => {
    for (const count of [0, -1, 1.5, '1', true, null, {}, [], Number.MAX_SAFE_INTEGER + 1]) {
      expect(decodeClientMessage(JSON.stringify({ t: 'ADD_BOT', count }))).toBeNull();
    }
    expect(decodeClientMessage('{"t":"ADD_BOT","count":1e999}')).toBeNull();
  });

  it('移除需合法座位号，三条消息均拒绝额外字段', () => {
    for (const seat of [undefined, null, -1, 8, 1.2, false, '2', [], {}]) {
      expect(decodeClientMessage(JSON.stringify({ t: 'REMOVE_BOT', seat }))).toBeNull();
    }
    for (const bad of [
      { t: 'ADD_BOT', seat: 1 }, { t: 'REMOVE_BOT', seat: 1, count: 2 }, { t: 'REMATCH', hostSeat: 1 },
    ]) expect(decodeClientMessage(JSON.stringify(bad))).toBeNull();
  });
});
