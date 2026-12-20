// 包房 / 派对房开房单（80mm 汤崎极简高定风）：
// 覆盖轰趴房 / 派对房 / 娱乐室「开单即占用」（usages），以及按小时 / 只卖套餐的足浴包房「只开房」（openRoomOnly）。

import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import type { RoomUsagePrintData } from '@shared/room-print';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PrintFrame, stamp } from './PrintFrame';
import { TouchillBrandHead, TouchillCallout, TouchillFoot, TouchillHero, TouchillMetaList, TouchillSectionTitle, TouchillSignRow, slipTimeOnly } from './TouchillSlip';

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
  const d = q.data;

  return (
    <PrintFrame title={d ? `包房开房单 ${d.roomCode}` : '包房开房单'} ready={!!d} error={!valid ? '房间编号不正确' : q.error ? errorMessage(q.error) : null}>
      {d && (
        <article data-testid="room-usage-slip">
          <TouchillBrandHead pill={d.mode === 'usage' ? '包房开房单' : '只开房单'} />
          <TouchillHero
            leftKicker="包房 / 派对房 · ROOM"
            leftMain={d.roomCode}
            leftSub={[d.floor ? `${d.floor}F` : '', d.categoryName, `${d.guestsCount} 人`].filter(Boolean).join(' · ')}
            rightKicker="主账手牌"
            rightMain={d.tagCode}
            rightSub={[d.guestName, d.memberGradeLabel].filter(Boolean).join(' · ') || '在店客人'}
          />

          <TouchillMetaList
            rows={[
              {
                left: (
                  <>
                    开房时刻：<b>{slipTimeOnly(d.openedAt, session.timezone)}</b>
                  </>
                ),
                right: d.feeLabel ? (
                  <>
                    标准：<b>{d.feeLabel}</b>
                  </>
                ) : (
                  <>
                    状态：<b>{d.statusText}</b>
                  </>
                ),
              },
              {
                left: (
                  <>
                    计费方案：<b>{d.pricingLabel}</b>
                  </>
                ),
              },
              ...(d.plannedEnd
                ? [
                    {
                      left: (
                        <>
                          预计截止：<b>{stamp(d.plannedEnd, session.timezone)}</b>
                        </>
                      ),
                    },
                  ]
                : []),
            ]}
          />

          <TouchillSectionTitle left="房内信息与计费说明" right={d.statusText} />
          <div className="space-y-1 text-[11px]">
            <div className="flex items-baseline justify-between gap-2">
              <span className="shrink-0">同房手牌</span>
              <span className="num text-right font-bold">{d.coTags.join('、')}</span>
            </div>
            {d.overtimeHint && (
              <div className="flex items-baseline justify-between gap-2 text-[10.5px]">
                <span className="shrink-0">计费说明</span>
                <span className="text-right">{d.overtimeHint}</span>
              </div>
            )}
            <div className="flex items-baseline justify-between gap-2 text-[10.5px]">
              <span className="shrink-0">开单经办</span>
              <span className="text-right">{d.operatorName}</span>
            </div>
          </div>

          {d.note.trim() && (
            <TouchillCallout title="开房备注 · NOTE">
              <p>{d.note.trim()}</p>
            </TouchillCallout>
          )}

          <TouchillSignRow label="客人开房确认" />
          <TouchillFoot left={d.docNo} right={stamp(d.openedAt, session.timezone)} />
        </article>
      )}
    </PrintFrame>
  );
}
