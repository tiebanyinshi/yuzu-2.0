/**
 * 团队预订（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节；/crm/group-bookings）：管家部与值班经理以上维护——
 *   · 预订：按日期列，新建、改、取消，从表格贴进来批量导入（一行不对整批不写，报第几行）；
 *   · 套餐：管家预先配好的团队套餐（门票、怎么买单、部分自付时主手牌付哪些、每人参考价）。
 * 发牌在发卡台的「团队」页签（/crm/frontdesk?tab=groups）按预订分批发。
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import {
  bookingQuote,
  dealPriceText,
  discountRateText,
  GROUP_BOOKING_STATUS_LABELS,
  GROUP_PAY_MODE_LABELS,
  GROUP_PAY_MODES,
  groupBookingCanEnd,
  groupBookingShownStatus,
  MAX_IMPORT_ROWS,
  MAX_PACKAGE_LINES,
  MAX_PACKAGE_QTY,
  packageListCents,
  packageListText,
  quotaText,
  quotaTotal,
  type GroupBookingSummary,
  type GroupPackage,
  type GroupPackageOptions,
  type GroupPayMode,
  type GroupQuotaLine,
} from '@shared/group-reception';
import { lineName } from '@shared/catalog';
import { shiftDate } from '@shared/labels';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { tierLabelsOf } from '@shared/technicians';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { useBusinessToday } from '../../lib/revenue';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { DateNav } from '../../components/DateNav';
import { LoadFailed } from '../../components/LoadFailed';
import { QtyInput } from '../../components/QtyInput';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog, DialogActions } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, ConfirmCheck, Field, Input, MoneyInput, Notice, Options, Segmented, Select, Skeleton, Textarea } from '../../components/ui';
import { uuid } from '../../lib/utils';
import { invalidateDomain } from '../../lib/queryDomains';
import { BookingDialog, GroupOpsPanel, groupKeys, PendingLockNotice, usePackages } from './groupKit';
import { ConfirmationDialog } from './GroupConfirmation';
import { closeOp, useGroupOp, useGroupOps } from './groupOps';

/** 预订最远能建到几天以后 */
const AHEAD_DAYS = 90;

export function GroupBookingsPage() {
  const can = useCan();
  const [tab, setTab] = useState<'bookings' | 'packages'>('bookings');
  if (!can('group.manage')) return <Notice tone="warning" title="看团队预订要「团队预订」权限（值班经理以上、管家部）" />;
  return (
    <div className="space-y-4" data-testid="group-bookings-page">
      <PageHeader title="团队预订" subtitle="团队到店后，在发卡台按预订分批发牌。" />
      <Segmented
        value={tab}
        onChange={setTab}
        options={[
          { value: 'bookings', label: '预订' },
          { value: 'packages', label: '套餐' },
        ]}
        ariaLabel="团队预订页签"
      />
      {tab === 'bookings' ? <BookingsTab /> : <PackagesTab />}
    </div>
  );
}

function BookingsTab() {
  const today = useBusinessToday();
  const qc = useQueryClient();
  const toast = useToast();
  const [date, setDate] = useState(today);
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState<GroupBookingSummary | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [cancelling, setCancelling] = useState<GroupBookingSummary | null>(null);
  const [confirming, setConfirming] = useState<GroupBookingSummary | null>(null);
  const list = useQuery({
    queryKey: groupKeys.bookings(date, '', all),
    queryFn: () => api.get<{ date: string; bookings: GroupBookingSummary[] }>(`/api/group-bookings?date=${date}&all=${all ? 1 : 0}`),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['group-bookings'] });
  // 1206-02：状态按实际显示——发齐了、人都结账走了的是「已结束」（库里照旧是接待中，反结账以后自动回来）
  const shown = (b: GroupBookingSummary) => groupBookingShownStatus(b);
  const isOpen = (b: GroupBookingSummary) => shown(b) === 'reserved' || shown(b) === 'in_progress';
  const [ending, setEnding] = useState<number | null>(null);
  const sendOp = useGroupOp();
  /**
   * 没发齐、发过的人都走了：点一下结束（不再续发），同发卡台团队页的「结束接待」。
   * 带操作编号、发以前本机保存（groupOps，存不了不发）：超时、断网、5xx 没收到结果的留在页面上方「没收到结果」里原样重提核对
   */
  const end = async (b: GroupBookingSummary, action: 'complete' | 'reopen' = 'complete') => {
    setEnding(b.id);
    try {
      await sendOp(closeOp(b.id, b.teamName, action));
      if (action === 'reopen') toast({ tone: 'success', title: `团队「${b.teamName}」重新打开了`, body: '在发卡台「团队」里接着发牌' });
      else toast({ tone: 'success', title: `团队「${b.teamName}」已结束`, body: `发了 ${b.issuedCount} 张、都已结账离店；不再续发` });
    } catch (e) {
      if (e instanceof UncertainError)
        toast({ tone: 'error', title: `不确定「${b.teamName}」${action === 'reopen' ? '重新打开' : '结束'}了没有`, body: `${errorMessage(e)}；页面上方「没收到结果」里点「原样重提」核对` });
      else toast({ tone: 'error', title: action === 'reopen' ? '没打开成' : '没结束成', body: errorMessage(e) });
    } finally {
      refresh();
      setEnding(null);
    }
  };
  const columns: DataColumn<GroupBookingSummary>[] = [
    { key: 'no', header: '预订号', cell: (b) => <span className="num">{b.bookingNo}</span> },
    {
      key: 'team',
      header: '团队',
      cell: (b) => (
        <>
          <b>{b.teamName}</b>
          {b.specialRequirements && <p className="text-[12px] text-ink-3">{b.specialRequirements}</p>}
        </>
      ),
    },
    { key: 'leader', header: '负责人', cell: (b) => `${b.leaderName}${b.leaderPhone ? ` · ${b.leaderPhone}` : ''}` },
    { key: 'count', header: '已发 / 人数', numeric: true, cell: (b) => `${b.issuedCount} / ${b.expectedCount}` },
    {
      key: 'pkg',
      header: '套餐 · 买单',
      cell: (b) => {
        // 店主 2026-12-11（TD2/TD3）：清单套餐的预订写上每人成交价与预计总价
        const q = bookingQuote(b);
        return (
          <>
            {b.packageName ?? '没选套餐'} · {GROUP_PAY_MODE_LABELS[b.payMode]}
            {q && (
              <p className="num text-[12px] text-ink-3" data-testid="group-row-quote">
                {dealPriceText(q.dealCents, q.listCents)} · 预计 {formatYuan(q.estimateCents)}
                {q.minCount !== null && `（保底 ${q.minCount} 人）`}
              </p>
            )}
          </>
        );
      },
    },
    {
      key: 'status',
      header: '状态',
      cell: (b) => (
        <>
          <Badge tone={isOpen(b) ? 'lake' : 'neutral'}>{GROUP_BOOKING_STATUS_LABELS[shown(b)]}</Badge>
          {b.signed && (
            <Badge tone="pine" className="ml-1">
              已签字
            </Badge>
          )}
        </>
      ),
    },
    {
      key: 'ops',
      header: '',
      align: 'right',
      cell: (b) =>
        shown(b) !== 'cancelled' && (
          <span className="whitespace-nowrap">
            <Button size="sm" variant="ghost" onClick={() => setConfirming(b)} data-testid={`group-confirm-${b.bookingNo}`}>
              确认单
            </Button>
            {isOpen(b) && (
              <Button size="sm" variant="ghost" onClick={() => setEditing(b)}>
                改
              </Button>
            )}
            {isOpen(b) && b.issuedCount === 0 && (
              <Button size="sm" variant="ghost" onClick={() => setCancelling(b)}>
                取消
              </Button>
            )}
            {groupBookingCanEnd(b) && (
              <Button size="sm" variant="ghost" loading={ending === b.id} onClick={() => void end(b)} title="发过的人都已结账离店：结束以后不再续发" data-testid={`group-end-${b.bookingNo}`}>
                结束
              </Button>
            )}
            {/* 手动结束的（库里是已结束）才要重新打开；发齐、走完了显示「已结束」的又来人，在发卡台「调人数」接着发 */}
            {b.status === 'completed' && (
              <Button
                size="sm"
                variant="ghost"
                loading={ending === b.id}
                onClick={() => void end(b, 'reopen')}
                title="结束早了、后面还有人来：回到接待中，接着发牌"
                data-testid={`group-reopen-${b.bookingNo}`}
              >
                重新打开
              </Button>
            )}
          </span>
        ),
    },
  ];
  return (
    <div className="space-y-3">
      <GroupOpsPanel />
      <div className="flex flex-wrap items-center gap-3">
        <DateNav value={date} today={today} onChange={setDate} max={shiftDate(today, AHEAD_DAYS)} />
        <ConfirmCheck checked={all} onChange={setAll}>
          连已结束、已取消的
        </ConfirmCheck>
        <span className="flex-1" />
        <Button onClick={() => setImporting(true)} data-testid="group-import">
          从表格导入
        </Button>
        <Button variant="primary" onClick={() => setCreating(true)} data-testid="group-new">
          新建预订
        </Button>
      </div>
      <DataTable
        columns={columns}
        rows={list.data?.bookings}
        rowKey={(b) => b.id}
        rowTestId={(b) => `group-row-${b.bookingNo}`}
        loading={list.isPending}
        failed={list.isError && !list.data}
        failedTitle="团队预订没取回来"
        onRetry={() => void list.refetch()}
        retrying={list.isFetching}
        empty="这一天没有团队预订"
        testId="group-booking-table"
      />
      <BookingDialog
        open={creating || editing !== null}
        mode="butler"
        date={date}
        editing={editing}
        onClose={() => {
          setCreating(false);
          setEditing(null);
        }}
        onSaved={(b) => {
          setCreating(false);
          setEditing(null);
          if (b.businessDate !== date) setDate(b.businessDate);
          refresh();
          toast({ tone: 'success', title: `已保存团队「${b.teamName}」`, body: b.bookingNo });
        }}
      />
      <ImportDialog
        open={importing}
        onClose={() => setImporting(false)}
        onDone={(n) => {
          setImporting(false);
          refresh();
          toast({ tone: 'success', title: `已导入 ${n} 张团队预订` });
        }}
      />
      <ConfirmationDialog booking={confirming} onClose={() => setConfirming(null)} />
      <CancelDialog
        booking={cancelling}
        onClose={() => setCancelling(null)}
        onDone={() => {
          setCancelling(null);
          refresh();
        }}
      />
    </div>
  );
}

function CancelDialog({ booking, onClose, onDone }: { booking: GroupBookingSummary | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const sendOp = useGroupOp();
  useEffect(() => {
    setReason('');
    setErr(null);
  }, [booking]);
  const submit = async () => {
    if (!booking) return;
    setBusy(true);
    try {
      // 带操作编号、发以前本机保存（1206-02，同「结束」）：没收到结果的在页面上方原样重提核对
      await sendOp(closeOp(booking.id, booking.teamName, 'cancel', reason));
      onDone();
    } catch (e) {
      setErr(e instanceof UncertainError ? `不确定取消了没有：${errorMessage(e)}。关掉这个框，在页面上方「没收到结果」里点「原样重提」核对` : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={booking !== null}
      onClose={onClose}
      title={`取消预订 · ${booking?.teamName ?? ''}`}
      footer={
        <>
          <Button onClick={onClose}>不取消</Button>
          <Button variant="danger" loading={busy} disabled={reason.trim().length < 2} onClick={() => void submit()} data-testid="group-cancel-confirm">
            取消预订
          </Button>
        </>
      }
    >
      <Field label="原因">
        <Input value={reason} maxLength={100} onChange={(e) => setReason(e.target.value)} data-testid="group-cancel-reason" />
      </Field>
      {err && <Notice tone="error" title={err} className="mt-3" />}
    </Dialog>
  );
}

/**
 * 从表格贴进来的一行：日期、团队名称、负责人、电话、人数、套餐编号、特殊要求、每人成交价（元）、保底人数（Tab 或逗号隔开；第一行是表头的跳过）。
 * 后两列店主 2026-12-11 加（TD6），可空；认不出的原样交给服务端，报第几行哪里不对，不悄悄当成空
 */
export function parseImport(text: string) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const rows = lines.map((l) => l.split(l.includes('\t') ? '\t' : ',').map((c) => c.trim()));
  const body = rows[0]?.[0]?.includes('日期') ? rows.slice(1) : rows;
  return body.map((c) => ({
    businessDate: (c[0] ?? '').replaceAll('/', '-'),
    teamName: c[1] ?? '',
    leaderName: c[2] ?? '',
    leaderPhone: c[3] ?? '',
    expectedCount: Number(c[4] ?? ''),
    packageCode: c[5] ?? '',
    specialRequirements: c[6] ?? '',
    dealPriceCents: c[7] ? (parseYuan(c[7]) ?? c[7]) : null,
    minCount: c[8] ? (/^\d+$/.test(c[8]) ? Number(c[8]) : c[8]) : null,
  }));
}

function ImportDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (n: number) => void }) {
  const [text, setText] = useState('');
  const { busy, error: err, setError: setErr, submit: run } = useSubmit();
  const key = useMemo(() => (open ? uuid() : ''), [open]);
  // 没收到结果：内容锁住，只能按原内容重新提交（Codex 审查 c9f0843；groupOps.ts）
  const send = useGroupOp();
  const pendingOp = useGroupOps().find((op) => op.key === key);
  useEffect(() => {
    if (open) {
      setText('');
      setErr(null);
    }
  }, [open]);
  const rows = parseImport(text);
  const submit = () =>
    run(async () => {
      const r = await send<{ bookings: unknown[] }>(
        pendingOp ?? {
          key,
          method: 'POST',
          url: '/api/group-bookings/import',
          body: { clientKey: key, rows },
          summary: `导入 ${rows.length} 张团队预订（${[...new Set(rows.map((x) => x.teamName))].slice(0, 3).join('、')}${rows.length > 3 ? ' 等' : ''}）`,
        },
      );
      onDone(r.bookings.length);
    });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="从表格导入团队预订"
      description={`一行一张：日期、团队名称、负责人、电话、人数、套餐编号、特殊要求、每人成交价、保底人数（后两列可空，成交价空着照套餐优惠价；从表格复制过来即可；一次最多 ${MAX_IMPORT_ROWS} 行，有一行不对整批不写）`}
      width="max-w-2xl"
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" loading={busy} disabled={!pendingOp && (!rows.length || rows.length > MAX_IMPORT_ROWS)} onClick={() => void submit()} data-testid="group-import-submit">
            {pendingOp ? '按原内容重新提交' : `导入 ${rows.length} 行`}
          </Button>
        </>
      }
    >
      {pendingOp && <PendingLockNotice className="mb-3" />}
      <Textarea
        value={text}
        disabled={!!pendingOp}
        rows={10}
        onChange={(e) => setText(e.target.value)}
        placeholder={'日期\t团队名称\t负责人\t电话\t人数\t套餐编号\t特殊要求\t每人成交价\t保底人数\n2026-12-05\t柚子科技\t王总\t13800000000\t20\tTJ-A\t要两间包房\t660\t18'}
        className="font-mono text-[12.5px]"
        data-testid="group-import-text"
      />
      {err && <Notice tone="error" title={err} className="mt-3" />}
    </Dialog>
  );
}

function PackagesTab() {
  const pkgs = usePackages(true);
  const [editing, setEditing] = useState<GroupPackage | 'new' | null>(null);
  const qc = useQueryClient();
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button variant="primary" onClick={() => setEditing('new')} data-testid="group-package-new">
          新建套餐
        </Button>
      </div>
      {pkgs.isPending ? (
        <Skeleton className="h-32" />
      ) : pkgs.isError && !pkgs.data ? (
        <LoadFailed title="套餐没取回来" onRetry={() => void pkgs.refetch()} retrying={pkgs.isFetching} />
      ) : !pkgs.data?.length ? (
        <p className="rounded-lg border border-line bg-card px-4 py-8 text-center text-[13px] text-ink-3">还没有套餐</p>
      ) : (
        <div className="grid gap-2 md:grid-cols-2" data-testid="group-package-list">
          {pkgs.data.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setEditing(p)}
              className={cn('tap relative grid gap-1 rounded-lg border border-line bg-card px-4 py-3 text-left hover:border-ink-4', !p.active && 'opacity-60')}
            >
              <span className="flex items-center gap-2">
                <b>{p.name}</b>
                <span className="num text-[12.5px] text-ink-3">{p.code}</span>
                {!p.active && <Badge tone="neutral">停用</Badge>}
              </span>
              <span className="text-[12.5px] text-ink-2">
                {GROUP_PAY_MODE_LABELS[p.defaultPayMode]}
                {p.perPersonPriceCents !== null ? ` · ${packagePriceText(p, p.perPersonPriceCents)}` : ''}
              </span>
              {p.listed ? (
                <span className="text-[12px] text-ink-3" data-testid="group-package-lines-text">
                  含 {quotaText(p.rules.lines ?? [])}
                </span>
              ) : (
                <span className="text-[12px] text-ink-3">
                  {p.ticketTypeName ?? '默认票种'}
                  {p.defaultPayMode === 'partial_self' &&
                    ` · 主手牌付：${[p.rules.coverTicket ? '门票' : '', ...p.rules.includedCategories, p.rules.includedItemIds.length ? `${p.rules.includedItemIds.length} 个项目` : ''].filter(Boolean).join('、') || '没配'}`}
                  {' · 旧版套餐，打开改成清单'}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      <PackageDialog
        editing={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void invalidateDomain(qc, 'packages');
        }}
      />
    </div>
  );
}

/**
 * 套餐卡片上的每人价：清单套餐的门市价含服务费（店主 2026-12-13「原价应该包含服务费，团队套餐是一口价」），
 * 「每人 ¥688.00（门市价 ¥1,040.60，6.6 折）」；没设优惠价的照门市价收。旧版套餐写录的每人参考价
 */
function packagePriceText(p: GroupPackage, perPerson: number): string {
  if (!p.listed) return `每人 ${formatYuan(perPerson)}`;
  const list = packageListCents(perPerson, p.serviceFeeBp);
  const fee = list > perPerson ? '（含服务费）' : '';
  return p.dealPriceCents !== null && p.dealPriceCents < list ? dealPriceText(p.dealPriceCents, list) : `每人 ${formatYuan(list)}${fee}`;
}

interface PackageDraft {
  code: string;
  name: string;
  defaultPayMode: GroupPayMode;
  lines: GroupQuotaLine[];
  /** 每人优惠价（元，输入框里的字）；空 = 不设，照门市价（店主 2026-12-11，TD1） */
  dealPrice: string;
  note: string;
  active: boolean;
}

/** 旧版套餐（1206-10 以前，没有清单）打开时：原来的票种放进清单当第一行，项目照新清单重新加 */
const pkgDraft = (p: GroupPackage | null): PackageDraft => ({
  code: p?.code ?? '',
  name: p?.name ?? '',
  defaultPayMode: p?.defaultPayMode ?? 'all_master',
  lines: p?.listed ? (p.rules.lines ?? []) : p?.ticketTypeId ? [{ kind: 'ticket', refId: p.ticketTypeId, tier: null, name: p.ticketTypeName ?? '门票', qty: 1, unitCents: 0 }] : [],
  dealPrice: p?.dealPriceCents != null ? centsToInput(p.dealPriceCents) : '',
  note: p?.note ?? '',
  active: p?.active ?? true,
});

/** 清单的一行按现在的价目表取名字、单价（门票按 12 小时档）；价目表里没有了（停用、没有这一档）为 null。选项还没取回来时原样 */
function pricedLine(opts: GroupPackageOptions | undefined, l: GroupQuotaLine): GroupQuotaLine | null {
  if (!opts) return l;
  if (l.kind === 'ticket') {
    const t = opts.ticketTypes.find((x) => x.id === l.refId);
    return t && t.price12h !== undefined ? { ...l, name: t.name, unitCents: t.price12h } : null;
  }
  const it = opts.items.find((x) => x.id === l.refId);
  const prices = it?.prices ?? [];
  const p = prices.length === 1 ? prices[0] : prices.find((x) => x.tier === l.tier);
  return it && p ? { ...l, tier: p.tier, name: lineName(it.name, prices, p.tier, tierLabelsOf(it)), unitCents: p.price } : null;
}

const FIND_LIMIT = 8;

/**
 * 套餐 = 一张清单（1206-10，店主 2026-12-06「照美团套餐那样」）：门票 × 数量 + 项目（带档位）× 数量，每人一份。
 * 每人门市价 = 清单合计（按现在的价目表）+ 服务费（前台规则的比例，店主 2026-12-13：优惠价是含服务费的一口价，原价也含服务费才能比）；
 * 发牌用清单里的第一种门票；部分自付时清单里的份数挂主手牌，超出的各自付
 */
function PackageDialog({ editing, onClose, onSaved }: { editing: GroupPackage | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const open = editing !== null;
  const cur = editing === 'new' ? null : editing;
  const opts = useQuery({ queryKey: ['group-packages', 'options'], queryFn: () => api.get<GroupPackageOptions>('/api/group-packages/options'), enabled: open });
  const [d, setD] = useState<PackageDraft>(() => pkgDraft(cur));
  const [find, setFind] = useState('');
  const { busy, error: err, setError: setErr, submit: run } = useSubmit();
  const [hint, setHint] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setD(pkgDraft(cur));
      setErr(null);
      setHint(null);
      setFind('');
    }
  }, [open, cur]);
  const set = <K extends keyof PackageDraft>(k: K, v: PackageDraft[K]) => setD((x) => ({ ...x, [k]: v }));
  const priced = d.lines.map((l) => pricedLine(opts.data, l));
  const gone = priced.some((l) => l === null);
  const sum = quotaTotal(priced.flatMap((l) => (l ? [l] : [])));
  const total = packageListCents(sum, opts.data?.serviceFeeBp);
  const totalHow = packageListText(sum, opts.data?.serviceFeeBp);
  const tickets = priced.filter((l) => l?.kind === 'ticket');
  const add = (l: Omit<GroupQuotaLine, 'qty'>) => {
    const i = d.lines.findIndex((y) => y.kind === l.kind && y.refId === l.refId && y.tier === l.tier);
    if (i < 0 && d.lines.length >= MAX_PACKAGE_LINES) return setHint(`清单最多 ${MAX_PACKAGE_LINES} 行`);
    setHint(null);
    setD((x) => ({ ...x, lines: i >= 0 ? x.lines.map((y, j) => (j === i ? { ...y, qty: Math.min(MAX_PACKAGE_QTY, y.qty + 1) } : y)) : [...x.lines, { ...l, qty: 1 }] }));
  };
  const setQty = (i: number, qty: number) => setD((x) => ({ ...x, lines: x.lines.map((y, j) => (j === i ? { ...y, qty } : y)) }));
  const remove = (i: number) => setD((x) => ({ ...x, lines: x.lines.filter((_, j) => j !== i) }));
  const q = find.trim();
  const matched = q ? (opts.data?.items ?? []).filter((i) => i.name.includes(q) || i.category.includes(q)) : [];
  const deal = d.dealPrice.trim() ? parseYuan(d.dealPrice) : null;
  const dealError = d.dealPrice.trim() && deal === null ? '金额格式不对，例如 688 或 688.50' : deal !== null && !gone && deal > total ? `不能高于门市价 ${formatYuan(total)}` : null;
  const ok = d.code.trim() && d.name.trim() && d.lines.length > 0 && !gone && !!opts.data && !dealError;
  const submit = async () => {
    const body = {
      code: d.code.trim(),
      name: d.name.trim(),
      defaultPayMode: d.defaultPayMode,
      lines: d.lines.map((l) => ({ kind: l.kind, refId: l.refId, tier: l.tier, qty: l.qty })),
      dealPriceCents: deal,
      note: d.note.trim(),
      active: d.active,
    };
    await run(async () => {
      if (cur) await api.put(`/api/group-packages/${cur.id}`, body);
      else await api.post('/api/group-packages', body);
      onSaved();
    });
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={cur ? `改套餐 ${cur.code}` : '新建套餐'}
      width="max-w-2xl"
      footer={
        <DialogActions onCancel={onClose} cancelVariant="secondary" loading={busy} disabled={!ok} onClick={() => void submit()} data-testid="group-package-save">
          保存
        </DialogActions>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {cur && !cur.listed && <Notice tone="info" className="sm:col-span-2" title="这是旧版套餐（按分类挂主）：保存以后改成清单，按清单里的份数挂主手牌；已建的预订照旧" />}
        <Field label="编号" hint="导入预订时按它找套餐">
          <Input value={d.code} maxLength={16} onChange={(e) => set('code', e.target.value)} data-testid="group-package-code" />
        </Field>
        <Field label="名称">
          <Input value={d.name} maxLength={32} onChange={(e) => set('name', e.target.value)} data-testid="group-package-name" />
        </Field>
        <div className="grid gap-2 sm:col-span-2">
          <p className="text-[13px] font-semibold text-ink-2">套餐含（每人一份）</p>
          {opts.isPending ? (
            <Skeleton className="h-24" />
          ) : opts.isError && !opts.data ? (
            <LoadFailed title="门票、项目没取回来" onRetry={() => void opts.refetch()} retrying={opts.isFetching} />
          ) : (
            <>
              {d.lines.length === 0 ? (
                <p className="rounded-md border border-dashed border-line px-3 py-4 text-center text-[13px] text-ink-3">清单是空的：在下面加门票、加项目</p>
              ) : (
                <ul className="divide-y divide-line rounded-md border border-line" data-testid="group-package-lines">
                  {d.lines.map((l, i) => {
                    const p = priced[i];
                    const name = p?.name ?? l.name;
                    return (
                      <li key={`${l.kind}-${l.refId}-${l.tier ?? ''}`} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-[13px]" data-testid="group-package-line">
                        <span className="min-w-0 basis-full sm:flex-1 sm:basis-0">
                          <span className="mr-1.5 text-[12px] text-ink-3">{l.kind === 'ticket' ? '门票' : '项目'}</span>
                          {name}
                          {p ? <span className="num ml-1.5 text-ink-3">{formatYuan(p.unitCents)}</span> : <span className="ml-1.5 text-clay">已停用或没有这一档，删掉这一行</span>}
                        </span>
                        <span className="ml-auto flex items-center gap-1.5 sm:ml-0">
                          <span className="text-ink-3">×</span>
                          <QtyInput
                            value={l.qty}
                            max={MAX_PACKAGE_QTY}
                            onChange={(n) => setQty(i, n)}
                            onHint={setHint}
                            label={`${name} 的数量`}
                            className="h-9 w-11 rounded-md border border-line-strong text-[15px]"
                            testId="group-package-line-qty"
                          />
                        </span>
                        <span className="num w-20 text-right">{p ? formatYuan(p.unitCents * l.qty) : '—'}</span>
                        <button
                          type="button"
                          aria-label={`从清单里删掉 ${name}`}
                          title={`从清单里删掉 ${name}`}
                          onClick={() => remove(i)}
                          className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-clay"
                        >
                          <Trash2 className="size-4" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                <Select
                  value=""
                  aria-label="加门票"
                  onChange={(e) => {
                    const t = opts.data?.ticketTypes.find((x) => x.id === Number(e.target.value));
                    if (t) add({ kind: 'ticket', refId: t.id, tier: null, name: t.name, unitCents: t.price12h ?? 0 });
                  }}
                  data-testid="group-package-add-ticket"
                >
                  <option value="">＋ 加门票</option>
                  <Options of={opts.data?.ticketTypes} label={(t) => `${t.name}${t.price12h !== undefined ? ` · ${formatYuan(t.price12h)}` : ''}`} />
                </Select>
                <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="＋ 加项目：输项目名或分类搜" data-testid="group-package-find" />
              </div>
              {q && (
                <ul className="divide-y divide-line rounded-md border border-line" data-testid="group-package-found">
                  {matched.length === 0 && <li className="px-3 py-2 text-[13px] text-ink-3">没有叫「{q}」的项目</li>}
                  {matched.slice(0, FIND_LIMIT).map((it) => (
                    <li key={it.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-[13px]">
                      <span className="min-w-0 flex-1 truncate">
                        {it.name} <span className="text-ink-3">{it.category}</span>
                      </span>
                      {(it.prices ?? []).map((p) => (
                        <Button
                          key={p.tier}
                          size="sm"
                          onClick={() => add({ kind: 'item', refId: it.id, tier: p.tier, name: lineName(it.name, it.prices ?? [], p.tier, tierLabelsOf(it)), unitCents: p.price })}
                          data-testid="group-package-add-item"
                        >
                          ＋ {(it.prices ?? []).length > 1 ? `${tierLabelsOf(it)[p.tier]} ` : ''}
                          <span className="num">{formatYuan(p.price)}</span>
                        </Button>
                      ))}
                    </li>
                  ))}
                  {matched.length > FIND_LIMIT && <li className="px-3 py-1.5 text-[12px] text-ink-3">还有 {matched.length - FIND_LIMIT} 个，搜得再细一点</li>}
                </ul>
              )}
              {hint && <p className="text-[12.5px] text-clay">{hint}</p>}
              <p className="flex flex-wrap items-baseline justify-between gap-2 border-t border-line pt-2 text-[13px]">
                <span className="text-ink-3">
                  {tickets.length === 0 ? '清单里没有门票：发牌用默认票种' : tickets.length > 1 ? `发牌用第一种门票「${tickets[0]!.name}」` : '按现在的价目表算；建预订时照这一份记下'}
                </span>
                <span>
                  每人门市价{totalHow ? '（含服务费）' : ''}{' '}
                  <b className="num text-[15px]" data-testid="group-package-total">
                    {formatYuan(total)}
                  </b>
                </span>
              </p>
              {totalHow && (
                <p className="num -mt-1 text-right text-[12px] text-ink-3" data-testid="group-package-total-how">
                  {totalHow}
                </p>
              )}
            </>
          )}
        </div>
        <Field
          label="每人优惠价"
          error={dealError}
          hint={
            deal !== null && deal < total ? (
              <span className="num" data-testid="group-package-deal-hint">
                门市价 {formatYuan(total)} → 优惠价 {formatYuan(deal)}，每人省 {formatYuan(total - deal)}（{discountRateText(deal, total)}）
              </span>
            ) : (
              '一口价，含服务费，结账不再另加；可以不填，照门市价；建预订时管家还能按团再改'
            )
          }
        >
          <MoneyInput value={d.dealPrice} placeholder="不设" invalid={!!dealError} onChange={(e) => set('dealPrice', e.target.value)} data-testid="group-package-deal" />
        </Field>
        <Field label="默认买单方式" className="sm:col-span-2" hint={d.defaultPayMode === 'partial_self' ? '清单里的份数挂主手牌，超出的、清单里没有的各自付' : '团员在店的消费都记在主手牌上'}>
          <Segmented
            value={d.defaultPayMode}
            onChange={(v) => set('defaultPayMode', v)}
            options={GROUP_PAY_MODES.map((m) => ({ value: m, label: GROUP_PAY_MODE_LABELS[m] }))}
            ariaLabel="默认买单方式"
          />
        </Field>
        <Field label="备注" className="sm:col-span-2">
          <Input value={d.note} maxLength={200} onChange={(e) => set('note', e.target.value)} />
        </Field>
        <div className="sm:col-span-2">
          <ConfirmCheck checked={d.active} onChange={(v) => set('active', v)}>
            在用（停用的不能再选，已建的预订照旧）
          </ConfirmCheck>
        </div>
      </div>
      {err && <Notice tone="error" title={err} className="mt-3" />}
    </Dialog>
  );
}
