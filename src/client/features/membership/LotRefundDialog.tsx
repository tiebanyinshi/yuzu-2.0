// 按每笔充值退储值（docs/WALLET_LOTS.md 第 5 节）：退最近一笔或全部结清，金额由系统算、不能手填；选退款原因；
// 按原收款方式退；店主或店总当场授权。要走审批的写明为什么，在这里提交申请。超时、断网结果待确认，在卡片上方查回。
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Send, ShieldCheck } from 'lucide-react';
import type { Granted, MemberRefundGrantRequest } from '@shared/grants';
import {
  lotRefundFormula,
  lotRefundGap,
  LOT_REFUND_MODE_LABELS,
  LOT_REFUND_MODES,
  LOT_REFUND_REASON_KIND_LABELS,
  type LotRefundMode,
  type LotRefundPlanDetail,
  type LotRefundPreview,
} from '@shared/lot-refunds';
import { formatYuan } from '@shared/money';
import type { MemberDetail } from '@shared/types';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice, Segmented, Select, Skeleton } from '../../components/ui';
import { NeedsNotice, RequestForm } from '../refund-approval/RequestForm';
import { RefundDrawerField, RefundLineList, useRefundLines } from './RefundLines';

export const lotRefundUrl = (memberId: number) => `/api/members/${memberId}/lot-refunds`;
type Enabled = Extract<LotRefundPreview, { enabled: true }>;

const planQuery = (memberId: number, mode: LotRefundMode, reasonName: string | null) => ({
  queryKey: ['member-refund-plan', memberId, 'lots', mode, reasonName] as const,
  queryFn: () => api.get<LotRefundPreview>(`/api/members/${memberId}/lot-refund-plan?mode=${mode}${reasonName ? `&reasonName=${encodeURIComponent(reasonName)}` : ''}`),
});

/** 新规则启用了没有：打开退储值时先问一次（没启用照旧用老弹窗） */
export const useLotRefundEnabled = (memberId: number) => useQuery({ ...planQuery(memberId, 'latest', null), gcTime: 0 });

export function LotRefundDialog({ member, onClose, onDone }: { member: MemberDetail; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const session = useSession();
  const qc = useQueryClient();
  const [mode, setMode] = useState<LotRefundMode>('latest');
  const [reasonName, setReasonName] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [key] = useState(uuid);
  const [grant, setGrant] = useState<Granted<MemberRefundGrantRequest> | null>(null);
  const [authorizing, setAuthorizing] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = useQuery({ ...planQuery(member.id, mode, reasonName), placeholderData: (prev) => prev });
  const d = q.data?.enabled ? (q.data as Enabled) : null;
  const p = d?.plan ?? null;
  const fill = useRefundLines(member.id, p?.lines, d?.onlineRoute ?? false);
  // 金额、会员变了：授权作废（授权绑定金额）
  useEffect(() => setGrant(null), [p?.out, member.id]);
  const needs = d?.needs ?? [];
  // 换了退法或原因、新的还没算回来时不能提交：屏幕上还是上一份的金额
  const settled = !!p && !p.blocked && !q.isPlaceholderData && !q.isFetching && reasonName !== null;
  const ready = settled && needs.length === 0 && fill.ready;
  // 要审批的在这里提交申请（第 6 节）
  const asking = needs.length > 0 && reasonName !== null && !p?.blocked;

  const submit = async (g: Granted<MemberRefundGrantRequest>) => {
    if (!p) return;
    setBusy(true);
    setError(null);
    try {
      await sendErpOp({
        key,
        type: 'member_refund',
        url: lotRefundUrl(member.id),
        body: {
          clientKey: key,
          mode: p.mode,
          reasonName: p.reasonName,
          note: note.trim(),
          expectedOut: p.out,
          expectedConverted: p.converted,
          expectedBonusVoid: p.bonusVoid,
          ...fill.body,
          grantId: g.grantId,
        },
        summary: `${member.name}退储值 ${formatYuan(p.out)}`,
        staffName: session.staff.displayName,
      });
      toast({ tone: 'success', title: '已退储值', body: `${member.name}：退 ${formatYuan(p.out)}。退款单可以在「储值与账户」里打印。` });
      await qc.invalidateQueries({ queryKey: ['member'] });
      onDone();
      onClose();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '退储值结果待确认', body: '已记在本机：请在「储值与账户」上方查回、按原内容重新提交或作废，不要另起一笔。' });
        onDone();
        onClose();
        return;
      }
      setGrant(null);
      setError(errorMessage(e));
      void q.refetch();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={busy ? () => undefined : onClose}
      title={`${member.name}：退储值`}
      description={`每笔充值分开算${p && !p.blocked && reasonName !== null ? `：${lotRefundFormula(p)}` : ''}。退了不能作废，请与客人、授权人当场核对。`}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          {asking ? (
            <Button variant="primary" icon={<Send className="size-4" />} onClick={() => setRequesting(true)} disabled={!settled} data-testid="lot-refund-request">
              去提交申请
            </Button>
          ) : (
            <Button
              variant="danger"
              icon={<ShieldCheck className="size-4" />}
              onClick={() => (grant ? void submit(grant) : setAuthorizing(true))}
              loading={busy}
              disabled={!ready || busy}
              data-testid="member-refund-submit"
            >
              {grant ? '确认退回' : '请店主 / 店总授权并退回'}
            </Button>
          )}
        </div>
      }
    >
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="怎么退">
            <Segmented ariaLabel="怎么退" value={mode} onChange={(v) => !busy && setMode(v as LotRefundMode)} options={LOT_REFUND_MODES.map((m) => ({ value: m, label: LOT_REFUND_MODE_LABELS[m] }))} />
          </Field>
          <Field label="退款原因" htmlFor="lot-refund-reason">
            <Select id="lot-refund-reason" value={reasonName ?? ''} disabled={busy} onChange={(e) => setReasonName(e.target.value || null)} data-testid="lot-refund-reason">
              <option value="">请选择</option>
              {(d?.reasons ?? []).map((r) => (
                <option key={r.name} value={r.name}>
                  {r.name}（{LOT_REFUND_REASON_KIND_LABELS[r.kind]}）
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {q.isPending && <Skeleton className="h-24" />}
        {q.error && <Notice tone="error" title={errorMessage(q.error)} />}
        {p?.blocked && <Notice tone="warning" title={p.blocked} data-testid="lot-refund-blocked" />}
        {p && !p.blocked && reasonName === null && <p className="text-[13px] text-ink-3">先选退款原因：客人原因和门店原因退的钱可能不一样。</p>}
        {d && p && !p.blocked && reasonName !== null && (
          <>
            <RefundSums plan={p} pale={q.isPlaceholderData} />
            {needs.length > 0 && <NeedsNotice needs={needs} />}
            {p.elsewhere.length > 0 && (
              <Notice tone="info" title={`另有在别的店充的本金：${p.elsewhere.map((e) => `${e.storeName} ${formatYuan(e.amount)}`).join('、')}`}>
                储值只在充值的那家店退，这里只退本店充的。
              </Notice>
            )}
            {d.grade && (
              <Notice tone="warning" title={`退了以后会降档：${d.grade.from} → ${d.grade.to}`}>
                扣掉退回以后，累计充值够不上现在这一档。
              </Notice>
            )}
            {needs.length === 0 && (
              <>
                <RefundLineList state={fill} onlineRoute={d.onlineRoute} title="按原收款方式退" disabled={busy} />
                <RefundDrawerField state={fill} disabled={busy} />
                {fill.missingRef && <p className="text-[12.5px] text-ink-3">扫码、银行卡退的，在商户后台原路退回后填退款单号；「其他」写明怎么退的。</p>}
              </>
            )}
            {needs.length === 0 && (
              <Field label="说明（选填）" htmlFor="lot-refund-note">
                <Input id="lot-refund-note" value={note} maxLength={150} disabled={busy} onChange={(e) => setNote(e.target.value)} data-testid="lot-refund-note" />
              </Field>
            )}
          </>
        )}
        {grant && <Notice tone="success" title={`已由 ${grant.approverName} 当场授权（5 分钟内有效，只能用于这一笔）`} />}
        {error && <Notice tone="error" title={error} />}
      </div>
      {requesting && p && (
        <RequestForm
          member={member}
          mode={p.mode}
          reasonName={p.reasonName}
          out={p.out}
          needs={needs}
          onClose={() => {
            setRequesting(false);
            void q.refetch();
          }}
          onDone={() => {
            onDone();
            onClose();
          }}
        />
      )}
      <AuthorizeDialog
        open={authorizing}
        request={{ purpose: 'member_refund', scope: { memberId: member.id, amount: p?.out ?? 0 } }}
        lines={[`会员 ${member.name} · 退 ${formatYuan(p?.out ?? 0)}`, `${LOT_REFUND_MODE_LABELS[mode]} · ${p?.reasonName ?? ''}`]}
        onClose={() => setAuthorizing(false)}
        onGranted={(g) => {
          setAuthorizing(false);
          setGrant(g);
          void submit(g);
        }}
      />
    </Dialog>
  );
}

/** 退多少、每一笔怎么算出来的 */
function RefundSums({ plan: p, pale }: { plan: LotRefundPlanDetail; pale: boolean }) {
  return (
    <div className={pale ? 'opacity-60' : undefined}>
      <div className="flex items-baseline justify-between rounded-md bg-paper-2 px-3 py-2.5">
        <span className="text-[13px] font-semibold text-ink-2">退给客人</span>
        <span data-testid="lot-refund-out">
          <Money cents={p.out} className="text-[22px] font-bold text-clay" />
        </span>
      </div>
      <ul className="mt-2 divide-y divide-line/70 rounded-md ring-1 ring-line" data-testid="lot-refund-lots">
        {p.lots.map((l) => (
          <li key={l.lotId} className="px-3 py-2 text-[13px]">
            <p className="flex justify-between gap-3">
              <span>
                <span className="num font-semibold text-ink">{l.docNo}</span> <span className="text-ink-3">{l.date}</span>
              </span>
              <Money cents={l.out} className="font-semibold" />
            </p>
            <p className="text-[12.5px] text-ink-3">
              充 {formatYuan(l.paid)}，花了 {formatYuan(l.spent)}
              {lotRefundGap(l, p.bonusDeducted).bonusKept > 0 ? `（其中赠金 ${formatYuan(lotRefundGap(l, p.bonusDeducted).bonusKept)} 不扣）` : ''}
              {l.clawback > 0 ? `，扣回已享受的折扣 ${formatYuan(l.clawback)}` : ''}
            </p>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[12.5px] text-ink-3" data-testid="lot-refund-note-line">
        {[
          p.bonusVoid > 0 ? `没用完的赠金 ${formatYuan(p.bonusVoid)} 作废` : '',
          p.coupons > 0 ? `随充值送的 ${p.coupons} 张券作废` : '',
          p.converted > 0 ? `剩下的本金 ${formatYuan(p.converted)} 转收入` : '',
          `退完卡里还剩 ${formatYuan(p.left)}`,
        ]
          .filter(Boolean)
          .join('；')}
        。
      </p>
    </div>
  );
}
