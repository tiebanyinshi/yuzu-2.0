// 包房终端写操作的「结果待确认」（AGENTS.md 开发约定；做法在 lib/localOps.ts）：加钟、暂停、恢复、提交申请、呼叫服务、茶水点单都带操作编号，
// 发以前把原编号与原请求存进本机并读回核对，存不了就不发；没收到结果的在终端上方列出来，只能原样重提（服务端按编号认出原来那一次）。
// 本机存储谁都能改：只认下面几种请求的封闭格式，列表上的说明按请求内容重新生成，不用存着的 summary。
// 到房上钟（刷工牌、核对手牌）不带编号：重提时服务端说「已上钟」就是上过了，刷新看到的就是结果。

import { SERVICE_CALL_TARGET_LABELS, SERVICE_CALL_TARGETS, TERMINAL_REQUEST_KINDS, TERMINAL_REQUEST_LABELS, MAX_TERMINAL_NOTE, MAX_TERMINAL_REASON } from '@shared/room-terminal';
import type { ServiceCallTarget, TerminalRequestKind } from '@shared/room-terminal';
import { formatYuan } from '@shared/money';
import { MAX_ORDER_NOTE } from '@shared/dining-v8115';
import { MAX_ROOM_ORDER_LINES, MAX_ROOM_ORDER_QUANTITY, ROOM_ORDER_OUTLET_LABELS, isRoomOrderOutlet, type RoomOrderOutlet } from '@shared/room-orders';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { uuid } from '../../lib/utils';

/** 茶水点单（第 2 批）：房间由服务端按绑定定，请求里不带 */
export const ORDER_URL = '/api/room-terminal/orders';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_URL = /^\/api\/room-terminal\/sessions\/([1-9]\d{0,17})\/(extend|pause|resume)$/;

type Body = Record<string, unknown>;
const isBody = (x: unknown): x is Body => typeof x === 'object' && x !== null && !Array.isArray(x);
const only = (b: Body, fields: readonly string[]) => Object.keys(b).every((k) => fields.includes(k));
const text = (x: unknown, max: number) => typeof x === 'string' && x.length <= max;
const posInt = (x: unknown) => Number.isInteger(x) && (x as number) > 0;
/** 茶水点单的一行：只有菜与份数（终端上不写单行备注，整单备注写在 orderNote） */
const orderLine = (x: unknown) => isBody(x) && only(x, ['itemId', 'quantity']) && posInt(x.itemId) && posInt(x.quantity) && (x.quantity as number) <= MAX_ROOM_ORDER_QUANTITY;

/** 认得的终端请求，返回列表上显示的说明（按内容生成）；认不得的返回 null */
export function terminalOpLabel(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): string | null {
  const b = op.body;
  if (op.method !== 'POST' || !UUID.test(op.key) || !isBody(b) || b.clientKey !== op.key) return null;
  const s = SESSION_URL.exec(op.url);
  if (s) {
    const [, id, what] = s;
    if (what === 'extend') return only(b, ['clientKey', 'expectedTotal']) && posInt(b.expectedTotal) ? `加钟（钟单 #${id}，${formatYuan(b.expectedTotal as number)}）` : null;
    if (what === 'pause') return only(b, ['clientKey', 'reason']) && text(b.reason, MAX_TERMINAL_NOTE) ? `暂停计时（钟单 #${id}：${b.reason as string}）` : null;
    return only(b, ['clientKey', 'pauseId', 'note']) && posInt(b.pauseId) && text(b.note, MAX_TERMINAL_NOTE) ? `恢复计时（钟单 #${id}）` : null;
  }
  if (op.url === '/api/room-terminal/requests') {
    if (!only(b, ['clientKey', 'sessionId', 'kind', 'reason', 'detail']) || !posInt(b.sessionId)) return null;
    if (!(TERMINAL_REQUEST_KINDS as readonly unknown[]).includes(b.kind) || !text(b.reason, MAX_TERMINAL_REASON) || !text(b.detail, MAX_TERMINAL_REASON)) return null;
    return `申请${TERMINAL_REQUEST_LABELS[b.kind as TerminalRequestKind]}（钟单 #${b.sessionId as number}：${b.reason as string}）`;
  }
  if (op.url === '/api/room-terminal/calls') {
    if (!only(b, ['clientKey', 'target', 'note']) || !(SERVICE_CALL_TARGETS as readonly unknown[]).includes(b.target) || !text(b.note, MAX_TERMINAL_NOTE)) return null;
    return `呼叫${SERVICE_CALL_TARGET_LABELS[b.target as ServiceCallTarget]}${b.note ? `（${b.note as string}）` : ''}`;
  }
  if (op.url === ORDER_URL) {
    if (!only(b, ['clientKey', 'outlet', 'lines', 'orderNote', 'expectedTotal']) || !isRoomOrderOutlet(b.outlet)) return null;
    if (!Array.isArray(b.lines) || b.lines.length === 0 || b.lines.length > MAX_ROOM_ORDER_LINES || !b.lines.every(orderLine)) return null;
    if (!Number.isInteger(b.expectedTotal) || (b.expectedTotal as number) < 0 || (b.orderNote !== undefined && !text(b.orderNote, MAX_ORDER_NOTE))) return null;
    const count = (b.lines as { quantity: number }[]).reduce((n, l) => n + l.quantity, 0);
    return `茶水点单（${ROOM_ORDER_OUTLET_LABELS[b.outlet]} ${count} 份，${formatYuan(b.expectedTotal as number)}）`;
  }
  return null;
}

export const terminalOps = createLocalOps('yuzu.room-terminal.pending', { accept: (op) => terminalOpLabel(op) !== null });

type NewOp = Omit<LocalOp, 'createdAt'>;
const op = (url: string, body: Body, staffId: number): NewOp => {
  const key = (body.clientKey as string | undefined) ?? uuid();
  const full = { clientKey: key, ...body };
  return { key, method: 'POST', url, body: full, summary: terminalOpLabel({ key, method: 'POST', url, body: full }) ?? '', staffId };
};

export const extendOp = (sessionId: number, expectedTotal: number, staffId: number) => op(extendUrl(sessionId), { expectedTotal }, staffId);
export const pauseOp = (sessionId: number, reason: string, staffId: number) => op(`/api/room-terminal/sessions/${sessionId}/pause`, { reason }, staffId);
/** 恢复计时带上要恢复的那一次暂停：只结束这一次，旧请求重提碰不到以后的暂停 */
export const resumeOp = (sessionId: number, pauseId: number, staffId: number) => op(`/api/room-terminal/sessions/${sessionId}/resume`, { pauseId, note: '' }, staffId);
/** 一张钟加钟的地址（本机记录按它找这张钟有没有没确认的加钟） */
export const extendUrl = (sessionId: number) => `/api/room-terminal/sessions/${sessionId}/extend`;
export const requestOp = (sessionId: number, kind: TerminalRequestKind, reason: string, detail: string, staffId: number) =>
  op('/api/room-terminal/requests', { sessionId, kind, reason, detail }, staffId);
export const callOp = (target: ServiceCallTarget, note: string, staffId: number) => op('/api/room-terminal/calls', { target, note }, staffId);

/**
 * 这张钟现在能不能再加钟（Codex 审查 #355）：5 秒倒计时里、正在发、或者本机还有这张钟没确认的加钟，都不能——
 * 没确认以前再点是另一个操作编号的新一笔，上一笔要是已经记上了就记了两次账；只能先在「结果待确认」里原样重提核对。
 */
export function extendBlocked(sessionId: number, state: { counting: boolean; sending: boolean; pending: readonly Pick<LocalOp, 'url'>[] }): boolean {
  return state.counting || state.sending || state.pending.some((o) => o.url === extendUrl(sessionId));
}

/** 茶水点单：几样菜各几份，整单备注选填；合计是终端上看到的，服务端按现价算对不上就拒绝 */
export const orderOp = (outlet: RoomOrderOutlet, lines: { itemId: number; quantity: number }[], orderNote: string, expectedTotal: number, staffId: number) =>
  op(ORDER_URL, { outlet, lines, ...(orderNote ? { orderNote } : {}), expectedTotal }, staffId);

/** 现在能不能再点（与加钟同一个道理）：正在发、或者本机还有没确认的点单，都不能——没确认以前再点可能点了两次 */
export function orderBlocked(state: { sending: boolean; pending: readonly Pick<LocalOp, 'url'>[] }): boolean {
  return state.sending || state.pending.some((o) => o.url === ORDER_URL);
}
