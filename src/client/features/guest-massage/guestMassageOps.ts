// 对客按摩双 APK（包房按摩 / 休息按摩）下单与二次确认加钟的「结果待确认」（AGENTS.md 开发约定）：
// 发请求前先把 clientKey 与完整请求内容存进本机并读回核对，存不了就不发；
// 断网 / 超时 / 5xx 时停留在「结果待确认」，只能原样重提或按编号查回，不换编号重复提交。

import { EXTEND_MODE_LABELS, EXTEND_MODES, type ExtendMode } from '@shared/clockroom';
import { CARD_UID_PATTERN } from '@shared/frontdesk-risk';
import { GUEST_MASSAGE_MODES, type GuestMassageMode } from '@shared/guest-massage';
import { formatYuan } from '@shared/money';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { uuid } from '../../lib/utils';

export const GUEST_MASSAGE_ORDER_URL = '/api/room-terminal/guest-massage/orders';
export const GUEST_MASSAGE_EXTEND_URL = '/api/room-terminal/guest-massage/extend';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const ORDER_FIELDS = ['clientKey', 'mode', 'unlockToken', 'cardUid', 'technicianId', 'itemId', 'expectedTotal', 'scheduledAt'];
const EXTEND_FIELDS = ['clientKey', 'mode', 'unlockToken', 'cardUid', 'sessionId', 'extendMode', 'expectedTotal'];
const posInt = (x: unknown) => Number.isInteger(x) && (x as number) > 0;

export interface GuestMassageOrderPayload {
  clientKey: string;
  mode: GuestMassageMode;
  unlockToken: string;
  cardUid: string;
  technicianId: number;
  itemId: number;
  expectedTotal: number;
  scheduledAt?: string | null;
}

export interface GuestMassageExtendPayload {
  clientKey: string;
  mode: GuestMassageMode;
  unlockToken: string;
  cardUid: string;
  sessionId: number;
  extendMode: ExtendMode;
  expectedTotal: number;
}

export function guestMassageOpLabel(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): string | null {
  const b = op.body as Record<string, unknown> | null;
  if (op.method !== 'POST' || !UUID_RE.test(op.key) || typeof b !== 'object' || b === null || Array.isArray(b)) return null;
  if (b.clientKey !== op.key) return null;
  if (!GUEST_MASSAGE_MODES.includes(b.mode as GuestMassageMode)) return null;
  if (typeof b.unlockToken !== 'string' || !TOKEN_RE.test(b.unlockToken)) return null;
  if (typeof b.cardUid !== 'string' || !CARD_UID_PATTERN.test(b.cardUid)) return null;
  if (!posInt(b.expectedTotal)) return null;
  const label = b.mode === 'room' ? '包房按摩' : '休息按摩';

  if (op.url === GUEST_MASSAGE_ORDER_URL) {
    if (!Object.keys(b).every((k) => ORDER_FIELDS.includes(k))) return null;
    if (!posInt(b.technicianId) || !posInt(b.itemId)) return null;
    if (b.scheduledAt !== undefined && b.scheduledAt !== null && typeof b.scheduledAt !== 'string') return null;
    return `${label}下单（${formatYuan(b.expectedTotal as number)}）`;
  }

  if (op.url === GUEST_MASSAGE_EXTEND_URL) {
    if (!Object.keys(b).every((k) => EXTEND_FIELDS.includes(k))) return null;
    if (!posInt(b.sessionId)) return null;
    if (!EXTEND_MODES.includes(b.extendMode as ExtendMode)) return null;
    return `${label}${EXTEND_MODE_LABELS[b.extendMode as ExtendMode]}（${formatYuan(b.expectedTotal as number)}）`;
  }

  return null;
}

export const guestMassageOps = createLocalOps('yuzu.guest-massage.pending', { accept: (o) => guestMassageOpLabel(o) !== null });

export function guestMassageOrderOp(input: Omit<GuestMassageOrderPayload, 'clientKey'>, staffId: number): Omit<LocalOp, 'createdAt'> {
  const key = uuid();
  const body: GuestMassageOrderPayload = {
    clientKey: key,
    mode: input.mode,
    unlockToken: input.unlockToken,
    cardUid: input.cardUid,
    technicianId: input.technicianId,
    itemId: input.itemId,
    expectedTotal: input.expectedTotal,
    ...(input.scheduledAt ? { scheduledAt: input.scheduledAt } : {}),
  };
  return {
    key,
    method: 'POST',
    url: GUEST_MASSAGE_ORDER_URL,
    body,
    summary: guestMassageOpLabel({ key, method: 'POST', url: GUEST_MASSAGE_ORDER_URL, body }) ?? '',
    staffId,
  };
}

export function guestMassageExtendOp(input: Omit<GuestMassageExtendPayload, 'clientKey'>, staffId: number): Omit<LocalOp, 'createdAt'> {
  const key = uuid();
  const body: GuestMassageExtendPayload = { clientKey: key, ...input };
  return {
    key,
    method: 'POST',
    url: GUEST_MASSAGE_EXTEND_URL,
    body,
    summary: guestMassageOpLabel({ key, method: 'POST', url: GUEST_MASSAGE_EXTEND_URL, body }) ?? '',
    staffId,
  };
}
