/**
 * 记录查询（/crm/room-records，房态优化需求 9，docs/CRM_ROOM_FLOW.md 第 36、48 节）：排房、下单、提醒、清扫四种记录的全店查询与导出。
 * 店主 2026-12-13 起平时从房态页页头的「记录查询」打开（同一份内容装在弹窗里，RoomRecordsPanel.tsx）；这一页的地址照旧能用，
 * 留给收藏了地址、要单开一页慢慢查的。与房态页同一组岗位能看（服务端核对）。
 */
import { PageHeader } from '../../components/AppShell';
import { RoomRecordsAll } from './RoomRecordsPanel';

export function RoomRecordsPage() {
  return (
    <div className="space-y-4">
      <PageHeader title="记录查询" />
      <RoomRecordsAll />
    </div>
  );
}
