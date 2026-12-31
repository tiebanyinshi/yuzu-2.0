// 收银台的团购券（8.3.34，店主 2026-12-03《发卡台与收银台优化 PRD》I19；docs/CASHIER_V8326.md 第 21 节）：收款前登记在账单上。
//   · F11 扫券码 → 认平台（接了平台验券的先问平台是哪家的券、核销；没接的手选平台、填面值）→ 写明抵什么（某位客人的门票、
//     账单上的某几项，或通用代金券）→ 登记到那位客人的来访上（带操作编号，没收到结果的照前台的「结果待确认」处理）；
//   · 抵多少由服务端按此刻的账单算（面值与它抵的那几项、或整单还剩的较小的那个），不让收银员改小、不截断面值；
//     它抵过的门票、项目不再打会员折扣、不再用店内券和次卡，整单打折、减免的基数也扣掉它（结账核对里的 discountBase）；
//   · 收款时排第一笔、整笔带上；要撤在账单的团购券那一行点「撤掉」，写原因。
// 原来 F11 只记在本机这一单上（换台、刷新就没了），收款时才变成一笔团购券；登记以后换台、交接都还在。

import { useState } from 'react';
import { COUPON_CODE_PATTERN, COUPON_PLATFORM_LABELS, COUPON_PLATFORMS, normalizeCouponCode, type CheckoutPreview, type CouponPlatform } from '@shared/checkout';
import type { VisitDetail } from '@shared/frontdesk';
import type { TeamLeavePlan } from '@shared/group-reception';
import { GROUP_BUY_MAX_LINES, GROUP_BUY_MAX_PER_VISIT, withBenefit } from '@shared/group-buy';
import type { VerificationView, VoucherPreview } from '@shared/integrations';
import { formatYuan, parseYuan } from '@shared/money';
import { useToast } from '../../components/Toast';
import { api, errorMessage } from '../../lib/api';
import { useReasons, useSession } from '../../lib/session';
import { useVoucherStatus, VoucherVerifyDialog } from '../pay/VoucherVerify';
import type { Ask, StagedCoupon } from './cashierDeskModel';
import { useVisitOp } from './visitOps';

/**
 * 通用团购券能抵的基数：应收（不含服务费）减单项打折后，再扣掉不进通用团购券抵扣的团队套餐成交价 / 保底差额（TD10）
 * 与收银台一步退房、一步结束挂的房费（JG52），与服务端 checkout-preview.ts / checkout.ts 同一口径。
 */
export function groupBuyDueOf(p: Pick<CheckoutPreview, 'visits'> | undefined, due: number): number {
  if (!p) return due;
  let excluded = 0;
  for (const v of p.visits) {
    if (v.deal) excluded += v.deal.price + v.deal.shortfall;
    for (const f of v.stayFees ?? []) excluded += f.amount;
    for (const f of v.usageFees ?? []) excluded += f.amount;
  }
  return Math.max(0, due - excluded);
}

/**
 * 结账核对里登记着的团购券 → 账单与收款用的样子（金额是此刻抵的）。给了 due（应收减单项打折）的，通用代金券按这次用的
 * 会员折扣、店内券、次卡（benefit）重算：它们先抵，通用的抵剩下的（Codex #169；结账时服务端按收款里的同样算）
 */
export const stagedHolds = (p: CheckoutPreview | undefined, due?: number | null, benefit = 0): StagedCoupon[] =>
  (due === undefined || due === null ? (p?.groupBuys ?? []) : withBenefit(p?.groupBuys ?? [], groupBuyDueOf(p, due), benefit).items).map((h) => ({
    holdId: h.id,
    visitId: h.visitId,
    tagCode: h.tagCode,
    platform: h.platform,
    code: h.code,
    dealName: h.dealName,
    amount: h.amount,
    faceCents: h.faceCents,
    coverText: h.coverText,
    problem: h.problem,
    verified: h.verificationId !== null,
    fixed: h.fixed === true,
  }));

/**
 * 账单上列的团购券：团员结账时（CX100，plan 是离场核对）只抵他自己付的部分，照核对写抵多少；抵不到的写先撤掉。不是团员结账的原样
 */
export function couponsShown(list: StagedCoupon[], plan: Pick<TeamLeavePlan, 'splits'> | null): StagedCoupon[] {
  if (!plan) return list;
  const self = new Map(plan.splits.flatMap((s) => s.groupBuys ?? []).map((h) => [h.holdId, h.amount]));
  return list.map((c) => {
    const amount = self.get(c.holdId);
    if (amount === undefined) return c;
    return { ...c, amount, leaving: true, coverText: `${c.coverText}，只抵自己付的`, problem: amount > 0 ? null : '抵不到自己付的部分，先撤掉它再结' };
  });
}

/** 账单上这张券后面的一句：用不上的写原因；离场时抵过的写什么时候用；面值多的写不找零 */
export const couponNote = (c: Pick<StagedCoupon, 'problem' | 'fixed' | 'leaving' | 'amount' | 'faceCents'>): string =>
  c.problem ?? (c.fixed ? '团员结账时抵的，团队一起结账时照这个数用' : c.amount < c.faceCents ? `面值 ${formatYuan(c.faceCents)}，多的不找零` : c.leaving ? '这次收的已经减掉' : '收款时自动带上');

type Found = { platform: CouponPlatform; faceCents: number; dealName: string; verificationId: number | null };

export function useGroupBuy(o: { v: VisitDetail | null; p: CheckoutPreview | undefined; askFor: (a: Omit<Ask, 'resolve'>) => Promise<string | null>; refreshTeam: (ids: number[]) => void }) {
  // 撤券的快选原因在后台「快捷原因」里设（收银台抢救 2026-12-05），也可以直接敲
  const removeReasons = useReasons('groupBuyRemoveReasons');
  const toast = useToast();
  const staffName = useSession().staff.displayName;
  const voucher = useVoucherStatus();
  const visitId = o.v?.id ?? null;
  const holdOp = useVisitOp('group_buy_hold', visitId, staffName, '团购券没登记上');
  const removeOp = useVisitOp('group_buy_hold_remove', visitId, staffName, '团购券没撤掉');
  // 接了平台验券的：核销那一步用柚子原来的验券框（有自己的「结果待确认」）
  const [verify, setVerify] = useState<{ platform: VoucherPreview['platform']; code: string; done: (v: VerificationView | null) => void } | null>(null);
  const holds = stagedHolds(o.p);

  /** 认平台：接了平台验券的问平台（几家都认得的让收银员挑）、核销；没接的或平台不认得的手选平台、填面值 */
  const identify = async (code: string): Promise<Found | null> => {
    if (voucher.data?.enabled && voucher.data.mode === 'mock') {
      try {
        const { candidates } = await api.post<{ candidates: VoucherPreview[] }>('/api/platform/verify/auto-prepare', { code });
        const which =
          candidates.length === 1
            ? candidates[0]!.platform
            : await o.askFor({
                title: '团购券',
                prompt: '几个平台都认得这张券，是哪家的？',
                options: candidates.map((c) => ({ label: COUPON_PLATFORM_LABELS[c.platform], sub: `${c.dealName} · 面值 ${formatYuan(c.faceCents)}`, value: c.platform })),
              });
        const picked = candidates.find((c) => c.platform === which);
        if (!picked) return null;
        const v = await new Promise<VerificationView | null>((done) => setVerify({ platform: picked.platform, code: picked.code, done }));
        if (!v) return null;
        return { platform: v.platform, faceCents: v.faceCents, dealName: v.dealName, verificationId: v.id };
      } catch (e) {
        toast({ tone: 'info', title: '平台没认出这张券，按手输登记', body: errorMessage(e) });
      }
    }
    const platform = (await o.askFor({ title: '团购券', prompt: '哪个平台的券？', options: COUPON_PLATFORMS.map((k) => ({ label: COUPON_PLATFORM_LABELS[k], value: k })) })) as CouponPlatform | null;
    if (!platform || !COUPON_PLATFORMS.includes(platform)) return null;
    const a = await o.askFor({ title: '团购券', prompt: '券的面值是多少？（抵多少按账单自动算，面值比账单多的不找零）', placeholder: '例如 128' });
    if (!a) return null;
    const faceCents = parseYuan(a);
    if (faceCents === null || faceCents <= 0) {
      toast({ tone: 'error', title: '面值没看懂', body: '只输数字，例如 128' });
      return null;
    }
    const deal = await o.askFor({ title: '团购券', prompt: '券上的套餐名？没有就直接回车', placeholder: '例如 双人汤泉套餐', fallback: '' });
    if (deal === null) return null;
    return { platform, faceCents, dealName: deal.trim().slice(0, 48), verificationId: null };
  };

  /** 抵什么：某位客人的门票、账单上的某几项（同一张手牌上的），或通用代金券 */
  const chooseCover = async (p: CheckoutPreview): Promise<{ visitId: number; tagCode: string; coverTicket: boolean; lineIds: number[] } | null> => {
    const ticketTaken = new Set((p.groupBuys ?? []).filter((g) => g.coverTicket).map((g) => g.visitId));
    const lineTaken = new Set((p.groupBuys ?? []).flatMap((g) => g.lineIds ?? []));
    const tickets = p.visits.filter((x) => x.ticket && x.ticket.amount > 0 && !ticketTaken.has(x.visitId));
    const freeLines = p.visits.flatMap((x) => x.lines.filter((l) => l.amount > 0 && !lineTaken.has(l.id)).map((l) => ({ ...l, visitId: x.visitId, tagCode: x.tagCode })));
    const first = o.v && p.visits.some((x) => x.visitId === o.v!.id) ? o.v.id : p.visits[0]!.visitId;
    const r = await o.askFor({
      title: '团购券',
      prompt: '这张券抵什么？',
      options: [
        { label: '通用代金券', sub: '抵整单（不指定项目）', value: 'general' },
        ...tickets.map((x) => ({ label: `抵手牌 ${x.tagCode} 的门票`, sub: `${x.ticket!.name} · ${formatYuan(x.ticket!.amount)}`, value: `t:${x.visitId}` })),
        ...(freeLines.length ? [{ label: '抵账单上的几项', sub: '一项一项选，同一张手牌上的', value: 'lines' }] : []),
      ],
    });
    if (!r) return null;
    const tagOf = (id: number) => p.visits.find((x) => x.visitId === id)?.tagCode ?? '';
    if (r === 'general') return { visitId: first, tagCode: tagOf(first), coverTicket: false, lineIds: [] };
    if (r.startsWith('t:')) {
      const id = Number(r.slice(2));
      return { visitId: id, tagCode: tagOf(id), coverTicket: true, lineIds: [] };
    }
    const picked: typeof freeLines = [];
    while (picked.length < GROUP_BUY_MAX_LINES) {
      const left = freeLines.filter((l) => !picked.includes(l) && (!picked.length || l.visitId === picked[0]!.visitId));
      if (!left.length) break;
      const sum = picked.reduce((n, l) => n + l.amount, 0);
      const pickedId = await o.askFor({
        title: '团购券',
        prompt: picked.length ? `已选 ${picked.length} 项（${formatYuan(sum)}），再选一项，或选「选好了」` : '抵哪一项？',
        options: [
          ...(picked.length ? [{ label: '选好了', sub: `抵这 ${picked.length} 项`, value: 'done' }] : []),
          ...left.map((l) => ({ label: `${l.name} × ${l.quantity}`, sub: `手牌 ${l.tagCode} · ${formatYuan(l.amount)}`, value: String(l.id) })),
        ],
      });
      if (!pickedId) return null;
      if (pickedId === 'done') break;
      const l = left.find((y) => String(y.id) === pickedId);
      if (l) picked.push(l);
    }
    if (!picked.length) return null;
    return { visitId: picked[0]!.visitId, tagCode: picked[0]!.tagCode, coverTicket: false, lineIds: picked.map((l) => l.id) };
  };

  /** F11：扫券码 → 认平台 → 抵什么 → 登记 */
  const add = async () => {
    const p = o.p;
    if (!p) return toast({ tone: 'info', title: '账单还没算出来，稍等' });
    const raw = await o.askFor({ title: '团购券', prompt: '扫团购券码，或手敲再回车', placeholder: '券码', swipe: 'off' });
    if (!raw) return;
    const code = normalizeCouponCode(raw);
    if (!COUPON_CODE_PATTERN.test(code)) return toast({ tone: 'error', title: '券码不对', body: '券码是 6–64 位数字或字母' });
    const same = holds.find((h) => h.code === code);
    if (same) return toast({ tone: 'info', title: '这张券已经登记过了', body: `在手牌 ${same.tagCode} 上，${same.coverText}` });
    const found = await identify(code);
    if (!found) return;
    const cover = await chooseCover(p);
    if (!cover) return;
    if (holds.filter((h) => h.visitId === cover.visitId).length >= GROUP_BUY_MAX_PER_VISIT) {
      return toast({ tone: 'error', title: `一位客人最多登记 ${GROUP_BUY_MAX_PER_VISIT} 张团购券` });
    }
    const done = await holdOp.submit((key) => ({
      url: `/api/frontdesk/visits/${cover.visitId}/group-buys`,
      body: {
        clientKey: key,
        platform: found.platform,
        code,
        dealName: found.dealName,
        faceCents: found.faceCents,
        coverTicket: cover.coverTicket,
        ...(cover.lineIds.length ? { lineIds: cover.lineIds } : {}),
        ...(found.verificationId ? { verificationId: found.verificationId } : {}),
      },
      tagCodes: [cover.tagCode],
      visitIds: [cover.visitId],
      summary: `登记${COUPON_PLATFORM_LABELS[found.platform]}团购券 尾号 ${code.slice(-4)}（面值 ${formatYuan(found.faceCents)}）`,
      amount: found.faceCents,
    }));
    if (done) {
      o.refreshTeam([cover.visitId]);
      toast({ tone: 'success', title: `${COUPON_PLATFORM_LABELS[found.platform]}券登记好了`, body: '抵多少按账单自动算，收款时自动带上' });
    }
  };

  /** 撤掉一张登记的券（写原因）；撤掉以后它抵过的门票、项目照常算 */
  const remove = async (c: StagedCoupon) => {
    const reason = await o.askFor({
      title: '撤掉团购券',
      prompt: `撤掉 ${COUPON_PLATFORM_LABELS[c.platform]}券 尾号 ${c.code.slice(-4)}（${c.coverText}），原因是？${c.verified ? '已经在平台核销的，撤掉以后要去平台撤销核销' : ''}`,
      options: removeReasons.map((y) => ({ label: y, value: y })),
      placeholder: '也可以直接敲原因',
      tooShort: '撤掉的原因至少写 2 个字',
    });
    if (!reason?.trim()) return;
    const done = await removeOp.submit((key) => ({
      url: `/api/frontdesk/group-buys/${c.holdId}/remove`,
      body: { clientKey: key, reason: reason.trim() },
      tagCodes: [c.tagCode],
      visitIds: [c.visitId],
      summary: `撤掉团购券 尾号 ${c.code.slice(-4)}（${reason.trim()}）`,
      amount: null,
    }));
    if (done) {
      o.refreshTeam([c.visitId]);
      toast({ tone: 'success', title: '团购券已撤掉' });
    }
  };

  const node = verify ? (
    <VoucherVerifyDialog
      open
      platform={verify.platform}
      code={verify.code}
      onClose={() => {
        verify.done(null);
        setVerify(null);
      }}
      onVerified={(v) => {
        verify.done(v);
        setVerify(null);
      }}
    />
  ) : null;
  return {
    holds,
    add,
    remove,
    node,
    // 登记、撤掉没收到结果的（超时、断网、5xx）：放进收银台的「结果待确认」处理区（Codex #169）
    pending: [
      { name: '登记团购券', op: holdOp },
      { name: '撤掉团购券', op: removeOp },
    ],
  };
}
