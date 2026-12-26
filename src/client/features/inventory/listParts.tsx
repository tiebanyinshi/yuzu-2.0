// ERP 各页清单反复用到的小块：还没取到时画什么、状态胶囊、搜索框、把筛选写进网址。

import { useSearchParams } from 'react-router';
import { Search } from 'lucide-react';
import { errorMessage } from '../../lib/api';
import { cn } from '../../lib/utils';
import { Notice, Skeleton } from '../../components/ui';

/** 还没取到时画什么：取数中是占位（skeleton 给高度），出错写原因；取到了是 null，后面接 ?? 画内容 */
export const waiting = (query: { isPending: boolean; error: unknown }, skeleton: string) =>
  query.isPending ? <Skeleton className={skeleton} /> : query.error ? <Notice tone="error" title={errorMessage(query.error)} /> : null;

/** 一排状态胶囊，选一个；label 是读屏念的名字，testId 给了每个是 `${testId}-${值}` */
export function FilterChips<T extends string>({
  value,
  options,
  onChange,
  label,
  className = 'flex flex-wrap gap-1.5',
  testId,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  label?: string;
  className?: string;
  testId?: string;
}) {
  return (
    <div className={className} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn('tap relative h-8 rounded-full px-3 text-[13px] font-semibold', value === o.value ? 'bg-ink text-paper' : 'bg-paper-2 text-ink-2 hover:bg-paper-3')}
          data-testid={testId && `${testId}-${o.value}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** 筛选条上的搜索框：左边一个放大镜，窄屏撑满、电脑上最宽 20rem */
export function SearchBox({ value, onChange, placeholder, label, testId }: { value: string; onChange: (v: string) => void; placeholder: string; label: string; testId?: string }) {
  return (
    <div className="relative min-w-[200px] flex-1 md:max-w-xs">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        className="h-9 w-full rounded-md border border-line-strong bg-card pr-3 pl-9 text-[13px] outline-none focus:border-pine"
        data-testid={testId}
      />
    </div>
  );
}

/** 筛选、打开的单据写在网址里：patch 里给了值的写上、空的去掉，别的不动；不留历史记录（返回键不一格一格退筛选） */
export function useUrlPatch() {
  const [params, setParams] = useSearchParams();
  const patch = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };
  return [params, patch] as const;
}
