// 注意项（店主 2026-12-15《后厨&吧台功能优化需求》第 1、3 条，docs/KITCHEN_ATTENTION.md）：厨房出品（档口屏、传菜口）与后厨总览右上角的一个按钮，
// 后厨出单机的异常收在这里。原来一台一条横幅铺在页面顶上（餐厅第 1 批，docs/DINING_BUFFET_ROOM.md 第 4.1 节），出单机一多把屏占满；
// 现在有任何一条异常按钮变红、写条数，点开列档口、设备编号、异常类型、发生时间（kitchenAttentionItems，按钮上的数就是条数）。
// 下面照旧列没打出来的厨房单，每张两个键：「补打」（默认打回原来那台，原来那台有问题时可以改打到别台）和「不用打了」（厨房已照屏做了）。
// 两个键都带操作编号，走后厨的「结果待确认」（kitchenOps.tsx / lib/localOps.ts）：发以前存进本机、存不了不发，
// 没收到结果的留在「没收到结果的后厨操作」里只能原样重提（服务端同一个编号只打一张、只记一次）；不做乐观更新，跟着看板刷新，不另取数。
import { useMemo, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import {
  KITCHEN_ATTENTION_LABELS,
  KITCHEN_TICKET_STATE_LABELS,
  kitchenAttentionItems,
  type KitchenAttentionItem,
  type KitchenAttentionKind,
  type KitchenPrintAlerts,
  type KitchenTicketAlert,
} from '@shared/kitchen-print';
import { errorMessage, UncertainError } from '../../lib/api';
import { formatDate, formatDateTime, formatTime, relativeTime, uuid } from '../../lib/utils';
import { useKitchenOp, useKitchenOps } from './kitchenOps';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Options, Select } from '../../components/ui';

/** 异常类型的颜色：出单机停摆的（离线、连不上、没配好、本机打印）陶土红，等人动手就好的（缺纸、开盖）柚黄，报错、打印失败琥珀，停用的灰 */
const KIND_TONE: Record<KitchenAttentionKind, 'clay' | 'yuzu' | 'ember' | 'neutral'> = {
  offline: 'clay',
  connect: 'clay',
  not_configured: 'clay',
  local_mode: 'clay',
  no_printer: 'clay',
  paper: 'yuzu',
  cover: 'yuzu',
  fault: 'ember',
  print_failed: 'ember',
  disabled: 'neutral',
};

/** 今天的写时刻，早于今天的写日期；后面跟「多久以前」 */
function sinceText(iso: string | null) {
  if (!iso) return '—';
  const sameDay = formatDate(iso) === formatDate(new Date().toISOString());
  return `${sameDay ? formatTime(iso) : formatDateTime(iso)}（${relativeTime(iso)}）`;
}

const COLUMNS: DataColumn<KitchenAttentionItem>[] = [
  {
    key: 'stations',
    header: '档口',
    dataLabel: '档口',
    className: 'min-w-[120px] max-w-[220px] whitespace-normal',
    cell: (r) => <span className="font-semibold">{r.stations.join('、')}</span>,
  },
  {
    key: 'device',
    header: '设备编号',
    dataLabel: '设备编号',
    cell: (r) =>
      r.deviceCode ? (
        <span className="flex flex-col">
          <span className="num font-semibold whitespace-nowrap">{r.deviceCode}</span>
          {r.deviceName && <span className="text-[12px] text-ink-3">{r.deviceName}</span>}
        </span>
      ) : (
        <span className="text-ink-3">—</span>
      ),
  },
  {
    key: 'kind',
    header: '异常类型',
    dataLabel: '异常类型',
    className: 'min-w-[200px] max-w-[360px] whitespace-normal',
    cell: (r) => (
      <span className="flex flex-col items-start gap-1">
        <Badge tone={KIND_TONE[r.kind]}>{KITCHEN_ATTENTION_LABELS[r.kind]}</Badge>
        {r.detail !== KITCHEN_ATTENTION_LABELS[r.kind] && <span className="text-[12.5px] text-ink-2">{r.detail}</span>}
      </span>
    ),
    cellTestId: (r) => `kitchen-attention-kind-${r.kind}`,
  },
  {
    key: 'since',
    header: '发生时间',
    dataLabel: '发生时间',
    cell: (r) => <span className="num whitespace-nowrap text-ink-2">{sinceText(r.since)}</span>,
  },
];

export function KitchenAttentionButton({
  alerts,
  canAct,
  onChanged,
}: {
  /** 看板带的（厨房出品 5 秒、后厨总览 10 秒取一次）；还没取到为 undefined */
  alerts: KitchenPrintAlerts | undefined;
  /** 有「厨房出品」或「餐饮点单」权限的能按补打、不用打了（ZB9）；看的页面都已经要这两样之一 */
  canAct: boolean;
  /** 补打、不用打了以后马上刷新看板 */
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const items = useMemo(() => kitchenAttentionItems(alerts), [alerts]);
  const n = items.length;
  return (
    <>
      <Button
        size="sm"
        variant={n ? 'danger' : 'secondary'}
        icon={<TriangleAlert className="size-4" aria-hidden />}
        onClick={() => setOpen(true)}
        aria-label={n ? `注意项：${n} 条出单机异常` : alerts ? '注意项：出单机都正常' : '注意项'}
        data-testid="kitchen-attention"
        data-count={n}
      >
        注意项{n > 0 && <span className="num">({n})</span>}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={n ? `注意项 · ${n} 条出单机异常` : '注意项'}
        description="后厨出单机的状态，跟着看板自动刷新。缺纸、离线恢复以后，没打出来的单会自动按下单顺序补打"
        width="max-w-4xl"
        footer={
          <Button variant="secondary" onClick={() => setOpen(false)}>
            关闭
          </Button>
        }
      >
        <div className="space-y-5" data-testid="kitchen-attention-dialog">
          <DataTable
            columns={COLUMNS}
            rows={alerts ? items : undefined}
            rowKey={(r) => r.key}
            rowTestId={(r) => `kitchen-attention-row-${r.key}`}
            empty="后厨出单机都正常"
            emptyDescription="有出单机离线、连不上、缺纸或者单没打出来时，按钮会变红"
            caption="后厨出单机异常"
            testId="kitchen-attention-list"
          />
          {alerts && alerts.tickets.length > 0 && (
            <section aria-labelledby="kitchen-attention-tickets" data-testid="kitchen-print-tickets">
              <h3 id="kitchen-attention-tickets" className="text-[15px] font-bold text-clay">
                {alerts.tickets.length} 张厨房单没打出来
                <span className="ml-2 text-[13px] font-normal text-ink-2">菜照常在屏上；换好纸、恢复以后会自动补打，也可以现在处理</span>
              </h3>
              <ul className="mt-2 divide-y divide-clay/15 rounded-md border border-clay/20 bg-card">
                {alerts.tickets.map((t) => (
                  <TicketRow key={t.ticketId} t={t} targets={alerts.targets} canAct={canAct} onChanged={onChanged} />
                ))}
              </ul>
            </section>
          )}
        </div>
      </Dialog>
    </>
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
              <Options of={targets} />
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
