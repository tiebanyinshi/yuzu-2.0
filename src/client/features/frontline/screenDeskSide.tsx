// 大屏新版（ScreenDeskPage）右边一栏：刚刚、这块屏（状态、几样要常看的、F 键动作）、这块屏的操作记录。只画；动作由页面给。
import { cn, formatTime } from '../../lib/utils';
import { Kbd } from '../../components/ui';

export type Recent = { id: number; at: number; tone: 'ok' | 'err' | 'wait'; title: string; sub?: string };
/** 一个动作：键、名字；soon = 暂未开放（照样能点，点了提示）；off = 这会儿不能做（灰着，写原因） */
export type Act = { key: string; name: string; run: () => void; soon?: boolean; off?: string | false };

const card = 'rounded-[14px] border border-line bg-card px-4 py-3';

export function RecentCard({ recent }: { recent: Recent[] }) {
  const [top, ...older] = recent;
  const at = (r: Recent) => <span className="num mr-1.5 text-[12px] text-ink-3">{formatTime(new Date(r.at).toISOString())}</span>;
  return (
    <div className={cn(card, top?.tone === 'wait' && 'border-yuzu-deep')} data-testid="screens-recent">
      <h2 className="mb-1 text-[13px] font-bold">刚刚</h2>
      {!top && <p className="text-[12.5px] text-ink-3">还没有操作。选一块屏按 F 键，做完写在这里。</p>}
      {top && (
        <p className="text-[13px]">
          {at(top)}
          <b className={top.tone === 'err' ? 'text-clay' : top.tone === 'wait' ? 'text-yuzu-deep' : 'text-ink'}>{top.title}</b>
          {top.sub && <span className="block text-[12.5px] text-ink-2">{top.sub}</span>}
        </p>
      )}
      {older.map((r) => (
        <p key={r.id} className={cn('mt-1.5 border-t border-dashed border-line pt-1.5 text-[13px]', r.tone === 'err' && 'text-clay')}>
          {at(r)}
          {r.title}
        </p>
      ))}
    </div>
  );
}

export function ScreenCard({
  name,
  where,
  status,
  tone,
  facts,
  acts,
  readOnly,
}: {
  name: string;
  where: string;
  status: string;
  tone: 'ok' | 'warn' | 'bad';
  facts: [string, string][];
  acts: Act[];
  readOnly?: string;
}) {
  return (
    <div className={card} data-testid="screens-detail">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-[12.5px] font-bold text-ink-3">这块屏</span>
        <span
          className={cn('rounded-full px-2 py-0.5 text-[12px] font-bold', tone === 'ok' ? 'bg-pine-tint text-pine' : tone === 'warn' ? 'bg-ember-soft text-ember-deep' : 'bg-clay-soft text-clay')}
          data-testid="screens-detail-status"
        >
          {status}
        </span>
      </div>
      <p className="mt-1 text-[17px] font-bold">{name}</p>
      <p className="text-[12.5px] text-ink-3">
        {where}
        {readOnly && <b className="ml-1 text-clay">· {readOnly}</b>}
      </p>
      <dl className="mt-2 grid grid-cols-[5.5em_minmax(0,1fr)] gap-x-2 gap-y-1 text-[13px]" data-testid="screens-facts">
        {facts.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink-3">{k}</dt>
            <dd className="min-w-0 font-semibold break-words text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-2.5 flex flex-wrap gap-1.5" data-testid="screens-acts">
        {acts.map((a) => (
          <button
            key={a.key}
            type="button"
            onClick={a.run}
            title={a.soon ? '暂未开放' : a.off || undefined}
            aria-disabled={!!a.off}
            className={cn(
              'flex min-h-9 items-center gap-1.5 rounded-[10px] border px-2.5 text-left text-[13px] font-semibold',
              a.off ? 'border-line bg-paper-2 text-ink-4' : 'border-line bg-paper-2 text-ink hover:border-line-strong',
              a.soon && 'text-ink-3',
            )}
            data-testid={`screens-act-${a.key}`}
          >
            <Kbd>{a.key}</Kbd> {a.name}
            {a.soon && <span className="text-[12px] font-normal">（暂未开放）</span>}
            {a.off && <span className="text-[12px] font-normal">（{a.off}）</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 这块屏的操作记录（谁、几点、做了什么）：柚子还没有记，暂未开放；叫号记录是现成的（在「上钟播报」里） */
export function LogCard({ note }: { note: string }) {
  return (
    <div className={card} data-testid="screens-log">
      <h2 className="mb-1 text-[13px] font-bold">这块屏的操作记录</h2>
      <p className="text-[12.5px] text-ink-3">暂未开放。{note}</p>
    </div>
  );
}

export function HintCard({ text }: { text: string }) {
  return (
    <div className="rounded-[14px] border border-dashed border-line-strong bg-card px-3.5 py-3 text-[12.5px] text-ink-3" data-testid="screens-hint-card">
      {text}
    </div>
  );
}
