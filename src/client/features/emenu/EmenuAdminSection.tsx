// 后台「电子菜单」（8.0.10，docs/EMENU.md 第 4 节）：餐桌平板上的菜单在这里排。
//
//   · 分类与版面：分类（名称、英文名、供应时段、排序）；每个分类一页一页排——选版面、往位置里放菜，右边是照平板样子画的预览；
//   · 菜在「餐饮 → 菜品管理」里（菜品理顺第 2 批，店主 2026-12-13 LS3、LS11）：这里「位置」一格搜菜名、拼音首字母、编码选菜；
//     「待上平板」列出还没排上的、一键按分类排进去。
//   · 菜品图文（店主 2026-12-14 MU3，docs/EMENU_MENUS.md 第 5 节，dishMedia.tsx）：每道菜在平板上的图文搬回这里——中英对照表、
//     筛英文不齐 / 缺照片 / 名字太长、导出图文表、按现有 SKU 批量上传图文与照片。菜品管理的「图文」跳到这里。
//   · 设置：平板点餐的开关、起始页大图、版权行、忌口与起菜方式的选项、多久没人动锁回选桌页。
// 8.0.13（docs/EMENU.md 第 11 节）：英文各项（外宾在平板上切到 EN 时显示；菜的英文在菜品管理里）、缺英文的标记；
// 设置里多了中英切换、各选项的英文、动效；版面预览可以切中文 / EN。
//
// 价格、沽清、上下架不在这里维护：价格读价目表，沽清在厨房出品屏，价目项目停用、没挂出品档口的菜平板上自动标「已下架」。
// 各页整批保存、带版本号：别人先改过会被拒绝（EMENU_CHANGED），重新载入再排。

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ExternalLink, Eye, ImagePlus, Info, ListPlus, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  DEFAULT_EMENU_RULES,
  EMENU_LAYOUT_INFO,
  emenuLayoutInfo,
  EMENU_LAYOUTS,
  gridSpecLabel,
  isCustomEmenuLayout,
  parseGridLayout,
  parseVariantLayout,
  type EmenuGridChoice,
  EMENU_MAX_FOOTER,
  EMENU_MAX_IDLE_MINUTES,
  EMENU_MAX_NOTE,
  EMENU_MAX_OPTION_EN,
  EMENU_MAX_PAGES,
  EMENU_OPTION_EN,
  emenuEnglishGaps,
  emenuFooterEn,
  emenuImageUrl,
  emenuNoteWorstCase,
  type EmenuAdmin,
  type EmenuCategoryAdmin,
  type EmenuDishAdmin,
  type EmenuEnglishGap,
  type EmenuLang,
  type EmenuLayout,
  type EmenuPageAdmin,
  type EmenuRules,
} from '@shared/emenu';
import { MEAL_PERIOD_LABELS } from '@shared/dining-meals';
import { emenuDishPool, menuPeriodFilter, placePendingDish, withDishAt, type EmenuPoolEntry, type PendingSlot } from '@shared/emenu-dish-pool';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { qk } from '../../lib/queries';
import { cn, formatDateTime } from '../../lib/utils';
import { dishImagePayload } from './dishImagePrep';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, PendingBadge, SectionTitle, Segmented, Select, Skeleton } from '../../components/ui';
import { AdminPage } from '../admin/AdminShell';
import { hasCrops, type EmenuCrop } from '@shared/emenu-crops';
import { PagePreview, PreviewLang } from './adminPreview';
import { PageCropPanel, startCrop } from './pageCrop';
import { PagePreviewDialog } from './pagePreviewDialog';
import { DishDeleteDialog } from './dishDelete';
import { DISH_ADMIN_PATH, DishSlotPicker } from './dishPicker';
import { placementsOf } from './pendingDishes';
import { MenuPicker, MenusTab, useEmenuMenus } from './menus';
import { DishMediaTab } from './dishMedia';
import { useLivePoll } from '../../lib/livePoll';
import { onTabSignal } from '../../lib/tabSignal';
import './emenu.css';
import { SubPane, useGoSubTab } from '../../components/SubNav';

/** 排页下拉里工作台自建版式后面的括号：网格自定义写几道/几张/排法，基于 11 种衍生版式写几道与原版式；还没发布的写上 */
const gridChoiceLabel = (g: EmenuGridChoice): string => {
  const tail = g.published ? '' : '，还没发布';
  const spec = parseGridLayout(g.key);
  if (spec) return `${gridSpecLabel(spec)}${tail}`;
  const v = parseVariantLayout(g.key);
  if (v) {
    const info = EMENU_LAYOUT_INFO[v.base];
    return `${info.slots} 道 · 基于${info.label}${tail}`;
  }
  return `认不出${tail}`;
};

const adminKey = ['admin', 'emenu'] as const;
const useEmenuAdmin = () => useQuery({ queryKey: adminKey, queryFn: () => api.get<EmenuAdmin>('/api/admin/emenu') });

type Apply = (next: EmenuAdmin) => void;
const EMENU_BASE = '/admin/emenu';
/** 菜的图文、英文在这里改（菜品理顺第 2 批） */
const DISHES_PAGE = '/admin/dining/dishes';

export function EmenuAdminSection() {
  const admin = useEmenuAdmin();
  const qc = useQueryClient();
  // 二级页签（8.0.17）：写进地址（/admin/emenu/dishes）；顺序与别的分区一样——设置在前，再是清单
  const tabs = [
    { key: 'settings', label: '设置' },
    { key: 'menus', label: '菜单' },
    { key: 'pages', label: admin.data ? `分类与版面（${admin.data.categories.length}）` : '分类与版面' },
    { key: 'dishes', label: '菜品图文' },
  ];
  const apply: Apply = (next) => {
    qc.setQueryData(adminKey, next);
    void qc.invalidateQueries({ queryKey: ['emenu'] });
  };
  return (
    <AdminPage
      section="emenu"
      wide
      tabs={tabs}
      description="餐桌平板上的电子菜单：分类与供应时段、每一页的版面放哪几道菜、忌口与起菜方式；每道菜的图片、英文、介绍在「菜品图文」里补。价格、沽清、上下架跟着菜品走。"
      actions={
        <a
          href="/emenu"
          target="_blank"
          rel="noreferrer"
          className="tap relative inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3.5 text-[13.5px] font-semibold text-ink hover:border-ink-4"
          data-testid="emenu-admin-open"
        >
          <ExternalLink className="size-4" />
          打开平板点餐页
        </a>
      }
    >
      {admin.isPending ? (
        <Skeleton className="h-64" />
      ) : admin.isError ? (
        <Notice tone="error" title="电子菜单没读出来" action={<Button onClick={() => void admin.refetch()}>再试一次</Button>}>
          {errorMessage(admin.error)}
        </Notice>
      ) : (
        <div className="space-y-4">
          {/* 品牌字体搬到 Design（店主 2026-11-24，docs/BOARDS.md 第 3 节）。8.4.x（ZX7）起平板菜单不用它，这里不再提醒 */}
          <EmenuAdminBody data={admin.data} apply={apply} tabs={tabs} />
        </div>
      )}
    </AdminPage>
  );
}

/** 页签下面的内容：还差什么的清单，加上现在这个页签的那一块 */
function EmenuAdminBody({ data, apply, tabs }: { data: EmenuAdmin; apply: Apply; tabs: { key: string }[] }) {
  const go = useGoSubTab(tabs as { key: string; label: string }[], EMENU_BASE);
  // 英文还缺的地方（8.1.6，QZ6）：点「去补」切到那个页签、打开那一处（分类、菜品的弹窗，设置里的那一格）
  const gaps = data.rules.langSwitch ? emenuEnglishGaps(data) : [];
  const [focus, setFocus] = useState<EnFocus | null>(null);
  // 「分类与版面」排哪一份菜单（电子菜单第 E2 批）：「菜单」里点「排版面」跳过去选好；没选过用平板现在用的那一份
  const [pagesMenu, setPagesMenu] = useState<number | null>(null);
  const fix = (g: EmenuEnglishGap) => {
    // 菜的英文在「菜品图文」里补（店主 2026-12-14 MU3）
    if (g.kind === 'dishName' || g.kind === 'dishIntro') {
      go('dishes');
      return;
    }
    setFocus({ ...g, n: Date.now() });
    go(g.kind === 'category' || g.kind === 'pageTitle' ? 'pages' : 'settings');
  };
  // 换页签只藏不卸（8.0.17，Codex 2026-11-13 P2）：设置里改了没保存的、排到一半的版面，切到别的页签再切回来还在。
  // 第一次点到才挂上（版面预览比较重），挂上以后留着
  return (
    <div className="space-y-5" data-testid="emenu-admin">
      <Checklist data={data} />
      <EnglishGaps gaps={gaps} onFix={fix} />
      <EnFocusContext.Provider value={{ focus, clear: () => setFocus(null) }}>
        <SubPane tab="settings" lazy>
          <SettingsTab data={data} apply={apply} />
        </SubPane>
        <SubPane tab="menus" lazy>
          <MenusTab
            admin={data}
            onOpenPages={(id) => {
              setPagesMenu(id);
              go('pages');
            }}
            onOpenDishes={() => go('dishes')}
          />
        </SubPane>
        <SubPane tab="pages" lazy>
          <PagesTab data={data} apply={apply} menuId={pagesMenu} onMenu={setPagesMenu} onOpenMenus={() => go('menus')} />
        </SubPane>
        <SubPane tab="dishes" lazy>
          <DishMediaTab />
        </SubPane>
      </EnFocusContext.Provider>
    </div>
  );
}

// ───────────────────────── 英文还缺哪些（8.1.6，QZ6） ─────────────────────────

type EnFocus = EmenuEnglishGap & { n: number };
const EnFocusContext = createContext<{ focus: EnFocus | null; clear: () => void }>({ focus: null, clear: () => {} });
/** 「去补」要打开的那一处：kinds 里的一种交给这个页签处理（处理完清掉） */
function useEnFocus<K extends EmenuEnglishGap['kind']>(kinds: readonly K[], handle: (g: Extract<EnFocus, { kind: K }>) => void) {
  const { focus, clear } = useContext(EnFocusContext);
  const run = useRef(handle);
  run.current = handle;
  useEffect(() => {
    if (!focus || !(kinds as readonly string[]).includes(focus.kind)) return;
    clear();
    run.current(focus as Extract<EnFocus, { kind: K }>);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);
}
/** 等弹窗、页签画出来以后把那一格滚到眼前、放上光标 */
function focusLater(selector: string) {
  window.setTimeout(() => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.focus({ preventScroll: true });
  }, 160);
}

const GAP_KINDS: { kinds: EmenuEnglishGap['kind'][]; label: string }[] = [
  { kinds: ['category'], label: '分类名' },
  { kinds: ['pageTitle'], label: '页的小标题' },
  { kinds: ['dishName'], label: '菜名' },
  { kinds: ['dishIntro'], label: '菜品介绍' },
  { kinds: ['option'], label: '忌口与起菜方式' },
];

function EnglishGaps({ gaps, onFix }: { gaps: EmenuEnglishGap[]; onFix: (g: EmenuEnglishGap) => void }) {
  const [open, setOpen] = useState(false);
  if (gaps.length === 0) return null;
  const counts = GAP_KINDS.map((g) => ({ label: g.label, n: gaps.filter((x) => g.kinds.includes(x.kind)).length })).filter((g) => g.n > 0);
  const kindLabel = (g: EmenuEnglishGap) => GAP_KINDS.find((k) => k.kinds.includes(g.kind))!.label;
  const shown = gaps.slice(0, 40);
  return (
    <Notice
      tone="info"
      title={`英文还缺 ${gaps.length} 处`}
      action={
        <Button size="sm" onClick={() => setOpen((v) => !v)} data-testid="emenu-admin-english-gaps-toggle">
          {open ? '收起' : '逐处看'}
        </Button>
      }
      data-testid="emenu-admin-english-gaps"
    >
      外宾在平板上切到 EN 时，这些名字没有英文只能显示中文、没有英文的介绍与页小标题不显示（不机翻）：{counts.map((c) => `${c.label} ${c.n}`).join('、')}
      。菜名、介绍的英文在「餐饮 → 菜品管理」每道菜的「图文」里补。
      {open && (
        <ul className="mt-2 grid gap-1 sm:grid-cols-2" data-testid="emenu-admin-english-gap-list">
          {shown.map((g, i) => (
            <li key={i} className="flex min-w-0 items-center gap-2 text-[13px]">
              <span className="shrink-0 text-ink-3">{kindLabel(g)}</span>
              <span className="min-w-0 truncate font-semibold">{g.label}</span>
              <button type="button" className="shrink-0 font-semibold text-pine underline underline-offset-2" onClick={() => onFix(g)} data-testid={`emenu-admin-english-fix-${i}`}>
                去补
              </button>
            </li>
          ))}
          {gaps.length > shown.length && <li className="text-[13px] text-ink-3">还有 {gaps.length - shown.length} 处，补完上面的再看</li>}
        </ul>
      )}
    </Notice>
  );
}

// ───────────────────────── 还差什么 ─────────────────────────

function Checklist({ data }: { data: EmenuAdmin }) {
  const link = 'font-semibold text-pine underline underline-offset-2';
  const todo: ReactNode[] = [];
  if (!data.diningEnabled)
    todo.push(
      <>
        餐饮功能还没开，菜进不了厨房屏：到「
        <Link to="/admin/dining" className={link}>
          餐饮
        </Link>
        」里打开
      </>,
    );
  if (data.items.length === 0)
    todo.push(
      <>
        还没有能点的菜：到「
        <Link to={DISHES_PAGE} className={link}>
          餐饮 → 菜品管理
        </Link>
        」里上架，或在「价目与套餐 → 全品类价目表」导入菜品表
      </>,
    );
  else if (!data.dishes.some((d) => d.active && !d.gone)) todo.push('还没有菜上平板：到「分类与版面」点「待上平板」，按分类排进去，或在每一页的位置里搜菜放上去');
  if (!data.categories.some((c) => c.active && c.pages.length > 0)) todo.push('还没有排好版面的分类');
  if (data.tabletAccounts === 0)
    todo.push(
      <>
        还没有「点餐平板」岗位的账号：到「
        <Link to="/admin/staff" className={link}>
          员工账号
        </Link>
        」里添加，每台平板登录一个
      </>,
    );
  // 平板上只有数字键盘：桌号靠名称里的数字找（输「8」找到「A08」「8 号桌」），名称里没有数字的输不了
  const noDigit = data.tables.filter((t) => !/\d/.test(t.name)).map((t) => t.name);
  if (noDigit.length > 0)
    todo.push(
      <>
        这几张桌的名称里没有数字，平板的数字键盘输不了：{noDigit.slice(0, 6).join('、')}
        {noDigit.length > 6 ? ` 等 ${noDigit.length} 张` : ''}。到「
        <Link to="/admin/dining" className={link}>
          餐饮
        </Link>
        」的桌台里改成带编号的名称
      </>,
    );
  if (data.rules.requirePin && data.pinHolders === 0)
    todo.push(
      <>
        还没有员工有点单密码（服务员在平板上确认下单用）：到「
        <Link to="/admin/staff" className={link}>
          员工账号
        </Link>
        」里生成
      </>,
    );
  if (!data.rules.enabled)
    todo.push(
      <>
        都准备好以后，到「
        <Link to="/admin/dining/settings" className={link}>
          餐饮 → 餐饮设置
        </Link>
        」里打开平板点餐（要「餐饮设置」权限）
      </>,
    );
  if (todo.length === 0) {
    return (
      <Notice tone="success" title="平板点餐已开启" data-testid="emenu-admin-status">
        {data.tabletAccounts} 个点餐平板账号{data.rules.requirePin ? `、${data.pinHolders} 位员工有点单密码` : '，下单不要点单密码'}。这里保存的改动，平板上 15 秒内跟上。
      </Notice>
    );
  }
  return (
    <Notice tone={data.rules.enabled ? 'warning' : 'info'} title={data.rules.enabled ? '平板点餐开着，但还差几步' : '平板点餐还没开启'} data-testid="emenu-admin-status">
      <ol className="list-decimal space-y-0.5 pl-5">
        {todo.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ol>
    </Notice>
  );
}

// ───────────────────────── 预览 ─────────────────────────

// ───────────────────────── 分类与版面 ─────────────────────────

interface PagesDraft {
  id: number;
  version: number;
  pages: EmenuPageAdmin[];
  /** 这份草稿是照哪一份排的（门店系统里那时的页）：别处改了这个分类（如「从平板撤下」）而这边没动过，照门店系统的来 */
  base: EmenuPageAdmin[];
}

/** 裁切：空的与没有一样，位置按名字排（库里存的 jsonb 会换顺序） */
const pageKey = ({ crops, ...p }: EmenuPageAdmin) => (hasCrops(crops) ? { ...p, crops: Object.fromEntries(Object.entries(crops).sort(([x], [y]) => (x < y ? -1 : 1))) } : p);
const samePages = (a: EmenuPageAdmin[], b: EmenuPageAdmin[]) => JSON.stringify(a.map(pageKey)) === JSON.stringify(b.map(pageKey));

/** 这一页有什么不对（与门店系统保存时核对的一样，先在页面上说） */
function pageProblem(p: EmenuPageAdmin): string | null {
  const placed = p.dishIds.filter((d): d is number => d !== null);
  if (placed.length === 0) return '这一页还没放菜；不要这一页请删掉';
  if (new Set(placed).size !== placed.length) return '同一道菜在这一页放了两次';
  return null;
}

/** 「分类与版面」开着时多久再取一次（菜品管理在别的电脑上上下架，这边跟上；同一台电脑的别的标签页改了马上取，tabSignal.ts） */
const POOL_REFRESH_MS = 15_000;

function PagesTab({ data: all, apply, menuId: picked, onMenu, onOpenMenus }: { data: EmenuAdmin; apply: Apply; menuId: number | null; onMenu: (id: number) => void; onOpenMenus: () => void }) {
  const toast = useToast();
  // 电子菜单第 E2 批：分类属于一份菜单，这里只排选中的那一份（没选过用平板现在用的；升级前的服务端分类没有 menuId，全列）
  const menusQ = useEmenuMenus();
  // 没选过：平板现在用的 → 排在最前的启用的；一份启用的都没有时不默认选停用的（新建分类不带菜单，服务端开回或建「现在的菜单」，
  // 免得分类建进停用的菜单、平板看不到——SKU 表会话在 #607 的浏览器验收里发现）
  const wantedMenu = picked ?? menusQ.data?.tabletMenuId ?? menusQ.data?.menus.find((m) => m.active)?.id ?? null;
  // 手上有没保存的版面时不换菜单（#603 审查 P1：换了菜单这个分类就不在列表里了，草稿会被丢掉）：先保存或放弃，再换
  const shownMenu = useRef<number | null>(wantedMenu);
  const dirtyNow = useRef(false);
  if (!dirtyNow.current) shownMenu.current = wantedMenu;
  const menuId = shownMenu.current;
  const data = useMemo(() => ({ ...all, categories: all.categories.filter((c) => c.menuId === undefined || c.menuId === menuId) }), [all, menuId]);
  const qc = useQueryClient();
  // 店主 2026-12-13《品牌部菜单需求》：菜品管理上架、下架以后，选菜的下拉不用刷新页面就跟上（docs/EMENU_DISH_POOL_1213.md 第 4 节）。
  // 只是再取一次，手上没保存的版面不动（版本号没变的分类照旧用手上的）
  useLivePoll(
    async () => {
      await qc.refetchQueries({ queryKey: adminKey, type: 'active' }, { cancelRefetch: false });
    },
    [qc],
    {
      delayMs: POOL_REFRESH_MS,
      intervalMs: POOL_REFRESH_MS,
      subscribe: (wake) => {
        const offDishes = onTabSignal('dishes', wake);
        const offStudio = onTabSignal('studio', wake);
        return () => {
          offDishes();
          offStudio();
        };
      },
    },
  );
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<PagesDraft | null>(null);
  // 等服务端建图文时按「现在」的草稿判断放不放（pickItem）
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [editing, setEditing] = useState<EmenuCategoryAdmin | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewLang, setPreviewLang] = useState<EmenuLang>('zh');
  // 「预览」打开的是第几页（店主 2026-12-11）；null 为没打开
  const [previewAt, setPreviewAt] = useState<number | null>(null);

  // 「英文还缺」里点了去补（8.1.6）：分类名打开这个分类的弹窗；页的小标题选中这个分类、光标放到那一页的英文小标题
  useEnFocus(['category', 'pageTitle'], (g) => {
    const c = data.categories.find((x) => x.id === g.categoryId);
    if (!c) return;
    setSelectedId(c.id);
    if (g.kind === 'category') {
      setEditing(c);
      focusLater('#ec-en');
    } else focusLater(`[data-testid="emenu-admin-page-title-en-${g.page}"]`);
  });

  const cat = data.categories.find((c) => c.id === selectedId) ?? data.categories[0] ?? null;
  // 没保存的改动：与门店系统现在的不一样，也与这份草稿照着排的那一份不一样（菜品理顺第 2 批：版面里「从平板撤下」改了门店系统的页）
  const dirty = !!draft && !!cat && draft.id === cat.id && !samePages(draft.pages, cat.pages) && !samePages(draft.pages, draft.base);
  dirtyNow.current = dirty;
  // 刚保存或放弃完（不再有没保存的改动）：换到要看的那一份菜单
  const [, rerender] = useState(0);
  useEffect(() => {
    if (!dirty && shownMenu.current !== wantedMenu) rerender((n) => n + 1);
  });
  // 换了分类、或门店系统里这个分类变了而这边没有没保存的改动：照门店系统的来
  if (cat && (!draft || draft.id !== cat.id || (draft.version !== cat.version && !dirty))) {
    setDraft({ id: cat.id, version: cat.version, pages: cat.pages, base: cat.pages });
    setError(null);
  }
  if (!cat && draft) setDraft(null);

  const pages = draft && cat && draft.id === cat.id ? draft.pages : [];
  const setPages = (next: EmenuPageAdmin[]) => draft && setDraft({ ...draft, pages: next });
  // 这个分类能选的菜（菜品管理里上架的；默认按分类的餐段筛，@shared/emenu-dish-pool）
  // 电子菜单第 E4 批：分类没有自己的供应时段了，按这一页所在菜单管的餐段筛（菜单的「时间段」）
  const menuPeriods = menusQ.data?.menus.find((m) => m.id === cat?.menuId)?.periods;
  const pool = useMemo(() => emenuDishPool(data, menuPeriods ?? []), [data, menuPeriods]);
  const filter = menuPeriodFilter(menuPeriods ?? []);
  const periodText = filter ? filter.map((k) => MEAL_PERIOD_LABELS[k]).join('、') : null;
  /**
   * 选了菜品管理上架、还没配图文的菜：照菜品管理建一道图文（服务端按价目项目认：再点一次拿回同一道，不会建两份），再放进点的那个位置。
   * 放的时候按「现在」的草稿放，等的时候在别处的改动都留着；那一页等的时候被挪、删、改过就不放，提示再选一次（PR #514 审查 P1）。
   * 没收到结果的照原样再点一次就行，提示里写清楚
   */
  const pickItem = async (itemId: number, at: PendingSlot): Promise<void> => {
    try {
      const next = await api.post<EmenuAdmin & { dishId: number; created: boolean }>('/api/admin/emenu/dishes/from-item', { itemId });
      apply(next);
      if (placePendingDish(draftRef.current, at, next.dishId)) setDraft((d) => placePendingDish(d, at, next.dishId) ?? d);
      else {
        const name = next.dishes.find((d) => d.id === next.dishId)?.name ?? '这道菜';
        toast({ tone: 'info', title: `「${name}」已经能放上平板，但这一页在等的时候改过，没有放进去`, body: '再点一次那个位置选它（现在列表里就有）。' });
      }
    } catch (e) {
      if (e instanceof UncertainError) throw new Error(`${errorMessage(e)}：再点一次这道菜（同一道菜不会建两份）`);
      throw new Error(errorMessage(e));
    }
  };
  const patchPage = (i: number, patch: Partial<EmenuPageAdmin>) => setPages(pages.map((p, k) => (k === i ? { ...p, ...patch } : p)));
  const problems = pages.map(pageProblem);
  const stale = !!draft && !!cat && draft.id === cat.id && draft.version !== cat.version;

  // body：要存的页（点图片裁切的「保存」带上刚裁的那一页，与手上别的改动一起存）；成功返回 true
  const save = async (body: EmenuPageAdmin[] = pages): Promise<boolean> => {
    if (!cat || !draft) return false;
    setBusy(true);
    setError(null);
    try {
      const next = await api.put<EmenuAdmin>(`/api/admin/emenu/categories/${cat.id}/pages`, { version: draft.version, pages: body });
      const saved = next.categories.find((c) => c.id === cat.id);
      apply(next);
      if (saved) setDraft({ id: saved.id, version: saved.version, pages: saved.pages, base: saved.pages });
      toast({ tone: 'success', title: `「${cat.name}」的版面已保存`, body: '平板上 15 秒内跟上。' });
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  /**
   * 点图片裁切的「保存」（店主 2026-12-11）：裁切写进这一页，马上保存这个分类（手上别的改动一起存）。
   * 别的页有问题存不了：裁切留在手上、右边回到原来的样子，改好以后点「保存版面」。crop 为 null 是去掉这一页单独的裁切
   */
  const saveCrop = async (i: number, slot: string, crop: EmenuCrop | null): Promise<boolean> => {
    const next = pages.map((p, k) => {
      if (k !== i) return p;
      const crops = { ...p.crops };
      if (crop) crops[slot] = crop;
      else delete crops[slot];
      return { ...p, crops };
    });
    setPages(next);
    if (next.map(pageProblem).some(Boolean)) {
      setError('裁切已经放进这一页，但别的页还有问题：改好以后点「保存版面」。');
      return true;
    }
    return save(next);
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[250px_minmax(0,1fr)]">
      <div className="h-fit space-y-3">
        {menusQ.data && <MenuPicker data={menusQ.data} value={menuId} onChange={onMenu} disabled={dirty} />}
        {dirty && wantedMenu !== menuId && (
          <p className="px-1 text-[12.5px] text-clay" data-testid="emenu-admin-menu-held">
            这个分类的版面还没保存：先保存或放弃，再换菜单
          </p>
        )}
        <Button
          variant="secondary"
          className="min-h-11 w-full"
          icon={<ListPlus className="size-4" />}
          disabled={dirty}
          title={dirty ? '先保存或放弃现在这个分类的改动' : '在「菜单」里看这份菜单的待上平板、一键补进'}
          onClick={onOpenMenus}
          data-testid="emenu-admin-pending-open"
        >
          待上平板、要处理
        </Button>
        <Card className="p-3" data-testid="emenu-admin-categories">
          <div className="flex items-center justify-between px-1 pb-2">
            <p className="text-[13px] font-bold text-ink-2">分类</p>
            <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => setEditing('new')} data-testid="emenu-admin-category-new">
              新建
            </Button>
          </div>
          {data.categories.length === 0 && <p className="px-1 py-3 text-[13px] text-ink-3">还没有分类。先建一个（如「中式午餐」），再往里排页。</p>}
          <div className="flex flex-col gap-1">
            {data.categories.map((c) => {
              const on = c.id === cat?.id;
              return (
                <div key={c.id} className={cn('flex items-center gap-1 rounded-md border px-2.5 py-2', on ? 'border-pine bg-pine-tint' : 'border-transparent hover:bg-paper-2')}>
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left disabled:cursor-not-allowed"
                    disabled={dirty && !on}
                    title={dirty && !on ? '先保存或放弃现在这个分类的改动' : undefined}
                    onClick={() => setSelectedId(c.id)}
                    data-testid={`emenu-admin-category-${c.name}`}
                  >
                    <span className="flex items-center gap-1.5 text-[14px] font-bold">
                      <span className="truncate">{c.name}</span>
                      {!c.active && <Badge tone="clay">停用</Badge>}
                    </span>
                    <span className="block truncate text-[12px] text-ink-3">
                      {c.pages.length} 页{c.nameEn ? ` · ${c.nameEn}` : ''}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="rounded p-1.5 text-ink-3 hover:bg-card hover:text-ink"
                    aria-label={`修改分类 ${c.name}`}
                    onClick={() => setEditing(c)}
                    data-testid={`emenu-admin-category-edit-${c.name}`}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
          <p className="mt-3 px-1 text-[12px] leading-relaxed text-ink-3">
            平板顶栏按「排序」从小到大排分类；平板只显示现在这个时段（早、中、晚，在「设置」里改时间）的分类与全天的，别的时段的照「设置」里选的处理。
          </p>
        </Card>
      </div>

      <div className="min-w-0 space-y-4">
        {!cat ? (
          <Card className="p-8 text-center text-[14px] text-ink-3">左边新建一个分类，就可以开始排页了。</Card>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-[16px] font-bold">
                  {cat.name}
                  <span className="ml-2 text-[13px] font-semibold text-ink-3">{pages.length} 页</span>
                </p>
                <p className="text-[12.5px] text-ink-3">客人在平板上从第 1 页往后翻；一页放不满的位置空着。</p>
              </div>
              {data.rules.langSwitch && (
                <Segmented
                  ariaLabel="预览用哪种语言看"
                  size="sm"
                  value={previewLang}
                  onChange={setPreviewLang}
                  options={[
                    { value: 'zh', label: '预览：中文' },
                    { value: 'en', label: '预览：EN' },
                  ]}
                />
              )}
              {dirty && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setDraft({ id: cat.id, version: cat.version, pages: cat.pages, base: cat.pages });
                    setError(null);
                  }}
                  data-testid="emenu-admin-pages-reset"
                >
                  放弃改动
                </Button>
              )}
              <Button variant="primary" loading={busy} disabled={!dirty || problems.some(Boolean)} onClick={() => void save()} data-testid="emenu-admin-pages-save">
                保存版面
              </Button>
            </div>
            {stale && dirty && (
              <Notice tone="warning" title="这个分类刚被别人改过">
                你这边还有没保存的改动：保存会被拒绝。请记下改动，点「放弃改动」载入最新的再排。
              </Notice>
            )}
            {error && <Notice tone="error" title={error} data-testid="emenu-admin-pages-error" />}
            {pages.length === 0 && <Card className="p-8 text-center text-[14px] text-ink-3">这个分类还没有页。点下面的「加一页」。</Card>}
            <PreviewLang.Provider value={data.rules.langSwitch ? previewLang : 'zh'}>
              {pages.map((p, i) => (
                <PageCard
                  key={i}
                  index={i}
                  count={pages.length}
                  page={p}
                  category={cat}
                  data={data}
                  apply={apply}
                  problem={problems[i] ?? null}
                  onChange={(patch) => patchPage(i, patch)}
                  onMove={(d) => {
                    const next = [...pages];
                    const [x] = next.splice(i, 1);
                    next.splice(i + d, 0, x!);
                    setPages(next);
                  }}
                  onRemove={() => setPages(pages.filter((_, k) => k !== i))}
                  onPreview={() => setPreviewAt(i)}
                  onSaveCrop={(slot, crop) => saveCrop(i, slot, crop)}
                  dirty={dirty}
                  pool={pool}
                  periodText={periodText}
                  onPickItem={(itemId, at) => pickItem(itemId, { categoryId: cat.id, page: i, ...at })}
                />
              ))}
            </PreviewLang.Provider>
            <PagePreviewDialog
              open={previewAt !== null}
              onClose={() => setPreviewAt(null)}
              data={data}
              category={cat}
              pages={pages}
              start={previewAt ?? 0}
              lang={data.rules.langSwitch ? previewLang : 'zh'}
              dirty={dirty}
            />
            <Button
              variant="secondary"
              icon={<Plus className="size-4" />}
              disabled={pages.length >= EMENU_MAX_PAGES}
              onClick={() => setPages([...pages, { layout: pages.length === 0 ? 'cover' : 'duo_row', title: '', titleEn: '', dishIds: [], crops: {} }])}
              data-testid="emenu-admin-page-add"
            >
              加一页
            </Button>
          </>
        )}
      </div>

      <CategoryDialog
        target={editing}
        data={data}
        menuId={menuId}
        onClose={() => setEditing(null)}
        onSaved={(next, id) => {
          const saved = next.categories.find((c) => c.id === id);
          const before = data.categories.find((c) => c.id === id);
          // 自己刚改了这个分类的名称、时段：版本号跟着变，手上没保存的版面接着用新的版本号。
          // 手上的版面本来就是照旧版本排的（别人改过、还没载入最新的）：不跟，保存时照旧被拒，免得盖掉别人排的页
          if (saved && draft && draft.id === id && before && draft.version === before.version) setDraft({ ...draft, version: saved.version });
          apply(next);
          if (saved && !dirty) setSelectedId(saved.id);
        }}
      />
    </div>
  );
}

function PageCard({
  index,
  count,
  page,
  category,
  data,
  apply,
  problem,
  onChange,
  onMove,
  onRemove,
  onPreview,
  onSaveCrop,
  dirty,
  pool,
  periodText,
  onPickItem,
}: {
  index: number;
  count: number;
  page: EmenuPageAdmin;
  category: EmenuCategoryAdmin;
  data: EmenuAdmin;
  apply: Apply;
  problem: string | null;
  onChange: (patch: Partial<EmenuPageAdmin>) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
  onPreview: () => void;
  onSaveCrop: (slot: string, crop: EmenuCrop | null) => Promise<boolean>;
  /** 这个分类有没保存的改动 */
  dirty: boolean;
  /** 能选的菜（菜品管理里上架的，店主 2026-12-13） */
  pool: EmenuPoolEntry[];
  /** 这个分类的餐段（「午餐、晚餐」）；null 为全天 */
  periodText: string | null;
  /** 选了还没配图文的菜：建好图文再放进第 slot 个位置（snapshot 是点的时候这一页） */
  onPickItem: (itemId: number, at: { slot: number; snapshot: EmenuPageAdmin }) => Promise<void>;
}) {
  const info = emenuLayoutInfo(page.layout);
  const slots = Array.from({ length: info.slots }, (_, i) => page.dishIds[i] ?? null);
  // 工作台里新建/复制的自定义版式（WP7 + 2026-12-22 统一入口）：草稿与发布的版面里的；这一页用着、工作台里已经删了的也列上，不然下拉里选不中
  const grids = useMemo(() => {
    const list = data.grids ?? [];
    return isCustomEmenuLayout(page.layout) && !list.some((g) => g.key === page.layout) ? [...list, { key: page.layout, name: '已删掉的自定义版式', published: false }] : list;
  }, [data.grids, page.layout]);
  // 换了这个位置的菜：原来那道菜的图片的裁切不要了（店主 2026-12-11，withDishAt）
  const setSlot = (i: number, dishId: number | null) => {
    const next = withDishAt(page, i, dishId);
    onChange({ dishIds: next.dishIds, crops: next.crops });
  };
  // 点图片裁切（店主 2026-12-11）：正在裁哪个位置、裁成什么样（还没保存；预览跟着变）
  const [crop, setCrop] = useState<{ slot: string; value: EmenuCrop } | null>(null);
  const setCropValue = useCallback((value: EmenuCrop) => setCrop((c) => (c ? { ...c, value } : c)), []);
  // 换了版面或这一页挪走了：不再裁
  const cropFor = useRef(page.layout);
  if (cropFor.current !== page.layout) {
    cropFor.current = page.layout;
    if (crop) setCrop(null);
  }
  const shown = crop ? { ...page, crops: { ...page.crops, [crop.slot]: crop.value } } : page;
  const pageNo = index;
  const dishOf = new Map(data.dishes.map((d) => [d.id, d]));
  // 每道菜已经排在哪几页（选菜下拉里写「已在 …」，菜品理顺第 2 批 LS11）；「从平板撤下…」问一句再撤
  const placed = useMemo(() => placementsOf(data), [data]);
  const [withdrawing, setWithdrawing] = useState<EmenuDishAdmin | null>(null);
  return (
    <Card className="p-4" data-testid={`emenu-admin-page-${index}`}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="text-[14px] font-bold">第 {index + 1} 页</p>
        <Select
          fullWidth={false}
          className="w-[190px]"
          aria-label={`第 ${index + 1} 页的版面`}
          value={page.layout}
          onChange={(e) => {
            const layout = e.target.value as EmenuLayout;
            const n = emenuLayoutInfo(layout).slots;
            const kept = page.dishIds.slice(0, n);
            while (kept.length && kept.at(-1) === null) kept.pop();
            // 换了版面：图片位置不一样了，这一页的裁切都不要了
            onChange({ layout, dishIds: kept, crops: {}, ...(emenuLayoutInfo(layout).titled ? {} : { title: '', titleEn: '' }) });
          }}
          data-testid={`emenu-admin-page-layout-${index}`}
        >
          {EMENU_LAYOUTS.map((l) => (
            <option key={l} value={l}>
              {emenuLayoutInfo(l).label}（{emenuLayoutInfo(l).slots} 道）
            </option>
          ))}
          {grids.length > 0 && (
            <optgroup label="工作台里新建的">
              {grids.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.name}（{gridChoiceLabel(g)}）
                </option>
              ))}
            </optgroup>
          )}
        </Select>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-3">{info.hint}</span>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" icon={<ArrowUp className="size-3.5" />} disabled={index === 0} onClick={() => onMove(-1)} aria-label={`第 ${index + 1} 页往前挪`} />
          <Button size="sm" variant="ghost" icon={<ArrowDown className="size-3.5" />} disabled={index === count - 1} onClick={() => onMove(1)} aria-label={`第 ${index + 1} 页往后挪`} />
          <Button size="sm" variant="ghost" icon={<Eye className="size-3.5" />} onClick={onPreview} title="照平板点餐页的样子看这一页，能放大缩小" data-testid={`emenu-admin-page-preview-${index}`}>
            预览
          </Button>
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={onRemove} aria-label={`删掉第 ${index + 1} 页`} data-testid={`emenu-admin-page-remove-${index}`} />
        </div>
      </div>
      <div className="flex flex-wrap items-start gap-4">
        <PagePreview
          page={shown}
          pageNo={pageNo}
          category={category}
          data={data}
          scale={0.4}
          index={index}
          activeSlot={crop?.slot ?? null}
          onPhoto={(slot) => setCrop({ slot, value: startCrop(page, pageNo, category, data, slot) })}
        />
        {crop ? (
          <PageCropPanel
            index={index}
            page={page}
            pageNo={pageNo}
            category={category}
            data={data}
            slot={crop.slot}
            value={crop.value}
            onChange={setCropValue}
            onCancel={() => setCrop(null)}
            onSave={async (value) => {
              const ok = await onSaveCrop(crop.slot, value);
              if (ok) setCrop(null);
              return ok;
            }}
            othersDirty={dirty}
          />
        ) : (
          <div className="min-w-[240px] flex-1 space-y-2.5">
            {info.titled && (
              <div className="grid grid-cols-2 gap-2">
                <Field label="竖排小标题" hint="最多 8 个字，如「精品推荐」">
                  <Input value={page.title} maxLength={8} onChange={(e) => onChange({ title: e.target.value })} data-testid={`emenu-admin-page-title-${index}`} />
                </Field>
                <Field label="小标题的英文" hint="如 BEST SELLERS">
                  <Input value={page.titleEn} maxLength={24} onChange={(e) => onChange({ titleEn: e.target.value })} data-testid={`emenu-admin-page-title-en-${index}`} />
                </Field>
              </div>
            )}
            {/* 菜从哪来（店主 2026-12-13《品牌部菜单需求》第 1 条）：菜品管理里上架的；这一页按分类的餐段筛 */}
            <p className="flex items-start gap-1.5 text-[12px] leading-relaxed text-ink-3" data-testid={`emenu-admin-dish-source-${index}`}>
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                菜来自「后台 → 餐饮 → 菜品管理」里上架的菜{periodText ? `，默认只列${periodText}卖的` : ''}。没找到的先去
                <a href={DISH_ADMIN_PATH} target="_blank" rel="noreferrer" className="mx-0.5 font-semibold text-pine hover:underline">
                  菜品管理
                </a>
                上架，上架以后这里自动出现，不用刷新。
              </span>
            </p>
            {slots.map((dishId, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="w-[52px] shrink-0 text-[12.5px] font-semibold text-ink-3">位置 {i + 1}</span>
                <DishSlotPicker
                  label={`第 ${index + 1} 页位置 ${i + 1}`}
                  testId={`emenu-admin-slot-${index}-${i}`}
                  value={dishId}
                  picked={dishId !== null ? dishOf.get(dishId) : undefined}
                  pool={pool}
                  periodText={periodText}
                  placed={placed}
                  onChange={(id) => setSlot(i, id)}
                  onPickItem={(itemId) => onPickItem(itemId, { slot: i, snapshot: page })}
                  onWithdraw={setWithdrawing}
                />
              </div>
            ))}
            <DishDeleteDialog
              target={withdrawing}
              data={data}
              onClose={() => setWithdrawing(null)}
              apply={(next) => {
                apply(next);
                setWithdrawing(null);
              }}
            />
            {problem && (
              <p className="text-[12.5px] font-semibold text-clay" data-testid={`emenu-admin-page-problem-${index}`}>
                {problem}
              </p>
            )}
            <p className="text-[12px] text-ink-3">点左边预览里的图片可以裁切（拖动、放大、定焦点）。</p>
          </div>
        )}
      </div>
    </Card>
  );
}

function CategoryDialog({
  target,
  data,
  menuId,
  onClose,
  onSaved,
}: {
  target: EmenuCategoryAdmin | 'new' | null;
  data: EmenuAdmin;
  /** 新建的分类建在哪一份菜单里（电子菜单第 E2 批）；没有菜单的库（升级前）不带 */
  menuId: number | null;
  onClose: () => void;
  onSaved: (next: EmenuAdmin, id: number) => void;
}) {
  const toast = useToast();
  const existing = target && target !== 'new' ? target : null;
  const [name, setName] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [sortOrder, setSortOrder] = useState('0');
  const [active, setActive] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<typeof target>(null);
  if (target !== last) {
    setLast(target);
    setName(existing?.name ?? '');
    setNameEn(existing?.nameEn ?? '');
    setSortOrder(String(existing?.sortOrder ?? data.categories.reduce((m, c) => Math.max(m, c.sortOrder), 0) + 10));
    setActive(existing?.active ?? true);
    setError(null);
  }

  const save = async () => {
    const order = Number(sortOrder);
    if (!Number.isInteger(order)) return setError('排序请填整数（小的排在前面）');
    setBusy(true);
    setError(null);
    try {
      const body = { name, nameEn, sortOrder: order, active };
      const next = existing
        ? await api.put<EmenuAdmin>(`/api/admin/emenu/categories/${existing.id}`, { ...body, version: existing.version })
        : await api.post<EmenuAdmin>('/api/admin/emenu/categories', { ...body, ...(menuId !== null ? { menuId } : {}) });
      const id = existing?.id ?? next.categories.find((c) => (menuId === null || c.menuId === undefined || c.menuId === menuId) && c.name.trim().toLowerCase() === name.trim().toLowerCase())?.id ?? 0;
      onSaved(next, id);
      toast({ tone: 'success', title: existing ? '分类已保存' : `已新建分类「${name.trim()}」` });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      title={existing ? '修改分类' : '新建分类'}
      description="分类显示在平板的顶栏；封面页用分类的名称做大标题。"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={busy} onClick={save} data-testid="emenu-admin-category-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="名称" htmlFor="ec-name" hint="最多 16 个字">
            <Input id="ec-name" value={name} maxLength={16} onChange={(e) => setName(e.target.value)} data-autofocus />
          </Field>
          <Field label="英文名" htmlFor="ec-en" hint="如 CHINESE LUNCH。平板顶栏一格大约放得下 16 个字母（分类多时更少），再长的整排缩小一点，还放不下的末尾显示「…」">
            <Input id="ec-en" value={nameEn} maxLength={32} onChange={(e) => setNameEn(e.target.value)} />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="排序" htmlFor="ec-sort" hint="小的排在前面">
            <Input id="ec-sort" inputMode="numeric" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} />
          </Field>
          {existing && (
            <Field label="状态" hint="停用后平板上不显示，排好的页留着">
              <Segmented
                ariaLabel="分类状态"
                value={active ? 'on' : 'off'}
                onChange={(v) => setActive(v === 'on')}
                className="w-full"
                options={[
                  { value: 'on', label: '启用' },
                  { value: 'off', label: '停用' },
                ]}
              />
            </Field>
          )}
        </div>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

// ───────────────────────── 图片 ─────────────────────────

/** 一张图：缩略图 + 换一张 / 去掉；10 MB 内 JPG/PNG/WebP 原图直传，不降清晰度 */
function ImageSlot({ label, hint, imageId, onChange, testId }: { label: string; hint: string; imageId: number | null; onChange: (id: number | null) => void; testId: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const img = await api.post<{ id: number }>('/api/admin/emenu/images', await dishImagePayload(file), { timeoutMs: 60_000 });
      onChange(img.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const url = emenuImageUrl(imageId);
  return (
    <div className="flex items-start gap-3">
      <div className="flex h-[84px] w-[112px] shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-paper-2 text-[12px] text-ink-4">
        {url ? <img src={url} alt="" className="size-full object-cover" data-testid={`${testId}-img`} /> : '没有图片'}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold text-ink-2">{label}</p>
        <p className="text-[12px] text-ink-3">{hint}</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          <Button size="sm" variant="secondary" loading={busy} icon={<ImagePlus className="size-3.5" />} onClick={() => input.current?.click()}>
            {url ? '换一张' : '上传'}
          </Button>
          {url && (
            <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => onChange(null)}>
              去掉
            </Button>
          )}
        </div>
        {error && <p className="mt-1 text-[12.5px] font-medium text-clay">{error}</p>}
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} data-testid={testId} />
      </div>
    </div>
  );
}

// ───────────────────────── 设置 ─────────────────────────

/** 选项（忌口、起菜方式）：一个个小块，能删、能加 */

function SettingsTab({ data, apply }: { data: EmenuAdmin; apply: Apply }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<EmenuRules | null>(null);
  const [rev, setRev] = useState('');
  const [idleText, setIdleText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const same = (a: EmenuRules, b: EmenuRules) => JSON.stringify(a) === JSON.stringify(b);
  const dirtyNow = !!draft && !same(draft, data.rules);
  // 「英文还缺」里点了去补（8.1.6）：光标放到那个选项、那一段的英文
  useEnFocus(['option'], (g) => focusLater(`[data-testid="emenu-admin-option-en-${CSS.escape(g.label)}"]`));
  // 门店系统里的设置变了、这边没有没保存的改动：照门店系统的来
  if (!draft || (rev !== data.rulesRev && !dirtyNow)) {
    setDraft(data.rules);
    setRev(data.rulesRev);
    setIdleText(null);
  }
  if (!draft) return <Skeleton className="h-64" />;
  const set = (patch: Partial<EmenuRules>) => setDraft({ ...draft, ...patch });
  const idle = idleText === null ? draft.idleMinutes : idleText.trim() === '' ? NaN : Number(idleText);
  const idleOk = Number.isInteger(idle) && idle >= 0 && idle <= EMENU_MAX_IDLE_MINUTES;
  const worst = emenuNoteWorstCase(draft.avoidOptions, draft.serveOptions);
  const noteOk = worst <= EMENU_MAX_NOTE;
  const optionSet = new Set([...draft.avoidOptions, ...draft.serveOptions]);
  const next: EmenuRules = {
    ...draft,
    idleMinutes: idleOk ? idle : draft.idleMinutes,
    optionsEn: Object.fromEntries(
      Object.entries(draft.optionsEn)
        .filter(([k, v]) => optionSet.has(k) && v.trim())
        .map(([k, v]) => [k, v.trim()]),
    ),
  };
  const dirty = !same(next, data.rules);
  const stale = rev !== data.rulesRev;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // 只交改过的项：别人同时改了别的项不会被盖掉（门店系统在规则锁里合并，版本对不上拒绝）
      const patch: Partial<EmenuRules> = {};
      for (const k of Object.keys(next) as (keyof EmenuRules)[]) {
        if (JSON.stringify(next[k]) !== JSON.stringify(data.rules[k])) Object.assign(patch, { [k]: next[k] });
      }
      const saved = await api.put<EmenuAdmin>('/api/admin/emenu/rules', { rev, ...patch });
      apply(saved);
      setDraft(saved.rules);
      setRev(saved.rulesRev);
      setIdleText(null);
      await qc.invalidateQueries({ queryKey: qk.session });
      toast({ tone: 'success', title: '电子菜单的设置已保存', body: '平板上 15 秒内跟上。' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const row = (label: string, hint: ReactNode, control: ReactNode, pending = false, top = false) => (
    <div className={cn('flex flex-wrap gap-x-4 gap-y-2 py-3.5', top ? 'items-start' : 'items-center')}>
      <div className="min-w-[220px] flex-1">
        <p className="flex items-center gap-2 text-[14px] font-bold">
          {label}
          {pending && <PendingBadge title="先按常见做法定的默认，待店主确认（PENDING_DECISIONS.md「8.0.10」「8.0.13」「8.0.15」「8.1.5」）" />}
        </p>
        <p className="text-[12.5px] leading-relaxed text-ink-3">{hint}</p>
      </div>
      {control}
    </div>
  );

  return (
    <Card className="p-5" data-testid="emenu-admin-settings">
      <SectionTitle
        aside={
          data.rulesUpdatedAt ? (
            <span className="text-[12px] text-ink-3">
              上次保存：{data.rulesUpdatedBy ?? '—'} · {formatDateTime(data.rulesUpdatedAt)}
            </span>
          ) : (
            <Badge>都是默认值</Badge>
          )
        }
      >
        平板的显示
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3" data-testid="emenu-admin-ops-moved">
        平板点餐开关、点单密码、自助餐区、忌口与起菜方式在「
        <Link to="/admin/dining/settings" className="font-semibold text-pine underline underline-offset-2">
          餐饮 → 餐饮设置
        </Link>
        」里改（菜单配置第 1 批起，要「餐饮设置」权限）；这里是版面、中英、动效这些显示上的。
      </p>
      <div className="mt-1 divide-y divide-line/70">
        {row(
          '起始页的氛围大图',
          '平板待机时整屏的那张图（设计稿「起始页」）。没传时是浅灰底。建议横图、4:3。',
          <div className="w-full max-w-[420px]">
            <ImageSlot label="氛围大图" hint="支持 JPG、PNG、WebP 原图直传，单张最大 10 MB" imageId={draft.coverImageId} onChange={(id) => set({ coverImageId: id })} testId="emenu-admin-cover" />
          </div>,
          false,
          true,
        )}
        {row(
          '起始页底部的版权行',
          `最多 ${EMENU_MAX_FOOTER} 个字；留空不显示。`,
          <Input fullWidth={false} className="w-full max-w-[420px]" aria-label="版权行" value={draft.footerText} maxLength={EMENU_MAX_FOOTER} onChange={(e) => set({ footerText: e.target.value })} />,
        )}
        {row(
          '版权行的英文',
          `切到 EN 时显示（英文页面不留中文）。留空就用上面那一行去掉汉字、「汤崎」写成 TANGQI：${emenuFooterEn(draft.footerText, '') || '（空）'}`,
          <Input
            fullWidth={false}
            className="w-full max-w-[420px]"
            aria-label="版权行的英文"
            value={draft.footerTextEn}
            maxLength={EMENU_MAX_FOOTER}
            placeholder={emenuFooterEn(draft.footerText, '')}
            onChange={(e) => set({ footerTextEn: e.target.value })}
            data-testid="emenu-admin-footer-en"
          />,
        )}
        {row(
          '中英切换',
          '开启后平板的起始页与顶栏有一个中英切换的图标（中文时显示 En、英文时显示中），外宾点一下整套页面换成英文，页面上不留中文（英文在「餐饮 → 菜品管理」每道菜的「图文」里录；没录英文的菜名、分类仍显示中文，没录英文的介绍、小标题不显示）。关闭后页面只有中文。',
          <Segmented
            ariaLabel="中英切换"
            value={draft.langSwitch ? 'on' : 'off'}
            onChange={(v) => set({ langSwitch: v === 'on' })}
            options={[
              { value: 'off', label: '关闭' },
              { value: 'on', label: '开启' },
            ]}
          />,
          true,
        )}
        {draft.langSwitch &&
          row(
            '忌口、起菜方式的英文',
            '切到 EN 时备注里显示的英文；进厨房的仍是中文。灰字是系统自带的写法，要换才填；没有自带、也没填的显示中文。',
            <div className="grid w-full max-w-[520px] gap-2 sm:grid-cols-2" data-testid="emenu-admin-options-en">
              {[...draft.avoidOptions, ...draft.serveOptions].map((o) => (
                <label key={o} className="flex items-center gap-2 text-[13px] font-semibold">
                  <span className="w-[84px] shrink-0 truncate">{o}</span>
                  <Input
                    className="h-9"
                    aria-label={`「${o}」的英文`}
                    data-testid={`emenu-admin-option-en-${o}`}
                    value={draft.optionsEn[o] ?? ''}
                    maxLength={EMENU_MAX_OPTION_EN}
                    placeholder={EMENU_OPTION_EN[o] ?? '（显示中文）'}
                    onChange={(e) => {
                      const next = { ...draft.optionsEn };
                      if (e.target.value.trim()) next[o] = e.target.value;
                      else delete next[o];
                      set({ optionsEn: next });
                    }}
                  />
                </label>
              ))}
              {draft.avoidOptions.length + draft.serveOptions.length === 0 && <span className="text-[13px] text-ink-3">没有选项</span>}
            </div>,
            true,
            true,
          )}
        {row(
          '动效',
          '「丰富」：页面进入放大、退出缩小，翻页带惯性与回弹，菜品与分类有轻微的光影（平板系统设了「减少动态效果」时自动不放）。老平板觉得卡可以改成「简洁」。',
          <Segmented
            ariaLabel="动效"
            value={draft.motion ? 'rich' : 'simple'}
            onChange={(v) => set({ motion: v === 'rich' })}
            options={[
              { value: 'rich', label: '丰富' },
              { value: 'simple', label: '简洁' },
            ]}
          />,
          true,
        )}
        {row(
          '字与按钮的大小',
          '「放大」（默认）：菜名、介绍、价格、加号、顶栏、订单抽屉与弹窗都大一档，位置重新排过，看得清、好点。「设计稿原样」：照设计师量的像素，字比较小。',
          <Segmented
            ariaLabel="字与按钮的大小"
            value={draft.textSize}
            onChange={(v) => set({ textSize: v })}
            options={[
              { value: 'large', label: '放大' },
              { value: 'design', label: '设计稿原样' },
            ]}
          />,
          true,
        )}
        {row(
          '多久没人动锁回选桌页',
          '客人页这么久没人动就锁回选桌页；没下单的菜按桌留在这台平板上 3 小时，服务员再点这张桌接着点时还在。填 0 为不自动锁。',
          <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            <Input
              fullWidth={false}
              className="w-[90px]"
              type="number"
              inputMode="numeric"
              min={0}
              max={EMENU_MAX_IDLE_MINUTES}
              aria-label="多少分钟没人动锁回选桌页"
              value={idleText ?? String(draft.idleMinutes)}
              invalid={!idleOk}
              onChange={(e) => setIdleText(e.target.value)}
              data-testid="emenu-admin-idle"
            />
            <span className="text-[13px] text-ink-2">分钟（默认 {DEFAULT_EMENU_RULES.idleMinutes}）</span>
          </span>,
          true,
        )}
      </div>
      {!idleOk && <Notice tone="error" className="mt-3" title={`分钟数请填 0–${EMENU_MAX_IDLE_MINUTES} 的整数`} />}
      {!noteOk && (
        <Notice tone="error" className="mt-3" title="忌口与起菜方式的选项加起来太长了">
          全选上再写满 30 个字的自定义备注要放进 {EMENU_MAX_NOTE} 个字里（现在最长 {worst} 个字）。请减少或缩短选项。
        </Notice>
      )}
      {stale && dirty && (
        <Notice tone="warning" className="mt-3" title="设置刚被别人改过">
          保存会被拒绝。请记下你的改动，点「放弃改动」载入最新的再改。
        </Notice>
      )}
      {error && <Notice tone="error" className="mt-3" title={error} data-testid="emenu-admin-settings-error" />}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        {dirty && (
          <Button
            variant="secondary"
            onClick={() => {
              setDraft(data.rules);
              setRev(data.rulesRev);
              setIdleText(null);
              setError(null);
            }}
          >
            放弃改动
          </Button>
        )}
        <Button variant="primary" loading={busy} disabled={!dirty || !idleOk || !noteOk} onClick={save} data-testid="emenu-admin-settings-save">
          保存设置
        </Button>
      </div>
    </Card>
  );
}
