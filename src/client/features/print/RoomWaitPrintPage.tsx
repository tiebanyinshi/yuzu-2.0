// 康美排队等房出单（80mm 汤崎极简高定风）：
//   · 等候中（status = 'waiting'）→ 02 排队等房凭条（客人取号联，45° 斜纹顶带）
//   · 已留房（status = 'held'）   → 03 排房到号通知单（留房领位联，全宽黑顶横幅）

import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { PRICE_TIER_LABELS } from '@shared/catalog';
import type { RoomWaitPrintData } from '@shared/room-print';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PrintFrame, stamp } from './PrintFrame';
import {
  TouchillBrandHead,
  TouchillCallout,
  TouchillChip,
  TouchillDarkBanner,
  TouchillFoot,
  TouchillHero,
  TouchillMetaList,
  TouchillSignRow,
  TouchillStripeBanner,
  slipTimeOnly,
} from './TouchillSlip';

const pad2 = (n: number) => String(n).padStart(2, '0');

export function RoomWaitPrintPage() {
  const { id } = useParams();
  const session = useSession();
  const waitId = Number(id);
  const valid = Number.isInteger(waitId) && waitId > 0;
  const q = useQuery({
    queryKey: ['print', 'room-wait', waitId],
    queryFn: () => api.get<RoomWaitPrintData>(`/api/print/rooms/wait/${waitId}`),
    enabled: valid,
  });
  const d = q.data;
  const held = d?.status === 'held';
  const tierText = d?.tier && d.tier !== 'standard' ? PRICE_TIER_LABELS[d.tier] : null;
  const priorityLabel = d?.vip ? 'VIP 2:1 优先' : d?.priorityProtected ? '优先保护（满 20 分钟）' : '普通队列';

  return (
    <PrintFrame
      title={d ? (held ? `排房到号领位单 ${d.heldRoom?.code ?? d.tagCode}` : `排队等房凭条 ${d.tagCode}`) : '排队等房单'}
      ready={!!d}
      error={!valid ? '排队编号不正确' : q.error ? errorMessage(q.error) : null}
    >
      {d &&
        (held ? (
          <article data-testid="room-wait-held-slip">
            <TouchillDarkBanner title="排房到号 · 请领位" code="ROOM HELD" />
            <TouchillHero
              compact
              leftKicker="已自动锁定房间 · HELD ROOM"
              leftMain={d.heldRoom?.code ?? '已留房'}
              leftSub={[d.heldRoom?.floor ? `${d.heldRoom.floor}F` : '', d.heldRoom?.categoryName ?? d.targetCategoryName, '仅限本手牌'].filter(Boolean).join(' · ')}
              rightKicker="到号客人"
              rightMain={d.tagCode}
              rightSub={
                <>
                  {d.vip && <TouchillChip variant="dark">VIP 优先</TouchillChip>}
                  {!d.vip && d.priorityProtected && <TouchillChip variant="dark">优先保护</TouchillChip>}
                  <span>{d.guestName ?? '在店客人'}</span>
                </>
              }
            />
            <TouchillMetaList
              rows={[
                {
                  left: (
                    <>
                      预约项目：<b>{d.itemName}</b>
                    </>
                  ),
                  right: tierText ? (
                    <>
                      档次：<b>{tierText}</b>
                    </>
                  ) : undefined,
                },
                {
                  left: (
                    <>
                      取号：<b>{slipTimeOnly(d.createdAt, session.timezone)}</b>（已等 {d.waitedMinutes} 分）
                    </>
                  ),
                  right: d.heldAt ? (
                    <>
                      留房：<b>{slipTimeOnly(d.heldAt, session.timezone)}</b>
                    </>
                  ) : undefined,
                },
              ]}
            />
            <TouchillCallout title="领位指引 · ESCORT">
              <p>
                系统已将 <b>{d.heldRoom?.code ?? '该房间'}</b> 自动留给手牌 <b>{d.tagCode}</b>（其他客人无法占用）。请礼宾尽快通知客人并引导进房，随后在康美系统点「安排」完成派钟。
              </p>
            </TouchillCallout>
            <TouchillSignRow label="领位员签收" />
            <TouchillFoot left={`排队单 ${d.waitNo} · 康美接待台`} right={stamp(d.heldAt ?? d.serverTime, session.timezone)} />
          </article>
        ) : (
          <article data-testid="room-wait-ticket-slip">
            <TouchillStripeBanner left="排队等候凭条 · 房间空出自动留房" right="QUEUE" />
            <TouchillBrandHead pill="排队等房" pillVariant="outline" />
            <TouchillHero
              leftKicker="当前排位 · POSITION"
              leftMain={`第 ${pad2(d.position)} 位`}
              leftSub={`${d.targetCategoryName} · 队列共 ${d.queueTotal} 位`}
              rightKicker="手牌号"
              rightMain={d.tagCode}
              rightSub={
                <>
                  {d.vip && <TouchillChip variant="dark">VIP 优先</TouchillChip>}
                  {!d.vip && d.priorityProtected && <TouchillChip variant="dark">优先保护</TouchillChip>}
                  <span>{[d.guestName, d.memberGradeLabel].filter(Boolean).join(' · ') || '在店客人'}</span>
                </>
              }
            />
            <TouchillMetaList
              rows={[
                {
                  left: (
                    <>
                      目标房型：<b>{d.targetCategoryName}</b>
                    </>
                  ),
                  right: (
                    <>
                      取号：<b>{slipTimeOnly(d.createdAt, session.timezone)}</b>
                    </>
                  ),
                },
                {
                  left: (
                    <>
                      意向项目：<b>{d.itemName}</b>
                    </>
                  ),
                  right: tierText ? (
                    <>
                      档次：<b>{tierText}</b>
                    </>
                  ) : undefined,
                },
                {
                  left: (
                    <>
                      排队队列：<b>{priorityLabel}</b>
                    </>
                  ),
                  right: (
                    <>
                      编号：<b className="font-mono">{d.waitNo}</b>
                    </>
                  ),
                },
              ]}
            />
            <TouchillCallout title="等房叫号须知 · NOTICE">
              <p>
                空房清洁查房完成后，系统按排队顺序<b>自动为您留房</b>；工作人员通知后请前往康美接待台领位。如需更换房型、改项或取消排队，请出示本凭条。
              </p>
            </TouchillCallout>
            <TouchillFoot left={`康美接待台 · 经办 ${d.createdByName}`} right={stamp(d.createdAt, session.timezone)} />
          </article>
        ))}
    </PrintFrame>
  );
}
