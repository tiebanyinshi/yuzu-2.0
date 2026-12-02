// 房态中心房型的「房间」（8.3.11，店主 2026-12-02：单个房间也要能自定义名字）：列出这个房型管的业态在空间台账里在用的房间，
// 每间改显示名（房态中心卡片上编码下面那行、登记与排钟时写的「编码 显示名」）。编码不在这里改（编码是房号，单据里记着）。
// 走空间台账同一个修改接口（带着看到的版本号，刚被别人改过的拒绝）；其余字段原样带回，只改显示名。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { RoomCategory } from '@shared/room-center';
import { MAX_DISPLAY_NAME, type Space, type SpaceLedger } from '@shared/spaces';
import { api, errorMessage } from '../../lib/api';
import { Dialog } from '../../components/Overlay';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Button, Input, Skeleton } from '../../components/ui';
import { useInvalidateSpaces, useSpaceLedger } from '../spaces/queries';

export function RoomNamesDialog({ category, onClose }: { category: RoomCategory; onClose: () => void }) {
  const ledger = useSpaceLedger();
  const rooms = (ledger.data?.spaces ?? []).filter((s) => s.active && category.businessTypes.includes(s.businessType)).sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-xl"
      title={`房间 · ${category.name}`}
      description="改单个房间的名字（房态中心卡片上编码下面那行）。编码是房号，不在这里改；要停用到空间台账里。"
      footer={
        <Button variant="secondary" size="lg" onClick={onClose}>
          关闭
        </Button>
      }
    >
      {ledger.isPending ? (
        <Skeleton className="h-48" />
      ) : ledger.isError && !ledger.data ? (
        <LoadFailed title="空间台账没取回来" onRetry={() => void ledger.refetch()} retrying={ledger.isFetching} />
      ) : rooms.length === 0 ? (
        <EmptyState title="这个房型还没有房间" description="先点「批量建房间」建几间。" />
      ) : (
        <ul className="max-h-[60dvh] divide-y divide-line/70 overflow-y-auto rounded-lg border border-line" data-testid="room-names">
          {rooms.map((s) => (
            <RoomNameRow key={s.id} space={s} />
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function RoomNameRow({ space }: { space: Space }) {
  const qc = useQueryClient();
  const toast = useToast();
  const invalidate = useInvalidateSpaces();
  const [name, setName] = useState(space.displayName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = name.trim();
  const changed = next !== space.displayName;
  const save = async () => {
    if (!next || !changed) return;
    setBusy(true);
    setError(null);
    try {
      const ledger = await api.put<SpaceLedger>(`/api/admin/spaces/${space.id}`, {
        floorId: space.floorId,
        zoneId: space.zoneId,
        businessType: space.businessType,
        capacity: space.capacity,
        areaCentiM2: space.areaCentiM2,
        displayName: next,
        nameEn: space.nameEn,
        sellable: space.sellable,
        sourceLabel: space.sourceLabel,
        note: space.note,
        active: space.active,
        version: space.version,
      });
      await invalidate(ledger);
      await qc.invalidateQueries({ queryKey: ['admin', 'room-categories'] });
      await qc.invalidateQueries({ queryKey: ['room-center'] });
      toast({ tone: 'success', title: `房间 ${space.code} 改名为「${next}」` });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2" data-testid={`room-name-${space.code}`}>
      <span className="num w-16 shrink-0 text-[15px] font-bold text-ink">{space.code}</span>
      <Input
        aria-label={`房间 ${space.code} 的名字`}
        value={name}
        maxLength={MAX_DISPLAY_NAME}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save();
        }}
        className="min-w-0 flex-1 basis-40"
        data-testid={`room-name-input-${space.code}`}
      />
      <Button variant={changed ? 'primary' : 'secondary'} className="h-11" disabled={!next || !changed} loading={busy} onClick={() => void save()} data-testid={`room-name-save-${space.code}`}>
        保存
      </Button>
      {error && <span className="basis-full text-[13px] text-clay">{error}</span>}
    </li>
  );
}
