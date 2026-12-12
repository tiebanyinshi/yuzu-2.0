// 价目表切换生效以后跟着做的两件事的结果（店主 2026-12-11）：按「娱乐价格」设台位、按「房间价格」的房号写房型与房间。
// 写在切换生效按钮下面，关掉或下一次操作才消失；什么都不用做的不显示。

import type { ReactNode } from 'react';
import type { LeisureSyncResult } from '@shared/leisure';
import { compressRooms, type RoomTypeSyncResult } from '@shared/room-types';
import { Button, Notice } from '../../components/ui';

function SyncNotice({
  testId,
  warn,
  title,
  onClose,
  blocked,
  children,
}: {
  testId: string;
  warn: boolean;
  title: string;
  onClose: () => void;
  blocked: { name: string; reason: string }[];
  children?: ReactNode;
}) {
  return (
    <div className="mt-3 space-y-2" data-testid={testId}>
      <Notice
        tone={warn ? 'warning' : 'success'}
        title={title}
        action={
          <Button variant="ghost" size="sm" onClick={onClose}>
            知道了
          </Button>
        }
      >
        {children}
        {blocked.length > 0 && (
          <ul className="mt-1 space-y-0.5">
            {blocked.map((b) => (
              <li key={b.name}>
                {b.name}：{b.reason}
              </li>
            ))}
          </ul>
        )}
      </Notice>
    </div>
  );
}

/** 「娱乐价格」自动设台位：建了哪几台、哪几种没建成与原因 */
export function LeisureSyncNotice({ r, onClose }: { r: LeisureSyncResult; onClose: () => void }) {
  const done = r.created.length > 0 || r.types.length > 0;
  if (!done && !r.blocked.length && !r.skippedAll) return null;
  if (r.skippedAll) return <SyncNotice testId="price-catalog-leisure" warn title={r.skippedAll} onClose={onClose} blocked={[]} />;
  return (
    <SyncNotice
      testId="price-catalog-leisure"
      warn={r.blocked.length > 0}
      title={done ? `休闲娱乐的台位跟着「娱乐价格」设好了${r.created.length ? `：新建 ${r.created.length} 台` : ''}` : '「娱乐价格」里有几种没设成台位'}
      onClose={onClose}
      blocked={r.blocked}
    >
      {r.types.length > 0 && <p>设成台位、计费跟着价目表：{r.types.join('、')}</p>}
      {r.created.length > 0 && <p className="num">新建的台位：{r.created.join('、')}（房态「休闲娱乐 → 台位」里开台；楼层、显示名在空间台账「房态房型 → 台位」里改）</p>}
    </SyncNotice>
  );
}

/** 餐饮包房建成桌台的那一步有没有写东西（已有不改的不算） */
const diningChanged = (d: RoomTypeSyncResult['dining']) => !!d && d.zones.length + d.types.length + d.created.length + d.removed.length > 0;

/** 房型与房间、休息大厅分区、客房、餐饮包房有没有变（变了的话房态、空间台账跟着刷新） */
export function roomSyncChanged(r: RoomTypeSyncResult): boolean {
  const base = r.createdTypes.length + r.reactivatedTypes.length + r.groupedTypes.length + r.createdRooms.length + r.movedRooms.length + r.removedRooms.length;
  const hall = r.hallZones ? r.hallZones.created.length + r.hallZones.beds : 0;
  const hotel = r.hotel ? r.hotel.created.length + r.hotel.updated.length + r.hotel.removed.length + r.hotel.types.length : 0;
  return base + hall + hotel > 0 || diningChanged(r.dining);
}

/** 「房间价格」的房号写房型与房间：新建了哪些房型、房间，改归了哪些，哪些房型没写成与原因；休息大厅按排分区、客房按表建（店主 2026-12-12） */
export function RoomSyncNotice({ r, onClose }: { r: RoomTypeSyncResult; onClose: () => void }) {
  const hall = r.hallZones;
  const hotel = r.hotel;
  const hotelChanged = !!hotel && hotel.created.length + hotel.updated.length + hotel.removed.length + hotel.types.length > 0;
  const hallChanged = !!hall && hall.created.length + hall.beds > 0;
  const dining = r.dining;
  const changed = roomSyncChanged(r);
  if (!changed && !r.blocked.length && !dining) return null;
  const parts = [
    r.createdTypes.length ? `新建 ${r.createdTypes.length} 个房型` : '',
    r.reactivatedTypes.length ? `重新启用 ${r.reactivatedTypes.length} 个房型` : '',
    r.createdRooms.length ? `新建 ${r.createdRooms.length} 间房` : '',
    r.movedRooms.length ? `${r.movedRooms.length} 间改归房型` : '',
    r.removedRooms.length ? `停用 ${r.removedRooms.length} 间` : '',
    hallChanged ? `休息大厅 ${hall.beds} 张床位按排分区` : '',
    hotelChanged ? `客房 ${hotel.created.length + hotel.updated.length} 间按表建好${hotel.removed.length ? `、停用 ${hotel.removed.length} 间` : ''}` : '',
    dining?.created.length ? `餐饮包房 ${dining.created.length} 间建成桌台` : '',
  ].filter(Boolean);
  return (
    <SyncNotice
      testId="price-catalog-rooms"
      warn={r.blocked.length > 0}
      title={changed ? `房型与房间跟着「房间价格」的房号建好了：${parts.join('、')}` : r.blocked.length ? '「房间价格」里有几个房型没按房号建' : '「房间价格」的餐饮包房都已经在餐饮的桌台上'}
      onClose={onClose}
      blocked={r.blocked}
    >
      {r.createdTypes.length > 0 && <p>新建的房型：{r.createdTypes.join('、')}</p>}
      {r.reactivatedTypes.length > 0 && <p>重新启用的房型：{r.reactivatedTypes.join('、')}</p>}
      {r.groupedTypes.length > 0 && <p>归到大类（房态里同一个页签）：{r.groupedTypes.join('、')}</p>}
      {r.createdRooms.length > 0 && <p className="num">新建的房间：{compressRooms(r.createdRooms)}</p>}
      {r.movedRooms.length > 0 && <p className="num">改归房型（或重新启用）的房间：{compressRooms(r.movedRooms)}</p>}
      {r.removedRooms.length > 0 && <p className="num">表里没有、已停用的房间（以新表为准）：{compressRooms(r.removedRooms)}</p>}
      {changed && <p>{r.removedRooms.length ? '表里没写的房型大类不动' : '表里没写的房型、房间不动'}；楼层、显示名、几人间在空间台账「房态房型」里改。</p>}
      {r.noRooms.length > 0 && <p>备注里没写房号、没建房间的：{r.noRooms.join('、')}</p>}
      {hallChanged && (
        <p>
          休息大厅按表里的排分区：{hall.created.length ? `新建分区 ${hall.created.join('、')}，` : ''}放进分区 {hall.beds} 张床位（房态「休息大厅」页签按分区筛；分区在「房态规则 →
          休息大厅分区与床位」里改）
        </p>
      )}
      {hotelChanged && (
        <>
          {hotel.types.length > 0 && <p>客房房型：{hotel.types.join('、')}</p>}
          {hotel.created.length > 0 && <p className="num">新建的客房房间：{compressRooms(hotel.created)}</p>}
          {hotel.updated.length > 0 && <p className="num">挂上空间、改房型或重新启用的客房房间：{compressRooms(hotel.updated)}</p>}
          {hotel.removed.length > 0 && <p className="num">表里没有、已停用的客房（以新表为准）：{compressRooms(hotel.removed)}</p>}
          <p>房态「客房」页签与后台「客房 → 房间」跟着表走；钟点房价在「客房 → 房型」里另设。</p>
        </>
      )}
      {dining && (
        <div data-testid="price-catalog-dining">
          <p>餐饮包房放在餐饮的「桌台」页（店主 2026-12-12），不在房态页：</p>
          {dining.zones.length > 0 && <p>新加的分区：{dining.zones.join('、')}</p>}
          {dining.types.length > 0 && <p>新建的包房房型：{dining.types.join('、')}</p>}
          {dining.created.length > 0 && <p className="num">新建的包房桌台：{compressRooms(dining.created)}</p>}
          {dining.kept.length > 0 && <p className="num">已有、没改的桌台：{compressRooms(dining.kept)}</p>}
          {dining.removed.length > 0 && <p className="num">房态页上停用的同号房间（以新表为准）：{compressRooms(dining.removed)}</p>}
          <p>位价（几元一位）是包房的套餐，在菜单里建；低消、中消在「餐饮设置 → 包房房型」里改，座位、分区在「餐饮设置 → 桌台」里改；超时费、次日退房桌台上不记。</p>
        </div>
      )}
    </SyncNotice>
  );
}
