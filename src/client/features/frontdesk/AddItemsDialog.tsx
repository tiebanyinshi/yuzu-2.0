import { useMemo, useState } from 'react';
import { ArrowLeft, HandHeart, Minus, Plus, Trash2 } from 'lucide-react';
import { categoryHotkeyMap, itemCategoryKey, itemCategoryTabs, matchesItemSearch, type PriceTier } from '@shared/catalog';
import { cupLines } from '@shared/drink-cups';
import { ZONE_LABELS, type VisitDetail } from '@shared/frontdesk';
import { parseYuan } from '@shared/money';
import { holdShort } from '@shared/desk-hold';
import { technicianText, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { api } from '../../lib/api';
import { useDeskHolds, useHoldsByKey } from '../../lib/deskHold';
import { useDeskAction } from '../../lib/deskPresence';
import { useCatalog } from '../../lib/queries';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { LoadFailed } from '../../components/LoadFailed';
import { ALL_CATEGORIES, CategoryTabs } from '../../components/CategoryTabs';
import { Money } from '../../components/Money';
import { QtyInput } from '../../components/QtyInput';
import { Button, Input, MoneyInput, Notice, Options, Select, Skeleton } from '../../components/ui';
import { CartLineName, cartKey, cartLines, ItemCard } from '../catalog/ItemCard';
import { ZoneChip } from './parts';
import { BackfillNotice, backfillBody, backfillSummary, useBackfill } from './backfill';
import { PendingPanel, useFrontdeskOp } from './pending';
import { useDiningMenu } from '../dining/queries';
import { DINING_OUTLET_LABELS } from '@shared/dining';
import { outletBlockedText } from '@shared/dining-v8115';
import { windowsText } from '@shared/dining-v8139';
import { useFrontdeskTechnicians } from './queries';
import { TechnicianPicker } from './TechnicianPicker';

const isVisitDetail = (r: unknown): r is VisitDetail => !!r && typeof r === 'object' && 'tag' in r && 'lines' in r;

/** 购物车的键：「项目:价格档」，选了技师时再加「:技师:点钟 / 轮钟」（同一项目不同技师分开计数） */
const lineKey = (itemId: number, tier: PriceTier, tech: { id: number; callType: CallType } | null) => (tech ? `${cartKey(itemId, tier)}:${tech.id}:${tech.callType}` : cartKey(itemId, tier));
const techOfKey = (key: string): { technicianId: number; callType: CallType } | null => {
  const [, , id, callType] = key.split(':');
  return id ? { technicianId: Number(id), callType: callType as CallType } : null;
};

/** 下单台、补单台的叫法与说明（店主 2026-12-20：两个入口写明出不出单，免得点错） */
export const ADD_ITEMS_MODES = {
  order: { title: '下单', badge: '出单', desc: '菜出厨房单、后厨现做；按摩进钟房等上钟。挂账不是收款。' },
  supplement: { title: '补单', badge: '不出单', desc: '客人已经吃完、做完才补挂：只记账，菜不出厨房单，选了技师的按摩记成已做完、不进钟房。挂账不是收款。' },
} as const;

/**
 * 收银台「补单台」（8.2.33，店主 2026-11-29，参照领浴收银台）：不弹窗，占账单区整块——左边本次的项目与已下单的项目，右边搜项目、分类、项目卡片；
 * 「返回」回到账单。点选项目（多档项目按档位点选）累加数量，确认后一次登记到手牌账单（只挂账，不收款）；需要技师的项目先选技师。
 * 店主 2026-12-20（取代 12-16 的「收银台一律只记账」）：收银台分两个入口——
 * · 补单（mode="supplement"）：请求带 noKitchen，餐饮的菜不出厨房单、不看余量与供应时段，选了技师的钟单记成已做完、不进钟房；没选技师的带 techNone，只记账。
 * · 下单（mode="order"，原「买角」的位置）：照常出单——菜进厨房（看余量、供应时段，水吧发取餐号），选了技师的钟单进钟房等上钟；
 *   没选技师的照后台「挂账必须选技师」：要求选的必须选，不要求的交给钟房「待派钟」。补录纸质单开着时不能下单（纸上的都已经做过，用补单）
 */
export function AddItemsDialog({
  open,
  visit,
  mode,
  onClose,
  onDone,
}: {
  open: boolean;
  visit: VisitDetail;
  /** 下单（出单）还是补单（不出单） */
  mode: 'order' | 'supplement';
  onClose: () => void;
  onDone: (v: VisitDetail) => void;
}) {
  const order = mode === 'order';
  const label = ADD_ITEMS_MODES[mode];
  const can = useCan();
  const session = useSession();
  const catalog = useCatalog();
  /** 键见 lineKey（项目:价格档，选了技师时再加技师与上钟方式），值为数量 */
  const [cart, setCart] = useState<Map<string, number>>(new Map());
  const [category, setCategory] = useState<string>(ALL_CATEGORIES);
  // 搜项目（重做第五批）：按名称或价目表编号，搜的时候不管分类；要在下面打开时清空的 useResetOnOpen 之前声明（它在渲染时就调用）
  const [search, setSearch] = useState('');
  /** 数量输得不对时的一句提示（输空了、超过上限） */
  const [qtyHint, setQtyHint] = useState<string | null>(null);
  // 8.2.4：临时项目可以选出品档口（选了的记在餐饮；下单照常出厨房单，补单只记账、不出）；stationId 为空的记在洗浴
  const [custom, setCustom] = useState<{ name: string; amount: string; stationId: number | null }[]>([]);
  const techs = useFrontdeskTechnicians(open);
  const backfill = useBackfill();
  const dining = useDiningMenu(open && session.dining);
  // 补单与补录纸质单的菜已经做过：不看今天的余量与供应时段（服务端也不扣沽清、不核对时段）；下单的菜照常看
  const served = !order || backfill.state.active;
  // 进厨房的菜的余量（8.0.8，B03）：厨房沽清设的今天还能卖几份（null 不限量，0 沽清）；余量不够时服务端照旧整单拒绝
  const remainingOf = useMemo(() => new Map(served ? [] : (dining.data?.dishes ?? []).map((d) => [d.id, d.remaining])), [dining.data, served]);
  // 8.1.39（R3）：到点停售的菜
  const offSaleOf = useMemo(() => new Map(served ? [] : (dining.data?.dishes ?? []).filter((d) => d.offSale).map((d) => [d.id, `${windowsText(d.saleWindows)} 供应`])), [dining.data, served]);
  // 进厨房的菜按出品口的下单权限（8.1.17 BW-3）：不能下单的出品口的菜标「不能在水吧下单」、不能点；服务端照样逐行核对
  const slotOf = useMemo(() => new Map((dining.data?.dishes ?? []).map((d) => [d.id, d])), [dining.data]);
  const techRules = techs.data?.rules;
  const techOn = !!techRules?.enabled;
  const [picking, setPicking] = useState<{ item: ServiceItem; tier: PriceTier } | null>(null);
  const [callType, setCallType] = useState<CallType>('rotation');
  // 同一位客人上一笔挂账结果待确认时，先处理那一笔，不能另起一笔（避免重复挂账）
  const op = useFrontdeskOp<VisitDetail>({
    type: 'bill_post',
    visitId: visit.id,
    staffName: session.staff.displayName,
    pick: (found) => ('visit' in found ? found.visit : null),
    keepsForm: open && (cart.size > 0 || custom.length > 0),
  });

  useResetOnOpen(open, () => {
    setCart(new Map());
    setCustom([]);
    setCategory(ALL_CATEGORIES);
    setSearch('');
    setPicking(null);
    op.clearError();
  });
  // 每次打开按规则的默认上钟方式
  const defaultCallType = techRules?.defaultCallType;
  useResetOnOpen(open, () => {
    if (defaultCallType) setCallType(defaultCallType);
  }, [defaultCallType]);

  const items = useMemo(() => (catalog.data?.items ?? []).filter((i) => i.active), [catalog.data]);
  const tabs = useMemo(() => itemCategoryTabs(items), [items]);
  // 12.08 第 3 批：分类的数字快捷键（后台「价目与套餐」里设，没设的按先后 1–9）
  const hotkeys = useMemo(() => categoryHotkeyMap(tabs, catalog.data?.categoryKeys), [tabs, catalog.data?.categoryKeys]);
  const shown = search.trim() ? items.filter((i) => matchesItemSearch(i, search)) : category === ALL_CATEGORIES ? items : items.filter((i) => itemCategoryKey(i) === category);

  useDeskAction(open && (cart.size > 0 || custom.length > 0) ? 'add' : null, { visitIds: [visit.id] }); // 别处看得到「正在加单」（防并发 BK12）
  const locked = op.locked;
  const touch = op.clearError;
  const add = (key: string, delta: number) => {
    if (locked) return;
    touch();
    setQtyHint(null);
    setCart((m) => {
      const next = new Map(m);
      // 限量的菜（下单）：同一道菜（不分价格档）一共不超过余量
      const left = remainingOf.get(Number(key.split(':')[0]));
      if (delta > 0 && left != null) {
        const itemId = key.split(':')[0];
        const inCart = [...next].filter(([k]) => k.split(':')[0] === itemId).reduce((n, [, q]) => n + q, 0);
        if (inCart + delta > left) return m;
      }
      const q = Math.min(99, Math.max(0, (next.get(key) ?? 0) + delta));
      if (q === 0) next.delete(key);
      else next.set(key, q);
      return next;
    });
  };

  /** 这一行最多能填几份：99，限量的菜（下单）再减去同一道菜别的行已经点的（与点加号同一条规矩） */
  const maxOf = (key: string) => {
    const itemId = key.split(':')[0];
    const left = remainingOf.get(Number(itemId));
    if (left == null) return 99;
    const others = [...cart].filter(([k]) => k !== key && k.split(':')[0] === itemId).reduce((n, [, q]) => n + q, 0);
    return Math.max(1, Math.min(99, left - others));
  };
  /** 直接输数量（需求 1）：与点加减是同一个数 */
  const setQty = (key: string, qty: number) => {
    if (locked) return;
    touch();
    setCart((m) => new Map(m).set(key, Math.max(1, Math.min(maxOf(key), qty))));
  };

  const techById = useMemo(() => new Map((techs.data?.technicians ?? []).map((t) => [t.id, t])), [techs.data]);
  const lines = cartLines(cart, items).map((l) => {
    const tech = techOfKey(l.key);
    const t = tech ? techById.get(tech.technicianId) : undefined;
    return {
      ...l,
      quantity: l.qty,
      technicianId: tech?.technicianId,
      callType: tech?.callType,
      techLabel: tech ? (t ? technicianText({ ...t, callType: tech.callType }) : '这位技师已不能选，请移除后重选') : null,
    };
  });
  // 技师先占住（防并发 BK25）：点名选进单里的替自己占着；别处也在安排他的写在名字下面，不拦
  const techBy = useHoldsByKey('tech', () => techs.refetch(), order && open);
  const techHeld = useMemo(() => new Map(order ? [...techBy].map(([k, hs]) => [k, holdShort(hs)] as const) : []), [techBy, order]);
  const namedTechs = order && open ? [...new Set(lines.flatMap((l) => (l.technicianId && l.callType !== 'rotation' ? [String(l.technicianId)] : [])))].sort() : [];
  useDeskHolds(
    namedTechs.map((k) => ({ kind: 'tech' as const, act: 'assign' as const, keys: [k], party: null, seats: null })),
    () => undefined,
  );
  /** 项目卡片上的数量：同一项目同一档不分技师合计 */
  const cardCart = useMemo(() => {
    const m = new Map<string, number>();
    for (const [k, q] of cart) {
      const base = k.split(':').slice(0, 2).join(':');
      m.set(base, (m.get(base) ?? 0) + q);
    }
    return m;
  }, [cart]);
  /** 每个项目在购物车里一共几份（不分价格档、技师），限量的菜对照余量 */
  const cartQtyOf = useMemo(() => {
    const m = new Map<number, number>();
    for (const [k, q] of cart) m.set(Number(k.split(':')[0]), (m.get(Number(k.split(':')[0])) ?? 0) + q);
    return m;
  }, [cart]);
  const needsTech = (i: ServiceItem) => techOn && i.technicianRequired;
  /** 只限某一性别的项目（如私汤木桶浴仅女宾）：这位客人不能用时不可选；技师名单还没加载时需要技师的项目先不能点 */
  const unavailableFor = (i: ServiceItem) =>
    i.gender && i.gender !== visit.zone
      ? `仅限${ZONE_LABELS[i.gender].title}`
      : (outletBlockedText(slotOf.get(i.id), can) ??
        offSaleOf.get(i.id) ??
        (remainingOf.get(i.id) === 0 ? '已沽清' : i.technicianRequired && techs.isPending ? '正在加载技师…' : i.technicianRequired && !techs.data ? '技师名单没有加载出来' : null));
  // 1206-01（店主 2026-12-06）：补单是客人准备买单时补的单，要技师的项目没选技师的只记账、不进钟房「待派钟」——
  // 请求里带 techNone，服务端把这几行记成「只记账、不派钟」。下单不带：没选技师的交给钟房派钟
  const techNone = !order && techOn && lines.some((l) => l.item.technicianRequired && !l.technicianId);
  // 每一行去哪儿（店主 2026-12-20「钟房和餐饮逻辑要保持一致」）：下单两边都出单——菜进出品口现做、按摩进钟房等上钟；
  // 补单两边都不出——菜记成已上、按摩记成已做完。不进钟房也不进出品口的（洗浴、零售）不标
  const lineDestination = (l: (typeof lines)[number]): string | null => {
    if (needsTech(l.item)) {
      if (!l.technicianId) return order ? '没选技师 · 交给钟房派钟' : '没选技师 · 只记账，不记钟';
      return order ? '进钟房 · 等上钟' : '记成已做完 · 不进钟房';
    }
    const outlet = slotOf.get(l.item.id)?.outlet;
    if (!outlet) return null;
    return order ? `出单 · ${DINING_OUTLET_LABELS[outlet]}现做` : '记成已上 · 不出单';
  };
  const staleTech = lines.some((l) => l.technicianId && !techById.has(l.technicianId));
  const customParsed = custom.map((c) => ({ name: c.name.trim(), amount: parseYuan(c.amount), stationId: c.stationId }));
  // 能选的档口：菜单上有菜的、在用的档口（8.2.4）
  const stations = [...new Map((dining.data?.dishes ?? []).map((d) => [d.stationId, d.stationName])).entries()];
  const customValid = customParsed.every((c) => c.name && c.amount && c.amount > 0);
  const total = lines.reduce((s, l) => s + l.amount, 0) + customParsed.reduce((s, c) => s + (c.amount ?? 0), 0);
  const ready = (lines.length > 0 || custom.length > 0) && customValid && total > 0 && !staleTech;

  // 补录纸质单开着时不能下单：纸上的都已经做过，出单会让后厨、钟房再做一遍（用补单）
  const orderBackfill = order && backfill.state.active;
  const backfillBlocked = (backfill.state.active && !backfill.request) || orderBackfill;
  const submit = async () => {
    if (backfillBlocked) return;
    const result = await op.submit((key) => ({
      url: `/api/frontdesk/visits/${visit.id}/charges`,
      body: {
        clientKey: key,
        // 水吧的饮品一杯一行（和点单页一样）：并成一行的，团队套餐、水吧赠饮只抵得了一杯
        lines: cupLines(
          lines.map((l) => ({ itemId: l.item.id, quantity: l.quantity, tier: l.tier, technicianId: l.technicianId, callType: l.callType })),
          (l) => slotOf.get(l.itemId)?.outlet === 'water',
        ),
        customLines: customParsed.map((c) => ({ name: c.name, amount: c.amount, ...(c.stationId ? { stationId: c.stationId } : {}) })),
        expectedTotal: total,
        ...(order ? {} : { noKitchen: true }),
        ...(techNone ? { techNone: true } : {}),
        ...backfillBody(backfill),
      },
      tagCodes: [visit.tag.code],
      summary:
        `${label.title}：` + [...lines.map((l) => `${l.name} ×${l.quantity}${l.techLabel ? `（${l.techLabel}）` : ''}`), ...customParsed.map((c) => c.name)].join('、') + backfillSummary(backfill),
      amount: total,
    }));
    if (result) onDone(result);
  };
  const busy = op.busy;

  const footer = (
    <>
      <span className="mr-auto self-center text-[13px] text-ink-3">
        本次 <b className="num text-ink">{lines.reduce((s, l) => s + l.quantity, 0) + custom.length}</b> 项，合计 <Money cents={total} className="text-[17px] font-bold text-ink" />
      </span>
      <Button variant="ghost" onClick={onClose} disabled={busy}>
        返回账单
      </Button>
      <Button variant="primary" size="lg" disabled={!ready || op.locked || backfillBlocked} loading={busy} onClick={submit} data-testid="add-items-submit">
        {order ? `下单 · 出单并挂到 ${visit.tag.code}` : `补单 · 挂到 ${visit.tag.code}（不出单）`}
      </Button>
    </>
  );
  /** 已下单的项目（左栏下面，灰着；8.2.33） */
  const ordered = visit.lines.filter((l) => l.status === 'active');
  const body = (
    <>
      <PendingPanel
        op={op}
        onResolved={(r) => {
          // 待确认的那笔可能是钟房派钟、加钟或点单页下单发出的：按原内容重新提交时返回的不是账单，重新取一次
          if (isVisitDetail(r)) onDone(r);
          else void api.get<VisitDetail>(`/api/frontdesk/visits/${visit.id}`).then(onDone, () => onClose());
        }}
      />
      <BackfillNotice action="挂账" />
      {orderBackfill && <Notice tone="warning" title="补录纸质单开着：纸上的都已经做过，请用「补单」挂（下单会让后厨、钟房再做一遍）" className="mt-4" data-testid="order-backfill-blocked" />}
      <div className={cn('grid gap-5 @min-[400px]:grid-cols-[200px_minmax(0,1fr)] @min-[400px]:gap-3 @2xl:grid-cols-[300px_minmax(0,1fr)] @2xl:gap-5', backfill.state.active && 'mt-4')}>
        <div className="@container min-w-0">
          {picking ? (
            <TechnicianPicker
              mode={mode}
              held={techHeld}
              item={picking.item}
              tier={picking.tier}
              data={techs.data}
              loading={techs.isPending}
              callType={callType}
              onCallType={setCallType}
              onPick={(pick) => {
                add(lineKey(picking.item.id, pick?.tier ?? picking.tier, pick ? { id: pick.tech.id, callType } : null), 1);
                setPicking(null);
              }}
              onCancel={() => setPicking(null)}
            />
          ) : (
            <>
              <Input className="mb-2" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜项目名称或编号" aria-label="搜项目" data-testid="add-items-search" />
              {!search.trim() && <CategoryTabs tabs={tabs} value={category} onChange={setCategory} total={items.length} testId="add-items-categories" hotkeys={hotkeys} bareDigits={false} />}
              {catalog.isPending ? (
                <Skeleton className="h-40" />
              ) : catalog.isError && !catalog.data ? (
                // 项目没取回来：不是「还没有项目」，给重试；已经点的、填的都不动（需求 4）
                <LoadFailed title="项目列表加载失败，请检查网络" onRetry={() => void catalog.refetch()} retrying={catalog.isFetching} testId="add-items-catalog-error">
                  项目没有取回来，不是没有项目。点「重试」再取一次。
                </LoadFailed>
              ) : shown.length === 0 ? (
                <p className="rounded-lg border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-ink-3">还没有可挂账的项目，请店主在「管理 → 套餐与项目」中添加</p>
              ) : (
                <div className="grid grid-cols-2 gap-2 @md:grid-cols-3">
                  {shown.map((i) => (
                    <ItemCard
                      key={i.id}
                      item={i}
                      cart={cardCart}
                      disabled={locked}
                      unavailable={unavailableFor(i)}
                      hint={
                        needsTech(i)
                          ? techRules?.tierByGrade && i.prices.length > 1
                            ? '选技师 · 按技师等级取价'
                            : '选技师'
                          : remainingOf.get(i.id)
                            ? `剩 ${remainingOf.get(i.id)} 份${(cartQtyOf.get(i.id) ?? 0) >= (remainingOf.get(i.id) ?? 0) ? ' · 点满了' : ''}`
                            : null
                      }
                      onAdd={(tier) => {
                        if (!needsTech(i)) return add(cartKey(i.id, tier), 1);
                        if (locked) return;
                        touch();
                        setPicking({ item: i, tier });
                      }}
                    />
                  ))}
                </div>
              )}
            </>
          )}
          {can('consume.customAmount') && !picking && (
            <div className="mt-4">
              {custom.map((c, i) => (
                <div key={i} className="mb-2 flex flex-wrap items-center gap-2 @md:flex-nowrap">
                  <Input
                    fullWidth={false}
                    className="h-10 min-w-0 flex-1 basis-full @md:basis-0"
                    placeholder="项目名称"
                    value={c.name}
                    maxLength={32}
                    disabled={locked}
                    onChange={(e) => {
                      touch();
                      setCustom((list) => list.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)));
                    }}
                    aria-label="手动项目名称"
                  />
                  <div className="w-24 @md:w-32">
                    <MoneyInput
                      value={c.amount}
                      disabled={locked}
                      onChange={(e) => {
                        touch();
                        setCustom((list) => list.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)));
                      }}
                      placeholder="0.00"
                      aria-label="手动项目金额"
                      className="h-10"
                    />
                  </div>
                  {stations.length > 0 && (
                    <Select
                      fullWidth={false}
                      className="h-10 w-28 text-[13px]"
                      value={c.stationId ?? ''}
                      disabled={locked}
                      onChange={(e) => {
                        touch();
                        const stationId = Number(e.target.value) || null;
                        setCustom((list) => list.map((x, j) => (j === i ? { ...x, stationId } : x)));
                      }}
                      aria-label="临时项目的出品档口"
                      data-testid="custom-station"
                    >
                      <option value="">不记档口</option>
                      <Options of={stations} value={([id]) => id} label={([, name]) => name} />
                    </Select>
                  )}
                  <button
                    type="button"
                    aria-label="移除"
                    onClick={() => setCustom((list) => list.filter((_, j) => j !== i))}
                    className="tap relative flex size-10 items-center justify-center rounded-md text-ink-3 hover:bg-clay-soft hover:text-clay"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </div>
              ))}
              {custom.length < 5 && (
                <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setCustom((list) => [...list, { name: '', amount: '', stationId: null }])}>
                  手动输入项目与金额
                </Button>
              )}
            </div>
          )}
        </div>

        <aside className="rounded-lg border border-line bg-paper/70 p-3 @min-[400px]:order-first @min-[400px]:self-start" aria-label="本次挂账">
          <p className="text-[12.5px] font-bold text-ink-2">本次{label.title}</p>
          {lines.length === 0 && custom.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-ink-3">点项目就加到这里</p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {lines.map((l) => (
                <li key={l.key} className="flex flex-wrap items-center gap-x-2 gap-y-1 @2xl:flex-nowrap">
                  <span className="min-w-0 flex-1 basis-full @2xl:basis-0">
                    <CartLineName line={l} className="block text-[13px]" />
                    {l.techLabel && (
                      <span className={cn('flex items-center gap-1 text-[12px] font-semibold', l.technicianId && techById.has(l.technicianId) ? 'text-pine' : 'text-clay')}>
                        <HandHeart className="size-3" />
                        {l.techLabel}
                      </span>
                    )}
                    {l.technicianId && techHeld.has(String(l.technicianId)) && (
                      <span className="block text-[12px] font-semibold text-yuzu-deep" data-testid={`add-items-held-${l.item.id}`}>
                        {techHeld.get(String(l.technicianId))}：下单前先跟他对一下
                      </span>
                    )}
                    {lineDestination(l) && (
                      <span className="block text-[12px] font-semibold text-ink-3" data-testid={`add-items-dest-${l.item.id}`}>
                        {lineDestination(l)}
                      </span>
                    )}
                  </span>
                  <span className="flex items-center rounded-md border border-line bg-card">
                    <button type="button" aria-label={`减少 ${l.name}`} onClick={() => add(l.key, -1)} className="tap relative flex size-7 items-center justify-center text-ink-2 hover:text-ink">
                      <Minus className="size-3.5" />
                    </button>
                    <QtyInput
                      value={l.quantity}
                      max={99}
                      onChange={(n) => setQty(l.key, n)}
                      onHint={setQtyHint}
                      label={`${l.name} 的数量`}
                      disabled={locked}
                      className="h-7 w-8 text-[13px]"
                      testId={`add-items-qty-${l.item.id}`}
                    />
                    <button type="button" aria-label={`增加 ${l.name}`} onClick={() => add(l.key, 1)} className="tap relative flex size-7 items-center justify-center text-ink-2 hover:text-ink">
                      <Plus className="size-3.5" />
                    </button>
                  </span>
                  <Money cents={l.amount} className="ml-auto w-[72px] justify-end text-right text-[13px] font-semibold" />
                </li>
              ))}
              {customParsed.map((c, i) => (
                <li key={`c${i}`} className="flex items-center gap-2 text-[13px]">
                  <span className="min-w-0 flex-1 truncate font-semibold">
                    {c.name || '（未填名称）'}
                    {c.stationId && <span className="ml-1 text-[12px] font-normal text-ink-3">→ {stations.find(([id]) => id === c.stationId)?.[1] ?? '档口'}</span>}
                  </span>
                  {c.amount ? <Money cents={c.amount} className="font-semibold" /> : <span className="text-clay">金额未填</span>}
                </li>
              ))}
            </ul>
          )}
          {qtyHint && lines.length > 0 && (
            <p className="mt-2 text-[12.5px] font-semibold text-clay" role="status" data-testid="add-items-qty-hint">
              {qtyHint}
            </p>
          )}
          {ordered.length > 0 && (
            <div className="mt-4 border-t border-dashed border-line-strong pt-2" data-testid="supplement-ordered">
              <p className="text-[12px] font-semibold text-ink-4">以下是已下单项目</p>
              <ul className="mt-1 space-y-1 text-[13px] text-ink-4">
                {ordered.map((l) => (
                  <li key={l.id} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{l.name}</span>
                    <span className="num">×{l.quantity}</span>
                    <Money cents={l.amount} className="w-[64px] justify-end text-right" />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
      {techs.isError && (
        <Notice
          tone="warning"
          title="技师名单没有加载出来，需要技师的项目暂时不能挂"
          className="mt-4"
          action={
            <Button size="sm" variant="secondary" onClick={() => void techs.refetch()}>
              重新加载
            </Button>
          }
        />
      )}
      {techNone && <Notice tone="info" title="有要技师的项目没选技师：只记账，不给技师记钟（要记钟、算提成就点那一项选技师，记成已做完）" className="mt-4" data-testid="tech-none-notice" />}
      {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} className="mt-4" />}
    </>
  );

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={`${label.title}台 · ${visit.tag.code}`} data-testid={order ? 'cashier-order-desk' : 'supplement-desk'} data-add-desk={mode}>
      {/* 两个入口一眼分得开（店主 2026-12-20「入口清晰一点 不要让人误操作」）：下单顶上一条黄边、徽标「出单」，补单蓝边、徽标「不出单」 */}
      <header
        className={cn(
          'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t-4 border-b border-b-line px-5 py-3',
          order ? 'border-t-yuzu-deep bg-yuzu-tint/50' : 'border-t-lake bg-lake-soft/40',
        )}
      >
        <Button variant="ghost" size="sm" icon={<ArrowLeft className="size-4" />} onClick={onClose} disabled={busy} data-testid="supplement-back">
          返回
        </Button>
        <h2 className="flex items-center gap-2 text-[16px] font-bold text-ink">
          {label.title}台 · <span className="num">{visit.tag.code}</span> <ZoneChip zone={visit.zone} size="md" />
          <span
            className={cn('rounded-full px-2 py-0.5 text-[12.5px] font-bold', order ? 'border border-yuzu-deep/40 bg-yuzu-soft text-yuzu-deep' : 'border border-lake/40 bg-card text-lake')}
            data-testid="add-items-mode-badge"
          >
            {label.badge}
          </span>
        </h2>
        <p className="text-[12.5px] text-ink-2">点项目累加数量，确认后挂到这张手牌。{label.desc}</p>
      </header>
      {/* 分几栏看这一块自己有多宽（容器查询），不看整个窗口：嵌在收银台中栏里，1280 宽的电脑、小米平板、iPad 上只有四五百像素，按窗口分栏时项目格子只剩 50 像素、看不见名字（试营业前排查，2026-12-31） */}
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="@container">{body}</div>
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-line bg-card px-5 py-3">{footer}</footer>
    </section>
  );
}
