// 选桌页要写库的两样（清台、改人数换手牌）与查手牌。结果待确认照 AGENTS.md：发之前把操作编号与原请求存在平板上、读回核对，
// 存不了不发；没回话的再按一次用同一个编号原样重提；要发别的之前先把没确认的那一份原样重提、确认掉（#634、#643 审查 P1）。
// 点单密码每次现输，不存在平板上，也不在这里留着。

import type { EmenuGuest } from '@shared/emenu';
import { api, ApiError, errorMessage, isRejected, notSentAsRejection } from '../../lib/api';
import { uuid } from '../../lib/utils';
import { dropDeskOp, dropParked, loadAnyDeskOp, saveDeskOp, type DeskOp } from './store';

type Kind = 'edit' | 'clear';
const NAME: Record<Kind, string> = { edit: '修改', clear: '清台' };

/**
 * code：门店系统的拒绝码；小写的是平板自己的——unknown 没回话（留着，再按一次原样重提）、
 * waiting / settled 上一次没回话的那一份还没确认 / 刚确认掉（这一次没发，看一眼再做）、unsaved 平板存不下、没有发
 */
export type DeskOpResult = { ok: true } | { ok: false; code: string; text: string };

const sameBody = (a: DeskOp, tableId: number, body: Record<string, unknown>) => a.tableId === tableId && JSON.stringify(a.body) === JSON.stringify(body);

/** 照存着的那一份发；回得清的才删。again：这一份以前发过、没回话 */
async function send(kind: Kind, op: DeskOp, pin: string, again: boolean): Promise<DeskOpResult> {
  try {
    const done = await api.post<{ tableName?: string }>(`/api/emenu/tables/${op.tableId}/${kind}`, { clientKey: op.key, ...op.body, pin });
    dropDeskOp(kind);
    // 清了台：这张桌留在平板上没下单的菜是上一拨客人的
    if (kind === 'clear' && done.tableName) dropParked(done.tableName);
    return { ok: true };
  } catch (raw) {
    // 头一次就没发出去的等同没做过；以前发过的不行，那一次成没成还不知道
    const e = again ? raw : notSentAsRejection(raw);
    if (!isRejected(e)) return { ok: false, code: 'unknown', text: `没收到门店系统的回话，不知道这次${NAME[kind]}成没成。请再输密码按一次，同一笔不会做两遍。` };
    // 以前发过的那一份，这次只是密码不对：还是没确认，留着
    if (!(again && e.code.startsWith('PIN_'))) dropDeskOp(kind);
    return { ok: false, code: e.code, text: errorMessage(e) };
  }
}

/** 清台、改人数、换手牌：同一张桌同样的内容没回话过，用原来的编号 */
export async function runDeskOp(kind: Kind, tableId: number, body: Record<string, unknown>, pin: string): Promise<DeskOpResult> {
  const left = loadAnyDeskOp(kind);
  if (left && sameBody(left, tableId, body)) return send(kind, left, pin, true);
  if (left) {
    const r = await send(kind, left, pin, true);
    if (r.ok) return { ok: false, code: 'settled', text: `上一次没回话的${NAME[kind]}已经确认生效了，这一次还没做。请看一眼桌台再操作。` };
    if (r.code === 'unknown') return { ok: false, code: 'waiting', text: `上一次的${NAME[kind]}还没确认结果，门店系统也没回话。请等网络恢复以后再按一次。` };
    if (r.code.startsWith('PIN_')) return r;
    // 明确没做成：那一份已经删了，接着做这一次的
  }
  const op: DeskOp = { key: uuid(), tableId, body, at: Date.now() };
  if (!saveDeskOp(kind, op)) return { ok: false, code: 'unsaved', text: '平板存不下这次操作的记录，没有发出去。请清理平板的存储空间再试。' };
  return send(kind, op, pin, false);
}

/** 换手牌先查新手牌是哪一位（核对手牌与桌的接口会因为这张桌还连着旧手牌而拒绝，用不上）；数字对上几张的给候选 */
export async function findTag(tag: string): Promise<Pick<EmenuGuest, 'visitId' | 'tagCode'> | { candidates: string[] }> {
  try {
    return await api.get<EmenuGuest>(`/api/emenu/guest?tag=${encodeURIComponent(tag)}`);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'TAG_AMBIGUOUS' && Array.isArray(e.details?.candidates)) return { candidates: e.details.candidates as string[] };
    throw e;
  }
}
