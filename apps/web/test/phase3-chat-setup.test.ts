/**
 * 阶段三回归：局内聊天（可折叠 / 未读角标 / 快捷短语 / XSS）与摆位回合文案一致性。
 *
 * 用真实 Ui + 真实 index.html（MiniDocument），不调用私有方法。
 * 这些是行为测试，不冒充浏览器视觉验收。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAP_4P, buildBoard, createGame, viewFor, type PlayerView } from '@hexfront/engine';
import { CHAT_HISTORY_LIMIT, CHAT_MAX_LEN, type ChatMessage } from '@hexfront/protocol';
import { MiniDocument, fire, installGlobals, makeWindow } from './fixtures/mini-dom.js';
import { Ui, type UiCallbacks } from '../src/ui.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = readFileSync(path.join(ROOT, 'index.html'), 'utf8');

let doc: MiniDocument;
let restore: () => void;
let calls: Record<string, ReturnType<typeof vi.fn>>;
let ui: Ui;

function el(id: string) { return doc.getElementById(id)!; }

function msg(id: number, over: Partial<ChatMessage> = {}): ChatMessage {
  return { id, seat: 1, name: '乙', text: '求木', at: 1_700_000_000_000 + id, ...over };
}

/** 真实引擎开局视图；actionOrder 让 current 与 setup.seat 可以不同 */
function setupView(viewer: number, actionOrder: number[], step: number): PlayerView {
  const board = buildBoard(MAP_4P);
  const state = createGame(board, ['甲', '乙', '丙', '丁'], ['red', 'blue', 'white', 'orange'], { actionOrder });
  const v = structuredClone(viewFor(board, state, viewer));
  const n = v.players.length;
  // 蛇形顺序：正序一圈，再倒序一圈
  const order = [...actionOrder, ...[...actionOrder].reverse()];
  v.setup = { step, seat: order[step]! };
  v.current = actionOrder[0]!; // 引擎在摆位期间不改 current
  return v;
}

beforeEach(() => {
  doc = new MiniDocument(HTML);
  restore = installGlobals(doc, makeWindow());
  calls = { onChat: vi.fn(), onStart: vi.fn() };
  const cb = new Proxy(calls, { get: (t, k: string) => (t[k] ??= vi.fn()) }) as unknown as UiCallbacks;
  ui = new Ui(cb);
  ui.setOffers({ offers: [], version: 0, serverTime: Date.now(), nextSendAt: {} }, 0);
});
afterEach(() => restore());

describe('牌桌聊天 · 结构与快捷短语', () => {
  it('聊天区在右栏、不在棋盘主操作区内，默认收起', () => {
    const chat = el('chat');
    const rail = doc.querySelector('aside.rail')!;
    expect(rail.contains(chat)).toBe(true);
    expect(doc.getElementById('board-stage')!.contains(chat)).toBe(false);
    expect(chat.classList.contains('hidden')).toBe(true);
    expect(el('chat-panel').classList.contains('hidden')).toBe(true);
    expect(el('chat-toggle').getAttribute('aria-expanded')).toBe('false');
  });

  it('七个快捷短语齐全，点击直接回调 onChat', () => {
    ui.setSynced(true);
    ui.render(setupView(0, [0, 1, 2, 3], 0), []);
    expect(el('chat').classList.contains('hidden')).toBe(false);
    const buttons = el('chat-phrases').children;
    expect(buttons.map((b) => b.textContent)).toEqual(['求木', '求砖', '求羊', '求麦', '求矿', '别放我这', '谁能换？']);
    for (const button of buttons) {
      fire(button, 'click', {});
      expect(calls['onChat']).toHaveBeenLastCalledWith(button.textContent);
    }
    expect(calls['onChat']).toHaveBeenCalledTimes(7);
  });

  it('未同步时短语与发送按钮禁用，不会发出消息', () => {
    ui.render(setupView(0, [0, 1, 2, 3], 0), []);
    for (const button of el('chat-phrases').children) expect(button.disabled).toBe(true);
    expect((el('chat-send') as unknown as { disabled: boolean }).disabled).toBe(true);
    fire(el('chat-phrases').children[0]!, 'click', {});
    fire(el('chat-send'), 'click', {});
    expect(calls['onChat']).not.toHaveBeenCalled();
  });
});

describe('牌桌聊天 · 发送与输入', () => {
  beforeEach(() => {
    ui.setSynced(true);
    ui.render(setupView(0, [0, 1, 2, 3], 0), []);
    fire(el('chat-toggle'), 'click', {});
    expect(el('chat-panel').classList.contains('hidden')).toBe(false);
  });

  it('回车发送去首尾空白的文本；空消息只提示不发送', () => {
    const input = el('chat-input');
    input.value = '  求砖  ';
    const enter = fire(input, 'keydown', { key: 'Enter' });
    expect(calls['onChat']).toHaveBeenCalledWith('求砖');
    expect(enter.defaultPrevented).toBe(true); // 不让回车再触发默认行为

    input.value = '   ';
    fire(input, 'keydown', { key: 'Enter' });
    expect(calls['onChat']).toHaveBeenCalledTimes(1);
    expect(el('toast').textContent).toContain(`1–${CHAT_MAX_LEN}`);
  });

  it('输入法组字中、长按重复、其它按键都不发送', () => {
    const input = el('chat-input');
    input.value = '求羊';
    fire(input, 'keydown', { key: 'Enter', isComposing: true });
    fire(input, 'keydown', { key: 'Enter', keyCode: 229 });
    fire(input, 'keydown', { key: 'Enter', repeat: true });
    fire(input, 'keydown', { key: 'a' });
    expect(calls['onChat']).not.toHaveBeenCalled();
  });

  it('输入框里的按键不会冒泡到棋盘快捷键', () => {
    const input = el('chat-input');
    const seen: string[] = [];
    for (const host of [doc.body, el('board-stage')]) {
      host.addEventListener('keydown', () => seen.push('keydown'));
      host.addEventListener('keyup', () => seen.push('keyup'));
    }
    const down = fire(input, 'keydown', { key: 'r' });
    const up = fire(input, 'keyup', { key: 'r' });
    expect(down.isStopped).toBe(true);
    expect(up.isStopped).toBe(true);
    expect(seen).toEqual([]);
  });

  it('点击发送按钮等价于回车；输入框可编辑', () => {
    const input = el('chat-input');
    input.value = '别放我这';
    fire(el('chat-send'), 'click', {});
    expect(calls['onChat']).toHaveBeenCalledWith('别放我这');
  });

  it('本人回显才清空输入；被限频拒绝时草稿保留', () => {
    const input = el('chat-input');
    input.value = '求矿';
    fire(input, 'keydown', { key: 'Enter' });
    ui.chat.receive(msg(1, { seat: 0, name: '甲', text: '求矿' }), 0);
    expect(input.value).toBe('');

    input.value = '求麦';
    fire(input, 'keydown', { key: 'Enter' });
    // 服务端限频：没有回显，main.ts 只弹提示
    ui.flashReject('聊天每秒可发一条');
    expect(input.value).toBe('求麦');
  });
});

describe('牌桌聊天 · 未读角标', () => {
  beforeEach(() => {
    ui.setSynced(true);
    ui.render(setupView(0, [0, 1, 2, 3], 0), []);
  });

  it('收起时收到他人消息累加未读，展开后清零', () => {
    const badge = el('chat-unread');
    expect(badge.classList.contains('hidden')).toBe(true);
    ui.chat.receive(msg(1), 0);
    ui.chat.receive(msg(2), 0);
    expect(badge.textContent).toBe('2');
    expect(badge.classList.contains('hidden')).toBe(false);
    expect(el('chat-toggle').getAttribute('aria-label')).toContain('2 条未读');

    fire(el('chat-toggle'), 'click', {});
    expect(badge.classList.contains('hidden')).toBe(true);
    expect(badge.textContent).toBe('');
    // 展开后新消息不再计数
    ui.chat.receive(msg(3), 0);
    expect(badge.classList.contains('hidden')).toBe(true);
  });

  it('自己的回显不计入未读', () => {
    ui.chat.receive(msg(1, { seat: 0, name: '甲' }), 0);
    expect(el('chat-unread').classList.contains('hidden')).toBe(true);
    expect(el('chat-log').children[0]!.classList.contains('mine')).toBe(true);
    expect(el('chat-log').children[0]!.textContent).toBe('你：求木');
  });

  it('重连恢复历史不计入未读，也不会重复显示', () => {
    ui.chat.restore([msg(3), msg(4)], 0);
    expect(el('chat-unread').classList.contains('hidden')).toBe(true);
    expect(el('chat-log').children.length).toBe(2);

    // 断线前已读计数 1 条，重连快照含这条：既不清零也不重复 +1
    ui.chat.receive(msg(5), 0);
    expect(el('chat-unread').textContent).toBe('1');
    ui.chat.restore([msg(3), msg(4), msg(5)], 0);
    expect(el('chat-unread').textContent).toBe('1');
    expect(el('chat-log').children.length).toBe(3);
    ui.chat.restore([msg(3), msg(4), msg(5)], 0);
    expect(el('chat-log').children.length).toBe(3);
    expect(el('chat-log').children.map((c) => c.textContent)).toEqual(['乙：求木', '乙：求木', '乙：求木']);
  });

  it('重复广播的旧消息被忽略，日志最多保留 50 条', () => {
    for (let i = 1; i <= CHAT_HISTORY_LIMIT + 10; i++) ui.chat.receive(msg(i), 0);
    expect(el('chat-log').children.length).toBe(CHAT_HISTORY_LIMIT);
    const before = el('chat-log').children.length;
    ui.chat.receive(msg(CHAT_HISTORY_LIMIT + 5), 0);
    ui.chat.receive(msg(CHAT_HISTORY_LIMIT + 9), 0);
    expect(el('chat-log').children.length).toBe(before);
  });
});

describe('牌桌聊天 · XSS 防护', () => {
  it('昵称与正文按纯文本渲染，脚本不进入 DOM', () => {
    ui.setSynced(true);
    ui.render(setupView(0, [0, 1, 2, 3], 0), []);
    const payload = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';
    ui.chat.receive(msg(1, { name: '<b>乙</b>', text: payload }), 0);
    const line = el('chat-log').children[0]!;
    expect(line.querySelector('img')).toBeNull();
    expect(line.querySelector('script')).toBeNull();
    expect(line.querySelector('b')!.textContent).toBe('<b>乙</b>：');
    expect(line.children[1]!.textContent).toBe(payload);
    expect(line.children[1]!.children.length).toBe(0);
    expect((globalThis as unknown as Record<string, unknown>)['__xss']).toBeUndefined();
    // 整块聊天区没有任何元素节点是由消息内容生成的
    expect(el('chat-log').innerHTML).toBe('');
  });
});

describe('摆位阶段 · 侧栏与顶栏行动者一致', () => {
  const order = [2, 0, 3, 1];

  it('整个蛇形顺序都显示当前第几步，进度圆点只标记已完成的摆位', () => {
    for (let step = 0; step < 8; step++) {
      const view = setupView(0, order, step);
      ui.render(view, []);
      const count = `${step + 1} / 8`;
      expect(el('phase-flag').textContent).toBe(`摆位 ${count}`);
      expect(el('setupbar').querySelector('.sb-count')!.textContent).toBe(count);
      expect(el('rail-task').textContent).toContain(`摆位 ${count}`);
      if (view.setup!.seat !== view.viewer) expect(el('feed-text').textContent).toContain(count);
      const dots = el('setupbar').querySelector('.sb-dots')!.children;
      expect(dots.filter(dot => dot.classList.contains('done'))).toHaveLength(step);
      expect(dots[step]!.classList.contains('now')).toBe(true);
    }
  });

  it('轮到自己：顶栏、任务卡、情境与玩家高亮都指向 setup.seat，而不是 current', () => {
    const v = setupView(0, order, 1); // 第 2 步轮到 0 号，而 current 仍是 2 号
    expect(v.current).toBe(2);
    expect(v.setup!.seat).toBe(0);
    ui.render(v, []);
    expect(el('turn-text').textContent).toBe('摆位 · 第 1 轮 · 轮到 你');
    const task = el('rail-task');
    expect(task.textContent).toContain('你的回合');
    expect(task.textContent).not.toContain('等待');
    expect(task.textContent).toContain('摆位 2 / 8');
    expect(el('situation').textContent).toContain('先选村庄');
    const chips = el('players').children;
    expect(chips[0]!.classList.contains('current')).toBe(true);
    expect(chips[2]!.classList.contains('current')).toBe(false);
  });

  it('轮到别人：任务卡与情境都点名 setup.seat，且与顶栏同名', () => {
    const v = setupView(0, order, 2); // 第 3 步轮到 3 号
    ui.render(v, []);
    const actor = v.players[v.setup!.seat]!.name;
    expect(el('turn-text').textContent).toContain(actor);
    expect(el('rail-task').textContent).toContain(`等待 ${actor}`);
    expect(el('rail-task').textContent).not.toContain('你的回合');
    expect(el('situation').textContent).toContain(`等待 ${actor} 摆位`);
    expect(el('players').children[3]!.classList.contains('current')).toBe(true);
    expect(el('players').children[2]!.classList.contains('current')).toBe(false);
  });

  it('第二轮（倒序）同样只看 setup.seat', () => {
    const v = setupView(0, order, 6); // 步骤 6 → 倒序第 3 位 = 0 号
    expect(v.setup!.seat).toBe(0);
    ui.render(v, []);
    expect(el('turn-text').textContent).toBe('摆位 · 第 2 轮 · 轮到 你');
    expect(el('rail-task').textContent).toContain('你的回合');
    expect(el('rail-task').textContent).toContain('摆位 7 / 8');
  });

  it('进入正式对局后回到 current，不再混用摆位数据', () => {
    const v = setupView(0, order, 0);
    v.phase = 'play';
    v.setup = null;
    v.current = 2;
    v.turn = 3;
    ui.render(v, []);
    expect(el('turn-text').textContent).toBe('丙 的回合');
    expect(el('rail-task').textContent).toContain('等待 丙');
    expect(el('players').children[2]!.classList.contains('current')).toBe(true);
  });
});

describe('历史文案清理', () => {
  it('帮助面板只讲桌面 v4：有人数、AI 补位、聊天与音效，没有手机转向文案', () => {
    ui.openPanel('help');
    const help = el('extra-panel');
    const text = help.textContent;
    for (const stale of ['手机', '转向', '横屏', '竖屏', '转反了', '方向锁']) {
      expect(text, `帮助里仍有「${stale}」`).not.toContain(stale);
    }
    for (const fresh of ['4–8 人', 'AI 补位', '银行 4:1', '自有港口', '通用港', '两步交易', '牌桌聊天', '静音', '再来一局']) {
      expect(text, `帮助里缺少「${fresh}」`).toContain(fresh);
    }
    expect(help.querySelector('[data-act="landscape-resume"]')).toBeNull();
    expect(help.querySelector('[data-act="landscape-exit"]')).toBeNull();
  });

  it('旧大厅浮层：4–8 人满员且全员准备才能开始，没有「至少 2 人」', () => {
    const player = (seat: number, ready: boolean) => ({ seat, name: `P${seat}`, connected: true, ready });
    ui.showLobby({ roomId: 'main', capacity: 4, players: [player(0, true), player(1, true), player(2, true)], seat: 0 });
    const sheet = el('sheet');
    expect(sheet.textContent).not.toContain('至少 2 人');
    expect(sheet.textContent).toContain('4–8 人');
    expect((sheet.querySelector('#btn-start') as unknown as { disabled: boolean }).disabled).toBe(true);

    ui.showLobby({ roomId: 'main', capacity: 4, players: [0, 1, 2, 3].map((s) => player(s, s !== 3)), seat: 0 });
    expect((sheet.querySelector('#btn-start') as unknown as { disabled: boolean }).disabled).toBe(true);

    ui.showLobby({ roomId: 'main', capacity: 4, players: [0, 1, 2, 3].map((s) => player(s, true)), seat: 0 });
    const start = sheet.querySelector('#btn-start') as unknown as { disabled: boolean };
    expect(start.disabled).toBe(false);
    fire(sheet.querySelector('#btn-start')!, 'click', {});
    expect(calls['onStart']).toHaveBeenCalledTimes(1);
  });
});
