import type { ShiftRecord } from './checkout';
import { formatHkd } from './cashier-v8230';
import { formatYuan } from './money';

/** 交班页和交班表都按已保存的实点分币种列差额，不能互相抵销。 */
export function shiftCashDifferences(s: ShiftRecord) {
  const differences: string[] = [];
  if (s.countedCash !== null && s.expectedCash !== null && s.countedCash !== s.expectedCash) {
    const diff = s.countedCash - s.expectedCash;
    differences.push(`${diff > 0 ? '长款' : '短款'} ${formatYuan(Math.abs(diff))}`);
  }
  if (s.countedHkd !== null && s.expectedHkd !== null && s.countedHkd !== s.expectedHkd) {
    const diff = s.countedHkd - s.expectedHkd;
    differences.push(`港元${diff > 0 ? '长款' : '短款'} ${formatHkd(Math.abs(diff))}`);
  }
  return differences;
}

export function shiftCashConclusion(s: ShiftRecord) {
  if (s.status !== 'closed' || s.countedCash === null || s.expectedCash === null) return [];
  const differences = shiftCashDifferences(s);
  return differences.length ? differences : ['账实相符'];
}
