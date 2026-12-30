// 80mm 留夜确认单（系统直打签字联，汤崎极简高定风）：
// 开房勾选「过夜」时一键直打，自动带出房号、手牌、项目与过夜须知；客人签字后可直接在房间详情拍照上传留档。

import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { clockTextOf, stampTextOf } from '@shared/business-date';
import type { RoomOvernightPrintData } from '@shared/room-print';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PaperCanvas } from '../print-design/PaperCanvas';
import { PrintFrame } from './PrintFrame';
import { canRenderCustomLayout, roomOvernightDesignFields, usePublishedPrintDesign } from './printDesignFields';
import { pair, TouchillBrandHead, TouchillCallout, TouchillFoot, TouchillHero, TouchillMetaList, TouchillSignRow, TouchillStripeBanner } from './TouchillSlip';

export function RoomOvernightPrintPage() {
  const { spaceId: rawSpace, visitId: rawVisit } = useParams();
  const session = useSession();
  const spaceId = Number(rawSpace);
  const visitId = Number(rawVisit);
  const valid = Number.isInteger(spaceId) && spaceId > 0 && Number.isInteger(visitId) && visitId > 0;
  const q = useQuery({
    queryKey: ['print', 'room-overnight', spaceId, visitId],
    queryFn: () => api.get<RoomOvernightPrintData>(`/api/print/rooms/overnight/${spaceId}/${visitId}`),
    enabled: valid,
  });
  const design = usePublishedPrintDesign('room_overnight', valid);
  const d = q.data;

  const native = d && (
    <article data-testid="room-overnight-slip">
      <TouchillStripeBanner left="过夜确认联 · 签字后请拍照上传" right="OVERNIGHT" />
      <TouchillBrandHead pill="留夜确认单" />
      <TouchillHero
        leftKicker="过夜房间 · ROOM"
        leftMain={d.roomCode}
        leftSub={[d.floor ? `${d.floor}F` : '', d.categoryName].filter(Boolean).join(' · ')}
        rightKicker="手牌号"
        rightMain={d.tagCode}
        rightSub={[d.guestName, d.memberGradeLabel].filter(Boolean).join(' · ') || '在店客人'}
      />

      <TouchillMetaList
        rows={[
          {
            left: pair('登记日期：', d.businessDate, 'num'),
            right: pair('开房：', clockTextOf(d.openedAt, session.timezone), 'num'),
          },
          {
            left: pair('已开项目：', d.itemSummary),
            right: pair('开单员：', d.sellerText),
          },
        ]}
      />

      <TouchillCallout title="过夜须知 · TERMS">
        <p>1. 请出示本人有效身份证件配合办理过夜核验；</p>
        <p>2. 贵重物品请寄存前台保险箱，离房请随身携带；</p>
        <p>3. 离房结账请交还手牌，如需协助联系楼层管家。</p>
      </TouchillCallout>

      <TouchillSignRow label="客人本人签字" />
      <TouchillSignRow label="联系手机" />

      <TouchillFoot left={d.docNo} right={stampTextOf(d.openedAt, session.timezone)} />
    </article>
  );

  const customValues = d ? roomOvernightDesignFields(d, { storeName: session.store.name, tz: session.timezone, instance: session.instance }) : null;
  const useCustom = !!(d && customValues && canRenderCustomLayout(design.layout, customValues));

  return (
    <PrintFrame title={d ? `留夜确认单 ${d.roomCode} ${d.tagCode}` : '留夜确认单'} ready={!!d && design.loaded} error={!valid ? '房间或客人编号不正确' : q.error ? errorMessage(q.error) : null}>
      {d &&
        (useCustom ? (
          <div data-testid="room-overnight-slip">
            <PaperCanvas layout={design.layout!} values={customValues!} fallback={native} />
            <TouchillSignRow label="客人本人签字" />
            <TouchillSignRow label="联系手机" />
          </div>
        ) : (
          native
        ))}
    </PrintFrame>
  );
}
