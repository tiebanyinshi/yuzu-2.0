/**
 * 一线工作台右栏与底部几页共用的几块（只管显示）：「刚刚」、选中那一条的明细行与动作键、这一页的规矩、「结果待确认」的小框。
 * 动作都在各页面里，按钮等于按对应的键；各页面自己的内容当参数传进来。
 */
import type { ReactNode } from 'react';
import { cn, formatTime } from '../../lib/utils';
import { pressKey } from './deskKit';
import { Kbd } from '../../components/ui';

/** 右栏一块的框 */
export const SIDE_BOX = 'rounded-[14px] border border-line bg-card px-4 py-3';

type Tone = 'ok' | 'warn' | 'error';
/** 「刚刚」那一块的框色：没做成的红，其余黄 */
export const recentTone = (tone: Tone) => (tone === 'error' ? 'border-clay bg-clay-soft' : 'border-yuzu bg-yuzu-soft/40');

/** 「刚刚」还没有东西时：写清做了什么以后会写在这里 */
export function RecentEmpty({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <div className={SIDE_BOX} data-testid={testId}>
      <h2 className="text-[13px] font-bold">刚刚</h2>
      <p className="mt-0.5 text-[12.5px] text-ink-3">{children}</p>
    </div>
  );
}

/** 「刚刚」里最近的一条：几点（给了 at 才写）、做了什么、补一句、点一下选中哪一个 */
export function RecentText({ tone, at, title, body, bodyClass, pick }: { tone: Tone; at?: number; title: string; body?: string; bodyClass?: string; pick?: string | null }) {
  return (
    <>
      <span className={cn('text-[12px] font-semibold', tone === 'error' ? 'text-clay' : 'text-yuzu-deep')}>刚刚{at !== undefined && ` · ${formatTime(new Date(at).toISOString())}`}</span>
      <span className="mt-0.5 block text-[13.5px] font-bold text-ink">{title}</span>
      {body && <span className={cn('mt-0.5 block text-[12.5px] text-ink-2', bodyClass)}>{body}</span>}
      {pick && <span className="mt-1 block text-[12px] font-semibold text-yuzu-deep">点这里选中 {pick}</span>}
    </>
  );
}

/** 明细里的一行（放在两列的 dl 里） */
export function SideRow({ k, children }: { k: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{k}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </>
  );
}

/** 选中那一条下面的一排动作键：按钮等于按那个键；做不了的灰着，鼠标停上去写为什么 */
export function SideActs({ acts, testId }: { acts: { key: string; label?: string; name: string; on: boolean; why?: string }[]; testId: string }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5" data-testid={testId}>
      {acts.map((a) => (
        <button
          key={a.key}
          type="button"
          title={a.on ? undefined : a.why}
          onClick={() => pressKey(a.key)}
          className={cn(
            'tap relative flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-2.5 text-[12.5px] font-semibold',
            a.on ? 'text-ink-2 hover:border-line-strong' : 'text-ink-4',
          )}
        >
          <Kbd>{a.label ?? a.key}</Kbd> {a.name}
        </button>
      ))}
    </div>
  );
}

/** 这一页的规矩：收起来，点开看；count 是写在标题上的条数（下面另接一段时一起算） */
export function RulesBox({ testId, rules, count = rules.length, children }: { testId: string; rules: readonly string[]; count?: number; children?: ReactNode }) {
  return (
    <details className={SIDE_BOX} data-testid={testId}>
      <summary className="cursor-pointer text-[13px] font-bold">
        这一页的规矩 <span className="font-normal text-ink-3">{count} 条，点开看</span>
      </summary>
      <ol className="mt-1.5 grid list-decimal gap-1 pl-5 text-[12.5px] text-ink-2">
        {rules.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ol>
      {children}
    </details>
  );
}

/** 右下「结果待确认」：哪一笔没收到结果、处理完之前不能做什么；下面放 PendingPanel */
export function PendingBox({ testId, what, note, children }: { testId: string; what: string; note: string; children: ReactNode }) {
  return (
    <div className="max-h-[45vh] overflow-y-auto rounded-[14px] border border-yuzu bg-card px-3.5 py-3 shadow-lift" data-testid={testId}>
      <p className="text-[14px] font-bold">结果待确认 · {what}</p>
      <p className="mb-2 text-[12.5px] text-ink-2">网络断了，没收到结果。原编号已存在本机；{note}</p>
      {children}
    </div>
  );
}

/** 「结果待确认」收起来以后留的一行：点了再打开 */
export function PendingReopen({ testId, onClick, className, children }: { testId: string; onClick: () => void; className?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn('tap relative w-full rounded-[14px] border border-yuzu bg-yuzu-soft/40 px-3.5 py-2 text-left text-[13px] font-semibold', className)}
      data-testid={testId}
    >
      {children}
    </button>
  );
}
