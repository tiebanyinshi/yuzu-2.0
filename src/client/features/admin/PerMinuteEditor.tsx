// 技师提成「按板块（按分钟 / 按钟固定混配）」（技师项目与提成 12.08，MC3 按唯一项目分类 ID 关联，TK21–TK22）：
//   · 每个板块支持自选「按分钟」或「按钟固定」计费方式（均带专业 / 资深两档单价）；
//   · 项目分类以全公司唯一 item_room_groups 为主源（不再从停用/已删老项目捞幽灵分类）；
//   · 每个分类卡片支持展开到具体在用项目，支持「整类归板块 + 个别项目覆盖」「按项目分别归」及分类内多选批量归板块；
//   · 「按正式表填好」一键填入后提供「撤销刚才的填入」，既防误触覆盖又不弹窗打断操作。

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Trash2, Undo2 } from 'lucide-react';
import { CLOCK_KIND_LABELS } from '@shared/catalog';
import {
  boardUnitOf,
  COMMISSION_OVERRUN_MINUTES,
  lineCommission,
  MAX_CLOCK_BOARD_RATE,
  MAX_MINUTE_RATE,
  minuteBoardOf,
  tangqiMinutePreset,
  unboardedItems,
  type BoardUnit,
  type CommissionBase,
  type CommissionRules,
  type PerMinuteRules,
} from '@shared/clockroom';
import type { ItemRoomGroupOption } from '@shared/item-room-groups';
import { centsToInput, parseYuan } from '@shared/money';
import { TECH_TIER_LABELS } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { Badge, Button, Field, Input, Notice, Segmented, Select } from '../../components/ui';
import { AddButton, optionList } from './formParts';

export interface PerMinuteDraft {
  boards: { key: string; name: string; unit: BoardUnit; professional: string; premium: string }[];
  /** MC3：唯一项目分类 ID（String(id)）→ 板块 key（优先） */
  categoryIds: Record<string, string>;
  /** 分类名称 → 板块 key（兼容历史规则与在用未归类项目） */
  categories: Record<string, string>;
  items: { itemId: number; board: string }[];
}

const yuanText = (cents: number) => (cents / 100).toFixed(2);

export function toMinuteDraft(r: PerMinuteRules, itemRoomGroups: readonly ItemRoomGroupOption[] = []): PerMinuteDraft {
  const validGroupIds = new Set(itemRoomGroups.map((g) => String(g.id)));
  const groupNameById = new Map(itemRoomGroups.map((g) => [String(g.id), g.name]));
  const groupNames = new Set(itemRoomGroups.map((g) => g.name));

  const categoryIds: Record<string, string> = {};
  for (const [idStr, bk] of Object.entries(r.categoryIds ?? {})) {
    if (itemRoomGroups.length === 0 || validGroupIds.has(idStr)) categoryIds[idStr] = bk;
  }
  // 无论 r.categoryIds 是否缺失或不完整，只要某正式分类尚未在 categoryIds 里映射而 r.categories 里带有有效分类名映射，
  // 均回填到 categoryIds（与 minuteBoardOf 匹配口径完全一致，避免保存其他改动时静默丢板块）
  for (const g of itemRoomGroups) {
    const bk = r.categories[g.name];
    if (bk && !categoryIds[String(g.id)]) categoryIds[String(g.id)] = bk;
  }
  const categories: Record<string, string> = {};
  if (itemRoomGroups.length > 0) {
    for (const [idStr, bk] of Object.entries(categoryIds)) {
      const gname = groupNameById.get(idStr);
      if (gname) categories[gname] = bk;
    }
    for (const [name, bk] of Object.entries(r.categories)) {
      if (!groupNames.has(name)) categories[name] = bk;
    }
  } else {
    Object.assign(categories, r.categories);
  }

  return {
    boards: r.boards.map((b) => ({
      key: b.key,
      name: b.name,
      unit: boardUnitOf(b),
      professional: yuanText(b.professional),
      premium: yuanText(b.premium),
    })),
    categoryIds,
    categories,
    items: Object.entries(r.items).map(([id, board]) => ({ itemId: Number(id), board })),
  };
}

/** 草稿 → 规则；写错的返回原因 */
export function fromMinuteDraft(d: PerMinuteDraft, itemRoomGroups: readonly ItemRoomGroupOption[] = [], activeTechItems: readonly ServiceItem[] = []): PerMinuteRules | string {
  if (d.boards.length === 0) return '按板块至少要一个板块';
  const boards: PerMinuteRules['boards'] = [];
  for (const b of d.boards) {
    if (!b.name.trim()) return '板块请写名称';
    const isClock = b.unit === 'clock';
    const unitLabel = isClock ? '每钟' : '每分钟';
    const maxRate = isClock ? MAX_CLOCK_BOARD_RATE : MAX_MINUTE_RATE;
    const pro = parseYuan(b.professional);
    const pre = parseYuan(b.premium);
    if (pro === null) return `${b.name}：专业${unitLabel}金额不正确`;
    if (pre === null) return `${b.name}：资深${unitLabel}金额不正确`;
    if (pro > maxRate) return `${b.name}：专业${unitLabel}金额过大`;
    if (pre > maxRate) return `${b.name}：资深${unitLabel}金额过大`;
    boards.push(isClock ? { key: b.key, name: b.name.trim(), unit: 'clock', professional: pro, premium: pre } : { key: b.key, name: b.name.trim(), professional: pro, premium: pre });
  }
  if (new Set(boards.map((b) => b.name)).size !== boards.length) return '板块名称重复';
  const keys = new Set(boards.map((b) => b.key));
  const groupNameById = new Map(itemRoomGroups.map((g) => [String(g.id), g.name]));
  const groupIdByName = new Map(itemRoomGroups.map((g) => [g.name, String(g.id)]));
  const validGroupIdSet = new Set(itemRoomGroups.map((g) => g.id));
  const liveUngroupedCats = new Set(activeTechItems.filter((i) => i.roomGroupId == null || !validGroupIdSet.has(i.roomGroupId)).map((i) => i.category));

  const categoryIds: Record<string, string> = {};
  for (const [idStr, k] of Object.entries(d.categoryIds)) {
    if (!keys.has(k)) continue;
    if (itemRoomGroups.length === 0 || groupNameById.has(idStr)) categoryIds[idStr] = k;
  }
  const categories: Record<string, string> = {};
  if (itemRoomGroups.length > 0) {
    for (const [idStr, k] of Object.entries(categoryIds)) {
      const gname = groupNameById.get(idStr);
      if (gname) categories[gname] = k;
    }
    for (const [name, k] of Object.entries(d.categories)) {
      if (!keys.has(k)) continue;
      const gidStr = groupIdByName.get(name);
      if (gidStr !== undefined) {
        if (!categoryIds[gidStr]) {
          categoryIds[gidStr] = k;
          categories[name] = k;
        }
      } else if (activeTechItems.length === 0 || liveUngroupedCats.has(name)) {
        categories[name] = k;
      }
    }
  } else {
    for (const [name, k] of Object.entries(d.categories)) {
      if (keys.has(k)) categories[name] = k;
    }
  }
  const items = Object.fromEntries(d.items.filter((x) => keys.has(x.board)).map((x) => [String(x.itemId), x.board]));
  return { boards, categoryIds, categories, items };
}

const nextKey = (boards: PerMinuteDraft['boards']) => {
  for (let i = 1; ; i += 1) if (!boards.some((b) => b.key === `b${i}`)) return `b${i}`;
};

interface CategorySection {
  key: string;
  groupId: number | null;
  name: string;
  items: ServiceItem[];
  groupBoardKey: string;
}

const tierSummary = (item: ServiceItem) =>
  item.prices.length > 1 ? item.prices.map((p) => `${TECH_TIER_LABELS[p.tier]} ¥${centsToInput(p.price)}`).join(' / ') : `¥${centsToInput(item.prices[0]?.price ?? item.price)}`;

export function PerMinuteEditor({
  value,
  onChange,
  techItems,
  allTechItems,
  itemRoomGroups = [],
  fallbackBase,
  callBonusCents = 0,
  disabled,
}: {
  value: PerMinuteDraft;
  onChange: (v: PerMinuteDraft) => void;
  /** 仅在用、未删且需要技师的项目 */
  techItems: ServiceItem[];
  /** 含停用/已删的技师项目，仅用于回显历史单独配置里的停用项目名称 */
  allTechItems?: ServiceItem[];
  itemRoomGroups?: readonly ItemRoomGroupOption[];
  /** 未归板块时的兜底基础规则（行内试算预览用） */
  fallbackBase?: CommissionBase | null;
  callBonusCents?: number;
  disabled: boolean;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [onlySpecial, setOnlySpecial] = useState(false);
  const [selectedByGroup, setSelectedByGroup] = useState<Record<string, number[]>>({});
  const [batchTargetByGroup, setBatchTargetByGroup] = useState<Record<string, string>>({});
  const [prevBeforePreset, setPrevBeforePreset] = useState<PerMinuteDraft | null>(null);

  const boardByKey = useMemo(() => new Map(value.boards.map((b) => [b.key, b])), [value.boards]);
  const itemOverrideMap = useMemo(() => new Map(value.items.map((x) => [x.itemId, x.board])), [value.items]);
  const activeItemMap = useMemo(() => new Map(techItems.map((i) => [i.id, i])), [techItems]);
  const allItemMap = useMemo(() => new Map((allTechItems ?? techItems).map((i) => [i.id, i])), [allTechItems, techItems]);
  const groupIdSet = useMemo(() => new Set(itemRoomGroups.map((g) => g.id)), [itemRoomGroups]);

  const parsed = useMemo(() => fromMinuteDraft(value, itemRoomGroups, techItems), [value, itemRoomGroups, techItems]);
  const missing = useMemo(() => (typeof parsed === 'string' ? [] : unboardedItems(parsed, techItems)), [parsed, techItems]);

  // 实时命中每个板块的在用项目数（即使某个板块金额还没填完，也能按当前归属实时计数）
  const boardItemCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const i of techItems) {
      const k =
        itemOverrideMap.get(i.id) ??
        (i.roomGroupId != null && groupIdSet.has(i.roomGroupId) ? value.categoryIds[String(i.roomGroupId)] : undefined) ??
        (itemRoomGroups.length === 0 || i.roomGroupId == null || !groupIdSet.has(i.roomGroupId) ? value.categories[i.category] : undefined);
      if (k && boardByKey.has(k)) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return counts;
  }, [techItems, itemOverrideMap, groupIdSet, value.categoryIds, value.categories, itemRoomGroups.length, boardByKey]);

  // 唯一项目分类为主源；仅当真的存在在用未归类项目（或尚无正式分类）时补兜底分组，绝不从停用项捞幽灵分类
  const sections = useMemo<CategorySection[]>(() => {
    const list: CategorySection[] = itemRoomGroups.map((g) => ({
      key: `group:${g.id}`,
      groupId: g.id,
      name: g.name,
      items: techItems.filter((i) => i.roomGroupId === g.id),
      groupBoardKey: value.categoryIds[String(g.id)] ?? '',
    }));
    const orphanItems = itemRoomGroups.length === 0 ? techItems : techItems.filter((i) => i.roomGroupId == null || !groupIdSet.has(i.roomGroupId));
    if (orphanItems.length > 0) {
      const byCat = new Map<string, ServiceItem[]>();
      for (const i of orphanItems) {
        const cat = i.category || '未归类';
        const arr = byCat.get(cat) ?? [];
        arr.push(i);
        byCat.set(cat, arr);
      }
      for (const cat of [...byCat.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN'))) {
        list.push({
          key: `legacy:${cat}`,
          groupId: null,
          name: cat,
          items: byCat.get(cat)!,
          groupBoardKey: value.categories[cat] ?? '',
        });
      }
    }
    return list;
  }, [itemRoomGroups, techItems, value.categoryIds, value.categories, groupIdSet]);

  const activeOverrides = useMemo(() => value.items.filter((x) => activeItemMap.has(x.itemId)), [value.items, activeItemMap]);
  const inactiveOverrides = useMemo(() => value.items.filter((x) => !activeItemMap.has(x.itemId)), [value.items, activeItemMap]);

  const previewRules = useMemo<CommissionRules | null>(() => {
    if (typeof parsed === 'string') return null;
    return {
      base: fallbackBase ?? { kind: 'fixed', perClock: { professional: 0, premium: 0 } },
      designatedBonus: 0,
      callBonus: callBonusCents,
      items: {},
      stars: {},
      perMinute: parsed,
      calcVersion: 3,
    };
  }, [parsed, fallbackBase, callBonusCents]);

  const boardOptions = optionList(value.boards, (b) => [b.key, `${b.name || '（未命名）'}（${b.unit === 'clock' ? '按钟' : '按分钟'}）`]);

  const setBoard = (i: number, patch: Partial<PerMinuteDraft['boards'][number]>) => onChange({ ...value, boards: value.boards.map((b, j) => (j === i ? { ...b, ...patch } : b)) });

  const removeBoard = (i: number) => {
    const key = value.boards[i]!.key;
    onChange({
      boards: value.boards.filter((_, j) => j !== i),
      categoryIds: Object.fromEntries(Object.entries(value.categoryIds).filter(([, k]) => k !== key)),
      categories: Object.fromEntries(Object.entries(value.categories).filter(([, k]) => k !== key)),
      items: value.items.filter((x) => x.board !== key),
    });
  };

  const preset = () => {
    setPrevBeforePreset(value);
    onChange(toMinuteDraft(tangqiMinutePreset(techItems, itemRoomGroups), itemRoomGroups));
  };

  const setGroupBoard = (section: CategorySection, boardKey: string) => {
    if (section.groupId !== null) {
      const nextIds = { ...value.categoryIds };
      const nextNames = { ...value.categories };
      if (boardKey) {
        nextIds[String(section.groupId)] = boardKey;
        nextNames[section.name] = boardKey;
      } else {
        delete nextIds[String(section.groupId)];
        delete nextNames[section.name];
      }
      onChange({ ...value, categoryIds: nextIds, categories: nextNames });
    } else {
      const nextNames = { ...value.categories };
      if (boardKey) nextNames[section.name] = boardKey;
      else delete nextNames[section.name];
      onChange({ ...value, categories: nextNames });
    }
  };

  const setItemsBoard = (itemIds: readonly number[], boardKey: string | null) => {
    const idSet = new Set(itemIds);
    const kept = value.items.filter((x) => !idSet.has(x.itemId));
    if (!boardKey) {
      onChange({ ...value, items: kept });
      return;
    }
    onChange({ ...value, items: [...kept, ...itemIds.map((itemId) => ({ itemId, board: boardKey }))] });
  };

  const toggleExpand = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const allExpanded = sections.length > 0 && sections.every((s) => expanded.has(s.key));
  const toggleAllExpand = () => {
    if (allExpanded) setExpanded(new Set());
    else setExpanded(new Set(sections.map((s) => s.key)));
  };

  const toggleItemSelect = (groupKey: string, itemId: number, checked: boolean) => {
    setSelectedByGroup((prev) => {
      const cur = new Set(prev[groupKey] ?? []);
      if (checked) cur.add(itemId);
      else cur.delete(itemId);
      return { ...prev, [groupKey]: [...cur] };
    });
  };

  const toggleGroupSelectAll = (section: CategorySection, checked: boolean) => {
    setSelectedByGroup((prev) => ({
      ...prev,
      [section.key]: checked ? section.items.map((i) => i.id) : [],
    }));
  };

  const applyBatch = (section: CategorySection) => {
    const selected = selectedByGroup[section.key] ?? [];
    const target = batchTargetByGroup[section.key] ?? '';
    if (selected.length === 0 || !target) return;
    if (target === '__inherit__' || target === '__clear__' || (section.groupBoardKey && target === section.groupBoardKey)) {
      setItemsBoard(selected, null);
    } else {
      setItemsBoard(selected, target);
    }
    setSelectedByGroup((prev) => ({ ...prev, [section.key]: [] }));
    setBatchTargetByGroup((prev) => ({ ...prev, [section.key]: '' }));
  };

  const itemPreview = (item: ServiceItem): { text: string; tag: string } | null => {
    if (!previewRules || !previewRules.perMinute) return null;
    const b = minuteBoardOf(previewRules.perMinute, { itemId: item.id, roomGroupId: item.roomGroupId ?? null, category: item.category });
    const amounts = item.prices.map((p) => {
      const c = lineCommission(previewRules, {
        itemId: item.id,
        roomGroupId: item.roomGroupId ?? null,
        tier: p.tier,
        quantity: 1,
        amount: p.price,
        callType: 'rotation',
        category: item.category,
        minutes: item.durationMinutes,
      });
      return c.base + c.bonus;
    });
    const unique = [...new Set(amounts)];
    const text = unique.map((c) => `¥${yuanText(c)}`).join(' / ');
    const tag = b ? (boardUnitOf(b) === 'clock' ? '按钟' : item.durationMinutes ? `${item.durationMinutes}分` : '按分钟') : '走兜底';
    return { text, tag };
  };

  const visibleSections = sections.filter((section) => {
    if (!onlySpecial) return true;
    const hasOverride = section.items.some((i) => itemOverrideMap.has(i.id));
    const hasUnboarded = !section.groupBoardKey && section.items.some((i) => !itemOverrideMap.has(i.id));
    return hasOverride || hasUnboarded;
  });

  const expandSectionForItem = (item: ServiceItem) => {
    const key = item.roomGroupId != null && groupIdSet.has(item.roomGroupId) ? `group:${item.roomGroupId}` : `legacy:${item.category || '未归类'}`;
    setOnlySpecial(false);
    setExpanded((prev) => new Set(prev).add(key));
  };

  return (
    <div className="space-y-4" data-testid="per-minute-editor">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-[220px] flex-1 text-[12.5px] text-ink-3">
          每个板块可自选「按分钟（实际分钟 × 单价，最多算到计划 + {COMMISSION_OVERRUN_MINUTES} 分钟）」或「按钟固定（钟数 × 单价，双钟项目加单钟算半钟）」，均按专业 /
          资深两档取值；点钟不另加钱，如有扩钟再额外加上下方「扩钟提成」并到「扩钟提成」页签确认金额。
        </p>
        {!disabled && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={preset} data-testid="per-minute-preset">
              按正式表填好
            </Button>
            {prevBeforePreset && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Undo2 className="size-3.5" />}
                onClick={() => {
                  onChange(prevBeforePreset);
                  setPrevBeforePreset(null);
                }}
                data-testid="per-minute-preset-undo"
              >
                撤销刚才的填入
              </Button>
            )}
          </div>
        )}
      </div>

      <Field label="提成板块与单价（元）" hint="同一门店可混配按分钟板块与按钟固定板块；单价不分等级的（如助浴）专业、资深填同一个数">
        <div className="space-y-2">
          {value.boards.map((b, i) => {
            const isClock = b.unit === 'clock';
            const unitSuffix = isClock ? '/钟' : '/分钟';
            const unitAria = isClock ? '每钟' : '每分钟';
            const hitCount = boardItemCounts.get(b.key) ?? 0;
            return (
              <div key={b.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-card px-3 py-2" data-testid={`minute-board-${b.key}`}>
                <Input
                  value={b.name}
                  disabled={disabled}
                  maxLength={20}
                  placeholder="板块名称"
                  onChange={(e) => setBoard(i, { name: e.target.value })}
                  fullWidth={false}
                  className="h-9 w-36"
                  aria-label="板块名称"
                />
                <span data-testid={`minute-board-unit-${b.key}`}>
                  <Segmented
                    size="sm"
                    ariaLabel={`${b.name || '板块'}计费方式`}
                    value={b.unit}
                    onChange={(u) => !disabled && setBoard(i, { unit: u })}
                    options={[
                      { value: 'minute', label: '按分钟', disabled },
                      { value: 'clock', label: '按钟固定', disabled },
                    ]}
                  />
                </span>
                <span className="flex shrink-0 items-center gap-1 text-[13px] whitespace-nowrap text-ink-3">
                  专业 ¥
                  <Input
                    value={b.professional}
                    inputMode="decimal"
                    disabled={disabled}
                    onChange={(e) => setBoard(i, { professional: e.target.value })}
                    fullWidth={false}
                    className="num h-9 w-20"
                    aria-label={`${b.name}专业${unitAria}`}
                  />
                  {unitSuffix}
                </span>
                <span className="flex shrink-0 items-center gap-1 text-[13px] whitespace-nowrap text-ink-3">
                  资深 ¥
                  <Input
                    value={b.premium}
                    inputMode="decimal"
                    disabled={disabled}
                    onChange={(e) => setBoard(i, { premium: e.target.value })}
                    fullWidth={false}
                    className="num h-9 w-20"
                    aria-label={`${b.name}资深${unitAria}`}
                  />
                  {unitSuffix}
                </span>
                <Badge tone={hitCount > 0 ? 'pine' : 'neutral'} data-testid={`minute-board-count-${b.key}`}>
                  {hitCount} 项
                </Badge>
                {!disabled && (
                  <button
                    type="button"
                    aria-label={`移除板块${b.name}`}
                    className="tap relative ml-auto flex size-8 items-center justify-center rounded-md text-ink-3 hover:bg-clay-soft hover:text-clay"
                    onClick={() => removeBoard(i)}
                  >
                    <Trash2 className="size-4" />
                  </button>
                )}
              </div>
            );
          })}
          {!disabled && (
            <AddButton label="加一个板块" onClick={() => onChange({ ...value, boards: [...value.boards, { key: nextKey(value.boards), name: '', unit: 'minute', professional: '', premium: '' }] })} />
          )}
        </div>
      </Field>

      <Field
        label="项目分类归哪个板块"
        hint="按唯一项目分类整类归板块（改分类名不断链）；同分类含多工种或不同计费方式时，点开分类即可逐项覆盖、多选批量归板块，或将整类设为「按项目分别归」"
        aside={
          sections.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
                <input type="checkbox" className="size-4 accent-[var(--color-pine)]" checked={onlySpecial} onChange={(e) => setOnlySpecial(e.target.checked)} data-testid="per-minute-only-special" />
                只看含例外 / 待配分类
              </label>
              <Button size="sm" variant="ghost" onClick={toggleAllExpand} data-testid="per-minute-toggle-all">
                {allExpanded ? '全部收起' : '全部展开'}
              </Button>
            </div>
          )
        }
      >
        {visibleSections.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-line-strong px-3 py-4 text-[13px] text-ink-3">
            <span>{onlySpecial ? '当前没有含例外或待配项目的分类' : '暂无项目分类'}</span>
            {onlySpecial && (
              <Button size="sm" variant="ghost" onClick={() => setOnlySpecial(false)}>
                查看全部分类
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            {visibleSections.map((section) => {
              const isOpen = expanded.has(section.key);
              const overrideCount = section.items.filter((i) => itemOverrideMap.has(i.id)).length;
              const configuredCount = section.items.filter((i) => Boolean(itemOverrideMap.get(i.id) || section.groupBoardKey)).length;
              const unboardedCount = section.items.length - configuredCount;
              const groupBoard = section.groupBoardKey ? boardByKey.get(section.groupBoardKey) : null;
              const selectedIds = (selectedByGroup[section.key] ?? []).filter((id) => section.items.some((i) => i.id === id));
              const allChecked = section.items.length > 0 && selectedIds.length === section.items.length;
              const batchTarget = batchTargetByGroup[section.key] ?? '';

              return (
                <div key={section.key} className="rounded-lg border border-line bg-card" data-testid={section.groupId !== null ? `minute-group-card-${section.groupId}` : undefined}>
                  <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      className="tap relative flex min-w-0 items-center gap-1.5 rounded-md py-1 pr-2 text-left hover:text-pine"
                      onClick={() => toggleExpand(section.key)}
                      data-testid={section.groupId !== null ? `minute-group-toggle-${section.groupId}` : undefined}
                    >
                      {isOpen ? <ChevronDown className="size-4 shrink-0 text-ink-3" aria-hidden /> : <ChevronRight className="size-4 shrink-0 text-ink-3" aria-hidden />}
                      <span className="truncate text-[13.5px] font-bold text-ink">{section.name}</span>
                    </button>
                    <Badge tone="neutral">{section.items.length} 项</Badge>
                    {section.items.length === 0 ? (
                      <Badge tone="neutral">暂无在用项目</Badge>
                    ) : section.groupBoardKey ? (
                      overrideCount > 0 ? (
                        <Badge tone="lake">含 {overrideCount} 项例外</Badge>
                      ) : (
                        <Badge tone="pine">整类统一</Badge>
                      )
                    ) : unboardedCount > 0 ? (
                      <Badge tone="ember">
                        已配 {configuredCount} / 待配 {unboardedCount}
                      </Badge>
                    ) : (
                      <Badge tone="pine">已逐项配齐</Badge>
                    )}
                    <div className="ml-auto shrink-0">
                      <Select
                        fullWidth={false}
                        className="h-9 w-auto max-w-full min-w-[196px] text-[13px]"
                        value={section.groupBoardKey}
                        disabled={disabled}
                        aria-label={`${section.name}归哪个板块`}
                        data-testid={section.groupId !== null ? `minute-group-${section.groupId}` : undefined}
                        onChange={(e) => setGroupBoard(section, e.target.value)}
                      >
                        <option value="">按项目分别归（不设整类默认）</option>
                        {boardOptions}
                      </Select>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="border-t border-line/70 bg-paper-2/35">
                      {section.items.length === 0 ? (
                        <p className="px-3 py-3 text-[12.5px] text-ink-3">该分类暂无在用且需要技师的项目</p>
                      ) : (
                        <>
                          {!disabled && (
                            <div className="flex flex-wrap items-center gap-2 border-b border-line/60 bg-paper-2/60 px-3 py-2 text-[12.5px]">
                              <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-ink-2">
                                <input
                                  type="checkbox"
                                  className="size-4 accent-[var(--color-pine)]"
                                  checked={allChecked}
                                  onChange={(e) => toggleGroupSelectAll(section, e.target.checked)}
                                  aria-label={`全选${section.name}下的项目`}
                                  data-testid={section.groupId !== null ? `minute-group-select-all-${section.groupId}` : undefined}
                                />
                                {selectedIds.length > 0 ? `已选 ${selectedIds.length} / ${section.items.length}` : `全选（${section.items.length} 项）`}
                              </label>
                              {selectedIds.length > 0 && (
                                <div className="ml-auto flex flex-wrap items-center gap-2">
                                  <span className="text-ink-3">将选中 {selectedIds.length} 项归到</span>
                                  <Select
                                    fullWidth={false}
                                    className="h-8 w-auto max-w-full min-w-[176px] text-[12.5px]"
                                    value={batchTarget}
                                    aria-label={`${section.name}批量归属板块`}
                                    data-testid={section.groupId !== null ? `minute-group-batch-target-${section.groupId}` : undefined}
                                    onChange={(e) => setBatchTargetByGroup((prev) => ({ ...prev, [section.key]: e.target.value }))}
                                  >
                                    <option value="">选择目标板块…</option>
                                    {groupBoard ? <option value="__inherit__">恢复沿用本类（{groupBoard.name || '未命名'}）</option> : <option value="__clear__">设为待归板块（走兜底）</option>}
                                    {boardOptions}
                                  </Select>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={!batchTarget}
                                    onClick={() => applyBatch(section)}
                                    data-testid={section.groupId !== null ? `minute-group-batch-apply-${section.groupId}` : undefined}
                                  >
                                    应用
                                  </Button>
                                  <Button size="sm" variant="ghost" onClick={() => setSelectedByGroup((prev) => ({ ...prev, [section.key]: [] }))}>
                                    取消勾选
                                  </Button>
                                </div>
                              )}
                            </div>
                          )}

                          <ul className="divide-y divide-line/60">
                            {section.items.map((item) => {
                              const overrideKey = itemOverrideMap.get(item.id) ?? '';
                              const effectiveKey = overrideKey || section.groupBoardKey;
                              const checked = selectedIds.includes(item.id);
                              const preview = itemPreview(item);
                              const metaParts = [item.durationMinutes ? `${item.durationMinutes} 分钟` : null, item.clockKind ? CLOCK_KIND_LABELS[item.clockKind] : null, tierSummary(item)].filter(
                                Boolean,
                              );

                              return (
                                <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2" data-testid={`minute-item-row-${item.id}`}>
                                  {!disabled && (
                                    <input
                                      type="checkbox"
                                      className="size-4 shrink-0 accent-[var(--color-pine)]"
                                      checked={checked}
                                      onChange={(e) => toggleItemSelect(section.key, item.id, e.target.checked)}
                                      aria-label={`选择 ${item.name}`}
                                    />
                                  )}
                                  <div className="min-w-[160px] flex-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="text-[13px] font-semibold text-ink">{item.name}</span>
                                      {overrideKey && <Badge tone="lake">单独指定</Badge>}
                                      {!effectiveKey && <Badge tone="ember">待归板块</Badge>}
                                    </div>
                                    <p className="text-[12px] text-ink-3">{metaParts.join(' · ')}</p>
                                  </div>
                                  {preview && (
                                    <div className="shrink-0 text-right">
                                      <div className="num text-[12.5px] font-semibold text-ink">{preview.text}</div>
                                      <div className="text-[12px] text-ink-4">{preview.tag}</div>
                                    </div>
                                  )}
                                  <Select
                                    fullWidth={false}
                                    className="h-8 w-auto max-w-full min-w-[172px] text-[12.5px]"
                                    value={overrideKey}
                                    disabled={disabled}
                                    aria-label={`${item.name}归哪个板块`}
                                    data-testid={`minute-item-${item.id}`}
                                    onChange={(e) => {
                                      const nextVal = e.target.value;
                                      if (!nextVal || (section.groupBoardKey && nextVal === section.groupBoardKey)) {
                                        setItemsBoard([item.id], null);
                                      } else {
                                        setItemsBoard([item.id], nextVal);
                                      }
                                    }}
                                  >
                                    <option value="">{groupBoard ? `沿用本类（${groupBoard.name || '未命名'}）` : '待归板块（走兜底）'}</option>
                                    {boardOptions}
                                  </Select>
                                </li>
                              );
                            })}
                          </ul>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Field>

      {activeOverrides.length > 0 && (
        <div className="rounded-lg border border-line bg-paper-2/40 px-3 py-2.5" data-testid="per-minute-overrides-summary">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12.5px] font-bold text-ink-2">已单独指定板块的项目（{activeOverrides.length} 项）</span>
            <span className="text-[12px] text-ink-3">点项目名可展开所在分类调整</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {activeOverrides.map((ov) => {
              const item = activeItemMap.get(ov.itemId);
              const board = boardByKey.get(ov.board);
              if (!item) return null;
              return (
                <span key={ov.itemId} className="inline-flex items-center gap-1.5 rounded-md border border-line bg-card px-2 py-1 text-[12px]">
                  <button type="button" className="font-semibold text-ink hover:text-pine hover:underline" onClick={() => expandSectionForItem(item)}>
                    {item.name}
                  </button>
                  <span className="text-ink-4">({item.category})</span>
                  <Badge tone={board?.unit === 'clock' ? 'lake' : 'pine'}>{board?.name ?? ov.board}</Badge>
                  {!disabled && (
                    <button
                      type="button"
                      aria-label={`移除 ${item.name} 的单独指定`}
                      className="tap relative inline-flex size-5 items-center justify-center rounded text-ink-3 hover:bg-clay-soft hover:text-clay"
                      onClick={() => setItemsBoard([ov.itemId], null)}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {inactiveOverrides.length > 0 && (
        <Notice
          tone="info"
          title={`含 ${inactiveOverrides.length} 个已停用项目的历史单独配置`}
          data-testid="per-minute-inactive-overrides"
          action={
            !disabled && (
              <Button size="sm" variant="secondary" onClick={() => onChange({ ...value, items: value.items.filter((x) => activeItemMap.has(x.itemId)) })} data-testid="per-minute-clean-inactive">
                清理已停用项
              </Button>
            )
          }
        >
          已停用项目不参与新单派钟与展示：{inactiveOverrides.map((x) => allItemMap.get(x.itemId)?.name ?? `项目 ${x.itemId}`).join('、')}
        </Notice>
      )}

      {missing.length > 0 && (
        <Notice tone="warning" title={`${missing.length} 个需要技师的项目没归板块`} data-testid="per-minute-missing">
          这些项目照下方「未归板块兜底规则」计算，不加点钟奖励：{missing.map((i) => i.name).join('、')}
        </Notice>
      )}
    </div>
  );
}
