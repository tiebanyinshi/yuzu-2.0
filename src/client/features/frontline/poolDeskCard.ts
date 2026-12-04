/**
 * 新版泡池认刷卡（需求方 2026-12-01：新版里所有敲手牌号的地方都认刷卡；共用部件 deskCard.ts 的 useDeskCardSwipe）。
 *
 * 这一页有两种卡：
 *   · 第一步刷客人的手牌：照 deskCard 的规矩，按芯片号查手牌（前台的 /api/frontdesk/tags/by-card），等于敲了这个牌号；
 *   · 第三步（选好项目以后）刷技师工牌：工牌绑在技师身上（technicians.card_uid），按工牌芯片号认技师，一律算点钟。
 *     工牌在这一页绑（店主 2026-12-02 新老页面合并补的，改掉了需求方 7 A）：选中师傅按 F6，刷卡时 lookup 换成 bindCardLookup——
 *     不查手牌也不查工牌，原样的芯片号填进问句的框里，回车才绑（同旧版「先填、再点绑上」）。
 *
 * 第三步怎么和手牌分开（lookup / onTag，不把工牌当手牌去查）：
 *   · lookup：手上有一单（mode = 'tech'）时，先按工牌芯片号查技师（GET /api/pool/technician?uid=）。查到了，交回一张「工牌」
 *     ——牌号写成 `工牌#工号`（BADGE_PREFIX 开头，手牌号不会这样写），并把这位技师记进 badges；查不到（404）才按手牌的芯片号查。
 *     没有手上的单（mode = 'guest'）时只按手牌查，工牌芯片号查出来是「没绑手牌」；
 *   · onTag：牌号是 BADGE_PREFIX 开头的就是工牌（badgeOf 取出技师），算点钟；其余是手牌——第三步刷到手牌提示「这是手牌，不是工牌」。
 * 共用部件的「本次已刷」照常管手牌（同一单再刷这张手牌不读）；没绑手牌也没绑工牌的卡在第二、三步写「工牌没绑」（swipeMessageFor）。
 */
import { TAG_CODE_PATTERN } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid, type TagByCard, type TagCardFound } from '@shared/frontdesk-risk';
import type { PoolGuest, PoolTechnician } from '@shared/pool';
import { api, ApiError } from '../../lib/api';
import { SWIPE_TEXT, type CardMessage } from './deskCard';

/** 工牌在 onTag 里的「牌号」前缀（手牌号只有字母数字，不会以它开头） */
export const BADGE_PREFIX = '工牌#';
export const badgeCode = (t: Pick<PoolTechnician, 'techNo'>) => `${BADGE_PREFIX}${t.techNo}`;
export const isBadgeCode = (code: string) => code.startsWith(BADGE_PREFIX);

export const POOL_SWIPE_TEXT = {
  badgeUnbound: '这张卡没绑技师工牌（也不是手牌）：工牌要店长绑（在这一页选中师傅按 F6）；这一次可以输工号，或直接回车按轮钟派',
  bindRead: '刷到芯片号，回车绑上',
  notBadge: (code: string) => `这是手牌 ${code}，不是工牌：第三步刷技师工牌（点钟），或直接回车按轮钟派`,
  badgeTooEarly: (label: string) => `刷到工牌（${label}）：先输项目首字母，第三步再刷工牌`,
  noGuest: (code: string) => `手牌 ${code} 没有在店的客人（还没发出去、已经结账，或已离店），不能在泡池下单`,
} as const;

/** 在 /api/pool/technician 上按工牌芯片号查技师；没绑的（404）为 null，别的错照抛 */
async function findBadge(uid: string): Promise<PoolTechnician | null> {
  try {
    return await api.get<PoolTechnician>(`/api/pool/technician?uid=${encodeURIComponent(uid)}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/**
 * 按手牌芯片号查：有前台「查看在店手牌与手牌账单」的用前台的接口（带牌的状态，能说清不能用的原因）；
 * 没有的（只有派钟权限的岗位）用泡池的 GET /api/pool/guest?uid=（只认在店的客人，认不到时照服务端的原话报出来）
 */
async function findTag(uid: string, canFrontdesk: boolean): Promise<TagByCard> {
  if (canFrontdesk) return api.get<TagByCard>(`/api/frontdesk/tags/by-card?uid=${encodeURIComponent(uid)}`);
  // 先按绑定查（与 deskCard 的「先认绑定」一致，Codex 审查 849d2e8）：像牌号的芯片号（如 12345）也可能是绑过的卡；
  // 只有服务端说这张卡没对上在店客人（404）时，才交回「没绑」，让刷卡部件再按牌号认
  let g: PoolGuest;
  try {
    g = await api.get<PoolGuest>(`/api/pool/guest?uid=${encodeURIComponent(uid)}`);
  } catch (e) {
    if (TAG_CODE_PATTERN.test(normalizeCardUid(uid)) && e instanceof ApiError && e.status === 404) return { found: false, cardUid: uid };
    throw e;
  }
  return {
    found: true,
    cardUid: uid,
    tag: { id: 0, code: g.tagCode, zone: g.zone === 'female' ? 'female' : 'male', kind: 'normal', vipLevel: null, locked: false, lockReason: null, active: true },
    state: 'in_use',
    visit: { id: g.visitId, visitNo: '' },
  } as TagCardFound;
}

/** 认刷卡的 lookup：mode 取的是刷卡那一刻手上有没有单（有单先认工牌） */
export function poolCardLookup(opts: { mode: () => 'guest' | 'tech'; canFrontdesk: boolean; badges: Map<string, PoolTechnician> }) {
  return async (uid: string): Promise<TagByCard> => {
    if (opts.mode() === 'tech') {
      const t = await findBadge(uid);
      if (t) {
        const code = badgeCode(t);
        opts.badges.set(code, t);
        // 工牌交回成一张「牌」：只有牌号有用（onTag 按 BADGE_PREFIX 认出来），其余照手牌的样子填
        return {
          found: true,
          cardUid: uid,
          tag: { id: -t.id, code, zone: 'male', kind: 'normal', vipLevel: null, locked: false, lockReason: null, active: true },
          state: 'free',
          visit: null,
        } as TagCardFound;
      }
    }
    return findTag(uid, opts.canFrontdesk);
  };
}

/** 按芯片号查到的手牌能不能在泡池下单：要有在店的客人（工牌不看） */
export function poolCardProblem(f: TagCardFound): string | null {
  if (isBadgeCode(f.tag.code) || f.visit) return null;
  const code = f.tag.code;
  if (f.state === 'inactive') return `手牌 ${code} 已停用，没有在店的客人`;
  if (f.state === 'locked') return `手牌 ${code} 已锁定（${f.tag.lockReason ?? '原因未填'}），没有在店的客人`;
  return POOL_SWIPE_TEXT.noGuest(code);
}

/**
 * 共用部件给的那句话，按这一步改写：手上有单时「没绑手牌」改成「没绑工牌」（第二、三步认的是工牌）；
 * 正在绑工牌（bind）时那一句是 bindCardLookup 故意交回的「没绑」，改成「刷到芯片号，回车绑上」
 */
export function swipeMessageFor(m: CardMessage, mode: 'guest' | 'tech' | 'bind'): CardMessage {
  if (mode === 'bind' && m.text === SWIPE_TEXT.unbound) return { tone: 'ok', text: POOL_SWIPE_TEXT.bindRead };
  if (mode === 'tech' && m.text === SWIPE_TEXT.unbound) return { tone: 'error', text: POOL_SWIPE_TEXT.badgeUnbound };
  return m;
}

/**
 * 绑工牌时认刷卡的 lookup：不查手牌、不查工牌，把读卡器给的原样芯片号交给 onUid（页面填进问句的框里，回车才绑），
 * 交回「没绑」让共用部件不把它当一张牌（页面另传 isTagCode 为 false，像牌号的芯片号也不当手牌）
 */
export function bindCardLookup(onUid: (uid: string) => void) {
  return async (uid: string): Promise<TagByCard> => {
    onUid(uid);
    return { found: false, cardUid: uid };
  };
}

/** 绑工牌时敲进来 / 刷进来的芯片号：去分隔符、转大写，4–32 位数字或字母才收（同服务端的 CARD_UID_PATTERN）；不对的为 null */
export function bindUidOf(raw: string): string | null {
  const uid = normalizeCardUid(raw);
  return CARD_UID_PATTERN.test(uid) ? uid : null;
}

/** 问的不是手牌（男女不对、选项目、选价格档）时滴卡：不读，只提示这一句 */
export const poolSwipePaused = (title: string) => `正在「${title}」这一步，刷卡没有读，卡号也没有打进框里；先回车或 Esc 结束这一步再刷`;
