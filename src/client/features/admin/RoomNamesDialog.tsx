// 房态中心房型的「房间」（8.3.11，店主 2026-12-02：单个房间也要能自定义名字）：列出这个房型在房态页上管的房间（2026-12-10 起含按房号直接指定的），
// 每间改显示名（房态中心卡片上编码下面那行、登记与排钟时写的「编码 显示名」）。编码不在这里改（编码是房号，单据里记着）。
// 走空间台账同一个修改接口（带着开始改时看到的版本号，刚被别人改过的拒绝）；其余字段原样带回，只改显示名。
// 开始改的那一刻把名字与版本号一起记下（Codex 审查 b3f06a9）：窗口切回来会重取台账，版本号跟着变，
// 要是用新版本号交旧草稿，会悄悄盖掉别人刚改的名字。被别人改过时提示、点「用最新的」再改。
// 店主 2026-12-11「卡片这里人数为什么设置不成功」：房卡标题行的「N 人间」照空间台账里这间的容量写，没填的写「未设人数」。
// 这里每间写着现在几人间，勾几间（或「全选」「只选未设人数的」）一次设成 N 人间（批量设人数，带着每间的版本号，
// 有一间刚被别人改过整批拒绝；docs/CRM_ROOM_FLOW.md 第 31 节）。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { RoomCategory } from '@shared/room-center';
import { MAX_CAPACITY, MAX_DISPLAY_NAME, type Space, type SpaceBulkCapacityResult, type SpaceLedger } from '@shared/spaces';
import { api, errorMessage } from '../../lib/api';
import { Dialog } from '../../components/Overlay';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { QtyInput } from '../../components/QtyInput';
import { Button, Input, Notice, Skeleton } from '../../components/ui';
import { cn } from '../../lib/utils';
import { useInvalidateSpaces, useSpaceLedger } from '../spaces/queries';

/** spaceIds：这个房型在房态页上管的房间（后台房型接口按「按房号直接指定优先、其次按业态」算好的，店主 2026-12-10 细分房型） */
export function RoomNamesDialog({ category, spaceIds, onClose }: { category: Pick<RoomCategory, 'name'>; spaceIds: number[]; onClose: () => void }) {
  const ledger = useSpaceLedger();
  const mine = new Set(spaceIds);
  const rooms = (ledger.data?.spaces ?? []).filter((s) => s.active && mine.has(s.id)).sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  const toggle = (id: number) =>
    setPicked((m) => {
      const next = new Set(m);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-xl"
      title={`房间 · ${category.name}`}
      description="改单个房间的名字（房态中心卡片上编码下面那行），勾几间一次设成几人间（卡片上房号右边的「N 人间」）。编码是房号，不在这里改；要停用到空间台账里。"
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
        <div className="space-y-3">
          <CapacityBar rooms={rooms} picked={picked} setPicked={setPicked} />
          <ul className="max-h-[52dvh] divide-y divide-line/70 overflow-y-auto rounded-lg border border-line" data-testid="room-names">
            {rooms.map((s) => (
              <RoomNameRow key={s.id} space={s} picked={picked.has(s.id)} onPick={() => toggle(s.id)} />
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}

/** 批量设几人间：选了哪几间、设成几人（带每间的版本号，有一间刚被改过整批拒绝、重取台账） */
function CapacityBar({ rooms, picked, setPicked }: { rooms: Space[]; picked: Set<number>; setPicked: (s: Set<number>) => void }) {
  const toast = useToast();
  const invalidate = useInvalidateSpaces();
  const [capacity, setCapacity] = useState(2);
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = rooms.filter((s) => picked.has(s.id));
  const unset = rooms.filter((s) => !s.capacity);
  const all = chosen.length === rooms.length;
  const save = async () => {
    if (chosen.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<SpaceBulkCapacityResult>('/api/admin/spaces/bulk-capacity', { spaces: chosen.map((s) => ({ id: s.id, version: s.version })), capacity });
      await invalidate(r.ledger);
      setPicked(new Set());
      toast({ tone: 'success', title: r.changed ? `${r.changed} 间设成 ${capacity} 人间` : `这 ${chosen.length} 间已经是 ${capacity} 人间` });
    } catch (e) {
      setError(errorMessage(e));
      // 被拒（多半是刚被别人改过）或没收到结果：重取台账，看清每间现在几人间再设（设成几人间重设一次也一样）
      void invalidate();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded-lg bg-paper-2 px-3 py-2.5" data-testid="room-capacity-bar">
      <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
        <span className="mr-1 font-semibold text-ink-2" data-testid="room-capacity-picked">
          已选 <span className="num">{chosen.length}</span> 间
        </span>
        <Button size="sm" variant={all ? 'secondary' : 'ghost'} aria-pressed={all} onClick={() => setPicked(new Set(all ? [] : rooms.map((s) => s.id)))} data-testid="room-capacity-all">
          全选
        </Button>
        {unset.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setPicked(new Set(unset.map((s) => s.id)))} data-testid="room-capacity-unset">
            只选未设人数的（{unset.length}）
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-ink-2">设成</span>
        <QtyInput
          value={capacity}
          max={MAX_CAPACITY}
          onChange={setCapacity}
          onHint={setHint}
          label="几人间"
          className="h-10 w-20 rounded-md border border-line-strong bg-card text-[15px]"
          testId="room-capacity-input"
        />
        <span className="text-[13px] text-ink-2">人间</span>
        <Button variant="primary" disabled={chosen.length === 0} loading={busy} onClick={() => void save()} data-testid="room-capacity-save">
          设好{chosen.length ? `（${chosen.length} 间）` : ''}
        </Button>
      </div>
      {hint && (
        <p className="text-[13px] text-clay" role="status">
          {hint}
        </p>
      )}
      {error && <Notice tone="error" title={error} data-testid="room-capacity-error" />}
    </div>
  );
}

function RoomNameRow({ space, picked, onPick }: { space: Space; picked: boolean; onPick: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const invalidate = useInvalidateSpaces();
  /** 正在改的草稿：开始改时看到的名字与版本号；没在改为 null（显示台账里最新的名字） */
  const [draft, setDraft] = useState<{ name: string; baseName: string; version: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = draft?.name ?? space.displayName;
  const next = name.trim();
  const changed = draft !== null && next !== draft.baseName;
  const stale = draft !== null && draft.version !== space.version;
  const save = async () => {
    if (!draft || !next || !changed) return;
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
        version: draft.version,
      });
      await invalidate(ledger);
      await qc.invalidateQueries({ queryKey: ['admin', 'room-categories'] });
      await qc.invalidateQueries({ queryKey: ['room-center'] });
      setDraft(null);
      toast({ tone: 'success', title: `房间 ${space.code} 改名为「${next}」` });
    } catch (e) {
      setError(errorMessage(e));
      // 被拒（多半是别人刚改过）：重取台账，下面就会提示最新的名字、可以点「用最新的」
      void invalidate();
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2', picked && 'bg-pine-soft')} data-testid={`room-name-${space.code}`}>
      <input type="checkbox" className="size-4 shrink-0 accent-pine" checked={picked} onChange={onPick} aria-label={`选中房间 ${space.code}`} data-testid={`room-pick-${space.code}`} />
      <span className="flex w-20 shrink-0 flex-col leading-tight">
        <span className="num text-[15px] font-bold text-ink">{space.code}</span>
        <span className={cn('text-[12px]', space.capacity ? 'text-ink-2' : 'text-ink-3')} data-testid={`room-capacity-${space.code}`}>
          {space.capacity ? `${space.capacity} 人间` : '未设人数'}
        </span>
      </span>
      <Input
        aria-label={`房间 ${space.code} 的名字`}
        value={name}
        maxLength={MAX_DISPLAY_NAME}
        // 保存期间不让改（Codex 审查 582c463）：否则保存成功清草稿时会把这期间新输入的名字一起清掉
        disabled={busy}
        onChange={(e) => {
          const v = e.target.value;
          setDraft((d) => (d ? { ...d, name: v } : { name: v, baseName: space.displayName, version: space.version }));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save();
        }}
        className="min-w-0 flex-1 basis-40"
        data-testid={`room-name-input-${space.code}`}
      />
      <Button variant={changed ? 'primary' : 'secondary'} className="h-11" disabled={!next || !changed} loading={busy} onClick={() => void save()} data-testid={`room-name-save-${space.code}`}>
        保存
      </Button>
      {stale && (
        <span className="flex basis-full flex-wrap items-center gap-2 text-[13px] text-clay" data-testid={`room-name-stale-${space.code}`}>
          这间刚被别人改成「{space.displayName}」，保存会被拒绝
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setDraft(null);
              setError(null);
            }}
          >
            用最新的
          </Button>
        </span>
      )}
      {error && <span className="basis-full text-[13px] text-clay">{error}</span>}
    </li>
  );
}
