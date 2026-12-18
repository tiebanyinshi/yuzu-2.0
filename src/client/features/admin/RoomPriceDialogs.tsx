// 价格表上的几个对话框（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 3 节；5d-2）：组头、一行（收费与更多设置）、改房号（先预览再确认）、
// 删一行（先列出一起停用的房号再确认，店主 2026-12-18）、单间设置、一起改、改动记录（能改回去）、试算（照现在的价算，只算不记）。写入都带看到的版本号，服务端在锁里核对；
// 没收到结果的（断网、超时）不自动重提：提示「可能已经生效」，重新读价格表再看（配置写入靠版本号挡重提，不会做两遍）。
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2, X } from 'lucide-react';
import { DEPARTMENT_NAMES, type RoomDepartment } from '@shared/room-center-rules';
import { OPEN_ASK_LABELS, OPEN_ASKS, type OpenAsk } from '@shared/room-fees';
import { ORDER_SWITCH_LABELS, ORDER_SWITCHES, type OrderSwitch } from '@shared/room-orders';
import { planQuoteText, roomPriceQuote, ROOM_PRICE_MODE_LABELS, ROOM_PRICE_MODES, type RoomPriceMode } from '@shared/room-price-plan';
import { formatYuan } from '@shared/money';
import {
  DEFAULT_PRICE_MORE,
  defaultGroupHead,
  defaultProductCategory,
  fieldText,
  planText,
  ROOM_PRICE_ACTION_LABELS,
  type RoomCellPlan,
  type RoomGroupHead,
  type RoomGroupView,
  type RoomPriceChangeView,
  type RoomPriceMore,
  type RoomPriceRoomView,
  type RoomPriceRowView,
  type RoomPriceTableView,
} from '@shared/room-groups';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { serverNowMs } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { displayTimeZone, formatDateTime } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, ConfirmCheck, Field, IconButton, Input, MoneyInput, Notice, Segmented, Select, Textarea } from '../../components/ui';
import { useSpaceLedger } from '../spaces/queries';
import { DRAFT_FIELDS, planDraftOf, planOfDraft, tryTimeline, type PlanDraft, type TryScene } from './roomPriceDraft';

type Saved = (t: RoomPriceTableView) => void;

/** 提交：成功回调；没收到结果的提示重新读价格表（不自动重提） */
function useSubmit() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast({ tone: 'success', title: ok });
      return true;
    } catch (e) {
      setError(e instanceof UncertainError ? '没收到结果，可能已经保存了。请关掉这个框、刷新价格表看一下再决定要不要重做。' : errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

function Footer({
  busy,
  onClose,
  onSave,
  saveLabel = '保存',
  problem,
  testId,
}: {
  busy: boolean;
  onClose: () => void;
  onSave: () => void;
  saveLabel?: string;
  problem?: string | null;
  testId: string;
}) {
  return (
    <>
      {problem && (
        <span className="mr-auto self-center text-[13px] text-clay" data-testid={`${testId}-problem`}>
          {problem}
        </span>
      )}
      <Button variant="ghost" onClick={onClose} disabled={busy}>
        取消
      </Button>
      <Button variant="primary" size="lg" loading={busy} onClick={onSave} data-testid={`${testId}-save`}>
        {saveLabel}
      </Button>
    </>
  );
}

// ───────────────────────── 组头 ─────────────────────────

export function GroupDialog({ group, onClose, onSaved }: { group: RoomGroupView | null; onClose: () => void; onSaved: Saved }) {
  const [d, setD] = useState<RoomGroupHead>(() => (group ? { ...group } : defaultGroupHead('')));
  const s = useSubmit();
  const set = (p: Partial<RoomGroupHead>) => setD((x) => ({ ...x, ...p }));
  const save = () =>
    void s
      .run(async () => {
        const body = { ...d, productCategoryCode: d.productCategoryCode.trim().toUpperCase() };
        if (group) onSaved(await api.put<RoomPriceTableView>(`/api/admin/room-price-table/groups/${group.id}`, { ...body, version: group.version }));
        else onSaved((await api.post<{ table: RoomPriceTableView }>('/api/admin/room-price-table/groups', body)).table);
      }, `房间类型「${d.name}」已保存`)
      .then((ok) => ok && onClose());
  const remove = () =>
    void s
      .run(async () => {
        onSaved(await api.post<RoomPriceTableView>(`/api/admin/room-price-table/groups/${group!.id}/delete`, { version: group!.version }));
      }, `房间类型「${group!.name}」已删`)
      .then((ok) => ok && onClose());
  const fallback = defaultProductCategory(d.name);
  return (
    <Dialog
      open
      onClose={s.busy ? () => {} : onClose}
      width="max-w-xl"
      title={group ? `改组头 · ${group.name}` : '新建房间类型'}
      description="组头的板块、房态页签带到这一组的每个房型。"
      footer={<Footer busy={s.busy} onClose={onClose} onSave={save} testId="rpt-group" />}
    >
      <fieldset disabled={s.busy} className="space-y-4" data-testid="rpt-group-dialog">
        {s.error && <Notice tone="error">{s.error}</Notice>}
        <Field label="房间类型" htmlFor="rpt-group-name" hint="按摩房、足浴包房、客房、娱乐区……">
          <Input
            id="rpt-group-name"
            value={d.name}
            maxLength={12}
            onChange={(e) => setD((x) => (group ? { ...x, name: e.target.value } : { ...defaultGroupHead(e.target.value), businessType: x.businessType, boardTab: x.boardTab }))}
            data-testid="rpt-group-name"
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="板块">
            <Segmented<'' | RoomDepartment>
              ariaLabel="板块"
              value={d.department ?? ''}
              onChange={(v) => set({ department: v || null })}
              options={[
                { value: 'kangmei', label: DEPARTMENT_NAMES.kangmei },
                { value: 'leisure', label: DEPARTMENT_NAMES.leisure },
                { value: '', label: '照业态' },
              ]}
            />
          </Field>
          <Field label="开房派不派技师">
            <Segmented<'yes' | 'no'>
              ariaLabel="开房派不派技师"
              value={d.dispatchTechnician ? 'yes' : 'no'}
              onChange={(v) => set({ dispatchTechnician: v === 'yes' })}
              options={[
                { value: 'yes', label: '派' },
                { value: 'no', label: '不派' },
              ]}
            />
          </Field>
          <Field label="业态" htmlFor="rpt-group-biz" hint="这一组的房一样，房态按它认房：能开房、做项目的写 SPA、按摩、踩背、头疗、足浴、投影足浴里的一个（足浴包房写「足浴」）">
            <Input id="rpt-group-biz" value={d.businessType} maxLength={8} onChange={(e) => set({ businessType: e.target.value })} data-testid="rpt-group-biz" />
          </Field>
          <Field label="房态上放在哪个页签" htmlFor="rpt-group-tab" hint="空着 = 用房间类型的名字；几类写同一个就放进同一个页签">
            <Input id="rpt-group-tab" value={d.boardTab} maxLength={12} placeholder={d.name} onChange={(e) => set({ boardTab: e.target.value })} data-testid="rpt-group-tab" />
          </Field>
          <Field label="商品类目" htmlFor="rpt-group-sku" hint={fallback ? `空着照默认 ${fallback}` : '空着：不收钱的不进商品库'}>
            <Input id="rpt-group-sku" value={d.productCategoryCode} maxLength={8} placeholder={fallback} onChange={(e) => set({ productCategoryCode: e.target.value })} data-testid="rpt-group-sku" />
          </Field>
        </div>
        {group && (
          <div className="flex items-center justify-between rounded-xl bg-paper-2 px-3 py-2">
            <span className="text-[12.5px] text-ink-3">组里还有房型时不能删；先把房型挪走，或在每一行的「改」里删掉</span>
            <Button size="sm" variant="ghost" onClick={remove} disabled={group.rows.length > 0} data-testid="rpt-group-delete">
              删这个房间类型
            </Button>
          </div>
        )}
      </fieldset>
    </Dialog>
  );
}

// ───────────────────────── 收费表单 ─────────────────────────

/** 几个选项选一个：宽屏一排按钮；手机上一排放不下，改成下拉（docs/UI_CRAFT.md 第 1 节：不横向滚整页） */
function Choice<T extends string>({ id, label, value, onChange, options }: { id: string; label: string; value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <>
      <div className="hidden sm:block">
        <Segmented<T> ariaLabel={label} value={value} onChange={onChange} options={options} />
      </div>
      <Select id={id} className="sm:hidden" value={value} onChange={(e) => onChange(e.target.value as T)} data-testid={id}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </>
  );
}

export function PlanFields({ draft, onChange, idPrefix }: { draft: PlanDraft; onChange: (d: PlanDraft) => void; idPrefix: string }) {
  const show = (f: keyof PlanDraft) => DRAFT_FIELDS[draft.mode].includes(f);
  const set = (p: Partial<PlanDraft>) => onChange({ ...draft, ...p });
  const money = (f: 'startPrice' | 'hourPrice' | 'capPrice' | 'overnightPrice', label: string) =>
    show(f) && (
      <Field label={label} htmlFor={`${idPrefix}-${f}`}>
        <MoneyInput id={`${idPrefix}-${f}`} value={draft[f]} onChange={(e) => set({ [f]: e.target.value })} data-testid={`${idPrefix}-${f}`} />
      </Field>
    );
  const num = (f: 'freeMinutes' | 'startHours' | 'capHours' | 'graceMinutes', label: string, hint?: string) =>
    show(f) && (
      <Field label={label} htmlFor={`${idPrefix}-${f}`} hint={hint}>
        <Input id={`${idPrefix}-${f}`} inputMode="numeric" value={draft[f]} onChange={(e) => set({ [f]: e.target.value })} data-testid={`${idPrefix}-${f}`} />
      </Field>
    );
  const m = draft.mode;
  const switchMode = (mode: RoomPriceMode) => onChange({ ...planDraftOf(null, mode), ...(mode === 'massage' ? { freeMinutes: '30' } : {}) });
  return (
    <div className="space-y-4">
      <Field label="怎么收" htmlFor={`${idPrefix}-mode`}>
        <Choice<RoomPriceMode> id={`${idPrefix}-mode`} label="怎么收" value={m} onChange={switchMode} options={ROOM_PRICE_MODES.map((x) => ({ value: x, label: ROOM_PRICE_MODE_LABELS[x] }))} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        {num('freeMinutes', '下钟后免费几分钟')}
        {money('startPrice', m === 'hotel' ? '钟点价' : m === 'person' ? '每人起开价' : '起开价')}
        {num('startHours', m === 'hotel' ? '钟点几小时' : '起开几小时')}
        {money('hourPrice', m === 'hotel' ? '超时每小时' : m === 'person' ? '之后每人每小时' : '之后每小时')}
        {money('capPrice', '封顶价')}
        {num('capHours', '封顶几小时', '封顶和过夜价只填一样')}
        {money('overnightPrice', m === 'massage' ? '0 点后过夜价' : '过夜价')}
        {num('graceMinutes', m === 'hotel' ? '钟点超时宽限（分钟）' : m === 'package' ? '超出几分钟内不升档' : '整点后几分钟不加收', m === 'hotel' ? '空着默认 15' : '空着默认 10')}
      </div>
      {show('tiers') && (
        <Field label="套餐几档" hint="开房选一档；超了往上升">
          <div className="space-y-2" data-testid={`${idPrefix}-tiers`}>
            {draft.tiers.map((t, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input
                  fullWidth={false}
                  className="w-20"
                  inputMode="numeric"
                  aria-label={`第 ${i + 1} 档几小时`}
                  value={t.hours}
                  onChange={(e) => set({ tiers: draft.tiers.map((x, k) => (k === i ? { ...x, hours: e.target.value } : x)) })}
                  data-testid={`${idPrefix}-tier-hours-${i}`}
                />
                <span className="text-[13px] text-ink-2">小时</span>
                <div className="w-36">
                  <MoneyInput
                    aria-label={`第 ${i + 1} 档价格`}
                    value={t.price}
                    onChange={(e) => set({ tiers: draft.tiers.map((x, k) => (k === i ? { ...x, price: e.target.value } : x)) })}
                    data-testid={`${idPrefix}-tier-price-${i}`}
                  />
                </div>
                <IconButton label={`去掉第 ${i + 1} 档`} onClick={() => set({ tiers: draft.tiers.filter((_, k) => k !== i) })}>
                  <X className="size-4" />
                </IconButton>
              </div>
            ))}
            {draft.tiers.length < 6 && (
              <Button variant="ghost" size="sm" icon={<Plus className="size-4" />} onClick={() => set({ tiers: [...draft.tiers, { hours: '', price: '' }] })} data-testid={`${idPrefix}-tier-add`}>
                加一档
              </Button>
            )}
          </div>
        </Field>
      )}
    </div>
  );
}

function MoreFields({ more, onChange, mode }: { more: RoomPriceMore; onChange: (m: RoomPriceMore) => void; mode: RoomPriceMode }) {
  const set = (p: Partial<RoomPriceMore>) => onChange({ ...more, ...p });
  const charged = mode !== 'free';
  const toggleOutlet = (o: OrderSwitch) => {
    const cur = more.orderOutlets ?? [];
    set({ orderOutlets: cur.includes(o) ? cur.filter((x) => x !== o) : ORDER_SWITCHES.filter((x) => x === o || cur.includes(x)) });
  };
  return (
    <div className="space-y-3" data-testid="rpt-more">
      {charged && (
        <Field label="开房时问不问计费" htmlFor="rpt-open-ask">
          <Choice<OpenAsk>
            id="rpt-open-ask"
            label="开房时问不问计费"
            value={more.openAsk}
            onChange={(v) => set({ openAsk: v })}
            options={OPEN_ASKS.map((a) => ({ value: a, label: OPEN_ASK_LABELS[a] }))}
          />
        </Field>
      )}
      {charged && (
        <ConfirmCheck checked={more.freeForService} onChange={(v) => set({ freeForService: v })}>
          做按摩开的房免房费
        </ConfirmCheck>
      )}
      <ConfirmCheck checked={more.corkage} onChange={(v) => set({ corkage: v })}>
        能挂开瓶费
      </ConfirmCheck>
      <ConfirmCheck checked={more.capacityBlock} onChange={(v) => set({ capacityBlock: v })}>
        超人数拦住（不勾只提醒）
      </ConfirmCheck>
      <Field label="点单开关" hint={more.orderOutlets === null ? '现在照默认：水吧、果吧开，餐饮只足浴房开' : undefined}>
        <div className="flex flex-wrap items-center gap-2">
          {ORDER_SWITCHES.map((o) => (
            <ConfirmCheck key={o} checked={(more.orderOutlets ?? []).includes(o)} onChange={() => toggleOutlet(o)}>
              {ORDER_SWITCH_LABELS[o]}
            </ConfirmCheck>
          ))}
          {more.orderOutlets !== null && (
            <Button size="sm" variant="ghost" onClick={() => set({ orderOutlets: null })}>
              改回默认
            </Button>
          )}
        </div>
      </Field>
      <Field label="房费记哪项营业额" htmlFor="rpt-revenue" hint="空着 = 记在房间类型下">
        <Input id="rpt-revenue" value={more.revenueItem} maxLength={12} onChange={(e) => set({ revenueItem: e.target.value })} data-testid="rpt-revenue" />
      </Field>
    </div>
  );
}

// ───────────────────────── 一行 ─────────────────────────

export function RowDialog({
  row,
  groupId,
  groups,
  onClose,
  onSaved,
  onDelete,
}: {
  row: RoomPriceRowView | null;
  groupId: number | null;
  groups: RoomGroupView[];
  onClose: () => void;
  onSaved: Saved;
  /** 改已有的一行时给：关掉这个框、打开「删这一行」的确认 */
  onDelete?: () => void;
}) {
  const [name, setName] = useState(row?.name ?? '');
  const [capacity, setCapacity] = useState(row?.capacity === null || row?.capacity === undefined ? '' : String(row.capacity));
  const [remark, setRemark] = useState(row?.remark ?? '');
  const [gid, setGid] = useState<number | null>(row ? row.groupId : groupId);
  const [plan, setPlan] = useState<PlanDraft>(() => planDraftOf(row?.plan ?? null, 'hourly'));
  const first = groups.find((g) => g.id === groupId)?.rows[0];
  const [more, setMore] = useState<RoomPriceMore>(() => row?.more ?? first?.more ?? DEFAULT_PRICE_MORE);
  const [showMore, setShowMore] = useState(false);
  const s = useSubmit();
  const result = planOfDraft(plan);
  const cap = capacity.trim() ? Number(capacity) : null;
  const problem = !name.trim()
    ? '请填房间名称'
    : cap !== null && (!Number.isInteger(cap) || cap < 1)
      ? '人数要填整数'
      : gid === null && !row
        ? '请选房间类型'
        : typeof result === 'string'
          ? result
          : null;
  const save = () => {
    if (problem) {
      s.setError(problem);
      return;
    }
    const plan = result as Exclude<typeof result, string>;
    void s
      .run(async () => {
        const body = { name: name.trim(), capacity: cap, remark, plan, more };
        if (row) onSaved(await api.put<RoomPriceTableView>(`/api/admin/room-price-table/rows/${row.categoryId}`, { ...body, groupId: gid, version: row.version, planVersion: row.planVersion }));
        else onSaved((await api.post<{ table: RoomPriceTableView }>('/api/admin/room-price-table/rows', { ...body, groupId: gid })).table);
      }, `「${name.trim()}」已保存`)
      .then((ok) => ok && onClose());
  };
  return (
    <Dialog
      open
      onClose={s.busy ? () => {} : onClose}
      width="max-w-2xl"
      title={row ? `改 · ${row.name}` : '加一行'}
      description="改了马上生效，只管之后开始计费的房。新的收法这一批先只配，结账照旧。"
      footer={<Footer busy={s.busy} onClose={onClose} onSave={save} problem={problem} testId="rpt-row" />}
    >
      <fieldset disabled={s.busy} className="space-y-4" data-testid="rpt-row-dialog">
        {s.error && <Notice tone="error">{s.error}</Notice>}
        {row?.legacyText && <Notice tone="info">现在结账照旧的收费：{row.legacyText}。这里改的是价格表的新收法（门店打开「新房费计价」、接上以后才按它收）。</Notice>}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="房间名称" htmlFor="rpt-row-name" className="sm:col-span-2">
            <Input id="rpt-row-name" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} data-testid="rpt-row-name" />
          </Field>
          <Field label="人数" htmlFor="rpt-row-capacity">
            <Input id="rpt-row-capacity" inputMode="numeric" value={capacity} onChange={(e) => setCapacity(e.target.value)} data-testid="rpt-row-capacity" />
          </Field>
        </div>
        {row && (
          <Field label="房间类型" htmlFor="rpt-row-group">
            <Select id="rpt-row-group" value={gid ?? ''} onChange={(e) => setGid(e.target.value ? Number(e.target.value) : null)} data-testid="rpt-row-group">
              {row.groupId === null && <option value="">还没归组</option>}
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <PlanFields draft={plan} onChange={setPlan} idPrefix="rpt-plan" />
        <Field label="备注" htmlFor="rpt-row-remark" hint="照店里的表写，如「0点后开始卖过夜」「次日12点退房」">
          <Textarea id="rpt-row-remark" value={remark} maxLength={200} onChange={(e) => setRemark(e.target.value)} data-testid="rpt-row-remark" />
        </Field>
        <div>
          <Button variant="ghost" size="sm" onClick={() => setShowMore((v) => !v)} aria-expanded={showMore} data-testid="rpt-row-more-toggle">
            {showMore ? '收起更多设置' : '更多设置'}
          </Button>
          {showMore && <MoreFields more={more} onChange={setMore} mode={plan.mode} />}
        </div>
        {row && onDelete && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-paper-2 px-3 py-2">
            <span className="text-[12.5px] text-ink-3">不要这一行了：房号一起停用，以前的单据、报表照旧</span>
            <Button size="sm" variant="dangerOutline" icon={<Trash2 className="size-4" />} onClick={onDelete} data-testid="rpt-row-delete">
              删这一行
            </Button>
          </div>
        )}
      </fieldset>
    </Dialog>
  );
}

// ───────────────────────── 删一行 ─────────────────────────

/** 删这一行：先看一起停用哪几间、有没有拦住的（有人在用、挂着客房房间），确认了才删；带看到的版本号与那几间 */
export function RowDeleteDialog({ row, onClose, onSaved }: { row: RoomPriceRowView; onClose: () => void; onSaved: Saved }) {
  const look = useQuery({
    queryKey: ['admin', 'room-price-row-delete', row.categoryId, row.version],
    queryFn: () => api.post<RoomCellPlan>(`/api/admin/room-price-table/rows/${row.categoryId}/delete/preview`, {}),
    gcTime: 0,
    retry: false,
  });
  const s = useSubmit();
  const p = look.data;
  const blocked = p?.blocked ?? [];
  const problem = look.isPending ? '正在看这一行有哪几间房' : look.isError ? '没看成这一行有哪几间房，请关掉再试' : blocked.length ? '先处理上面标红的房间' : null;
  const remove = () =>
    void s
      .run(async () => {
        const r = await api.post<{ table: RoomPriceTableView }>(`/api/admin/room-price-table/rows/${row.categoryId}/delete`, {
          version: row.version,
          planVersion: row.planVersion,
          disable: p!.disable,
        });
        onSaved(r.table);
      }, `「${row.name}」已删`)
      .then((ok) => ok && onClose());
  return (
    <Dialog
      open
      onClose={s.busy ? () => {} : onClose}
      width="max-w-lg"
      title={`删这一行 · ${row.name}`}
      description="删了以后价格表、房态、前台选房都不再有这一行；以前的单据、报表照旧显示原来的房号和房费。删了不能恢复，要再用就在组里「加一行」。"
      footer={
        <>
          {problem && (
            <span className="mr-auto self-center text-[13px] text-clay" data-testid="rpt-row-delete-problem">
              {problem}
            </span>
          )}
          <Button variant="ghost" onClick={onClose} disabled={s.busy}>
            不删了
          </Button>
          <Button variant="danger" icon={<Trash2 className="size-4" />} loading={s.busy} disabled={!!problem} onClick={remove} data-testid="rpt-row-delete-confirm">
            确认删这一行
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]" data-testid="rpt-row-delete-dialog">
        {s.error && <Notice tone="error">{s.error}</Notice>}
        {look.isError && <Notice tone="error">{errorMessage(look.error)}</Notice>}
        {p && (
          <div className="space-y-1.5 rounded-xl bg-paper-2 px-4 py-3" aria-live="polite" data-testid="rpt-row-delete-plan">
            {blocked.map((b, i) => (
              <p key={i} className="font-semibold text-clay">
                {b.reason}
              </p>
            ))}
            {p.disable.length > 0 ? (
              <>
                <p>房号一起停用：{p.disable.join('、')}</p>
                <p className="text-ink-3">停用的房以后写进别的行的「改房号」，按原来那间恢复。</p>
              </>
            ) : (
              <p className="text-ink-2">这一行没有房号，只删这一行。</p>
            )}
            {row.plan && <p className="text-ink-3">现在的收费：{planText(row.plan)}（改动记录里留着）</p>}
          </div>
        )}
      </div>
    </Dialog>
  );
}

// ───────────────────────── 改房号 ─────────────────────────

const list = (xs: readonly string[]) => (xs.length ? xs.join('、') : '');

export function RoomCellDialog({ row, onClose, onSaved }: { row: RoomPriceRowView; onClose: () => void; onSaved: Saved }) {
  const [text, setText] = useState(row.rooms.map((r) => r.code).join('、'));
  const [floorId, setFloorId] = useState<number | null>(null);
  const [zoneId, setZoneId] = useState<number | null>(null);
  const [plan, setPlan] = useState<RoomCellPlan | null>(null);
  const ledger = useSpaceLedger();
  const s = useSubmit();
  const floors = (ledger.data?.floors ?? []).filter((f) => f.active);
  const zones = (ledger.data?.zones ?? []).filter((z) => z.active && z.floorId === floorId);
  const body = () => ({ rooms: text, floorId, zoneId: floorId === null ? null : zoneId });
  const preview = () =>
    void s.run(async () => {
      setPlan(await api.post<RoomCellPlan>(`/api/admin/room-price-table/rows/${row.categoryId}/rooms/preview`, body()));
    }, '已算好，请核对');
  const apply = () =>
    void s
      .run(async () => {
        const p = plan!;
        const r = await api.put<{ table: RoomPriceTableView }>(`/api/admin/room-price-table/rows/${row.categoryId}/rooms`, {
          ...body(),
          version: p.version,
          expect: { create: p.create, restore: p.restore, move: p.move.map((m) => m.code), disable: p.disable },
        });
        onSaved(r.table);
      }, `「${row.name}」的房号已改好`)
      .then((ok) => ok && onClose());
  const nothing = plan && !plan.create.length && !plan.restore.length && !plan.move.length && !plan.disable.length;
  return (
    <Dialog
      open
      onClose={s.busy ? () => {} : onClose}
      width="max-w-xl"
      title={`改房号 · ${row.name}`}
      description="照店里的写法：M303、M307、M308，也能写 F301–F307。先看会新建、移过来、停用哪几间，确认了才改；有人在用的不能移、不能停。"
      footer={
        plan && !plan.blocked.length && !nothing ? (
          <Footer busy={s.busy} onClose={() => setPlan(null)} onSave={apply} saveLabel="确认改房号" testId="rpt-cell" />
        ) : (
          <Footer busy={s.busy} onClose={onClose} onSave={preview} saveLabel="看看会改什么" testId="rpt-cell-preview" />
        )
      }
    >
      <fieldset disabled={s.busy} className="space-y-4" data-testid="rpt-cell-dialog">
        {s.error && <Notice tone="error">{s.error}</Notice>}
        <Field label="房号" htmlFor="rpt-cell-rooms">
          <Textarea
            id="rpt-cell-rooms"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setPlan(null);
            }}
            data-testid="rpt-cell-rooms"
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="新建的放在哪一层" htmlFor="rpt-cell-floor" hint="不选 = 跟这一行别的房间一样">
            <Select
              id="rpt-cell-floor"
              value={floorId ?? ''}
              onChange={(e) => {
                setFloorId(e.target.value ? Number(e.target.value) : null);
                setZoneId(null);
                setPlan(null);
              }}
              data-testid="rpt-cell-floor"
            >
              <option value="">跟这一行一样</option>
              {floors.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          </Field>
          {floorId !== null && (
            <Field label="区域" htmlFor="rpt-cell-zone">
              <Select
                id="rpt-cell-zone"
                value={zoneId ?? ''}
                onChange={(e) => {
                  setZoneId(e.target.value ? Number(e.target.value) : null);
                  setPlan(null);
                }}
              >
                <option value="">不分区域</option>
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        {plan && (
          <div className="space-y-1.5 rounded-xl bg-paper-2 px-4 py-3 text-[13px]" aria-live="polite" data-testid="rpt-cell-plan">
            {plan.blocked.map((b, i) => (
              <p key={i} className="font-semibold text-clay">
                {b.reason}
              </p>
            ))}
            {plan.create.length > 0 && <p>新建：{list(plan.create)}</p>}
            {plan.restore.length > 0 && <p>恢复原来那间：{list(plan.restore)}</p>}
            {plan.move.length > 0 && <p>从别的行移过来：{plan.move.map((m) => `${m.code}（${m.from ? `原「${m.from}」` : '原来没归到哪一行'}）`).join('、')}</p>}
            {plan.disable.length > 0 && <p className="text-clay">停用：{list(plan.disable)}</p>}
            {nothing && <p className="text-ink-3">跟现在一样，不用改。</p>}
            {plan.notes.map((n, i) => (
              <p key={`note-${i}`} className="text-ink-2" data-testid="rpt-cell-note">
                {n}
              </p>
            ))}
          </div>
        )}
      </fieldset>
    </Dialog>
  );
}

// ───────────────────────── 单间设置 ─────────────────────────

export function RoomSpaceDialog({ row, room, onClose, onSaved }: { row: RoomPriceRowView; room: RoomPriceRoomView; onClose: () => void; onSaved: Saved }) {
  const can = useCan();
  const ledger = useSpaceLedger();
  const [displayName, setDisplayName] = useState(room.displayName);
  const [capacity, setCapacity] = useState(String(room.capacity));
  const [floorId, setFloorId] = useState(room.floorId);
  const [zoneId, setZoneId] = useState<number | null>(room.zoneId);
  const [outlets, setOutlets] = useState<OrderSwitch[] | null>(room.orderOutlets);
  const [excluded, setExcluded] = useState(room.autoExcluded);
  const s = useSubmit();
  const floors = (ledger.data?.floors ?? []).filter((f) => f.active || f.id === room.floorId);
  const zones = (ledger.data?.zones ?? []).filter((z) => z.floorId === floorId && (z.active || z.id === room.zoneId));
  const save = () =>
    void s
      .run(async () => {
        let t = await api.put<RoomPriceTableView>(`/api/admin/room-price-table/spaces/${room.spaceId}`, {
          displayName: displayName.trim(),
          capacity: Number(capacity),
          floorId,
          zoneId,
          orderOutlets: outlets,
          version: room.version,
        });
        if (excluded !== room.autoExcluded) {
          await api.put(`/api/admin/room-center-rules/auto-excluded/${room.spaceId}`, { excluded });
          t = await api.get<RoomPriceTableView>('/api/admin/room-price-table');
        }
        onSaved(t);
      }, `${room.code} 已保存`)
      .then((ok) => ok && onClose());
  const toggle = (o: OrderSwitch) => {
    const cur = outlets ?? [];
    setOutlets(cur.includes(o) ? cur.filter((x) => x !== o) : ORDER_SWITCHES.filter((x) => x === o || cur.includes(x)));
  };
  return (
    <Dialog
      open
      onClose={s.busy ? () => {} : onClose}
      width="max-w-xl"
      title={`单间设置 · ${room.code}`}
      description={`属于「${row.name}」。跟这一行不一样的设置，价格表上房号旁会带小点。停用请在「改房号」里把它去掉。`}
      footer={<Footer busy={s.busy} onClose={onClose} onSave={save} testId="rpt-space" />}
    >
      <fieldset disabled={s.busy} className="space-y-4" data-testid="rpt-space-dialog">
        {s.error && <Notice tone="error">{s.error}</Notice>}
        {room.inUse && <Notice tone="info">这间现在有人在用。</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="显示名" htmlFor="rpt-space-name" hint="空着 = 用房号">
            <Input id="rpt-space-name" value={displayName} maxLength={24} placeholder={room.code} onChange={(e) => setDisplayName(e.target.value)} data-testid="rpt-space-name" />
          </Field>
          <Field label="几人间" htmlFor="rpt-space-capacity">
            <Input id="rpt-space-capacity" inputMode="numeric" value={capacity} onChange={(e) => setCapacity(e.target.value)} data-testid="rpt-space-capacity" />
          </Field>
          <Field label="楼层" htmlFor="rpt-space-floor">
            <Select
              id="rpt-space-floor"
              value={floorId}
              onChange={(e) => {
                setFloorId(Number(e.target.value));
                setZoneId(null);
              }}
            >
              {floors.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="区域" htmlFor="rpt-space-zone">
            <Select id="rpt-space-zone" value={zoneId ?? ''} onChange={(e) => setZoneId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">不分区域</option>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="点单开关" hint={outlets === null ? '跟这一行' : undefined}>
          <div className="flex flex-wrap items-center gap-2">
            {ORDER_SWITCHES.map((o) => (
              <ConfirmCheck key={o} checked={(outlets ?? row.more.orderOutlets ?? []).includes(o)} onChange={() => toggle(o)}>
                {ORDER_SWITCH_LABELS[o]}
              </ConfirmCheck>
            ))}
            {outlets !== null && (
              <Button size="sm" variant="ghost" onClick={() => setOutlets(null)}>
                跟这一行
              </Button>
            )}
          </div>
        </Field>
        {can('settings.manage') && (
          <ConfirmCheck checked={excluded} onChange={setExcluded}>
            不参加自动排房（手动敲房号照样能选）
          </ConfirmCheck>
        )}
      </fieldset>
    </Dialog>
  );
}

// ───────────────────────── 一起改 ─────────────────────────

type BatchColumn = 'capacity' | 'remark' | 'plan' | 'more';
const BATCH_LABELS: Record<BatchColumn, string> = { capacity: '人数', remark: '备注', plan: '收费', more: '更多设置' };

export function BatchDialog({ rows, onClose, onSaved }: { rows: RoomPriceRowView[]; onClose: () => void; onSaved: Saved }) {
  const [column, setColumn] = useState<BatchColumn>('plan');
  const [capacity, setCapacity] = useState('');
  const [remark, setRemark] = useState('');
  const [plan, setPlan] = useState<PlanDraft>(() => planDraftOf(rows[0]?.plan ?? null));
  const [more, setMore] = useState<RoomPriceMore>(() => rows[0]?.more ?? DEFAULT_PRICE_MORE);
  const s = useSubmit();
  const result = planOfDraft(plan);
  const problem = column === 'plan' && typeof result === 'string' ? result : column === 'capacity' && capacity.trim() && !Number.isInteger(Number(capacity)) ? '人数要填整数' : null;
  const save = () => {
    if (problem) {
      s.setError(problem);
      return;
    }
    void s
      .run(async () => {
        const r = await api.put<{ changed: number; table: RoomPriceTableView }>('/api/admin/room-price-table/batch', {
          column,
          ...(column === 'capacity' ? { capacity: capacity.trim() ? Number(capacity) : null } : {}),
          ...(column === 'remark' ? { remark } : {}),
          ...(column === 'plan' ? { plan: result } : {}),
          ...(column === 'more' ? { more } : {}),
          rows: rows.map((r) => ({ categoryId: r.categoryId, version: r.version, planVersion: r.planVersion })),
        });
        onSaved(r.table);
      }, `${rows.length} 行已一起改`)
      .then((ok) => ok && onClose());
  };
  return (
    <Dialog
      open
      onClose={s.busy ? () => {} : onClose}
      width="max-w-2xl"
      title={`一起改 ${rows.length} 行`}
      description={`${rows.map((r) => r.name).join('、')}。一次改同一列；有一行不对整批不写。`}
      footer={<Footer busy={s.busy} onClose={onClose} onSave={save} problem={problem} testId="rpt-batch" />}
    >
      <fieldset disabled={s.busy} className="space-y-4" data-testid="rpt-batch-dialog">
        {s.error && <Notice tone="error">{s.error}</Notice>}
        <Field label="改哪一列">
          <Segmented<BatchColumn> ariaLabel="改哪一列" value={column} onChange={setColumn} options={(Object.keys(BATCH_LABELS) as BatchColumn[]).map((c) => ({ value: c, label: BATCH_LABELS[c] }))} />
        </Field>
        {column === 'capacity' && (
          <Field label="人数" htmlFor="rpt-batch-capacity" hint="空着 = 清掉">
            <Input id="rpt-batch-capacity" inputMode="numeric" value={capacity} onChange={(e) => setCapacity(e.target.value)} data-testid="rpt-batch-capacity" />
          </Field>
        )}
        {column === 'remark' && (
          <Field label="备注" htmlFor="rpt-batch-remark">
            <Textarea id="rpt-batch-remark" value={remark} maxLength={200} onChange={(e) => setRemark(e.target.value)} />
          </Field>
        )}
        {column === 'plan' && <PlanFields draft={plan} onChange={setPlan} idPrefix="rpt-batch-plan" />}
        {column === 'more' && <MoreFields more={more} onChange={setMore} mode={rows[0]?.plan?.mode ?? 'hourly'} />}
      </fieldset>
    </Dialog>
  );
}

// ───────────────────────── 改动记录 ─────────────────────────

export function ChangesDialog({ row, onClose, onSaved }: { row: RoomPriceRowView | null; onClose: () => void; onSaved: Saved }) {
  const q = useQuery({
    queryKey: ['admin', 'room-price-table', 'changes', row?.categoryId ?? 0],
    queryFn: () => api.get<RoomPriceChangeView[]>(`/api/admin/room-price-table/changes${row ? `?categoryId=${row.categoryId}` : ''}`),
  });
  const s = useSubmit();
  const revert = (c: RoomPriceChangeView) =>
    void s.run(async () => {
      onSaved(await api.post<RoomPriceTableView>(`/api/admin/room-price-table/changes/${c.id}/revert`, {}));
      await q.refetch();
    }, `已改回第 ${c.id} 条之前的样子`);
  const canRevert = (c: RoomPriceChangeView) =>
    c.categoryId !== null && c.before !== null && !c.reverted && ['edit', 'batch', 'import', 'revert'].includes(c.action) && !c.fields.every((f) => f === '房号' || f === '房间类型');
  return (
    <Dialog
      open
      onClose={s.busy ? () => {} : onClose}
      width="max-w-3xl"
      title={row ? `改动记录 · ${row.name}` : '改动记录'}
      description="谁、什么时候、哪几格、旧 → 新。「改回去」只改那几格；之后又被改过的不能直接改回。"
      footer={
        <Button variant="primary" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div className="space-y-3" data-testid="rpt-changes-dialog">
        {s.error && <Notice tone="error">{s.error}</Notice>}
        {q.isError && <Notice tone="error">改动记录没有取回来，请重试。</Notice>}
        {q.data?.length === 0 && <p className="text-[13px] text-ink-3">还没有改动。</p>}
        <ol className="space-y-2">
          {q.data?.map((c) => (
            <li key={c.id} className="rounded-xl border border-line px-3 py-2" data-testid={`rpt-change-${c.id}`}>
              <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
                <span className="font-semibold text-ink">
                  #{c.id} {ROOM_PRICE_ACTION_LABELS[c.action]}「{c.target}」
                </span>
                <span>{formatDateTime(c.createdAt)}</span>
                <span>{c.createdByName ?? ''}</span>
                {c.reverted && <span className="text-pine">已改回</span>}
                {c.note && <span>{c.note}</span>}
                {canRevert(c) && (
                  <Button size="sm" variant="ghost" className="ml-auto" loading={s.busy} onClick={() => revert(c)} data-testid={`rpt-revert-${c.id}`}>
                    改回去
                  </Button>
                )}
              </div>
              <ul className="mt-1 space-y-0.5 text-[13px]">
                {c.fields.map((f) => (
                  <li key={f}>
                    <span className="text-ink-3">{f}：</span>
                    {c.before ? (
                      <>
                        <span className="text-ink-3 line-through">{fieldText(f, c.before[f])}</span>
                        {' → '}
                      </>
                    ) : null}
                    <span className="text-ink">{fieldText(f, c.after[f])}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </div>
    </Dialog>
  );
}

// ───────────────────────── 试算 ─────────────────────────

const localText = (ms: number, timeZone: string) => {
  const parts = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));
  return parts.replace(' ', 'T');
};

export function TryDialog({ rows, onClose }: { rows: RoomPriceRowView[]; onClose: () => void }) {
  const session = useSession();
  const timeZone = displayTimeZone();
  const clock = { timeZone, businessStartHour: session.rules.businessDayStartHour };
  const [id, setId] = useState<number | null>(rows[0]?.categoryId ?? null);
  const now = serverNowMs();
  const [scene, setScene] = useState<TryScene>(() => ({
    start: localText(now - 3 * 3_600_000, timeZone),
    end: localText(now, timeZone),
    tierHours: 0,
    stay: 'clock',
    people: 2,
    stillHere: true,
  }));
  const row = rows.find((r) => r.categoryId === id) ?? null;
  const plan = row?.plan ?? null;
  const set = (p: Partial<TryScene>) => setScene((x) => ({ ...x, ...p }));
  const tier = plan?.mode === 'package' ? (plan.tiers.some((t) => t.hours === scene.tierHours) ? scene.tierHours : (plan.tiers[0]?.hours ?? 0)) : 0;
  const tl = plan ? tryTimeline(plan, { ...scene, tierHours: tier }, clock) : null;
  const quote = !plan || !tl ? null : typeof tl === 'string' ? tl : roomPriceQuote(plan, tl.timeline, tl.endMs, clock);
  let body: ReactNode = null;
  if (typeof quote === 'string') body = <p className="text-[13px] font-semibold text-clay">{quote}</p>;
  else if (quote)
    body = (
      <div className="rounded-xl bg-paper-2 px-4 py-3" aria-live="polite">
        <p className="text-[22px] font-semibold tabular-nums text-ink" data-testid="rpt-try-amount">
          {formatYuan(quote.amount)}
        </p>
        <p className="text-[13px] text-ink-2" data-testid="rpt-try-text">
          {planQuoteText(quote)}
        </p>
        {quote.lines.length > 1 && (
          <ul className="mt-1 space-y-0.5 text-[12.5px] text-ink-3">
            {quote.lines.map((l, i) => (
              <li key={i}>{l.text}</li>
            ))}
          </ul>
        )}
      </div>
    );
  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-xl"
      title="试算"
      description="照价格表现在的价算，只算不记。新收法这一批先只配，结账照旧。"
      footer={
        <Button variant="primary" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div className="space-y-4" data-testid="rpt-try-dialog">
        {rows.length === 0 ? (
          <Notice tone="info">还没有设了收费的行。</Notice>
        ) : (
          <>
            <Field label="房型" htmlFor="rpt-try-row">
              <Select id="rpt-try-row" value={id ?? ''} onChange={(e) => setId(Number(e.target.value))} data-testid="rpt-try-row">
                {rows.map((r) => (
                  <option key={r.categoryId} value={r.categoryId}>
                    {r.name}（{planText(r.plan)}）
                  </option>
                ))}
              </Select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={plan?.mode === 'massage' ? '最后一位技师下钟' : plan?.mode === 'hotel' ? '入住' : '开房'} htmlFor="rpt-try-start">
                <Input id="rpt-try-start" type="datetime-local" value={scene.start} onChange={(e) => set({ start: e.target.value })} data-testid="rpt-try-start" />
              </Field>
              <Field label={plan?.mode === 'hotel' ? '退房' : '客人走'} htmlFor="rpt-try-end">
                <Input id="rpt-try-end" type="datetime-local" value={scene.end} onChange={(e) => set({ end: e.target.value })} data-testid="rpt-try-end" />
              </Field>
              {plan?.mode === 'package' && (
                <Field label="开房选的档" htmlFor="rpt-try-tier">
                  <Select id="rpt-try-tier" value={tier} onChange={(e) => set({ tierHours: Number(e.target.value) })}>
                    {plan.tiers.map((t) => (
                      <option key={t.hours} value={t.hours}>
                        {t.hours} 小时 {formatYuan(t.price)}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {plan?.mode === 'hotel' && (
                <Field label="入住选">
                  <Segmented<'clock' | 'night'>
                    ariaLabel="入住选"
                    value={scene.stay}
                    onChange={(v) => set({ stay: v })}
                    options={[
                      { value: 'clock', label: '钟点' },
                      { value: 'night', label: '过夜' },
                    ]}
                  />
                </Field>
              )}
              {plan?.mode === 'person' && (
                <Field label="几位" htmlFor="rpt-try-people">
                  <Input id="rpt-try-people" inputMode="numeric" value={String(scene.people)} onChange={(e) => set({ people: Number(e.target.value) || 0 })} />
                </Field>
              )}
            </div>
            {plan?.mode === 'massage' && (
              <ConfirmCheck checked={scene.stillHere} onChange={(v) => set({ stillHere: v })}>
                免费到点后前台点了「还在」
              </ConfirmCheck>
            )}
            {body}
          </>
        )}
      </div>
    </Dialog>
  );
}
