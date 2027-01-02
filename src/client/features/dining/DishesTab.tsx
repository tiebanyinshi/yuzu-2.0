// 菜品管理（8.1.15，店主 2026-11-19《浴族系统需求汇总》餐饮第 4 条，docs/DISHES_V8115.md）：
// 一张表看全部菜品——名称、分类、出品口与小类、档口、价格、上架 / 下架、今天的沽清、图片；能搜、能按出品口与状态筛。
// 新增 / 编辑（DishEditor）、上下架（一点就生效）、改价（DishPriceDialog，单独一项权限、留改价记录）、Excel 导出。
// 菜品 SKU 表（店主 2026-12-14 SM7）起菜只在这里导出、上传《菜品SKU》表（DishSheetDialog）；全品类价目表的零点菜品第 3 批 3c 删了（SM39）。
// 维护权限按出品口分三项：没有某个出品口权限的看得到、改不了（按钮是灰的，写明原因；服务端照样逐项核对）。
// 宽屏（平板、收银机）是一张表，窄屏（手持点单机）一道菜一张卡片，都不用横向滚动。
// 8.1.17（BW10，docs/DISHES_V8117.md 第 6 节）：勾几道批量上架 / 下架（排序、批量改档口餐段分区、同名菜合并在菜品 SKU 表第 3 批删掉：
// 菜的先后就是表里行的先后，档口、餐段、位置改表里那一格再上传，SM15、SM12）；
// 「删除」在编辑弹窗里（下架并从这张表拿掉，以前的订单不受影响）。
// 菜品理顺第 1 批「列表干净」（店主 2026-12-13，docs/DISH_UNIFY.md 第 3 节，LS6、LS13）：删掉的菜不再列、不计数，没有「显示已删除」的勾，
// 要恢复的在最底下「已删除的菜（N）」另开窗口；状态默认只看上架的，下架的在「下架」里看（这一页里刚上下架的那道留在原处，CY6）；
// 能管价目的人（店主、店总）顶上有「要清理的菜（N）」（DishCleanupDialog）。
// 8.1.16（Codex 审查 d12390f 的 P1）：上下架、改价、新增 / 编辑、导入没收到结果的进「结果待确认」（dishPendingStore.ts）：
// 记在本机、列在菜品表上方，这道菜上同类的操作先不能再做，只能查回、按原内容重新提交或确认作废。

import { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Ban,
  CircleCheck,
  CircleOff,
  CupSoda,
  Download,
  FileUp,
  History,
  Hourglass,
  ImageOff,
  Images,
  ListChecks,
  Lock,
  PencilLine,
  Plus,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { DINING_OUTLET_KEYS, DINING_OUTLET_LABELS, type DiningOutlet } from '@shared/dining';
import {
  DISH_OUTLET_PERMISSIONS,
  DISH_PRICE_PERMISSION,
  DISH_STATUS_LABELS,
  dishDraftHowTo,
  dishDraftText,
  filterDishes,
  fixedMethodBadges,
  inDishPlace,
  pricesText,
  remainingText,
  type DishPlace,
  type DishRow,
  type DishSaveResult,
  type DishStatusFilter,
} from '@shared/dishes';
import { DISH_SHEET_ROOMS } from '@shared/dish-sheet';
import { isEntBarStaff } from '@shared/store-sections';
import { errorMessage, UncertainError } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn, downloadUrl, uuid } from '../../lib/utils';
import { DISH_MANAGE_PATH, readDishManageParams } from '../../components/DishManageLink';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Dialog, DialogActions } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Input, Notice, Options, Segmented, Select, Skeleton } from '../../components/ui';
import { StatusChip } from './DishChips';
import { DishEditor } from './DishEditor';
import { isWaterDrink, WaterDrinkEditor } from './WaterDrinkEditor';
import { DishMediaMovedNotice } from './DishMediaMovedNotice';
import { DishOnePriceNotice } from './DishOnePriceNotice';
import { DishPendingNotice } from './DishPendingNotice';
import { DishPriceDialog, PriceHistoryDialog } from './DishPriceDialog';
import { sendDishOp, stateBlockerOf, useDishPending } from './dishPendingStore';
import { useDishCosts, useDishes, useRefreshDishes } from './dishQueries';
import { needsRecipe } from './DishCost';
import { DishSheetDialog } from './DishSheetDialog';
import { DeletedDishesDialog, DishCleanupDialog, useDishCleanup } from './DishCleanupDialog';
import { OutletFilter } from './slots';
import { useStableOrder } from './stableOrder';

const NO_DISHES: DishRow[] = [];
const ANYWHERE: DishPlace = { station: null, zone: null };
const STATUS_OPTIONS = (['on', 'off', 'soldout', 'all'] as const).map((value) => ({ value, label: DISH_STATUS_LABELS[value] }));

/** 菜品图文在 Design 里（店主 2026-12-14 MU3）：「图文」跳过去、打开这道菜 */
const DISH_MEDIA_PAGE = '/admin/emenu/dishes';

/** 只看缺的（菜品理顺第 3c 批）：补齐了再排上平板 */
const LACK_KEYS = ['image', 'nameEn', 'tablet'] as const;
type Lack = (typeof LACK_KEYS)[number];
const LACKS: Record<Lack, { label: string; test: (d: DishRow) => boolean }> = {
  image: { label: '没有图的', test: (d) => d.imageId === null },
  nameEn: { label: '没有英文名的', test: (d) => !d.nameEn?.trim() },
  tablet: { label: '没上平板的', test: (d) => d.emenuDish === null },
};

/** 行里的按钮：手指点得到（高 44 像素） */
const ROW_BUTTON = 'min-h-11';

export function DishesTab() {
  const can = useCan();
  const navigate = useNavigate();
  const session = useSession();
  const entBarOnly = isEntBarStaff(session.staff) && !can(DISH_OUTLET_PERMISSIONS.restaurant);
  const toast = useToast();
  const refresh = useRefreshDishes();
  const board = useDishes();
  // 别处「去菜品管理改」跳来的（第 3.1 节）：按 q、档口、出餐位置筛好，打开 dish 那一道，顶上「← 回到 ‹从哪来›」
  const here = useLocation();
  const jump = useMemo(() => readDishManageParams(here.search), [here.search]);
  const [q, setQ] = useState(() => jump.q);
  /** 跳来时按哪个档口、哪个出餐位置筛的（没有为空；页面上写一个标签，点一下看全部） */
  const [at, setAt] = useState<DishPlace>(ANYWHERE);
  /** 已经照着办过的是哪一次跳转（location.key） */
  const [jumped, setJumped] = useState<string | null>(null);
  const [outlet, setOutlet] = useState<DiningOutlet | null>(() => {
    if (jump.dish !== null || jump.station !== null || jump.zone !== null || jump.q) return null;
    if (entBarOnly) {
      if (can(DISH_OUTLET_PERMISSIONS.water)) return 'water';
      if (can(DISH_OUTLET_PERMISSIONS.fruit)) return 'fruit';
    }
    return null;
  });
  // 列表只列在用的（LS13）：默认只看上架的
  const [status, setStatus] = useState<DishStatusFilter>('on');
  /** 这一页里刚上下架的几道：换了状态也留在原处（CY6），换筛选以后才按新状态归位 */
  const [stay, setStay] = useState<Set<number>>(() => new Set());
  const keep = (ids: number[]) => setStay((cur) => new Set([...cur, ...ids]));
  const pickStatus = (v: DishStatusFilter) => {
    setStatus(v);
    setStay(new Set());
  };
  const [deletedOpen, setDeletedOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  /** 编辑哪一道（'new' 为新增；'new-water' 为新增水吧饮品）。水吧的饮品（不是套餐的）打开水吧饮品弹窗（店主 2026-12-15） */
  const [editing, setEditing] = useState<DishRow | 'new' | 'new-water' | null>(null);
  const waterTarget = editing === 'new-water' ? 'new' : editing && editing !== 'new' && isWaterDrink(editing) ? editing : null;
  const dishTarget = editing === 'new' ? 'new' : editing && editing !== 'new-water' && !isWaterDrink(editing) ? editing : null;
  // 菜品 SKU 表（店主 2026-12-14）：上传、退回上一份
  const [sheetOpen, setSheetOpen] = useState(false);
  const [pricing, setPricing] = useState<DishRow | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  /** 8.1.17（BW10）：勾选的几道（批量上下架）、排序弹窗 */
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  /** 多选（店主 2026-12-11，CY5）：顶栏点「多选」才出勾选框与批量上下架；批量做完留在多选里 */
  const [multi, setMulti] = useState(false);
  const [bulkBusy, setBulkBusy] = useState<'on' | 'off' | null>(null);
  const [deleting, setDeleting] = useState<DishRow | null>(null);
  const pending = useDishPending();
  /** 8.1.41：成本卡与毛利；「只看没有成本卡的」 */
  const costs = useDishCosts();
  const [noRecipeOnly, setNoRecipeOnly] = useState(false);
  /** 菜单配置第 1 批（MC18）：逐道菜改档口的卡去掉以后，在这里筛出档口停用了的菜（下单进不了能用的厨房屏） */
  const [stationOffOnly, setStationOffOnly] = useState(false);
  /** 菜品理顺第 3c 批：批量改档口、售卖餐段、能点的分区；只看缺图文、没上平板的 */
  const [lack, setLack] = useState<Lack | ''>('');

  const mine = DINING_OUTLET_KEYS.filter((o) => can(DISH_OUTLET_PERMISSIONS[o]));
  const canPrice = can(DISH_PRICE_PERMISSION);
  // 要清理的菜（LS12）：只给能管价目的人（店主、店总），与服务端同一项权限
  const canCleanup = can('catalog.manage');
  const cleanupCount = useDishCleanup(canCleanup).data?.rows.length ?? 0;
  const canEdit = (d: DishRow) => mine.includes(d.outlet);
  // 平板图文（店主 2026-12-14 MU3）：搬到 Design → 电子菜单 → 菜品图文，「图文」跳过去、打开这道菜；要有「维护电子菜单」
  const canMedia = can('emenu.manage');
  const mediaable = (_d: DishRow) => canMedia;
  // 上下架以后这一道留在原处、页面不跳（CY6）：这一页开着时按第一次取到的先后排，上传菜品表以后重排（表里行的先后）
  const { rows: rawEverything, rebase } = useStableOrder(board.data?.dishes ?? NO_DISHES, !!board.data);
  const everything = useMemo(() => (entBarOnly ? rawEverything.filter((d) => d.outlet === 'water' || d.outlet === 'fruit') : rawEverything), [entBarOnly, rawEverything]);
  // 删除了的不算在表里，也不列（LS6）：要恢复的在最底下「已删除的菜」里
  const all = useMemo(() => everything.filter((d) => !d.deleted), [everything]);
  const deletedRows = useMemo(() => everything.filter((d) => d.deleted), [everything]);
  const costOf = useMemo(() => new Map((costs.data?.rows ?? []).map((r) => [r.itemId, r])), [costs.data]);
  const noRecipeCount = costs.data ? all.filter((d) => needsRecipe(d, costOf.get(d.id))).length : 0;
  const stationOffCount = all.filter((d) => !d.stationActive).length;
  const shown = useMemo(() => {
    const list = filterDishes(everything, { q, outlet, status: 'all' })
      .filter((d) => status === 'all' || stay.has(d.id) || filterDishes([d], { q: '', outlet: null, status }).length > 0)
      .filter((d) => !stationOffOnly || !d.stationActive)
      .filter((d) => !lack || LACKS[lack].test(d))
      .filter((d) => inDishPlace(d, at));
    return noRecipeOnly ? list.filter((d) => needsRecipe(d, costOf.get(d.id))) : list;
  }, [everything, q, outlet, status, stay, noRecipeOnly, stationOffOnly, lack, costOf, at]);
  const counts: Partial<Record<DiningOutlet | 'all', number>> = { all: all.length };
  for (const d of all) counts[d.outlet] = (counts[d.outlet] ?? 0) + 1;
  // 只勾得上能维护、没删除、还在表里的
  const picked = shown.filter((d) => selected.has(d.id) && canEdit(d) && !d.deleted);
  // 全选 = 现在列着的（照搜索、筛选）里能维护、没删除的
  const selectable = shown.filter((d) => canEdit(d) && !d.deleted);
  const allPicked = selectable.length > 0 && picked.length === selectable.length;
  const exitMulti = () => {
    setMulti(false);
    setSelected(new Set());
  };
  const toggleSelect = (id: number, on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  /**
   * 批量上下架：带着每一道在页面上看到的版本（有一道被别人先改过、或晚到的旧请求，整批被拒绝）；没收到结果的进「结果待确认」，
   * 这几道菜在有结论之前不能再上下架、删除、恢复（docs/DISHES_V8117.md 第 6 节）
   */
  const bulk = async (active: boolean) => {
    const verb = active ? '上架' : '下架';
    const blocked = picked.filter((d) => stateBlockerOf(pending, d.id));
    if (blocked.length) {
      toast({ tone: 'error', title: `批量${verb}先等一等`, body: `${blocked.map((d) => `「${d.name}」`).join('')}上一笔上下架、删除或恢复结果待确认：先在菜品表上方处理。` });
      return;
    }
    const key = uuid();
    keep(picked.map((d) => d.id));
    setBulkBusy(active ? 'on' : 'off');
    try {
      const r = await sendDishOp<{ changed: number }>({
        key,
        type: 'bulk_active',
        itemId: null,
        itemIds: picked.map((d) => d.id),
        method: 'post',
        url: '/api/dining/dishes/active-bulk',
        body: { clientKey: key, ids: picked.map((d) => d.id), revs: picked.map((d) => d.rev), active },
        summary: `批量${verb} ${picked.length} 道：${picked.map((d) => d.name).join('、')}`.slice(0, 120),
        staffName: session.staff.displayName,
      });
      toast({
        tone: 'success',
        title: `已批量${verb} ${r.changed} 道`,
        body: r.changed < picked.length ? `另外 ${picked.length - r.changed} 道本来就是${verb}的。` : undefined,
      });
      setSelected(new Set());
    } catch (e) {
      toast(
        e instanceof UncertainError
          ? { tone: 'info', title: `批量${verb}的结果待确认`, body: '已记在本机：在菜品表上方查回、按原内容重新提交或确认作废；有结论之前这几道菜不能再上下架。' }
          : { tone: 'error', title: `批量${verb}没成功`, body: errorMessage(e) },
      );
    } finally {
      setBulkBusy(null);
      refresh();
    }
  };

  /** 删除、恢复（8.1.17）共用：带页面看到的版本；没收到结果的进「结果待确认」，有结论之前这道菜不能再上下架、删除、恢复 */
  const sendDeleted = async (d: DishRow, deleted: boolean) => {
    if (stateBlockerOf(pending, d.id)) {
      toast({ tone: 'error', title: `「${d.name}」先等一等`, body: '上一笔上下架、删除或恢复结果待确认：先在菜品表上方处理。' });
      return;
    }
    const verb = deleted ? '删除' : '恢复';
    const key = uuid();
    setBusy(d.id);
    try {
      await sendDishOp<DishSaveResult>({
        key,
        type: deleted ? 'delete' : 'restore',
        itemId: d.id,
        method: 'post',
        url: `/api/dining/dishes/${d.id}/${deleted ? 'delete' : 'restore'}`,
        body: { clientKey: key, rev: d.rev },
        summary: `「${d.name}」${verb}`,
        staffName: session.staff.displayName,
      });
      if (deleted) {
        setDeleting(null);
        setEditing(null);
      } else {
        // 恢复的这一道留在菜品表上（还是下架的），看得到回到了哪里、能就地上架
        keep([d.id]);
        setDeletedOpen(false);
      }
      toast(
        deleted
          ? { tone: 'success', title: `「${d.name}」已删除`, body: '已经下架，菜品表上不再列出；删错了在最底下「已删除的菜」里恢复。' }
          : { tone: 'success', title: `「${d.name}」已恢复`, body: '回到了菜品表，还是下架的；要卖请点「上架」。' },
      );
    } catch (e) {
      if (e instanceof UncertainError) {
        setDeleting(null);
        setEditing(null);
      }
      toast(
        e instanceof UncertainError
          ? { tone: 'info', title: `「${d.name}」${verb}的结果待确认`, body: '已记在本机：在菜品表上方查回、按原内容重新提交或确认作废；有结论之前这道菜不能再上下架、删除、恢复。' }
          : { tone: 'error', title: `「${d.name}」没${verb}成`, body: errorMessage(e) },
      );
    } finally {
      setBusy(null);
      refresh();
    }
  };
  const saved = (dish: DishRow, created: boolean) => {
    setEditing(null);
    refresh();
    toast({ tone: 'success', title: created ? `已新增「${dish.name}」` : `「${dish.name}」已保存`, body: created && dish.active ? '点单页马上能点。' : undefined });
  };
  /** 删除（8.1.17）：下架并从菜品表拿掉；以前的订单、账单、报表照旧，在「已删除的菜」里能恢复 */
  const remove = (d: DishRow) => sendDeleted(d, true);
  const restore = (d: DishRow) => sendDeleted(d, false);

  /** 上下架：带着页面看到的版本（别人先改过、或晚到的旧请求都被拒绝）；没收到结果的进「结果待确认」，这道菜先不能再上下架 */
  const toggle = async (d: DishRow) => {
    if (stateBlockerOf(pending, d.id)) return;
    const verb = d.active ? '下架' : '上架';
    const key = uuid();
    keep([d.id]);
    setBusy(d.id);
    try {
      const r = await sendDishOp<DishSaveResult>({
        key,
        type: 'active',
        itemId: d.id,
        method: 'post',
        url: `/api/dining/dishes/${d.id}/active`,
        body: { clientKey: key, active: !d.active, rev: d.rev },
        summary: `「${d.name}」${verb}`,
        staffName: session.staff.displayName,
      });
      const used = r.dish.usedBy.length ? `它还是${r.dish.usedBy.join('、')}：加料不再列出来，套餐照卖。` : '';
      toast(
        r.dish.active
          ? { tone: 'success', title: `「${d.name}」已上架`, body: '点单页、电子菜单马上能点。' }
          : { tone: 'success', title: `「${d.name}」已下架`, body: `点单页马上不显示，电子菜单上标「已下架」、不能点。${used}` },
      );
    } catch (e) {
      toast(
        e instanceof UncertainError
          ? { tone: 'info', title: `「${d.name}」${verb}的结果待确认`, body: '已记在本机：在菜品表上方查回、按原内容重新提交或确认作废；有结论之前这道菜不能再上下架。' }
          : { tone: 'error', title: `「${d.name}」${verb}没成功`, body: errorMessage(e) },
      );
    } finally {
      setBusy(null);
      refresh();
    }
  };
  // 弹窗开着的那一笔在弹窗里处理，菜品表上方不重复列（也免得两处同时自动查回）
  const inDialog = (op: (typeof pending)[number]) =>
    (op.type === 'price' && pricing?.id === op.itemId) ||
    (op.type === 'update' && typeof editing === 'object' && editing !== null && editing.id === op.itemId) ||
    (op.type === 'create' && (editing === 'new' || editing === 'new-water'));
  const listed = pending.filter((op) => !inDialog(op));

  if (board.isPending) {
    return (
      <div className="space-y-3 p-5 md:p-7">
        <Skeleton className="h-28" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (board.isError && !board.data) {
    return (
      <div className="p-5 md:p-7">
        <LoadFailed title="菜品没有取回来，请检查网络" onRetry={() => void board.refetch()} retrying={board.isFetching} testId="dishes-error">
          不是没有菜品。点「重试」再取一次。
        </LoadFailed>
      </div>
    );
  }
  const data = board.data!;
  const lockedOutlets = DINING_OUTLET_KEYS.filter((o) => !mine.includes(o));
  // 每跳来一次照新的办一次：页签切走只藏不卸，第二次跳来（换一个档口、还是那道菜）也要重新筛、重新打开
  if (here.pathname === DISH_MANAGE_PATH && here.search && jumped !== here.key) {
    setJumped(here.key);
    /** 只照这几样筛，别的筛选都清掉：不然和点过来的「N 道菜」对不上 */
    const look = (words: string, place: DishPlace, which: DishStatusFilter) => {
      setQ(words);
      setAt(place);
      pickStatus(which);
      setOutlet(null);
      setLack('');
      setNoRecipeOnly(false);
      setStationOffOnly(false);
    };
    if (jump.q || jump.station !== null || jump.zone !== null) look(jump.q, { station: jump.station, zone: jump.zone }, 'on');
    const target = jump.dish === null ? undefined : all.find((d) => d.id === jump.dish);
    if (target && canEdit(target)) setEditing(target);
    // 没有这一处维护权限的（例如只有「维护电子菜单」的设计师）：只在列表里看，不弹存不了的编辑框
    else if (target) look(target.name, ANYWHERE, 'all');
    else if (deletedRows.some((d) => d.id === jump.dish)) setDeletedOpen(true);
  }
  const atText = [
    at.station === null ? '' : `档口「${data.stations.find((s) => s.id === at.station)?.name ?? at.station}」`,
    at.zone === null ? '' : `出餐位置「${at.zone === 'rooms' ? DISH_SHEET_ROOMS : (data.zones?.find((z) => z.id === at.zone)?.name ?? at.zone)}」`,
  ]
    .filter(Boolean)
    .join('、');

  return (
    <div className="mx-auto max-w-[1480px] space-y-4 p-3 sm:p-5 md:p-7" data-testid="dishes">
      {data.onePriceNotice && <DishOnePriceNotice notice={data.onePriceNotice} canAck={canPrice} />}
      {canCleanup && cleanupCount > 0 && (
        <Notice
          tone="info"
          icon={<Trash2 className="size-4" />}
          title={`要清理的菜（${cleanupCount}）`}
          action={
            <Button size="sm" className="min-h-11" onClick={() => setCleanupOpen(true)} data-testid="dishes-cleanup-open">
              打开清理单
            </Button>
          }
          data-testid="dishes-cleanup"
        >
          下架了的旧菜：看一眼最近有没有卖过，勾上成批删掉，各处列表就不再列它们；以前的账单照旧。
        </Notice>
      )}
      {jump.back && (
        <Link to={jump.back.to} className="tap relative inline-flex items-center text-[13px] font-semibold text-pine hover:underline" data-testid="dishes-jump-back">
          ← 回到{jump.back.from}
        </Link>
      )}
      <DishMediaMovedNotice />
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-0 flex-1 basis-56">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜菜名、分类、档口、做法" maxLength={40} className="pl-9" aria-label="搜索菜品" data-testid="dishes-search" />
          </div>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center [&_svg]:hidden sm:[&_svg]:block">
            {mine.length > 0 && canPrice && (
              <Button variant="primary" className="min-h-11" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} data-testid="dishes-new">
                新增菜品
              </Button>
            )}
            {mine.includes('water') && canPrice && (
              <Button className="min-h-11" icon={<CupSoda className="size-4" />} onClick={() => setEditing('new-water')} data-testid="dishes-new-water">
                新增水吧饮品
              </Button>
            )}
            {(can('catalog.manage') || can('dish.import')) && (
              <Button className="min-h-11" icon={<FileUp className="size-4" />} onClick={() => setSheetOpen(true)} data-testid="dishes-sheet">
                上传菜品表
              </Button>
            )}
            {(can('catalog.manage') || can('dish.import')) && (
              <Button className="min-h-11" icon={<Download className="size-4" />} onClick={() => downloadUrl('/api/dining/dishes/sheet.xlsx')} data-testid="dishes-sheet-export">
                导出菜品表
              </Button>
            )}
            <Button className="min-h-11" icon={<Download className="size-4" />} onClick={() => downloadUrl('/api/dining/dishes/export.xlsx')} data-testid="dishes-export">
              导出全部
            </Button>
            <Button className="min-h-11" icon={<History className="size-4" />} onClick={() => setHistoryOpen(true)} data-testid="dishes-history">
              改价记录
            </Button>
            {mine.length > 0 && (
              <Button
                className={cn('min-h-11', multi && 'border-pine/40 bg-pine-tint text-pine')}
                icon={<ListChecks className="size-4" />}
                aria-pressed={multi}
                onClick={() => (multi ? exitMulti() : setMulti(true))}
                data-testid="dishes-multi"
              >
                多选
              </Button>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {atText && (
            // 档口、位置的名字长时在手持点单机上折行，不撑出屏幕
            <Button
              size="sm"
              className="!h-auto min-h-11 max-w-full border-pine/40 bg-pine-tint py-1.5 text-left !whitespace-normal text-pine"
              icon={<X className="size-4 shrink-0" />}
              onClick={() => setAt(ANYWHERE)}
              data-testid="dishes-at"
            >
              只看{atText}的菜，点一下看全部
            </Button>
          )}
          <OutletFilter value={outlet} onChange={setOutlet} counts={counts} testPrefix="dishes" allowed={entBarOnly ? ['water', 'fruit'] : undefined} />
          {/* 手持点单机上放不下四格时这一排自己左右滑 */}
          <div className="w-full max-w-full overflow-x-auto sm:w-auto">
            <Segmented value={status} onChange={pickStatus} options={STATUS_OPTIONS} ariaLabel="状态" className="w-full sm:w-auto" />
          </div>
          {(noRecipeCount > 0 || noRecipeOnly) && (
            <label className="inline-flex min-h-11 items-center gap-2 text-[13.5px] font-semibold text-ink-2" data-testid="dishes-no-recipe">
              <input type="checkbox" className="size-4" checked={noRecipeOnly} onChange={(e) => setNoRecipeOnly(e.target.checked)} />
              只看没有成本卡的（{noRecipeCount}）
            </label>
          )}
          <Select aria-label="只看缺的" className="min-h-11 w-auto text-[13.5px]" value={lack} onChange={(e) => setLack(e.target.value as Lack | '')} data-testid="dishes-lack">
            <option value="">缺什么都看</option>
            <Options of={LACK_KEYS} label={(k) => `只看${LACKS[k].label}（${all.filter(LACKS[k].test).length}）`} />
          </Select>
          {(stationOffCount > 0 || stationOffOnly) && (
            <label className="inline-flex min-h-11 items-center gap-2 text-[13.5px] font-semibold text-clay" data-testid="dishes-station-off">
              <input type="checkbox" className="size-4" checked={stationOffOnly} onChange={(e) => setStationOffOnly(e.target.checked)} />
              只看档口停用的（{stationOffCount}）
            </label>
          )}
        </div>
        {multi && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-pine/30 bg-pine-tint px-3 py-2" data-testid="dishes-bulk">
            <span className="text-[14px] font-bold text-pine">已选 {picked.length} 道</span>
            <Button
              size="sm"
              variant="ghost"
              className="min-h-11"
              disabled={selectable.length === 0 || !!bulkBusy}
              onClick={() => setSelected(allPicked ? new Set() : new Set(selectable.map((d) => d.id)))}
              data-testid="dishes-bulk-all"
            >
              {allPicked ? '全不选' : `全选（${selectable.length}）`}
            </Button>
            <Button
              size="sm"
              variant="primary"
              className="min-h-11"
              icon={<ArrowUpFromLine className="size-4" />}
              loading={bulkBusy === 'on'}
              disabled={!!bulkBusy || picked.length === 0}
              onClick={() => void bulk(true)}
              data-testid="dishes-bulk-on"
            >
              批量上架
            </Button>
            <Button
              size="sm"
              className="min-h-11"
              icon={<ArrowDownToLine className="size-4" />}
              loading={bulkBusy === 'off'}
              disabled={!!bulkBusy || picked.length === 0}
              onClick={() => void bulk(false)}
              data-testid="dishes-bulk-off"
            >
              批量下架
            </Button>
            {picked.length === 0 && <span className="text-[12.5px] text-ink-3">勾上下面的菜，或点「全选」，再批量上架、下架</span>}
            <Button size="sm" variant="ghost" className="min-h-11 sm:ml-auto" disabled={!!bulkBusy} onClick={exitMulti} data-testid="dishes-bulk-clear">
              退出多选
            </Button>
          </div>
        )}
        <p className="text-[12.5px] leading-relaxed text-ink-3" data-testid="dishes-summary">
          共 <b className="num text-ink-2">{all.length}</b> 道：上架 {all.filter((d) => d.active).length}、下架 {all.filter((d) => !d.active).length}、今日沽清{' '}
          {all.filter((d) => d.active && d.remaining === 0).length}（营业日 {data.businessDate}）。
          {mine.length === 0
            ? canMedia
              ? '你能点「图文」去 Design 改每道菜在平板上的图文（图片、英文、介绍、口味标签），别的只能看。'
              : '你没有哪个出品口的维护权限，只能看。'
            : `你能维护${mine.map((o) => DINING_OUTLET_LABELS[o]).join('、')}的菜${lockedOutlets.length ? `；${lockedOutlets.map((o) => DINING_OUTLET_LABELS[o]).join('、')}的看得到、改不了` : ''}。`}
          {canPrice ? '' : ' 没有「定价与改价」的权限：不能新增、不能改价。'}
        </p>
      </Card>

      {listed.length > 0 && (
        <section className="space-y-2" aria-label="结果待确认的菜品操作" data-testid="dish-pending-list">
          {listed.map((op) => (
            <DishPendingNotice key={op.key} op={op} onApplied={refresh} onAbandoned={refresh} />
          ))}
        </section>
      )}

      {all.length === 0 ? (
        <Card>
          <EmptyState
            art="leaf"
            title="还没有菜品"
            description="菜品就是挂了出品档口的价目项目。先在「餐饮设置」里建好出品档口，再回来点「新增菜品」，或者用「导入」一次导进来。"
            action={
              mine.length > 0 && canPrice ? (
                <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
                  新增菜品
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : shown.length === 0 ? (
        <Card>
          <EmptyState art="search" title="没有符合条件的菜品" description="换个词搜，或者换个出品口、状态看看（下架的在「下架」里）。" />
        </Card>
      ) : (
        <Card className="overflow-hidden" data-testid="dishes-list">
          {/* 宽屏的表头；窄屏每道菜是一张卡片，不用表头 */}
          <div className={cn('hidden border-b border-line bg-paper-2/70 py-2 text-[12px] font-bold text-ink-3 xl:grid', ROW_COLS)}>
            <span className="pl-9">图片</span>
            <span>名称</span>
            <span>分类</span>
            <span>档口</span>
            <span className="text-right">售价</span>
            <span>状态</span>
            <span className="text-right">操作</span>
          </div>
          <ul className="divide-y divide-line/70">
            {shown.map((d) => (
              <DishLine
                key={d.id}
                d={d}
                fruitFree={Boolean(data.fruitFree)}
                editable={canEdit(d)}
                mediaable={mediaable(d)}
                priceable={canPrice && canEdit(d)}
                busy={busy === d.id}
                selectable={multi}
                selected={selected.has(d.id)}
                onSelect={(on) => toggleSelect(d.id, on)}
                waiting={!!stateBlockerOf(pending, d.id)}
                onEdit={() => setEditing(d)}
                onMedia={() => void navigate(`${DISH_MEDIA_PAGE}?dish=${d.id}`)}
                onPrice={() => setPricing(d)}
                onToggle={() => void toggle(d)}
              />
            ))}
          </ul>
        </Card>
      )}
      {board.isError && <Notice tone="warning" title="刚才那次刷新没成功，上面是之前取到的" />}
      {deletedRows.length > 0 && (
        <div className="flex justify-center">
          <Button variant="ghost" size="sm" className="min-h-11 text-ink-3" icon={<Trash2 className="size-4" />} onClick={() => setDeletedOpen(true)} data-testid="dishes-deleted-open">
            已删除的菜（{deletedRows.length}）
          </Button>
        </div>
      )}
      <DeletedDishesDialog
        open={deletedOpen}
        rows={deletedRows}
        onClose={() => setDeletedOpen(false)}
        canRestore={(d) => canEdit(d) && !stateBlockerOf(pending, d.id)}
        busyId={busy}
        onRestore={(d) => void restore(d)}
      />
      {canCleanup && <DishCleanupDialog open={cleanupOpen} onClose={() => setCleanupOpen(false)} onDone={refresh} />}

      <DishEditor target={dishTarget} board={data} outlets={mine} onClose={() => setEditing(null)} onRejected={refresh} onDelete={setDeleting} onSaved={saved} />
      <WaterDrinkEditor target={waterTarget} board={data} onClose={() => setEditing(null)} onRejected={refresh} onDelete={setDeleting} onSaved={saved} />
      <DishPriceDialog
        dish={pricing}
        onClose={() => setPricing(null)}
        onRejected={refresh}
        onSaved={(dish, note) => {
          setPricing(null);
          refresh();
          toast({
            tone: note ? 'info' : 'success',
            title: `「${dish.name}」已改价`,
            body: note ?? `现在是 ${pricesText(dish.prices)}；以前的订单照下单时的价。`,
          });
        }}
      />
      <PriceHistoryDialog open={historyOpen} onClose={() => setHistoryOpen(false)} />
      {(can('catalog.manage') || can('dish.import')) && <DishSheetDialog open={sheetOpen} onClose={() => setSheetOpen(false)} onDone={() => void refresh().then(rebase)} />}
      <Dialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={deleting ? `删除「${deleting.name}」？` : ''}
        description="删除就是下架并从菜品表拿掉：点单页、电子菜单和各处列表上都不再有它；以前的订单、账单、报表照旧。删错了在最底下「已删除的菜」里恢复。"
        footer={
          <DialogActions
            onCancel={() => setDeleting(null)}
            cancelText="不删了"
            variant="danger"
            className="min-h-11"
            icon={<Trash2 className="size-4" />}
            loading={deleting !== null && busy === deleting.id}
            onClick={() => deleting && void remove(deleting)}
            data-testid="dish-delete-confirm"
          >
            确认删除
          </DialogActions>
        }
      >
        {deleting && deleting.usedBy.length > 0 ? (
          <Notice tone="warning" title={`它还是${deleting.usedBy.join('、')}`}>
            删除以后当加料不再列出来；套餐照卖（出品单上照样列着它）。
          </Notice>
        ) : (
          <p className="text-[13px] text-ink-3">这道菜现在没被别的菜当加料、也不在套餐里。</p>
        )}
      </Dialog>
    </div>
  );
}

/**
 * 一道菜一行。宽屏（1280 起：收银机、平板）是一行七格——图片、名称、分类、档口、售价、状态、操作；
 * 窄屏（手持点单机）同一份内容排成一张卡片：图片、名称、售价一行，分类这些一行，按钮一行。
 * 店主 2026-12-15「信息太乱了，不需要的信息都隐去，在编辑里看就好了」：做法、加料、套餐内容、出餐位置、英文名、成本卡、
 * 「用在哪」不再列在行里，点「编辑」看；价目分类不显示（SM12）；不限量不写，沽清了、限量的才在状态下面写。
 * 只有一份内容、靠样式换排法（中间那一组在宽屏上散开成各自的格子），页面上每个按钮只有一个。
 */
const ROW_COLS = 'grid-cols-[88px_minmax(0,1fr)_auto] gap-x-3 gap-y-2 px-4 xl:grid-cols-[88px_minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,0.8fr)_120px_300px] xl:items-center';

function Thumb({ d }: { d: DishRow }) {
  return d.imageUrl ? (
    <img src={d.imageUrl} alt="" loading="lazy" className="size-12 rounded-md border border-line object-cover" data-testid={`dish-image-${d.name}`} />
  ) : (
    <span className="flex size-12 shrink-0 items-center justify-center rounded-md border border-dashed border-line-strong text-ink-4" title="还没有图片">
      <ImageOff className="size-4" />
    </span>
  );
}

function DishLine({
  d,
  fruitFree,
  editable,
  mediaable,
  priceable,
  busy,
  selectable,
  selected,
  onSelect,
  waiting,
  onEdit,
  onMedia,
  onPrice,
  onToggle,
}: {
  d: DishRow;
  fruitFree?: boolean;
  editable: boolean;
  /** 能改平板图文（菜品维护权限，或「维护电子菜单」的只改图文） */
  mediaable: boolean;
  priceable: boolean;
  busy: boolean;
  /** 在多选里才出勾选框（CY5）；不在多选时留着位置不显示，进出多选这一排不挪 */
  selectable: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  /** 上一笔上下架结果待确认：处理好之前不能再上下架 */
  waiting: boolean;
  onEdit: () => void;
  onMedia: () => void;
  onPrice: () => void;
  onToggle: () => void;
}) {
  const why = editable ? undefined : `没有${DINING_OUTLET_LABELS[d.outlet]}的菜品维护权限`;
  const missing = d.combo.filter((c) => !c.available).map((c) => c.name);
  const fixedBadges = fixedMethodBadges(d.methodOptions, d.methodGroups);
  const slot = `${DINING_OUTLET_LABELS[d.outlet]}${d.group ? ` · ${d.group}` : ''}`;
  return (
    <li className={cn('grid py-3 xl:py-2.5', ROW_COLS)} data-testid={`dish-row-${d.name}`} data-active={d.active} data-editable={editable}>
      <span className="flex items-center gap-1 xl:order-1">
        {/* 8.1.17：勾几道批量上下架（能维护、没删除的才勾得上）；12-11 起点了顶栏「多选」才出来 */}
        <label className={cn('-ml-2 flex size-11 shrink-0 items-center justify-center', (!selectable || !editable) && 'invisible')}>
          <input
            type="checkbox"
            className="size-4"
            checked={selected}
            disabled={!selectable || !editable}
            onChange={(e) => onSelect(e.target.checked)}
            aria-label={`选中 ${d.name}`}
            data-testid={`dish-select-${d.name}`}
          />
        </label>
        <Thumb d={d} />
      </span>
      <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 xl:order-2">
        <span className={cn('text-[15px] leading-snug font-bold [overflow-wrap:anywhere]', !d.active && 'text-ink-3')}>{d.name}</span>
        {d.spec && <Badge tone="neutral">{d.spec}</Badge>}
        {fixedBadges.map((b) => (
          <Badge key={b} tone="pine">
            {b}
          </Badge>
        ))}
        {d.combo.length > 0 && <Badge tone="lake">套餐</Badge>}
        {missing.length > 0 && (
          <span title={`套餐里的${missing.join('、')}已下架`} data-testid={`dish-combo-missing-${d.name}`}>
            <Badge tone="ember">套餐里有下架的</Badge>
          </span>
        )}
        {!d.stationActive && <Badge tone="ember">档口已停用</Badge>}
        {/* 2026-12-11：导入成的草稿还缺什么（补齐以前不能上架） */}
        {d.draft && (
          <span title={dishDraftHowTo(d.draft)} data-testid={`dish-draft-${d.name}`}>
            <Badge tone="ember">{dishDraftText(d.draft)}</Badge>
          </span>
        )}
        {!editable && <Badge icon={<Lock className="size-3" />}>只读</Badge>}
      </p>
      <span className="inline-flex flex-col items-end text-right xl:order-5" data-testid={`dish-price-text-${d.name}`}>
        {fruitFree && d.outlet === 'fruit' ? (
          <Badge tone="pine">免费</Badge>
        ) : d.draft?.includes('价格') ? (
          <span className="text-[16px] font-bold text-ember-deep">未定价</span>
        ) : (
          <Money cents={d.price} className="text-[16px] font-bold" />
        )}
        {d.unit && <span className="text-[12px] text-ink-3">/ {d.unit}</span>}
      </span>
      <div className="col-span-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-2 xl:contents">
        <span className="min-w-0 truncate xl:order-3" title={slot} data-testid={`dish-slot-${d.name}`}>
          {slot}
        </span>
        <span className="min-w-0 truncate xl:order-4" title={d.stationName}>
          {d.stationName}
        </span>
        <span className="flex flex-wrap items-center gap-1 xl:order-6">
          <span data-testid={`dish-state-${d.name}`}>
            {d.active ? (
              <StatusChip tone="pine" icon={<CircleCheck />}>
                上架
              </StatusChip>
            ) : (
              <StatusChip tone="neutral" icon={<CircleOff />}>
                下架
              </StatusChip>
            )}
          </span>
          {/* 今日沽清：不限量不写 */}
          {d.remaining !== null && (
            <span data-testid={`dish-limit-${d.name}`}>
              {d.remaining === 0 ? (
                <StatusChip tone="clay" icon={<Ban />}>
                  已沽清
                </StatusChip>
              ) : (
                <StatusChip tone="yuzu" icon={<Hourglass />}>
                  {remainingText(d.remaining)}
                </StatusChip>
              )}
            </span>
          )}
        </span>
      </div>
      <div className="col-span-3 flex flex-wrap items-center justify-end gap-1 xl:order-7 xl:col-span-1 xl:flex-nowrap">
        <DishActions
          d={d}
          editable={editable}
          mediaable={mediaable}
          priceable={priceable}
          busy={busy}
          waiting={waiting}
          why={why}
          onEdit={onEdit}
          onMedia={onMedia}
          onPrice={onPrice}
          onToggle={onToggle}
        />
      </div>
    </li>
  );
}

/** 一道菜的四个按钮：编辑、图文（平板上的样子，菜品理顺第 2 批）、改价、上架 / 下架（删除在编辑弹窗里） */
function DishActions({
  d,
  editable,
  mediaable,
  priceable,
  busy,
  waiting,
  why,
  onEdit,
  onMedia,
  onPrice,
  onToggle,
}: {
  d: DishRow;
  editable: boolean;
  mediaable: boolean;
  priceable: boolean;
  busy: boolean;
  /** 这道菜上一笔上下架（含批量）、删除或恢复结果待确认：处理好之前不能再上下架 */
  waiting: boolean;
  why: string | undefined;
  onEdit: () => void;
  onMedia: () => void;
  onPrice: () => void;
  onToggle: () => void;
}) {
  return (
    <>
      <Button
        size="sm"
        className={ROW_BUTTON}
        variant="ghost"
        icon={<PencilLine className="size-4" />}
        disabled={!editable}
        title={why ?? '编辑'}
        aria-label={`编辑 ${d.name}`}
        onClick={onEdit}
        data-testid={`dish-edit-${d.name}`}
      >
        编辑
      </Button>
      <Button
        size="sm"
        className={ROW_BUTTON}
        variant="ghost"
        icon={<Images className="size-4" />}
        disabled={!mediaable}
        title={mediaable ? '去 Design → 电子菜单 → 菜品图文 改平板上的图片、英文、介绍' : '图文在 Design → 电子菜单 → 菜品图文里改，要有「维护电子菜单」的权限'}
        aria-label={`图文 ${d.name}`}
        onClick={onMedia}
        data-testid={`dish-media-${d.name}`}
      >
        图文
      </Button>
      <Button
        size="sm"
        className={ROW_BUTTON}
        variant="ghost"
        icon={<Tag className="size-4" />}
        disabled={!priceable}
        title={editable ? (priceable ? '改价' : '没有「定价与改价」的权限') : why}
        aria-label={`改价 ${d.name}`}
        onClick={onPrice}
        data-testid={`dish-price-${d.name}`}
      >
        改价
      </Button>
      <Button
        size="sm"
        className={cn(ROW_BUTTON, 'min-w-[76px]')}
        variant={waiting ? 'ghost' : d.active ? 'secondary' : 'primary'}
        icon={waiting ? <Hourglass className="size-4" /> : d.active ? <ArrowDownToLine className="size-4" /> : <ArrowUpFromLine className="size-4" />}
        disabled={!editable || waiting || (!d.active && !!d.draft)}
        title={
          waiting ? '上一笔上下架、删除或恢复结果待确认：先在菜品表上方处理' : (why ?? (!d.active && d.draft ? `${dishDraftText(d.draft)}：${dishDraftHowTo(d.draft)}，补齐了才能上架` : undefined))
        }
        loading={busy}
        onClick={onToggle}
        data-testid={`dish-toggle-${d.name}`}
      >
        {waiting ? '待确认' : d.active ? '下架' : '上架'}
      </Button>
    </>
  );
}
