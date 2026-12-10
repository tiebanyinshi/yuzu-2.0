// 工作台的「预览」（8.1.1 起）：照现在的草稿生成 30 分钟的预览码，平板菜单在点餐平板上打开，手机界面在手机大小的预览页上看。
// 8.4.x 从 StudioPage.tsx 搬出来（那份超过 1500 行，docs/GOVERNANCE.md）。

import { useCallback, useEffect, useState } from 'react';
import { STUDIO_SURFACE_DEFS, type StudioDoc, type StudioPreviewCode, type StudioSurface } from '@shared/studio';
import { api, errorMessage } from '../../lib/api';
import { QrCode } from '../../components/QrCode';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Skeleton } from '../../components/ui';

export function PreviewDialog({ surface, doc, onClose }: { surface: StudioSurface; doc: StudioDoc; onClose: () => void }) {
  const toast = useToast();
  const [code, setCode] = useState<StudioPreviewCode | null>(null);
  const [busy, setBusy] = useState(false);
  const make = useCallback(async () => {
    setBusy(true);
    try {
      setCode(await api.post<StudioPreviewCode>(`/api/studio/${surface}/preview-code`, { doc }));
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }, [surface, doc, toast]);
  useEffect(() => {
    void make();
    // 打开时生成一次（之后改了再点「重新生成」）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const phone = STUDIO_SURFACE_DEFS[surface].kind === 'phone';
  // 平板菜单：点餐平板打开 /emenu?studio=<码>；手机界面：在手机大小的预览页上看（登录着工作台的账号）
  const url = code ? (phone ? `${window.location.origin}/studio-preview/${surface}/${code.code}` : `${window.location.origin}/emenu?studio=${code.code}`) : '';
  return (
    <Dialog
      open
      title="预览（现在的草稿）"
      description={phone ? '在手机大小的页面上点一点：按钮、入口点了会写出「会打开哪一页」，不真的跳' : '像客人一样点一点：翻分类、加菜、开订单；预览里不能下单'}
      onClose={onClose}
    >
      <div className="space-y-3" data-testid="studio-preview">
        {!code ? (
          <Skeleton className="h-40" />
        ) : (
          <div className="flex gap-4">
            <QrCode text={url} className="size-36 shrink-0 rounded border border-line" />
            <div className="min-w-0 space-y-2 text-[12.5px] text-ink-2">
              <p>
                预览码{' '}
                <span className="font-mono text-[15px] font-bold tracking-wider text-ink" data-testid="studio-preview-code">
                  {code.code}
                </span>
                ，{new Date(code.expiresAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 前有效（30 分钟）。
              </p>
              {phone ? (
                <p>
                  在手机上看：手机浏览器登录着工作台的账号，扫左边的码，或打开 <span className="break-all font-mono text-[12px]">{url}</span>。小程序里的样子以小程序线照这份版面画的为准。
                </p>
              ) : (
                <p>
                  在真平板上看：平板登录着「点餐平板」账号，扫左边的码，或打开 <span className="break-all font-mono text-[12px]">{url}</span>
                </p>
              )}
              <div className="flex gap-2">
                <Button size="sm" variant="primary" onClick={() => window.open(url, '_blank', 'noopener')} data-testid="studio-preview-open">
                  在这台电脑上打开
                </Button>
                <Button size="sm" variant="secondary" loading={busy} onClick={() => void make()}>
                  照现在的改动重新生成
                </Button>
              </div>
            </div>
          </div>
        )}
        <p className="text-[12px] text-ink-3">预览用的是生成那一刻的草稿；之后又改了，点「照现在的改动重新生成」。</p>
      </div>
    </Dialog>
  );
}
