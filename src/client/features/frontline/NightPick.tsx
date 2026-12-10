/**
 * 店主 2026-12-10：过夜不用开关，用「不过夜」「过夜」两个标签按钮，点哪个选哪个，默认不过夜。
 * 「项目安排」每一列、康美养生「这一单」、详情里登记了的客人都用这一个。
 */
import { cn } from '../../lib/utils';

export function NightPick({
  value,
  onChange,
  label,
  disabled = false,
  small = false,
  title,
  testId,
}: {
  value: boolean;
  onChange: (overnight: boolean) => void;
  /** 读屏念的，如「第 1 位过夜」 */
  label: string;
  disabled?: boolean;
  /** 详情里一行客人用的小号 */
  small?: boolean;
  title?: string;
  /** 两个按钮各是 `${testId}-no`、`${testId}-yes` */
  testId: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex shrink-0 gap-1.5" title={title} data-testid={testId}>
      {[false, true].map((on) => {
        const picked = value === on;
        return (
          <button
            key={String(on)}
            type="button"
            role="radio"
            aria-checked={picked}
            disabled={disabled}
            onClick={() => !picked && onChange(on)}
            className={cn(
              'tap relative rounded-full border font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60',
              small ? 'h-7 px-2.5 text-[12px]' : 'h-8 px-3 text-[12.5px]',
              picked ? (on ? 'border-lake bg-lake-soft text-lake' : 'border-pine bg-pine-soft text-pine') : 'border-line bg-card text-ink-2 hover:border-line-strong',
            )}
            data-testid={`${testId}-${on ? 'yes' : 'no'}`}
          >
            {on ? '过夜' : '不过夜'}
          </button>
        );
      })}
    </div>
  );
}
