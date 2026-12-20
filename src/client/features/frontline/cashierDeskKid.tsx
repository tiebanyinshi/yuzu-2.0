/**
 * 前台体验 04（店主 2026-12-15）：发卡台标了「儿童」的手牌，收银台要看得见——牌号旁标「儿童」，门票那一行写清现在按哪种票、多少钱算，
 * 提醒核实门店的免票 / 儿童票条件（例如身高）。只提醒：不因为标了儿童自动免票，也不在散客发牌时选票种（CRMZ3）；
 * 调票照旧在收银台选中门票按 →，免票的授权规矩不变。
 */
import { kidsCount, kidsLabel, type VisitKids } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { cn } from '../../lib/utils';

/** 客人类型是不是儿童（和看板「到店时段」的口径一样：发牌时类型选了「儿童」） */
export const isKid = (category: string | null | undefined): boolean => category === '儿童';

/** 牌号旁的「儿童」标 */
export function KidMark({ code, className }: { code: string; className?: string }) {
  return (
    <span className={cn('rounded-sm bg-yuzu-soft px-1 text-[12px] font-bold text-yuzu-deep', className)} data-testid={`kid-mark-${code}`}>
      儿童
    </span>
  );
}

/**
 * 门票行下面那一句：儿童现在按哪种票、多少钱算；要收钱的提醒核实条件再调票，已经是 ¥0 的只说明。
 * how = 这张怎么调票（焦点手牌「按 → 改票种」，同组别的手牌「切到这张改票种」）
 */
export function kidTicketNote(ticketName: string, payable: number, how: string): string {
  return payable > 0 ? `儿童 · 现在按「${ticketName}」${formatYuan(payable)} 算，没有自动免票。核实门店条件（如身高）后${how}` : `儿童 · 门票「${ticketName}」${formatYuan(0)}`;
}

/**
 * 店主 2026-12-17：记在这张牌上的 1 米以下儿童（免票、不发手牌，跟着这张牌结账离店）——「带男童 1 · 女童 1」。
 * 门票、账单都不动，只让收银员看得见、结账时心里有数。没有时什么都不画
 */
export function SmallKidsMark({ kids, code, note = false, className }: { kids: VisitKids | null | undefined; code: string; note?: boolean; className?: string }) {
  if (!kids || kidsCount(kids) === 0) return null;
  return (
    <span className={cn('rounded-sm bg-yuzu-soft px-1 text-[12px] font-bold text-yuzu-deep', className)} title="1 米以下儿童：免票、不发手牌，跟着这张牌结账离店" data-testid={`small-kids-${code}`}>
      带{kidsLabel(kids)}
      {note && <span className="font-normal">（1 米以下免票，不收费）</span>}
    </span>
  );
}
