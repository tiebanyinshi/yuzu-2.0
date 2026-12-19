// 后台「房间 → 房型与房价」（店主 2026-12-15 从「空间台账 → 房态房型」搬来，FJ1；8.1.15 / 8.1.16，docs/ROOM_CENTER_V8115.md 第 7.4 节）：房态页按房型分页签，房型在这里配。
// 店主 2026-12-10（docs/CRM_ROOM_FLOW.md 第 22 节）改成左树右详情：板块（康美养生 / 休闲娱乐）→ 大类 → 房型 → 房间逐级看、增删查改，
// 休闲娱乐下另有「台位 → 业态 → 台位」（PS5、台球、乒乓球、足球……按台开的，不归房型）；有空间却没归到房型的、停用的房型各一个节点。
// 树按 GET /api/admin/room-categories 搭（@shared/room-tree，与单元用例共用）；右边的详情与写入在 RoomTreePanels：
// 房型的名称、大类、板块、类别、业态、开头字母、排序在「修改」（CategoryDialog）；房间改房号、归哪个房型、修改详情（空间台账同一个对话框）、停用。
// 一种业态同时只归一个在用的房型，或是台位；修改都带着看到的版本号，刚被别人改过的拒绝。
// 有空间、却没归到房型的业态照旧列在最上面，就地整批归进一个房型，或用它新建一个房型（店主 2026-12-10 第 18 节）。
// 「批量建房间」（店主 2026-11-24 / 2026-12-02，RoomCountDialog）、「房间显示名」（8.3.11，RoomNamesDialog）、「点单开关」（8.2.37，RoomOrderSwitchDialog）照旧。
// 店主 2026-12-11：「空间」页签删了，台账一栏（几个在用、停用的空间，SpaceLedgerBar）与「新建空间」挪到这张卡片的上面。
// 店主 2026-12-14 瘦身（docs/SPACES.md 第 15 节）：「导出空间清单」去掉（要导出用「导入 → 导出现有房型」，KT6），说明压成一句。
// 键盘：树上 ↑↓ 走、→ 展开 / 进下一级、← 收起 / 回上一级、Home / End、回车或空格展开收起（WAI-ARIA 树的做法）。

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Plus } from 'lucide-react';
import { categoryProblem, MAX_CATEGORY_NAME, MAX_CATEGORY_TYPES, roomKindOf, type RoomCategoriesAdmin, type RoomCategory } from '@shared/room-center';
import { buildRoomTree, filterRoomTree, roomTreePath, visibleRoomTree, type RoomTreeNode } from '@shared/room-tree';
import type { SpaceLedger } from '@shared/spaces';
import { api, errorMessage } from '../../lib/api';
import { prefersReducedMotion } from '../../lib/motion';
import { cn } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Button, Card, Input, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';
import { useInvalidateSpaces, useSpaceLedger } from '../spaces/queries';
import { CategoryDialog } from './RoomCategoryDialog';
import { RoomCountDialog } from './RoomCountDialog';
import { RoomNamesDialog } from './RoomNamesDialog';
import { OrderSwitchDialog } from './RoomOrderSwitchDialog';
import { FeePlanDialog } from './RoomFeePlanDialog';
import { HotelTypeDialog } from './RoomHotelBlock';
import { ChildList, countText, NodeDetail, RecodeDialog, secondaryText, type TreeDialog, type TreeSaved } from './RoomTreePanels';
import { SpaceDialog } from './SpacesSection';
import { SpaceLedgerBar } from './SpaceLedgerBar';

const KEY = ['admin', 'room-categories'] as const;

/** 默认展开的：板块、大类、台位（看得到房型与台位的业态）；房型、业态默认收起 */
const openByDefault = (n: RoomTreeNode) => n.kind === 'dept' || n.kind === 'group' || n.kind === 'tables';

export function RoomCategoriesCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<RoomCategoriesAdmin>('/api/admin/room-categories') });
  const ledger = useSpaceLedger();
  const invalidateSpaces = useInvalidateSpaces();
  const [selected, setSelected] = useState<string | null>(null);
  // 与默认展开相反的节点（点过展开 / 收起的）
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<TreeDialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = useRef(new Map<string, HTMLLIElement>());
  const detailRef = useRef<HTMLDivElement>(null);
  const tree = useMemo(() => (q.data ? buildRoomTree(q.data) : []), [q.data]);
  const shown = useMemo(() => filterRoomTree(tree, query), [tree, query]);
  const filtering = query.trim() !== '';
  const isOpen = (n: RoomTreeNode) => n.children.length > 0 && (filtering || openByDefault(n) !== toggled.has(n.id));
  const openIds = useMemo(() => {
    const ids = new Set<string>();
    const walk = (list: readonly RoomTreeNode[]) => {
      for (const n of list) {
        if (n.children.length > 0 && (filtering || openByDefault(n) !== toggled.has(n.id))) {
          ids.add(n.id);
          walk(n.children);
        }
      }
    };
    walk(shown);
    return ids;
  }, [shown, toggled, filtering]);
  const visible = visibleRoomTree(shown, openIds);
  const path = selected ? roomTreePath(tree, selected) : [];
  const node = path.at(-1) ?? null;
  const tabbable = visible.some((x) => x.node.id === selected) ? selected : (visible[0]?.node.id ?? null);

  // 选中的换了（树上点、方向键、详情里点下一级）：滚到看得见。
  // 手机、窄屏上详情排在树上面：树上点到房间（没有下一级的）改为滚上去看详情
  const toDetail = useRef(false);
  useEffect(() => {
    if (toDetail.current) {
      toDetail.current = false;
      detailRef.current?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    } else if (selected) items.current.get(selected)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const toggle = (id: string) =>
    setToggled((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  /** 选中一项，一路的父节点都展开（详情里点下一级、新建以后跳过去） */
  const reveal = (id: string) => {
    const ancestors = roomTreePath(tree, id).slice(0, -1);
    setToggled((prev) => {
      const next = new Set(prev);
      for (const a of ancestors) {
        if (openByDefault(a)) next.delete(a.id);
        else next.add(a.id);
      }
      return next;
    });
    setSelected(id);
  };
  /** 树上点一项：选中；已经选中的再点展开 / 收起，没展开的顺手展开 */
  const pick = (n: RoomTreeNode) => {
    if (selected === n.id || (n.children.length > 0 && !isOpen(n))) {
      if (n.children.length > 0 && !filtering) toggle(n.id);
    }
    toDetail.current = n.id !== selected && n.children.length === 0 && !!window.matchMedia?.('(max-width: 1023.98px)').matches;
    setSelected(n.id);
  };
  const focusItem = (id: string) => {
    setSelected(id);
    items.current.get(id)?.focus();
  };
  const onTreeKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const i = visible.findIndex((x) => x.node.id === tabbable);
    const cur = visible[i];
    if (!cur) return;
    const n = cur.node;
    switch (e.key) {
      case 'ArrowDown':
        if (visible[i + 1]) focusItem(visible[i + 1]!.node.id);
        break;
      case 'ArrowUp':
        if (visible[i - 1]) focusItem(visible[i - 1]!.node.id);
        break;
      case 'Home':
        focusItem(visible[0]!.node.id);
        break;
      case 'End':
        focusItem(visible.at(-1)!.node.id);
        break;
      case 'ArrowRight':
        if (n.children.length > 0) {
          if (!openIds.has(n.id)) toggle(n.id);
          else focusItem(n.children[0]!.id);
        }
        break;
      case 'ArrowLeft':
        if (openIds.has(n.id) && !filtering) toggle(n.id);
        else if (cur.parent) focusItem(cur.parent);
        break;
      case 'Enter':
      case ' ':
        if (n.children.length > 0 && !filtering) toggle(n.id);
        setSelected(n.id);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const saved: TreeSaved = (data, also) => {
    qc.setQueryData(KEY, data);
    void qc.invalidateQueries({ queryKey: ['room-center'] });
    if (also === 'spaces') void invalidateSpaces();
    if (also === 'tables') {
      void qc.invalidateQueries({ queryKey: ['admin', 'usage-rules'] });
      void qc.invalidateQueries({ queryKey: ['usages'] });
    }
  };
  /** 空间台账写完（停用、改房号）：台账、房型、房态一起刷新 */
  const ledgerSaved = async (l?: SpaceLedger) => {
    await invalidateSpaces(l);
  };
  const defaults = async () => {
    setBusy(true);
    setError(null);
    try {
      saved(await api.post<RoomCategoriesAdmin>('/api/admin/room-categories/defaults'));
      toast({ tone: 'success', title: '已按默认建好房型' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  /** 没归到房型的业态加进一个房型（照改房型：带版本号，别的几样不动） */
  const assign = async (type: string, c: RoomCategory) => {
    setAssigning(type);
    setError(null);
    try {
      saved(
        await api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/${c.id}`, {
          name: c.name,
          source: c.source,
          businessTypes: [...c.businessTypes, type],
          sortOrder: c.sortOrder,
          active: c.active,
          version: c.version,
        }),
      );
      toast({ tone: 'success', title: `「${type}」归到了房型「${c.name}」` });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAssigning(null);
    }
  };
  if (q.isPending) return <Skeleton className="h-48" />;
  if (q.isError && !q.data) return <LoadFailed title="房型没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const d = q.data!;
  const close = () => setDialog(null);
  const space = dialog?.kind === 'space' ? ledger.data?.spaces.find((s) => s.id === dialog.spaceId) : undefined;
  return (
    <Card className="space-y-4 p-5" data-testid="room-categories">
      <div className="flex flex-wrap items-center gap-3">
        <SectionTitle className="flex-1">房型与房间</SectionTitle>
        <Button variant="secondary" icon={<Plus className="size-4" />} className="h-11" onClick={() => setDialog({ kind: 'space-new' })} disabled={!ledger.data} data-testid="spaces-new">
          新建空间
        </Button>
        <Button variant="primary" icon={<Plus className="size-4" />} className="h-11" onClick={() => setDialog({ kind: 'category', category: null })} data-testid="room-category-new">
          新建房型
        </Button>
      </div>
      {ledger.data ? <SpaceLedgerBar ledger={ledger.data} onOpen={(spaceId) => setDialog({ kind: 'space', spaceId })} /> : ledger.isError ? null : <Skeleton className="h-6" />}
      <p className="text-[13px] text-ink-2">左边点开：板块 → 大类 → 房型 → 房间（休闲娱乐下的「台位」是台球、PS5 这些按台开的）；右边看详情、就地改。</p>
      {d.unmapped.length > 0 && (
        <Notice tone="warning" title="这些业态的房间还没归到房型：房态页上只在「全部」里，没有页签" data-testid="room-categories-unmapped">
          <ul className="mt-2 space-y-2 text-ink">
            {d.unmapped.map((t) => {
              const fits = d.categories.filter((c) => c.active && c.businessTypes.length < MAX_CATEGORY_TYPES && categoryProblem(c.source, [...c.businessTypes, t]) === null);
              return (
                <li key={t} className="flex flex-wrap items-center gap-2" data-testid={`room-unmapped-${t}`}>
                  <span className="min-w-24 text-[14px] font-bold">{t}</span>
                  <span className="num text-[13px] text-ink-2">{d.businessTypes.find((x) => x.type === t)?.spaces ?? 0} 间</span>
                  <Select
                    fullWidth={false}
                    className="w-52"
                    value=""
                    disabled={assigning !== null || fits.length === 0}
                    aria-label={`把「${t}」归到哪个房型`}
                    onChange={(e) => {
                      const c = fits.find((x) => String(x.id) === e.target.value);
                      if (c) void assign(t, c);
                    }}
                    data-testid={`room-unmapped-assign-${t}`}
                  >
                    <option value="">{fits.length ? '归到房型…' : '没有对得上的房型'}</option>
                    {fits.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant="secondary"
                    className="h-11"
                    onClick={() =>
                      setDialog({ kind: 'category', category: null, preset: { name: [...t].slice(0, MAX_CATEGORY_NAME).join(''), source: roomKindOf(t, d.usageTypes), businessTypes: [t] } })
                    }
                    data-testid={`room-unmapped-new-${t}`}
                  >
                    用它新建房型
                  </Button>
                </li>
              );
            })}
          </ul>
        </Notice>
      )}
      {error && <Notice tone="error" title={error} />}
      {d.categories.length === 0 && (
        <EmptyState
          art="calm"
          title="还没有房型"
          description="按默认建一份（按摩房、足浴房、SPA 房、休息大厅、宠物轰趴房、派对房、娱乐室、客房），再按门店的实际情况改。"
          action={
            <Button variant="secondary" className="h-11" loading={busy} onClick={() => void defaults()} data-testid="room-category-defaults">
              按默认建房型
            </Button>
          }
        />
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(17rem,22rem)_minmax(0,1fr)]" data-testid="room-category-list">
        <div className="space-y-2">
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜房号、房型、业态"
            aria-label="搜房号、房型、业态"
            className="h-11"
            data-testid="room-tree-search"
          />
          <div className="rounded-lg border border-line p-1.5 lg:max-h-[calc(100dvh-14rem)] lg:overflow-y-auto">
            {shown.length === 0 ? (
              <p className="px-3 py-6 text-center text-[13px] text-ink-3">没有对得上「{query.trim()}」的</p>
            ) : (
              <ul role="tree" aria-label="房型与房间" onKeyDown={onTreeKey}>
                <TreeBranch
                  nodes={shown}
                  level={1}
                  ctx={{
                    openIds,
                    selected,
                    tabbable,
                    onPick: pick,
                    onToggle: (id) => !filtering && toggle(id),
                    setRef: (id, el) => {
                      if (el) items.current.set(id, el);
                      else items.current.delete(id);
                    },
                  }}
                />
              </ul>
            )}
          </div>
        </div>
        <div ref={detailRef} className={cn('min-w-0 scroll-mt-4 rounded-lg border border-line p-4 lg:sticky lg:top-4', node && 'max-lg:order-first')}>
          {node ? (
            <NodeDetail key={node.id} d={d} node={node} ledger={ledger.data} onSelect={reveal} open={setDialog} onSaved={saved} onLedger={ledgerSaved} />
          ) : (
            <section className="space-y-4" data-testid="room-tree-detail">
              <p className="text-[13px] text-ink-2">点左边的一项看详情、改；或从这里进去。</p>
              <ChildList title="房型与房间" nodes={tree} onSelect={reveal} empty="还没有房型" />
            </section>
          )}
        </div>
      </div>
      {dialog?.kind === 'category' && (
        <CategoryDialog
          admin={d}
          category={dialog.category}
          preset={dialog.preset}
          onClose={close}
          onSaved={(next) => {
            const fresh = next.categories.find((c) => !d.categories.some((o) => o.id === c.id));
            saved(next);
            // 新建的跳过去（树上展开到它）
            if (fresh) reveal(`cat:${fresh.id}`);
          }}
        />
      )}
      {dialog?.kind === 'count' && (
        <RoomCountDialog category={dialog.target} noun={dialog.noun} hotelCategoryId={dialog.hotelCategoryId} counts={new Map(d.businessTypes.map((x) => [x.type, x.spaces]))} onClose={close} />
      )}
      {dialog?.kind === 'hotel-type' && d.categories.some((c) => c.id === dialog.categoryId) && (
        <HotelTypeDialog d={d} category={d.categories.find((c) => c.id === dialog.categoryId)!} onClose={close} onSaved={saved} />
      )}
      {dialog?.kind === 'names' && <RoomNamesDialog category={{ name: dialog.name }} spaceIds={dialog.spaceIds} onClose={close} />}
      {dialog?.kind === 'switch' && d.categories.some((c) => c.id === dialog.categoryId) && (
        <OrderSwitchDialog admin={d} category={d.categories.find((c) => c.id === dialog.categoryId)!} onClose={close} onSaved={saved} />
      )}
      {dialog?.kind === 'fee' && d.categories.some((c) => c.id === dialog.categoryId) && (
        <FeePlanDialog category={d.categories.find((c) => c.id === dialog.categoryId)!} plan={d.feePlans.find((p) => p.categoryId === dialog.categoryId) ?? null} onClose={close} onSaved={saved} />
      )}
      {dialog?.kind === 'space' && space && ledger.data && <SpaceDialog target={space} ledger={ledger.data} onClose={close} />}
      {dialog?.kind === 'space-new' && ledger.data && <SpaceDialog target="new" ledger={ledger.data} onClose={close} />}
      {dialog?.kind === 'recode' && (
        <RecodeDialog space={dialog.space} version={ledger.data?.spaces.find((s) => s.id === dialog.space.spaceId)?.version ?? null} onClose={close} onDone={ledgerSaved} />
      )}
    </Card>
  );
}

interface TreeCtx {
  openIds: ReadonlySet<string>;
  selected: string | null;
  /** 树里能 Tab 进来的那一项（选中的；没选、选中的被筛掉了是第一项） */
  tabbable: string | null;
  onPick: (n: RoomTreeNode) => void;
  onToggle: (id: string) => void;
  setRef: (id: string, el: HTMLLIElement | null) => void;
}

/** 浏览器用例沿用的标识：板块、大类、停用的房型整块，房型一行与「几间」 */
function testIds(n: RoomTreeNode): { item?: string; row: string; count?: string } {
  switch (n.kind) {
    case 'dept':
      return { item: `room-category-section-${n.dept}`, row: `room-tree-dept-${n.dept}` };
    case 'group':
      return { item: `room-category-group-${n.label}`, row: `room-tree-group-${n.label}` };
    case 'category':
      return { row: `room-category-${n.category.name}`, count: `room-category-n-${n.category.name}` };
    case 'inactive':
      return { item: 'room-category-section-inactive', row: 'room-tree-inactive' };
    case 'tables':
      return { row: 'room-tree-tables' };
    case 'tableType':
      return { row: `room-tree-table-${n.type}` };
    case 'space':
      return { row: `room-tree-room-${n.space.code}` };
    case 'unplaced':
      return { row: 'room-tree-unplaced' };
  }
}

function TreeBranch({ nodes, level, ctx }: { nodes: readonly RoomTreeNode[]; level: number; ctx: TreeCtx }) {
  return nodes.map((n, i) => {
    const open = ctx.openIds.has(n.id);
    const sel = ctx.selected === n.id;
    const ids = testIds(n);
    const count = countText(n);
    const sub = secondaryText(n);
    return (
      <li
        key={n.id}
        ref={(el) => ctx.setRef(n.id, el)}
        role="treeitem"
        aria-level={level}
        aria-posinset={i + 1}
        aria-setsize={nodes.length}
        aria-selected={sel}
        aria-expanded={n.children.length > 0 ? open : undefined}
        aria-label={[n.label, sub, count].filter(Boolean).join(' ')}
        tabIndex={ctx.tabbable === n.id ? 0 : -1}
        className="outline-none focus-visible:[&>div]:ring-2 focus-visible:[&>div]:ring-pine/40"
        data-testid={ids.item}
      >
        <div
          onClick={() => ctx.onPick(n)}
          className={cn(
            'flex min-h-11 cursor-pointer items-center gap-1 rounded-md pr-2 pl-1 text-[14px] select-none',
            sel ? 'bg-pine-soft text-pine' : 'text-ink hover:bg-paper-2',
            level === 1 && 'font-bold',
          )}
          data-testid={ids.row}
        >
          <span
            aria-hidden
            onClick={(e) => {
              if (n.children.length === 0) return;
              e.stopPropagation();
              ctx.onToggle(n.id);
            }}
            className="flex size-7 shrink-0 items-center justify-center rounded text-ink-3"
          >
            {n.children.length > 0 && <ChevronRight className={cn('size-4 transition-transform duration-150 ease-out', open && 'rotate-90')} />}
          </span>
          <span className={cn('min-w-0 flex-1 truncate', n.kind === 'space' ? 'num font-semibold' : level > 1 && 'font-semibold')}>
            {n.label}
            {sub && <span className="ml-1.5 text-[12.5px] font-normal text-ink-3">{sub}</span>}
          </span>
          {count && (
            <span className="num shrink-0 text-[12.5px] font-normal text-ink-3" data-testid={ids.count}>
              {count}
            </span>
          )}
        </div>
        {open && (
          <ul role="group" className="pl-4">
            <TreeBranch nodes={n.children} level={level + 1} ctx={ctx} />
          </ul>
        )}
      </li>
    );
  });
}
