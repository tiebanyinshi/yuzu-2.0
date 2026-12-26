// 后台表单与清单的公共部件：弹窗底部的两个按钮、两选一的开关、下拉选项、「新建」「编辑」「往前排 / 往后排」按钮、规则卡里的一行……
import type { ReactNode } from 'react';
import { ArrowDown, ArrowUp, Download, Plus } from 'lucide-react';
import { composing } from '../../lib/keymap';
import { Dialog } from '../../components/Overlay';
import { Button, IconButton, Input, Segmented, type ButtonProps } from '../../components/ui';

/** 弹窗底部：左边取消、右边确认（请求在路上时转圈、取消点不了）。children 放在两个按钮前面，写还差什么 */
export function DialogActions({
  busy = false,
  onCancel,
  onConfirm,
  label = '保存',
  cancelLabel = '取消',
  cancelDisabled = busy,
  cancelVariant = 'ghost',
  disabled,
  danger,
  size,
  testId,
  children,
}: {
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  label?: ReactNode;
  cancelLabel?: string;
  /** 请求在路上也能关的弹窗给 false */
  cancelDisabled?: boolean;
  /** 取消带描边的给 secondary */
  cancelVariant?: 'ghost' | 'secondary';
  disabled?: boolean;
  danger?: boolean;
  size?: 'lg';
  /** 右边那个按钮的 data-testid */
  testId?: string;
  children?: ReactNode;
}) {
  return (
    <>
      {children}
      <Button variant={cancelVariant} onClick={onCancel} disabled={cancelDisabled}>
        {cancelLabel}
      </Button>
      <Button variant={danger ? 'danger' : 'primary'} size={size} loading={busy} disabled={disabled} onClick={() => onConfirm()} data-testid={testId}>
        {label}
      </Button>
    </>
  );
}

/** 两选一的开关：页面里记的是真假，on / off 是两边的字；offFirst 时「否」那一格排在前面 */
export function OnOffSwitch({
  value,
  onChange,
  ariaLabel,
  on = '启用',
  off = '停用',
  offFirst,
  disabled,
  size,
  className,
}: {
  value: boolean;
  onChange: (on: boolean) => void;
  ariaLabel?: string;
  on?: ReactNode;
  off?: ReactNode;
  offFirst?: boolean;
  disabled?: boolean;
  size?: 'sm';
  className?: string;
}) {
  const options = [
    { value: 'on', label: on, disabled },
    { value: 'off', label: off, disabled },
  ];
  return <Segmented size={size} className={className} ariaLabel={ariaLabel} value={value ? 'on' : 'off'} onChange={(v) => onChange(v === 'on')} options={offFirst ? options.reverse() : options} />;
}

/** 下拉框里的一串选项：每一项给 [值, 字] */
export const optionList = <T,>(list: readonly T[], of: (item: T) => readonly [value: string | number, label: ReactNode]) =>
  list.map((item) => {
    const [value, label] = of(item);
    return (
      <option key={value} value={value}>
        {label}
      </option>
    );
  });

/** 卡片标题右边的「新建 …」「新增 …」小按钮 */
export const AddButton = ({ label, ...props }: { label: string } & Omit<ButtonProps, 'size' | 'variant' | 'icon' | 'children'>) => (
  <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} {...props}>
    {label}
  </Button>
);

/** 清单每一行末尾的「编辑」 */
export const EditButton = (props: Omit<ButtonProps, 'size' | 'variant' | 'children'>) => (
  <Button size="sm" variant="ghost" {...props}>
    编辑
  </Button>
);

/** 规则卡里的一行：左边名称与说明，右边控件；badge 跟在名称后面（「待确认」标记） */
export function RuleRow({ label, hint, badge, children }: { label: ReactNode; hint: ReactNode; badge?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
      <div className="min-w-[200px] flex-1">
        <p className="flex items-center gap-2 text-[14px] font-bold">
          {label}
          {badge}
        </p>
        <p className="text-[12.5px] text-ink-3">{hint}</p>
      </div>
      {children}
    </div>
  );
}

/** 控件后面写着单位（「分钟」） */
export const WithUnit = ({ unit, children }: { unit: string; children: ReactNode }) => (
  <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
    {children}
    <span className="text-[13px] text-ink-3">{unit}</span>
  </span>
);

/** 点了就下载一份表格的小按钮 */
export const ExportLink = ({ href, file, testId, className, children }: { href: string; file: string; testId: string; className?: string; children: ReactNode }) => (
  <a className={className} href={href} download={file} data-testid={testId}>
    <Button size="sm" variant="ghost" icon={<Download className="size-4" />}>
      {children}
    </Button>
  </a>
);

/** 清单一行开头的「往前排」「往后排」 */
export const OrderButtons = ({ name, index, count, disabled, onMove }: { name: string; index: number; count: number; disabled: boolean; onMove: (d: -1 | 1) => void }) => (
  <span className="-ml-1 flex shrink-0">
    <IconButton label={`「${name}」往前排`} disabled={index === 0 || disabled} onClick={() => onMove(-1)}>
      <ArrowUp className="size-4" />
    </IconButton>
    <IconButton label={`「${name}」往后排`} disabled={index === count - 1 || disabled} onClick={() => onMove(1)}>
      <ArrowDown className="size-4" />
    </IconButton>
  </span>
);

/** 「加一个」左边的名字框：回车就加（拼音还没选完字的回车不算） */
export const NameInput = ({ id, value, max, onChange, onEnter, testId }: { id: string; value: string; max: number; onChange: (v: string) => void; onEnter: () => void; testId: string }) => (
  <Input
    id={id}
    value={value}
    maxLength={max}
    onChange={(e) => onChange(e.target.value)}
    onKeyDown={(e) => {
      if (e.key === 'Enter' && !composing(e)) {
        e.preventDefault();
        onEnter();
      }
    }}
    enterKeyHint="done"
    data-testid={testId}
  />
);

/** 改了还没保存就换到别的岗位：先问一句 */
export const DiscardDialog = ({
  open,
  description,
  saveLabel,
  onStay,
  onDiscard,
  testId,
}: {
  open: boolean;
  description: string;
  saveLabel: string;
  onStay: () => void;
  onDiscard: () => void;
  testId: string;
}) => (
  <Dialog
    open={open}
    onClose={onStay}
    title="是否放弃当前修改？"
    description={description}
    footer={
      <>
        <Button variant="ghost" onClick={onStay}>
          继续改
        </Button>
        <Button variant="danger" onClick={onDiscard} data-testid={testId}>
          放弃修改
        </Button>
      </>
    }
  >
    <p className="text-[13px] text-ink-2">要留着的话先点「继续改」，再点「{saveLabel}」。</p>
  </Dialog>
);
