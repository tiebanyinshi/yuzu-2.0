// 部门资产 → 固定资产（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节）：本部门的设备，没有原值。
// 主管换保管人，员工标位置；坏了、丢了的申请报损，批准以后卡片才变「报废」。

import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { ASSET_STATUS_LABELS } from '@shared/assets';
import { SCRAP_PHOTOS_MAX, type DeptAsset, type DeptAssetList } from '@shared/dept-assets';
import type { DeptPlaces } from '@shared/dept-places';
import { useErpPending } from '../../lib/erpPending';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { ImagePicker } from '../../components/Images';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Card, Field, Input, Notice, Select } from '../../components/ui';
import { useDeptSubmit } from '../dept-items/useDeptSubmit';
import { matchesMaterial } from '../inventory/inputs';
import { usePhotos } from './usePhotos';

const WAIT = '上一次的结果待确认，请先在页面上方处理';

export function AssetsView({
  departmentId,
  data,
  places,
  placeId,
  people,
  query,
}: {
  departmentId: number;
  data: DeptAssetList;
  places: DeptPlaces | undefined;
  /** 按位置看：某一处、还没标的、全部 */
  placeId: number | 'none' | null;
  people: { id: number; name: string }[];
  query: string;
}) {
  const url = `/api/erp/dept-stock/${departmentId}/assets`;
  const { submit, busy, error } = useDeptSubmit('dept_asset');
  const waiting = useErpPending(['dept_asset']).length > 0;
  // 盘点结果里「去报损」点过来的（?scrap=设备编号）：直接打开那一件的报损；关掉就去掉，刷新不再弹
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<{ kind: 'move' | 'scrap'; asset: DeptAsset } | null>(() => {
    const asset = data.items.find((a) => a.id === Number(params.get('scrap')));
    return asset && !asset.scrap && data.can.scrap ? { kind: 'scrap', asset } : null;
  });
  const closeScrap = () => {
    setDialog(null);
    if (!params.has('scrap')) return;
    const next = new URLSearchParams(params);
    next.delete('scrap');
    setParams(next, { replace: true });
  };
  const nameOf = (id: number | null) => places?.places.find((p) => p.id === id && p.active)?.name ?? null;
  const rows = data.items.filter(
    (a) =>
      (placeId === null || (placeId === 'none' ? nameOf(a.placeId) === null : a.placeId === placeId)) &&
      matchesMaterial({ code: a.assetNo, barcode: null, name: a.name, specification: a.keeper, category: `${a.location} ${nameOf(a.placeId) ?? ''}` }, query),
  );
  return (
    <div className="space-y-3">
      <ErpPendingPanel types={['dept_asset']} />
      {error && <Notice tone="error" title={error} />}
      {rows.length === 0 ? (
        <EmptyState art="search" title={data.items.length === 0 ? '本部门没有登记设备' : '没有找到'} />
      ) : (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-line/70" aria-label="本部门的设备" data-testid="dept-asset-list">
            {rows.map((a) => (
              <li key={a.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2.5 md:grid-cols-[minmax(0,1fr)_auto_180px]" data-testid={`asset-${a.assetNo}`}>
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-bold">{a.name}</span>
                  <span className="block truncate text-[12px] text-ink-3">
                    {nameOf(a.placeId) ?? (a.location || '没标位置')} · {a.keeper ? `保管人 ${a.keeper}` : '没有保管人'} · <span className="num">{a.assetNo}</span>
                  </span>
                </span>
                {a.scrap ? <Badge tone="yuzu">报损等审批</Badge> : <Badge tone={a.status === 'in_use' ? 'pine' : a.status === 'repair' ? 'clay' : 'neutral'}>{ASSET_STATUS_LABELS[a.status]}</Badge>}
                <span className="col-span-2 flex justify-end gap-1.5 md:col-span-1">
                  {(data.can.keeper || (data.can.place && places?.places.some((p) => p.active))) && (
                    <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'move', asset: a })} data-testid={`asset-move-${a.assetNo}`}>
                      {data.can.keeper ? '换人、换地方' : '标位置'}
                    </Button>
                  )}
                  {a.scrap
                    ? a.scrap.canCancel && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy || waiting}
                          onClick={() => void submit({ url, body: { action: 'cancel', scrapId: a.scrap!.id }, summary: `撤回报损 ${a.name}`, done: '已撤回' })}
                        >
                          撤回
                        </Button>
                      )
                    : data.can.scrap && (
                        <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'scrap', asset: a })} data-testid={`asset-scrap-${a.assetNo}`}>
                          报损
                        </Button>
                      )}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {dialog?.kind === 'move' && (
        <MoveDialog url={url} asset={dialog.asset} canKeeper={data.can.keeper} places={places?.places.filter((p) => p.active) ?? []} people={people} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'scrap' && <ScrapDialog url={url} asset={dialog.asset} onClose={closeScrap} />}
    </div>
  );
}

function MoveDialog({
  url,
  asset,
  canKeeper,
  places,
  people,
  onClose,
}: {
  url: string;
  asset: DeptAsset;
  canKeeper: boolean;
  places: { id: number; name: string }[];
  people: { id: number; name: string }[];
  onClose: () => void;
}) {
  const { submit, busy, error } = useDeptSubmit('dept_asset');
  const waiting = useErpPending(['dept_asset']).length > 0;
  const [keeper, setKeeper] = useState('');
  const [place, setPlace] = useState(String(asset.placeId ?? ''));
  const placeChanged = place !== String(asset.placeId ?? '');
  const save = async () => {
    const ok = await submit({
      url,
      body: { action: 'move', assetId: asset.id, expectedVersion: asset.version, ...(keeper ? { keeperId: Number(keeper) } : {}), ...(placeChanged ? { placeId: Number(place) || null } : {}) },
      summary: `${asset.name} 换保管人或位置`,
      done: '已保存',
    });
    if (ok) onClose();
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={asset.name}
      description={asset.assetNo}
      footer={
        <>
          {waiting && <p className="min-w-0 basis-full self-center text-[12.5px] text-ink-2 sm:flex-1 sm:basis-40">{WAIT}</p>}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={(!keeper && !placeChanged) || waiting} onClick={() => void save()} data-testid="asset-move-save">
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {canKeeper && (
          <Field label="保管人" htmlFor="asset-keeper">
            <Select id="asset-keeper" value={keeper} onChange={(e) => setKeeper(e.target.value)} data-testid="asset-keeper">
              <option value="">{asset.keeper ? `不换（现在是${asset.keeper}）` : '还没有，请选'}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="放在哪" htmlFor="asset-place" hint={places.length === 0 ? '还没设位置，主管设好以后再选' : asset.location ? `原来写的是「${asset.location}」` : undefined}>
          <Select id="asset-place" value={place} disabled={places.length === 0} onChange={(e) => setPlace(e.target.value)} data-testid="asset-place">
            <option value="">没标位置</option>
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

function ScrapDialog({ url, asset, onClose }: { url: string; asset: DeptAsset; onClose: () => void }) {
  const { submit, busy, error } = useDeptSubmit('dept_asset');
  const waiting = useErpPending(['dept_asset']).length > 0;
  const [reason, setReason] = useState('');
  const [uploading, setUploading] = useState(false);
  const pics = usePhotos();
  const problem = waiting ? WAIT : uploading ? '照片还在上传' : reason.trim().length < 2 ? '写坏在哪、怎么丢的' : null;
  const save = async () => {
    const ok = await submit({
      url,
      body: { action: 'scrap', assetId: asset.id, expectedVersion: asset.version, reason: reason.trim(), photos: pics.photos },
      summary: `报损 ${asset.name}`,
      done: '已报损',
    });
    if (ok) onClose();
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`报损「${asset.name}」`}
      description="负责人批准以后才算报废。还能修的请找工程部，不用报损。"
      footer={
        <>
          {problem && <p className="min-w-0 basis-full self-center text-[12.5px] text-ink-2 sm:flex-1 sm:basis-40">{problem}</p>}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!!problem} onClick={() => void save()} data-testid="asset-scrap-save">
            提交报损
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="原因" htmlFor="scrap-reason">
          <Input id="scrap-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="例如：屏幕摔碎了" data-testid="asset-scrap-reason" />
        </Field>
        <Field label="照片（选填）">
          <ImagePicker
            value={pics.value}
            onChange={pics.setValue}
            upload={pics.upload}
            max={SCRAP_PHOTOS_MAX}
            capture="environment"
            onBusyChange={setUploading}
            addLabel="拍照"
            testId="asset-scrap-photos"
          />
        </Field>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}
