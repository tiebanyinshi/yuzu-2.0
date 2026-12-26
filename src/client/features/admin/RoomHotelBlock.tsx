// 房型树上客房这一类的房型（店主 2026-12-15 第 2 批 2e，FJ23、FJ28，docs/ROOM_BILLING_1215.md 第 10 节）：
//   · 「选客房房型」：这个房型挂哪个客房房型（「房间 → 客房」里建的，带每晚房价）。「新房费计价」打开以前客房照旧按它收。
//   · 「客房房间」：归在这个房型的客房房间；勾几间「移到」别的客房房型（客房房型跟着改），挂的客房房型跟这里选的不一样的标「对不上」、点「对上」改过来；
//     「客房」业态还没有客房房间的空间列出来、点一下建房间（建好就能入住）。有人住的、客房房型要改的整批不改（服务端拒绝、写明哪几间）。
// 两处都带房型清单回来（树跟着变）；归房型不带操作编号：原样再点一次结果一样（已经归好的不再改、已经有房间的不再建）。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { RoomCategoriesAdmin, RoomCategory } from '@shared/room-center';
import { hotelLinkText, hotelTypePriceText, type HotelRoomRow } from '@shared/room-hotel-link';
import { api, errorMessage, isRejected } from '../../lib/api';
import { Dialog } from '../../components/Overlay';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, Notice, Select } from '../../components/ui';
import { DialogActions, optionList } from './formParts';
import { useSaving, useTaggedSaving } from './useSaving';

/** 房型详情里「客房房型」那一格 */
export function HotelLinkText({ d, category }: { d: RoomCategoriesAdmin; category: RoomCategory }) {
  const { text, missing } = hotelLinkText(category, d.hotel.types);
  return (
    <span className={missing ? 'font-semibold text-clay' : undefined} data-testid={`room-category-hotel-type-${category.name}`}>
      {text}
    </span>
  );
}

/** 选客房房型 */
export function HotelTypeDialog({ d, category, onClose, onSaved }: { d: RoomCategoriesAdmin; category: RoomCategory; onClose: () => void; onSaved: (d: RoomCategoriesAdmin) => void }) {
  const toast = useToast();
  const [typeId, setTypeId] = useState<number | null>(category.hotelRoomTypeId);
  const { busy, error, run } = useSaving((e) => (isRejected(e) ? errorMessage(e) : `结果待确认：${errorMessage(e)}。关掉看一眼房型详情里的客房房型，没改上再选一次`));
  // 别的在用房型已经选了的：点不了，写明给了谁
  const takenBy = new Map(d.categories.filter((c) => c.active && c.id !== category.id && c.hotelRoomTypeId !== null).map((c) => [c.hotelRoomTypeId!, c.name] as const));
  const choices = d.hotel.types.filter((t) => t.active || t.id === category.hotelRoomTypeId);
  const save = () =>
    run(async () => {
      onSaved(await api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/${category.id}/hotel-room-type`, { roomTypeId: typeId, version: category.version }));
      toast({ tone: 'success', title: `「${category.name}」的客房房型已保存` });
      onClose();
    });
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`客房房型 · ${category.name}`}
      description="这个房型下的客房按选的客房房型入住、收房费（门店打开「新房费计价」以前）；在这个房型下建的客房自动挂它。一个客房房型只给一个房型。"
      footer={<DialogActions busy={busy} onCancel={onClose} onConfirm={save} size="lg" disabled={typeId === category.hotelRoomTypeId} testId="hotel-type-save" />}
    >
      <div className="space-y-3">
        {choices.length === 0 ? (
          <Notice tone="warning">还没有客房房型：先到「房间 → 客房」建一个（名称、全天房或钟点房、价格）。</Notice>
        ) : (
          <Field label="客房房型" htmlFor="hotel-type-select" hint="房价在「房间 → 客房」里改；挂好以后房间对不上的在房型详情里列出来">
            <Select id="hotel-type-select" value={typeId ?? ''} onChange={(e) => setTypeId(e.target.value === '' ? null : Number(e.target.value))} data-testid="hotel-type-select">
              <option value="">不选</option>
              {choices.map((t) => (
                <option key={t.id} value={t.id} disabled={takenBy.has(t.id)}>
                  {t.name}（{hotelTypePriceText(t)}）{t.active ? '' : '（已停用）'}
                  {takenBy.has(t.id) ? ` · 已给「${takenBy.get(t.id)}」` : ''}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Dialog>
  );
}

/** 房型详情下面的「客房房间」 */
export function HotelRoomsBlock({ d, category, onSaved }: { d: RoomCategoriesAdmin; category: RoomCategory; onSaved: (d: RoomCategoriesAdmin) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [target, setTarget] = useState<number | null>(null);
  const { busy, error, run } = useTaggedSaving<string>((e) => {
    // 超时、断网：可能已经改好了。原样再点一次结果一样（已经归好的不再改、已经有房间的不再建）
    return isRejected(e) ? errorMessage(e) : `结果待确认：${errorMessage(e)}。刷新看一眼，没改上再点一次（重点不会多建）`;
  });
  const rooms = d.hotel.rooms.filter((r) => r.categoryId === category.id);
  const bare = d.hotel.bare.filter((b) => b.categoryId === category.id);
  const mismatched = rooms.filter((r) => r.mismatch);
  const linked = category.hotelRoomTypeId !== null;
  // 能移去的：别的在用、选了客房房型的客房房型
  const targets = d.categories.filter((c) => c.active && c.source === 'hotel' && c.id !== category.id && c.hotelRoomTypeId !== null);
  const toggle = (id: number) => setPicked((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));
  const place = (key: string, to: RoomCategory, body: { roomIds?: number[]; spaceIds?: number[] }, ok: string) =>
    run(key, async () => {
      onSaved(await api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/${to.id}/hotel-rooms`, body));
      // 「房间 → 客房」的房间清单与客房房态跟着变
      void qc.invalidateQueries({ queryKey: ['rooms'] });
      toast({ tone: 'success', title: ok });
      setPicked(new Set());
    });
  const chosen = rooms.filter((r) => picked.has(r.roomId));
  const columns: DataColumn<HotelRoomRow>[] = [
    {
      key: 'pick',
      header: <span className="sr-only">勾选</span>,
      className: 'w-10',
      cell: (r) => <input type="checkbox" aria-label={`勾选 ${r.roomNo}`} checked={picked.has(r.roomId)} onChange={() => toggle(r.roomId)} data-testid={`hotel-room-pick-${r.roomNo}`} />,
    },
    { key: 'no', header: '房号', cell: (r) => <span className="num font-semibold">{r.roomNo}</span> },
    {
      key: 'type',
      header: '挂的客房房型',
      cell: (r) => (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          {r.typeName}
          {r.mismatch && (
            <Badge tone="ember" data-testid={`hotel-room-mismatch-${r.roomNo}`}>
              对不上
            </Badge>
          )}
        </span>
      ),
    },
    { key: 'stay', header: '入住', cell: (r) => (r.inUse ? <Badge tone="yuzu">有人住</Badge> : <span className="text-ink-3">空</span>) },
  ];
  return (
    <section className="space-y-2" data-testid={`hotel-rooms-${category.name}`}>
      <h4 className="text-[13px] font-bold text-ink-2">客房房间</h4>
      {!d.hotel.enabled && <Notice tone="info">客房功能没有开启：在「房间 → 客房」里开启以后才有客房房态、才能入住；没开启时不能建客房房间。</Notice>}
      {!linked && (
        <Notice tone="warning" data-testid={`hotel-unlinked-${category.name}`}>
          这个房型还没选客房房型：点上面「选客房房型」，选了以后才能在这里建客房、把客房移进来。
        </Notice>
      )}
      {mismatched.length > 0 && linked && (
        <Notice
          tone="warning"
          data-testid={`hotel-mismatch-${category.name}`}
          action={
            <Button
              variant="secondary"
              size="sm"
              loading={busy === 'align'}
              onClick={() => void place('align', category, { roomIds: mismatched.map((r) => r.roomId) }, `${mismatched.length} 间已对上「${category.name}」的客房房型`)}
              data-testid={`hotel-align-${category.name}`}
            >
              全部对上
            </Button>
          }
        >
          {mismatched.map((r) => r.roomNo).join('、')} 挂的客房房型跟这个房型选的不一样，入住按房间挂的收：点「全部对上」改成这里选的（有人住的要等退房）。
        </Notice>
      )}
      {bare.length > 0 && (
        <Notice
          tone="warning"
          data-testid={`hotel-bare-${category.name}`}
          action={
            linked && d.hotel.enabled ? (
              <Button
                variant="secondary"
                size="sm"
                loading={busy === 'bare'}
                onClick={() => void place('bare', category, { spaceIds: bare.map((b) => b.spaceId) }, `已给 ${bare.length} 间建好客房房间，能入住了`)}
                data-testid={`hotel-bare-create-${category.name}`}
              >
                建客房房间
              </Button>
            ) : undefined
          }
        >
          {bare.map((b) => b.code).join('、')} 在空间台账里是客房，还没有客房房间，不能入住。
        </Notice>
      )}
      <DataTable
        variant="plain"
        columns={columns}
        rows={rooms}
        rowKey={(r) => r.roomId}
        caption={`${category.name}的客房房间`}
        empty={linked ? '还没有客房：点「批量建客房」建几间，或从别的客房房型移过来' : '还没有客房'}
        testId={`hotel-room-table-${category.name}`}
      />
      {rooms.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label={`勾了的 ${chosen.length} 间移到`} htmlFor={`hotel-move-${category.id}`}>
            <Select
              id={`hotel-move-${category.id}`}
              value={target ?? ''}
              onChange={(e) => setTarget(e.target.value === '' ? null : Number(e.target.value))}
              disabled={targets.length === 0}
              data-testid={`hotel-move-target-${category.name}`}
            >
              <option value="">{targets.length ? '选一个客房房型' : '没有别的选了客房房型的客房房型'}</option>
              {optionList(targets, (c) => [c.id, c.name])}
            </Select>
          </Field>
          <Button
            variant="secondary"
            disabled={chosen.length === 0 || target === null}
            loading={busy === 'move'}
            onClick={() => {
              const to = targets.find((c) => c.id === target);
              if (to) void place('move', to, { roomIds: chosen.map((r) => r.roomId) }, `${chosen.map((r) => r.roomNo).join('、')} 已移到「${to.name}」`);
            }}
            data-testid={`hotel-move-${category.name}`}
          >
            移过去
          </Button>
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </section>
  );
}
