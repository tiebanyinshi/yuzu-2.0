// 新版点单（OrderDeskPage）认刷卡的那一段（需求方 2026-12-01，共用部件 deskCard.ts）。页面已经到 1500 行的治理上限，这一段单独放。
//
// 这一页怎么读：
//   · 平时滴卡 = 敲了这个牌号回车，只按手牌找（不再对桌号、房号）；单里有菜照旧先问换不换人，正在敲的菜名、份数留在框里；
//   · 「挂到哪张手牌」「看谁的点菜单」「酒水记到哪张手牌」这几句就地问里滴卡 = 答了这个牌号；
//   · 同一单（点给的就是这张牌）再滴只提示「本次已刷」；
//   · 别的就地问（份数、金额、原因、换人……）、做法面板、点菜单开着、正在找人、正在下单时不读，只提示一句，读卡器打的字恢复成滴卡前的；
//   · 点单的人不一定有前台权限：查芯片号先用餐厅的接口（任一出品口的点单权限或「厨房出品」），没有再用前台的（「查看在店手牌」）。
import { useEffect, useRef } from 'react';
import type { DiningGuest } from '@shared/dining';
import { TAG_CODE_PATTERN } from '@shared/frontdesk';
import { normalizeCardUid, type TagByCard, type TagCardFound } from '@shared/frontdesk-risk';
import type { Permission } from '@shared/permissions';
import { api } from '../../lib/api';
import { useDeskCardSwipe, type CardMessage, type DeskCardHit } from './deskCard';
import type { useAsk } from './deskKit';
import { tagBlocked } from './deskTagText';
import { onThisTag } from './dishOrderKit';

/** 自助桌的酒水另收费，下单前问记到哪张手牌（orderDeskBuffet.tsx） */
export const DRINK_TAG_ASK = '酒水记到哪张手牌';
/** 这几句就地问问的就是手牌号：滴卡 = 答了这个牌号。别的就地问里滴卡不读 */
export const ORDER_TAG_ASKS: readonly string[] = ['挂到哪张手牌', '点菜单', DRINK_TAG_ASK];

/**
 * 读卡器打的头几个字页面先收到（deskCard 从第 4 个字起才拦）：点菜单里的 C / S、就地问一句里按数字选一项是马上生效的动作，
 * 先等一下，后面紧跟着来了字（读卡器一串字的间隔不超过 120 毫秒）就是读卡器打的，不算
 */
export const LONE_MS = 150;

/** 按芯片号查到的牌能不能点单：要有在店的客人 */
export const cardProblemForOrder = (f: TagCardFound) => tagBlocked(f, '点单');

/**
 * 餐厅的按芯片号查手牌（/api/dining/tags/by-card）认这几样权限的任一样（8.3.46：点单清单第 14 项、后厨第 12 项、吧台第 11 项）：
 * 任一出品口的点单权限，或「厨房出品」——吧台员、康美部、出品部厨师滴卡都能查
 */
export const DINING_CARD_PERMS: readonly Permission[] = ['dining.orderRestaurant', 'dining.orderRestaurantDrinks', 'dining.orderWater', 'dining.orderFruit', 'dining.kitchen'];

/** 这个账号滴卡能不能按芯片号查到牌号 */
export const canLookupCard = (can: (perm: Permission) => boolean) => DINING_CARD_PERMS.some(can) || can('frontdesk.read');

/**
 * 按芯片号查手牌：有点单或「厨房出品」的权限用餐厅的接口（返回和前台的一样，只是不给来访编号），没有就用前台的（要「查看在店手牌」）；
 * 都没有的查不了芯片号：像牌号的（扫了印着牌号的码）照样当牌号，其余写明是权限的事。点单、吧台、后厨出品几页共用这一个
 */
export function orderCardLookup(can: (perm: Permission) => boolean) {
  return (uid: string): Promise<TagByCard> => {
    const q = encodeURIComponent(uid);
    if (DINING_CARD_PERMS.some(can)) return api.get<TagByCard>(`/api/dining/tags/by-card?uid=${q}`);
    if (can('frontdesk.read')) return api.get<TagByCard>(`/api/frontdesk/tags/by-card?uid=${q}`);
    if (TAG_CODE_PATTERN.test(normalizeCardUid(uid))) return Promise.resolve({ found: false, cardUid: uid });
    return Promise.reject(new Error('你的岗位查不了芯片号：要点单或「厨房出品」的权限，或前台「查看在店手牌」'));
  };
}

/**
 * 马上生效的单键动作等 LONE_MS 再做：这中间又来了字（读卡器在打）就不做。按键在捕获阶段看（deskCard 拦下的字页面收不到）。
 * 等着的时候人按了回车：回车不算「后面又来了字」（读卡器一串字的第 2–4 个字早就把等着的动作取消了），
 * 等着的动作马上做，这一下回车拦下（不再按回车选高亮的那一项）。人按 3 再马上回车就是选第 3 项
 */
export function useLoneKey() {
  const pending = useRef<{ run: () => void; timer: number } | null>(null);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const p = pending.current;
      if (!p) return;
      if (e.key === 'Enter' && !e.isComposing) {
        window.clearTimeout(p.timer);
        pending.current = null;
        e.preventDefault();
        e.stopPropagation();
        p.run();
      } else if (e.key.length === 1) {
        window.clearTimeout(p.timer);
        pending.current = null;
      }
    };
    window.addEventListener('keydown', on, true);
    return () => {
      window.removeEventListener('keydown', on, true);
      if (pending.current) window.clearTimeout(pending.current.timer);
      pending.current = null;
    };
  }, []);
  return (run: () => void) => {
    if (pending.current) window.clearTimeout(pending.current.timer);
    const p = {
      run,
      timer: window.setTimeout(() => {
        if (pending.current === p) pending.current = null;
        run();
      }, LONE_MS),
    };
    pending.current = p;
  };
}

/** 点给谁（页面的 Target 里用得到的那几样） */
type OrderTarget = { kind: 'guest'; g: Pick<DiningGuest, 'visitId' | 'tagCode' | 'roomClosed'> } | { kind: 'table'; sessionId: number };

/** 页面现在的样子 */
export interface OrderCardState<T extends OrderTarget, P extends { dish: { name: string } }> {
  active: boolean;
  kit: ReturnType<typeof useAsk>;
  target: T | null;
  /** 底部输入框里的字（光标不在框里时页面把敲的字送进框里，读卡器打完恢复） */
  text: string;
  setText: (t: string) => void;
  /** 做法面板：数字键是选做法，读卡器打完恢复成滴卡前选的 */
  picking: P | null;
  setPicking: (p: P | null) => void;
  sheetOpen: boolean;
  finding: boolean;
  busy: boolean;
}

/** 刷到牌以后页面做什么 */
export interface OrderCardActions<T> {
  can: (perm: Permission) => boolean;
  toast: (t: { tone: 'success' | 'info' | 'error'; title: string }) => void;
  /** 只按手牌找这位客人（找不到页面自己提示，返回 null） */
  findTag: (code: string) => Promise<T | null>;
  /** 换成这位（单里有菜照旧先问换不换人；正在敲的菜名、份数留在框里）。换成了给 true；按了「不换」或 Esc 给 false */
  switchTo: (t: T) => Promise<boolean>;
  /** 问牌号的就地问里滴到一张牌：页面记下「这是滴卡答的」，再答这一句 */
  answer: (code: string) => void;
}

export function useOrderCardSwipe<T extends OrderTarget, P extends { dish: { name: string } }>(st: OrderCardState<T, P>, act: OrderCardActions<T>) {
  const { kit, target, picking } = st;
  const tagAsk = !!kit.ask && ORDER_TAG_ASKS.includes(kit.ask.title);
  const paused = st.busy
    ? '正在下单：刷卡没有读，下完再刷'
    : st.finding
      ? '正在找客人：刷卡没有读，稍等再刷'
      : kit.ask && !tagAsk
        ? `正在「${kit.ask.title}」：刷卡没有读，卡号也没有填进去；先回车或 Esc 结束这一步，再刷`
        : picking
          ? `正在选「${picking.dish.name}」的做法：刷卡没有读；选完或按 Esc 以后再刷`
          : st.sheetOpen
            ? '点菜单开着：刷卡没有读；按 Esc 关掉点菜单再刷'
            : null;
  const swipe = useRef<ReturnType<typeof useDeskCardSwipe> | null>(null);
  swipe.current = useDeskCardSwipe<{ text: string; kitText: string; picking: P | null }>({
    active: st.active,
    paused,
    lookup: orderCardLookup(act.can),
    opKey: target ? (target.kind === 'guest' ? `v${target.g.visitId}` : `t${target.sessionId}`) : null,
    // 同一单：点给的就是这张牌
    isDuplicate: (c) => !tagAsk && onThisTag(target, c),
    check: cardProblemForOrder,
    snapshot: () => ({ text: st.text, kitText: kit.text, picking }),
    restore: (was) => {
      st.setText(was.text);
      if (kit.ask) kit.onInput(was.kitText);
      st.setPicking(was.picking);
    },
    // 等页面找完人再处理下一张；换人的问句不等（问着的时候再滴卡是 paused）。
    // 换人问句里按了「不换」或 Esc：这张没点给谁，从「本次已刷」里拿掉，马上再滴还会问
    onTag: async (hit: DeskCardHit) => {
      if (tagAsk) return (act.answer(hit.code), true);
      const next = await act.findTag(hit.code);
      if (next)
        void act.switchTo(next).then((ok) => {
          if (!ok) swipe.current?.forget(hit.code);
        });
      return !!next;
    },
    onMessage: (m: CardMessage) => act.toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text }),
  });
  return swipe.current;
}
