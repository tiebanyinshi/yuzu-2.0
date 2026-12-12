/**
 * 团队预订确认单（店主 2026-12-11，TD11，docs/GROUP_DEAL_PRICE.md 第 4 节）：照 confirmationSheet 的内容在本机画成一张 PNG，
 * 管家保存下来在微信里发给负责人。不上传、不引图片库。
 *   · 「保存图片」http 下也能用（下载一张 PNG）；
 *   · 「复制图片」「分享」要 https 与浏览器支持，测试服、备案前的正式服走局域网没有 https，这两个按钮不出现。
 * 图片总用浅色主题的颜色：深色主题下画的也是浅底，发给客人的看着一样。
 */
import { useEffect, useMemo, useState } from 'react';
import { confirmationSheet, type ConfirmationSheet, type GroupBookingSummary } from '@shared/group-reception';
import { useSession } from '../../lib/session';
import { downloadBlob, formatDateTime } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Notice, Skeleton } from '../../components/ui';

/** 图片宽（CSS 像素，按 2 倍画）：手机微信里看正好一屏宽 */
const W = 720;
const SCALE = 2;
const PAD = 40;
const LABEL_W = 112;

type Tokens = Record<'card' | 'paper' | 'line' | 'ink' | 'ink2' | 'ink3' | 'pine', string>;

/** 读浅色主题的颜色（画布不认 CSS 变量）：同步地摘掉 data-theme 读完马上放回，中间不出帧，页面不闪 */
function lightTokens(): Tokens {
  const root = document.documentElement;
  const theme = root.getAttribute('data-theme');
  if (theme) root.removeAttribute('data-theme');
  try {
    const cs = getComputedStyle(root);
    const v = (name: string, fallback: string) => cs.getPropertyValue(`--color-${name}`).trim() || fallback;
    return {
      card: v('card', 'white'),
      paper: v('paper', 'white'),
      line: v('line', 'silver'),
      ink: v('ink', 'black'),
      ink2: v('ink-2', 'dimgray'),
      ink3: v('ink-3', 'gray'),
      pine: v('pine', 'darkgreen'),
    };
  } finally {
    if (theme) root.setAttribute('data-theme', theme);
  }
}

/** 中文按字断行（英文数字也按字，确认单里没有长单词） */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const ch of para) {
      if (line && ctx.measureText(line + ch).width > width) {
        out.push(line);
        line = ch;
      } else line += ch;
    }
    out.push(line);
  }
  return out;
}

/** 画一遍（draw = false 时只量高度）；返回总高 */
function paint(ctx: CanvasRenderingContext2D, s: ConfirmationSheet, t: Tokens, font: string, draw: boolean): number {
  const f = (size: number, bold = false) => `${bold ? '700' : '400'} ${size}px ${font}`;
  const text = (str: string, x: number, y: number, size: number, color: string, bold = false) => {
    ctx.font = f(size, bold);
    if (draw) {
      ctx.fillStyle = color;
      ctx.fillText(str, x, y);
    }
  };
  const rule = (y: number) => {
    if (!draw) return;
    ctx.fillStyle = t.line;
    ctx.fillRect(PAD, y, W - PAD * 2, 1);
  };
  ctx.textBaseline = 'top';
  let y = PAD;
  text(s.storeName, PAD, y, 15, t.ink3);
  y += 26;
  text(s.title, PAD, y, 26, t.ink, true);
  y += 46;
  rule(y);
  y += 18;
  const valueW = W - PAD * 2 - LABEL_W;
  for (const r of s.rows) {
    ctx.font = f(r.strong ? 17 : 16, r.strong);
    const lines = wrap(ctx, r.value, valueW);
    text(r.label, PAD, y + 2, 14, t.ink3);
    lines.forEach((l, i) => text(l, PAD + LABEL_W, y + i * 26, r.strong ? 17 : 16, r.strong ? t.pine : t.ink, r.strong));
    y += lines.length * 26 + 10;
  }
  const section = (title: string, items: string[], numbered: boolean) => {
    y += 6;
    rule(y);
    y += 18;
    text(title, PAD, y, 15, t.ink, true);
    y += 28;
    items.forEach((item, i) => {
      ctx.font = f(14);
      const lines = wrap(ctx, `${numbered ? `${i + 1}. ` : '· '}${item}`, W - PAD * 2);
      lines.forEach((l, j) => text(l, PAD, y + j * 22, 14, t.ink2));
      y += lines.length * 22 + 6;
    });
  };
  if (s.extras.length) section('附加优惠', s.extras, false);
  section('结算说明', s.notes, true);
  y += 10;
  rule(y);
  y += 14;
  text(s.footer, PAD, y, 12, t.ink3);
  return y + 20 + PAD;
}

/** 画成 PNG（先量高度再画） */
async function render(s: ConfirmationSheet): Promise<Blob> {
  const t = lightTokens();
  const font = getComputedStyle(document.body).fontFamily || 'sans-serif';
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('这台设备画不了图片');
  const h = paint(ctx, s, t, font, false);
  canvas.width = W * SCALE;
  canvas.height = Math.ceil(h * SCALE);
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = t.card;
  ctx.fillRect(0, 0, W, h);
  paint(ctx, s, t, font, true);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('图片没生成出来');
  return blob;
}

/** 确认单的整段文字：图片的替代文字，也方便核对 */
export const sheetText = (s: ConfirmationSheet) =>
  [s.storeName, s.title, ...s.rows.map((r) => `${r.label}：${r.value}`), ...(s.extras.length ? ['附加优惠：', ...s.extras] : []), '结算说明：', ...s.notes, s.footer].join('\n');

export function ConfirmationDialog({ booking, onClose }: { booking: GroupBookingSummary | null; onClose: () => void }) {
  const session = useSession();
  const toast = useToast();
  const sheet = useMemo(
    () =>
      booking
        ? confirmationSheet(booking, { storeName: session.store.name || session.storeName, operatorName: session.staff.displayName, generatedAt: formatDateTime(new Date().toISOString()) })
        : null,
    [booking, session.store.name, session.storeName, session.staff.displayName],
  );
  const [img, setImg] = useState<{ blob: Blob; url: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!sheet) return;
    let url = '';
    let live = true;
    setImg(null);
    setErr(null);
    render(sheet).then(
      (blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setImg({ blob, url });
      },
      (e: unknown) => live && setErr(e instanceof Error ? e.message : '图片没生成出来'),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [sheet]);
  const fileName = booking ? `团队确认单-${booking.bookingNo}-${booking.teamName}.png` : '团队确认单.png';
  const file = img ? new File([img.blob], fileName, { type: 'image/png' }) : null;
  const secure = typeof window !== 'undefined' && window.isSecureContext;
  const canCopy = secure && !!navigator.clipboard?.write && typeof ClipboardItem !== 'undefined';
  const canShare = secure && !!file && !!navigator.canShare?.({ files: [file] });
  const save = () => {
    if (img) downloadBlob(img.blob, fileName);
  };
  const copy = async () => {
    if (!img) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': img.blob })]);
      toast({ tone: 'success', title: '已复制，到微信里粘贴发送' });
    } catch {
      toast({ tone: 'error', title: '没复制成', body: '请点「保存图片」，再在微信里发' });
    }
  };
  const share = async () => {
    if (!file) return;
    try {
      await navigator.share({ files: [file], title: sheet?.title });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast({ tone: 'error', title: '没分享成', body: '请点「保存图片」，再在微信里发' });
    }
  };
  return (
    <Dialog
      open={booking !== null}
      onClose={onClose}
      title={booking ? `确认单 · ${booking.teamName}` : '确认单'}
      description="照这张预订现在的内容生成；改了预订再打开会重新生成"
      width="max-w-lg"
      footer={
        <>
          <Button onClick={onClose}>关闭</Button>
          {canShare && (
            <Button onClick={() => void share()} data-testid="group-confirm-share">
              分享
            </Button>
          )}
          {canCopy && (
            <Button disabled={!img} onClick={() => void copy()} data-testid="group-confirm-copy">
              复制图片
            </Button>
          )}
          <Button variant="primary" disabled={!img} onClick={save} data-testid="group-confirm-save">
            保存图片
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        {err ? (
          <Notice tone="error" title={err} />
        ) : img && sheet ? (
          <img src={img.url} alt={sheetText(sheet)} className="w-full rounded-md border border-line" data-testid="group-confirm-image" />
        ) : (
          <Skeleton className="h-96" />
        )}
        <p className="text-[12.5px] text-ink-3">保存以后在微信里发给负责人{!secure && '；这台电脑走的是局域网地址，复制、分享用不了'}</p>
      </div>
    </Dialog>
  );
}
