/**
 * 店主 2026-12-15 需求 2：收银台小票上的房费底下写这间房客人的按摩与今日过夜标准（@shared/room-overnight），到了的给「免房费（已达过夜标准）」。
 * 这里只管还没记上的房费（客人没在房态退房、直接来结账）：按这次一起结账的几张手牌算（与核对同一个算法），服务端先记上那一行再免，
 * 免了的就成了账单上收 0 的房费那一行。已经记在账单上的房费在明细的「单项操作」里免（CashierLineOps.tsx）。
 * 结果待确认照前台的做法（line_discount 的操作编号，查回、原样重提）。
 */
import type { CheckoutPreview } from '@shared/checkout';
import { formatYuan } from '@shared/money';
import { OVERNIGHT_WAIVE_LABEL, overnightText } from '@shared/room-overnight';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { Button, Notice } from '../../components/ui';
import { PendingPanel } from '../frontdesk/pending';
import { useRefreshFrontdesk } from '../frontdesk/queries';
import { useVisitOp } from './visitOps';

type PendingFee = CheckoutPreview['visits'][number]['roomFees'][number];

export function RoomFeeWaive({ fee, payIds, tagCode, disabled }: { fee: PendingFee; payIds: readonly number[]; tagCode: string; disabled: boolean }) {
  const session = useSession();
  // 与明细里的「免房费」同一个权限（服务端 frontdesk.checkout 拦）：没有的只看提示、不给按钮
  const canWaive = useCan()('frontdesk.checkout');
  const refresh = useRefreshFrontdesk();
  const op = useVisitOp('line_discount', payIds[0] ?? null, session.staff.displayName);
  const night = fee.overnight;
  if (!night || !fee.registrationId) return null;
  const registrationId = fee.registrationId;
  const send = async () => {
    const v = await op.submit((key) => ({
      url: '/api/frontdesk/room-fees/waive',
      body: { clientKey: key, visitIds: [...payIds], registrationId, expectedAmount: fee.amount },
      tagCodes: [tagCode],
      summary: `房费 · ${fee.room} ${formatYuan(fee.amount)} ${OVERNIGHT_WAIVE_LABEL}`,
      amount: fee.amount,
    }));
    if (v) refresh([...payIds]);
  };
  return (
    <div className="mt-0.5 space-y-1 pl-3" data-testid={`receipt-room-fee-overnight-${registrationId}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn('text-[12px]', night.reached ? 'text-pine' : 'text-ink-3')}>{overnightText(night)}</span>
        {night.reached && canWaive && (
          <Button size="sm" variant="secondary" onClick={() => void send()} disabled={disabled || op.busy || op.locked} data-testid={`receipt-room-fee-waive-${registrationId}`}>
            {op.busy ? '正在免…' : OVERNIGHT_WAIVE_LABEL}
          </Button>
        )}
      </div>
      <PendingPanel op={op} onResolved={() => refresh([...payIds])} />
      {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} />}
    </div>
  );
}
