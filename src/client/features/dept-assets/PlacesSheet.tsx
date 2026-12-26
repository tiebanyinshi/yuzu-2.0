// 小仓的位置（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节）：主管加、改名、排路线、停用、配照片、打印二维码；别的人只看。

import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Printer, X } from 'lucide-react';
import { PLACE_NAME_MAX, PLACE_NOTE_MAX, type DeptPlaces, type WarehousePlace } from '@shared/dept-places';
import { useErpPending } from '../../lib/erpPending';
import { cn } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { ImagePicker, ImageThumbs } from '../../components/Images';
import { Sheet } from '../../components/Overlay';
import { Badge, Button, Field, IconButton, Input, Notice } from '../../components/ui';
import { useDeptSubmit } from '../dept-items/useDeptSubmit';
import { usePhotos } from './usePhotos';

export const placesUrl = (departmentId: number) => `/api/erp/dept-stock/${departmentId}/places`;

export function PlacesSheet({ open, data, onClose, onPick }: { open: boolean; data: DeptPlaces; onClose: () => void; onPick: (placeId: number) => void }) {
  return (
    <Sheet open={open} onClose={onClose} label="小仓的位置" width="w-[min(520px,100vw)]">
      {open && <PlacesBody data={data} onClose={onClose} onPick={onPick} />}
    </Sheet>
  );
}

function PlacesBody({ data, onClose, onPick }: { data: DeptPlaces; onClose: () => void; onPick: (placeId: number) => void }) {
  const { submit, busy, error } = useDeptSubmit('dept_place');
  const waiting = useErpPending(['dept_place']).length > 0;
  /** 正在改哪一个；'new' 是新加 */
  const [editing, setEditing] = useState<number | 'new' | null>(data.places.length === 0 ? 'new' : null);
  const live = data.places.filter((p) => p.active);
  const stopped = data.places.filter((p) => !p.active);
  const url = placesUrl(data.departmentId);
  const count = (p: WarehousePlace) => data.materials.filter((m) => m.placeId === p.id).length;
  const move = (i: number, by: number) => {
    const ids = live.map((p) => p.id);
    [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!];
    void submit({ url, body: { action: 'sort', placeIds: ids }, summary: '调整盘点路线', done: '路线已改' });
  };
  const setActive = (p: WarehousePlace, active: boolean) =>
    submit({ url, body: { action: 'active', placeId: p.id, expectedVersion: p.version, active }, summary: `${active ? '启用' : '停用'}位置 ${p.name}`, done: active ? '已启用' : '已停用' });
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="places-sheet">
      <header className="flex shrink-0 items-start gap-3 border-b border-line bg-card px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-[18px] font-bold">位置</h2>
          <p className="text-[12.5px] text-ink-3">{data.can.manage ? '从上到下就是盘点时走的先后。' : '要加、改位置，请找部门主管。'}</p>
        </div>
        <IconButton label="关闭" onClick={onClose} className="-mt-1 -mr-2">
          <X className="size-[18px]" />
        </IconButton>
      </header>
      <div className="scroll-thin min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
        <ErpPendingPanel types={['dept_place']} />
        {live.length === 0 && editing !== 'new' && <EmptyState art="leaf" title="还没有设位置" description="比如更衣区、部门库房、前台抽屉。" />}
        <ul className="space-y-2">
          {live.map((p, i) => (
            <li key={p.id} className="rounded-lg border border-line bg-card p-3" data-testid={`place-${p.id}`}>
              {editing === p.id ? (
                <PlaceForm data={data} place={p} onDone={() => setEditing(null)} />
              ) : (
                <div className="flex items-center gap-3">
                  {p.photoUrl && <ImageThumbs images={[{ id: p.id, url: p.photoUrl }]} />}
                  <button type="button" onClick={() => onPick(p.id)} className="min-w-0 flex-1 text-left">
                    <span className="block truncate text-[14.5px] font-bold">
                      <span className="num mr-1.5 text-ink-3">{i + 1}</span>
                      {p.name}
                    </span>
                    <span className="block truncate text-[12px] text-ink-3">
                      {count(p)} 样{p.note && ` · ${p.note}`}
                    </span>
                  </button>
                  {data.can.manage && (
                    <span className="flex shrink-0 items-center">
                      <IconButton label={`${p.name}往前`} disabled={busy || waiting || i === 0} onClick={() => move(i, -1)}>
                        <ArrowUp className="size-4" />
                      </IconButton>
                      <IconButton label={`${p.name}往后`} disabled={busy || waiting || i === live.length - 1} onClick={() => move(i, 1)}>
                        <ArrowDown className="size-4" />
                      </IconButton>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(p.id)} data-testid={`place-edit-${p.id}`}>
                        改
                      </Button>
                    </span>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
        {editing === 'new' && data.can.manage && (
          <div className="rounded-lg border border-line bg-card p-3">
            <PlaceForm data={data} place={null} onDone={() => setEditing(null)} />
          </div>
        )}
        {error && <Notice tone="error" title={error} />}
        {stopped.length > 0 && (
          <section>
            <h3 className="mb-1.5 text-[13px] font-bold text-ink-2">停用的</h3>
            <ul className="divide-y divide-line/70 rounded-lg border border-line">
              {stopped.map((p) => (
                <li key={p.id} className="flex min-h-11 items-center gap-2 px-3 text-[13.5px] text-ink-3">
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <Badge>停用</Badge>
                  <Button size="sm" variant="ghost" disabled={busy || waiting} onClick={() => void setActive(p, true)}>
                    重新启用
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      {data.can.manage && (
        <footer className="flex shrink-0 justify-between gap-2 border-t border-line bg-card px-5 py-3">
          <Button
            variant="secondary"
            icon={<Printer className="size-4" />}
            disabled={live.length === 0}
            onClick={() => window.open(`/print/dept-places/${data.departmentId}`, '_blank')}
            data-testid="place-print"
          >
            打印二维码
          </Button>
          <Button variant="primary" icon={<Plus className="size-4" />} disabled={editing === 'new'} onClick={() => setEditing('new')} data-testid="place-add">
            加位置
          </Button>
        </footer>
      )}
    </div>
  );
}

function PlaceForm({ data, place, onDone }: { data: DeptPlaces; place: WarehousePlace | null; onDone: () => void }) {
  const { submit, busy, error } = useDeptSubmit('dept_place');
  const waiting = useErpPending(['dept_place']).length > 0;
  const [name, setName] = useState(place?.name ?? '');
  const [note, setNote] = useState(place?.note ?? '');
  const [dropPhoto, setDropPhoto] = useState(false);
  const [uploading, setUploading] = useState(false);
  const pics = usePhotos();
  const url = placesUrl(data.departmentId);
  const photo = pics.photos[0] ?? (dropPhoto ? null : undefined);
  const save = async () => {
    const fields = { name: name.trim(), note: note.trim(), ...(photo === undefined ? {} : { photo }) };
    const ok = await submit({
      url,
      body: place ? { action: 'edit', placeId: place.id, expectedVersion: place.version, ...fields } : { action: 'create', ...fields },
      summary: `${place ? '改' : '加'}位置 ${fields.name}`,
      done: place ? '已保存' : '已加上',
    });
    if (ok) onDone();
  };
  const stop = async () => {
    if (await submit({ url, body: { action: 'active', placeId: place!.id, expectedVersion: place!.version, active: false }, summary: `停用位置 ${place!.name}`, done: '已停用，东西的数量不变' }))
      onDone();
  };
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && !uploading && !waiting) void save();
      }}
    >
      <Field label="名称" htmlFor="place-name">
        <Input id="place-name" value={name} maxLength={PLACE_NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="例如：更衣区、部门库房" data-testid="place-name" />
      </Field>
      <Field label="怎么找（选填）" htmlFor="place-note">
        <Input id="place-note" value={note} maxLength={PLACE_NOTE_MAX} onChange={(e) => setNote(e.target.value)} placeholder="例如：进门左手第二个柜子" />
      </Field>
      <Field label="照片（选填）" hint="新人照着找">
        {place?.photoUrl && !dropPhoto && pics.value.length === 0 ? (
          <span className="flex items-center gap-3">
            <ImageThumbs images={[{ id: place.id, url: place.photoUrl }]} size={56} />
            <Button type="button" size="sm" variant="ghost" onClick={() => setDropPhoto(true)}>
              换掉
            </Button>
          </span>
        ) : (
          <ImagePicker value={pics.value} onChange={pics.setValue} upload={pics.upload} max={1} capture="environment" onBusyChange={setUploading} addLabel="拍照" />
        )}
      </Field>
      {error && <Notice tone="error" title={error} />}
      <div className={cn('flex gap-2', place ? 'justify-between' : 'justify-end')}>
        {place && (
          <Button type="button" variant="ghost" className="text-clay" disabled={busy || waiting} onClick={() => void stop()} data-testid="place-stop">
            停用
          </Button>
        )}
        <span className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onDone} disabled={busy}>
            取消
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!name.trim() || uploading || waiting} data-testid="place-save">
            保存
          </Button>
        </span>
      </div>
    </form>
  );
}
