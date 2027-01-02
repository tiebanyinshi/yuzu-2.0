// 店主 2026-12-15 需求 2：过夜标准与免房费（docs/CRM_ROOM_FLOW.md 第 56 节，待确认 RF91–RF94）。
// 房费照常按「房间价格」表结（起步 + 超时，封顶过夜）；退房、收银台结账时把这间房客人的按摩加起来（照按摩礼遇的口径：
// 价目表按摩那几个板块，打折、改价以后的），到了后台「房态中心规则」里的今日过夜标准，前厅可以点「免房费（已达过夜标准）」免掉这间房的房费；
// 没到不能免，房费那一行也不能赠送、打折、改价压低。免的房费记成那一行的单项折扣（收 0），写明按摩多少、标准多少、谁免的。
// 房态退房、收银台核对与结账、页面共用这一份判断。

import { formatYuan } from './money';

/** 这间房此刻够不够免房费：按摩合计、今日过夜标准（0 = 后台没设）、到没到 */
export interface OvernightCheck {
  massage: number;
  standard: number;
  reached: boolean;
}

/** 到没到：后台没设（0）一律没到 */
export function overnightCheckOf(massage: number, standard: number): OvernightCheck {
  return { massage, standard, reached: standard > 0 && massage >= standard };
}

/** 按钮上、记录里的说法 */
export const OVERNIGHT_WAIVE_LABEL = '免房费（已达过夜标准）';

/** 记在单项折扣上的原因（最多 64 字）：「免房费（已达过夜标准）：按摩 ¥1,880.00 / 标准 ¥1,800.00」 */
export const overnightWaiveReason = (c: OvernightCheck) => `${OVERNIGHT_WAIVE_LABEL}：按摩 ${formatYuan(c.massage)} / 标准 ${formatYuan(c.standard)}`.slice(0, 64);

/** 给前台看的一句：到了说可以免，没到说差多少、不能免，后台没设说去哪设 */
export function overnightText(c: OvernightCheck): string {
  if (c.standard <= 0) return '后台没设今日过夜标准，房费不能免（在「房态中心规则」里设）';
  if (c.reached) return `按摩 ${formatYuan(c.massage)}，到了今日过夜标准 ${formatYuan(c.standard)}：可以免房费`;
  return `按摩 ${formatYuan(c.massage)}，没到今日过夜标准 ${formatYuan(c.standard)}（差 ${formatYuan(c.standard - c.massage)}）：房费不能免`;
}

/** 收银台、房态没到标准时拒绝的那一句 */
export const overnightRefusal = (room: string, c: OvernightCheck) => `${room} ${overnightText(c)}；照「房间价格」收`;

/** 免过房费、结账这一刻按摩又不够了的那一行房费（行名里带着房号）：现在这间房算得上的按摩合计、要到多少 */
export interface StaleOvernightWaive {
  lineId: number;
  tagCode: string;
  name: string;
  massage: number;
  standard: number;
}

/** 收银台收钱之前、结账被拒时同一句：哪一行、差多少、先做什么（结账区窄，写短；标准多少写在明细那一行上） */
export const overnightStaleText = (list: readonly StaleOvernightWaive[]) =>
  `${list.map((w) => `手牌 ${w.tagCode}「${w.name}」免过，现在按摩 ${formatYuan(w.massage)}，离过夜标准差 ${formatYuan(w.standard - w.massage)}`).join('；')}：选中这一行按 → 恢复原价再结账；按摩转给了别的手牌的，把那张一起勾上`;

/** 免过房费的一间房：按摩算哪几张账单的、要到多少 */
export interface WaivedRoom {
  bills: ReadonlySet<number>;
  standard: number;
}

/** 一行按摩：此刻在哪张账单上；from 是转单来的、转过来之前在哪几张账单上（只有这次一起结的账单上的才有） */
export interface MassageLine {
  id: number;
  billId: number;
  amount: number;
  from: readonly number[];
}

/**
 * 每间免过房费的房此刻算得上的按摩合计。先算各自账单上的（同一位客人先后两间房，同一份按摩两间都算，RF92）；
 * 不够的再把转给一起结的手牌的那几行算回来——转走的一行只回得到一间，也不能因此让本来够的另一间变成不够
 * （不然一份按摩转来转去能免两间房的房费）；算回来还是不够的不占着，留给别的房
 */
export function waivedRoomMassage(rooms: readonly WaivedRoom[], lines: readonly MassageLine[]): number[] {
  const held = rooms.map((r) => new Map(lines.filter((l) => r.bills.has(l.billId)).map((l) => [l.id, l.amount])));
  const sum = (i: number) => [...held[i]!.values()].reduce((n, a) => n + a, 0);
  rooms.forEach((room, i) => {
    const back: { line: MassageLine; others: number[] }[] = [];
    for (const line of lines) {
      if (sum(i) >= room.standard) break;
      if (held[i]!.has(line.id) || !line.from.some((b) => room.bills.has(b))) continue;
      const others = rooms.flatMap((_, j) => (j !== i && held[j]!.has(line.id) ? [j] : []));
      if (others.some((j) => sum(j) >= rooms[j]!.standard && sum(j) - line.amount < rooms[j]!.standard)) continue;
      for (const j of others) held[j]!.delete(line.id);
      held[i]!.set(line.id, line.amount);
      back.push({ line, others });
    }
    if (sum(i) >= room.standard) return;
    for (const { line, others } of back) {
      held[i]!.delete(line.id);
      for (const j of others) held[j]!.set(line.id, line.amount);
    }
  });
  return rooms.map((_, i) => sum(i));
}
