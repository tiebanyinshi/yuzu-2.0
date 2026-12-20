/**
 * 导入图片（8.4.x，品牌部「电子菜单工作台」第 1 条，docs/STUDIO_IMAGES.md）：
 * 从电脑选、拖进来、粘贴，或者用素材库里已有的；看一眼大小，选放在哪一页、在菜的上面还是下面、怎么填满，
 * 点「放进版面」才传到素材库并放上画布。「换一张图」用同一个窗口：位置、大小、填充方式不变，只换图。
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ImagePlus, RefreshCw } from 'lucide-react';
import type { StudioAssetView } from '@shared/studio';
import { api, errorMessage } from '../../lib/api';
import { Dialog } from '../../components/Overlay';
import { Button, Notice, Segmented } from '../../components/ui';
import { cn } from '../../lib/utils';
import { blobToBase64, drawPreview, formatBytes, prepareImage, type PreparedImage } from './imagePrep';

export type ImageSizeChoice = 'natural' | 'cover' | 'contain' | 'fill';
export interface ImageImportResult {
  asset: StudioAssetView;
  /** page：只在画布上这一页（平板菜单的菜单页）；every：每一页都有 / 别的屏 */
  place: 'page' | 'every';
  /** under：垫在菜下面当底图（平板菜单的菜单页） */
  layer: 'over' | 'under';
  size: ImageSizeChoice;
}

type Picked = { kind: 'file'; prep: PreparedImage } | { kind: 'asset'; asset: StudioAssetView };

const SIZE_CHOICES: { value: ImageSizeChoice; label: string; hint: string }[] = [
  { value: 'natural', label: '原图比例，放中间', hint: '长边 400，之后在画布上拖大小、挪位置' },
  { value: 'cover', label: '铺满整页', hint: '盖满整个版面，多出来的裁掉（裁哪里之后可以调）' },
  { value: 'contain', label: '整页完整显示', hint: '整张图都看得到，空出来的地方留底色' },
  { value: 'fill', label: '拉伸铺满', hint: '拉成版面的大小，图会变形' },
];

const assetUrl = (id: string) => `/api/studio/assets/${id}`;
const CHECKER: CSSProperties = {
  backgroundColor: 'white',
  backgroundImage:
    'linear-gradient(45deg,rgb(0 0 0/0.07) 25%,transparent 25%,transparent 75%,rgb(0 0 0/0.07) 75%),linear-gradient(45deg,rgb(0 0 0/0.07) 25%,transparent 25%,transparent 75%,rgb(0 0 0/0.07) 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0,8px 8px',
};

export function ImageImportDialog({
  stage,
  page,
  menuLayers,
  replacing,
  cover,
  assets,
  assetsLoading,
  onUploaded,
  initialFile,
  onDone,
  onClose,
}: {
  /** 版面的大小（设计稿坐标） */
  stage: { w: number; h: number };
  /** 能嵌在画布上这一页时：这一页叫什么（「中式午餐 第 2 页」）。「版式」里改整种版式时（2026-12-19）option、hint 换成「这种版式的每一页」的说法 */
  page: { label: string; option?: string; hint?: string } | null;
  /** 能选「垫在菜下面」（平板菜单的菜单页） */
  menuLayers: boolean;
  /** 换一张图：只选图 */
  replacing: boolean;
  /** 给一份菜单选氛围大图（2026-12-16）：只选图，说明写这一句 */
  cover?: boolean;
  assets: StudioAssetView[];
  assetsLoading: boolean;
  onUploaded: () => void;
  /** 拖到画布上的文件：打开时就用它 */
  initialFile?: File | null;
  onDone: (r: ImageImportResult) => void;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [place, setPlace] = useState<'page' | 'every'>(page ? 'page' : 'every');
  const [layer, setLayer] = useState<'over' | 'under'>('over');
  const [size, setSize] = useState<ImageSizeChoice>('natural');

  const pickFile = async (file: File | null | undefined) => {
    if (!file || busy) return;
    setErr(null);
    setReading(true);
    try {
      const prep = await prepareImage(file);
      setPicked({ kind: 'file', prep });
    } catch (e) {
      setErr(e instanceof Error ? e.message : '这张图打不开');
    } finally {
      setReading(false);
      if (input.current) input.current.value = '';
    }
  };
  const pickRef = useRef(pickFile);
  pickRef.current = pickFile;

  useEffect(() => {
    if (initialFile) void pickRef.current(initialFile);
  }, [initialFile]);

  // 粘贴（⌘/Ctrl+V）：截图、从网页或别的软件复制的图
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'));
      if (!file) return;
      e.preventDefault();
      void pickRef.current(file);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const confirm = async () => {
    if (!picked) return;
    setBusy(true);
    setErr(null);
    try {
      let asset: StudioAssetView;
      if (picked.kind === 'asset') asset = picked.asset;
      else {
        // 素材按内容存（同一张图传两次是同一份），重传不会多出一份
        asset = await api.post<StudioAssetView>('/api/studio/assets', { name: picked.prep.name, data: await blobToBase64(picked.prep.blob) });
        onUploaded();
      }
      onDone({ asset, place: page ? place : 'every', layer: menuLayers ? layer : 'over', size: replacing ? 'natural' : size });
    } catch (e) {
      setErr(errorMessage(e));
      setBusy(false);
    }
  };

  const info =
    picked?.kind === 'file'
      ? { name: picked.prep.name, w: picked.prep.width, h: picked.prep.height, bytes: picked.prep.blob.size, note: picked.prep.note }
      : picked
        ? { name: picked.asset.name, w: picked.asset.width, h: picked.asset.height, bytes: picked.asset.size, note: '素材库里已有的图' }
        : null;

  return (
    <Dialog
      open
      title={cover ? '这份菜单的氛围大图' : replacing ? '换一张图' : '导入图片'}
      description={
        cover
          ? '只换画布上这份菜单的欢迎页大图，别的菜单不变；铺满整屏，多出来的裁掉（裁哪里之后可以调）。建议横图，至少 2048 × 1536。'
          : replacing
            ? '位置、大小、填充方式都不变，只换成新的图。'
            : '从电脑里选一张图放进版面：可以只放在菜单的某一页，也可以垫在菜下面当底图。保存后平板上照样显示。'
      }
      width="max-w-3xl"
      dismissible={!busy}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void confirm()} disabled={!picked || reading} loading={busy} data-testid="studio-image-confirm">
            {replacing ? '换上这张' : '放进版面'}
          </Button>
        </>
      }
    >
      <div data-testid="studio-image-import" className="space-y-3">
        <input ref={input} type="file" accept="image/*,.heic,.heif" className="hidden" onChange={(e) => void pickFile(e.target.files?.[0])} data-testid="studio-image-file" />
        {err && (
          <Notice tone="error" data-testid="studio-image-error">
            {err}
          </Notice>
        )}
        {!picked ? (
          <>
            <button
              type="button"
              disabled={reading}
              className={cn(
                'tap relative flex h-40 w-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed text-[13px] text-ink-2 transition-colors',
                drag ? 'border-pine bg-pine-tint text-pine' : 'border-line-strong hover:border-pine hover:text-pine',
              )}
              onClick={() => input.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDrag(false);
                void pickFile(e.dataTransfer.files[0]);
              }}
              data-testid="studio-image-drop"
            >
              <ImagePlus className="size-6" />
              <span className="font-medium">{reading ? '正在读这张图…' : '点这里选一张图，或者把图拖进来'}</span>
              <span className="text-[12px] text-ink-3">也可以直接粘贴（⌘/Ctrl+V）截图或复制的图</span>
            </button>
            <p className="text-[12px] leading-relaxed text-ink-3">PNG、JPG、WebP、SVG 原样放；GIF、BMP 等别的格式，超过 5 MB 或长边超过 2560 的大图会自动转好、缩小再传，不用先压图。</p>
            <div>
              <div className="mb-1.5 text-[12.5px] font-medium text-ink-2">或者用素材库里已有的</div>
              {assetsLoading ? (
                <p className="text-[12px] text-ink-3">正在取素材…</p>
              ) : assets.length === 0 ? (
                <p className="text-[12px] text-ink-3">素材库还是空的。</p>
              ) : (
                <div className="grid max-h-44 grid-cols-6 gap-1.5 overflow-y-auto pr-1" data-testid="studio-image-library">
                  {assets.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      title={`${a.name} · ${a.width ?? '?'}×${a.height ?? '?'} · ${formatBytes(a.size)}`}
                      className="aspect-square overflow-hidden rounded-md border border-line hover:border-pine"
                      style={CHECKER}
                      onClick={() => {
                        setErr(null);
                        setPicked({ kind: 'asset', asset: a });
                      }}
                      data-testid={`studio-image-lib-${a.id.slice(0, 12)}`}
                    >
                      <img src={assetUrl(a.id)} alt={a.name} className="size-full object-contain" loading="lazy" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="space-y-2">
              <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-lg border border-line" style={CHECKER}>
                <Picture picked={picked} alt={info?.name ?? ''} className="max-h-full max-w-full object-contain" testId="studio-image-preview" />
              </div>
              <div className="flex items-start justify-between gap-2 text-[12px] text-ink-3">
                <div className="min-w-0">
                  <div className="truncate text-ink-2" title={info?.name}>
                    {info?.name}
                  </div>
                  <div className="tabular-nums" data-testid="studio-image-info">
                    {info?.w && info.h ? `${info.w}×${info.h}` : '矢量图（SVG）'} · {formatBytes(info?.bytes ?? 0)}
                  </div>
                  {info?.note && (
                    <div className="text-pine" data-testid="studio-image-note">
                      {info.note}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="flex shrink-0 items-center gap-1 text-pine hover:underline disabled:opacity-50"
                  disabled={busy}
                  onClick={() => {
                    setPicked(null);
                    setErr(null);
                  }}
                  data-testid="studio-image-repick"
                >
                  <RefreshCw className="size-3" /> 换一张
                </button>
              </div>
            </div>
            {replacing ? (
              <p className="self-center text-[12.5px] leading-relaxed text-ink-2">换上以后照原来的位置、大小与填充方式显示；比例不一样时可以在右边改填充方式、调裁切。</p>
            ) : (
              <div className="space-y-3">
                {page && (
                  <Choice label="放在哪">
                    <Segmented
                      size="sm"
                      value={place}
                      onChange={setPlace}
                      ariaLabel="放在哪"
                      options={[
                        { value: 'page', label: page.option ?? '只在这一页' },
                        { value: 'every', label: '每一页都有' },
                      ]}
                    />
                    <p className="text-[12px] leading-snug text-ink-3" data-testid="studio-image-place-hint">
                      {place === 'page' ? (page.hint ?? `嵌在「${page.label}」里，跟着这一页左右滑；别的页没有。`) : '菜单的每一页都看得到，翻页时不动（像顶栏一样）。'}
                    </p>
                  </Choice>
                )}
                {menuLayers && (
                  <Choice label="在菜的上面还是下面">
                    <Segmented
                      size="sm"
                      value={layer}
                      onChange={setLayer}
                      ariaLabel="在菜的上面还是下面"
                      options={[
                        { value: 'over', label: '盖在菜上面' },
                        { value: 'under', label: '垫在菜下面' },
                      ]}
                    />
                    <p className="text-[12px] leading-snug text-ink-3">
                      {layer === 'under' ? '当底图：菜的卡片、文字压在图上（顶栏、页码点一直在最上面）。' : '盖在菜的卡片上面：适合角标、贴纸、活动图。'}
                    </p>
                  </Choice>
                )}
                <Choice label="大小与填充">
                  <div role="radiogroup" aria-label="大小与填充" className="space-y-1" data-testid="studio-image-size">
                    {SIZE_CHOICES.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        role="radio"
                        aria-checked={size === c.value}
                        className={cn('tap relative flex w-full flex-col rounded-md border px-2.5 py-1.5 text-left', size === c.value ? 'border-pine bg-pine-tint' : 'border-line hover:border-ink-3')}
                        onClick={() => setSize(c.value)}
                        data-testid={`studio-image-size-${c.value}`}
                      >
                        <span className={cn('text-[12.5px] font-medium', size === c.value ? 'text-pine' : 'text-ink')}>{c.label}</span>
                        <span className="text-[12px] text-ink-3">{c.hint}</span>
                      </button>
                    ))}
                  </div>
                </Choice>
                <MiniStage stage={stage} picked={picked} ratio={info?.w && info.h ? info.w / info.h : 1.5} size={size} under={menuLayers && layer === 'under'} />
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/**
 * 选好的图：素材库里的照服务端的地址画；本机选的（含粘贴、拖进来的）画在小画布上，
 * 不把本机文件的地址放进 <img src>（drawPreview）。
 */
function Picture({ picked, alt, className, style, testId }: { picked: Picked; alt: string; className?: string; style?: CSSProperties; testId?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const blob = picked.kind === 'file' ? picked.prep.blob : null;
  useEffect(() => {
    const c = ref.current;
    if (!c || !blob) return;
    let live = true;
    void drawPreview(c, blob, () => live);
    return () => {
      live = false;
    };
  }, [blob]);
  if (picked.kind === 'asset') return <img src={assetUrl(picked.asset.id)} alt={alt} className={className} style={style} data-testid={testId} />;
  return <canvas ref={ref} role="img" aria-label={alt} className={className} style={style} data-testid={testId} />;
}

function Choice({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-[12.5px] font-medium text-ink-2">{label}</div>
      {children}
    </div>
  );
}

/** 小样：图放进版面大概是什么样（灰块是菜的卡片） */
function MiniStage({ stage, picked, ratio, size, under }: { stage: { w: number; h: number }; picked: Picked; ratio: number; size: ImageSizeChoice; under: boolean }) {
  const long = 400;
  const natural = ratio >= 1 ? { w: long, h: long / ratio } : { w: long * ratio, h: long };
  const box: CSSProperties =
    size === 'natural'
      ? {
          left: `${((stage.w - natural.w) / 2 / stage.w) * 100}%`,
          top: `${((stage.h - natural.h) / 2 / stage.h) * 100}%`,
          width: `${(natural.w / stage.w) * 100}%`,
          height: `${(natural.h / stage.h) * 100}%`,
        }
      : { inset: 0 };
  const img = <Picture picked={picked} alt="" className="absolute" style={{ ...box, objectFit: size === 'natural' ? 'cover' : size }} />;
  const cards = (
    <div className="absolute inset-x-[6%] bottom-[8%] top-[16%] grid grid-cols-3 gap-[3%]">
      {[0, 1, 2].map((i) => (
        <div key={i} className="rounded-[2px] bg-ink-3/35" />
      ))}
    </div>
  );
  return (
    <div>
      <div className="mb-1 text-[12px] text-ink-3">小样（灰块是菜）</div>
      <div className="relative w-full overflow-hidden rounded-md border border-line bg-paper-2" style={{ aspectRatio: `${stage.w} / ${stage.h}` }} data-testid="studio-image-mini">
        {under && img}
        {cards}
        {!under && img}
        <div className="absolute inset-x-0 top-0 h-[10%] bg-ink/70" />
      </div>
    </div>
  );
}
