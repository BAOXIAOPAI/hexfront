import { CHAT_HISTORY_LIMIT, CHAT_MAX_LEN, normalizeChatText, type ChatMessage } from '@hexfront/protocol';

const PHRASES = ['求木', '求砖', '求羊', '求麦', '求矿', '别放我这', '谁能换？'];

/** 独立于棋盘重绘，保留输入焦点、选区和聊天草稿。 */
export class ChatPanel {
  private readonly toggle: HTMLButtonElement;
  private readonly panel: HTMLElement;
  private readonly log: HTMLElement;
  private readonly badge: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly send: HTMLButtonElement;
  private readonly phrases: HTMLButtonElement[];
  private lastId = 0;
  private unread = 0;
  private expanded = false;
  private pendingDraft = '';

  constructor(
    private readonly root: HTMLElement,
    onChat: (text: string) => void,
    warn: (text: string) => void,
  ) {
    this.toggle = root.querySelector<HTMLButtonElement>('#chat-toggle')!;
    this.panel = root.querySelector('#chat-panel')!;
    this.log = root.querySelector('#chat-log')!;
    this.badge = root.querySelector('#chat-unread')!;
    this.input = root.querySelector<HTMLInputElement>('#chat-input')!;
    this.send = root.querySelector<HTMLButtonElement>('#chat-send')!;
    this.toggle.addEventListener('click', () => this.expand(!this.expanded));
    const submit = () => {
      if (this.send.disabled) return;
      const text = normalizeChatText(this.input.value);
      if (!text) return warn(`请输入 1–${CHAT_MAX_LEN} 个字的单行消息`);
      // 收到本人回显才清空，限频拒绝时保留原文。
      this.pendingDraft = text;
      onChat(text);
    };
    this.send.addEventListener('click', submit);
    this.input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (!event.repeat) submit();
    });
    this.input.addEventListener('keyup', (event) => event.stopPropagation());
    const group = root.querySelector('#chat-phrases')!;
    this.phrases = PHRASES.map((text) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.addEventListener('click', () => { if (!button.disabled) onChat(text); });
      group.append(button);
      return button;
    });
    this.setConnected(false);
  }

  setConnected(connected: boolean): void {
    this.send.disabled = !connected;
    for (const button of this.phrases) button.disabled = !connected;
  }

  private expand(open: boolean): void {
    this.expanded = open;
    this.panel.classList.toggle('hidden', !open);
    this.toggle.setAttribute('aria-expanded', String(open));
    this.unread = 0;
    this.paintBadge();
    if (open) {
      this.log.scrollTop = this.log.scrollHeight;
      this.input.focus();
    }
  }

  private paintBadge(): void {
    this.badge.textContent = this.unread ? String(this.unread) : '';
    this.badge.classList.toggle('hidden', !this.unread);
    this.toggle.setAttribute('aria-label', `${this.expanded ? '收起' : '展开'}牌桌聊天，${this.unread} 条未读`);
  }

  reset(): void {
    this.root.classList.add('hidden');
    this.expand(false);
    this.input.value = this.pendingDraft = '';
    this.log.textContent = '';
    this.lastId = 0;
  }

  show(): void { this.root.classList.remove('hidden'); }

  /** WELCOME 只恢复消息，绝不把历史计作新到。 */
  restore(history: ChatMessage[], viewer: number): void {
    this.log.textContent = '';
    if (!history.some((m) => m.id === this.lastId)) this.unread = 0;
    this.lastId = 0;
    this.pendingDraft = '';
    for (const message of history.slice(-CHAT_HISTORY_LIMIT)) this.append(message, viewer);
    this.paintBadge();
    if (this.expanded) this.log.scrollTop = this.log.scrollHeight;
  }

  receive(message: ChatMessage, viewer: number): void {
    if (message.id <= this.lastId) return;
    this.append(message, viewer);
    if (message.seat === viewer) {
      if (message.text === this.pendingDraft && this.input.value.trim() === this.pendingDraft) this.input.value = '';
      this.pendingDraft = '';
    } else if (!this.expanded) {
      this.unread++;
      this.paintBadge();
    }
    if (this.expanded) this.log.scrollTop = this.log.scrollHeight;
  }

  private append(message: ChatMessage, viewer: number): void {
    const line = document.createElement('p');
    const author = document.createElement('b');
    const body = document.createElement('span');
    const mine = message.seat === viewer;
    line.classList.toggle('mine', mine);
    author.textContent = `${mine ? '你' : message.name}：`;
    body.textContent = message.text;
    line.append(author, body);
    this.log.append(line);
    if (this.log.children.length > CHAT_HISTORY_LIMIT) this.log.children[0]!.remove();
    this.lastId = message.id;
  }
}
