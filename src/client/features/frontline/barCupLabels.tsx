// 吧台新版右栏的「杯贴」（水吧下单自动出杯贴，店主 2026-12-12，docs/HARDWARE.md 第 11.4 节；2027-01-01 扩展按档口分机）：
// 下单自动打到后台选的标签机（支持按档口分开配标签机 + 默认兜底标签机），这里写各台标签机现在怎样；没打出来的杯贴（标签机离线太久、没配好、被取消）
// 一张张列出来（标明档口），每张两个键：「补打」（打到该档口现在选的那台）和「不用打了」（已经手写或按 F7 打过了）。选中的那一单在「没打出来」里的，
// F7 优先补打对应档口那张；别的单 F7 照旧开现成的打印页重打（FRONTLINE_BAR_API 第 3、4 项「有漏打的先补漏打的」）。
// 两个键都带操作编号，走「结果待确认」（lib/localOps.ts）：发以前存进本机、存不了不发；没收到结果的列在这一块里，只能原样重提
// （服务端同一个编号只打一张、只记一次）。本机存储谁都能改：只认这两种请求的封闭格式，说明按服务端取回的杯贴现查。
import { useMemo, useState } from 'react';
import { RotateCw } from 'lucide-react';
import type { CupLabelAlert, CupLabelPrinter, CupLabelStatus } from '@shared/cup-label-print';
import { DEVICE_ERROR_LABELS, DEVICE_STATUS_LABELS } from '@shared/devices';
import { pickupLabel } from '@shared/dining-meals';
import { errorMessage, UncertainError } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';
import { cn, formatTime, uuid } from '../../lib/utils';
import { Badge, Button } from '../../components/ui';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CUP_OP_URL = /^\/api\/dining\/cup-print\/([1-9]\d{0,17})\/(reprint|dismiss)$/;
const isBody = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** 认得的杯贴请求：补打、不用打了（地址、方法、字段都对得上，操作编号就是记录的编号）；认不得的返回 null */
export function cupOpOf(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): { ticketId: number; kind: 'reprint' | 'dismiss' } | null {
  const m = CUP_OP_URL.exec(op.url);
  if (!m || op.method !== 'POST' || !UUID.test(op.key) || !isBody(op.body) || op.body.clientKey !== op.key || Object.keys(op.body).length !== 1) return null;
  return { ticketId: Number(m[1]), kind: m[2] as 'reprint' | 'dismiss' };
}

const cupOps = createLocalOps('yuzu.cupPrintOps.v1', { accept: (op) => cupOpOf(op) !== null });

const whoOf = (t: CupLabelAlert) => (t.pickupNo !== null ? pickupLabel(t.pickupNo) : t.where || t.orderNo);

/** 补打、不用打了的一次请求（新的操作编号） */
export function cupOpFor(t: CupLabelAlert, kind: 'reprint' | 'dismiss', staffId: number): Omit<LocalOp, 'createdAt'> {
  const key = uuid();
  const scope = t.stationName ? `（${t.stationName}）` : '';
  return {
    key,
    method: 'POST',
    url: `/api/dining/cup-print/${t.ticketId}/${kind}`,
    body: { clientKey: key },
    summary: `${kind === 'reprint' ? '补打' : '不用打了'} ${whoOf(t)}${scope} 的杯贴`,
    staffId,
  };
}

/** 发一次（先存本机、存不了不发）：没收到结果抛 UncertainError，记录留着在右栏「杯贴」原样重提 */
export const sendCupOp = (op: Omit<LocalOp, 'createdAt'>) => cupOps.send(op);

/** 本人还没收到结果的杯贴操作（按杯贴）：这几张不再发新的，只能原样重提 */
export function usePendingCupTickets(staffId: number): Set<number> {
  const ops = cupOps.useOps();
  return useMemo(() => new Set(ops.filter((op) => op.staffId === staffId).flatMap((op) => cupOpOf(op)?.ticketId ?? [])), [ops, staffId]);
}

const card = 'rounded-[14px] border border-line bg-card px-4 py-3';

function singlePrinterLine(prefix: string, p: CupLabelPrinter, tail = ''): { text: string; bad: boolean } {
  if (p.problem) return { text: `${prefix}「${p.name}」：现在打不了（${p.problem}）`, bad: true };
  if (p.status !== 'online') {
    const why = (p.statusCode && DEVICE_ERROR_LABELS[p.statusCode]) || DEVICE_STATUS_LABELS[p.status];
    return { text: `${prefix}「${p.name}」：现在${why}，恢复后自动补打`, bad: true };
  }
  return { text: `${prefix}「${p.name}」${tail}`, bad: false };
}

/** 下单自动出打到哪台、现在怎样（单机一行；按档口分机时逐行写明） */
function printerLines(s: CupLabelStatus | null): { key: string; text: string; bad: boolean }[] {
  if (!s) return [{ key: 'loading', text: '正在看杯贴标签机……', bad: false }];
  if (s.localMode) return [{ key: 'local', text: '打印方式是「本机打印」，下单不自动出杯贴（店长可以在后台「门店基本规则」改成服务器直连）', bad: true }];
  const stations = s.stationPrinters ?? [];
  if (!s.printer && stations.length === 0) {
    return [{ key: 'none', text: '后台没选杯贴标签机，下单不自动出（店长在后台「餐饮 → 餐饮设置 → 水吧杯贴」按档口或默认选一台）', bad: true }];
  }
  if (stations.length === 0 && s.printer) {
    return [{ key: 'default', ...singlePrinterLine('下单自动出到', s.printer, '：一杯一张写 1/2，打包的写「打包」') }];
  }
  const rows = stations.map((sp) => ({
    key: `st-${sp.stationId}`,
    ...singlePrinterLine(`${sp.stationName} → `, sp, '（在线）'),
  }));
  if (s.printer) rows.push({ key: 'default', ...singlePrinterLine('其余默认 → ', s.printer, '（在线）') });
  return rows;
}

/** 右栏「杯贴」：打到哪台、没打出来的杯贴（补打、不用打了）、没收到结果的操作（原样重提） */
export function CupLabelCard({ status, onChanged }: { status: CupLabelStatus | null; onChanged: () => void }) {
  const me = useSession().staff.id;
  const pending = cupOps.useOps().filter((op) => op.staffId === me);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tickets = status?.tickets ?? [];
  const lines = printerLines(status);
  const byId = new Map(tickets.map((t) => [t.ticketId, t]));
  const pendingOf = (id: number) => pending.some((op) => cupOpOf(op)?.ticketId === id);

  /** tag：哪个键在转（补打、不用打了按「类别:杯贴」，原样重提按编号） */
  const send = async (op: Omit<LocalOp, 'createdAt'>, tag = op.key) => {
    setBusy(tag);
    setError(null);
    try {
      await sendCupOp(op);
      onChanged();
    } catch (e) {
      setError(e instanceof UncertainError ? `没收到结果：${errorMessage(e)}。记录留在本机，在下面点「原样重提」核对，不会多打` : errorMessage(e));
      onChanged();
    } finally {
      setBusy(null);
    }
  };
  const act = (t: CupLabelAlert, kind: 'reprint' | 'dismiss') => void send(cupOpFor(t, kind, me), `${kind}:${t.ticketId}`);
  /** 待重提的说明按服务端取回的杯贴现查（不信本机存着的） */
  const describe = (op: LocalOp) => {
    const c = cupOpOf(op);
    if (!c) return '这一笔';
    const t = byId.get(c.ticketId);
    const scope = t?.stationName ? `（${t.stationName}）` : '';
    return `${c.kind === 'reprint' ? '补打' : '不用打了'}：${t ? `${whoOf(t)}${scope} 的杯贴（${t.cups} 杯）` : `杯贴 #${c.ticketId}（已经不在「没打出来」里）`}`;
  };

  return (
    <div className={cn(card, tickets.length > 0 && 'border-clay/40 bg-clay-soft/40')} data-testid="bar-cups">
      <h2 className="mb-1 text-[13px] font-bold">{tickets.length > 0 ? <span className="text-clay">{tickets.length} 张杯贴没打出来</span> : '杯贴'}</h2>
      <div className="space-y-0.5" data-testid="bar-cups-printer">
        {lines.map((line) => (
          <p key={line.key} className={cn('text-[12.5px]', line.bad ? 'text-clay' : 'text-ink-2')}>
            {line.text}
          </p>
        ))}
      </div>
      {tickets.length > 0 && (
        <ul className="mt-2 grid gap-1.5" data-testid="bar-cups-missed">
          {tickets.map((t) => (
            <li key={t.ticketId} className="rounded-[10px] border border-clay/20 bg-card px-2.5 py-2" data-testid={`bar-cup-ticket-${t.ticketId}`}>
              <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px]">
                <span className="font-bold">{whoOf(t)}</span>
                {t.stationName && <Badge tone="neutral">{t.stationName}</Badge>}
                {t.pickupNo !== null && t.where && <span className="text-ink-2">{t.where}</span>}
                <span className="num text-[12px] text-ink-3">
                  {formatTime(t.createdAt)} 下单 · {t.cups} 杯
                </span>
              </p>
              <p className="text-[12px] text-clay" data-testid="bar-cup-ticket-state">
                {t.detail}
                {t.prints > 1 && ` · 试过 ${t.prints} 次`}
              </p>
              <div className="mt-1.5 flex gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  loading={busy === `reprint:${t.ticketId}`}
                  disabled={busy !== null || pendingOf(t.ticketId)}
                  onClick={() => act(t, 'reprint')}
                  data-testid="bar-cup-reprint"
                >
                  补打
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  loading={busy === `dismiss:${t.ticketId}`}
                  disabled={busy !== null || pendingOf(t.ticketId)}
                  onClick={() => act(t, 'dismiss')}
                  data-testid="bar-cup-dismiss"
                >
                  不用打了
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {pending.length > 0 && (
        <div className="mt-2 rounded-[10px] border border-clay/30 px-2.5 py-2 text-[12.5px]" data-testid="bar-cups-pending">
          <p className="font-semibold text-clay">{pending.length} 笔杯贴的操作没收到结果：原样重提核对，不会多打</p>
          <ul className="mt-1 grid gap-1">
            {pending.map((op) => (
              <li key={op.key} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">{describe(op)}</span>
                <Button size="sm" icon={<RotateCw className="size-3.5" />} loading={busy === op.key} disabled={busy !== null} onClick={() => void send(op)} data-testid="bar-cups-resend">
                  原样重提
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-1.5 text-[12px] text-clay">
          {error}
        </p>
      )}
      <p className="mt-1.5 text-[12px] text-ink-3">支持按档口分开配标签机，一杯一张按整单连编；选中一单按 F7：没打出来的补打到标签机，别的用现成的打印页重打</p>
    </div>
  );
}
