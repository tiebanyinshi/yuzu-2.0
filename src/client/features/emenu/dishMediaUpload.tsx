// 菜品图文的批量上传（店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 5 节，MU4、MU15、MU28）：
//   · 一次选图文表（导出的那张 .xlsx / .csv）和一堆照片（文件名写 SKU 编码或中文菜名，「-大图」是详情大图），也可以只选一样；
//   · 照片先一张一张压缩传上去（按内容去重），再连同图文表交服务端算变更清单（只读）；看完点「确认生效」才改；
//   · 只对现有的 SKU：对不上的整行不收、照片不收，列出来；绝不新建 SKU。照片太小、平板上会糊的提示一声，照样能用。
// 生效带操作编号与变更清单的摘要：预览以后别人改过这几道菜回 IMPORT_CHANGED，要重新看清单；没收到结果的进「结果待确认」。

import { useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import { DISH_MEDIA_MAX_PHOTOS, DISH_PHOTO_EXTENSIONS, PHOTO_MIN_EDGE, parsePhotoName, type DishMediaPhotoInput, type DishMediaSheetPlan, type DishMediaSheetResult } from '@shared/dish-media-sheet';
import { api, ApiError, errorMessage, isRejected } from '../../lib/api';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useSession } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { uuid } from '../../lib/utils';
import { dishImagePayload } from './dishImagePrep';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, ConfirmCheck, Notice } from '../../components/ui';
import { DishPendingNotice } from '../dining/DishPendingNotice';
import { sendDishOp, useDishPending } from '../dining/dishPendingStore';

interface Picked {
  table: File | null;
  photos: File[];
  /** 不是表、也不是照片的 */
  skipped: string[];
}

interface Uploaded extends DishMediaPhotoInput {
  /** 短边太小（MU28：只提示） */
  small: boolean;
}

type Payload = { fileName: string; csv?: string; xlsxBase64?: string; photos: DishMediaPhotoInput[] };

/** 照片的短边（读不出来当够大） */
async function shortEdge(file: File): Promise<number> {
  try {
    const bmp = await createImageBitmap(file);
    const edge = Math.min(bmp.width, bmp.height);
    bmp.close();
    return edge;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function pick(files: FileList | File[]): Picked {
  const out: Picked = { table: null, photos: [], skipped: [] };
  for (const f of Array.from(files)) {
    if (/\.(xlsx|csv)$/i.test(f.name)) {
      if (out.table) out.skipped.push(`${f.name}（一次只传一份图文表）`);
      else out.table = f;
    } else if (DISH_PHOTO_EXTENSIONS.test(f.name)) out.photos.push(f);
    else out.skipped.push(`${f.name}（不是图文表，也不是 jpg、png、webp 照片）`);
  }
  return out;
}

export function DishMediaUploadDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const session = useSession();
  const pending = useDishPending().filter((op) => op.type === 'media_bulk');
  const [picked, setPicked] = useState<Picked | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<DishMediaSheetPlan | null>(null);
  const [checked, setChecked] = useState(false);
  /** 传过的照片（同一个文件不重传） */
  const uploaded = useRef(new Map<File, Uploaded>());
  const payload = useRef<Payload | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useResetOnOpen(open, () => {
    setPicked(null);
    setBusy(null);
    setError(null);
    setPlan(null);
    setChecked(false);
    uploaded.current = new Map();
    payload.current = null;
  });

  const choose = (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const p = pick(files);
    if (p.photos.length > DISH_MEDIA_MAX_PHOTOS) return setError(`一次最多 ${DISH_MEDIA_MAX_PHOTOS} 张照片，这次选了 ${p.photos.length} 张，请分几次传`);
    setPicked(p);
    setPlan(null);
    setChecked(false);
    setError(null);
  };

  /** 传照片、读表，交服务端算变更清单 */
  const preview = async () => {
    if (!picked || (!picked.table && picked.photos.length === 0)) return;
    setError(null);
    setPlan(null);
    setChecked(false);
    try {
      const photos: Uploaded[] = [];
      for (const [i, file] of picked.photos.entries()) {
        let done = uploaded.current.get(file);
        if (!done) {
          setBusy(`照片 ${i + 1} / ${picked.photos.length}：${file.name}`);
          const edge = await shortEdge(file);
          const img = await api.post<{ id: number; url: string }>('/api/dining/dishes/images', await dishImagePayload(file), { timeoutMs: 60_000 });
          const slot = parsePhotoName(file.name)?.slot ?? 'image';
          done = { fileName: file.name, imageId: img.id, small: edge < PHOTO_MIN_EDGE[slot] };
          uploaded.current.set(file, done);
        }
        photos.push(done);
      }
      setBusy('算变更清单…');
      let table: LoadedTable | null = null;
      if (picked.table) table = await loadTableFile(picked.table);
      const body: Payload = {
        fileName: picked.table?.name ?? '',
        ...(table?.csv !== undefined ? { csv: table.csv } : {}),
        ...(table?.xlsxBase64 !== undefined ? { xlsxBase64: table.xlsxBase64 } : {}),
        photos: photos.map(({ fileName, imageId }) => ({ fileName, imageId })),
      };
      const p = await api.post<DishMediaSheetPlan>('/api/dining/dishes/media-sheet/preview', body, { timeoutMs: 60_000 });
      payload.current = body;
      setPlan(p);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    if (!plan || !payload.current) return;
    const key = uuid();
    setBusy('生效中…');
    setError(null);
    try {
      const r = await sendDishOp<DishMediaSheetResult>({
        key,
        type: 'media_bulk',
        itemId: null,
        method: 'post',
        url: '/api/dining/dishes/media-sheet/apply',
        body: { clientKey: key, planHash: plan.planHash, ...payload.current },
        summary: `批量上传图文${payload.current.fileName ? `（${payload.current.fileName}）` : ''}${payload.current.photos.length ? `、照片 ${payload.current.photos.length} 张` : ''}`,
        staffName: session.staff.displayName,
      });
      toast({ tone: 'success', title: `改了 ${r.changed} 道菜的图文`, body: `${r.rejected ? `${r.rejected} 处对不上没收。` : ''}平板上 15 秒内跟上。` });
      onDone();
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'IMPORT_CHANGED') {
        setPlan(null);
        setError(`${e.message}（已收起清单，点「看变更清单」重新算）`);
      } else setError(isRejected(e) ? errorMessage(e) : `没收到结果：${errorMessage(e)}。这一笔在上面「结果待确认」里，查回或作废之前不要重复上传`);
      onDone();
    } finally {
      setBusy(null);
    }
  };

  const smallPhotos = [...uploaded.current.values()].filter((u) => u.small && payload.current?.photos.some((p) => p.imageId === u.imageId));
  const blocked = pending.length
    ? '上一次批量上传结果待确认：先在上面查回、重新提交或作废'
    : !plan
      ? '先点「看变更清单」'
      : plan.changes.length === 0
        ? '没有要改的：表里、照片里的内容和现在一样，或都对不上'
        : !checked
          ? '看完清单，勾上「我看过变更清单」'
          : null;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="批量上传图文、照片"
      description="只对现有的菜：图文表按第一列 SKU 编码（没写编码按菜名）对；照片文件名写 SKU 编码或中文菜名，「-大图」是详情大图。对不上的整行不收，绝不新建菜。格子空着的不动原来的。"
      width="max-w-3xl"
      dismissible={!busy}
      footer={
        <div className="flex w-full flex-col items-end gap-1">
          <div className="flex gap-2">
            <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={!!busy}>
              取消
            </Button>
            <Button className="min-h-11" onClick={() => void preview()} disabled={!picked || (!picked.table && picked.photos.length === 0) || !!busy} data-testid="dish-media-upload-preview">
              看变更清单
            </Button>
            <Button variant="primary" className="min-h-11" onClick={() => void apply()} disabled={blocked !== null || !!busy} loading={busy === '生效中…'} data-testid="dish-media-upload-apply">
              确认生效{plan?.changes.length ? `（改 ${plan.changes.length} 道）` : ''}
            </Button>
          </div>
          {blocked && (
            <p className="text-[12.5px] text-ink-3" data-testid="dish-media-upload-blocked">
              {blocked}
            </p>
          )}
        </div>
      }
    >
      <div className="space-y-3" data-testid="dish-media-upload-dialog">
        {pending.map((op) => (
          <DishPendingNotice key={op.key} op={op} onApplied={onDone} onAbandoned={onDone} />
        ))}
        <label
          className="flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border border-dashed border-line-strong bg-paper-2 px-4 py-6 text-center text-[13.5px] text-ink-2 hover:border-ink-3"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            choose(e.dataTransfer.files);
          }}
        >
          <FileUp className="size-5 text-ink-3" />
          <span>
            <b>点这里选文件</b>，或把图文表和照片一起拖进来
          </span>
          <span className="text-[12.5px] text-ink-3">图文表：.xlsx 或 .csv（「导出图文表」导出的那张）；照片：jpg、png、webp，如 CP0123.jpg、红烧肉-大图.jpg</span>
          <input
            ref={input}
            type="file"
            multiple
            accept=".xlsx,.csv,image/jpeg,image/png,image/webp"
            className="sr-only"
            aria-label="选择图文表与照片"
            disabled={!!busy}
            onChange={(e) => {
              choose(e.target.files);
              e.target.value = '';
            }}
            data-testid="dish-media-upload-file"
          />
        </label>
        {picked && (
          <p className="text-[13px] text-ink-2" data-testid="dish-media-upload-picked">
            {picked.table ? `图文表：${picked.table.name}` : '没有图文表'}；照片 {picked.photos.length} 张
            {picked.skipped.length > 0 && <span className="text-clay">；不收：{picked.skipped.join('、')}</span>}
          </p>
        )}
        {busy && <Notice tone="info" title={busy} />}
        {error && (
          <Notice tone="error" title="没办成" data-testid="dish-media-upload-error">
            {error}
          </Notice>
        )}
        {plan && <PlanView plan={plan} small={smallPhotos.map((u) => u.fileName)} />}
        {plan && plan.changes.length > 0 && (
          <ConfirmCheck checked={checked} onChange={setChecked}>
            我看过变更清单：改这 {plan.changes.length} 道菜的图文{plan.rejects.length ? `，${plan.rejects.length} 处对不上的不收` : ''}
          </ConfirmCheck>
        )}
      </div>
    </Dialog>
  );
}

function PlanView({ plan, small }: { plan: DishMediaSheetPlan; small: string[] }) {
  return (
    <div className="space-y-3" data-testid="dish-media-upload-plan">
      <p className="text-[13.5px]">
        要改 <b className="num">{plan.changes.length}</b> 道；对得上、一样没变的 <span className="num">{plan.unchanged}</span> 道；对不上没收的 <b className="num text-clay">{plan.rejects.length}</b>{' '}
        处。
      </p>
      {plan.rejects.length > 0 && (
        <Notice tone="warning" title={`${plan.rejects.length} 处对不上，整行不收`} data-testid="dish-media-upload-rejects">
          <ul className="max-h-48 space-y-0.5 overflow-y-auto text-[13px]">
            {plan.rejects.map((r, i) => (
              <li key={i}>
                {r.row !== null ? `第 ${r.row} 行` : `照片 ${r.fileName}`}
                {r.key && r.row !== null ? `（${r.key}）` : ''}：{r.message}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {small.length > 0 && (
        <Notice tone="info" title={`${small.length} 张照片有点小，平板上可能发糊（照样能用）`}>
          <span className="text-[13px]">{small.join('、')}</span>
        </Notice>
      )}
      {plan.changes.length > 0 && (
        <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-md border border-line" data-testid="dish-media-upload-changes">
          {plan.changes.map((c) => (
            <li key={c.itemId} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-[13px]" data-testid={`dish-media-change-${c.name}`}>
              <span className="num text-ink-3">{c.code || '—'}</span>
              <b>{c.name}</b>
              <span className="text-ink-2">改：{c.fields.join('、')}</span>
              {c.englishGaps.length > 0 && <Badge tone="yuzu">英文还缺{c.englishGaps.join('、')}</Badge>}
              {c.longName.map((x) => (
                <Badge key={x} tone="clay">
                  {x}
                </Badge>
              ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
