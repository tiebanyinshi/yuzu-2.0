import { useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import {
  CLOCK_KIND_LABELS,
  CLOCK_KINDS,
  isCareItem,
  itemDurationText,
  itemTags,
  PRICE_TIERS,
  STRENGTH_LABELS,
  STRENGTHS,
  tierPrice,
  type ClockKind,
  type PriceTier,
  type Strength,
} from '@shared/catalog';
import { MAX_PREP_MINUTES } from '@shared/clockroom';
import { tierLabelsOf } from '@shared/technicians';
import { centsToInput, parseYuan } from '@shared/money';
import { PRICE_MOVED_CATEGORY_CODES } from '@shared/price-catalog';
import type { Catalog, RechargePlan, ServiceItem } from '@shared/types';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useCatalog } from '../../lib/queries';
import { cn } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, MoneyInput, Notice, PendingBadge, SectionTitle, Segmented, Skeleton } from '../../components/ui';
import { SubPane } from '../../components/SubNav';
import { AdminPage } from './AdminShell';
import { useSession } from '../../lib/session';
import { StorePricesCard } from './StorePricesCard';
import { PriceCatalogPane } from './PriceCatalogPane';
import { TicketTypesCard } from './TicketTypesCard';
import { PlayPassCard } from './PlayPassCard';
import { ItemRoomGroupsPane } from './ItemRoomGroupsPane';
import { OfficialTablePane } from './OfficialTablePane';
import type { ItemRooms } from '@shared/room-waits';
import { ADMIN_SECTIONS } from '@shared/admin';

/** 消费项目上写的「能在哪些房间做」（只读，FJ24）：没单独设的跟房型；单独设了的写几个房型、几间房 */
function itemRoomsText(i: ItemRooms | null): string {
  if (!i || (i.roomCategoryIds.length === 0 && i.roomSpaceIds.length === 0)) return '跟房型（照「项目与房间」那张表）';
  return `单独设了：${[i.roomCategoryIds.length ? `${i.roomCategoryIds.length} 个房型` : '', i.roomSpaceIds.length ? `${i.roomSpaceIds.length} 间房` : ''].filter(Boolean).join('、')}`;
}

type Editing = { kind: 'plan'; data: RechargePlan | null } | { kind: 'item'; data: ServiceItem | null } | null;

/** 本店价（8.0.22）：只在第二家店里打开时有 */
const STORE_PRICE_TAB = { key: 'store', label: '本店价' };
/** 二级页签（8.0.17）：清单 → 导入与工具（价目没有规则类的设置） */
const CATALOG_TABS = [
  { key: 'items', label: '消费项目' },
  // 全品类价目表（店主 2026-11-22，docs/PRICE_CATALOG.md）：导入、条数对照、列表与搜索、草稿与生效对比
  { key: 'full', label: '全品类价目表' },
  // 汤崎技师项目正式表（店主 2026-12-08，docs/TECH_COMMISSION_1208.md 第 6 节）：时长、单钟/双钟、分类快捷键
  { key: 'official', label: '技师项目正式表' },
  // 按摩项目分类（店主 2026-12-18，docs/ITEM_ROOM_GROUPS.md）：「房间 → 项目与房间」那张表的行，项目归哪一类
  { key: 'groups', label: '按摩项目分类' },
  { key: 'tickets', label: '门票' },
  // 6 小时浴票 + 畅玩券（店主 2026-12-10，docs/PLAY_PASS.md）：规则、说明、统计
  { key: 'pass', label: '畅玩券' },
  { key: 'plans', label: '充值套餐' },
];

/**
 * 1206-03：以前按价目表的门票、夜间票、餐票建出来又停用了的收银项目不再列（门票只在「门票」页配）；
 * 菜品理顺第 3b 批（LS1）：菜只在「餐饮 → 菜品管理」改，这里不列
 */
const listed = (i: ServiceItem) => !i.dish && (i.active || !PRICE_MOVED_CATEGORY_CODES.includes(i.catalogCategory?.code ?? ''));

/** 搜索比对：不分大小写、不管空格 */
const searchKey = (s: string) => s.replace(/\s+/g, '').toLowerCase();
/** 消费项目的搜索（店主 2026-12-11《餐饮后台管理需求汇总》第 1 条，CY1）：名称、分类、编号、价目表分类、说明 */
const itemMatches = (i: ServiceItem, key: string) => !key || [i.name, i.category, i.catalogCode ?? '', i.catalogCategory?.name ?? '', i.note].some((t) => searchKey(t).includes(key));

export function CatalogTab() {
  const catalog = useCatalog(true);
  const [q, setQ] = useState('');
  /**
   * 列表只列在用的（菜品理顺 LS6、LS13，店主 2026-12-13）：删除了的（CY2）不列、不计数，要恢复的在最底下「已删除的项目」里；
   * 停用的默认不列，切到「已停用」才看
   */
  const [state, setState] = useState<'active' | 'inactive'>('active');
  const [deletedOpen, setDeletedOpen] = useState(false);
  const all = catalog.data?.items.filter(listed);
  const kept = all?.filter((i) => !i.deleted) ?? [];
  const deletedItems = all?.filter((i) => i.deleted) ?? [];
  const inactiveCount = kept.filter((i) => !i.active).length;
  const items = all && kept.filter((i) => (state === 'active' ? i.active : !i.active) && itemMatches(i, searchKey(q)));
  const [editing, setEditing] = useState<Editing>(null);
  // 本店价（8.0.22）：只在第二家店里打开时有
  const session = useSession();
  const tabs = session.store.id === 1 ? CATALOG_TABS : [...CATALOG_TABS.slice(0, -1), STORE_PRICE_TAB, ...CATALOG_TABS.slice(-1)];

  return (
    <AdminPage section="catalog" description="消费项目（多档价格）、门票票种与票价、畅玩券规则、充值套餐、价目表导入。" tabs={tabs}>
      {session.store.id !== 1 && (
        <SubPane tab="store">
          <StorePricesCard />
        </SubPane>
      )}
      <SubPane tab="items">
        <Card className="p-5">
          <SectionTitle
            className="flex-wrap"
            aside={
              <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
                {/* 搜索（CY1）：边打边筛，点一行照旧打开编辑 */}
                <div className="relative min-w-0 flex-1 basis-48 sm:max-w-64">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" aria-hidden />
                  <Input
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="搜名称、分类、编号"
                    maxLength={40}
                    className="pl-9"
                    aria-label="搜索消费项目"
                    data-testid="catalog-items-search"
                  />
                </div>
                <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setEditing({ kind: 'item', data: null })}>
                  新增项目
                </Button>
              </div>
            }
          >
            消费项目
          </SectionTitle>
          <p className="mt-1 text-[12.5px] text-ink-3">
            价目表里有的项目（带分类编码）名称、价格以「全品类价目表」为准，这里只改属性；价目表管不到的收银项目（如房费、开台费）在这里新增和改价。改价后，正在登记的消费会提示重新核对。门票在「门票」页配，不在这里建。
          </p>
          <p className="mt-1 text-[12.5px] text-ink-3" data-testid="catalog-items-dishes-moved">
            菜（餐厅、水吧、果吧的菜品）不在这里列，改价、改名、上下架、删除都在
            <Link to="/admin/dining/dishes" className="mx-0.5 font-semibold text-pine hover:underline">
              餐饮 → 菜品管理
            </Link>
            。
          </p>
          {(inactiveCount > 0 || state === 'inactive') && (
            <Segmented
              className="mt-2"
              value={state}
              onChange={setState}
              ariaLabel="状态"
              options={[
                { value: 'active', label: `在用（${kept.length - inactiveCount}）` },
                { value: 'inactive', label: `已停用（${inactiveCount}）` },
              ]}
            />
          )}
          <div className="mt-3 divide-y divide-line/70 rounded-lg border border-line" data-testid="catalog-items">
            {catalog.isPending ? (
              <Skeleton className="m-3 h-32" />
            ) : items?.length === 0 ? (
              q.trim() ? (
                <EmptyState
                  art="search"
                  title="没有符合的项目"
                  description="换个词搜，或者清掉搜索看全部。"
                  className="py-6"
                  action={
                    <Button size="sm" onClick={() => setQ('')}>
                      清除搜索
                    </Button>
                  }
                />
              ) : (
                <EmptyState art="leaf" title="还没有消费项目" className="py-6" />
              )
            ) : (
              items?.map((i) => {
                const tags = itemTags(i);
                return (
                  <button
                    key={i.id}
                    type="button"
                    onClick={() => setEditing({ kind: 'item', data: i })}
                    className={cn('flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-paper/60', !i.active && 'opacity-50')}
                    data-testid={`catalog-item-${i.name}`}
                  >
                    <span className="w-20 shrink-0 truncate text-[12px] font-semibold text-ink-3">{i.category || '其他'}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-semibold">
                        {i.catalogCode && <span className="num mr-1.5 text-[12px] font-bold text-ink-3">{i.catalogCode}</span>}
                        {i.name}
                      </span>
                      {(i.durationMinutes || tags.length > 0 || i.gender || i.technicianRequired) && (
                        <span className="block truncate text-[12px] text-ink-3">
                          {[
                            i.durationMinutes ? itemDurationText(i) : '',
                            i.gender ? `仅${i.gender === 'female' ? '女宾' : '男宾'}` : '',
                            i.technicianRequired ? '需要技师' : '',
                            i.noServiceFee ? '不收服务费' : '',
                            ...tags,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </span>
                    {!i.active && <Badge>已停用</Badge>}
                    <span className="flex shrink-0 flex-col items-end">
                      {i.prices.length === 1 ? (
                        <Money cents={i.prices[0]!.price} className="text-[14px] font-bold" />
                      ) : (
                        i.prices.map((p) => (
                          <span key={p.tier} className="flex items-baseline gap-1 text-[12.5px]">
                            <span className="text-ink-3">{tierLabelsOf(i)[p.tier]}</span>
                            <Money cents={p.price} className="font-bold" />
                          </span>
                        ))
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
          {deletedItems.length > 0 && (
            <div className="mt-2 flex justify-center">
              <Button variant="ghost" size="sm" className="min-h-11 text-ink-3" icon={<Trash2 className="size-4" />} onClick={() => setDeletedOpen(true)} data-testid="catalog-items-deleted-open">
                已删除的项目（{deletedItems.length}）
              </Button>
            </div>
          )}
          <Dialog
            open={deletedOpen}
            onClose={() => setDeletedOpen(false)}
            title={`已删除的项目（${deletedItems.length}）`}
            description="删掉的项目不在消费项目、点单和各处列表里列；以前的单据、报表照旧。点一项打开，在里面「恢复」（恢复后是停用的）。"
            footer={
              <Button variant="ghost" className="min-h-11" onClick={() => setDeletedOpen(false)}>
                关闭
              </Button>
            }
          >
            <ul className="max-h-[55vh] divide-y divide-line/70 overflow-y-auto rounded-lg border border-line" data-testid="catalog-items-deleted-list">
              {deletedItems.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left hover:bg-paper/60"
                    onClick={() => {
                      setDeletedOpen(false);
                      setEditing({ kind: 'item', data: i });
                    }}
                    data-testid={`catalog-deleted-${i.name}`}
                  >
                    <span className="w-20 shrink-0 truncate text-[12px] font-semibold text-ink-3">{i.category || '其他'}</span>
                    <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{i.name}</span>
                    <RotateCcw className="size-4 shrink-0 text-ink-3" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </Dialog>
        </Card>
      </SubPane>
      <SubPane tab="full">
        <PriceCatalogPane />
      </SubPane>
      <SubPane tab="official">
        <OfficialTablePane />
      </SubPane>
      <SubPane tab="groups">
        <ItemRoomGroupsPane />
      </SubPane>
      <SubPane tab="tickets">
        <TicketTypesCard />
      </SubPane>
      <SubPane tab="pass">
        <PlayPassCard />
      </SubPane>
      <SubPane tab="plans">
        <Card className="p-5">
          <SectionTitle
            aside={
              <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setEditing({ kind: 'plan', data: null })}>
                新增套餐
              </Button>
            }
          >
            <span className="flex items-center gap-2">
              充值套餐 <PendingBadge title="实际充值与赠送方案待店主确认" />
            </span>
          </SectionTitle>
          <p className="mt-1 text-[12.5px] text-ink-3">实收金额计入本金，赠送部分计入赠金。停用后不再出现在充值页，历史单据不受影响。</p>
          <div className="mt-3 space-y-2">
            {catalog.isPending ? (
              <Skeleton className="h-32" />
            ) : catalog.data?.plans.length === 0 ? (
              <EmptyState art="leaf" title="还没有充值套餐" className="py-6" />
            ) : (
              catalog.data?.plans.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setEditing({ kind: 'plan', data: p })}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-lg border border-line px-4 py-3 text-left transition-colors hover:border-line-strong hover:bg-paper/60',
                    !p.active && 'opacity-50',
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-bold">{p.name}</p>
                    {p.note && <p className="text-[12px] text-ink-3">{p.note}</p>}
                  </div>
                  {!p.active && <Badge>已停用</Badge>}
                  <div className="text-right">
                    <Money cents={p.payAmount} className="text-[15px] font-bold" />
                    <p className="text-[12px] font-semibold text-yuzu-deep">
                      {p.bonusAmount ? (
                        <>
                          送 <Money cents={p.bonusAmount} />
                          <span className="ml-1 font-normal text-ink-3">{p.bonusValidDays ? `${p.bonusValidDays} 天有效` : '长期有效'}</span>
                        </>
                      ) : (
                        <span className="text-ink-4">无赠送</span>
                      )}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>
        </Card>
      </SubPane>

      <PlanDialog editing={editing?.kind === 'plan' ? editing : null} onClose={() => setEditing(null)} />
      <ItemDialog editing={editing?.kind === 'item' ? editing : null} onClose={() => setEditing(null)} />
      {/* 次卡的卡种 8.0.4 起取消（需求表 03：价目与套餐不再有次卡；已售的次卡照常结账核销、退卡、打印，见 docs/MEMBERSHIP_V804.md 第 3 节） */}
    </AdminPage>
  );
}

function PlanDialog({ editing, onClose }: { editing: Extract<Editing, { kind: 'plan' }> | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [bonus, setBonus] = useState('');
  /** 赠金有效期（天）；空为长期有效 */
  const [validDays, setValidDays] = useState('');
  const [note, setNote] = useState('');
  const [active, setActive] = useState(true);
  const [sort, setSort] = useState('0');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [last, setLast] = useState<Editing>(null);

  if (editing !== last) {
    setLast(editing);
    const p = editing?.data;
    setName(p?.name ?? '');
    setAmount(p ? centsToInput(p.payAmount) : '');
    setBonus(p ? centsToInput(p.bonusAmount) : '');
    setValidDays(p?.bonusValidDays ? String(p.bonusValidDays) : '');
    setNote(p?.note ?? '');
    setActive(p?.active ?? true);
    setSort(String(p?.sortOrder ?? 0));
    setError(null);
  }

  const save = async () => {
    const cents = parseYuan(amount);
    const bonusCents = bonus.trim() ? parseYuan(bonus) : 0;
    if (!name.trim()) return setError('请填写名称');
    if (!cents) return setError('请填写正确的金额');
    if (bonusCents === null) return setError('赠金格式不正确');
    const days = validDays.trim() ? Number(validDays.trim()) : null;
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) return setError('赠金有效期请填 1–3650 天，长期有效请留空');
    setSaving(true);
    setError(null);
    try {
      const body = { name, payAmount: cents, bonusAmount: bonusCents, bonusValidDays: days, note, active, sortOrder: Number(sort) || 0 };
      const result: Catalog = editing?.data ? await api.put(`/api/plans/${editing.data.id}`, body) : await api.post('/api/plans', body);
      qc.setQueryData(['catalog', true], result);
      void qc.invalidateQueries({ queryKey: ['catalog', false] });
      toast({ tone: 'success', title: '已保存' });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={!!editing}
      onClose={onClose}
      title={`${editing?.data ? '编辑' : '新增'}充值套餐`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={saving} onClick={save}>
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="名称" htmlFor="c-name">
          <Input id="c-name" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} data-autofocus />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="实收金额" htmlFor="c-amount">
            <MoneyInput id="c-amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="赠金" htmlFor="c-bonus" hint="无赠送填 0">
            <MoneyInput id="c-bonus" value={bonus} onChange={(e) => setBonus(e.target.value)} />
          </Field>
        </div>
        <Field
          label={
            <span className="inline-flex items-center gap-2">
              赠金有效期（天） <PendingBadge />
            </span>
          }
          htmlFor="c-valid"
          hint="留空为长期有效；填 30 表示从充值当天的营业日算起共 30 个营业日可用，第 31 天营业日开始时未用完的赠金作废"
        >
          <Input id="c-valid" inputMode="numeric" className="num" value={validDays} maxLength={4} placeholder="长期有效" onChange={(e) => setValidDays(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label="说明" htmlFor="c-note" hint="选填">
          <Input id="c-note" value={note} maxLength={100} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <ActiveSortFields active={active} setActive={setActive} sort={sort} setSort={setSort} />
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

function ActiveSortFields({ active, setActive, sort, setSort }: { active: boolean; setActive: (v: boolean) => void; sort: string; setSort: (v: string) => void }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="状态">
        <Segmented
          value={active ? 'on' : 'off'}
          onChange={(v) => setActive(v === 'on')}
          className="w-full"
          options={[
            { value: 'on', label: '启用' },
            { value: 'off', label: '停用' },
          ]}
        />
      </Field>
      <Field label="排序" htmlFor="c-sort" hint="数字越小越靠前">
        <Input id="c-sort" inputMode="numeric" value={sort} onChange={(e) => setSort(e.target.value.replace(/[^\d-]/g, ''))} />
      </Field>
    </div>
  );
}

/** 消费项目：多档价格（某一档不提供时留空）、时长、性别限定与属性（属性不影响计价） */
function ItemDialog({ editing, onClose }: { editing: Extract<Editing, { kind: 'item' }> | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [prices, setPrices] = useState<Record<PriceTier, string>>({ standard: '', professional: '', premium: '' });
  const [duration, setDuration] = useState('');
  /** 钟型、准备分钟（12.08）：单钟 / 双钟；泡池派钟后的准备分钟，空 = 按区域、门店默认 */
  const [clockKind, setClockKind] = useState<'none' | ClockKind>('none');
  const [prep, setPrep] = useState('');
  const [gender, setGender] = useState<'any' | 'male' | 'female'>('any');
  const [strength, setStrength] = useState<'none' | Strength>('none');
  const [essentialOil, setEssentialOil] = useState(false);
  const [heatTherapy, setHeatTherapy] = useState(false);
  const [popular, setPopular] = useState(false);
  /** 不收服务费（3d-3，FJ26）：开瓶费、赔偿费勾上，结账算服务费时不进基数 */
  const [noServiceFee, setNoServiceFee] = useState(false);
  /** null：新建项目、还没手动选过，按名称或分类含「护理」默认需要技师（8.0.8，A01）；手动选过或编辑已有项目时是选定的值 */
  const [technicianRequired, setTechnicianRequired] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  /** 项目编号（福田店 FT-02）：前台开单输编号直接带出 */
  const [code, setCode] = useState('');
  const [active, setActive] = useState(true);
  const [sort, setSort] = useState('0');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [last, setLast] = useState<Editing>(null);
  /** 删除、恢复（CY2）：确认删除的小弹窗开着、请求在路上、删除没成的原因 */
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  /** 8.1.34：对接了「全品类价目表」的项目（带价目表分类）——名称、分类、价格、时长、适用宾客只在价目表里改 */
  // 价目表新建的项目：名称、分类、时长、性别限定随价目表同步，这里只读（门店原有、后来对接上的照常能改，Codex 审查）
  // 按「现在还对接着」判断（Codex 审查）：取消对接以后价目表留下的分类与来源还在，但已经不归价目表管，照常能改
  const fromCatalog = !!editing?.data?.catalogManaged && !!editing?.data?.catalogLinked;
  // 对接了价目表的（不论是不是价目表新建的）：价格以价目表为准（服务端 PRICE_LINKED）
  const linked = !!editing?.data?.catalogLinked;

  if (editing !== last) {
    setLast(editing);
    const i = editing?.data;
    setName(i?.name ?? '');
    setCategory(i?.category ?? '');
    setPrices({
      standard: i && tierPrice(i.prices, 'standard') !== null ? centsToInput(tierPrice(i.prices, 'standard')!) : '',
      professional: i && tierPrice(i.prices, 'professional') !== null ? centsToInput(tierPrice(i.prices, 'professional')!) : '',
      premium: i && tierPrice(i.prices, 'premium') !== null ? centsToInput(tierPrice(i.prices, 'premium')!) : '',
    });
    setDuration(i?.durationMinutes ? String(i.durationMinutes) : '');
    setClockKind(i?.clockKind ?? 'none');
    setPrep(i?.prepMinutes ? String(i.prepMinutes) : '');
    setGender(i?.gender ?? 'any');
    setStrength(i?.strength ?? 'none');
    setEssentialOil(i?.essentialOil ?? false);
    setHeatTherapy(i?.heatTherapy ?? false);
    setPopular(i?.popular ?? false);
    setNoServiceFee(i?.noServiceFee ?? false);
    setTechnicianRequired(i ? i.technicianRequired : null);
    setNote(i?.note ?? '');
    setCode(i?.catalogCode ?? '');
    setActive(i?.active ?? true);
    setSort(String(i?.sortOrder ?? 0));
    setError(null);
    setConfirmDelete(false);
    setDeleteError(null);
  }

  const careDefault = technicianRequired === null && isCareItem(category.trim(), name.trim());
  const needsTechnician = technicianRequired ?? careDefault;
  const tierLabels = tierLabelsOf({ technicianRequired: needsTechnician });

  const save = async () => {
    if (!name.trim()) return setError('请填写名称');
    const tierCents: Partial<Record<PriceTier, number | null>> = {};
    for (const t of PRICE_TIERS) {
      const text = prices[t].trim();
      if (!text) {
        tierCents[t] = null;
        continue;
      }
      const c = parseYuan(text);
      if (!c) return setError(`${tierLabels[t]}价格式不正确`);
      tierCents[t] = c;
    }
    if (PRICE_TIERS.every((t) => !tierCents[t])) return setError('请至少填写一档价格');
    const minutes = duration.trim() ? Number(duration) : null;
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) return setError('时长应为 1–1440 分钟');
    const prepMinutes = prep.trim() ? Number(prep) : null;
    if (prepMinutes !== null && (!Number.isInteger(prepMinutes) || prepMinutes < 1 || prepMinutes > MAX_PREP_MINUTES)) return setError(`准备时长应为 1–${MAX_PREP_MINUTES} 分钟`);
    setSaving(true);
    setError(null);
    try {
      const body = {
        name,
        category,
        prices: tierCents,
        durationMinutes: minutes,
        clockKind: clockKind === 'none' ? null : clockKind,
        prepMinutes,
        gender: gender === 'any' ? null : gender,
        strength: strength === 'none' ? null : strength,
        essentialOil,
        heatTherapy,
        popular,
        noServiceFee,
        technicianRequired: needsTechnician,
        // 能在哪些房间做：店主 2026-12-15（FJ24）起在「房间 → 项目与房间」里改，这里不带（保持原值）
        // 对接了价目表的编号以价目表为准，不带（保持原值）
        ...(fromCatalog ? {} : { code: code.trim() }),
        note,
        active,
        sortOrder: Number(sort) || 0,
      };
      const result: Catalog = editing?.data ? await api.put(`/api/items/${editing.data.id}`, body) : await api.post('/api/items', body);
      qc.setQueryData(['catalog', true], result);
      void qc.invalidateQueries({ queryKey: ['catalog', false] });
      toast({ tone: 'success', title: '已保存' });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  /**
   * 删除 = 停用并从消费项目隐藏（CY2，与菜品管理的删除同一个标记），恢复 = 放回消费项目（仍是停用）。本来就是这个样子的服务端不动，
   * 所以没收到结果时再点一次也不会多记；这里刷新列表，看得到到底删没删
   */
  const setDeleted = async (deleted: boolean) => {
    const item = editing?.data;
    if (!item) return;
    setRemoving(true);
    setDeleteError(null);
    try {
      // 带页面看到的版本：别人先改过（恢复、启用、保存）就被拒绝，晚到的旧请求不会把别人刚改的又改回去
      const result: Catalog = await api.post(`/api/items/${item.id}/${deleted ? 'delete' : 'restore'}`, { rev: item.rev ?? '' });
      qc.setQueryData(['catalog', true], result);
      void qc.invalidateQueries({ queryKey: ['catalog', false] });
      toast(
        deleted
          ? { tone: 'success', title: `「${item.name}」已删除`, body: '已停用，消费项目里不再列；删错了在列表最底下「已删除的项目」里恢复。' }
          : { tone: 'success', title: `「${item.name}」已恢复`, body: '回到了消费项目，还是停用的（在「已停用」里）；要卖改成「启用」再保存。' },
      );
      onClose();
    } catch (err) {
      if (err instanceof UncertainError) {
        void qc.invalidateQueries({ queryKey: ['catalog'] });
        toast({
          tone: 'info',
          title: `「${item.name}」${deleted ? '删除' : '恢复'}的结果没收到`,
          body: '列表正在刷新，看一下它现在的样子；没成的再点一次（做过的不会重复记，别人在这之后改过的不会被改回去）。',
        });
        onClose();
      } else setDeleteError(errorMessage(err));
    } finally {
      setRemoving(false);
    }
  };
  const deleted = !!editing?.data?.deleted;

  return (
    <Dialog
      open={!!editing}
      onClose={onClose}
      width="max-w-xl"
      title={`${editing?.data ? '编辑' : '新增'}消费项目`}
      footer={
        <>
          {editing?.data &&
            (deleted ? (
              <Button
                variant="secondary"
                className="mr-auto"
                icon={<RotateCcw className="size-4" />}
                loading={removing}
                disabled={saving}
                onClick={() => void setDeleted(false)}
                data-testid="item-restore"
              >
                恢复
              </Button>
            ) : (
              <Button
                variant="dangerOutline"
                className="mr-auto"
                icon={<Trash2 className="size-4" />}
                disabled={linked || saving}
                title={linked ? '对接了全品类价目表的项目在价目表里停用' : undefined}
                onClick={() => {
                  setDeleteError(null);
                  setConfirmDelete(true);
                }}
                data-testid="item-delete"
              >
                删除
              </Button>
            ))}
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={saving} onClick={save} data-testid="item-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {deleted && (
          <Notice tone="warning" title="这一项已删除" data-testid="item-deleted">
            已停用并从消费项目隐藏，前台开单、点单页不再有它。点下面的「恢复」放回消费项目（还是停用的）。
          </Notice>
        )}
        {fromCatalog && (
          <Notice tone="info" title="这一项由「全品类价目表」管" data-testid="item-from-catalog">
            名称、分类、价格、时长与适用宾客在 价目与套餐 → 全品类价目表 里改，改完切换生效就同步过来；这里只改力道、精油、说明、排序、停用这些。不要了在价目表里停用那一项，这里不能删。
          </Notice>
        )}
        {linked && !fromCatalog && (
          <Notice tone="info" title="价格由「全品类价目表」管" data-testid="item-price-linked">
            这一项对接了价目表：价格在 价目与套餐 → 全品类价目表 里改，切换生效就同步过来；名称、分类、时长等照常在这里改。要删除先在价目表里停用那一项或取消对接。
          </Notice>
        )}
        <fieldset disabled={fromCatalog} className="grid min-w-0 gap-4 disabled:opacity-60">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_150px_120px]">
            <Field label="名称" htmlFor="c-name">
              <Input id="c-name" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} data-autofocus />
            </Field>
            <Field label="分类" htmlFor="c-cat" hint="如 全身按摩 / 理疗系列">
              <Input id="c-cat" value={category} maxLength={16} onChange={(e) => setCategory(e.target.value)} />
            </Field>
            <Field label="编号" htmlFor="c-code" hint="选填，开单输编号带出">
              <Input
                id="c-code"
                value={code}
                maxLength={12}
                onChange={(e) => setCode(e.target.value.replace(/[^0-9A-Za-z-]/g, '').toUpperCase())}
                className="num"
                placeholder="如 A01"
                data-testid="item-code"
              />
            </Field>
          </div>
          <Field
            label="价格"
            hint={
              needsTechnician
                ? '需要技师的项目分专业、资深两档（技师等级同名）；只有一个价的填一档即可，旧的「标准」档有价的照旧'
                : '某一档不提供时留空；不带档位的旧请求按标准 → 专业 → 优选中第一个提供的计价'
            }
          >
            <fieldset disabled={linked} className="grid grid-cols-3 gap-2.5 disabled:opacity-60">
              {PRICE_TIERS.map((t) => (
                <label key={t} className="flex flex-col gap-1 text-[12px] font-semibold text-ink-3">
                  {tierLabels[t]}
                  <MoneyInput value={prices[t]} onChange={(e) => setPrices((p) => ({ ...p, [t]: e.target.value }))} aria-label={`${tierLabels[t]}价`} placeholder="不提供" />
                </label>
              ))}
            </fieldset>
          </Field>
          <div className="grid gap-4 sm:grid-cols-[140px_minmax(0,1fr)]">
            <Field label="时长（分钟）" htmlFor="c-duration" hint="选填">
              <Input id="c-duration" inputMode="numeric" value={duration} onChange={(e) => setDuration(e.target.value.replace(/[^\d]/g, ''))} className="num" />
            </Field>
            <Field label="适用宾客">
              <Segmented
                value={gender}
                onChange={setGender}
                options={[
                  { value: 'any', label: '不限' },
                  { value: 'male', label: '仅男宾' },
                  { value: 'female', label: '仅女宾' },
                ]}
              />
            </Field>
          </div>
        </fieldset>
        <Field
          label="需要技师"
          hint={careDefault ? '名称或分类含「护理」，默认需要技师（交给钟房派钟）；不需要的点「不需要」' : '技师功能开启后，挂这个项目要选技师与点钟 / 轮钟；也可以在后台「技师」里按分类勾选'}
        >
          <Segmented
            value={needsTechnician ? 'on' : 'off'}
            onChange={(v) => setTechnicianRequired(v === 'on')}
            ariaLabel="需要技师"
            options={[
              { value: 'off', label: '不需要' },
              { value: 'on', label: '需要技师' },
            ]}
          />
        </Field>
        {needsTechnician && (
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_160px]">
            <Field label="钟型" hint="正式表时长后面的括号；新增项目、加钟、泡池选项目时写「70 分钟 · 单钟」">
              <Segmented
                value={clockKind}
                onChange={setClockKind}
                ariaLabel="钟型"
                options={[{ value: 'none' as const, label: '不标' }, ...CLOCK_KINDS.map((k) => ({ value: k, label: CLOCK_KIND_LABELS[k] }))]}
              />
            </Field>
            <Field label="泡池准备（分钟）" htmlFor="c-prep" hint="空着按区域、门店默认">
              <Input id="c-prep" inputMode="numeric" value={prep} onChange={(e) => setPrep(e.target.value.replace(/[^\d]/g, ''))} className="num" placeholder="默认" data-testid="item-prep" />
            </Field>
          </div>
        )}
        {needsTechnician && (
          <Field label="能在哪些房间做" hint="店主 2026-12-15 起在「房间 → 项目与房间」里配（首选 / 能做 / 不能做，单个项目在那里单独设）">
            <p className="flex flex-wrap items-center gap-2 text-[13.5px]" data-testid="item-rooms-readonly">
              <span>{itemRoomsText(editing?.data ?? null)}</span>
              <Link to={`${ADMIN_SECTIONS.rooms.path}/items`} className="font-semibold text-pine hover:underline" data-testid="item-rooms-link">
                去「项目与房间」改
              </Link>
            </p>
          </Field>
        )}
        <Field label="项目属性" hint="只用于展示与筛选，不影响计价">
          <div className="space-y-2.5">
            <Segmented
              value={strength}
              onChange={setStrength}
              ariaLabel="力道"
              options={[{ value: 'none' as const, label: '力道不标注' }, ...STRENGTHS.map((v) => ({ value: v, label: STRENGTH_LABELS[v] }))]}
            />
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['精油', essentialOil, setEssentialOil],
                  ['热疗', heatTherapy, setHeatTherapy],
                  ['超人气', popular, setPopular],
                ] as const
              ).map(([label, on, set]) => (
                <button
                  key={label}
                  type="button"
                  role="switch"
                  aria-checked={on}
                  onClick={() => set(!on)}
                  className={cn('tap relative h-9 rounded-full border px-3.5 text-[13px] font-semibold', on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2')}
                >
                  {on ? '✓ ' : ''}
                  {label}
                </button>
              ))}
            </div>
          </div>
        </Field>
        <Field label="服务费" hint="开瓶费、赔偿费勾上：照价收，结账算服务费时不算它（手牌、团员、桌台结账都一样）">
          <button
            type="button"
            role="switch"
            aria-checked={noServiceFee}
            onClick={() => setNoServiceFee(!noServiceFee)}
            className={cn('tap relative h-9 rounded-full border px-3.5 text-[13px] font-semibold', noServiceFee ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2')}
          >
            {noServiceFee ? '✓ ' : ''}不收服务费
          </button>
        </Field>
        <Field label="说明" htmlFor="c-note" hint="选填，如「含采耳」">
          <Input id="c-note" value={note} maxLength={100} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <ActiveSortFields active={active} setActive={setActive} sort={sort} setSort={setSort} />
        {error && <Notice tone="error" title={error} />}
      </div>
      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`删除「${editing?.data?.name ?? ''}」？`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              不删了
            </Button>
            <Button variant="danger" icon={<Trash2 className="size-4" />} loading={removing} onClick={() => void setDeleted(true)} data-testid="item-delete-confirm">
              确认删除
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-ink-2">
          删除就是停用并从消费项目隐藏：前台开单、点单页、房态中心不再有它；以前的单据、报表照旧显示它的名称与价格。删错了在列表最底下「已删除的项目」里恢复。
        </p>
        {deleteError && <Notice tone="error" title={deleteError} className="mt-3" />}
      </Dialog>
    </Dialog>
  );
}
