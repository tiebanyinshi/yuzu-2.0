// 会员详情「消费密码」（收银台改版 ⑦，店主 2026-12-07 CX61、CX63、CX65；docs/CASHIER_REVAMP.md 第 13 节）。
//   · 看：设没设、什么时候设的、今天错了几次（错满 5 次今天不能用储值）；设、改、取消的记录（谁、什么时候、取消的原因）；
//   · 「取消密码」（CX65，小程序能重置之前店主要用它测会员买单）：要改资料的权限（与编辑会员同一项）、写原因、进日报；
//     取消后这位会员储值付款不用密码，直到在前台或小程序重新设。设、改在收银台、发卡台（客人自己输），这里不设。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { PAY_PIN_EVENT_LABELS, PAY_PIN_MAX_FAILURES, type PayPinDetail } from '@shared/member-pin';
import type { MemberDetail } from '@shared/types';
import { api, errorMessage, isRejected, UncertainError } from '../../lib/api';
import { useCan } from '../../lib/session';
import { formatDateTime, uuid } from '../../lib/utils';
import { ReasonDialog } from '../../components/ReasonDialog';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, PendingBadge, SectionTitle, Skeleton } from '../../components/ui';
import { LoadFailed } from '../../components/LoadFailed';

const pinKey = (memberId: number) => ['member', memberId, 'pay-pin'] as const;

export function MemberPayPinCard({ member }: { member: MemberDetail }) {
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: pinKey(member.id), queryFn: () => api.get<PayPinDetail>(`/api/members/${member.id}/pay-pin`) });
  const [canceling, setCanceling] = useState(false);
  const [busy, setBusy] = useState(false);
  // 同一次取消的操作编号：结果不确定时原样再发（服务端按编号认，不会取消两次）
  const [key, setKey] = useState(uuid);
  const d = q.data;

  const cancel = async (reason: string) => {
    setBusy(true);
    const send = () => api.post<PayPinDetail>(`/api/members/${member.id}/pay-pin/cancel`, { clientKey: key, reason });
    try {
      const r = await send().catch((e: unknown) => (e instanceof UncertainError ? send() : Promise.reject(e)));
      qc.setQueryData(pinKey(member.id), r);
      setCanceling(false);
      setKey(uuid());
      toast({ tone: 'success', title: `「${member.name}」的消费密码取消了`, body: '储值付款不用密码，直到重新设；这一笔进日报' });
    } catch (e) {
      // 服务端明确没处理的才换新编号；超时、断网、5xx 结果不确定，留着原编号，再点一次原样重提（服务端按编号认，不会取消两次）
      if (isRejected(e)) {
        setKey(uuid());
        toast({ tone: 'error', title: '消费密码没取消', body: errorMessage(e) });
      } else {
        void qc.invalidateQueries({ queryKey: pinKey(member.id) });
        toast({ tone: 'error', title: '取消密码结果待确认', body: `${errorMessage(e)}；先看上面密码状态，没取消的再点一次「取消密码」，会按原编号重提` });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-5" data-testid="member-pay-pin">
      <SectionTitle
        aside={
          <span className="flex items-center gap-2">
            <PendingBadge title="CX65：小程序能重置密码以前，会员管理页能取消密码（要改资料权限、写原因、进日报）；小程序重置上线后留不留待店主确认" />
            {can('member.write') && d?.set && (
              <Button size="sm" variant="danger" onClick={() => setCanceling(true)} data-testid="member-pay-pin-cancel">
                取消密码
              </Button>
            )}
          </span>
        }
      >
        <span className="flex flex-wrap items-center gap-2">
          <KeyRound className="size-4 text-yuzu-deep" /> 消费密码
          {d && <Badge tone={d.set ? 'moss' : 'neutral'}>{d.set ? '已设' : '没设'}</Badge>}
          {d?.locked && <Badge tone="clay">今天错满 {PAY_PIN_MAX_FAILURES} 次，不能用储值</Badge>}
        </span>
      </SectionTitle>
      {q.isError ? (
        <LoadFailed title="消费密码的状态没有取回来" onRetry={() => void q.refetch()} />
      ) : !d ? (
        <Skeleton className="h-12" />
      ) : (
        <div className="space-y-2 text-[13px]">
          <p className="text-ink-2">
            {d.set ? `${formatDateTime(d.setAt!)} 设的；储值付款、储值押金都要客人输 6 位密码。` : '没设：储值付款不用密码。客人可以在收银台、发卡台设（自己输两次）。'}
            {d.set && d.failures > 0 && !d.locked ? ` 今天错了 ${d.failures} 次，还能错 ${d.remaining} 次。` : ''}
          </p>
          {d.events.length > 0 && (
            <ul className="divide-y divide-line rounded-lg border border-line" data-testid="member-pay-pin-events">
              {d.events.map((e) => (
                <li key={e.id} className="flex flex-wrap items-baseline gap-x-3 px-3 py-1.5">
                  <span className="font-semibold">{PAY_PIN_EVENT_LABELS[e.kind]}</span>
                  <span className="text-ink-3">
                    {formatDateTime(e.at)} · {e.staffName}
                  </span>
                  {e.reason && <span className="text-ink-2">原因：{e.reason}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <ReasonDialog
        open={canceling}
        title={`取消「${member.name}」的消费密码`}
        description="取消后这位会员储值付款不用输密码，直到在前台或小程序重新设；这一笔进日报。"
        confirmLabel="取消密码"
        danger
        busy={busy}
        testId="member-pay-pin-cancel"
        onClose={() => setCanceling(false)}
        onConfirm={(reason) => void cancel(reason.trim())}
      />
    </Card>
  );
}
