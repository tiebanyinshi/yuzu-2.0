// 全品类价目表导入 ↔ 按摩项目分类（item_room_groups）↔ 房间板块（价格表 / 项目与房间矩阵）双向同步纯规则。
// 预览匹配、存疑判断、矩阵预览与激活/回写共口径，不各写一份。

import { MAX_ITEM_ROOM_GROUP_NAME } from './item-room-groups';
import { isBathMassageSection, isLobbyMassageScope, LOBBY_ROOM_TYPE, massageFits, massageScopeLabel } from './massage-rooms';
import { isTechnicianBusinessType, TECHNICIAN_BUSINESS_TYPES } from './spaces';

/** 「房间 → 项目与房间」面板里的一列（一个房间类型组，或未归组的房型） */
export interface PriceRoomMatrixColumn {
  key: string;
  name: string;
  categoryIds: number[];
  /** 这列涵盖的有效业态（房型业态、组头业态与在用空间业态并集） */
  businessTypes: string[];
  source: string;
  /** 面板上当前保存的能做分类；null = 不限 */
  currentAllowed: string[] | null;
  /** 面板上当前保存的首选分类 */
  currentPreferred: string[];
}

/** 预览阶段：每条按摩及助浴项目的「按摩项目分类」匹配结果 */
export interface PriceImportGroupMatchItem {
  entryKey: string;
  row: number | null;
  name: string;
  section: string;
  scopeLabel: string;
  massageRoomTypes: string[] | null;
  /** 自动推荐归入的「按摩项目分类」名称 */
  suggestedGroup: string;
  /** 推荐分类目前在系统里尚未存在（激活时自动新建） */
  isNewGroup: boolean;
  /** 该项目原本已经归属的「按摩项目分类」名称；新项目或未归为 null */
  existingGroup: string | null;
  /** 是否有存疑：存在存疑时须人工确认后才可导入 */
  ambiguous: boolean;
  /** 存疑说明；不存疑为 null */
  reason: string | null;
}

/** 导入预览附带的分类匹配与房间同步信息 */
export interface PriceImportRoomSyncPreview {
  existingGroups: string[];
  items: PriceImportGroupMatchItem[];
  ambiguousCount: number;
  columns: PriceRoomMatrixColumn[];
}

/** 价目表切换生效 / 回滚后同步「按摩项目分类」与「房间 → 项目与房间」的回执 */
export interface PriceRoomSyncResult {
  createdGroups: string[];
  assignedItems: number;
  syncedColumns: string[];
  preservedPreferred: number;
  exceptionItems: string[];
  /** 分类已经满了、没建成的：这几类的项目没归类（按「没同步全」提示） */
  skippedGroups?: string[];
  skippedAll?: string;
}

/** 预览卡片里实时展示的「房间 → 项目与房间」矩阵行 */
export interface PriceMatrixPreviewCell {
  columnKey: string;
  level: 'preferred' | 'ok' | 'no';
  mixed: boolean;
}

export interface PriceMatrixPreviewRow {
  groupName: string;
  isNew: boolean;
  itemCount: number;
  hasMixedScope: boolean;
  cells: PriceMatrixPreviewCell[];
}

/** 生效前存疑匹配时用的单项输入 */
export interface MatchableMassageEntry {
  entryKey: string;
  row: number | null;
  name: string;
  section: string;
  massageRoomTypes?: readonly string[] | null;
}

const SECTION_SYNONYMS: Record<string, readonly string[]> = {
  康美: ['康疗', '康养'],
  康养: ['康疗', '康美'],
  康疗: ['康美', '康养'],
  头疗: ['头疗房', 'SPA头疗'],
  头疗房: ['头疗', 'SPA头疗'],
  足疗: ['足浴包房', '足浴', '大堂按摩'],
  采耳: ['足浴包房', '大堂按摩'],
  小项: ['加项'],
  加项: ['小项'],
};

const normName = (s: string) => s.replace(/\s+/g, '').toLowerCase();

/** 规范化分类名：去首尾空格，截断至最大长度 */
export const normalizeGroupName = (raw: string) => raw.trim().slice(0, MAX_ITEM_ROOM_GROUP_NAME);

/** 一项按摩项目的支持房型规范键（用于发现同板块内不同房型拆分） */
export function massageScopeKey(section: string, massageRoomTypes?: readonly string[] | null): string {
  if (isBathMassageSection(section)) return 'bath';
  if (isLobbyMassageScope(section, massageRoomTypes)) return 'lobby';
  if (massageRoomTypes && massageRoomTypes.length > 0) return [...new Set(massageRoomTypes)].sort().join(',');
  return `section:${section}`;
}

/** 判断「房间 → 项目与房间」的某一列是否支持该按摩项目的表格支持房型 */
export function columnMatchesMassageScope(col: Pick<PriceRoomMatrixColumn, 'name' | 'businessTypes' | 'source'>, entry: { section: string; massageRoomTypes?: readonly string[] | null }): boolean {
  if (isBathMassageSection(entry.section)) return false;
  if (col.source !== 'service' && col.source !== 'hall') return false;
  if (isLobbyMassageScope(entry.section, entry.massageRoomTypes)) return true;
  const fitItem = { catalogCategory: { code: 'massage.01', name: entry.section }, massageRoomTypes: entry.massageRoomTypes, category: entry.section, technicianRequired: true };
  if (col.businessTypes.some((bt) => massageFits(fitItem, bt) === true)) return true;
  // 存量门店里「中医理疗房」可能暂未将业态改成「中医」：表格明确写了中医房时按房间类型名称兼容匹配
  if (entry.massageRoomTypes?.includes('中医') && col.name.includes('中医')) return true;
  return false;
}

/**
 * 反向同步：从「房间 → 项目与房间」面板（或单项「单独设」）允许的房间列反推 `massage_room_types`（业态级）。
 * 全都不允许返回 null（不写非法空数组，由面板 itemCategories 拦截）。
 */
export function deriveMassageRoomTypesFromColumns(allowedColumns: readonly Pick<PriceRoomMatrixColumn, 'name' | 'businessTypes' | 'source'>[]): string[] | null {
  if (allowedColumns.length === 0) return null;
  let hasHall = false;
  const tech = new Set<string>();
  for (const col of allowedColumns) {
    if (col.source === 'hall') hasHall = true;
    for (const bt of col.businessTypes) {
      if (isTechnicianBusinessType(bt)) tech.add(bt);
    }
    if (col.name.includes('中医')) tech.add('中医');
  }
  const ordered = TECHNICIAN_BUSINESS_TYPES.filter((t) => tech.has(t));
  if (hasHall) return [LOBBY_ROOM_TYPE, ...ordered];
  return ordered.length > 0 ? [...ordered] : null;
}

function suggestGroupForSplit(section: string, scopeKey: string, massageRoomTypes: readonly string[] | null | undefined, existingSet: ReadonlySet<string>): string {
  if (scopeKey === 'lobby') {
    if (existingSet.has('大堂按摩')) return '大堂按摩';
    if (existingSet.has(`大堂${section}`)) return `大堂${section}`;
    return normalizeGroupName(`大堂${section}`);
  }
  const types = massageRoomTypes ?? [];
  if (types.length === 1 && types[0] === '头疗') {
    if (section === 'SPA' && existingSet.has('SPA头疗')) return 'SPA头疗';
    if (existingSet.has('头疗')) return '头疗';
    if (existingSet.has('SPA头疗')) return 'SPA头疗';
    return section === 'SPA' ? 'SPA头疗' : '头疗';
  }
  if (types.length === 1 && types[0] === '足浴') {
    if (existingSet.has('足浴包房')) return '足浴包房';
    if (existingSet.has('足浴')) return '足浴';
    return '足浴包房';
  }
  if (types.length === 1 && types[0] === '中医') {
    return '中医';
  }
  if (types.length === 1 && types[0] === '按摩') {
    if (existingSet.has(section)) return section;
    if (section === '小项' && existingSet.has('加项')) return '加项';
    return normalizeGroupName(section);
  }
  return normalizeGroupName(section);
}

/**
 * 为导入预览生成「按摩项目分类」自动匹配与存疑清单：
 *   1. 同板块内存在多种不同支持房型（如 SPA 含仅头疗房项、足疗/采耳分大堂/足浴与足浴、小项分按摩与中医）→ 标存疑并给拆分建议；
 *   2. 现有分类非空但没有与表格板块同名项（如 康养 vs 康疗、头疗 vs SPA头疗）→ 标存疑，提示确认新建或归入已有分类；
 *   3. 已有项目当前归属的分类与推荐分类不一致 → 标存疑，提示确认是否调整。
 */
export function planMassageGroupMatch(args: {
  entries: readonly MatchableMassageEntry[];
  existingGroups: readonly string[];
  existingByKey: ReadonlyMap<string, string | null>;
  existingByName: ReadonlyMap<string, string | null>;
  columns: readonly PriceRoomMatrixColumn[];
}): PriceImportRoomSyncPreview {
  const existingSet = new Set(args.existingGroups);
  const hasExisting = args.existingGroups.length > 0;

  // 统计每个板块内出现了哪些不同的支持房型口径，找出主流口径
  const sectionScopeCounts = new Map<string, Map<string, number>>();
  for (const e of args.entries) {
    const sk = massageScopeKey(e.section, e.massageRoomTypes);
    const map = sectionScopeCounts.get(e.section) ?? new Map<string, number>();
    map.set(sk, (map.get(sk) ?? 0) + 1);
    sectionScopeCounts.set(e.section, map);
  }
  const dominantScope = new Map<string, string | null>();
  for (const [sec, counts] of sectionScopeCounts) {
    if (counts.size <= 1) {
      dominantScope.set(sec, [...counts.keys()][0] ?? null);
      continue;
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    // 只有明显多数（至少 2 倍且 ≥ 4，如 SPA 8 项常规 vs 1 项头疗）才算主流；近对半拆分（如采耳 4 项大堂 vs 3 项足浴房）两边均按房型拆并标存疑
    dominantScope.set(sec, sorted[0]![1] >= sorted[1]![1] * 2 && sorted[0]![1] >= 4 ? sorted[0]![0] : null);
  }

  const items: PriceImportGroupMatchItem[] = args.entries.map((e) => {
    const scopeKey = massageScopeKey(e.section, e.massageRoomTypes);
    const scopeLabel = massageScopeLabel(e.section, e.massageRoomTypes);
    const scopes = sectionScopeCounts.get(e.section)!;
    const isSplitSection = scopes.size > 1;
    const dominant = dominantScope.get(e.section) ?? null;
    const isMinorityOrSplit = isSplitSection && scopeKey !== dominant;
    const existingGroup = args.existingByKey.get(e.entryKey) ?? args.existingByName.get(normName(e.name)) ?? null;

    let suggestedGroup = normalizeGroupName(e.section);
    let ambiguous = false;
    let reason: string | null = null;

    if (isMinorityOrSplit) {
      suggestedGroup = suggestGroupForSplit(e.section, scopeKey, e.massageRoomTypes, existingSet);
      ambiguous = true;
      reason = `同板块「${e.section}」内支持房型不同（本项：${scopeLabel}），请确认归入「${suggestedGroup}」或改选其他分类`;
    } else if (existingSet.has(e.section)) {
      suggestedGroup = e.section;
    } else if (hasExisting) {
      const synonym = (SECTION_SYNONYMS[e.section] ?? []).find((s) => existingSet.has(s));
      suggestedGroup = normalizeGroupName(e.section);
      ambiguous = true;
      reason = synonym
        ? `现有分类中没有「${e.section}」（相近分类有「${synonym}」），请确认新建「${suggestedGroup}」或改归已有分类`
        : `现有分类中没有「${e.section}」，请确认新建「${suggestedGroup}」或改归已有分类`;
    }

    if (!ambiguous && existingGroup && existingGroup !== suggestedGroup) {
      ambiguous = true;
      reason = `该项目原归「${existingGroup}」，按新表建议归「${suggestedGroup}」，请确认是否调整`;
    }

    return {
      entryKey: e.entryKey,
      row: e.row,
      name: e.name,
      section: e.section,
      scopeLabel,
      massageRoomTypes: e.massageRoomTypes ? [...e.massageRoomTypes] : null,
      suggestedGroup,
      isNewGroup: !existingSet.has(suggestedGroup),
      existingGroup,
      ambiguous,
      reason,
    };
  });

  return {
    existingGroups: [...args.existingGroups],
    items,
    ambiguousCount: items.filter((i) => i.ambiguous).length,
    columns: [...args.columns],
  };
}

/** 根据当前各项目选定的「按摩项目分类」，实时计算将同步到「房间 → 项目与房间」的矩阵预览 */
export function buildMatrixPreview(
  items: readonly Pick<PriceImportGroupMatchItem, 'entryKey' | 'section' | 'massageRoomTypes' | 'suggestedGroup'>[],
  assignments: Readonly<Record<string, string>>,
  columns: readonly PriceRoomMatrixColumn[],
  existingGroups: readonly string[],
): PriceMatrixPreviewRow[] {
  const existingSet = new Set(existingGroups);
  const byGroup = new Map<string, Pick<PriceImportGroupMatchItem, 'entryKey' | 'section' | 'massageRoomTypes' | 'suggestedGroup'>[]>();
  for (const item of items) {
    const groupName = normalizeGroupName(assignments[item.entryKey] || item.suggestedGroup);
    if (!groupName) continue;
    const list = byGroup.get(groupName) ?? [];
    list.push(item);
    byGroup.set(groupName, list);
  }
  const rows: PriceMatrixPreviewRow[] = [];
  for (const [groupName, list] of byGroup) {
    let hasMixedScope = false;
    const cells: PriceMatrixPreviewCell[] = columns.map((col) => {
      const matched = list.filter((it) => columnMatchesMassageScope(col, it)).length;
      if (matched === 0) return { columnKey: col.key, level: 'no', mixed: false };
      const mixed = matched < list.length;
      if (mixed) hasMixedScope = true;
      const level = col.currentPreferred.includes(groupName) ? 'preferred' : 'ok';
      return { columnKey: col.key, level, mixed };
    });
    rows.push({
      groupName,
      isNew: !existingSet.has(groupName),
      itemCount: list.length,
      hasMixedScope,
      cells,
    });
  }
  return rows;
}
