// 选员工、选物料、选供应商共用的外壳：一个像下拉框的按钮，点开是弹窗；弹窗顶上「现在是谁 / 不选了」那一条（docs/DESIGN.md「公共部件」）。

import { ChevronDown } from 'lucide-react';
import { cn } from '../lib/utils';
import { Button } from './ui';

export interface PickButtonProps {
  testId?: string;
  className?: string;
  disabled?: boolean;
  /** 读屏念的名称；外面有 <label htmlFor> 的给 id 就行 */
  label?: string;
  id?: string;
  /** 放在 <form> 里、提交时照 FormData 取的 */
  name?: string;
  /** 放在 <form> 里、没选不让提交的 */
  required?: boolean;
}

export function PickButton({
  shown,
  sub,
  faint,
  value,
  onOpen,
  testId,
  className,
  disabled,
  label,
  id,
  name,
  required,
}: PickButtonProps & {
  shown: string;
  /** 名称后面的小灰字 */
  sub?: string | null | false;
  /** 还没选：写灰的 */
  faint?: boolean;
  value: number | string;
  onOpen: () => void;
}) {
  return (
    <>
      <button
        type="button"
        id={id}
        disabled={disabled}
        onClick={onOpen}
        aria-haspopup="dialog"
        aria-label={label && `${label}：${shown}`}
        aria-describedby={id && `${id}-chosen`}
        className={cn(
          'tap relative flex h-10 min-w-0 items-center gap-2 rounded-md border border-line-strong bg-card px-3.5 text-left text-[14px] text-ink transition-[border-color] hover:border-ink-4 disabled:bg-paper-2 disabled:text-ink-3',
          className,
        )}
        data-testid={testId}
        data-value={value}
      >
        <span id={id && `${id}-chosen`} className={cn('min-w-0 flex-1 truncate', faint && 'text-ink-4')}>
          {shown}
          {sub && <span className="ml-1 text-[12.5px] text-ink-3">{sub}</span>}
        </span>
        <ChevronDown className="size-4 shrink-0 text-ink-3" aria-hidden />
      </button>
      {/* 表单取值、「没选不让提交」靠这个看不见的框，和原生下拉一样由浏览器提示 */}
      {(name || required) && (
        <input
          name={name}
          value={value}
          required={required}
          disabled={disabled}
          onChange={() => undefined}
          tabIndex={-1}
          aria-hidden
          className="pointer-events-none absolute size-px! border-0! p-0! opacity-0"
        />
      )}
    </>
  );
}

/** 弹窗顶上那一条：现在选的是谁，右边是「不选了」 */
export function PickedBar({ text, sub, clearText, onClear, testId }: { text: string; sub?: string | null | false; clearText: string; onClear: () => void; testId?: string }) {
  return (
    <div className="flex items-center gap-3 rounded-lg bg-paper-2 py-1.5 pr-1.5 pl-4 text-[13.5px]">
      <span className="min-w-0 flex-1 truncate text-ink-2">
        现在是 <span className="font-semibold text-ink">{text}</span>
        {sub && <span className="ml-1.5 text-[12.5px] text-ink-3">{sub}</span>}
      </span>
      <Button size="sm" variant="ghost" onClick={onClear} data-testid={testId}>
        {clearText}
      </Button>
    </div>
  );
}
