// 收银台「门票一键降档」（8.3.31，店主 2026-12-03《发卡台与收银台优化 PRD》I16、D2；docs/CASHIER_V8326.md 第 15 节）：
//   · 门票这一行选中按 →（或敲 /改票种）：门票按两档以上算时先问「降一档 / 改票种」，降一档写原因就降；
//     后台打开「门票降档每次都要授权」，或这位客人已经降过档，值班经理以下的先请经理当场授权；
//   · 结账前能撤销最近降的那一档（操作记录里点「撤销」，降的人自己或有更正权限的人），要写原因；
//   · 降、撤都带操作编号，没收到结果的照前台的「结果待确认」处理（页面上的 DeskPending）。
// 8.3.32（I16）门票打折 / 赠送 / 改价 / 恢复原价也在这一问里：规矩与普通项目的单项打折一样（自己那一档的下限，超了当场授权），要写原因；
//   打过折的门票结账时记成那一行的单项折扣。恢复原价在这一问里，或操作记录里点「撤销」。

import { useEffect, useState } from 'react';
import { ticketPrice, ticketTierLabel } from '@shared/checkout';
import type { FrontdeskOpLookup, VisitDetail } from '@shared/frontdesk';
import type { TicketDowngradeGrantRequest, TicketLineDiscountGrantRequest } from '@shared/grants';
import { DEFAULT_LINE_DISCOUNT_FLOORS, discountedAmount, lineDiscountTierOf, rateLabel, withinFloor } from '@shared/line-discount';
import { formatYuan, parseYuan } from '@shared/money';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { useToast } from '../../components/Toast';
import { useCan, useSession } from '../../lib/session';
import { useFrontdeskOp } from '../frontdesk/pending';
import { useBoard } from '../frontdesk/queries';
import type { Ask } from './cashierDeskModel';

/** 降档原因的常用几条（也可以直接敲） */
const DOWNGRADE_REASONS = ['刚过点几分钟', '老客照顾', '设备故障耽误', '客人投诉补偿'] as const;
/** 打折、赠送常写的原因（同普通项目的单项打折） */
const DISCOUNT_REASONS = ['老客', '客诉补偿', '活动', '经理招待'] as const;

type Draft = { visitId: number; tagCode: string; from: number; delta: number; reason: string; saved: number };
/** 门票打折：this 一笔（rate 按折扣、否则按改的价；0 = 赠送） */
type DiscDraft = { visitId: number; tagCode: string; name: string; list: number; final: number; rate: number | null; reason: string };

export function useTicketDowngrade(o: {
  v: VisitDetail | null;
  /** 原来的改票种（选别的票种、免票） */
  changeType: (x: VisitDetail) => Promise<void> | void;
  askFor: (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
  refreshTeam: (ids: number[]) => void;
}) {
  const toast = useToast();
  const can = useCan();
  /** 后台打开了「门票降档每次都要授权」 */
  const alwaysAuth = !!useBoard().data?.rules.ticketDowngradeRequireAuth;
  const session = useSession();
  const staffName = session.staff.displayName;
  const floors = useBoard().data?.rules.lineDiscountFloors ?? DEFAULT_LINE_DISCOUNT_FLOORS;
  const visitId = o.v?.id ?? null;
  const pick = (found: Extract<FrontdeskOpLookup, { found: true }>) => ('visit' in found ? found.visit : null);
  const downOp = useFrontdeskOp<VisitDetail>({ type: 'ticket_downgrade', visitId, staffName, pick });
  const revokeOp = useFrontdeskOp<VisitDetail>({ type: 'ticket_downgrade_revoke', visitId, staffName, pick });
  const discOp = useFrontdeskOp<VisitDetail>({ type: 'ticket_discount', visitId, staffName, pick });
  const restoreOp = useFrontdeskOp<VisitDetail>({ type: 'ticket_discount_revoke', visitId, staffName, pick });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [disc, setDisc] = useState<DiscDraft | null>(null);
  useEffect(() => {
    if (downOp.state.phase === 'error') toast({ tone: 'error', title: '门票没降成', body: downOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downOp.state]);
  useEffect(() => {
    if (revokeOp.state.phase === 'error') toast({ tone: 'error', title: '降档没撤销成', body: revokeOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revokeOp.state]);
  useEffect(() => {
    if (discOp.state.phase === 'error') toast({ tone: 'error', title: '门票没打成折', body: discOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discOp.state]);
  useEffect(() => {
    if (restoreOp.state.phase === 'error') toast({ tone: 'error', title: '门票没恢复原价', body: restoreOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoreOp.state]);

  const submit = async (d: Draft, grantId: string | null) => {
    setDraft(null);
    const done = await downOp.submit((key) => ({
      url: `/api/frontdesk/visits/${d.visitId}/ticket-downgrade`,
      body: { clientKey: key, fromSegments: d.from, reason: d.reason, ...(grantId ? { grantId } : {}) },
      tagCodes: [d.tagCode],
      visitIds: [d.visitId],
      summary: `门票降档 ${d.tagCode} ${d.from} → ${d.from - 1} 档（${d.reason}）`,
      amount: d.saved,
    }));
    if (done) {
      o.refreshTeam([d.visitId]);
      toast({ tone: 'success', title: `${d.tagCode} 门票降到 ${ticketTierLabel(d.from - 1)}，少收 ${formatYuan(d.saved)}`, body: '结账前要撤在操作记录里点「撤销」' });
    }
  };

  const submitDisc = async (d: DiscDraft, grantId: string | null) => {
    setDisc(null);
    const what = d.final === 0 ? '赠送' : d.rate !== null ? rateLabel(d.rate) : `改价到 ${formatYuan(d.final)}`;
    const done = await discOp.submit((key) => ({
      url: `/api/frontdesk/visits/${d.visitId}/ticket-discount`,
      body: { clientKey: key, expectedAmount: d.list, ...(d.rate !== null ? { rate: d.rate } : { finalAmount: d.final }), reason: d.reason, ...(grantId ? { grantId } : {}) },
      tagCodes: [d.tagCode],
      visitIds: [d.visitId],
      summary: `门票${what} ${d.tagCode}（${d.reason}）`,
      amount: d.list - d.final,
    }));
    if (done) {
      o.refreshTeam([d.visitId]);
      toast({ tone: 'success', title: d.final === 0 ? `${d.tagCode} 门票已赠送` : `${d.tagCode} 门票现在收 ${formatYuan(d.final)}`, body: '结账前要恢复原价：门票这一行按 →，或操作记录里点「撤销」' });
    }
  };

  /** 恢复原价（id：门票上有效的那条打折） */
  const restore = async (x: VisitDetail, id: number, what: string) => {
    const reason = await askReason('门票恢复原价', `「${what}」恢复原价，为什么？（会记进操作记录）`, ['打错了', '客人不要了']);
    if (!reason) return;
    const done = await restoreOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/ticket-discount/revoke`,
      body: { clientKey: key, adjustmentId: id, reason: reason.slice(0, 60) },
      tagCodes: [x.tag.code],
      visitIds: [x.id],
      summary: `门票恢复原价 ${x.tag.code}（${reason.slice(0, 60)}）`,
      amount: null,
    }));
    if (done) {
      o.refreshTeam([x.id]);
      toast({ tone: 'success', title: `${x.tag.code} 门票恢复原价了` });
    }
  };

  /** 问原因（至少 2 个字）；取消或太短返回空 */
  const askReason = async (title: string, prompt: string, picks: readonly string[]) => {
    const r = (await o.askFor({ title, prompt, placeholder: '原因', options: picks.map((p) => ({ label: p, value: p })) }))?.trim() ?? '';
    if (r && r.length < 2) toast({ tone: 'error', title: '原因写清楚一点', body: '至少 2 个字' });
    return r.length >= 2 ? r : '';
  };

  /** 打折 / 赠送 / 改价：问折扣或价钱、原因，超了自己那一档的下限先请经理授权 */
  const discount = async (x: VisitDetail, how: 'rate' | 'free' | 'price') => {
    const t = x.ticket!;
    const list = t.amount;
    let rate: number | null = null;
    let final = 0;
    if (how === 'rate') {
      const zhe = Number(
        (
          await o.askFor({
            title: '门票打折',
            prompt: `「${t.name}」${formatYuan(list)}，打几折？（8 = 八折，8.5 = 八五折）`,
            placeholder: '几折',
            options: ['9', '8.5', '8', '7'].map((z) => ({ label: `${z} 折`, value: z })),
          })
        )?.trim() ?? '',
      );
      if (!zhe) return;
      if (!(zhe > 0 && zhe < 10 && Number.isInteger(zhe * 10))) return toast({ tone: 'error', title: '折扣不对', body: '填 0.1–9.9 之间、最多一位小数，例如 8 或 8.5' });
      rate = Math.round(zhe * 10);
      final = discountedAmount(list, rate);
    } else if (how === 'price') {
      const p = parseYuan((await o.askFor({ title: '门票改价', prompt: `「${t.name}」${formatYuan(list)}，改成多少元？`, placeholder: '元' }))?.trim() ?? '');
      if (p === null) return;
      final = p;
    }
    if (final >= list) return toast({ tone: 'error', title: `折后价要比原价 ${formatYuan(list)} 低` });
    const reason = await askReason(
      how === 'free' ? '门票赠送' : how === 'rate' ? '门票打折' : '门票改价',
      `手牌 ${x.tag.code} 门票收 ${formatYuan(final)}，为什么？（会记进操作记录）`,
      DISCOUNT_REASONS,
    );
    if (!reason) return;
    const d: DiscDraft = { visitId: x.id, tagCode: x.tag.code, name: t.name, list, final, rate, reason: reason.slice(0, 64) };
    if (!withinFloor(list, final, floors[lineDiscountTierOf(session.staff)])) return setDisc(d);
    await submitDisc(d, null);
  };

  /** 门票这一行按 →：问降一档（两档以上）、打折、赠送、改价、恢复原价，或改票种 */
  const cmd = async (x: VisitDetail) => {
    const t = x.ticket;
    const canCut = !!t && !t.endAt && can('frontdesk.checkout');
    const canDown = canCut && t!.segments > 1;
    const canDisc = canCut && t!.amount > 0;
    if (!t || (!canDown && !canDisc)) return o.changeType(x);
    const lower = canDown ? ticketPrice(t, t.segments - 1) : 0;
    const cur = t.discount ?? null;
    const how = await o.askFor({
      title: '门票',
      prompt: `手牌 ${x.tag.code}「${t.name}」现在按 ${t.tierLabel} 算 ${formatYuan(t.amount)}${cur ? (cur.stale ? '（改价已失效）' : `，打过折收 ${formatYuan(cur.finalAmount)}`) : ''}`,
      options: [
        ...(canDown ? [{ label: '降一档', sub: `按 ${ticketTierLabel(t.segments - 1)} 算 ${formatYuan(lower)}，少收 ${formatYuan(t.amount - lower)}`, value: 'down' }] : []),
        ...(canDisc
          ? [
              { label: '打折', sub: '按几折算（跳档以后照这个折扣）', value: 'rate' },
              { label: '赠送', sub: '门票不收钱', value: 'free' },
              { label: '改价', sub: '改成一个价（门票价钱变了要重改）', value: 'price' },
            ]
          : []),
        ...(cur ? [{ label: '恢复原价', sub: '撤下门票上的打折', value: 'restore' }] : []),
        { label: '改票种', sub: '换成别的票种，或免票', value: 'type' },
      ],
    });
    if (how === 'type') return o.changeType(x);
    if (!how) return;
    if (x.billLock) return toast({ tone: 'error', title: '账单已锁单，不能改门票', body: '要改先在收银台解锁' });
    if (how === 'restore' && cur) return restore(x, cur.id, `门票${cur.mode === 'free' ? '赠送' : cur.mode === 'rate' ? rateLabel(cur.rate ?? 100) : '改价'}`);
    if (how === 'rate' || how === 'free' || how === 'price') return discount(x, how);
    if (how !== 'down') return;
    const reason =
      (
        await o.askFor({
          title: '降一档',
          prompt: `${x.tag.code} 门票从 ${t.tierLabel} 降到 ${ticketTierLabel(t.segments - 1)}，为什么？（会记进操作记录）`,
          placeholder: '降档原因',
          options: DOWNGRADE_REASONS.map((r) => ({ label: r, value: r })),
        })
      )?.trim() ?? '';
    if (!reason) return;
    if (reason.length < 2) return toast({ tone: 'error', title: '原因写清楚一点', body: '至少 2 个字' });
    const delta = (t.segmentsDelta ?? 0) - 1;
    const d: Draft = { visitId: x.id, tagCode: x.tag.code, from: t.segments, delta, reason: reason.slice(0, 100), saved: t.amount - lower };
    if ((alwaysAuth || delta < -1) && !can('auth.discount')) return setDraft(d);
    await submit(d, null);
  };

  /** 操作记录里点「撤销」：门票上有效的那条打折就恢复原价，否则撤销最近降的那一档（都要写原因） */
  const revoke = async (id: number, what: string) => {
    if (o.v && o.v.ticket?.discount?.id === id) return restore(o.v, id, what);
    const reason =
      (
        await o.askFor({
          title: '撤销门票降档',
          prompt: `撤销「${what}」，为什么？（会记进操作记录）`,
          placeholder: '撤销原因',
          options: [
            { label: '降错了', value: '降错了' },
            { label: '客人没超时', value: '客人没超时' },
          ],
        })
      )?.trim() ?? '';
    if (!reason) return;
    if (reason.length < 2) return toast({ tone: 'error', title: '原因写清楚一点', body: '至少 2 个字' });
    const v = o.v;
    const done = await revokeOp.submit((key) => ({
      url: `/api/frontdesk/ticket-downgrades/${id}/revoke`,
      body: { clientKey: key, reason: reason.slice(0, 60) },
      tagCodes: v ? [v.tag.code] : [],
      visitIds: v ? [v.id] : [],
      summary: `撤销门票降档（${reason.slice(0, 60)}）`,
      amount: null,
    }));
    if (done) {
      if (v) o.refreshTeam([v.id]);
      toast({ tone: 'success', title: '门票降档撤销了' });
    }
  };

  const dialog = disc ? (
    <AuthorizeDialog<TicketLineDiscountGrantRequest>
      open
      request={{ purpose: 'ticket_line_discount', scope: { visitId: disc.visitId, tagCode: disc.tagCode, name: disc.name, listAmount: disc.list, finalAmount: disc.final, reason: disc.reason } }}
      lines={[`手牌 ${disc.tagCode} · 门票「${disc.name}」${formatYuan(disc.list)} → ${formatYuan(disc.final)}`, `少收 ${formatYuan(disc.list - disc.final)}（${disc.reason}）`]}
      onClose={() => setDisc(null)}
      onGranted={(g) => void submitDisc(disc, g.grantId)}
    />
  ) : (
    draft && (
      <AuthorizeDialog<TicketDowngradeGrantRequest>
        open
        request={{
          purpose: 'ticket_downgrade',
          scope: { visitId: draft.visitId, tagCode: draft.tagCode, segmentsDelta: draft.delta, fromSegments: draft.from, toSegments: draft.from - 1, reason: draft.reason },
        }}
        lines={[`手牌 ${draft.tagCode} · 门票 ${ticketTierLabel(draft.from)} → ${ticketTierLabel(draft.from - 1)}`, `少收 ${formatYuan(draft.saved)}（${draft.reason}）`]}
        onClose={() => setDraft(null)}
        onGranted={(g) => void submit(draft, g.grantId)}
      />
    )
  );
  return {
    cmd,
    revoke,
    dialog,
    pending: [
      { name: '门票降档', op: downOp },
      { name: '撤销门票降档', op: revokeOp },
      { name: '门票打折', op: discOp },
      { name: '门票恢复原价', op: restoreOp },
    ],
  };
}
