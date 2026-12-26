import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { noKeys, typesText } from '../lib/keysMode';
import { useExitGhost } from '../lib/motion';
import { cn } from '../lib/utils';
import { Button, IconButton, type ButtonProps } from './ui';

/** Esc 只关闭最上层的弹窗（例如账单抽屉上又打开了确认框时，只关确认框） */
function useEscape(onClose: () => void, enabled: boolean, panel: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!enabled) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const layers = document.querySelectorAll('[role="dialog"]');
      if (panel.current && layers.length && layers[layers.length - 1] !== panel.current) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose, enabled, panel]);
}

/**
 * 打开时把焦点移入面板，关闭时还给原来的元素。
 * iPad（lib/keysMode.ts）不把光标放进能敲字的框：data-autofocus 是输入框的只把焦点放在面板上，关窗以后也不还给输入框——
 * 放进去就弹出软键盘（店主 2026-12-15「只需要自己点击输入栏再出现这个键盘」）；按钮照样聚焦
 */
function useFocusReturn(open: boolean, panel: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => {
      const el = panel.current;
      if (el && !el.contains(document.activeElement)) {
        const first = el.querySelector<HTMLElement>('[data-autofocus]');
        (first && !(noKeys() && typesText(first)) ? first : el).focus();
      }
    }, 30);
    return () => {
      clearTimeout(t);
      if (!(noKeys() && typesText(previous))) previous?.focus?.();
    };
  }, [open, panel]);
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = 'max-w-lg',
  dismissible = true,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
  dismissible?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEscape(onClose, open && dismissible, panel);
  useFocusReturn(open, panel);
  if (!open) return null;
  return createPortal(
    <ExitLayer className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6">
      <div className="absolute inset-0 animate-fade bg-ink/30 backdrop-blur-[2px]" data-mo-out="fade" onClick={dismissible ? onClose : undefined} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-mo-out="dialog"
        className={cn('relative flex max-h-[92vh] w-full animate-dialog-in flex-col overflow-hidden rounded-t-xl border border-line bg-card shadow-pop outline-none sm:rounded-xl', width)}
      >
        <header className="flex items-start gap-4 border-b border-line px-6 pt-5 pb-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-[17px] font-bold text-ink">
              {title}
            </h2>
            {description && <p className="mt-1 text-[13px] text-ink-3">{description}</p>}
          </div>
          {dismissible && (
            <IconButton label="关闭" onClick={onClose} className="-mt-1 -mr-2">
              <X className="size-[18px]" />
            </IconButton>
          )}
        </header>
        <div className="scroll-thin flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <footer className="flex flex-wrap justify-end gap-2.5 border-t border-line bg-paper/60 px-6 py-4">{footer}</footer>}
      </div>
    </ExitLayer>,
    document.body,
  );
}

/**
 * 弹窗、抽屉的整层：关掉（这一层卸掉）时留一个影子播退场（8.0.16，lib/motion 的 useExitGhost）——
 * 遮罩淡出、面板缩回去或滑出去。影子不能点、没有 role，所以关掉以后马上能点后面的页面，Esc、焦点、浏览器用例都与原来一样。
 */
function ExitLayer({ className, children }: { className: string; children: ReactNode }) {
  const ref = useExitGhost<HTMLDivElement>();
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

/**
 * 弹窗底部的一对按钮：左边收起弹窗（一般是「取消」），右边是这一步要做的。
 * 右边按钮的属性（loading、disabled、onClick、data-testid…）直接写在这个标签上，文字写在里面；size、className 两个按钮一起用。
 */
export function DialogActions({
  onCancel,
  cancelText = '取消',
  cancelVariant = 'ghost',
  cancelDisabled,
  variant = 'primary',
  ...action
}: ButtonProps & { onCancel: () => void; cancelText?: ReactNode; cancelVariant?: ButtonProps['variant']; cancelDisabled?: boolean }) {
  return (
    <>
      <Button variant={cancelVariant} size={action.size} className={action.className} disabled={cancelDisabled} onClick={onCancel}>
        {cancelText}
      </Button>
      <Button variant={variant} {...action} />
    </>
  );
}

/** 右侧抽屉：平板上承载充值/消费流程，以及流水单据详情 */
export function Sheet({ open, onClose, children, label, width = 'w-[min(460px,100vw)]' }: { open: boolean; onClose: () => void; children: ReactNode; label: string; width?: string }) {
  const panel = useRef<HTMLDivElement>(null);
  useEscape(onClose, open, panel);
  useFocusReturn(open, panel);
  if (!open) return null;
  return createPortal(
    <ExitLayer className="fixed inset-0 z-40 flex justify-end overflow-hidden">
      <div className="absolute inset-0 animate-fade bg-ink/25" data-mo-out="fade" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        data-mo-out="sheet"
        className={cn('relative flex h-full animate-sheet-in flex-col bg-paper shadow-pop outline-none', width)}
      >
        {children}
      </div>
    </ExitLayer>,
    document.body,
  );
}
