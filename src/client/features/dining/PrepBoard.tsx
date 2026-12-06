// 备菜到期倒计时（8.4.2，店主 2026-12-06，docs/KITCHEN_OVERVIEW.md 第 2.4 节）：一格一样备菜，按最早那一批剩下的时间上色——
// 还早松林绿、剩不到四分之一柚黄、过期陶土红（只在屏幕上变红，不发通知）；格子下面一根细条是剩下的比例。
// 点一格：做好一批 / 这几批用完了、倒掉了（倒掉自动记一条损耗）。写入带操作编号，没收到结果原样重发一次；不做乐观更新。

import { useState } from 'react';
import { CircleCheck, Clock3, Plus, Trash2 } from 'lucide-react';
import { prepRemainingMinutes, prepRemainingText, prepState, shelfText, type PrepBatch, type PrepItem, type PrepState } from '@shared/kitchen-waste';
import { api, errorMessage, isRejected, UncertainError } from '../../lib/api';
import { cn, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { Button } from '../../components/ui';
import { useToast } from '../../components/Toast';

const STYLE: Record<PrepState | 'idle', { tile: string; text: string; bar: string }> = {
  fresh: { tile: 'border-pine/40 bg-pine-tint', text: 'text-pine', bar: 'bg-pine' },
  soon: { tile: 'border-yuzu bg-yuzu-soft', text: 'text-ink', bar: 'bg-yuzu' },
  expired: { tile: 'border-clay bg-clay-soft', text: 'text-clay', bar: 'bg-clay' },
  idle: { tile: 'border-line bg-paper-2', text: 'text-ink-3', bar: 'bg-ink-4' },
};

const leftRatio = (b: PrepBatch, now: number) => Math.max(0, Math.min(1, prepRemainingMinutes(b, now) / b.shelfMinutes));

/** 同一个编号原样再发一次（没收到结果时） */
async function postTwice<T>(url: string, body: unknown): Promise<T> {
  try {
    return await api.post<T>(url, body);
  } catch (e) {
    if (!(e instanceof UncertainError)) throw e;
    return api.post<T>(url, body);
  }
}

export function PrepBoard({ items, now, onChange }: { items: PrepItem[]; now: number; onChange: (next: PrepItem[]) => void }) {
  const [openId, setOpenId] = useState<number | null>(null);
  const current = items.find((p) => p.id === openId) ?? null;
  return (
    <>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2.5 sm:gap-3" data-testid="prep-board">
        {items.map((p) => {
          const first = p.open[0];
          const st = first ? prepState(first, now) : 'idle';
          const s = STYLE[st];
          const left = first ? prepRemainingMinutes(first, now) : null;
          return (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => setOpenId(p.id)}
                className={cn(
                  'tap flex min-h-[88px] w-full touch-manipulation flex-col items-start gap-1.5 rounded-[12px] border-2 px-3 pt-2.5 pb-2 text-left transition-colors active:scale-[0.97]',
                  s.tile,
                  st === 'expired' && 'motion-safe:animate-pulse',
                )}
                aria-label={`${p.name}：${first ? `${prepRemainingText(left!)}，共 ${p.open.length} 批` : '没有在用的'}，点开记做好一批、用完或倒掉`}
                data-testid={`prep-${p.id}`}
                data-state={st}
              >
                <span className="flex w-full items-center gap-1.5">
                  <span className="truncate text-[14px] font-bold text-ink">{p.name}</span>
                  {p.open.length > 1 && <span className="num ml-auto rounded-full bg-ink/8 px-1.5 text-[12px] text-ink-2">{p.open.length}</span>}
                </span>
                <span className={cn('num text-[13px] font-semibold', s.text)}>{left === null ? `能放 ${shelfText(p.shelfMinutes)}` : prepRemainingText(left)}</span>
                <span className="mt-auto h-1.5 w-full overflow-x-clip rounded-full bg-ink/8" aria-hidden>
                  {first && <span className={cn('block h-full origin-left rounded-full', s.bar)} style={{ transform: `scaleX(${leftRatio(first, now)})` }} />}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <PrepDialog item={current} now={now} onClose={() => setOpenId(null)} onChange={onChange} />
    </>
  );
}

function PrepDialog({ item, now, onClose, onChange }: { item: PrepItem | null; now: number; onClose: () => void; onChange: (next: PrepItem[]) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (tag: string, url: string, body: unknown, done: string) => {
    setBusy(tag);
    try {
      onChange(await postTwice<PrepItem[]>(url, body));
      toast({ tone: 'success', title: done });
    } catch (e) {
      if (isRejected(e) && e.code === 'PREP_CLOSED') {
        try {
          onChange(await api.get<PrepItem[]>('/api/kitchen/prep'));
        } catch {
          // 等下一次轮询
        }
        toast({ tone: 'info', title: errorMessage(e) });
        return;
      }
      toast({
        tone: 'error',
        title: e instanceof UncertainError ? '不确定记上没有' : '没记上',
        body: e instanceof UncertainError ? '网络恢复后这一格会按服务端的结果刷新；看到已经记上就不要再点' : errorMessage(e),
      });
    } finally {
      setBusy(null);
    }
  };

  if (!item) return null;
  return (
    <Dialog
      open
      onClose={onClose}
      title={item.name}
      description={`做好以后能放 ${shelfText(item.shelfMinutes)}`}
      footer={
        <div className="flex w-full justify-end">
          <Button
            variant="primary"
            size="lg"
            icon={<Plus className="size-5" aria-hidden />}
            loading={busy === 'make'}
            onClick={() => void run('make', `/api/kitchen/prep/${item.id}/batches`, { clientKey: uuid() }, `记下了：${item.name}做好一批`)}
            data-testid="prep-make"
          >
            做好一批
          </Button>
        </div>
      }
    >
      {item.open.length === 0 ? (
        <p className="py-4 text-[13.5px] text-ink-3">现在没有在用的。做好了点「做好一批」，开始倒计时。</p>
      ) : (
        <ul className="space-y-2.5" data-testid="prep-batches">
          {item.open.map((b) => {
            const st = prepState(b, now);
            const s = STYLE[st];
            const close = (kind: 'used' | 'discarded') =>
              void run(`${kind}-${b.id}`, `/api/kitchen/prep/batches/${b.id}/close`, { clientKey: uuid(), kind }, kind === 'used' ? '记下了：用完了' : '记下了：倒掉了（记了一条损耗）');
            return (
              <li key={b.id} className={cn('flex flex-wrap items-center gap-3 rounded-[12px] border px-3 py-2.5', s.tile)} data-testid={`prep-batch-${b.id}`}>
                <Clock3 className={cn('size-5 shrink-0', s.text)} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className={cn('num block text-[15px] font-bold', s.text)}>{prepRemainingText(prepRemainingMinutes(b, now))}</span>
                  <span className="block truncate text-[12px] text-ink-3">
                    {new Date(b.madeAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} {b.madeBy} 做的
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<CircleCheck className="size-4" aria-hidden />}
                  loading={busy === `used-${b.id}`}
                  onClick={() => close('used')}
                  data-testid={`prep-used-${b.id}`}
                >
                  用完了
                </Button>
                <Button
                  size="sm"
                  variant="dangerOutline"
                  icon={<Trash2 className="size-4" aria-hidden />}
                  loading={busy === `discarded-${b.id}`}
                  onClick={() => close('discarded')}
                  data-testid={`prep-discard-${b.id}`}
                >
                  倒掉了
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
