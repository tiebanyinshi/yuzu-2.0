// 不收服务费的项目集中设（2026-12-18，PENDING_DECISIONS FJ56）：后台「手牌 → 前台规则」服务费卡片里列出、加入、移出。
// 改的就是消费项目上那一个勾（service_items.no_service_fee，迁移 702，FJ26）：菜品也是消费项目（挂了出品档口的），
// 以前菜品没有地方勾（消费项目页不列菜，菜品编辑也没有这一项），这里给菜和别的项目一个统一的入口。
// 手牌结账、团员结账、桌台结账算服务费时都按这个勾（结账那一刻的勾选）不算这一项。

/** 一次最多改几项（弹窗里勾几项一起加入） */
export const MAX_FEE_EXEMPT_BATCH = 200;

/** 服务费卡片里列的一项（菜、消费项目都在这里；删除了的菜不列） */
export interface FeeExemptItem {
  id: number;
  name: string;
  /** 菜：「餐厅 · 杂项」（出品口 · 小分类）；别的项目：分类 */
  place: string;
  dish: boolean;
  /** 价目（分，全公司的默认档） */
  price: number;
  active: boolean;
  noServiceFee: boolean;
}

export interface FeeExemptList {
  items: FeeExemptItem[];
}

/** 加入 / 移出：这几项的「不收服务费」设成 noServiceFee（整份状态，原样重提结果一样） */
export interface FeeExemptInput {
  itemIds: number[];
  noServiceFee: boolean;
}

/** 搜索比对：不分大小写、不管空格；名称、出品口与分类都能搜 */
export function feeExemptMatches(i: Pick<FeeExemptItem, 'name' | 'place'>, query: string): boolean {
  const q = query.replace(/\s+/g, '').toLowerCase();
  if (!q) return true;
  return `${i.name}${i.place}`.replace(/\s+/g, '').toLowerCase().includes(q);
}
