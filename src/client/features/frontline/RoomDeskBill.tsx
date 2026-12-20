/**
 * 房态页「消费明细」（输 xf，房态优化需求 4、5，docs/CRM_ROOM_FLOW.md 第 33 节）：选中房间里一位客人的手牌账单——
 *   查：项目、数量、单价、金额、技师、时间、经办人（退掉的灰着、留原因）；
 *   改：选中一行「调整」走收银台现成的单项操作（赠送 / 打折 / 改价 / 退项，超过自己那档要当场授权，CashierLineOps.tsx）；
 *       「拆项」把数量拆成两行（例如 3 份拆出 1 份，好单独退、单独转、单独打折），原行作废留痕；「转项」走现成的转单（MoveLinesDialog）；
 *   打：「打消费单」打这一张手牌的预结单（补打也是这个）。
 * 规则、权限都以服务端为准；拆项带操作编号（与转单同一类「结果待确认」）。
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Printer, Scissors } from 'lucide-react';
import type { BillLine, FrontdeskBoard, VisitDetail } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice } from '../../components/ui';
import { openPrebill } from '../frontdesk/hotkeys';
import { MoveLinesDialog, moveBlock } from '../frontdesk/MoveLinesDialog';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { fk } from '../frontdesk/queries';
import { LineOpStrip } from './CashierLineOps';

/** 这一行能不能拆：与服务端 splitLine 一致的几条（服务端照样核对） */
export function splitBlock(l: BillLine): string | null {
  if (l.status !== 'active') return '已经退掉了';
  if (l.quantity < 2) return '数量只有 1，不用拆';
  if (l.sessionId !== null || l.source === 'room') return '技师的钟、房费不拆：要分开做的退项后重新加';
  if (l.addonOf) return '加料跟着主菜走';
  if (l.discount) return '打过折的先恢复原价再拆';
  return null;
}

export function RoomBillDialog({ visitId, roomKey, title, onClose, onChanged }: { visitId: number; roomKey?: string; title: string; onClose: () => void; onChanged: () => void }) {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const hasFrontdeskRead = can('frontdesk.read');
  const canEditLines = can('frontdesk.operate') || can('frontdesk.checkout') || can('frontdesk.correct');
  const q = useQuery({
    queryKey: hasFrontdeskRead ? fk.visit(visitId) : ['room-center', 'guest-bill', roomKey, visitId],
    queryFn: () => api.get<VisitDetail>(hasFrontdeskRead ? `/api/frontdesk/visits/${visitId}` : `/api/room-center/rooms/${encodeURIComponent(roomKey!)}/guests/${visitId}/bill`),
    enabled: hasFrontdeskRead || !!roomKey,
  });
  const board = useQuery({
    queryKey: fk.board,
    queryFn: () => api.get<FrontdeskBoard>('/api/frontdesk/board'),
    enabled: hasFrontdeskRead,
  });
  const [act, setAct] = useState<{ id: number; kind: 'op' | 'split' } | null>(null);
  const [moving, setMoving] = useState(false);
  const [qty, setQty] = useState('1');
  const [reason, setReason] = useState('');
  const split = useFrontdeskOp<VisitDetail>({ type: 'line_move', visitId, staffName: session.staff.displayName, pick: (found) => (found.type === 'line_move' ? found.visit : null) });
  const v = q.data;
  const done = (next: VisitDetail, message: string) => {
    q.refetch().catch(() => {});
    setAct(null);
    onChanged();
    toast({
      tone: 'success',
      title: message,
      body: `手牌 ${next.tag.code} 现在账上 ${formatYuan(next.lines.filter((l) => l.status === 'active').reduce((n, l) => n + (l.discount?.finalAmount ?? l.amount), 0))}`,
    });
  };
  const line = v && act ? v.lines.find((l) => l.id === act.id) : undefined;
  const n = Number(qty);
  const splitProblem = !line
    ? null
    : (splitBlock(line) ?? (!Number.isInteger(n) || n < 1 || n >= line.quantity ? `拆出 1–${line.quantity - 1} 份` : reason.trim().length < 2 ? '写原因（至少 2 个字）' : null));
  const doSplit = async () => {
    if (!line || splitProblem) return;
    const r = await split.submit((key) => ({
      url: `/api/frontdesk/lines/${line.id}/split`,
      body: { clientKey: key, quantity: n, reason: reason.trim() },
      tagCodes: [v!.tag.code],
      summary: `拆项「${line.name} × ${line.quantity}」拆出 ${n} 份（${reason.trim()}）`,
      amount: null,
    }));
    if (r) done(r, `「${line.name}」拆成 ${line.quantity - n} + ${n} 两行`);
  };
  const columns: DataColumn<BillLine>[] = [
    {
      key: 'name',
      header: '项目',
      cell: (l) => (
        <span className={cn(l.status === 'voided' && 'text-ink-3 line-through')}>
          {l.name}
          {l.status === 'voided' && l.voidReason && <span className="ml-1.5 text-[12px] no-underline">（退：{l.voidReason}）</span>}
        </span>
      ),
    },
    { key: 'qty', header: '数量', numeric: true, cell: (l) => l.quantity },
    { key: 'unit', header: '单价', numeric: true, cell: (l) => formatYuan(l.unitPrice) },
    {
      key: 'amount',
      header: '金额',
      numeric: true,
      cell: (l) =>
        l.discount ? (
          <span title={`原价 ${formatYuan(l.amount)}；${l.discount.reason}`}>
            <span className="mr-1 text-[12px] text-ink-3 line-through">{formatYuan(l.amount)}</span>
            {formatYuan(l.discount.finalAmount)}
          </span>
        ) : (
          formatYuan(l.amount)
        ),
    },
    { key: 'tech', header: '技师', cell: (l) => (l.technician ? `${l.technician.techNo} 号 ${l.technician.name}` : '—') },
    { key: 'at', header: '时间', cell: (l) => formatTime(l.postedAt) },
    { key: 'by', header: '经办', cell: (l) => l.postedByName },
    ...(canEditLines
      ? [
          {
            key: 'ops',
            header: '',
            align: 'right' as const,
            sticky: 'right' as const,
            cell: (l: BillLine) =>
              l.status === 'active' ? (
                <span className="flex justify-end gap-1">
                  <Button size="sm" variant="secondary" onClick={() => setAct({ id: l.id, kind: 'op' })} data-testid={`bill-line-op-${l.id}`}>
                    调整
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Scissors className="size-3.5" />}
                    disabled={!!splitBlock(l)}
                    title={splitBlock(l) ?? undefined}
                    onClick={() => {
                      setQty('1');
                      setReason('');
                      split.clearError();
                      setAct({ id: l.id, kind: 'split' });
                    }}
                    data-testid={`bill-line-split-${l.id}`}
                  >
                    拆
                  </Button>
                  <Button size="sm" variant="ghost" disabled={!!moveBlock(l)} title={moveBlock(l) ?? undefined} onClick={() => setMoving(true)} data-testid={`bill-line-move-${l.id}`}>
                    转
                  </Button>
                </span>
              ) : null,
          },
        ]
      : []),
  ];
  const active = v?.lines.filter((l) => l.status === 'active') ?? [];
  const total = active.reduce((s, l) => s + (l.discount?.finalAmount ?? l.amount), 0);
  return (
    <>
      <Dialog
        open={!moving}
        onClose={split.busy ? () => {} : onClose}
        width="max-w-4xl"
        title={title}
        description="项目、数量、单价、金额、技师、时间都在这里；调整（赠送 / 打折 / 改价 / 退项）、拆项、转项都留痕，权限以系统为准"
        footer={
          <>
            <span className="mr-auto text-[14px]" data-testid="room-bill-total">
              {active.length} 项，合计 <b className="num">{formatYuan(total)}</b>
            </span>
            <Button
              variant="secondary"
              icon={<Printer className="size-4" />}
              disabled={!v}
              onClick={() => {
                if (!v) return;
                const ok = hasFrontdeskRead
                  ? openPrebill(v, [v.id])
                  : !!window.open(`/print/prebill/${v.id}?auto=1${roomKey ? `&room=${encodeURIComponent(roomKey)}` : ''}`, '_blank', 'popup,width=420,height=760');
                if (!ok) toast({ tone: 'error', title: '打印窗口被浏览器拦下了', body: '允许这个网站弹出窗口后再按一次' });
              }}
              data-testid="room-bill-print"
            >
              打消费单
            </Button>
            <Button variant="ghost" onClick={onClose}>
              关闭
            </Button>
          </>
        }
      >
        <div className="space-y-3" data-testid="room-bill">
          <PendingPanel op={split} onResolved={(r) => done(r, '拆项已经生效')} />
          <DataTable
            columns={columns}
            rows={v?.lines}
            rowKey={(l) => l.id}
            variant="plain"
            loading={q.isPending}
            failed={q.isError}
            onRetry={() => void q.refetch()}
            empty="这张手牌上还没有消费"
            rowClassName={(l) => (act?.id === l.id ? 'bg-pine-tint/40' : undefined)}
            rowTestId={(l) => `room-bill-line-${l.id}`}
          />
          {v && line && act?.kind === 'op' && (
            <LineOpStrip key={line.id} visit={v} line={line} rules={board.data?.rules} onClose={() => setAct(null)} onDone={(next, message) => done(next, message)} />
          )}
          {v && line && act?.kind === 'split' && (
            <div className="space-y-3 rounded-lg border border-line bg-paper-2 p-3" data-testid="room-bill-split">
              <p className="text-[14px] font-bold">
                拆项 ·「{line.name} × {line.quantity}」
              </p>
              <div className="grid gap-3 sm:grid-cols-[140px_minmax(0,1fr)]">
                <Field label="拆出几份" htmlFor="split-qty">
                  <Input id="split-qty" inputMode="numeric" className="num" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))} data-testid="split-qty" />
                </Field>
                <Field label="原因" htmlFor="split-reason">
                  <Input id="split-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="例如 一份要退、一份转给同行的客人" data-testid="split-reason" />
                </Field>
              </div>
              {Number.isInteger(n) && n >= 1 && n < line.quantity && (
                <p className="text-[13px] text-ink-2">
                  原来这一行作废（写明拆项），变成「× {line.quantity - n}」和「× {n}」两行，单价、技师、时间不变
                </p>
              )}
              {split.state.phase === 'error' && <Notice tone="error" title={split.state.message} />}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setAct(null)} disabled={split.busy}>
                  不拆了
                </Button>
                <Button variant="primary" disabled={!!splitProblem || split.locked} loading={split.busy} onClick={() => void doSplit()} title={splitProblem ?? undefined} data-testid="split-submit">
                  拆开
                </Button>
              </div>
            </div>
          )}
        </div>
      </Dialog>
      {v && moving && (
        <MoveLinesDialog
          open
          visit={v}
          tags={board.data?.tags ?? []}
          rules={board.data?.rules}
          onClose={() => setMoving(false)}
          onDone={(next) => {
            setMoving(false);
            done(next, '转项已经生效');
          }}
        />
      )}
    </>
  );
}
