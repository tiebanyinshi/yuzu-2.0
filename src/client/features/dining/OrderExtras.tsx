// 8.1.15《浴族系统需求汇总》块 B3（docs/DINING_V8115.md 第 4 节）：点单的几个插入点，单独放在这里——
//   · useOrderOutlets：这个岗位能在哪几处下单（在餐厅 / 水吧 / 果吧下单三项权限），只列这几处；
//   · guestParams：找客人的查询参数（手牌号、房号至少一样；只填房号按这间房现在的客人找，都填时房号是送到哪）；
//   · orderExtras：下单时多带的送达房号、只填房号的核对、整单备注。
// 旧版点单页的整单备注输入框、出品口核对 8.3.24 随旧版点单删了（QM9、QM10）；吧台、前台加项目还用这里的几个。

import { DINING_OUTLET_KEYS, type DiningGuest, type DiningOutlet } from '@shared/dining';
import { OUTLET_ORDER_PERMISSIONS } from '@shared/dining-v8115';
import { useCan } from '../../lib/session';

/** 这个岗位能下单的出品口 */
export function useOrderOutlets(): DiningOutlet[] {
  const can = useCan();
  return DINING_OUTLET_KEYS.filter((o) => can(OUTLET_ORDER_PERMISSIONS[o]));
}

/** 找客人的查询参数：手牌号、房号至少一样 */
export const guestParams = (tag: string | null, room: string | null) => new URLSearchParams({ ...(tag ? { tag } : {}), ...(room ? { room } : {}) }).toString();

/**
 * 下单多带的：按房号找到的客人带「只填房号」（服务端在挂账的事务里再核对一次这间房还是他）与房号，都填的带房号（写在送达位置），
 * 有整单备注的带备注；都没有时与原来的请求一样
 */
export function orderExtras(g: DiningGuest | null, note: string) {
  const room = g?.deliverRoom ?? '';
  return { ...(room ? { deliverRoom: room } : {}), ...(room && g?.via === 'room' ? { roomOnly: true } : {}), ...(note.trim() ? { orderNote: note.trim() } : {}) };
}
