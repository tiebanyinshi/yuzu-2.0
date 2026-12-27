// 价目表展示逻辑：门票单价匹配、餐饮隐藏非对客费用并补齐「晚餐自助 ¥399/位」。
import type { PriceTier } from '../../../src/shared/catalog';
import type { MpPriceItem, MpPrices, MpTicket } from '../../../src/shared/mp';
import { minutes, price } from './format';

const TIERS: PriceTier[] = ['standard', 'professional', 'premium'];
const TIER_LABELS: Record<PriceTier, string> = { standard: '标准', professional: '专业', premium: '优选' };
const WELLNESS = /按摩|SPA|spa|理疗|疗愈|护理|足|推拿|指压/;
const TICKET_24H = /24\s*(?:h|H|小时)/;
const TICKET_12H = /12\s*(?:h|H|小时)/;
const HIDDEN_DINING_ITEM = /包房|房费|专职服务员|开瓶费/;
const DINNER_BUFFET_PRICE = 39900;

export interface PriceCell {
  label: string;
  value: string;
}
export interface PriceRow {
  key: string;
  name: string;
  meta: string;
  intro: string;
  image: string;
  cells: PriceCell[];
}
export interface PriceTab {
  key: string;
  label: string;
}

/** 价格为 0 的（儿童免票等）写「免费」 */
export const priceText = (cents: number) => (cents === 0 ? '免费' : price(cents));

/** 按门票名称匹配应展示的单一价格（分）：24H 取 24 小时价，12H 取 12 小时价，其余取单价 */
export function pickTicketPrice(t: MpTicket): number {
  if (TICKET_24H.test(t.name)) return t.price24h;
  if (TICKET_12H.test(t.name)) return t.price12h;
  return t.price12h;
}

/** 餐饮板块不对客展示的项目（包房房费、专职服务员、开瓶费） */
export function isHiddenPriceItem(item: MpPriceItem): boolean {
  return item.category === '餐饮' && HIDDEN_DINING_ITEM.test(item.name);
}

export function tabsOf(d: MpPrices): PriceTab[] {
  const tabs: PriceTab[] = d.tickets.length ? [{ key: 'tickets', label: '门票' }] : [];
  const seen: Record<string, boolean> = {};
  for (const i of d.items) {
    if (isHiddenPriceItem(i)) continue;
    if (seen[i.category]) continue;
    seen[i.category] = true;
    tabs.push({ key: 'cat:' + i.category, label: i.category });
  }
  return tabs;
}

/** 首页的 TASTE、WELLNESS 指到哪一类 */
export function resolveTab(tabs: PriceTab[], want: string | null): string | null {
  if (!want) return null;
  if (want === 'wellness') {
    const hit = tabs.filter((t) => t.key !== 'tickets' && WELLNESS.test(t.label))[0];
    return hit ? hit.key : null;
  }
  return tabs.some((t) => t.key === want) ? want : null;
}

function itemMeta(i: MpPriceItem): string {
  const parts: string[] = [];
  if (i.durationMinutes) parts.push(minutes(i.durationMinutes));
  if (i.gender === 'female') parts.push('仅女宾');
  if (i.gender === 'male') parts.push('仅男宾');
  return parts.join(' · ');
}

export function rowsOf(d: MpPrices, key: string, resolveImage: (imageId: number) => string): { rows: PriceRow[]; tiers: string } {
  if (key === 'tickets') {
    return {
      tiers: '',
      rows: d.tickets.map((t, n) => ({
        key: 't' + n,
        name: t.name,
        meta: t.note,
        intro: '',
        image: '',
        cells: [{ label: '', value: priceText(pickTicketPrice(t)) }],
      })),
    };
  }
  const items = d.items.filter((i) => 'cat:' + i.category === key && !isHiddenPriceItem(i));
  // 这一类用到的档位（标准、专业、优选，按这个顺序）
  const tiers = TIERS.filter((t) => items.some((i) => i.prices.some((p) => p.tier === t)));
  const rows: PriceRow[] = [];
  if (key === 'cat:餐饮' && !items.some((i) => i.name.indexOf('晚餐自助') >= 0)) {
    rows.push({
      key: 'i-dinner-buffet',
      name: '晚餐自助',
      meta: '按位计费',
      intro: '',
      image: '',
      cells: [{ label: '', value: price(DINNER_BUFFET_PRICE) + '/位' }],
    });
  }
  for (const i of items) {
    rows.push({
      key: 'i' + i.id,
      name: i.name,
      meta: itemMeta(i),
      intro: i.intro,
      image: i.imageId ? resolveImage(i.imageId) : '',
      cells: tiers.map((t) => {
        const p = i.prices.filter((x) => x.tier === t)[0];
        return { label: tiers.length > 1 ? TIER_LABELS[t] : '', value: p ? priceText(p.price) : '—' };
      }),
    });
  }
  return {
    tiers: tiers.length > 1 ? tiers.map((t) => TIER_LABELS[t]).join(' · ') : '',
    rows,
  };
}
