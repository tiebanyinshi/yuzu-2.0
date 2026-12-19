// 「房间 → 房型与房价」上面的台账一栏（店主 2026-12-11，docs/CRM_ROOM_FLOW.md 第 24 节）：
// 只展示在用的空间、区域、楼层总数（店主 2026-12-19：停用的房间与房型不再显示，需要时新建）。

import type { SpaceLedger } from '@shared/spaces';
import { Notice } from '../../components/ui';

export function SpaceLedgerBar({ ledger }: { ledger: SpaceLedger; onOpen?: (spaceId: number) => void }) {
  const c = ledger.counts;
  return (
    <div className="space-y-3" data-testid="spaces-summary">
      <p className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-[13px] text-ink-2">
        <span>
          <span className="num text-[15px] font-bold text-ink">{c.active}</span> 个在用的空间
        </span>
        <span>
          区域 {ledger.zones.filter((z) => z.active).length} 个 · 楼层 {ledger.floors.filter((f) => f.active).length} 个
        </span>
        {c.roomSpaces > 0 && (
          <span>
            客房 {c.roomSpaces} 间 · 已挂接客房房间 {c.roomSpacesLinked} 间
          </span>
        )}
      </p>
      {c.spaces === 0 && (
        <Notice tone="info" title="台账还是空的">
          在价格表点「导入房间列表」导入《房间列表》，或点上面「新建空间」逐个建。
        </Notice>
      )}
    </div>
  );
}
