// 本部门小仓 → 虚拟资产（店主 2026-12-23，docs/DEPT_ITEMS.md 第 2 节）：部门自己买的软件、会员、账号、域名。
// 部门员工登记、部门主管确认；到期前提醒保管人选续费或停用。不进库存，不存密码。

import { VIRTUAL_PLANNED_MONTHS_MAX } from '@shared/dept-cost';
import { useState } from 'react';
import { CalendarClock, Check, CircleStop, FilePen, Plus, RefreshCw, Undo2, X } from 'lucide-react';
import {
  VIRTUAL_ASSET_EVENT_LABELS,
  VIRTUAL_ASSET_KIND_LABELS,
  VIRTUAL_ASSET_KINDS,
  VIRTUAL_ASSET_REMIND_DEFAULT,
  VIRTUAL_ASSET_REMIND_MAX,
  VIRTUAL_ASSET_STATUS_LABELS,
  type VirtualAsset,
  type VirtualAssetDetail,
  type VirtualAssetEvent,
  type VirtualAssetKind,
} from '@shared/dept-items';
import { centsToInput, parseYuan } from '@shared/money';
import { ApiError, errorMessage } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { formatDateTime } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Money } from '../../components/Money';
import { Dialog, Sheet } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Badge, Button, Card, Field, IconButton, InfoItem, Input, MoneyInput, Notice, Segmented, Select, Skeleton, Spinner, Textarea } from '../../components/ui';
import { useVirtualAsset, useVirtualAssets } from './queries';
import { useErpSubmit } from './useErpSubmit';

type People = { id: number; name: string }[];
const URL = '/api/erp/virtual-assets';

function ExpiryBadge({ a }: { a: VirtualAsset }) {
  if (a.status !== 'active') return null;
  if (a.expiry === 'expired') return <Badge tone="clay">已过期 {-a.daysLeft!} 天</Badge>;
  if (a.expiry === 'soon') return <Badge tone="yuzu">{a.daysLeft === 0 ? '今天到期' : `还有 ${a.daysLeft} 天到期`}</Badge>;
  return null;
}
const STATUS_TONE = { pending: 'yuzu', returned: 'clay', active: 'pine', stopped: 'neutral', cancelled: 'neutral' } as const;

export function VirtualAssetsView({ dept, people, onOpen }: { dept: { id: number; name: string }; people: People; onOpen: (id: number) => void }) {
  const [filter, setFilter] = useState<'now' | 'stopped'>('now');
  const [adding, setAdding] = useState(false);
  const q = useVirtualAssets(dept.id, filter === 'stopped' ? 'stopped' : null);
  const due = (q.data?.items ?? []).filter((a) => a.status === 'active' && (a.expiry === 'soon' || a.expiry === 'expired')).length;
  return (
    <div className="space-y-3" data-testid="virtual-assets">
      <ErpPendingPanel types={['virtual_asset']} />
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          size="sm"
          ariaLabel="虚拟资产筛选"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'now', label: '在用与待确认' },
            { value: 'stopped', label: '已停用' },
          ]}
        />
        {q.data?.canAdd && (
          <Button variant="primary" className="ml-auto" icon={<Plus className="size-4" />} onClick={() => setAdding(true)} data-testid="virtual-add">
            登记虚拟资产
          </Button>
        )}
      </div>
      {due > 0 && (
        <Notice tone="warning" icon={<CalendarClock className="size-4" />} title={`有 ${due} 样快到期或已过期`}>
          还要用的点开选「续费」，不用了的选「停用」。
        </Notice>
      )}
      {q.isPending ? (
        <Skeleton className="h-48" />
      ) : q.error ? (
        <Notice tone="error" title={errorMessage(q.error)} />
      ) : q.data.items.length === 0 ? (
        <EmptyState
          art="calm"
          title={filter === 'stopped' ? '没有停用的虚拟资产' : '还没有登记虚拟资产'}
          description={filter === 'stopped' ? undefined : '部门自己买的软件、会员、账号、域名登记在这里，到期前会提醒保管人。不占库存。'}
        />
      ) : (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-line/70">
            {q.data.items.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => onOpen(a.id)}
                  className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-paper-2"
                  data-testid={`virtual-${a.id}`}
                >
                  <span className="min-w-0">
                    <span className="block text-[14px] font-bold [overflow-wrap:anywhere]">{a.name}</span>
                    <span className="block text-[12px] leading-relaxed text-ink-3">
                      {VIRTUAL_ASSET_KIND_LABELS[a.kind]} · <span className="whitespace-nowrap">{a.expiresOn ? `到期 ${a.expiresOn}` : '长期有效'}</span> · 保管人 {a.keeper.name}
                      {!a.keeper.active && '（已离职）'}
                      {a.platform && ` · ${a.platform}`}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center justify-end gap-1.5">
                    <ExpiryBadge a={a} />
                    {a.status !== 'active' && <Badge tone={STATUS_TONE[a.status]}>{VIRTUAL_ASSET_STATUS_LABELS[a.status]}</Badge>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <AssetForm
        open={adding}
        onClose={() => setAdding(false)}
        people={people}
        deptId={dept.id}
        hint={q.data?.selfConfirm ? '你登记的直接算在用。' : `提交后由${q.data?.headName ? `主管${q.data.headName}` : '店主'}确认。`}
      />
    </div>
  );
}

const blank = (today: string, keeperId: number) => ({
  name: '',
  kind: 'software' as VirtualAssetKind,
  platform: '',
  account: '',
  keeperId: String(keeperId),
  cost: '',
  boughtOn: today,
  expiresOn: '',
  plannedMonths: '',
  remindDays: String(VIRTUAL_ASSET_REMIND_DEFAULT),
  note: '',
});

/** 登记与修改共用一张表 */
function AssetForm({ open, onClose, people, deptId, hint, editing }: { open: boolean; onClose: () => void; people: People; deptId: number; hint?: string; editing?: VirtualAssetDetail }) {
  const session = useSession();
  const { submit, busy, error, clearError } = useErpSubmit('virtual_asset');
  const pending = useErpPending(['virtual_asset']);
  const [f, setF] = useState(() => blank(session.calendarToday, session.staff.id));
  useResetOnOpen(open, () => {
    clearError();
    setF(
      editing
        ? {
            name: editing.name,
            kind: editing.kind,
            platform: editing.platform,
            account: editing.account,
            keeperId: String(editing.keeper.id),
            cost: editing.costCents === null ? '' : centsToInput(editing.costCents),
            boughtOn: editing.boughtOn,
            expiresOn: editing.expiresOn ?? '',
            plannedMonths: editing.plannedMonths === null ? '' : String(editing.plannedMonths),
            remindDays: String(editing.remindDays),
            note: editing.note,
          }
        : blank(session.calendarToday, session.staff.id),
    );
  });
  // 费用对这个人是遮住的（别的部门的保管人）：不让填，保存时交 null（不改），不能当成 0
  const costHidden = editing?.costCents === null;
  const cost = costHidden ? null : parseYuan(f.cost);
  const days = Number(f.remindDays);
  const planned = f.expiresOn || !f.plannedMonths.trim() ? null : Number(f.plannedMonths);
  const problem =
    pending.length > 0
      ? '上一次的结果待确认，请先在页面上方处理'
      : !f.name.trim()
        ? '请填写名称'
        : !f.keeperId
          ? '请选择保管人'
          : cost === null && !costHidden
            ? '请填写费用，没花钱的填 0'
            : !f.boughtOn
              ? '请选择购买日期'
              : f.expiresOn && f.expiresOn < f.boughtOn
                ? '到期日不能早于购买日期'
                : !Number.isInteger(days) || days < 1 || days > VIRTUAL_ASSET_REMIND_MAX
                  ? `提前提醒的天数要在 1–${VIRTUAL_ASSET_REMIND_MAX} 之间`
                  : planned !== null && (!Number.isInteger(planned) || planned < 1 || planned > VIRTUAL_PLANNED_MONTHS_MAX)
                    ? `打算用几个月要在 1–${VIRTUAL_PLANNED_MONTHS_MAX} 之间`
                    : null;
  const save = async () => {
    if (problem) return;
    const fields = {
      name: f.name.trim(),
      kind: f.kind,
      platform: f.platform.trim(),
      account: f.account.trim(),
      keeperId: Number(f.keeperId),
      costCents: cost,
      boughtOn: f.boughtOn,
      expiresOn: f.expiresOn || null,
      plannedMonths: planned,
      remindDays: days,
      note: f.note.trim(),
    };
    const ok = editing
      ? await submit({ url: `${URL}/${editing.id}/act`, body: { action: 'edit', expectedVersion: editing.version, fields }, summary: `修改 ${fields.name}`, done: '已保存' })
      : await submit({ url: URL, body: { departmentId: deptId, ...fields }, summary: `登记 ${fields.name}`, done: '已登记' });
    if (ok) onClose();
  };
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title={editing ? `修改「${editing.name}」` : '登记虚拟资产'}
      description={hint}
      width="max-w-2xl"
      footer={
        <>
          {problem && <p className="min-w-0 basis-full self-center text-[12.5px] sm:flex-1 sm:basis-40 text-ink-2">{problem}</p>}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!!problem} onClick={() => void save()} data-testid="virtual-save">
            {editing ? '保存' : '登记'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="名称" htmlFor="va-name">
            <Input id="va-name" value={f.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} placeholder="例如：剪辑软件年费会员" data-testid="virtual-name" />
          </Field>
          <Field label="类型" htmlFor="va-kind">
            <Select id="va-kind" value={f.kind} onChange={(e) => set({ kind: e.target.value as VirtualAssetKind })}>
              {VIRTUAL_ASSET_KINDS.map((k) => (
                <option key={k} value={k}>
                  {VIRTUAL_ASSET_KIND_LABELS[k]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="平台 / 供应商（选填）" htmlFor="va-platform">
            <Input id="va-platform" value={f.platform} maxLength={40} onChange={(e) => set({ platform: e.target.value })} />
          </Field>
          <Field label="账号（选填）" htmlFor="va-account" hint="只写登录名，不要写密码">
            <Input id="va-account" value={f.account} maxLength={60} autoComplete="off" onChange={(e) => set({ account: e.target.value })} />
          </Field>
          <Field label="保管人" htmlFor="va-keeper" hint="到期前提醒这个人">
            <Select id="va-keeper" value={f.keeperId} onChange={(e) => set({ keeperId: e.target.value })} data-testid="virtual-keeper">
              <option value="">请选择</option>
              {editing && !people.some((p) => p.id === editing.keeper.id) && <option value={editing.keeper.id}>{editing.keeper.name}（已离职）</option>}
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          {!costHidden && (
            <Field label="费用（元）" htmlFor="va-cost" hint="报销照旧走费用报销，这里只记账">
              <MoneyInput id="va-cost" value={f.cost} onChange={(e) => set({ cost: e.target.value })} data-testid="virtual-cost" />
            </Field>
          )}
          <Field label="购买日期" htmlFor="va-bought">
            <Input id="va-bought" type="date" value={f.boughtOn} max={session.calendarToday} onChange={(e) => set({ boughtOn: e.target.value })} />
          </Field>
          <Field label="到期日" htmlFor="va-expires" hint="长期有效的不用填">
            <Input id="va-expires" type="date" value={f.expiresOn} min={f.boughtOn || undefined} onChange={(e) => set({ expiresOn: e.target.value })} data-testid="virtual-expires" />
          </Field>
          {f.expiresOn && (
            <Field label="到期前几天提醒" htmlFor="va-remind">
              <Input id="va-remind" inputMode="numeric" value={f.remindDays} onChange={(e) => set({ remindDays: e.target.value })} />
            </Field>
          )}
          {!f.expiresOn && (
            <Field label="打算用几个月（选填）" htmlFor="va-planned" hint="每月成本按这么久平摊；不填就全算在购买那个月">
              <Input id="va-planned" inputMode="numeric" value={f.plannedMonths} onChange={(e) => set({ plannedMonths: e.target.value.replace(/\D/g, '') })} data-testid="virtual-planned" />
            </Field>
          )}
          <Field label="备注（选填）" htmlFor="va-note" className="sm:col-span-2">
            <Textarea id="va-note" rows={2} maxLength={200} value={f.note} onChange={(e) => set({ note: e.target.value })} />
          </Field>
        </div>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

function RenewDialog({ a, open, onClose }: { a: VirtualAssetDetail; open: boolean; onClose: () => void }) {
  const { submit, busy, error, clearError } = useErpSubmit('virtual_asset');
  const [expiresOn, setExpiresOn] = useState('');
  const [cost, setCost] = useState('');
  const [note, setNote] = useState('');
  useResetOnOpen(open, () => {
    clearError();
    setExpiresOn('');
    // 看不到上次费用的不预填，免得没留意就登记成 0
    setCost(a.costCents === null ? '' : centsToInput(a.costCents));
    setNote('');
  });
  const cents = parseYuan(cost);
  const problem = !expiresOn ? '请选新的到期日' : a.expiresOn && expiresOn <= a.expiresOn ? `要晚于原来的 ${a.expiresOn}` : cents === null ? '请填写续费费用' : null;
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title={`续费「${a.name}」`}
      description="已经续好了再来登记。花的钱照旧走费用报销。"
      footer={
        <>
          {problem && <p className="min-w-0 basis-full self-center text-[12.5px] sm:flex-1 sm:basis-40 text-ink-2">{problem}</p>}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!!problem}
            data-testid="virtual-renew-save"
            onClick={async () => {
              const ok = await submit({
                url: `${URL}/${a.id}/act`,
                body: { action: 'renew', expectedVersion: a.version, expiresOn, costCents: cents, note: note.trim() },
                summary: `续费 ${a.name}，到 ${expiresOn}`,
                done: '已登记续费',
              });
              if (ok) onClose();
            }}
          >
            登记续费
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="新的到期日" htmlFor="va-renew-date" hint={a.expiresOn ? `原来是 ${a.expiresOn}` : undefined}>
            <Input id="va-renew-date" type="date" value={expiresOn} min={a.expiresOn ?? undefined} onChange={(e) => setExpiresOn(e.target.value)} data-testid="virtual-renew-date" />
          </Field>
          <Field label="续费费用（元）" htmlFor="va-renew-cost">
            <MoneyInput id="va-renew-cost" value={cost} onChange={(e) => setCost(e.target.value)} />
          </Field>
        </div>
        <Field label="说明（选填）" htmlFor="va-renew-note">
          <Input id="va-renew-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

export function VirtualAssetSheet({ id, people, onClose }: { id: number | null; people: People; onClose: () => void }) {
  return (
    <Sheet open={!!id} onClose={onClose} label="虚拟资产" width="w-[min(560px,100vw)]">
      {id && <AssetDetail key={id} id={id} people={people} onClose={onClose} />}
    </Sheet>
  );
}

const FIELD_LABELS: Record<string, string> = {
  name: '名称',
  kind: '类型',
  platform: '平台',
  account: '账号',
  keeperId: '保管人',
  costCents: '费用',
  boughtOn: '购买日期',
  expiresOn: '到期日',
  plannedMonths: '打算用几个月',
  remindDays: '提醒天数',
  note: '备注',
};
function eventText(e: VirtualAssetEvent): string {
  if (e.kind === 'renew') {
    const d = e.detail.expiresOn as { from: string | null; to: string | null } | undefined;
    return `到期日 ${d?.from ?? '长期'} → ${d?.to ?? '长期'}${e.note ? `；${e.note}` : ''}`;
  }
  if (e.kind === 'edit') {
    const changed = Object.keys(e.detail).map((k) => FIELD_LABELS[k] ?? k);
    return changed.length ? `改了${changed.join('、')}` : '内容没变，重新提交';
  }
  return e.note;
}

function AssetDetail({ id, people, onClose }: { id: number; people: People; onClose: () => void }) {
  const q = useVirtualAsset(id);
  const { submit, busy, error } = useErpSubmit('virtual_asset');
  const [dialog, setDialog] = useState<'edit' | 'renew' | 'stop' | 'return' | null>(null);
  // 刚才还看得到、现在 404：自己把保管人换成了别人，不是出错
  if (q.data && q.error instanceof ApiError && q.error.status === 404)
    return (
      <div className="space-y-3 p-5" data-testid="virtual-handed-over">
        <Notice tone="info" title={`「${q.data.name}」已转给别人保管`}>
          不再由你保管，这里就看不到了。
        </Notice>
        <Button onClick={onClose}>关闭</Button>
      </div>
    );
  if (q.error) return <Notice tone="error" title={errorMessage(q.error)} className="m-5" />;
  if (!q.data)
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  const a = q.data;
  const act = (body: Record<string, unknown>, label: string, done: string) => submit({ url: `${URL}/${a.id}/act`, body: { expectedVersion: a.version, ...body }, summary: `${label} ${a.name}`, done });
  const any = a.can.edit || a.can.decide || a.can.cancel || a.can.renew || a.can.stop;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="virtual-detail">
      <header className="flex shrink-0 items-start gap-3 border-b border-line bg-card px-5 py-4">
        <div className="min-w-0 flex-1">
          <p className="num text-[12px] font-semibold text-ink-3">
            {a.department.name} · {a.assetNo}
          </p>
          <h2 className="text-[18px] font-bold [overflow-wrap:anywhere]">{a.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge tone={STATUS_TONE[a.status]} data-testid="virtual-status">
              {VIRTUAL_ASSET_STATUS_LABELS[a.status]}
            </Badge>
            <ExpiryBadge a={a} />
          </div>
        </div>
        <IconButton label="关闭" onClick={onClose} className="-mt-1 -mr-2">
          <X className="size-[18px]" />
        </IconButton>
      </header>
      <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <ErpPendingPanel types={['virtual_asset']} />
        {a.status === 'returned' && (
          <Notice tone="warning" title="主管退回修改">
            {a.returnedReason}
          </Notice>
        )}
        {a.status === 'stopped' && <Notice tone="info" title={`已停用：${a.stopReason}`} />}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[13px]">
          <InfoItem label="类型">{VIRTUAL_ASSET_KIND_LABELS[a.kind]}</InfoItem>
          <InfoItem label="平台 / 供应商">{a.platform || '—'}</InfoItem>
          <InfoItem label="账号">{a.account || '—'}</InfoItem>
          <InfoItem label="保管人">
            {a.keeper.name}
            {!a.keeper.active && '（已离职）'}
          </InfoItem>
          <InfoItem label="购买日期">{a.boughtOn}</InfoItem>
          <InfoItem label="到期日">{a.expiresOn ?? '长期有效'}</InfoItem>
          {a.expiresOn && <InfoItem label="到期提醒">提前 {a.remindDays} 天</InfoItem>}
          {a.costCents !== null && (
            <InfoItem label="最近一次费用">
              <Money cents={a.costCents} />
            </InfoItem>
          )}
          <InfoItem label="登记">
            {a.createdBy.name} · {formatDateTime(a.createdAt)}
          </InfoItem>
          {a.note && (
            <InfoItem label="备注" full>
              <span className="whitespace-normal [overflow-wrap:anywhere]">{a.note}</span>
            </InfoItem>
          )}
        </dl>
        {error && <Notice tone="error" title={error} />}
        <section>
          <h3 className="mb-2 text-[13px] font-bold text-ink-2">记录</h3>
          <ol className="space-y-1.5 text-[12.5px] text-ink-2">
            {a.events.map((e) => (
              <li key={e.id}>
                <span className="num text-ink-3">{formatDateTime(e.createdAt)}</span> · {e.createdByName} · {VIRTUAL_ASSET_EVENT_LABELS[e.kind]}
                {eventText(e) && `：${eventText(e)}`}
                {e.costCents !== null && (
                  <>
                    {' '}
                    · <Money cents={e.costCents} />
                  </>
                )}
              </li>
            ))}
          </ol>
        </section>
      </div>
      {any && (
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line bg-card px-5 py-3">
          {a.can.cancel && (
            <Button variant="ghost" disabled={busy} icon={<Undo2 className="size-4" />} onClick={() => void act({ action: 'cancel' }, '撤回登记', '已撤回')}>
              撤回登记
            </Button>
          )}
          {a.can.stop && (
            <Button variant="ghost" disabled={busy} icon={<CircleStop className="size-4" />} onClick={() => setDialog('stop')} data-testid="virtual-stop">
              停用
            </Button>
          )}
          {a.can.edit && (
            <Button variant="secondary" disabled={busy} icon={<FilePen className="size-4" />} onClick={() => setDialog('edit')} data-testid="virtual-edit">
              修改
            </Button>
          )}
          {a.can.renew && (
            <Button variant="primary" disabled={busy} icon={<RefreshCw className="size-4" />} onClick={() => setDialog('renew')} data-testid="virtual-renew">
              续费
            </Button>
          )}
          {a.can.decide && (
            <>
              <Button variant="secondary" disabled={busy} onClick={() => setDialog('return')}>
                退回修改
              </Button>
              <Button variant="primary" loading={busy} icon={<Check className="size-4" />} onClick={() => void act({ action: 'confirm' }, '确认', '已确认')} data-testid="virtual-confirm">
                确认
              </Button>
            </>
          )}
        </footer>
      )}
      <AssetForm open={dialog === 'edit'} onClose={() => setDialog(null)} people={people} deptId={a.department.id} editing={a} />
      <RenewDialog a={a} open={dialog === 'renew'} onClose={() => setDialog(null)} />
      <ReasonDialog
        open={dialog === 'stop' || dialog === 'return'}
        title={dialog === 'stop' ? `停用「${a.name}」` : `退回「${a.name}」`}
        description={dialog === 'stop' ? '停用后不再提醒续费，记录保留。平台上的自动续费要自己去关。' : '退给登记人修改，改好后会再请你确认。'}
        label={dialog === 'stop' ? '停用原因' : '要改什么'}
        confirmLabel={dialog === 'stop' ? '确认停用' : '退回修改'}
        danger={dialog === 'stop'}
        busy={busy}
        testId="virtual-reason"
        onClose={() => setDialog(null)}
        onConfirm={async (reason) => {
          const stop = dialog === 'stop';
          if (await act({ action: stop ? 'stop' : 'return', reason }, stop ? '停用' : '退回', stop ? '已停用' : '已退回')) setDialog(null);
        }}
      />
    </div>
  );
}
