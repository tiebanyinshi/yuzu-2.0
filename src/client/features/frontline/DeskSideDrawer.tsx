/**
 * 房态 / 休闲娱乐工作台的响应式右栏（店主 2026-12-31 确认方案 A）：
 *   · 宽屏与平板横屏（>= 1024px，lg:）：照旧右侧常驻分栏；
 *   · 平板竖屏与窄屏（< 1024px）：点选房间 / 台位后在 <main> 内从右侧滑出抽屉，不把详情压到房卡最底下，
 *     也不遮挡页头与底部输入框 / 问答面板（不写 role="dialog"，不阻断快捷键、刷卡器与底部问答）。
 */
import { useCallback, useState, type ReactNode, type RefObject } from 'react';
import { PanelRightOpen, X } from 'lucide-react';
import { Button } from '../../components/ui';
import { autoFocusField } from '../../lib/keysMode';
import { cn } from '../../lib/utils';

/** 固定在右上角的那一列提醒此刻占多高（没有为 0）：给右栏的 inset */
export function useStackHeight() {
  const [height, setHeight] = useState(0);
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const read = () => setHeight(el.offsetHeight);
    const watch = new ResizeObserver(read);
    watch.observe(el);
    read();
    return () => (watch.disconnect(), setHeight(0));
  }, []);
  return [ref, height] as const;
}

export function DeskSideDrawer({
  open,
  onClose,
  title,
  testId,
  widthClass = 'lg:w-[clamp(290px,34cqw,420px)]',
  returnFocusTo,
  inset = 0,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  testId: string;
  widthClass?: string;
  /** 关掉抽屉后在带键盘的设备上把光标还给底部输入框；iPad（noKeys）上不自动放光标 */
  returnFocusTo?: RefObject<HTMLInputElement | null>;
  /** 右上角固定着的提醒占多高：右栏往下让这么多，不让它盖住房号和主按钮（试营业前排查，2026-12-31：iPad 上来了新单，点了房按不到「清洁完成」） */
  inset?: number;
  children: ReactNode;
}) {
  const close = () => {
    onClose();
    autoFocusField(returnFocusTo?.current);
  };
  return (
    <>
      {open && <div className="absolute inset-0 z-20 animate-fade bg-ink/25 lg:hidden" aria-hidden="true" onClick={close} data-testid={`${testId}-backdrop`} />}
      <aside
        className={cn(
          'min-h-0 flex-col lg:static lg:z-auto lg:flex lg:shrink-0 lg:border-0 lg:bg-transparent lg:shadow-none',
          widthClass,
          open ? 'animate-sheet-in absolute inset-y-0 right-0 z-30 flex w-[min(440px,100%)] max-w-full border-l border-line-strong bg-paper shadow-pop lg:animate-none' : 'hidden',
        )}
        style={inset > 0 ? { paddingTop: inset + 8 } : undefined}
        data-testid={testId}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-paper-2 px-4 py-2.5 lg:hidden" data-testid={`${testId}-header`}>
          <span className="min-w-0 truncate text-[13.5px] font-bold text-ink">{title}</span>
          <Button size="sm" variant="quiet" icon={<X className="size-4" aria-hidden />} onClick={close} className="shrink-0" data-testid={`${testId}-close`}>
            关闭
          </Button>
        </div>
        <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 lg:p-0">{children}</div>
      </aside>
    </>
  );
}

/** 窄屏（< 1024px）页头的侧栏开关按钮：收起抽屉后可随时一键打开查看详情、技师牌或进行中的登记 */
export function DeskSideToggle({ label, active, onClick, testId }: { label: string; active?: boolean; onClick: () => void; testId: string }) {
  return (
    <Button size="sm" variant={active ? 'primary' : 'secondary'} icon={<PanelRightOpen className="size-4" aria-hidden />} onClick={onClick} className="shrink-0 lg:hidden" data-testid={testId}>
      {label}
    </Button>
  );
}
