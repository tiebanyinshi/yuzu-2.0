// 发卡台 / 收银台页头的图标工具（8.2.33，docs/V8233_DESK_LAYOUT.md）：原来横铺的文字按钮收成一排图标——
// 24px 图标、36px 热区，停上去或 Tab 聚焦显示全名；有计数的挂右上角小角标，红色只给要马上处理的（异常待办、高风险）。
// 只改样子：testid、aria-label（= 原按钮文字）、点击行为、开关态（aria-pressed）都照旧。
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Tip } from '../../components/Tip';
import { cn } from '../../lib/utils';

export interface DeskToolProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  icon: ReactNode;
  /** 角标数字：0 或不传不显示 */
  count?: number;
  /** urgent：红（要马上处理）；notice：黄（提醒） */
  countTone?: 'urgent' | 'notice';
  countTestId?: string;
  /** 打开中的开关（补录纸质单、补单）：图标按钮整块高亮 */
  active?: boolean;
  /** 快捷键：写进提示里 */
  kbd?: string;
}

export const DeskTool = forwardRef<HTMLButtonElement, DeskToolProps>(function DeskTool({ label, icon, count, countTone = 'notice', countTestId, active, kbd, className, ...rest }, ref) {
  return (
    <Tip label={kbd ? `${label}（${kbd}）` : label}>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        className={cn(
          'tap relative inline-flex size-9 shrink-0 items-center justify-center rounded-md transition-[background-color,color,transform] duration-150 active:scale-[0.92] [&_svg]:size-6 [&_svg]:stroke-[1.7]',
          active ? 'bg-yuzu text-ink hover:bg-yuzu-hover' : 'text-ink-2 hover:bg-paper-2 hover:text-ink',
          className,
        )}
        {...rest}
      >
        {icon}
        {!!count && count > 0 && (
          <span
            className={cn(
              'num absolute -top-1 -right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[12px] leading-none font-bold ring-2 ring-paper',
              countTone === 'urgent' ? 'bg-clay text-white' : 'bg-yuzu text-ink',
            )}
            data-testid={countTestId}
          >
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>
    </Tip>
  );
});

/** 一排图标工具：组与组之间一道细竖线 */
export function DeskToolbar({ children }: { children: ReactNode }) {
  return (
    <div role="toolbar" aria-label="工具" className="flex max-w-full min-w-0 flex-wrap items-center gap-0.5 md:shrink-0" data-testid="desk-tools">
      {children}
    </div>
  );
}

export function ToolDivider() {
  return <span aria-hidden className="mx-1 h-5 w-px bg-line" />;
}
