/**
 * 团队预订（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节；/crm/group-bookings）：管家部与值班经理以上维护——
 *   · 预订：按日期列，新建、改、取消，从表格贴进来批量导入（一行不对整批不写，报第几行）；
 *   · 套餐：管家预先配好的团队套餐（门票、怎么买单、部分自付时主手牌付哪些、每人参考价）。
 * 发牌在发卡台的「团队」页签（/crm/frontdesk?tab=groups）按预订分批发。
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  EMPTY_COVER_RULES,
  GROUP_BOOKING_STATUS_LABELS,
  GROUP_PAY_MODE_LABELS,
  GROUP_PAY_MODES,
  groupBookingCanEnd,
  groupBookingShownStatus,
  MAX_IMPORT_ROWS,
  mixedPriceCategories,
  priceTiers,
  type GroupBookingSummary,
  type GroupCoverRules,
  type GroupPackage,
  type GroupPackageOptions,
  type GroupPayMode,
} from '@shared/group-reception';
import { shiftDate } from '@shared/labels';
import { formatYuan, parseYuan } from '@shared/money';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useBusinessToday } from '../../lib/revenue';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { DateNav } from '../../components/DateNav';
import { LoadFailed } from '../../components/LoadFailed';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, ConfirmCheck, Field, Input, Notice, Segmented, Select, Skeleton, Textarea } from '../../components/ui';
import { uuid } from '../../lib/utils';
import { BookingDialog, GroupOpsPanel, groupKeys, PendingLockNotice, usePackages } from './groupKit';
import { closeOp, useGroupOp, useGroupOps } from './groupOps';

/** 预订最远能建到几天以后 */
const AHEAD_DAYS = 90;

export function GroupBookingsPage() {
  const can = useCan();
  const [tab, setTab] = useState<'bookings' | 'packages'>('bookings');
  if (!can('group.manage')) return <Notice tone="warning" title="看团队预订要「团队预订」权限（值班经理以上、管家部）" />;
  return (
    <div className="space-y-4" data-testid="group-bookings-page">
      <PageHeader title="团队预订" subtitle="管家部录入、导入团队预订，配团队套餐；团队到店后在发卡台的「团队」页签按预订分批发牌。" />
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
  const end = async (b: GroupBookingSummary) => {
    setEnding(b.id);
    try {
      await sendOp(closeOp(b.id, b.teamName, 'complete'));
      toast({ tone: 'success', title: `团队「${b.teamName}」已结束`, body: `发了 ${b.issuedCount} 张、都已结账离店；不再续发` });
    } catch (e) {
      if (e instanceof UncertainError) toast({ tone: 'error', title: `不确定「${b.teamName}」结束了没有`, body: `${errorMessage(e)}；页面上方「没收到结果」里点「原样重提」核对` });
      else toast({ tone: 'error', title: '没结束成', body: errorMessage(e) });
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
    { key: 'pkg', header: '套餐 · 买单', cell: (b) => `${b.packageName ?? '没选套餐'} · ${GROUP_PAY_MODE_LABELS[b.payMode]}` },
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
        isOpen(b) && (
          <span className="whitespace-nowrap">
            <Button size="sm" variant="ghost" onClick={() => setEditing(b)}>
              改
            </Button>
            {b.issuedCount === 0 && (
              <Button size="sm" variant="ghost" onClick={() => setCancelling(b)}>
                取消
              </Button>
            )}
            {groupBookingCanEnd(b) && (
              <Button size="sm" variant="ghost" loading={ending === b.id} onClick={() => void end(b)} title="发过的人都已结账离店：结束以后不再续发" data-testid={`group-end-${b.bookingNo}`}>
                结束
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

/** 从表格贴进来的一行：日期、团队名称、负责人、电话、人数、套餐编号、特殊要求（Tab 或逗号隔开；第一行是表头的跳过） */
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
  }));
}

function ImportDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (n: number) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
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
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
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
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="从表格导入团队预订"
      description={`一行一张：日期、团队名称、负责人、电话、人数、套餐编号、特殊要求（从表格复制过来即可；一次最多 ${MAX_IMPORT_ROWS} 行，有一行不对整批不写）`}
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
        placeholder={'日期\t团队名称\t负责人\t电话\t人数\t套餐编号\t特殊要求\n2026-12-05\t柚子科技\t王总\t13800000000\t20\tTJ-A\t要两间包房'}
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
                {GROUP_PAY_MODE_LABELS[p.defaultPayMode]} · {p.ticketTypeName ?? '默认票种'}
                {p.perPersonPriceCents !== null ? ` · 每人 ${formatYuan(p.perPersonPriceCents)}` : ''}
              </span>
              {p.defaultPayMode === 'partial_self' && (
                <span className="text-[12px] text-ink-3">
                  主手牌付：
                  {[p.rules.coverTicket ? '门票' : '', ...p.rules.includedCategories, p.rules.includedItemIds.length ? `${p.rules.includedItemIds.length} 个项目` : ''].filter(Boolean).join('、') ||
                    '没配'}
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
          void qc.invalidateQueries({ queryKey: ['group-packages'] });
        }}
      />
    </div>
  );
}

interface PackageDraft {
  code: string;
  name: string;
  ticketTypeId: number | null;
  defaultPayMode: GroupPayMode;
  rules: GroupCoverRules;
  price: string;
  note: string;
  active: boolean;
}

const pkgDraft = (p: GroupPackage | null): PackageDraft => ({
  code: p?.code ?? '',
  name: p?.name ?? '',
  ticketTypeId: p?.ticketTypeId ?? null,
  defaultPayMode: p?.defaultPayMode ?? 'all_master',
  rules: p?.rules ?? EMPTY_COVER_RULES,
  price: p?.perPersonPriceCents !== null && p?.perPersonPriceCents !== undefined ? (p.perPersonPriceCents / 100).toFixed(2) : '',
  note: p?.note ?? '',
  active: p?.active ?? true,
});

function PackageDialog({ editing, onClose, onSaved }: { editing: GroupPackage | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const open = editing !== null;
  const cur = editing === 'new' ? null : editing;
  const opts = useQuery({ queryKey: ['group-packages', 'options'], queryFn: () => api.get<GroupPackageOptions>('/api/group-packages/options'), enabled: open });
  const [d, setD] = useState<PackageDraft>(() => pkgDraft(cur));
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setD(pkgDraft(cur));
      setErr(null);
      setFind('');
    }
  }, [open, cur]);
  const set = <K extends keyof PackageDraft>(k: K, v: PackageDraft[K]) => setD((x) => ({ ...x, [k]: v }));
  const toggle = (list: 'includedItemIds' | 'selfPayItemIds', id: number) =>
    setD((x) => ({ ...x, rules: { ...x.rules, [list]: x.rules[list].includes(id) ? x.rules[list].filter((y) => y !== id) : [...x.rules[list], id] } }));
  const toggleCat = (c: string) =>
    setD((x) => ({ ...x, rules: { ...x.rules, includedCategories: x.rules.includedCategories.includes(c) ? x.rules.includedCategories.filter((y) => y !== c) : [...x.rules.includedCategories, c] } }));
  const price = d.price.trim() ? parseYuan(d.price) : null;
  const priceBad = d.price.trim() !== '' && price === null;
  const items = (opts.data?.items ?? []).filter((i) => !find.trim() || i.name.includes(find.trim()) || i.category.includes(find.trim()));
  // 2026-12-04 收银需求 04：按价位固定——整档挂主（已挂主的不动、点名自付的去掉）；选了整个分类、分类里有几个价位的提醒
  const coverTier = (ids: number[]) =>
    setD((x) => ({ ...x, rules: { ...x.rules, includedItemIds: [...new Set([...x.rules.includedItemIds, ...ids])], selfPayItemIds: x.rules.selfPayItemIds.filter((y) => !ids.includes(y)) } }));
  const mixed = mixedPriceCategories(opts.data?.items ?? [], d.rules.includedCategories);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    const body = {
      code: d.code.trim(),
      name: d.name.trim(),
      ticketTypeId: d.ticketTypeId,
      defaultPayMode: d.defaultPayMode,
      rules: d.rules,
      perPersonPriceCents: price,
      note: d.note.trim(),
      active: d.active,
    };
    try {
      if (cur) await api.put(`/api/group-packages/${cur.id}`, body);
      else await api.post('/api/group-packages', body);
      onSaved();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={cur ? `改套餐 ${cur.code}` : '新建套餐'}
      width="max-w-2xl"
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" loading={busy} disabled={!d.code.trim() || !d.name.trim() || priceBad} onClick={() => void submit()} data-testid="group-package-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="编号" hint="导入预订时按它找套餐">
          <Input value={d.code} maxLength={16} onChange={(e) => set('code', e.target.value)} data-testid="group-package-code" />
        </Field>
        <Field label="名称">
          <Input value={d.name} maxLength={32} onChange={(e) => set('name', e.target.value)} data-testid="group-package-name" />
        </Field>
        <Field label="票种">
          <Select value={d.ticketTypeId ?? ''} onChange={(e) => set('ticketTypeId', e.target.value ? Number(e.target.value) : null)}>
            <option value="">默认票种</option>
            {opts.data?.ticketTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="每人参考价（元）" error={priceBad ? '金额格式不对' : null} hint="只给报价参考，结账照账单算">
          <Input value={d.price} inputMode="decimal" onChange={(e) => set('price', e.target.value)} />
        </Field>
        <Field label="默认买单方式" className="sm:col-span-2">
          <Segmented
            value={d.defaultPayMode}
            onChange={(v) => set('defaultPayMode', v)}
            options={GROUP_PAY_MODES.map((m) => ({ value: m, label: GROUP_PAY_MODE_LABELS[m] }))}
            ariaLabel="默认买单方式"
          />
        </Field>
        {d.defaultPayMode === 'partial_self' && (
          <div className="grid gap-2 sm:col-span-2" data-testid="group-package-rules">
            <ConfirmCheck checked={d.rules.coverTicket} onChange={(v) => setD((x) => ({ ...x, rules: { ...x.rules, coverTicket: v } }))}>
              门票由主手牌付
            </ConfirmCheck>
            <p className="text-[13px] font-semibold text-ink-2">主手牌付的分类</p>
            <div className="flex flex-wrap gap-1.5">
              {(opts.data?.categories ?? []).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => toggleCat(c)}
                  className={cn(
                    'tap relative rounded-full border px-2.5 py-1 text-[12.5px]',
                    d.rules.includedCategories.includes(c) ? 'border-pine bg-pine/10 font-semibold text-pine' : 'border-line',
                  )}
                >
                  {c}
                </button>
              ))}
            </div>
            {mixed.length > 0 && (
              <Notice tone="warning" title="这几个分类里有几个价位：按分类挂主会把贵的那一档也挂上" data-testid="group-package-mixed">
                {mixed.map((m) => `${m.category}（${m.prices.map((x) => formatYuan(x)).join(' / ')}）`).join('；')}。要按档位固定的，取消这个分类，在下面按价位点「这一档全挂主」或挑单个项目。
              </Notice>
            )}
            <p className="text-[13px] font-semibold text-ink-2">单个项目（「挂主」主手牌付；「自付」就算在上面的分类里也自付）· 按分类、价位分档</p>
            <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="搜项目名或分类" />
            <ul className="scroll-thin max-h-56 overflow-y-auto rounded-md border border-line" data-testid="group-package-items">
              {priceTiers(items).flatMap((tier) => [
                <li key={`${tier.category}-${tier.price}`} className="flex items-center gap-2 bg-paper-2 px-3 py-1 text-[12.5px] font-semibold text-ink-2" data-testid="group-package-tier">
                  <span className="flex-1">
                    {tier.category} · {formatYuan(tier.price)} 一档（{tier.items.length} 项）
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => coverTier(tier.items.map((i) => i.id))}>
                    这一档全挂主
                  </Button>
                </li>,
                ...tier.items.map((i) => (
                  <li key={i.id} className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[13px] last:border-0">
                    <span className="flex-1 truncate">
                      {i.name} <span className="num text-ink-3">{formatYuan(i.price)}</span>
                    </span>
                    <Button size="sm" variant={d.rules.includedItemIds.includes(i.id) ? 'primary' : 'ghost'} onClick={() => toggle('includedItemIds', i.id)}>
                      挂主
                    </Button>
                    <Button size="sm" variant={d.rules.selfPayItemIds.includes(i.id) ? 'danger' : 'ghost'} onClick={() => toggle('selfPayItemIds', i.id)}>
                      自付
                    </Button>
                  </li>
                )),
              ])}
            </ul>
          </div>
        )}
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
