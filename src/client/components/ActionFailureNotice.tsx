// 写操作失败纯弹窗（店主 2027-01-02）：
// 平时网络抖动不反复弹横幅；一旦下单、结账、上钟、加钟、呼叫等写动作执行失败或结果未确认，
// 立即在页头下方居中弹出醒目纯弹窗（无提示音、不自动消失），直到员工手动点「我知道了」或该笔操作被查回/重提解决。
// 电子菜单（/emenu）已有独立的双语全屏待确认弹窗，不重复叠盖；除「我知道了」按钮外其余区域点击穿透，不遮挡顶栏与页内重试操作。

import { useEffect } from 'react';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { clearActionFailure, dismissActionFailure, useActionFailure } from '../lib/actionFailure';
import { useConnection } from '../lib/connection';
import { cn } from '../lib/utils';
import { Button } from './ui';

export function ActionFailureNotice({ path }: { path: string }) {
  const failure = useActionFailure();
  const conn = useConnection();

  // 切到别的页面时清掉上一页残留的失败弹窗
  useEffect(() => {
    clearActionFailure();
  }, [path]);

  // 电子菜单有自己的双语弹窗（与 RepeatOrderAsk.tsx 一致）；打印页和系统升级锁屏期不叠盖
  if (!failure || conn.state === 'upgrading' || path.startsWith('/print') || path.startsWith('/emenu')) return null;

  const uncertain = failure.kind === 'uncertain';
  return (
    <div className="pointer-events-none fixed inset-x-0 top-16 z-[85] flex justify-center px-4 print:hidden">
      <div
        role="alertdialog"
        aria-live="assertive"
        aria-labelledby="action-failure-title"
        aria-describedby="action-failure-detail"
        data-testid="action-failure-dialog"
        data-kind={failure.kind}
        className={cn('pointer-events-none w-full max-w-[460px] animate-dialog-in rounded-xl border-2 bg-card p-4 text-ink shadow-pop', uncertain ? 'border-ember' : 'border-clay')}
      >
        <div className="flex items-start gap-3">
          <span className={cn('mt-0.5 grid size-9 shrink-0 place-items-center rounded-full', uncertain ? 'bg-ember-soft text-ember-deep' : 'bg-clay/15 text-clay')}>
            {uncertain ? <TriangleAlert className="size-5" aria-hidden="true" /> : <CircleAlert className="size-5" aria-hidden="true" />}
          </span>
          <div className="min-w-0 flex-1">
            <p id="action-failure-title" className={cn('text-[16px] font-bold', uncertain ? 'text-ember-deep' : 'text-clay')}>
              {failure.title}
            </p>
            <p id="action-failure-detail" className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">
              {failure.detail}
            </p>
          </div>
        </div>
        <div className="mt-3.5 flex justify-end">
          <Button size="sm" variant={uncertain ? 'secondary' : 'primary'} className="pointer-events-auto" onClick={() => dismissActionFailure(failure.id)} data-testid="action-failure-dismiss">
            我知道了
          </Button>
        </div>
      </div>
    </div>
  );
}
