import { describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION } from '@hexfront/protocol';
import { enterRoom, parseBotArgs } from '../scripts/bot.js';

describe('CLI 陪玩脚本 v4 入座', () => {
  it('空格和等号均可指定人数，人数不占用昵称位置', () => {
    for (const flag of [['--players', '6'], ['--players=6']]) {
      expect(parseBotArgs(['ws://localhost', '--host', ...flag, '甲', '--fast']))
        .toMatchObject({ name: '甲', players: 6, host: true, fast: true });
      expect(parseBotArgs(['ws://localhost', ...flag]).name).toBe('机器人');
    }
    expect(parseBotArgs(['ws://localhost', '甲', '--host', '--players', '4']).players).toBe(4);
    expect(parseBotArgs(['ws://localhost', '甲', '--players=9']).players).toBe(8);
  });

  const identity = { roomId: 'room', name: '甲', v: PROTOCOL_VERSION };
  const join = { t: 'JOIN', ...identity };
  const create = { t: 'CREATE', ...identity, players: 6 };
  const welcome = { t: 'WELCOME', seat: 1 };
  it('普通玩家只 JOIN，房主 CREATE 携带人数，仅重名时回退不带人数的 JOIN', async () => {
    const send = vi.fn();
    const next = vi.fn().mockResolvedValue(welcome);
    await enterRoom({ send, next }, 'room', '甲', false, 6);
    await enterRoom({ send, next }, 'room', '甲', true, 6);
    next.mockResolvedValueOnce({ t: 'JOIN_FAILED', reason: 'ROOM_EXISTS' });
    expect(await enterRoom({ send, next }, 'room', '甲', true, 6)).toEqual(welcome);
    expect(send.mock.calls).toEqual([[join], [create], [create], [join]]);
  });

  it('容量等其他失败直接返回', async () => {
    const send = vi.fn();
    const failure = { t: 'JOIN_FAILED', reason: 'ROOM_LIMIT' };
    const next = vi.fn().mockResolvedValue(failure);
    expect(await enterRoom({ send, next }, 'room', '甲', true, 6)).toEqual(failure);
    expect(send.mock.calls).toEqual([[create]]);
  });
});
