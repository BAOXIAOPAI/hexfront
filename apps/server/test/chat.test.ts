import { describe, expect, it } from 'vitest';
import { CHAT_COOLDOWN_MS, CHAT_HISTORY_LIMIT } from '@hexfront/protocol';
import { Room } from '../src/room.js';
import { FakeSocket } from './helpers.js';

describe('牌桌聊天', () => {
  it('只允许在线真人发言，成功才计入活动时间，AI 前移和重连不重置冷却', () => {
    let now = 0;
    const room = new Room('chat', { now: () => now });
    const host = new FakeSocket();
    room.join('甲', host);
    room.addBot(0);
    const guest = room.join('乙', new FakeSocket());
    if (!guest.ok) throw new Error(guest.reason);
    now = 50;
    expect(room.say(1, '求木')).toMatchObject({ reason: 'NOT_SEATED' });
    expect(room.say(3, '求木')).toMatchObject({ reason: 'NOT_SEATED' });
    expect(room.say(2, '  ')).toMatchObject({ reason: 'BAD_MESSAGE' });
    expect(room.lastActiveAt).toBe(0);
    expect(room.say(2, '  求木  ').ok).toBe(true);
    expect(room.lastActiveAt).toBe(50);
    expect(room.version).toBe(0);
    expect(host.sent.at(-1)).toEqual({ t: 'CHAT_MSG', type: 'CHAT_MSG', seat: 2, name: '乙', text: '求木', id: 1, at: 50 });
    room.removeBot(0, 1);
    expect(room.chatHistory[0]).toMatchObject({ seat: 1, name: '乙' });
    room.leave(1);
    expect(room.say(1, '求砖')).toMatchObject({ reason: 'NOT_SEATED' });
    const back = new FakeSocket();
    expect(room.join('乙', back, guest.reconnectToken).ok).toBe(true);
    const active = room.lastActiveAt;
    now += CHAT_COOLDOWN_MS - 1;
    expect(room.say(1, '求砖').ok).toBe(false);
    expect(back.rejects.at(-1)?.reason).toBe('CHAT_COOLDOWN');
    expect(room.lastActiveAt).toBe(active);
    now++;
    expect(room.say(1, '求砖').ok).toBe(true);
    expect(room.chatHistory.map((m) => m.text)).toEqual(['求木', '求砖']);
  });

  it('只保留最近 50 条，重赛成功才清空，冷却重置，ID 继续递增', () => {
    let now = 0;
    const room = new Room('chat', { now: () => now, skipReadyCheck: true });
    for (const name of ['甲', '乙', '丙', '丁']) room.join(name, new FakeSocket());
    expect(room.start(0).ok).toBe(true);
    for (let i = 1; i <= 52; i++) {
      now += 1000;
      expect(room.say(0, String(i)).ok).toBe(true);
    }
    expect(room.chatHistory).toHaveLength(CHAT_HISTORY_LIMIT);
    expect(room.chatHistory[0]?.id).toBe(3);
    expect(room.rematch(0).ok).toBe(false);
    expect(room.chatHistory).toHaveLength(50);
    room.game!.phase = 'ended';
    expect(room.rematch(0).ok).toBe(true);
    expect(room.chatHistory).toEqual([]);
    expect(room.say(0, '新局')).toMatchObject({ ok: true, message: { id: 53 } });
    room.dispose();
    expect(room.chatHistory).toEqual([]);
  });
});
