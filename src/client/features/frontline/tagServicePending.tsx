/**
 * 手牌状态变更（报修 / 暂停 / 恢复 / 修好）的「结果待确认」共用保护（R14，AGENTS.md）：
 * 发卡台、收银台、柜况清池批量操作共用同一套本机记录（lockerDeskPending.ts）：
 *   1. 发送前先本机持久化并读回核对，存不了就不发；
 *   2. 同门店同手牌已有未确认写操作时拦截后续冲突提交；
 *   3. 区分明确拒绝（notSentAsRejection + isRejected）与超时/断网/5xx 不确定态——不确定时保留记录，绝不静默丢弃；
 *   4. 手牌板刷新后自动核对；未核对的记录可原地「查回」「按原内容重提（仅内存原件）」「已核对」。
 */
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { BoardTag } from '@shared/frontdesk';
import { api, errorMessage, isRejected, notSentAsRejection } from '../../lib/api';
import { PENDING_STORAGE_HELP } from '../../lib/pendingStorage';
import { uuid } from '../../lib/utils';
import { fk } from '../frontdesk/queries';
import { TAG_OP_LABELS, tagOpDone, tagOpRequest, type TagOp } from './lockerDeskModel';
import { canResend, lockerDeskPending, ofStore, resendable, useLockerDeskPending, type LockerDeskPending } from './lockerDeskPending';

export type TagServiceSendOutcome =
  | { outcome: 'ok' }
  | { outcome: 'blocked'; message: string }
  | { outcome: 'storage_failed'; message: string }
  | { outcome: 'rejected'; message: string }
  | { outcome: 'uncertain'; pending: LockerDeskPending; message: string };

export interface TagServiceSendDeps {
  storeId: number;
  staffId: number;
  staffName: string;
  tagId: number;
  code: string;
  op: Extract<TagOp, 'repair' | 'fixed' | 'pause' | 'resume'>;
  reason: string;
  expectedVersion?: string;
  /** 仅单测注入用，运行期默认用 api.post */
  post?: (url: string, body: unknown) => Promise<unknown>;
  /** 仅单测注入用，运行期默认用 lockerDeskPending */
  store?: Pick<typeof lockerDeskPending, 'add' | 'list' | 'remove'>;
}

/** 发送单条手牌服务状态变更并落盘「结果待确认」保护（存不了就不发；不确定则保留） */
export async function sendTagServiceOp(opts: TagServiceSendDeps): Promise<TagServiceSendOutcome> {
  const store = opts.store ?? lockerDeskPending;
  const post = opts.post ?? ((url: string, body: unknown) => api.post(url, body));
  const existing = ofStore(store.list(), opts.storeId).find((x) => x.tagId === opts.tagId);
  if (existing) {
    return {
      outcome: 'blocked',
      message: `${opts.code} 已有未确认的「${TAG_OP_LABELS[existing.op]}」操作，请先查回或核对后再试`,
    };
  }
  const p: LockerDeskPending = {
    id: uuid(),
    storeId: opts.storeId,
    staffId: opts.staffId,
    staffName: opts.staffName.slice(0, 40),
    tagId: opts.tagId,
    code: opts.code,
    op: opts.op,
    reason: opts.reason,
    expectedVersion: opts.expectedVersion,
    at: new Date().toISOString(),
  };
  if (!store.add(p)) {
    return { outcome: 'storage_failed', message: PENDING_STORAGE_HELP };
  }
  const req = tagOpRequest(opts.op, opts.tagId, opts.reason, opts.expectedVersion);
  try {
    await post(req.url, req.body);
    store.remove(p.id);
    return { outcome: 'ok' };
  } catch (raw) {
    const e = notSentAsRejection(raw);
    if (isRejected(e)) {
      store.remove(p.id);
      return { outcome: 'rejected', message: e.message };
    }
    return { outcome: 'uncertain', pending: p, message: errorMessage(e) || '网络中断或超时，结果待确认' };
  }
}

/** 拿更新后的手牌板自动核对未决记录：只认发出时间之后取回来的看板 */
export function settleTagServicePending(
  storeId: number,
  fresh: readonly BoardTag[],
  fetchedAt: number,
  store: Pick<typeof lockerDeskPending, 'list' | 'remove'> = lockerDeskPending,
): LockerDeskPending[] {
  const settled: LockerDeskPending[] = [];
  for (const p of ofStore(store.list(), storeId)) {
    if (fetchedAt <= Date.parse(p.at)) continue;
    const t = fresh.find((x) => x.id === p.tagId);
    if (t && tagOpDone(p.op, t)) {
      store.remove(p.id);
      settled.push(p);
    }
  }
  return settled;
}

/** 发卡台 / 收银台复用的紧凑「手牌状态结果待确认」处理条（无未决记录时不渲染） */
export function TagServicePendingBox({
  storeId,
  staffId,
  tags,
  dataUpdatedAt,
  refetchBoard,
  filterTagIds,
  onNotice,
}: {
  storeId: number;
  staffId: number;
  tags: readonly BoardTag[];
  dataUpdatedAt: number;
  refetchBoard: () => Promise<{ data?: { tags: BoardTag[] }; dataUpdatedAt: number }>;
  /** 仅关注指定几张手牌（例如收银台本次结账单）；不传则显示本店全部未决手牌服务变更 */
  filterTagIds?: readonly number[];
  onNotice?: (tone: 'ok' | 'warn' | 'error', title: string, body?: string) => void;
}) {
  const qc = useQueryClient();
  const all = useLockerDeskPending(storeId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const list = filterTagIds ? all.filter((p) => filterTagIds.includes(p.tagId)) : all;

  useEffect(() => {
    if (!tags.length || !all.length) return;
    const done = settleTagServicePending(storeId, tags, dataUpdatedAt);
    if (done.length) {
      onNotice?.('ok', `已自动核对：${done.map((x) => `${x.code} ${TAG_OP_LABELS[x.op]}`).join('、')}已生效`);
    }
  }, [storeId, tags, dataUpdatedAt, all.length, onNotice]);

  if (!list.length) return null;

  const check = async () => {
    setBusyId('check');
    setHint(null);
    try {
      const r = await refetchBoard();
      if (!r.data) return setHint('刷新手牌板失败，请检查网络后重试');
      const done = settleTagServicePending(storeId, r.data.tags, r.dataUpdatedAt);
      if (done.length) onNotice?.('ok', `查回已生效：${done.map((x) => `${x.code} ${TAG_OP_LABELS[x.op]}`).join('、')}`);
      else setHint('查回后仍未看到生效（可能仍在路上），可按原内容重提或核对柜况后点「已核对」');
    } finally {
      setBusyId(null);
    }
  };

  const resend = async (shown: LockerDeskPending) => {
    const p = ofStore(lockerDeskPending.list(), storeId).some((x) => x.id === shown.id) ? resendable(shown, staffId) : null;
    if (!p) return setHint('仅支持重提本次页面内自己发起且内容未改动的记录；请先查回或去柜况核对');
    const cur = tags.find((x) => x.id === p.tagId);
    if (!cur || cur.code !== p.code) return setHint(`手牌板上找不到 ${p.code}，请核对后点「已核对」`);
    setBusyId(p.id);
    setHint(null);
    lockerDeskPending.touch(p.id, new Date().toISOString());
    try {
      const req = tagOpRequest(p.op, p.tagId, p.reason, p.expectedVersion);
      await api.post(req.url, req.body, { pendingRetry: true });
      lockerDeskPending.remove(p.id);
      void qc.invalidateQueries({ queryKey: fk.board });
      onNotice?.('ok', `按原内容重提成功：${TAG_OP_LABELS[p.op]} ${p.code}`);
    } catch (raw) {
      // 重提不用 notSentAsRejection（R14）；即使重提被明确拒绝，也要重取手牌板确认上一笔未生效前保留记录
      const r = await refetchBoard();
      const freshTag = r.data && r.dataUpdatedAt > Date.parse(p.at) ? r.data.tags.find((x) => x.id === p.tagId) : null;
      if (freshTag && tagOpDone(p.op, freshTag)) {
        lockerDeskPending.remove(p.id);
        onNotice?.('ok', `核对过了：${TAG_OP_LABELS[p.op]} ${p.code} 已经生效`);
      } else if (isRejected(raw)) {
        setHint(`重提被拒（${raw.message}），不能断定上一笔没生效，请核对后点「已核对」`);
      } else {
        setHint('重提仍未收到结果，记录已保留，手牌板刷新后会自动核对');
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div role="status" className="mb-2 rounded-[10px] border border-yuzu bg-yuzu-soft/60 px-3 py-2 text-[12.5px] text-ink" data-testid="tag-service-pending">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-yuzu-deep">手牌状态变更结果待确认（{list.length}）</span>
        <button
          type="button"
          disabled={busyId !== null}
          onClick={() => void check()}
          className="rounded-full border border-line-strong bg-card px-2.5 py-0.5 text-[12px] font-semibold text-ink-2 disabled:opacity-50"
        >
          {busyId === 'check' ? '查回中…' : '查回结果'}
        </button>
      </div>
      <ul className="mt-1 space-y-1">
        {list.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <b className="num">{p.code}</b> · {TAG_OP_LABELS[p.op]}（{p.reason}）
            </span>
            <span className="flex items-center gap-1.5">
              {canResend(p, staffId) && (
                <button
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void resend(p)}
                  className="rounded-full border border-pine bg-card px-2 py-0.5 text-[12px] font-semibold text-pine disabled:opacity-50"
                >
                  {busyId === p.id ? '重提中…' : '原样重提'}
                </button>
              )}
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => {
                  lockerDeskPending.remove(p.id);
                  onNotice?.('warn', `已核对并清除待确认：${p.code} ${TAG_OP_LABELS[p.op]}`);
                }}
                className="rounded-full border border-line bg-card px-2 py-0.5 text-[12px] font-semibold text-ink-3 disabled:opacity-50"
              >
                已核对
              </button>
            </span>
          </li>
        ))}
      </ul>
      {hint && <p className="mt-1 text-[12px] text-ink-2">{hint}</p>}
    </div>
  );
}
