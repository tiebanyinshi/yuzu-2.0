// 收银台「门票一键降档」（8.3.31，店主 2026-12-03《发卡台与收银台优化 PRD》I16、D2；docs/CASHIER_V8326.md 第 15 节）：
//   · 门票这一行选中按 →（或敲 /改票种）：门票按两档以上算时先问「降一档 / 改票种」，降一档写原因就降；
//     后台打开「门票降档每次都要授权」，或这位客人已经降过档，值班经理以下的先请经理当场授权；
//   · 结账前能撤销最近降的那一档（操作记录里点「撤销」，降的人自己或有更正权限的人），要写原因；
//   · 降、撤都带操作编号，没收到结果的照前台的「结果待确认」处理（页面上的 DeskPending）。

import { useEffect, useState } from 'react';
import { ticketPrice, ticketTierLabel } from '@shared/checkout';
import type { FrontdeskOpLookup, VisitDetail } from '@shared/frontdesk';
import type { TicketDowngradeGrantRequest } from '@shared/grants';
import { formatYuan } from '@shared/money';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { useToast } from '../../components/Toast';
import { useCan, useSession } from '../../lib/session';
import { useFrontdeskOp } from '../frontdesk/pending';
import { useBoard } from '../frontdesk/queries';
import type { Ask } from './cashierDeskModel';

/** 降档原因的常用几条（也可以直接敲） */
const DOWNGRADE_REASONS = ['刚过点几分钟', '老客照顾', '设备故障耽误', '客人投诉补偿'] as const;

type Draft = { visitId: number; tagCode: string; from: number; delta: number; reason: string; saved: number };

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
  const staffName = useSession().staff.displayName;
  const visitId = o.v?.id ?? null;
  const pick = (found: Extract<FrontdeskOpLookup, { found: true }>) => ('visit' in found ? found.visit : null);
  const downOp = useFrontdeskOp<VisitDetail>({ type: 'ticket_downgrade', visitId, staffName, pick });
  const revokeOp = useFrontdeskOp<VisitDetail>({ type: 'ticket_downgrade_revoke', visitId, staffName, pick });
  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => {
    if (downOp.state.phase === 'error') toast({ tone: 'error', title: '门票没降成', body: downOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downOp.state]);
  useEffect(() => {
    if (revokeOp.state.phase === 'error') toast({ tone: 'error', title: '降档没撤销成', body: revokeOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revokeOp.state]);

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

  /** 门票这一行按 →：两档以上先问降一档还是改票种 */
  const cmd = async (x: VisitDetail) => {
    const t = x.ticket;
    if (!t || t.segments <= 1 || t.endAt || !can('frontdesk.checkout')) return o.changeType(x);
    const lower = ticketPrice(t, t.segments - 1);
    const how = await o.askFor({
      title: '门票',
      prompt: `手牌 ${x.tag.code}「${t.name}」现在按 ${t.tierLabel} 算 ${formatYuan(t.amount)}`,
      options: [
        { label: '降一档', sub: `按 ${ticketTierLabel(t.segments - 1)} 算 ${formatYuan(lower)}，少收 ${formatYuan(t.amount - lower)}`, value: 'down' },
        { label: '改票种', sub: '换成别的票种，或免票', value: 'type' },
      ],
    });
    if (how === 'type') return o.changeType(x);
    if (how !== 'down') return;
    if (x.billLock) return toast({ tone: 'error', title: '账单已锁单，不能降档', body: '要改先在收银台解锁' });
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

  /** 撤销最近降的那一档（要写原因） */
  const revoke = async (id: number, what: string) => {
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

  const dialog = draft && (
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
  );
  return {
    cmd,
    revoke,
    dialog,
    pending: [
      { name: '门票降档', op: downOp },
      { name: '撤销门票降档', op: revokeOp },
    ],
  };
}
