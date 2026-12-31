// 派对房、宠物轰趴房、娱乐室的使用单（D37 / D39，v0.7.19，见 docs/FLOORPLAN_FINISH.md 第 1 节）：「结束使用」或「撤单」（写原因）。
// 收银台结账前「结束使用并挂房费」用（8.3.23 起旧版房态删了，从旧版 rooms/UsageDialogs 搬来；开单在新版房态里）。
// 费用是使用人手牌账单上的普通明细；两个写操作都带操作编号，断网时走「结果待确认」（查回 / 原样重提 / 确认作废）。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, CircleStop } from 'lucide-react';
import type { FloorMapSpace, FloorMapUsage } from '@shared/floormap';
import { spaceLabel } from '@shared/spaces';
import { partyRoomFee, partyRoomPartsText, partyRoomPriceText } from '@shared/party-room-price';
import { durationText, pricingText, usageEstimate, usageMinutes, type UsageDetail } from '@shared/usages';
import { formatYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { serverNowMs } from '../../lib/serverClock';
import { formatTime } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice } from '../../components/ui';
import { PendingPanel } from '../frontdesk/pending';
import { roomsKey } from '../../lib/rooms';
import { useRefreshFrontdesk } from '../frontdesk/queries';
import { useUsageOp } from './usageOps';

type UsageSpace = Pick<FloorMapSpace, 'id' | 'code' | 'displayName' | 'businessType' | 'capacity'>;

type UsagePrice = NonNullable<FloorMapUsage['price']>;
/** 价格表那一行的收法：升级前的服务端不带 mode，tierHours 为空的就是按人按小时（5e-3b） */
const priceMode = (p: UsagePrice) => p.mode ?? (p.tierHours === null ? 'person' : 'package');
/** 结束框里一句怎么收（JG59 起按小时的棋牌房、台位等也照价格表） */
function priceHow(p: UsagePrice): string {
  switch (priceMode(p)) {
    case 'person':
      return '按人按小时，房里登记的每张手牌一段';
    case 'hourly':
      return '按价格表按小时收：起开价管起开那几小时，之后按小时加收，到封顶按封顶';
    default:
      return `开单选的 ${p.tierHours ?? '—'} 小时档，超了自动升档、只升不降`;
  }
}

/** 结束使用（正常结束）或撤单（开错了，写原因；挂过的费用另到前台作废） */
function CloseUsageDialog({
  usage,
  space,
  mode,
  people,
  perPerson = true,
  onClose,
  onDone,
}: {
  usage: FloorMapUsage;
  space: UsageSpace;
  mode: 'end' | 'cancel';
  people?: UsageDetail['people'];
  /** 按人按小时（每人一段）；false 是棋牌房、轰趴房的主手牌（店主 2026-12-20） */
  perPerson?: boolean;
  onClose: () => void;
  onDone: (u: UsageDetail) => void;
}) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const type = mode === 'end' ? 'usage_end' : 'usage_cancel';
  const op = useUsageOp(type, { usageId: usage.id }, session.staff.displayName);
  const refresh = useRefreshFrontdesk();
  const minutes = usageMinutes({ openedAt: usage.openedAt, closedAt: null }, serverNowMs());
  const catalogFee = usage.catalog ? partyRoomFee(usage.catalog.tiers, minutes, usage.catalog.graceMinutes) : null;
  const ok = mode === 'end' || reason.trim().length >= 2;

  const finish = (u: UsageDetail) => {
    void qc.invalidateQueries({ queryKey: roomsKey });
    const fee = u.fee ? `；房费 ${formatYuan(u.fee.amount)}${u.fee.openFee > 0 ? `、开台费 ${formatYuan(u.fee.openFee)}` : ''} 已挂到手牌 ${u.tagCode}` : '';
    toast({ tone: 'success', title: `${u.spaceCode} ${mode === 'end' ? '已结束使用' : '已撤单'}`, body: `${u.usageNo} · 手牌 ${u.tagCode}${fee}` });
    onDone(u);
  };
  const submit = async () => {
    if (!ok) return;
    const u = await op.submit((key) => ({
      url: `/api/usages/${usage.id}/${mode}`,
      body: mode === 'end' ? { clientKey: key } : { clientKey: key, reason: reason.trim() },
      tagCodes: [`房 ${space.code}`],
      summary: `${mode === 'end' ? '结束使用' : `撤单（${reason.trim()}）`} ${usage.usageNo}`,
      amount: null,
    }));
    if (u) finish(u);
    // 没办成（多半是别处刚结束过）：账单、房态当场重取，不等下一次轮询（原来取消以后账单上还写「还没结束」26 秒，结不了账）
    else void Promise.all([qc.invalidateQueries({ queryKey: roomsKey }), refresh([usage.visitId])]);
  };

  return (
    <Dialog
      open
      onClose={op.busy ? () => {} : onClose}
      title={
        <span className="flex items-center gap-2">
          {mode === 'end' ? <CircleStop className="size-5 text-pine" /> : <Ban className="size-5 text-clay" />}
          {mode === 'end' ? '结束使用' : '撤单'} · {spaceLabel(space.code, space.displayName)}
        </span>
      }
      description={`${usage.usageNo} · 手牌 ${usage.tagCode} · ${formatTime(usage.openedAt)} 开单，已用 ${durationText(minutes)} · ${usage.guests} 人`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={op.busy}>
            取消
          </Button>
          <Button variant={mode === 'end' ? 'primary' : 'danger'} size="lg" disabled={!ok || op.locked} loading={op.busy} onClick={submit} data-testid="usage-close-submit">
            {mode === 'end' ? '确认结束' : '确认撤单'}
          </Button>
        </>
      }
    >
      <PendingPanel op={op} onResolved={finish} />
      <div className="space-y-3" data-testid="usage-close">
        {mode === 'end' ? (
          usage.price && priceMode(usage.price) === 'free' ? (
            <p className="text-[13.5px] text-ink-2" data-testid="usage-close-fee">
              价格表写的是不收：结束不挂房费，房间变空闲。
            </p>
          ) : usage.price ? (
            <Notice tone="info" title={`结束时按价格表挂房费：到现在约 ${usage.price.amount === null ? '—' : formatYuan(usage.price.amount)}`}>
              <p data-testid="usage-close-fee">
                {priceHow(usage.price)}（{usage.price.text ?? '算不了，请值班经理核对价格表'}）；用了多久按确认结束那一刻算。
                {priceMode(usage.price) === 'person' ? '每位那份记在各自手牌上（手牌没门票的挂付费人）。' : `挂到主手牌 ${usage.tagCode} 的手牌账单上。`}
              </p>
            </Notice>
          ) : catalogFee && usage.catalog ? (
            <Notice tone="info" title={`结束时按价目表挂房费：到现在约 ${formatYuan(catalogFee.amount)}`}>
              <p data-testid="usage-close-fee">
                价目表「{usage.catalog.name}」：{partyRoomPriceText(usage.catalog, formatYuan)}。现在落在 {partyRoomPartsText(catalogFee.parts, formatYuan)}
                （盖得住的几档里收最便宜的一档，待确认）；用了多久按确认结束那一刻算，挂到手牌 {usage.tagCode} 的账单上。
              </p>
            </Notice>
          ) : usage.pricing ? (
            <Notice tone="info" title={`结束时按时长挂房费：到现在约 ${formatYuan(usageEstimate(minutes, usage.pricing))}`}>
              <p data-testid="usage-close-fee">
                {usage.pricing.itemName}：{pricingText(usage.pricing, formatYuan)}。按确认结束那一刻计时，挂到手牌 {usage.tagCode} 的账单上。
              </p>
            </Notice>
          ) : (
            <p className="text-[13.5px] text-ink-2">结束后房间变空闲；场次费等请确认已挂到手牌 {usage.tagCode} 的账单上。</p>
          )
        ) : (
          <>
            <Notice tone="warning" title="撤单只用于开错了">
              撤单后房间变空闲，使用单留档（记原因与经办人）；已经挂到手牌账单上的费用不会自动作废，请到前台按明细作废。
            </Notice>
            <Field label="撤单原因" htmlFor="usage-reason" error={op.state.phase === 'error' ? op.state.message : null}>
              <Input
                id="usage-reason"
                value={reason}
                maxLength={200}
                onChange={(e) => {
                  setReason(e.target.value);
                  op.clearError();
                }}
                disabled={op.locked}
                placeholder="例如 开错了房间"
                data-autofocus
                data-testid="usage-close-reason"
              />
            </Field>
          </>
        )}
        {mode === 'end' && op.state.phase === 'error' && <Notice tone="error">{op.state.message}</Notice>}
        {mode === 'end' && people && perPerson && <PayerLeave usage={usage} people={people} onDone={finish} />}
        {mode === 'end' && people && !perPerson && <PrimaryMove usage={usage} people={people} onDone={onDone} />}
      </div>
    </Dialog>
  );
}

/**
 * 请客的人先走（按人按小时，房间价格表 5e-4，JG49 已定）：付费人自己那段结到现在挂他，改由房里另一位付，房间接着计时。
 * 没门票的那几段（还在的、已经先走的）整段留给结束时的付费人（不切开、不多收起开价）。带操作编号（usage_guest），断网时走「结果待确认」
 */
function PayerLeave({ usage, people, onDone }: { usage: FloorMapUsage; people: NonNullable<UsageDetail['people']>; onDone: (u: UsageDetail) => void }) {
  const session = useSession();
  const op = useUsageOp('usage_guest', { usageId: usage.id }, session.staff.displayName);
  const payer = people.find((p) => p.payer && p.leftAt === null);
  const others = people.filter((p) => !p.payer && p.leftAt === null);
  if (!payer || others.length === 0) return null;
  const submit = async (to: (typeof others)[number]) => {
    const u = await op.submit((key) => ({
      url: `/api/usages/${usage.id}/payer-leave`,
      body: { clientKey: key, visitId: to.visitId },
      tagCodes: [payer.tagCode],
      summary: `付费人 ${payer.tagCode} 先走，改由 ${to.tagCode} 付`,
      amount: null,
    }));
    if (u) onDone(u);
  };
  return (
    <div data-testid="usage-payer-leave">
      <PendingPanel op={op} onResolved={onDone} />
      <Notice tone="info" title={`付费人 ${payer.tagCode} 先走、房间接着计时`}>
        <p>他自己那段结到现在挂到他的手牌上，改由房里另一位接着付；还在房里的照常计时，没门票的那几段结束时挂新付费人。</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {others.map((o) => (
            <Button key={o.visitId} size="sm" variant="secondary" disabled={op.locked} loading={op.busy} onClick={() => void submit(o)} data-testid={`usage-payer-leave-${o.tagCode}`}>
              结到现在，改由 {o.tagCode} 付
            </Button>
          ))}
        </div>
      </Notice>
      {op.state.phase === 'error' && <Notice tone="error">{op.state.message}</Notice>}
    </div>
  );
}

/**
 * 主手牌要先走、房里别的客人接着用（棋牌房、轰趴房，店主 2026-12-20，docs/CRM_ROOM_FLOW.md 第 75 节）：把主手牌换成房里登记着的另一位，
 * 房间接着计时，结束计费时房费一次挂新主手牌；换完这位就能照常结账。带操作编号（usage_guest），断网时走「结果待确认」
 */
function PrimaryMove({ usage, people, onDone }: { usage: FloorMapUsage; people: NonNullable<UsageDetail['people']>; onDone: (u: UsageDetail) => void }) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const op = useUsageOp('usage_guest', { usageId: usage.id }, session.staff.displayName);
  const primary = people.find((p) => p.payer && p.leftAt === null);
  const others = people.filter((p) => !p.payer && p.leftAt === null);
  if (!primary || others.length === 0) return null;
  const moved = (u: UsageDetail) => {
    void qc.invalidateQueries({ queryKey: roomsKey });
    toast({ tone: 'success', title: `${u.spaceCode} 主手牌换成 ${u.payerTagCode ?? ''}`, body: `房间接着计时，结束计费时房费挂主手牌；手牌 ${primary.tagCode} 能照常结账了` });
    onDone(u);
  };
  const submit = async (to: (typeof others)[number]) => {
    const u = await op.submit((key) => ({
      url: `/api/usages/${usage.id}/payer`,
      body: { clientKey: key, visitId: to.visitId },
      tagCodes: [primary.tagCode],
      summary: `主手牌 ${primary.tagCode} 先走，换成 ${to.tagCode}`,
      amount: null,
    }));
    if (u) moved(u);
  };
  return (
    <div data-testid="usage-primary-move">
      <PendingPanel op={op} onResolved={moved} />
      <Notice tone="info" title={`主手牌 ${primary.tagCode} 先走、房里的客人接着用`}>
        <p>把主手牌换成房里登记着的另一位：房间接着计时，房费结束计费时一次挂新主手牌，这位不用先结束、能照常结账。</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {others.map((o) => (
            <Button key={o.visitId} size="sm" variant="secondary" disabled={op.locked} loading={op.busy} onClick={() => void submit(o)} data-testid={`usage-primary-move-${o.tagCode}`}>
              主手牌换成 {o.tagCode}
            </Button>
          ))}
        </div>
      </Notice>
      {op.state.phase === 'error' && <Notice tone="error">{op.state.message}</Notice>}
    </div>
  );
}

/** 由使用单直接结束 / 撤单（不经过平面图） */
function CloseUsageFor({ usage: d, mode, onClose, onDone }: { usage: UsageDetail; mode: 'end' | 'cancel'; onClose: () => void; onDone: (u: UsageDetail) => void }) {
  const usage: FloorMapUsage = {
    id: d.id,
    usageNo: d.usageNo,
    spaceId: d.spaceId,
    visitId: d.visitId,
    // 房费挂主手牌（店主 2026-12-20：能换；没换过是开单那位）
    tagCode: d.payerTagCode ?? d.tagCode,
    guests: d.guests,
    note: d.note,
    openedAt: d.openedAt,
    openedByName: d.openedByName,
    pricing: d.pricing ?? null,
    catalog: d.catalog ?? null,
    price: d.price ?? null,
  };
  const space = { id: d.spaceId, code: d.spaceCode, displayName: d.spaceName, businessType: d.businessType, capacity: null };
  return <CloseUsageDialog usage={usage} space={space} mode={mode} people={d.people} perPerson={d.perPerson ?? true} onClose={onClose} onDone={onDone} />;
}

/** 按编号取使用单，再用同一个结束 / 撤单对话框：收银台结账前「结束使用并挂房费」（v0.7.28） */
export function EndUsageById({ usageId, mode = 'end', onClose, onDone }: { usageId: number; mode?: 'end' | 'cancel'; onClose: () => void; onDone: (u: UsageDetail) => void }) {
  const q = useQuery({ queryKey: ['usages', 'one', usageId], queryFn: () => api.get<UsageDetail>(`/api/usages/${usageId}`) });
  if (q.isError) {
    return (
      <Dialog open onClose={onClose} title={mode === 'end' ? '结束使用' : '撤单'}>
        <Notice tone="error">{errorMessage(q.error)}</Notice>
      </Dialog>
    );
  }
  if (!q.data) return null;
  return <CloseUsageFor usage={q.data} mode={mode} onClose={onClose} onDone={onDone} />;
}
