// 棋牌 / 包房 / 派对房开房单（80mm 汤崎极简高定风）：
// 覆盖棋牌房 / 轰趴房 / 派对房 / 娱乐室「开单即占用」（usages），以及按小时 / 只卖套餐包房「只开房」（openRoomOnly）。

import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { clockTextOf, stampTextOf } from '@shared/business-date';
import type { RoomUsagePrintData } from '@shared/room-print';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PaperCanvas } from '../print-design/PaperCanvas';
import { PrintFrame } from './PrintFrame';
import { canRenderCustomLayout, roomUsageDesignFields, usePublishedPrintDesign } from './printDesignFields';
import { pair, TouchillBrandHead, TouchillCallout, TouchillFoot, TouchillHero, TouchillMetaList, TouchillSignRow } from './TouchillSlip';

export function RoomUsagePrintPage() {
  const { id } = useParams();
  const session = useSession();
  const spaceId = Number(id);
  const valid = Number.isInteger(spaceId) && spaceId > 0;
  const q = useQuery({
    queryKey: ['print', 'room-usage', spaceId],
    queryFn: () => api.get<RoomUsagePrintData>(`/api/print/rooms/usage/${spaceId}`),
    enabled: valid,
  });
  const design = usePublishedPrintDesign('room_usage', valid);
  const d = q.data;
  const roomTypeLabel = d ? d.categoryName.trim() || d.businessType.trim() || '包房' : '包房';

  const native = d && (
    <article data-testid="room-usage-slip">
      <TouchillBrandHead pill={d.mode === 'usage' ? `${roomTypeLabel}开房单` : `${roomTypeLabel} · 只开房`} />
      <TouchillHero
        leftKicker={`${roomTypeLabel} · ROOM`}
        leftMain={d.roomCode}
        leftSub={[d.floor ? `${d.floor}F` : '', roomTypeLabel, `${d.guestsCount} 人`].filter(Boolean).join(' · ')}
        rightKicker="主账手牌"
        rightMain={d.tagCode}
        rightSub={[d.guestName, d.memberGradeLabel].filter(Boolean).join(' · ') || '在店客人'}
      />

      <TouchillMetaList
        rows={[
          {
            left: pair('开房时刻：', clockTextOf(d.openedAt, session.timezone)),
            right: d.feeLabel ? pair('标准：', d.feeLabel) : undefined,
          },
          ...(d.plannedEnd
            ? [
                {
                  left: pair('预计截止：', stampTextOf(d.plannedEnd, session.timezone)),
                },
              ]
            : []),
          {
            left: pair('开单经办：', d.operatorName),
          },
        ]}
      />

      {d.note.trim() && (
        <TouchillCallout title="开房备注 · NOTE">
          <p>{d.note.trim()}</p>
        </TouchillCallout>
      )}

      <TouchillSignRow label="客人开房确认" />
      <TouchillFoot left={d.docNo} right={stampTextOf(d.openedAt, session.timezone)} />
    </article>
  );

  const customValues = d ? roomUsageDesignFields(d, { storeName: session.store.name, tz: session.timezone, instance: session.instance }) : null;
  const useCustom = !!(d && customValues && canRenderCustomLayout(design.layout, customValues));

  return (
    <PrintFrame title={d ? `${roomTypeLabel}开房单 ${d.roomCode}` : '开房单'} ready={!!d && design.loaded} error={!valid ? '房间编号不正确' : q.error ? errorMessage(q.error) : null}>
      {d &&
        (useCustom ? (
          <div data-testid="room-usage-slip">
            <PaperCanvas layout={design.layout!} values={customValues!} fallback={native} />
            <TouchillSignRow label="客人开房确认" />
          </div>
        ) : (
          native
        ))}
    </PrintFrame>
  );
}
