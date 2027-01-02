// 写操作失败纯弹窗（店主 2027-01-02）：
// 平时网络抖动不反复弹横幅；一旦下单、结账、上钟、加钟、呼叫等写动作执行失败或结果未确认，
// 立即在页面上方居中弹出醒目纯弹窗（无提示音、不自动消失），直到员工手动点「我知道了」或后续提交成功。
// 外层点击穿透，避免挡住页面上现成的「原样重新提交 / 查回结果 / 确认作废」操作区。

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

  // 按 Esc 优先关掉本弹窗（不穿透误清空点单菜篮）；若有更上层全屏模态框则交给模态框
  useEffect(() => {
    if (!failure) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      dismissActionFailure(failure.id);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [failure]);

  if (!failure || conn.state === 'upgrading' || path.startsWith('/print')) return null;

  const uncertain = failure.kind === 'uncertain';
  return (
    <div className="pointer-events-none fixed inset-x-0 top-4 z-[85] flex justify-center px-4 print:hidden">
      <div
        role="alertdialog"
        aria-live="assertive"
        aria-labelledby="action-failure-title"
        aria-describedby="action-failure-detail"
        data-testid="action-failure-dialog"
        data-kind={failure.kind}
        className={cn('pointer-events-auto w-full max-w-[460px] animate-dialog-in rounded-xl border-2 bg-card p-4 text-ink shadow-pop', uncertain ? 'border-ember' : 'border-clay')}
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
          <Button size="sm" variant={uncertain ? 'secondary' : 'primary'} onClick={() => dismissActionFailure(failure.id)} data-testid="action-failure-dismiss">
            我知道了
          </Button>
        </div>
      </div>
    </div>
  );
}
