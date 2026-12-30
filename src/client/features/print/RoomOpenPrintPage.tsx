// 康美开房单（领位 / 派钟联，80mm 汤崎极简高定风）：
// 支持单间开房（/print/room-open/12）与多人跨房批量开房（/print/room-open/12,15），每间房独立成一页小票。

import { useMemo } from 'react';
import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { clockTextOf, stampTextOf } from '@shared/business-date';
import { PRICE_TIER_LABELS } from '@shared/catalog';
import type { PrintLayout } from '@shared/print-design';
import type { RoomOpenPrintData, RoomOpenPrintRoom } from '@shared/room-print';
import { CALL_TYPE_LABELS } from '@shared/technicians';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { PaperCanvas } from '../print-design/PaperCanvas';
import { localPrintActions, useLocalPrint } from './localPrint';
import { PrintFrame, yuan } from './PrintFrame';
import { canRenderCustomLayout, roomOpenDesignFields, usePublishedPrintDesign } from './printDesignFields';
import { TouchillBrandHead, TouchillCallout, TouchillChip, TouchillFoot, TouchillHero, TouchillSectionTitle, TouchillSignRow } from './TouchillSlip';

function RoomOpenSlip({
  room,
  tz,
  hidePrice,
  storeName,
  instance,
  layout,
}: {
  room: RoomOpenPrintRoom;
  tz: string;
  hidePrice: boolean;
  storeName: string;
  instance?: string;
  layout: PrintLayout | null;
}) {
  const showPrice = !hidePrice && room.totalAmount !== null;
  const totalClocks = room.guests.reduce((sum, g) => sum + g.sessions.reduce((s, x) => s + x.clocks, 0) + (g.pending ? g.pending.quantity : 0), 0);
  const anyOvernight = room.guests.some((g) => g.overnight);
  const notes = room.guests.filter((g) => g.note.trim()).map((g) => (room.guests.length > 1 ? `手牌 ${g.tagCode}：${g.note.trim()}` : g.note.trim()));

  const native = (
    <article data-testid={`room-open-slip-${room.spaceId}`}>
      <TouchillBrandHead pill={anyOvernight ? '康美开房 · 过夜' : '康美开房单'} />

      <TouchillHero
        leftKicker="房间号 · ROOM"
        leftMain={room.code}
        leftSub={[room.floor ? `${room.floor}F` : '', room.categoryName, `${room.guests.length} 位`].filter(Boolean).join(' · ')}
        rightKicker="开房时刻"
        rightMain={clockTextOf(room.openedAt, tz)}
        rightSub={`开单员 ${room.sellerText}`}
      />

      <TouchillSectionTitle left="客人与派钟明细" right={`共 ${room.guests.length} 位${totalClocks > 0 ? ` · ${totalClocks} 钟` : ''}`} />

      <div className="divide-y divide-dotted divide-black">
        {room.guests.map((g) => (
          <div key={g.visitId} className="py-2" data-testid={`room-open-guest-${g.tagCode}`}>
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <span className="num text-[13px] font-extrabold">
                手牌 {g.tagCode}
                {g.overnight && (
                  <TouchillChip variant="dark" className="ml-1.5 mr-0">
                    过夜
                  </TouchillChip>
                )}
                {g.vip && (
                  <TouchillChip variant="dark" className="ml-1 mr-0">
                    VIP 优先
                  </TouchillChip>
                )}
                {!g.vip && g.priorityProtected && (
                  <TouchillChip variant="outline" className="ml-1 mr-0">
                    优先保护
                  </TouchillChip>
                )}
              </span>
              <span className="truncate text-[10.5px] font-semibold">{[g.guestName, g.memberGradeLabel].filter(Boolean).join(' · ') || '在店客人'}</span>
            </div>

            {g.sessions.map((s) => (
              <div key={s.id} className="mt-1">
                <div className="flex items-baseline justify-between gap-2 text-[12px] leading-[1.35] font-bold">
                  <span className="min-w-0">
                    {s.itemName}
                    {s.tier && s.tier !== 'standard' ? `（${PRICE_TIER_LABELS[s.tier]}）` : ''}
                  </span>
                  <span className="num shrink-0">×{s.clocks}</span>
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-2 text-[10.5px]">
                  <span className="min-w-0">
                    <TouchillChip variant={s.callType === 'rotation' ? 'outline' : 'dark'}>{CALL_TYPE_LABELS[s.callType]}</TouchillChip>
                    <b>
                      技师 {s.techNo}
                      {s.techName ? ` ${s.techName}` : ''}
                    </b>
                    {s.needsTagCheck ? ' · 待核牌计时' : s.status === 'serving' ? ' · 服务中' : s.status === 'done' ? ' · 已下钟' : ' · 待上钟'}
                  </span>
                  {showPrice && s.amount !== null && <span className="num shrink-0 font-bold">{yuan(s.amount)}</span>}
                </div>
              </div>
            ))}

            {g.pending && (
              <div className="mt-1">
                <div className="flex items-baseline justify-between gap-2 text-[12px] leading-[1.35] font-bold">
                  <span className="min-w-0">
                    {g.pending.itemName}
                    {g.pending.tier && g.pending.tier !== 'standard' ? `（${PRICE_TIER_LABELS[g.pending.tier]}）` : ''}
                  </span>
                  <span className="num shrink-0">×{g.pending.quantity}</span>
                </div>
                <div className="mt-0.5 text-[10.5px]">
                  <TouchillChip variant="outline">候排待派</TouchillChip>
                  <span>钟房补排技师后上钟</span>
                </div>
              </div>
            )}

            {g.sessions.length === 0 && !g.pending && <p className="mt-0.5 text-[11px]">{g.kind === 'rest' ? '休息大厅床位休息' : g.kind === 'room' ? '只开房（暂未安排项目）' : '已登记进房'}</p>}
          </div>
        ))}
      </div>

      {showPrice && (
        <div className="mt-1 border-t border-black pt-1.5">
          <div className="flex items-baseline justify-between text-[12.5px] font-extrabold">
            <span>项目挂账参考合计</span>
            <span className="num">{yuan(room.totalAmount!)}</span>
          </div>
          <div className="mt-0.5 flex items-baseline justify-between text-[10px]">
            <span>实际结算以离店收银结账单为准</span>
            <span>{anyOvernight ? '含过夜' : '不过夜'}</span>
          </div>
        </div>
      )}

      {notes.length > 0 && (
        <TouchillCallout title="客人偏好 / 备注 · NOTE">
          {notes.map((n, i) => (
            <p key={i}>{n}</p>
          ))}
        </TouchillCallout>
      )}

      {anyOvernight && (
        <TouchillCallout title="过夜提示 · OVERNIGHT">
          <p>本房含过夜客人，请引导签署《留夜确认单》并拍照上传留档。</p>
        </TouchillCallout>
      )}

      <TouchillSignRow label="领位 / 房间核对" />
      <TouchillFoot left={room.docNo} right={stampTextOf(room.openedAt, tz)} />
    </article>
  );

  const customValues = layout ? roomOpenDesignFields(room, { storeName, tz, hidePrice, instance }) : null;
  if (customValues && canRenderCustomLayout(layout, customValues)) {
    return (
      <div data-testid={`room-open-slip-${room.spaceId}`}>
        <PaperCanvas layout={layout!} values={customValues} fallback={native} />
        <TouchillSignRow label="领位 / 房间核对" />
      </div>
    );
  }
  return native;
}

export function RoomOpenPrintPage() {
  const { spaces = '' } = useParams();
  const session = useSession();
  const { hideRoomPrice } = useLocalPrint();
  const ids = useMemo(
    () => [
      ...new Set(
        spaces
          .split(',')
          .map((s) => s.trim())
          .filter((s) => /^\d+$/.test(s)),
      ),
    ],
    [spaces],
  );
  const q = useQuery({
    queryKey: ['print', 'room-open', ids.join(',')],
    queryFn: () => api.get<RoomOpenPrintData>(`/api/print/rooms/open?spaces=${ids.join(',')}`),
    enabled: ids.length > 0,
  });
  const design = usePublishedPrintDesign('room_open', ids.length > 0);

  const canTogglePrice = q.data?.rooms.some((r) => r.totalAmount !== null) ?? false;

  return (
    <PrintFrame
      title={q.data && q.data.rooms.length === 1 ? `康美开房单 ${q.data.rooms[0]!.code}` : '康美开房单'}
      ready={!!q.data && design.loaded}
      error={ids.length === 0 ? '缺少要打印的房间编号' : q.error ? errorMessage(q.error) : null}
      actions={
        canTogglePrice ? (
          <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-line bg-card px-2.5 py-1.5 text-[12px] font-medium text-ink-2">
            <input
              type="checkbox"
              className="size-3.5 accent-[var(--color-pine)]"
              checked={hideRoomPrice}
              onChange={(e) => localPrintActions.setHideRoomPrice(e.target.checked)}
              data-testid="room-open-hide-price"
            />
            隐藏参考价
          </label>
        ) : undefined
      }
    >
      {q.data && (
        <div className="space-y-6 print:space-y-0">
          {q.data.rooms.map((room, idx) => (
            <div key={room.spaceId} className={cn(idx < q.data!.rooms.length - 1 && 'border-b-2 border-dashed border-black pb-6 print:break-after-page print:border-0 print:pb-0')}>
              <RoomOpenSlip room={room} tz={session.timezone} hidePrice={hideRoomPrice} storeName={session.store.name} instance={session.instance} layout={design.layout} />
            </div>
          ))}
        </div>
      )}
    </PrintFrame>
  );
}
