/**
 * 桌台写完的结果先放进看板（内测复盘，2027-01-01）：结账、清台、恢复、转台成功以后，看板要等下一次取回来才变；这一小段里按键认的还是旧看板——
 * 结完账按 F9 说「还没结账」、清完台按回车说「待清台」、转过去的桌按回车又问几位。开台的在 deskFresh.ts 的 withOpenedTable。
 * 随后照旧重取，重取回来整份替换，这里改的只用这一小段。纯逻辑（不依赖 React），tests/table-desk-fresh-unit.test.ts 直接测。
 */
import type { TablesBoard } from '@shared/dining';
import type { TableActionResult } from '@shared/dining-v8115';
import { roughBrief } from './tableDeskBills';
import type { Tile } from './tableDeskModel';

const patch = (b: TablesBoard, to: (t: Tile) => Tile): TablesBoard => ({ ...b, tables: b.tables.map(to) });
const has = (t: Tile, sid: number) => t.session?.id === sid || !!t.shared?.some((x) => x.id === sid);

/** 这几次开台不在桌上了（结了、清了、转走了）：主单走了，拼台最早的那张顶上来，与门店系统排的一样 */
function withoutBills(b: TablesBoard, ids: readonly number[]): TablesBoard {
  return patch(b, (t) => {
    if (!ids.some((id) => has(t, id))) return t;
    const shared = (t.shared ?? []).filter((x) => !ids.includes(x.id));
    if (t.session && !ids.includes(t.session.id)) return { ...t, shared };
    const [next, ...rest] = shared;
    return { ...t, session: next ? roughBrief(next, t.id, { guests: next.guests, kind: next.kind, openedAt: b.serverTime }) : null, shared: rest };
  });
}

/** 结了账的几次开台（并台的一组都在里面）；toDirty：餐饮规则「结账后先待清台」开着，这几张桌转待清台（维修中的不动） */
export function withSettled(b: TablesBoard, ids: readonly number[], toDirty: boolean): TablesBoard {
  const here = b.tables.filter((t) => ids.some((id) => has(t, id))).map((t) => t.id);
  return patch(withoutBills(b, ids), (t) => (toDirty && here.includes(t.id) && t.state === 'available' ? { ...t, state: 'dirty', stateSince: b.serverTime } : t));
}

/**
 * 清台、恢复使用、包房结单；ended 是这一下结束的那次开台（自助桌、平板手牌开的台、包房结单），没有为 null。
 * 维修、撤销结单等重取；按原编号查回的也等重取：那以后桌子可能又变了
 */
export function withTableAction(b: TablesBoard, r: TableActionResult, ended: number | null, toDirty: boolean): TablesBoard {
  const state = r.kind === 'clear' || r.kind === 'restore' ? 'available' : r.kind === 'room_close' ? (toDirty ? 'dirty' : 'available') : null;
  if (!state || r.replayed) return b;
  return patch(ended === null ? b : withoutBills(b, [ended]), (t) => (t.id === r.tableId && !t.session ? { ...t, state, stateSince: r.at, maintenanceReason: null, maintenanceUntil: null } : t));
}

/** 转台：这张单从原来那桌挪到 toId（只转选中的这一张，拼台的另几张留在原桌） */
export function withMoved(b: TablesBoard, sid: number, toId: number): TablesBoard {
  const from = b.tables.find((t) => has(t, sid));
  if (!from || from.id === toId) return b;
  const row = from.shared?.find((x) => x.id === sid);
  const session = row ? roughBrief(row, toId, { guests: row.guests, kind: row.kind, openedAt: b.serverTime }) : { ...from.session!, tableId: toId };
  return patch(withoutBills(b, [sid]), (t) => (t.id === toId && !t.session ? { ...t, session } : t));
}
