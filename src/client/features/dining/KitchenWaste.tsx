// 损耗快记（8.4.2，店主 2026-12-06，docs/KITCHEN_OVERVIEW.md 第 2.3 节）：五个大图标按原因（剩菜、变质、做坏 / 掉了、客人退回、过期），
// 点一个 → 选记的是什么（托盘、菜品、原料）→ 几份 / 多少 → 记下。记菜品、原料的走自动扣料（不开报损单、不走确认，店主 2026-12-06）。
// 下面是今天按原因的横条（几笔；有「看成本」权限的看钱）与最近几条（当天的能撤销，扣的料一起冲回）。
// 写入带操作编号；没收到结果原样重发一次同一个编号；还不确定时弹窗不关、按钮变成「按原样再发一次」（同一个编号，服务端只记一条）。

import { useMemo, useState } from 'react';
import { ArrowDownToLine, Bug, CookingPot, Hourglass, Recycle, Search, Undo2, type LucideIcon } from 'lucide-react';
import { formatQty } from '@shared/quantity';
import { MAX_WASTE_PORTIONS, WASTE_REASON_LABELS, WASTE_REASONS, WASTE_SUBJECT_LABELS, type WasteDay, type WasteOptions, type WasteReason, type WasteRecord } from '@shared/kitchen-waste';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { KitchenOpsPanel, useKitchenOp } from './kitchenOps';
import { cn, uuid } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Dialog } from '../../components/Overlay';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { MilliQtyInput, QtyInput } from '../../components/QtyInput';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Button, Input, Segmented, Select, Skeleton } from '../../components/ui';
import { useToast } from '../../components/Toast';

export const WASTE_ICONS: Record<WasteReason, LucideIcon> = { leftover: CookingPot, spoiled: Bug, dropped: ArrowDownToLine, returned: Undo2, expired: Hourglass };
/** 每种原因一个令牌色（意义不只靠颜色：旁边都写字） */
const REASON_TONE: Record<WasteReason, { bar: string; soft: string; text: string }> = {
  leftover: { bar: 'bg-yuzu', soft: 'bg-yuzu-soft', text: 'text-ink' },
  spoiled: { bar: 'bg-clay', soft: 'bg-clay-soft', text: 'text-clay' },
  dropped: { bar: 'bg-ink-3', soft: 'bg-paper-2', text: 'text-ink-2' },
  returned: { bar: 'bg-pine', soft: 'bg-pine-tint', text: 'text-pine' },
  expired: { bar: 'bg-clay/60', soft: 'bg-clay-soft', text: 'text-clay' },
};

const qtyText = (r: Pick<WasteRecord, 'qtyMilli' | 'unit'>) => `${formatQty(r.qtyMilli)} ${r.unit}`;

/** 五个大图标按钮 */
export function WasteButtons({ onPick }: { onPick: (r: WasteReason) => void }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2.5 sm:gap-3" data-testid="waste-buttons">
      {WASTE_REASONS.map((r) => {
        const Icon = WASTE_ICONS[r];
        return (
          <li key={r}>
            <button
              type="button"
              onClick={() => onPick(r)}
              className={cn(
                'tap relative flex min-h-[84px] w-full touch-manipulation flex-col items-center justify-center gap-2 rounded-[14px] border border-line px-2 py-3 transition-colors hover:border-ink-3 active:scale-[0.97]',
                REASON_TONE[r].soft,
              )}
              data-testid={`waste-${r}`}
            >
              <Icon className={cn('size-7', REASON_TONE[r].text)} aria-hidden strokeWidth={1.8} />
              <span className="text-[13px] font-semibold whitespace-nowrap text-ink">{WASTE_REASON_LABELS[r]}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** 今天的损耗：按原因的横条 + 最近几条（能撤销） */
export function WasteSummary({ day, onChange }: { day: WasteDay; onChange: (d: WasteDay) => void }) {
  const toast = useToast();
  const [voiding, setVoiding] = useState<WasteRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const live = day.records.filter((r) => !r.voided);
  const max = Math.max(1, ...day.byReason.map((b) => b.count));
  // 扣过库存的那几种原因都有成本才给合计（有物料还没成本的不给）；一笔都没扣过不显示
  const costed = live.filter((r) => r.deducted);
  const totalCost = day.canSeeCost && costed.length > 0 && costed.every((r) => r.costCents !== null) ? costed.reduce((n, r) => n + (r.costCents ?? 0), 0) : null;

  const doVoid = async (reason: string) => {
    if (!voiding) return;
    setBusy(true);
    try {
      onChange(await api.post<WasteDay>(`/api/kitchen/waste/${voiding.id}/void`, { reason }));
      setVoiding(null);
      toast({ tone: 'success', title: `已撤销「${voiding.name}」`, body: voiding.deducted ? '扣的料一起冲回了' : undefined });
    } catch (e) {
      // 撤销本身重发也不会多撤（撤过的照旧返回）
      toast({ tone: 'error', title: e instanceof UncertainError ? '不确定撤销了没有' : '没撤销成', body: e instanceof UncertainError ? '等一下看这一条有没有划掉，没有再撤一次' : errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-6 border-t border-line pt-5" data-testid="waste-summary">
      <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
        <span className="inline-flex items-baseline gap-1">
          <span className="num text-[32px] leading-none font-bold">{live.length}</span>
          <span className="text-[13px] text-ink-3">笔损耗 · 今天</span>
        </span>
        {totalCost !== null && (
          <span className="inline-flex items-baseline gap-1.5 pb-0.5">
            <span className="text-[13px] text-ink-3">折成用料</span>
            <Money cents={totalCost} size="key" />
          </span>
        )}
      </div>
      {live.length > 0 && (
        <ul className="mt-5 space-y-3">
          {day.byReason
            .filter((b) => b.count > 0)
            .map((b) => (
              <li key={b.reason} className="grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-3">
                <span className="text-[13px] whitespace-nowrap text-ink-2">{WASTE_REASON_LABELS[b.reason]}</span>
                <span className="h-3 overflow-x-clip rounded-full bg-paper-3/70" role="img" aria-label={`${WASTE_REASON_LABELS[b.reason]} ${b.count} 笔`}>
                  <span className={cn('block h-full rounded-full', REASON_TONE[b.reason].bar)} style={{ width: `${Math.max(6, (b.count / max) * 100)}%` }} />
                </span>
                <span className="num text-[13px] whitespace-nowrap">
                  {b.count} 笔{b.costCents !== null && day.canSeeCost ? <span className="ml-2 text-ink-3">¥{(b.costCents / 100).toFixed(2)}</span> : null}
                </span>
              </li>
            ))}
        </ul>
      )}
      {day.records.length > 0 && (
        <ul className="mt-5 divide-y divide-line" data-testid="waste-records">
          {day.records.slice(0, 6).map((r) => {
            const Icon = WASTE_ICONS[r.reason];
            return (
              <li key={r.id} className={cn('flex items-center gap-3 py-2.5', r.voided && 'opacity-60')} data-testid={`waste-record-${r.id}`}>
                <Icon className={cn('size-4 shrink-0', REASON_TONE[r.reason].text)} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className={cn('block truncate text-[13.5px]', r.voided && 'line-through')}>
                    {r.name} <span className="num text-ink-3">{qtyText(r)}</span>
                  </span>
                  <span className="block truncate text-[12px] text-ink-3">
                    {WASTE_REASON_LABELS[r.reason]} · {r.staffName} · {new Date(r.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                    {r.voided ? ` · 已撤销：${r.voided.reason}` : r.deducted ? ' · 扣了库存' : ''}
                  </span>
                </span>
                {!r.voided && (
                  <Button size="sm" variant="ghost" onClick={() => setVoiding(r)} data-testid={`waste-void-${r.id}`}>
                    撤销
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <ReasonDialog
        open={voiding !== null}
        title={`撤销「${voiding?.name ?? ''}」这条损耗`}
        description={voiding?.deducted ? '扣的料会一起冲回。只能撤销今天记的。' : '只能撤销今天记的。'}
        confirmLabel="撤销这条"
        danger
        busy={busy}
        reasons={['点错了', '数量记错了', '原因选错了']}
        testId="waste-void"
        onClose={() => setVoiding(null)}
        onConfirm={(r) => void doVoid(r)}
      />
    </div>
  );
}

type Pick_ = { subject: 'tray' | 'item' | 'material'; id: number; name: string; unit: string; decimals: 0 | 1 | 2 | 3 };

/** 记一笔：选记的是什么、几份 / 多少，记下。还不确定时不关，原样再发 */
export function WasteDialog({ reason, onClose, onSaved }: { reason: WasteReason | null; onClose: () => void; onSaved: (d: WasteDay) => void }) {
  const toast = useToast();
  const open = reason !== null;
  const [opts, setOpts] = useState<WasteOptions | null>(null);
  const [optsFailed, setOptsFailed] = useState(false);
  const [subject, setSubject] = useState<Pick_['subject']>('tray');
  const [chosen, setChosen] = useState<Pick_ | null>(null);
  const [qty, setQty] = useState(1000);
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [term, setTerm] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 还不确定的那一次：同一个编号与原请求（只能原样再发）
  const [pending, setPending] = useState<{ body: Record<string, unknown> & { clientKey: string } } | null>(null);

  const loadOpts = async () => {
    setOptsFailed(false);
    try {
      const o = await api.get<WasteOptions>('/api/kitchen/waste/options');
      setOpts(o);
      setSubject(o.trays.length ? 'tray' : 'item');
      setWarehouseId(o.defaultWarehouseId);
    } catch {
      setOptsFailed(true);
    }
  };
  useResetOnOpen(open, () => {
    setChosen(null);
    setQty(1000);
    setTerm('');
    setHint(null);
    setPending(null);
    void loadOpts();
  });

  const choices: Pick_[] = useMemo(() => {
    if (!opts) return [];
    const all: Pick_[] =
      subject === 'tray'
        ? opts.trays.map((t) => ({ subject, id: t.id, name: t.name, unit: '份', decimals: 0 }))
        : subject === 'item'
          ? opts.items.map((i) => ({ subject, id: i.id, name: i.name, unit: '份', decimals: 0 }))
          : opts.materials.map((m) => ({ subject, id: m.id, name: m.name, unit: m.unit, decimals: m.decimals }));
    const t = term.trim();
    return t ? all.filter((c) => c.name.includes(t)) : all;
  }, [opts, subject, term]);

  const sendOp = useKitchenOp();
  const send = async (body: Record<string, unknown> & { clientKey: string }) => {
    setBusy(true);
    try {
      // 先存本机再发（kitchenOps.tsx）；没收到结果的留在本机，弹窗不关、只能原样再发，关了也能在上方原样重提
      const day = await sendOp<WasteDay>('/api/kitchen/waste', body);
      onSaved(day);
      toast({ tone: 'success', title: `记下了：${String(body.name)}`, body: day.records[0]?.deducted ? '会从库存里扣掉' : undefined });
      onClose();
    } catch (e) {
      if (e instanceof UncertainError) {
        setPending({ body });
        return;
      }
      setPending(null);
      toast({ tone: 'error', title: '没记上', body: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (!chosen || !reason) return;
    void send({
      clientKey: uuid(),
      reason,
      subject: chosen.subject,
      subjectId: chosen.id,
      qtyMilli: qty,
      warehouseId: chosen.subject === 'material' ? warehouseId : null,
      name: chosen.name,
    });
  };

  const close = () => {
    if (pending) toast({ tone: 'info', title: '刚才那一笔还不确定记上没有', body: '已存在这台机器上：后厨总览上方「没收到结果」里原样重提，确认以前别另外再记同一笔' });
    onClose();
  };

  const Icon = reason ? WASTE_ICONS[reason] : CookingPot;
  return (
    <Dialog
      open={open}
      onClose={close}
      title={
        <span className="flex items-center gap-2">
          <Icon className="size-5 text-ink-3" aria-hidden />
          记损耗 · {reason ? WASTE_REASON_LABELS[reason] : ''}
        </span>
      }
      width="max-w-xl"
      dismissible={!pending}
      footer={
        pending ? (
          <div className="flex w-full flex-wrap items-center justify-end gap-3">
            <span className="mr-auto text-[13px] text-clay">不确定记上没有：只能按原样再发一次（不会多记）</span>
            <Button variant="ghost" onClick={close}>
              先关掉，稍后核对
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void send(pending.body)} data-testid="waste-resend">
              按原样再发一次
            </Button>
          </div>
        ) : (
          <div className="flex w-full flex-wrap items-center justify-end gap-3">
            <Button variant="ghost" onClick={close}>
              取消
            </Button>
            <Button variant="primary" disabled={!chosen} loading={busy} onClick={submit} data-testid="waste-submit">
              {chosen ? `记 ${chosen.name} ${formatQty(qty)} ${chosen.unit}` : '先选记的是什么'}
            </Button>
          </div>
        )
      }
    >
      {!pending && <KitchenOpsPanel className="mb-4" />}
      {optsFailed ? (
        <LoadFailed title="能选的菜和原料没取回来" onRetry={() => void loadOpts()} />
      ) : !opts ? (
        <Skeleton className="h-48" />
      ) : (
        <fieldset disabled={!!pending} className="space-y-4">
          <Segmented
            value={subject}
            onChange={(v) => {
              setSubject(v);
              setChosen(null);
              setQty(1000);
            }}
            ariaLabel="记的是什么"
            options={(['tray', 'item', 'material'] as const).map((s) => ({ value: s, label: WASTE_SUBJECT_LABELS[s], disabled: s === 'tray' && opts.trays.length === 0 }))}
          />
          <label className="relative block">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" aria-hidden />
            <Input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="找一找" className="pl-9" aria-label="找一找" />
          </label>
          <ul className="grid max-h-[40dvh] grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2 overflow-y-auto overscroll-contain" data-testid="waste-choices">
            {choices.length === 0 ? (
              <li className="col-span-full py-6 text-center text-[13px] text-ink-3">{subject === 'item' ? '没有进厨房或设了用料的菜' : '没有能选的'}</li>
            ) : (
              choices.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setChosen(c);
                      setQty(1000);
                    }}
                    aria-pressed={chosen?.id === c.id && chosen.subject === c.subject}
                    className={cn(
                      'tap relative w-full truncate rounded-[10px] border px-3 py-2.5 text-left text-[13.5px] transition-colors',
                      chosen?.id === c.id && chosen.subject === c.subject ? 'border-pine bg-pine-tint font-semibold text-pine' : 'border-line bg-card hover:border-ink-3',
                    )}
                  >
                    {c.name}
                  </button>
                </li>
              ))
            )}
          </ul>
          {chosen && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[12px] bg-paper-2 px-4 py-3">
              <span className="text-[13px] text-ink-2">{chosen.subject === 'material' ? `多少（${chosen.unit}）` : '几份'}</span>
              {chosen.subject === 'material' ? (
                <MilliQtyInput valueMilli={qty} decimals={chosen.decimals} onChange={setQty} onHint={setHint} label={`${chosen.name}的数量`} testId="waste-qty" />
              ) : (
                <QtyInput value={qty / 1000} max={MAX_WASTE_PORTIONS} onChange={(n) => setQty(n * 1000)} onHint={setHint} label={`${chosen.name}的份数`} testId="waste-qty" />
              )}
              {chosen.subject === 'material' && opts.warehouses.length > 1 && (
                <Select value={warehouseId ?? ''} onChange={(e) => setWarehouseId(Number(e.target.value))} aria-label="从哪个仓扣" fullWidth={false}>
                  {opts.warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      从{w.name}扣
                    </option>
                  ))}
                </Select>
              )}
              {hint && <span className="w-full text-[12.5px] text-clay">{hint}</span>}
            </div>
          )}
          {!opts.deducting && <p className="text-[12.5px] text-ink-3">库存的自动扣料关着：这一笔只记下来，不扣库存</p>}
          {chosen?.subject === 'item' && !opts.items.find((i) => i.id === chosen.id)?.hasRecipe && <p className="text-[12.5px] text-ink-3">这道菜没设成本卡：只记下来，不扣库存</p>}
          {chosen?.subject === 'tray' && <p className="text-[12.5px] text-ink-3">托盘只记下来，不扣库存（看哪道菜总是备多了）</p>}
        </fieldset>
      )}
    </Dialog>
  );
}

/** 后厨总览里的「损耗」一块：按钮 + 今天 */
export function WastePanelBody({ day, failed, retry, onChange }: { day: WasteDay | null; failed: boolean; retry: () => void; onChange: (d: WasteDay) => void }) {
  const [reason, setReason] = useState<WasteReason | null>(null);
  return (
    <>
      <WasteButtons onPick={setReason} />
      {day ? <WasteSummary day={day} onChange={onChange} /> : failed ? <LoadFailed title="今天的损耗没取回来" onRetry={retry} /> : <Skeleton className="mt-6 h-24" />}
      <WasteDialog reason={reason} onClose={() => setReason(null)} onSaved={onChange} />
    </>
  );
}

/** 厨房出品屏页头上的「记损耗」：先点原因，再记（记完不用刷新出品屏） */
export function WasteQuickButton() {
  const [picking, setPicking] = useState(false);
  const [reason, setReason] = useState<WasteReason | null>(null);
  return (
    <>
      <Button size="sm" variant="secondary" icon={<Recycle className="size-4" aria-hidden />} onClick={() => setPicking(true)} data-testid="kitchen-waste">
        记损耗
      </Button>
      <Dialog open={picking} onClose={() => setPicking(false)} title="记损耗：先点原因">
        <WasteButtons
          onPick={(r) => {
            setPicking(false);
            setReason(r);
          }}
        />
      </Dialog>
      <WasteDialog reason={reason} onClose={() => setReason(null)} onSaved={() => undefined} />
    </>
  );
}
