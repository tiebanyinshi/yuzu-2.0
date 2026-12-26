// 申购留货在各处页面上的样子（店主 2026-12-25 DA6，docs/DEPT_ASSETS.md 第 7 节）：
//   · LineHoldText：申购详情（ERP 与商城）每一行写给它留了多少；放掉了的，提单人在这里点「还要，重新排队」；
//   · TakeHeldDialog：发货、开领料单会用掉留给别人的货时，列出是谁的，写了原因再发；
//   · HoldAdjustDialog：库管看一样东西留给了谁，调给别的部门、放掉没来领的。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PackageCheck, RotateCcw } from 'lucide-react';
import { HOLD_EVENT_LABELS, type HoldBoard, type HoldEntry, type RequestLineHold } from '@shared/request-route';
import { formatQty, parseQty } from '@shared/quantity';
import { api, ApiError } from '../../lib/api';
import { useErpRecorded } from '../../lib/erpPending';
import { formatDateTime } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Field, Input, Notice, Select, Skeleton } from '../../components/ui';
import { useDeptSubmit } from '../dept-items/useDeptSubmit';

const holdUrl = (lineId: number) => `/api/inventory/holds/${lineId}/act`;
/** 这一行上一次调整还没确认结果：换个编号再来一次会多调一次，先锁住 */
const useHoldUnsettled = (lineId: number) => useErpRecorded(['request_hold']).some((op) => op.url === holdUrl(lineId));
const UNSETTLED = '上一次调整还没确认结果：先在页面顶部查回、重新提交或确认作废。';

export function LineHoldText({
  line,
  approved,
  canRequeue,
}: {
  line: { id: number; lineNo: number; name: string; unit: string; qtyMilli: number; hold: RequestLineHold | null };
  /** 已经通过、能发货了 */
  approved: boolean;
  canRequeue: boolean;
}) {
  const { submit, busy, error } = useDeptSubmit('request_hold');
  const unsettled = useHoldUnsettled(line.id);
  const h = line.hold;
  if (!h || h.paused === 'buy') return null;
  if (h.paused === 'released') {
    return (
      <div className="space-y-1 text-[12.5px]" data-testid={`line-hold-${line.lineNo}`}>
        <p className="flex flex-wrap items-center gap-2 text-clay">
          备好后一直没来领，已经放给别的部门了。
          {canRequeue && (
            <Button
              size="sm"
              variant="secondary"
              loading={busy}
              disabled={unsettled}
              icon={<RotateCcw className="size-3.5" />}
              onClick={() => void submit({ url: holdUrl(line.id), body: { action: 'requeue' }, summary: `${line.name} 重新排队`, done: '已重新排队' })}
              data-testid={`line-requeue-${line.lineNo}`}
            >
              还要，重新排队
            </Button>
          )}
        </p>
        {error && <Notice tone="error" title={error} />}
      </div>
    );
  }
  if (h.heldMilli <= 0) {
    return (
      <p className="text-[12.5px] text-ink-3" data-testid={`line-hold-${line.lineNo}`}>
        总仓暂时没有，已经排上队：到货按提交先后给。
      </p>
    );
  }
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-[12.5px] font-semibold text-pine" data-testid={`line-hold-${line.lineNo}`}>
      <PackageCheck className="size-3.5 shrink-0" aria-hidden />
      总仓已留好{' '}
      <span className="num">
        {formatQty(h.heldMilli)} {line.unit}
      </span>
      <span className="font-normal text-ink-3">{approved ? '，等库管发' : '，批了就发'}</span>
    </p>
  );
}

interface TakenHold {
  lineId: number;
  docNo: string;
  departmentName: string;
  name: string;
  qtyMilli: number;
  unit: string;
}
/** 服务端因为会用掉留给别人的货拦下了：取出是谁的 */
export function takenHolds(e: unknown): TakenHold[] | null {
  return e instanceof ApiError && e.code === 'HOLD_TAKEN' ? ((e.details?.holds as TakenHold[] | undefined) ?? []) : null;
}

/** 发货会用掉留给别人的货：写原因再发，系统通知对方 */
export function TakeHeldDialog({ holds, busy, onClose, onConfirm }: { holds: TakenHold[]; busy: boolean; onClose: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  const ok = reason.trim().length >= 2;
  return (
    <Dialog
      open
      onClose={onClose}
      title="这批货已经留给别的部门"
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            先不发
          </Button>
          <Button variant="primary" loading={busy} disabled={!ok} onClick={() => onConfirm(reason.trim())} data-testid="take-held-confirm">
            写好原因，照发
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13.5px]">
        <ul className="divide-y divide-line rounded-lg border border-line" data-testid="take-held-list">
          {holds.map((h) => (
            <li key={h.lineId} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
              <span>
                <b>{h.departmentName}</b> <span className="num text-ink-3">{h.docNo}</span>
              </span>
              <span className="num font-semibold">
                {h.name} {formatQty(h.qtyMilli)} {h.unit}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-ink-2">照发的话，他们少的那部分转采购，到货先补给他们。系统会把原因告诉对方。</p>
        <Field label="为什么急着用" htmlFor="take-held-reason">
          <Input id="take-held-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="例如：客人在等、设备抢修" data-testid="take-held-reason" />
        </Field>
      </div>
    </Dialog>
  );
}

/** 一样东西留给了谁；从 lineId 那一行调给别的部门，或者放掉 */
export function HoldAdjustDialog({ materialId, lineId, onClose }: { materialId: number; lineId: number; onClose: () => void }) {
  const q = useQuery({ queryKey: ['inv', 'holds', materialId], queryFn: () => api.get<HoldBoard>(`/api/inventory/holds/materials/${materialId}`) });
  const me = q.data?.lines.find((l) => l.lineId === lineId) ?? null;
  return (
    <Dialog open onClose={onClose} title={`留货：${q.data?.name ?? ''}`} width="max-w-lg">
      {q.error ? (
        <LoadFailed title="留货没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : !q.data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <div className="space-y-4 text-[13.5px]" data-testid="hold-adjust">
          <p className="text-ink-2">
            总仓{' '}
            <b className="num">
              {formatQty(q.data.stockMilli)} {q.data.inventoryUnit}
            </b>
            ，没留出去的{' '}
            <b className="num">
              {formatQty(q.data.freeMilli)} {q.data.inventoryUnit}
            </b>
          </p>
          <ol className="divide-y divide-line rounded-lg border border-line">
            {q.data.lines.map((l, i) => (
              <li key={l.lineId} className={`flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-2 ${l.lineId === lineId ? 'bg-pine-tint/40' : ''}`}>
                <span>
                  {i + 1}. <b>{l.departmentName}</b> <span className="num text-ink-3">{l.docNo}</span>
                </span>
                <span className="num">
                  {l.paused === 'released' ? '放掉了' : l.paused === 'buy' ? '等采购到货' : `留 ${formatQty(l.heldMilli)}`} / 要 {formatQty(l.needMilli)} {l.inventoryUnit}
                </span>
              </li>
            ))}
          </ol>
          {me && me.heldMilli > 0 && <Adjust from={me} others={q.data.lines} onDone={onClose} />}
          {q.data.events.length > 0 && (
            <details>
              <summary className="cursor-pointer text-[13px] font-semibold text-ink-2">最近的变动</summary>
              <ol className="mt-2 space-y-1 text-[12.5px] text-ink-3">
                {q.data.events.slice(0, 20).map((e) => (
                  <li key={e.id}>
                    {formatDateTime(e.at)} · {e.departmentName} {e.docNo} · {HOLD_EVENT_LABELS[e.kind]}
                    {e.deltaMilli !== 0 && <span className="num"> {e.deltaMilli > 0 ? `+${formatQty(e.deltaMilli)}` : `-${formatQty(-e.deltaMilli)}`}</span>}
                    {e.reason && ` · ${e.reason}`}
                    {e.actorName && ` · ${e.actorName}`}
                  </li>
                ))}
              </ol>
            </details>
          )}
        </div>
      )}
    </Dialog>
  );
}

function Adjust({ from, others, onDone }: { from: HoldEntry; others: HoldEntry[]; onDone: () => void }) {
  const { submit, busy, error } = useDeptSubmit('request_hold');
  const unsettled = useHoldUnsettled(from.lineId);
  const targets = others.filter((l) => l.lineId !== from.lineId && l.needMilli > l.heldMilli);
  const [to, setTo] = useState(targets[0]?.lineId ?? 0);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const target = targets.find((t) => t.lineId === to);
  const most = target ? Math.min(from.heldMilli, target.needMilli - target.heldMilli) : 0;
  const n = parseQty(amount || formatQty(most).replace(/,/g, ''));
  const reasonOk = reason.trim().length >= 2;
  const canRelease = from.approved && from.reminded;
  const send = async (body: Record<string, unknown>, done: string) => {
    if (await submit({ url: holdUrl(from.lineId), body: { ...body, reason: reason.trim() }, summary: `${from.departmentName} ${from.docNo} ${from.name}`, done })) onDone();
  };
  return (
    <div className="space-y-3 rounded-lg border border-line p-3">
      <Field label="原因（会告诉对方）" htmlFor="hold-reason">
        <Input id="hold-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="例如：客人在等" data-testid="hold-reason" />
      </Field>
      {targets.length > 0 ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="调给" htmlFor="hold-to" className="min-w-44 flex-1">
            <Select id="hold-to" value={String(to)} onChange={(e) => setTo(Number(e.target.value))} data-testid="hold-to">
              {targets.map((t) => (
                <option key={t.lineId} value={t.lineId}>
                  {t.departmentName}（还差 {formatQty(t.needMilli - t.heldMilli)} {t.inventoryUnit}）
                </option>
              ))}
            </Select>
          </Field>
          <Field label={`多少${from.inventoryUnit}`} htmlFor="hold-qty" className="w-28">
            <Input id="hold-qty" inputMode="decimal" value={amount} placeholder={formatQty(most)} onChange={(e) => setAmount(e.target.value)} data-testid="hold-qty" />
          </Field>
          <Button
            variant="primary"
            loading={busy}
            disabled={unsettled || !reasonOk || !n || n > most}
            onClick={() => void send({ action: 'move', toLineId: to, qtyMilli: n }, '已调过去')}
            data-testid="hold-move"
          >
            调过去
          </Button>
        </div>
      ) : (
        <p className="text-[12.5px] text-ink-3">没有别的部门在等这样东西。没申购的部门急用，直接开领料单，写上原因就能领。</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" loading={busy} disabled={unsettled || !canRelease || !reasonOk} onClick={() => void send({ action: 'release' }, '已放掉')} data-testid="hold-release">
          没来领，放掉
        </Button>
        {!canRelease && <span className="text-[12.5px] text-ink-3">备好几天没来领、系统提醒过以后才能放掉。</span>}
        {from.reminded && <Badge tone="ember">已提醒来领</Badge>}
      </div>
      {unsettled && <p className="text-[12.5px] text-clay">{UNSETTLED}</p>}
      {error && <Notice tone="error" title={error} />}
    </div>
  );
}
