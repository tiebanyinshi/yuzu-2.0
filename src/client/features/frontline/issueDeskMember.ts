/**
 * 发卡台 F4 会员：这一单的某张牌记会员（多张先问哪张）；收银台改版 CX60 起只认刷会员卡、扫小程序会员码（memberProof.ts）。
 * 还有「发牌以前还在路上的查询」：会员卡、实体牌刷完要去门店系统查一下，没查完就按 Enter，
 * 发出去的是散客、是自动分的那张，查完却说记上了（内测复盘，2027-01-01）。没查完的先不发，提示稍等。
 */
import { useRef, type Dispatch, type SetStateAction } from 'react';
import type { CashierMemberHit } from '@shared/cashier-member';
import type { MemberRisk, TagByCard } from '@shared/frontdesk-risk';
import type { MemberGradeBadge } from '@shared/membership';
import { formatYuan } from '@shared/money';
import type { useToast } from '../../components/Toast';
import { api, errorMessage } from '../../lib/api';
import { lookupCard } from '../frontdesk/TagCardInput';
import type { useAsk } from './deskKit';
import type { AskTagFn, IssueMember } from './issueDeskModel';
import { memberProofOf } from './memberProof';

type Toast = ReturnType<typeof useToast>;

/** 按 Enter 发牌以前还在查的：刚滴的实体牌、F4 刚刷的会员卡 */
export function useIssueLookups() {
  const cards = useRef(0);
  const member = useRef<object | null>(null);
  return useRef({
    /** 还在查哪一样；都查完了为 null */
    busy: () => (cards.current > 0 ? '刚滴的牌' : member.current ? '会员' : null),
    /** 滴卡按芯片号查牌号（同 deskCard 默认的）；查到以后页面收进单里、画出来才算查完 */
    async card(uid: string): Promise<TagByCard> {
      cards.current += 1;
      try {
        return await lookupCard(uid);
      } finally {
        window.setTimeout(() => (cards.current -= 1));
      }
    },
    /** 开始查会员；返回查完时调的 */
    member(): () => void {
      const mine = (member.current = {});
      return () => void window.setTimeout(() => member.current === mine && (member.current = null));
    },
    /** 这一单清空了：还在查的会员不拦下一单 */
    drop: () => void (member.current = null),
  }).current;
}

/** 刷完卡、扫完码以后查三样：是谁、能不能进（黑名单、上次未结离店）、等级；不能记的说明原因，返回 null */
async function findMember(raw: string, code: string, memberOf: Readonly<Record<string, IssueMember>>, toast: Toast): Promise<{ mark: IssueMember; title: string; body?: string } | null> {
  const no = (title: string, body?: string) => {
    toast({ tone: 'error', title, body });
    return null;
  };
  // 只认刷卡、扫码（CX60）：手机号、姓名查到的不能记；没带卡也没手机的先按散客发，发完在客人卡「会员」里按手机号挂（要值班经理授权）
  const proof = memberProofOf(raw);
  if (proof.kind === 'other' || proof.kind === 'phone') return no('记会员只能刷会员卡或扫小程序会员码', '没带卡也没手机的先按散客发牌，发完在客人卡的「会员」里按手机号挂（要值班经理授权）');
  let m: CashierMemberHit;
  try {
    m = await api.get<CashierMemberHit>(`/api/frontdesk/member-proof?${proof.kind === 'card' ? `card=${encodeURIComponent(proof.cardNo)}` : `code=${proof.code}`}`);
  } catch (e) {
    return no(proof.kind === 'card' ? '这张卡没认出来' : '会员码没认出来', errorMessage(e));
  }
  if (m.merged) return no(`「${m.name}」已合并到别的会员`);
  if (m.openTagCode) return no(`「${m.name}」已经在场，绑在手牌 ${m.openTagCode} 上`, '这位按非会员发，或先给那张牌结账');
  const dup = Object.entries(memberOf).find(([c, v]) => v.id === m.id && c !== code);
  if (dup) return no(`「${m.name}」已经记在这一单的 ${dup[0]} 上了`, '一位会员只能记在一张牌上');
  // 柚子现在的规矩：黑名单里的会员后端不让发牌；有没处理完的「未结离店」要值班经理及以上当场授权才发。
  // （需求方定了不做黑名单、未结离店走「买单时一起结 / 结账后入场」两条路，都要主线改后端；改之前页面照后端现在的规矩提示）
  let risk: MemberRisk | null = null;
  try {
    risk = await api.get<MemberRisk>(`/api/frontdesk/members/${m.id}/risk`);
  } catch {
    risk = null; // 没查到不拦，发牌时后端还会再核一次
  }
  if (risk?.enabled && risk.blacklist) return no(`「${m.name}」在黑名单里，后端不让发牌`, `原因：${risk.blacklist.reason}。这位按非会员发，或请值班经理及以上先在会员详情里解除`);
  const owing = risk?.enabled ? risk.unsettled.map((d) => `手牌 ${d.tagCode} 应收 ${formatYuan(d.amountCents)}`).join('；') : '';
  let badge: MemberGradeBadge | null = null;
  try {
    badge = await api.get<MemberGradeBadge>(`/api/frontdesk/members/${m.id}/grade`);
  } catch {
    badge = null; // 等级没查到就按不能用 VIP 柜算，真要用时走授权
  }
  const notes = [
    owing ? `上次未结离店（${owing}）：发牌时要值班经理及以上授权放行` : '',
    m.status === 'frozen' ? '这张会员卡已冻结' : '',
    badge && badge.lockerLevel > 0 ? `可以用 VIP ${badge.lockerLevel} 级及以下的柜；要用就到「手牌」视图点一张 VIP 牌` : '',
  ].filter(Boolean);
  return {
    mark: { id: m.id, name: m.name, level: badge?.lockerLevel ?? 0, grade: badge?.label ?? '', owing },
    title: `手牌 ${code} 记上会员「${m.name}」${badge ? ` · ${badge.label}` : ''}`,
    body: notes.join('；') || undefined,
  };
}

/** F4：先问哪一张、刷会员卡，查完还是这一单、牌还在单里才记上 */
export async function askIssueMember(c: {
  kit: ReturnType<typeof useAsk>;
  askTag: AskTagFn;
  toast: Toast;
  /** 这一单的牌 */
  codes: readonly string[];
  memberOf: Readonly<Record<string, IssueMember>>;
  setMemberOf: Dispatch<SetStateAction<Record<string, IssueMember>>>;
  looks: ReturnType<typeof useIssueLookups>;
  /** 开始查时叫一次；返回的函数：还是不是同一单、这张牌还在不在单里 */
  track: (code: string) => () => boolean;
}) {
  const { codes, memberOf, toast } = c;
  if (!codes.length) return toast({ tone: 'info', title: '先输入人数或点一张空牌', body: '有了这一单的手牌，再按 F4 记会员' });
  if (c.looks.busy() === '会员') return toast({ tone: 'info', title: '上一位会员还在查，稍等再按' });
  const code =
    codes.length === 1
      ? codes[0]!
      : await c.askTag('order', {
          title: '会员',
          prompt: '是哪一张手牌的客人？（也可以刷这张牌）',
          options: codes.map((x) => ({ label: x, sub: memberOf[x] ? `已记：${memberOf[x]!.name}` : undefined, value: x })),
        });
  if (!code) return;
  const had = memberOf[code];
  const q = await c.kit.askFor({
    title: '会员',
    prompt: `手牌 ${code}：请客人刷会员卡或扫小程序会员码${had ? `；空着回车 = 不记「${had.name}」了` : ''}`,
    placeholder: '刷卡 / 扫会员码',
    fallback: had ? '' : undefined,
    swipe: 'off',
  });
  if (q === null) return;
  if (!q.trim()) {
    const next = { ...memberOf };
    delete next[code];
    c.setMemberOf(next);
    return toast({ tone: 'info', title: `手牌 ${code} 不记会员了` });
  }
  const same = c.track(code);
  const found = await findMember(q.trim(), code, memberOf, toast).finally(c.looks.member());
  if (!found) return;
  if (!same()) return toast({ tone: 'info', title: `会员「${found.mark.name}」没记上`, body: `查的时候手牌 ${code} 已经不在这一单里了；要记就按 F4 再刷一次` });
  c.setMemberOf((prev) => ({ ...prev, [code]: found.mark }));
  toast({ tone: 'success', title: found.title, body: found.body });
}
