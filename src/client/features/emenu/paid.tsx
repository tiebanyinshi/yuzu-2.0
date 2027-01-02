// 自助桌上「另收费」的样子（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 3 节）：菜单卡、大图、搜索、未下单上的小标，
// 与未下单、确认框共用的两行数。哪道菜另收费由门店系统随菜单给（extraCharge），只在自助桌上写；收费区的桌样样收钱，不标。

import type { CSSProperties } from 'react';
import type { BuffetTotals } from '@shared/buffet-drinks';
import { formatYuan } from '@shared/money';
import { useLang, useM } from './i18n';

/** 「另收费」小标。细边、深字：压在浅底上看得清，又不抢菜名和价格 */
export function PaidBadge({ style }: { style?: CSSProperties }) {
  const en = useLang() === 'en';
  return (
    <span
      className={en ? 'em-en' : undefined}
      style={{
        display: 'inline-block',
        flex: 'none',
        padding: en ? '1.5px 3px' : '1.5px 4px',
        border: '0.5px solid var(--em-tan)',
        borderRadius: 1.5,
        fontSize: en ? 8 : 9,
        lineHeight: '9px',
        letterSpacing: 0,
        color: 'var(--em-ink)',
        whiteSpace: 'nowrap',
        ...style,
      }}
      data-testid="emenu-paid-badge"
    >
      {useM().paidBadge}
    </span>
  );
}

/**
 * 自助桌的两行数：自助菜品几份、结算 ¥0；另收费的酒水几份、多少钱、记在哪张手牌上。没有手牌的（断网点餐）没有第二行，那时点不了酒水。
 * 这几个数就是下单时交给门店系统核对的（expectedTotal、expectedPaid），对不上整单拒绝
 */
export function SplitLines({ totals, tagCode, style }: { totals: BuffetTotals; tagCode: string; style?: CSSProperties }) {
  const m = useM();
  return (
    <div className={useLang() === 'en' ? 'em-en' : undefined} style={{ textAlign: 'center', whiteSpace: 'nowrap', ...style }}>
      <div style={{ color: 'var(--em-mute)' }} data-testid="emenu-split-free">
        {m.splitFree(totals.freeQuantity)}
      </div>
      {(tagCode || totals.paidQuantity > 0) && <div data-testid="emenu-split-paid">{m.splitPaid(totals.paidQuantity, formatYuan(totals.paidTotal), tagCode)}</div>}
    </div>
  );
}
