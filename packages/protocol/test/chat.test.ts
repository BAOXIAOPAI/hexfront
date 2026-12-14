import { describe, expect, it } from 'vitest';
import {
  decodeClientMessage, decodeServerMessage, encode, encodeClient, PROTOCOL_VERSION,
  type ServerMessage,
} from '../src/index.js';

describe('v4 聊天消息', () => {
  const line = { t: 'CHAT_MSG', id: 1, seat: 0, name: '甲', text: '求木', at: 0 } as const;
  it('CHAT 去掉首尾空白，1 至 120 个 Unicode 码点，保留普通文本', () => {
    expect(PROTOCOL_VERSION).toBe(4);
    for (const text of ['木', '<b>换砖 & 羊</b>', '矿'.repeat(120), '🌾'.repeat(120)]) {
      expect(decodeClientMessage(encodeClient({ t: 'CHAT', text: `  ${text}  ` }))).toEqual({ t: 'CHAT', text });
    }
  });

  it('仅聊天兼容 type 写法，解码后仍使用 v4 的 t', () => {
    const request = { type: 'CHAT', text: ' 求木 ' };
    expect(decodeClientMessage(JSON.stringify(request))).toEqual({ t: 'CHAT', text: '求木' });
    for (const extra of [{ t: 'CHAT' }, { t: 'PING' }, { seat: 0 }, { name: '甲' }, { text: ' ' }]) {
      expect(decodeClientMessage(JSON.stringify({ ...request, ...extra }))).toBeNull();
    }
    expect(decodeClientMessage(JSON.stringify({ type: 'PING' }))).toBeNull();
    const { t, ...message } = line;
    expect(JSON.parse(encode(line))).toEqual({ ...line, type: t });
    expect(decodeServerMessage(JSON.stringify({ type: t, ...message }))).toEqual(line);
    expect(decodeServerMessage(JSON.stringify(line))).toEqual(line);
    expect(decodeServerMessage(JSON.stringify({ ...line, type: 'PONG' }))).toBeNull();
    expect(decodeServerMessage(JSON.stringify({ type: t, ...message, seat: 8 }))).toBeNull();
    expect(decodeServerMessage(JSON.stringify({ type: 'PONG' }))).toBeNull();
  });

  it('拒绝空串、过长、畸形类型、控制字符和自带身份的消息', () => {
    for (const text of [undefined, '', ' 　', '木'.repeat(121), '🌾'.repeat(121), null, 1, false, [], {},
      '换\n矿', '换\t木', '求\r', '求\0砖', '换\u007f矿', '求\u0085羊', '木 矿']) {
      expect(decodeClientMessage(JSON.stringify({ t: 'CHAT', text }))).toBeNull();
    }
    expect(decodeClientMessage(JSON.stringify({ t: 'CHAT', seat: 2, text: '求木' }))).toBeNull();
  });

  it('CHAT_MSG 和 CHAT_COOLDOWN 往返，拒绝无效的广播字段', () => {
    const reject: ServerMessage = { t: 'REJECT', reason: 'CHAT_COOLDOWN' };
    expect(decodeServerMessage(encode(line))).toEqual(line);
    expect(decodeServerMessage(encode(reject))).toEqual(reject);
    for (const patch of [{ id: -1 }, { seat: 8 }, { name: [] }, { text: {} }, { text: '' }, { at: null }]) {
      expect(decodeServerMessage(JSON.stringify({ ...line, ...patch }))).toBeNull();
    }
  });

  it('WELCOME 中损坏的记录不影响正常历史和旧版快照', () => {
    const welcome = { t: 'WELCOME', stateSeq: 1 };
    expect(decodeServerMessage(JSON.stringify(welcome))).toEqual(welcome);
    expect(decodeServerMessage(JSON.stringify({ ...welcome, chat: [null, line, { text: '空' }] })))
      .toEqual({ ...welcome, chat: [line] });
  });
});
