// 哪些房还按旧「房间价格」收（店主 2026-12-26，docs/ROOM_PRICE_TABLE.md 第 4.7 节）：扫描结果的类型与文案，
// 后台「房间 → 价格表」的提示与命令行 room-legacy-prices 共用。只说明现状，不算钱。

/** 旧价怎么对上这间房的：写了房号、房型同名、房型的大类同名、业态同名 */
export type LegacyMatchedBy = 'code' | 'name' | 'group' | 'business';
export const LEGACY_MATCHED_LABELS: Record<LegacyMatchedBy, string> = { code: '房号', name: '房型名', group: '大类名', business: '业态名' };

/** 现在开一间、结束时照哪一处收：价格表 / 旧收费方案 / 旧「房间价格」/ 规则页的计费 / 不收 */
export type RoomPriceSource = 'table' | 'plan' | 'legacy' | 'rule' | 'none';
export const ROOM_PRICE_SOURCE_LABELS: Record<RoomPriceSource, string> = {
  table: '现在照价格表收',
  plan: '现在照旧收费方案收',
  legacy: '现在照旧价目表收',
  rule: '现在照规则页的计费收',
  none: '现在不收房费',
};

/**
 * switch：价格表定了价，但「新房费计价」没开，还照旧的收；
 * unset：还没纳入价格表（没设收法），只有旧价；
 * mode：价格表的收法不适用于开单计时的房，照规则页收；
 * zero：定了要收的，现在却收不到
 */
export type LegacyRoomIssue = 'zero' | 'mode' | 'switch' | 'unset';
export const LEGACY_ROOM_ISSUES: readonly LegacyRoomIssue[] = ['zero', 'mode', 'switch', 'unset'];
export const LEGACY_ISSUE_LABELS: Record<LegacyRoomIssue, string> = {
  zero: '现在收不到房费',
  mode: '价格表的收法用不上',
  switch: '价格表定了价，还没启用',
  unset: '价格表还没设收法',
};
const USE_PARTY_MODE = '在价格表把这一行改成按小时、只卖套餐、按人按小时或不收';
const FIXES: Record<Exclude<LegacyRoomIssue, 'zero'>, string> = {
  mode: USE_PARTY_MODE,
  switch: '核对价格后，在「房间 → 规则」打开「新房费计价」，打开以后开的房照价格表收',
  unset: '在价格表给这一行设收法',
};

/** 这一种情况要做什么：收不到房费的，两类房、开关开没开，做法不一样 */
export function legacyIssueFix(r: Pick<LegacyRoomPriceRow, 'issue' | 'kind'>, newRoomFee: boolean): string | null {
  if (r.issue !== 'zero') return r.issue && FIXES[r.issue];
  if (r.kind === 'party') return USE_PARTY_MODE;
  return newRoomFee ? '这个收法技师服务的房开始不了计费，在价格表换成按小时、按摩后计时、只卖套餐或不收' : FIXES.switch;
}

export interface LegacyRoomPriceRow {
  spaceId: number;
  code: string;
  /** 归到的房型；归不上的为空 */
  category: string;
  /** 技师服务房 / 开单计时房 */
  kind: 'service' | 'party';
  /** 价格表那一行怎么收；没设为 null */
  tableText: string | null;
  /** 旧「房间价格」里对上的那一行；没有为 null */
  legacyText: string | null;
  legacyBy: LegacyMatchedBy | null;
  now: RoomPriceSource;
  issue: LegacyRoomIssue | null;
  /** 价格表已经管了、但开着的这一单是改动以前开的，要照旧价收完；没有为 null */
  running: { since: string; usageNo: string | null } | null;
}

export interface LegacyRoomPriceScan {
  /** 「新房费计价」现在开着没有 */
  newRoomFee: boolean;
  /** 「按导入的房间价格」开着没有：关着的旧价本来就不用 */
  catalogOn: boolean;
  /** 有要处理的，或还有单要照旧价收完的 */
  rows: LegacyRoomPriceRow[];
  /** 一共看了几间 */
  scanned: number;
}

/** 情况一样的几间并成一条：房型、价格表收法、旧价、现在照哪处收、要处理什么都一样 */
export interface LegacyRoomGroup extends Omit<LegacyRoomPriceRow, 'spaceId' | 'code' | 'running'> {
  key: string;
  codes: string[];
  running: { code: string; since: string; usageNo: string | null }[];
}

/** 扫描结果给人看：情况一样的并一条，收不到钱的排最前面，只剩收尾的排最后 */
export function groupLegacyRooms(rows: readonly LegacyRoomPriceRow[]): LegacyRoomGroup[] {
  const groups = new Map<string, LegacyRoomGroup>();
  for (const { spaceId: _id, code, running, ...r } of rows) {
    const key = JSON.stringify([r.issue, r.category, r.kind, r.tableText, r.legacyText, r.legacyBy, r.now]);
    const g = groups.get(key) ?? { ...r, key, codes: [], running: [] };
    g.codes.push(code);
    if (running) g.running.push({ code, ...running });
    groups.set(key, g);
  }
  const rank = (g: LegacyRoomGroup) => (g.issue ? LEGACY_ROOM_ISSUES.indexOf(g.issue) : LEGACY_ROOM_ISSUES.length);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || a.category.localeCompare(b.category, 'zh-CN'));
}

/** 每种情况几间（没有的不在里面），照要紧的先后 */
export const legacyIssueCounts = (rows: readonly LegacyRoomPriceRow[]): { issue: LegacyRoomIssue; count: number }[] =>
  LEGACY_ROOM_ISSUES.map((issue) => ({ issue, count: rows.filter((r) => r.issue === issue).length })).filter((x) => x.count > 0);
