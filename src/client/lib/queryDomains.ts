// 改了一类数据，该刷新哪些缓存：全在这一张表里（docs/CONVENTIONS.md 第 5 节）。
// 同一份价格、名称、上下架散在二十几个互不相连的查询键下面，原来每个保存自己列一串，漏一个就有一页一直是旧的
// （门票保存只刷票种那一份，价目表「门店价格」、券、签赠、套餐都还是旧票价）。现在写完只说「哪一类变了」：
//   invalidateDomain(qc, 'prices')
// 新加一处读价格、名称、上下架的查询，把它的键补进对应的领域；`npm run check:code` 会核对。
//
// 只写到二、三级前缀，不整棵刷 ['frontdesk']、['dining']、['admin']：那下面还挂着看板、账单、历史。
// 失效只让正开着的查询重取，没开着的只标过期，所以范围宽一些不多花请求。

import type { Query, QueryKey } from '@tanstack/react-query';
import { announceDomains } from './tabSignal';

type Prefixes = readonly (readonly string[])[];

/** 商品库是汇总表，哪一类可售项变了都跟着变；后台首页写着各有几样 */
const LIBRARY = [
  ['admin', 'product-library'],
  ['admin', 'overview'],
] as const satisfies Prefixes;

/** 券、签赠、次卡、权益、团队套餐：能选的项目与票种、写着的价 */
const PACKAGES = [['group-packages'], ['group-bookings'], ['coupons'], ['gifts'], ['count-card-types'], ['benefits']] as const satisfies Prefixes;

/** 前台正开着的账：结账核对、手牌账单、预付报价都由服务端按现价现算 */
const BILLS = [
  ['frontdesk', 'checkout-preview'],
  ['frontdesk', 'visit'],
  ['frontdesk', 'prepay-quote'],
] as const satisfies Prefixes;

/** 收银项目自己，和直接列收银项目的后台卡片 */
const ITEMS = [
  ['catalog'],
  ['price-catalog'],
  ['admin', 'price-catalog'],
  ['admin', 'catalog-official'],
  ['service-fee-exempt'],
  ['admin', 'item-room-groups'],
  ['admin', 'room-categories'],
  ['admin', 'locations'],
  ['admin', 'kangmei-commission-rules'],
  ['inv', 'recipes'],
] as const satisfies Prefixes;

/** 菜品就是收银项目：菜品管理、点单页、厨房、客房点单、电子菜单、工作台画布、酒水牌都读 */
const MENUS = [
  ['dining', 'dishes'],
  ['dining', 'menu'],
  ['dining', 'kitchen'],
  ['room-center', 'order-menu'],
  ['admin', 'dining'],
  ['print-drinks'],
  ['admin', 'emenu'],
  ['emenu'],
  ['studio', 'menu'],
  ['studio', 'menus'],
  ['studio', 'catalog'],
  ['studio', 'preview-menus'],
  ['mp', 'food'],
  ['mp', 'admin'],
] as const satisfies Prefixes;

/** 技师能做哪些项目、排钟与预约上的项目名 */
const TECHNICIANS = [['clockroom'], ['admin', 'technicians'], ['technician-admin'], ['frontdesk', 'technicians'], ['bookings'], ['tech-bookings']] as const satisfies Prefixes;

/** 台位、派对房这些开单计时的，和房态 */
const TABLES = [
  ['room-center'],
  ['usages'],
  ['admin', 'usage-rules'],
  ['admin', 'table-prices'],
  ['leisure'],
  ['admin', 'play-pass'],
  ['admin', 'room-center-rules'],
  ['admin', 'room-fee-plans'],
  ['items', 'room-options'],
] as const satisfies Prefixes;

export const QUERY_DOMAINS = {
  /** 收银项目的名称、价格、分类、启停：全品类价目表、消费项目、本店价、正式表、项目分类、要不要技师、不收服务费 */
  prices: [...ITEMS, ...MENUS, ...TECHNICIANS, ...TABLES, ...PACKAGES, ...BILLS, ...LIBRARY],
  /** 门票票种与前台规则 */
  tickets: [['frontdesk', 'ticket-types'], ['frontdesk', 'rules'], ['admin', 'price-catalog', 'store-linked'], ['admin', 'dining'], ...PACKAGES, ...BILLS, ...LIBRARY],
  /** 菜品：改价、改名、上下架、做法、图文 */
  dishes: [['catalog'], ['service-fee-exempt'], ['inv', 'recipes'], ['admin', 'locations'], ...MENUS, ...PACKAGES, ...LIBRARY],
  /** 沽清：还剩几份 */
  soldout: [['dining', 'menu'], ['dining', 'kitchen'], ['dining', 'dishes'], ['room-center', 'order-menu'], ['emenu']],
  /** 电子菜单的分类与版面，不动菜品的价 */
  emenu: [['admin', 'emenu'], ['emenu'], ['studio', 'menu'], ['studio', 'menus'], ['studio', 'catalog'], ['studio', 'preview-menus']],
  /** 餐段与餐价（餐饮规则） */
  meals: [['admin', 'dining'], ['dining'], ['room-center', 'order-menu'], ['emenu'], ['admin', 'price-catalog', 'store-linked'], ...BILLS, ...LIBRARY],
  /** 房间价格表、房型、房间与台位的台账、开单即占用、畅玩券 */
  rooms: [
    ['admin', 'room-price-table'],
    ['admin', 'room-categories'],
    ['admin', 'rooms'],
    ['admin', 'spaces'],
    ['admin', 'hall-zones'],
    ['admin', 'item-room-groups'],
    ['admin', 'price-catalog'],
    ['rooms'],
    ['clockroom'],
    ['bookings'],
    ['coupons'],
    ...TABLES,
    ...BILLS,
    ...LIBRARY,
  ],
  /** 充值套餐、券模板、签赠类型、次卡、团队套餐自己 */
  packages: [['catalog'], ...PACKAGES, ...LIBRARY],
  /** 只动商品库的归类与编码：收银目录、菜品图文上写着编码 */
  library: [...LIBRARY, ['catalog'], ['dining', 'dishes']],
} as const satisfies Record<string, Prefixes>;

export type QueryDomain = keyof typeof QUERY_DOMAINS;

const under = (key: QueryKey, prefix: readonly unknown[]) => prefix.every((part, i) => key[i] === part);
const same = (a: QueryKey, b: QueryKey) => a.length === b.length && under(a, b);

/** 这个查询键在不在这几类里 */
export const inDomains = (key: QueryKey, domains: readonly QueryDomain[]) => domains.some((d) => QUERY_DOMAINS[d].some((prefix) => under(key, prefix)));

/** 用得到的只有这一个方法（用例里不必造整个 QueryClient） */
interface Invalidator {
  invalidateQueries: (filters: { predicate: (q: Pick<Query, 'queryKey'>) => boolean }) => Promise<void>;
}

const refresh = (qc: Invalidator, domains: readonly QueryDomain[], keep?: QueryKey) =>
  // 一次按条件失效：两个领域、两个前缀都管着的查询也只重取一次
  qc.invalidateQueries({ predicate: (q) => !(keep && same(q.queryKey, keep)) && inDomains(q.queryKey, domains) });

export interface InvalidateOptions {
  /** 刚用保存的回包 setQueryData 写好的那个键：它已经是最新的，不再取一遍；它下面的（改动记录之类）照常刷新 */
  keep?: QueryKey;
}

/**
 * 写成功（或结果查回）以后叫一次：这几类数据的缓存全部过期，正开着的马上重取；同一个浏览器别的标签页也跟着刷。
 * 返回的 Promise 等本页正开着的都取回来；只想通知的前面加 void。
 */
export function invalidateDomain(qc: Invalidator, domain: QueryDomain | readonly QueryDomain[], opts: InvalidateOptions = {}): Promise<void> {
  const domains = typeof domain === 'string' ? [domain] : domain;
  announceDomains(domains);
  return refresh(qc, domains, opts.keep);
}

/** 别的标签页改了东西：这边照着刷，不再往外传（App.tsx 挂着） */
export const refreshFromOtherTab = (qc: Invalidator, domains: readonly string[]) =>
  refresh(
    qc,
    domains.filter((d): d is QueryDomain => Object.hasOwn(QUERY_DOMAINS, d)),
  );
