// ERP 各页标题、表单、弹窗里反复用到的小块：带返回箭头的标题、弹窗底部的一对按钮、下拉选项。

import type { ComponentProps, ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router';
import { Button, Field, Input, MoneyInput, Textarea } from '../../components/ui';

/** 子页的标题：左边一个返回箭头；back 是读屏念的「返回…」 */
export function BackTitle({ to, back, title }: { to: string; back: string; title: ReactNode }) {
  return (
    <span className="flex items-center gap-2.5">
      <Link to={to} className="tap relative -ml-1 flex size-8 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink" aria-label={back}>
        <ArrowLeft className="size-[18px]" />
      </Link>
      {title}
    </span>
  );
}

/** 页头右侧的「回到…」 */
export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} className="flex items-center gap-1 text-[13px] font-semibold text-ink-3 hover:text-ink">
      <ArrowLeft className="size-4" />
      {label}
    </Link>
  );
}

/** 弹窗底部的一对按钮：左边取消，右边办这件事的那个。提交的时候取消也锁着；关掉弹窗不影响正在办的给 keepCancel */
export function DialogActions({
  onCancel,
  cancelLabel = '取消',
  cancelVariant = 'ghost',
  keepCancel,
  busy,
  disabled,
  danger,
  icon,
  onConfirm,
  testId,
  confirmLabel,
}: {
  onCancel: () => void;
  cancelLabel?: ReactNode;
  cancelVariant?: 'ghost' | 'secondary';
  /** 提交的时候也能点取消 */
  keepCancel?: boolean;
  busy?: boolean;
  disabled?: boolean;
  /** 作废、撤回、终止这类：右边的按钮用红色 */
  danger?: boolean;
  icon?: ReactNode;
  onConfirm: () => unknown;
  /** 右边按钮的 data-testid */
  testId?: string;
  confirmLabel: ReactNode;
}) {
  return (
    <>
      <Button variant={cancelVariant} onClick={onCancel} disabled={busy && !keepCancel}>
        {cancelLabel}
      </Button>
      <Button variant={danger ? 'danger' : 'primary'} icon={icon} loading={busy} disabled={disabled} onClick={() => void onConfirm()} data-testid={testId}>
        {confirmLabel}
      </Button>
    </>
  );
}

/** 表单里的一格：label、hint 这几样写在格子上，其余都给里面的输入框；改了的文字直接给 onValue */
type FieldProps<P> = Omit<P, 'id' | 'onChange' | 'ref'> &
  Pick<ComponentProps<typeof Field>, 'label' | 'hint' | 'error' | 'aside'> & {
    id: string;
    onValue: (text: string) => void;
    /** 格子本身的 class（占几列）；className 是输入框的 */
    fieldClassName?: string;
  };

/** 一行文字 */
export function TextField({ label, hint, error, aside, fieldClassName, id, onValue, ...input }: FieldProps<ComponentProps<typeof Input>>) {
  return (
    <Field label={label} hint={hint} error={error} aside={aside} htmlFor={id} className={fieldClassName}>
      <Input id={id} onChange={(e) => onValue(e.target.value)} {...input} />
    </Field>
  );
}

/** 金额 */
export function MoneyField({ label, hint, error, aside, fieldClassName, id, onValue, ...input }: FieldProps<ComponentProps<typeof MoneyInput>>) {
  return (
    <Field label={label} hint={hint} error={error} aside={aside} htmlFor={id} className={fieldClassName}>
      <MoneyInput id={id} onChange={(e) => onValue(e.target.value)} {...input} />
    </Field>
  );
}

/** 几行文字 */
export function AreaField({ label, hint, error, aside, fieldClassName, id, onValue, ...input }: FieldProps<ComponentProps<typeof Textarea>>) {
  return (
    <Field label={label} hint={hint} error={error} aside={aside} htmlFor={id} className={fieldClassName}>
      <Textarea id={id} onChange={(e) => onValue(e.target.value)} {...input} />
    </Field>
  );
}

/** 前面带勾选框的一行字；className 换这一行的排法 */
export function CheckLine({
  checked,
  onChange,
  disabled,
  className = 'flex cursor-pointer items-center gap-2 text-[13px] font-semibold text-ink-2',
  label,
  testId,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  className?: string;
  label: ReactNode;
  testId?: string;
}) {
  return (
    <label className={className}>
      <input type="checkbox" className="size-4 accent-[var(--color-pine)]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      {label}
    </label>
  );
}

/** 下拉选项：一组有编号有名称的（部门、供应商、经办人、仓库）。text 换显示的写法，例如前面带编码 */
export function RowOptions<T extends { id: number; name: string }>({ rows = [], text }: { rows?: readonly T[]; text?: (row: T) => string }) {
  return rows.map((r) => (
    <option key={r.id} value={r.id}>
      {text ? text(r) : r.name}
    </option>
  ));
}

/** RowOptions 的 text：编码 · 名称 */
export const codeAndName = (r: { code: string; name: string }) => `${r.code} · ${r.name}`;

/** 下拉选项：一组固定的值（付款方式、单据状态），名称在 labels 里查；不给 labels 就显示值本身 */
export function ValueOptions<K extends string | number>({ values = [], labels }: { values?: readonly K[]; labels?: Readonly<Record<K, string>> | ((value: K) => string) }) {
  return values.map((v) => (
    <option key={v} value={v}>
      {!labels ? v : typeof labels === 'function' ? labels(v) : labels[v]}
    </option>
  ));
}
