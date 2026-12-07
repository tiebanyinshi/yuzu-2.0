// 餐厅第 1 批（店主 2026-12-06，docs/DINING_BUFFET_ROOM.md 第 4.1 节）：厨房屏、后厨总览顶上的「厨房单没打出来」横幅。
// 平时什么都不显示；出问题时才出现：打印机缺纸、离线（换好纸、恢复后自动按顺序补打），没打出来的单一张张列出来，
// 每张只有两个键：「补打」（默认打回原来那台，原来那台有问题时可以改打到别台）和「不用打了」（厨房已照屏做了）。
// 两个键都带操作编号，走后厨的「结果待确认」（kitchenOps.tsx / lib/localOps.ts）：发以前存进本机、存不了不发，
// 没收到结果的留在「没收到结果的后厨操作」里只能原样重提（服务端同一个编号只打一张、只记一次）；不做乐观更新，横幅跟着看板刷新。
import { useState } from 'react';
import { Printer, TriangleAlert } from 'lucide-react';
import { KITCHEN_TICKET_STATE_LABELS, type KitchenPrintAlerts, type KitchenTicketAlert } from '@shared/kitchen-print';
import { errorMessage, UncertainError } from '../../lib/api';
import { cn, formatTime, uuid } from '../../lib/utils';
import { useKitchenOp, useKitchenOps } from './kitchenOps';
import { Dialog } from '../../components/Overlay';
import { Button, Notice, Select } from '../../components/ui';

export function KitchenPrintBanner({
  alerts,
  canAct,
  onChanged,
  className,
}: {
  alerts: KitchenPrintAlerts | undefined;
  /** 有「厨房出品」或「餐饮点单」权限的能按（ZB9）；看的页面都已经要这两样之一 */
  canAct: boolean;
  /** 补打、不用打了以后马上刷新看板 */
  onChanged: () => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  if (!alerts) return null;
  const { tickets, printers, localMode } = alerts;
  if (!localMode && printers.length === 0 && tickets.length === 0) return null;
  return (
    <div className={cn('space-y-2', className)} data-testid="kitchen-print-banner">
      {localMode && (
        <Notice tone="warning" title="打印方式是「本机打印」，厨房单不出纸" data-testid="kitchen-print-local">
          档口配了出单打印机，但打印方式是本机打印：厨房单照旧只在屏上。要出纸单，请店长在后台「设置」里把打印方式改成网口打印。
        </Notice>
      )}
      {printers.map((p) => (
        <Notice key={p.deviceId} tone="error" icon={<Printer className="size-5" aria-hidden />} title={`${p.name}：${p.label}`} data-testid={`kitchen-printer-issue-${p.deviceId}`}>
          影响 {p.stations.join('、')}。
          {p.status === 'disabled'
            ? '这台打印机已停用，请店长在后台「设备」里启用，或给档口换一台。'
            : p.code === 'DEVICE_PAPER_OUT'
              ? '换好纸后，没打出来的单会自动按下单顺序补打。'
              : '恢复后，没打出来的单会自动按下单顺序补打。'}
        </Notice>
      ))}
      {tickets.length > 0 && (
        <div role="alert" className="rounded-lg border border-clay/25 bg-clay-soft/60 px-4 py-3" data-testid="kitchen-print-tickets">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <TriangleAlert className="size-5 shrink-0 text-clay" aria-hidden />
            <p className="min-w-0 flex-1 text-[15px] font-bold text-clay">
              {tickets.length} 张厨房单没打出来
              <span className="ml-2 text-[13px] font-normal text-ink-2">菜照常在屏上；换好纸、恢复以后会自动补打，也可以现在处理</span>
            </p>
            <Button size="sm" variant="secondary" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid="kitchen-print-toggle">
              {open ? '收起' : `查看 ${tickets.length} 张`}
            </Button>
          </div>
          {open && (
            <ul className="mt-3 max-h-[50dvh] divide-y divide-clay/15 overflow-y-auto overscroll-contain rounded-md border border-clay/15 bg-card">
              {tickets.map((t) => (
                <TicketRow key={t.ticketId} t={t} targets={alerts.targets} canAct={canAct} onChanged={onChanged} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function TicketRow({ t, targets, canAct, onChanged }: { t: KitchenTicketAlert; targets: KitchenPrintAlerts['targets']; canAct: boolean; onChanged: () => void }) {
  // 原来那台在线就默认打回原来那台；不在线的默认改打第一台在线的
  const original = t.deviceId !== null && targets.some((d) => d.id === t.deviceId) ? t.deviceId : null;
  const [target, setTarget] = useState<number | null>(original ?? targets[0]?.id ?? t.deviceId);
  const [busy, setBusy] = useState<'reprint' | 'dismiss' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const sendOp = useKitchenOp();
  const reprintUrl = `/api/kitchen/tickets/${t.ticketId}/reprint`;
  const dismissUrl = `/api/kitchen/tickets/${t.ticketId}/dismiss`;
  // 这张有没收到结果的补打、「不用打了」：先在「没收到结果的后厨操作」里原样重提，不另发新的（免得多打）
  const pending = useKitchenOps().some((op) => op.url === reprintUrl || op.url === dismissUrl);
  const choices = targets.length > 0 && (original === null || targets.length > 1);

  const run = async (kind: 'reprint' | 'dismiss') => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'reprint') await sendOp(reprintUrl, { clientKey: uuid(), ...(target !== null ? { deviceId: target } : {}) });
      else await sendOp(dismissUrl, { clientKey: uuid() });
      setAsking(false);
      onChanged();
    } catch (e) {
      setAsking(false);
      setError(e instanceof UncertainError ? `没收到结果：${errorMessage(e)}。记录留在本机，在「没收到结果的后厨操作」里点「原样重提」核对，不会多打` : errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5" data-testid={`kitchen-print-ticket-${t.ticketId}`}>
      <div className="min-w-[200px] flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-[15px] font-bold">{t.where}</span>
          <span className="text-[13px] text-ink-2">{t.stationName}</span>
          <span className="num text-[12.5px] text-ink-3">
            {formatTime(t.createdAt)} 下单 · {t.dishes} 道 {t.portions} 份
          </span>
        </p>
        <p className="text-[12.5px] text-clay" data-testid="kitchen-print-ticket-state">
          {t.detail || KITCHEN_TICKET_STATE_LABELS[t.state]}
          {t.prints > 1 && ` · 已打过 ${t.prints} 次`}
        </p>
        {error && (
          <p role="alert" className="mt-1 text-[12.5px] text-clay">
            {error}
          </p>
        )}
      </div>
      {canAct && (
        <div className="flex flex-wrap items-center gap-2">
          {choices && (
            <Select
              fullWidth={false}
              aria-label="补打到哪台打印机"
              value={target === null ? '' : String(target)}
              onChange={(e) => setTarget(e.target.value ? Number(e.target.value) : null)}
              className="h-8 max-w-[180px] text-[13px]"
              data-testid="kitchen-print-target"
            >
              {targets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          )}
          <Button
            size="sm"
            variant="primary"
            loading={busy === 'reprint'}
            disabled={busy !== null || pending || (targets.length === 0 && t.deviceId === null)}
            onClick={() => void run('reprint')}
            data-testid="kitchen-print-reprint"
          >
            补打
          </Button>
          <Button size="sm" variant="ghost" disabled={busy !== null || pending} onClick={() => setAsking(true)} data-testid="kitchen-print-dismiss">
            不用打了
          </Button>
        </div>
      )}
      <Dialog
        open={asking}
        onClose={busy ? () => {} : () => setAsking(false)}
        title="这张厨房单不再打了？"
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsking(false)} disabled={busy !== null}>
              再想想
            </Button>
            <Button variant="danger" loading={busy === 'dismiss'} onClick={() => void run('dismiss')} data-testid="kitchen-print-dismiss-confirm">
              不用打了
            </Button>
          </>
        }
      >
        <p className="text-[14px]">
          {t.where} · {t.stationName}（{t.dishes} 道 {t.portions} 份）：厨房已经照屏做了，这张不再打。之后打印机恢复也不会补打这张。
        </p>
      </Dialog>
    </li>
  );
}
