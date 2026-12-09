/**
 * 收银台右上角「充值」（2026-12-05 收银需求 17）：不用先开一张手牌——
 * 敲手机号、卡号或姓名找会员 → 会员充值框 → 充完问绑到哪张手牌（敲牌号、滴牌；
 * 正开着的、还没记会员的那张回车就是它），绑上后打开那张手牌。
 * 新客（1206-09，店主 2026-12-06「需要能支持给未注册过会员的新客完成注册及充值」）：第一步什么都不敲直接回车就是办卡；
 * 敲了没查到的直接进办卡框（敲的手机号、姓名带进去）；查到的不是整个对上、或有几位时，列表末尾有「都不是，新客办卡」。
 * 各步都是柚子现成的接口与框（查会员、建档、充值、记会员到手牌），各自的操作编号与「结果待确认」照旧，没有新接口。
 */
import { useState } from 'react';
import { normalizeTagCode, uniqueTagMatch, type BoardTag, type VisitDetail } from '@shared/frontdesk';
import type { MemberSummary } from '@shared/types';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { memberProofOf } from './deskMember';
import type { useCan } from '../../lib/session';
import type { useToast } from '../../components/Toast';
import type { Ask } from './cashierDeskModel';
import type { NewCard } from './cashierDeskWallet';

/** proof：查会员时敲的是卡号或会员码（绑手牌时当刷卡、扫码用，CX60）；fresh：当场办的新卡 */
type Who = { id: number; name: string; proof?: string; fresh?: boolean };

/** 第一步什么都没敲就回车的值（命令栏里敲不出来）：新客办卡 */
const NEW_GUEST = '\u0000new';

/**
 * 查到的唯一一位是不是「就是他」（纯函数，tests/cashier-topup-1206.test.ts）：手机号、会员号、姓名整个对上的是；
 * 敲的整串不在姓名、手机号、会员号里的也是（只有实体卡号能这样对上，卡号要整个一样才查得到）。
 * 只是沾边（姓名里的一个字、手机号的几位）的不算：先让收银员看一眼是不是这位，免得充到别人卡上
 */
export function sureMatch(m: Pick<MemberSummary, 'name' | 'phone' | 'memberNo'>, term: string): boolean {
  const t = term.trim();
  const digits = /^[\d\s()+-]+$/.test(t) ? t.replace(/\D/g, '') : '';
  if (digits && m.phone === digits) return true;
  if (m.memberNo.toLowerCase() === t.toLowerCase() || m.name === t) return true;
  const partial = m.name.toLowerCase().includes(t.toLowerCase()) || m.memberNo.toLowerCase().includes(t.toLowerCase()) || (digits.length >= 3 && (m.phone ?? '').includes(digits));
  return !partial;
}

export function useCashierTopUp({
  askFor,
  toast,
  can,
  inStore,
  v,
  setNewCard,
  setRechargeId,
  refreshTeam,
  openTag,
}: {
  askFor: (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
  toast: ReturnType<typeof useToast>;
  can: ReturnType<typeof useCan>;
  inStore: BoardTag[];
  /** 正开着的手牌：充完回车就绑它（还没记会员时） */
  v: VisitDetail | null | undefined;
  setNewCard: (c: NewCard | null) => void;
  setRechargeId: (id: number | null) => void;
  refreshTeam: (ids: number[]) => void;
  openTag: (t: BoardTag) => void;
}) {
  /** 从右上角进来、充完要问绑手牌的那位会员；从手牌上进来的充值不问（本来就记在那张手牌上） */
  const [pending, setPending] = useState<Who | null>(null);
  const allowed = can('recharge.create');

  /** 找到会员以后打开充值框；fresh = 当场办的新卡（绑手牌时直接挂，CX60） */
  const recharge = (m: Who, fresh = false) => {
    setPending({ ...m, fresh });
    setRechargeId(m.id);
  };

  const start = async (): Promise<void> => {
    if (!allowed) return void toast({ tone: 'error', title: '没有充值权限', body: '请找有充值权限的同事' });
    // 能建档的岗位：新客不用先查一次，直接回车就办卡
    const canCreate = can('member.write');
    const newCard = (term: string) => setNewCard({ visitId: null, code: '', term });
    const term = await askFor({
      title: '充值',
      prompt: canCreate ? '老会员：敲手机号、卡号或姓名，回车查；新客：直接回车办卡' : '给哪位会员充值？敲手机号、卡号或姓名，回车查',
      placeholder: canCreate ? '手机号 / 卡号 / 姓名（新客直接回车）' : '手机号 / 卡号 / 姓名',
      swipe: 'off',
      fallback: canCreate ? NEW_GUEST : undefined,
    });
    if (!term) return;
    if (term === NEW_GUEST) return newCard('');
    let list: MemberSummary[];
    try {
      list = await api.get<MemberSummary[]>(`/api/members?q=${encodeURIComponent(term)}&limit=8`);
    } catch (e) {
      return void toast({ tone: 'error', title: '会员没查到', body: errorMessage(e) });
    }
    if (!list.length) {
      if (!canCreate) return void toast({ tone: 'error', title: `没有找到「${term}」`, body: '换手机号或卡号再查；办卡请找有建档权限的同事' });
      // 没查到就是新客：直接进办卡框，敲的手机号、姓名带进去（不是新客就关掉办卡框换个号再查）
      toast({ tone: 'info', title: `没有找到「${term}」，按新客办卡`, body: '不是新客就关掉办卡框，换手机号或卡号再查' });
      return newCard(term);
    }
    let m = list[0]!;
    // 只查到一位而且整个对上的直接充；有几位、或只是沾边的先选（末尾可以转新客办卡）
    if (list.length > 1 || (canCreate && !sureMatch(m, term))) {
      const picked = await askFor({
        title: '充值',
        prompt: list.length > 1 ? `找到 ${list.length} 位，给哪一位充？` : `找到一位「${m.name}」，是这位吗？`,
        options: [
          ...list.map((y) => ({ label: y.name, sub: `${y.memberNo}${y.phone ? ` · 尾号 ${y.phone.slice(-4)}` : ''}${y.status === 'frozen' ? ' · 已冻结' : ''}`, value: String(y.id) })),
          ...(canCreate ? [{ label: '都不是，新客办卡', sub: '建档后接着充值，充完再绑手牌', value: NEW_GUEST }] : []),
        ],
      });
      if (picked === NEW_GUEST) return newCard(term);
      const hit = list.find((y) => String(y.id) === picked);
      if (!hit) return;
      m = hit;
    }
    if (m.status === 'frozen') return void toast({ tone: 'error', title: `「${m.name}」的卡已冻结`, body: '解冻后再充值（会员工作台）' });
    // 敲的是卡号、会员码的，绑手牌时当刷卡、扫码（CX60）；手机号、姓名查到的绑手牌时再请客人刷卡或扫码
    const k = memberProofOf(term).kind;
    setPending({ id: m.id, name: m.name, ...(k === 'card' || k === 'mp_code' ? { proof: term } : {}) });
    setRechargeId(m.id);
  };

  /** 充值框关上以后：从右上角进来的，问绑到哪张手牌 */
  const afterRecharge = async (): Promise<void> => {
    const m = pending;
    setPending(null);
    if (!m) return;
    const here = v && !v.member ? v.tag.code : null;
    const raw = await askFor({
      title: '绑手牌',
      prompt: `把会员「${m.name}」绑到哪张手牌？敲牌号回车或滴牌${here ? `；直接回车 = ${here}` : ''}；不绑按 Esc`,
      placeholder: here ? `回车绑 ${here}` : '牌号（或滴卡）',
      swipe: 'tag',
      fallback: here ?? undefined,
    });
    if (!raw) return;
    const target = uniqueTagMatch(inStore, normalizeTagCode(raw));
    if (!target?.visit) return void toast({ tone: 'error', title: `在店的手牌里没有「${raw}」`, body: '会员已经充好了；之后在那张手牌上按 F1 请客人刷卡或扫会员码' });
    const visit = target.visit;
    if (visit.memberId === m.id) {
      openTag(target);
      return void toast({ tone: 'info', title: `手牌 ${target.code} 上已经是「${m.name}」` });
    }
    if (visit.memberId) {
      const ok = await askFor({
        title: '绑手牌',
        prompt: `手牌 ${target.code} 上已经记着「${visit.memberName ?? '另一位会员'}」，换成「${m.name}」？`,
        options: [{ label: `换成「${m.name}」`, sub: '储值、会员折扣、券按新会员重新算', value: 'yes' }],
      });
      if (ok !== 'yes') return;
    }
    // 收银台改版 CX60：挂会员只认刷卡、扫码（当场办的新卡直接挂）。记到手牌在服务端是幂等的：结果不确定时原样再发一次确认
    const bodyOf = (raw: string): Record<string, unknown> | null => {
      const p = memberProofOf(raw);
      return p.kind === 'card' ? { via: 'card', cardNo: p.cardNo } : p.kind === 'mp_code' ? { via: 'mp_code', code: p.code } : null;
    };
    const tryBind = async (body: Record<string, unknown>) => {
      const send = () => api.post<VisitDetail>(`/api/frontdesk/visits/${visit.id}/member`, body);
      const r = await send().catch((e: unknown) => (e instanceof UncertainError ? send() : Promise.reject(e)));
      refreshTeam([visit.id]);
      openTag(target);
      toast({ tone: 'success', title: `会员「${r.member?.name ?? m.name}」已绑到手牌 ${target.code}`, body: '储值、会员折扣、券按会员重新算' });
    };
    let first = m.fresh ? { via: 'new_member', memberId: m.id } : m.proof ? bodyOf(m.proof) : null;
    for (;;) {
      if (!first) {
        const swiped = await askFor({
          title: '绑手牌',
          prompt: `把「${m.name}」挂到手牌 ${target.code}：请客人刷会员卡或扫小程序会员码；都没带的按 Esc，之后在那张手牌上按 F1 敲手机号（要值班经理授权）`,
          placeholder: '刷卡 / 扫会员码',
          swipe: 'off',
        });
        if (!swiped?.trim()) return;
        first = bodyOf(swiped.trim());
        if (!first) {
          toast({ tone: 'error', title: '挂会员只能刷会员卡或扫小程序会员码', body: '手机号、姓名查到的不能直接挂' });
          continue;
        }
      }
      try {
        return await tryBind(first);
      } catch (e) {
        if (e instanceof UncertainError)
          return void toast({
            tone: 'error',
            title: `不确定绑到手牌 ${target.code} 上没有`,
            body: `${errorMessage(e)}；看一下手牌抬头有没有会员名，没有就按 F1 请客人刷卡或扫会员码（重复挂不会出错）`,
          });
        // 卡号、会员码认不出（或新卡不是本人刚办的）：再请客人刷一次
        toast({ tone: 'error', title: '充好了，但没绑到手牌上', body: errorMessage(e) });
        first = null;
      }
    }
  };

  return { allowed, start, recharge, afterRecharge, memberId: pending?.id ?? null };
}
