/**
 * 收银台结账离场后的「红牌回流分拣提示」（店主 2026-12-31）：
 * 客人结账离场交回手牌时，若该柜当前存在泰格锁离线（comm_fault）或锁异常（lock_fault），
 * 在结账完成区下方醒目提醒收银员「勿放回发卡筐，请直接放入待修盒」（无提示音），防止坏牌循环回流发卡台。
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CheckoutDetail } from '@shared/checkout';
import type { BoardTag } from '@shared/frontdesk';
import { lockerFaultNote } from '@shared/lockers';
import { useCan, useSession } from '../../lib/session';
import { fk, useBoard } from '../frontdesk/queries';
import { lockerFaultLabel, type LockerFaultKind } from './issueDeskFault';
import { useLockerDeskPending } from './lockerDeskPending';
import { NEED_TAGS } from './tagPoolAccess';
import { sendTagServiceOp, TagServicePendingBox } from './tagServicePending';
import type { LeaveDone } from './cashierDeskTeamLeave';

export interface ReturnedFaultTag {
  tagId: number;
  code: string;
  fault: LockerFaultKind;
  serviceStatus: BoardTag['serviceStatus'];
}

/**
 * 提取本次结账「实际离场收回」的手牌中存在锁离线/锁异常的红牌（自动排除买单不离场留店的手牌）。
 */
export function returnedFaultTagsOf(result: CheckoutDetail | null, stayIds: readonly number[] | undefined, leaveDone: LeaveDone | null | undefined, tags: readonly BoardTag[]): ReturnedFaultTag[] {
  const staySet = new Set(stayIds ?? []);
  const returnedCodes: string[] = [];
  if (leaveDone) {
    returnedCodes.push(...leaveDone.codes);
  } else if (result) {
    for (const b of result.bills) {
      if (!b.tagCode) continue;
      if (b.visitId !== null && staySet.has(b.visitId)) continue;
      returnedCodes.push(b.tagCode);
    }
  }
  if (!returnedCodes.length) return [];
  const byCode = new Map(tags.map((t) => [t.code, t]));
  const seen = new Set<string>();
  const out: ReturnedFaultTag[] = [];
  for (const code of returnedCodes) {
    if (seen.has(code)) continue;
    seen.add(code);
    const t = byCode.get(code);
    if (!t?.lockerFault) continue;
    out.push({ tagId: t.id, code: t.code, fault: t.lockerFault, serviceStatus: t.serviceStatus });
  }
  return out;
}

/** 结账完成卡片内的红牌分拣提醒（零提示音）；具备维护手牌池权限时可一键顺手标为维修中（带结果待确认保护） */
export function CashierFaultReturnBox({ items }: { items: readonly ReturnedFaultTag[] }) {
  const session = useSession();
  const canTags = useCan()('frontdesk.tags');
  const board = useBoard();
  const qc = useQueryClient();
  const pendingList = useLockerDeskPending(session.store.id);
  const [marked, setMarked] = useState<Record<number, boolean>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!items.length) return null;

  const itemIds = items.map((x) => x.tagId);
  const pendingTagIds = new Set(pendingList.map((p) => p.tagId));

  const markRepair = async (it: ReturnedFaultTag) => {
    setBusyId(it.tagId);
    setErr(null);
    try {
      const note = lockerFaultNote('cashier', it.fault, '已放入待修盒');
      const res = await sendTagServiceOp({
        storeId: session.store.id,
        staffId: session.staff.id,
        staffName: session.staff.displayName,
        tagId: it.tagId,
        code: it.code,
        op: 'repair',
        reason: note,
      });
      void qc.invalidateQueries({ queryKey: fk.board });
      if (res.outcome === 'ok') {
        setMarked((m) => ({ ...m, [it.tagId]: true }));
      } else if (res.outcome === 'uncertain') {
        setErr(`${it.code} 标为待修结果待确认：已保留记录，请在下方查回或原样重提`);
      } else {
        setErr(`${it.code} 未标为待修：${res.message}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div role="alert" className="mb-2 rounded-[10px] border border-clay bg-clay-soft/70 px-3 py-2 text-[12.5px] text-clay" data-testid="pay-done-locker-fault">
      <p className="font-bold">收回手牌请勿放回发卡筐（柜锁异常）</p>
      <p className="mt-0.5 text-ink-2">以下手牌对应衣柜当前离线或锁异常，收回后请直接放入「红牌待修盒」，勿混回发卡台好牌架：</p>
      <ul className="mt-1.5 space-y-1">
        {items.map((it) => {
          const isRepair = it.serviceStatus === 'repair' || marked[it.tagId];
          const isPending = pendingTagIds.has(it.tagId);
          return (
            <li key={it.tagId} className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-clay">
                <span className="num">{it.code}</span>（{lockerFaultLabel(it.fault)}）
              </span>
              {isRepair ? (
                <span className="text-[12px] font-semibold text-pine">✓ 已标待修</span>
              ) : isPending ? (
                <span className="text-[12px] font-semibold text-yuzu-deep">结果待确认</span>
              ) : canTags ? (
                <button
                  type="button"
                  disabled={busyId === it.tagId}
                  onClick={() => void markRepair(it)}
                  className="rounded-full border border-clay bg-card px-2.5 py-0.5 text-[12px] font-semibold text-clay hover:bg-clay hover:text-paper disabled:opacity-50"
                  data-testid={`pay-done-mark-repair-${it.code}`}
                >
                  {busyId === it.tagId ? '标记中…' : '顺手标为待修'}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {!canTags && (
        <p className="mt-1 text-ink-2" data-testid="pay-done-repair-no-perm">
          标为待修{NEED_TAGS}：你只管放进待修盒，请有这项权限的人在「柜况」里标。
        </p>
      )}
      {err && <p className="mt-1 text-[12px] font-semibold text-clay">{err}</p>}
      <div className="mt-1.5">
        <TagServicePendingBox
          storeId={session.store.id}
          staffId={session.staff.id}
          tags={board.data?.tags ?? []}
          dataUpdatedAt={board.dataUpdatedAt}
          refetchBoard={() => board.refetch()}
          filterTagIds={itemIds}
        />
      </div>
    </div>
  );
}
