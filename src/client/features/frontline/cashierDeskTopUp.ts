/**
 * 收银台右上角「充值」（2026-12-05 收银需求 17）：不用先开一张手牌——
 * 敲手机号、卡号或姓名找会员（查不到就现场办卡）→ 会员充值框 → 充完问绑到哪张手牌（敲牌号、滴牌；
 * 正开着的、还没记会员的那张回车就是它），绑上后打开那张手牌。
 * 三步各是柚子现成的接口与框（查会员、充值、记会员到手牌），各自的操作编号与「结果待确认」照旧，没有新接口。
 */
import { useState } from 'react';
import { normalizeTagCode, uniqueTagMatch, type BoardTag, type VisitDetail } from '@shared/frontdesk';
import type { MemberSummary } from '@shared/types';
import { api, errorMessage, UncertainError } from '../../lib/api';
import type { useCan } from '../../lib/session';
import type { useToast } from '../../components/Toast';
import type { Ask } from './cashierDeskModel';
import type { NewCard } from './cashierDeskWallet';

type Who = { id: number; name: string };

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

  /** 找到会员以后打开充值框 */
  const recharge = (m: Who) => {
    setPending(m);
    setRechargeId(m.id);
  };

  const start = async (): Promise<void> => {
    if (!allowed) return void toast({ tone: 'error', title: '没有充值权限', body: '请找有充值权限的同事' });
    const term = await askFor({ title: '充值', prompt: '给哪位会员充值？敲手机号、卡号或姓名，回车查', placeholder: '手机号 / 卡号 / 姓名', swipe: 'off' });
    if (!term) return;
    let list: MemberSummary[];
    try {
      list = await api.get<MemberSummary[]>(`/api/members?q=${encodeURIComponent(term)}&limit=8`);
    } catch (e) {
      return void toast({ tone: 'error', title: '会员没查到', body: errorMessage(e) });
    }
    if (!list.length) {
      if (!can('member.write')) return void toast({ tone: 'error', title: `没有找到「${term}」`, body: '换手机号或卡号再查；办卡请找有建档权限的同事' });
      const next = await askFor({
        title: '充值',
        prompt: `没有找到「${term}」`,
        options: [
          { label: '现场办卡', sub: '建档后接着充值，充完再绑手牌', value: 'new' },
          { label: '换个号再查', value: 'again' },
        ],
      });
      if (next === 'new') setNewCard({ visitId: null, code: '', term });
      else if (next === 'again') return start();
      return;
    }
    let m = list[0]!;
    if (list.length > 1) {
      const picked = await askFor({
        title: '充值',
        prompt: `找到 ${list.length} 位，给哪一位充？`,
        options: list.map((y) => ({ label: y.name, sub: `${y.memberNo}${y.phone ? ` · 尾号 ${y.phone.slice(-4)}` : ''}${y.status === 'frozen' ? ' · 已冻结' : ''}`, value: String(y.id) })),
      });
      const hit = list.find((y) => String(y.id) === picked);
      if (!hit) return;
      m = hit;
    }
    if (m.status === 'frozen') return void toast({ tone: 'error', title: `「${m.name}」的卡已冻结`, body: '解冻后再充值（会员工作台）' });
    recharge({ id: m.id, name: m.name });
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
    if (!target?.visit) return void toast({ tone: 'error', title: `在店的手牌里没有「${raw}」`, body: '会员已经充好了；之后在那张手牌上按 F1 敲手机号记会员' });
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
    // 记到手牌在服务端是幂等的：结果不确定时原样再发一次确认（同 cashierDeskWallet 现场办卡）
    const send = () => api.post(`/api/frontdesk/visits/${visit.id}/member`, { memberId: m.id });
    try {
      await send().catch((e: unknown) => (e instanceof UncertainError ? send() : Promise.reject(e)));
      refreshTeam([visit.id]);
      openTag(target);
      toast({ tone: 'success', title: `会员「${m.name}」已绑到手牌 ${target.code}`, body: '储值、会员折扣、券按会员重新算' });
    } catch (e) {
      if (e instanceof UncertainError)
        toast({ tone: 'error', title: `不确定绑到手牌 ${target.code} 上没有`, body: `${errorMessage(e)}；看一下手牌抬头有没有会员名，没有就按 F1 敲手机号再记一次（重复记不会出错）` });
      else toast({ tone: 'error', title: '充好了，但没绑到手牌上', body: `${errorMessage(e)}；在那张手牌上按 F1 敲手机号再记` });
    }
  };

  return { allowed, start, recharge, afterRecharge, memberId: pending?.id ?? null };
}
