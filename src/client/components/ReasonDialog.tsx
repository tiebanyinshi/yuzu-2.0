import { useState, type ReactNode } from 'react';
import { useResetOnOpen } from '../lib/useResetOnOpen';
import { Dialog } from './Overlay';
import { ReasonChips } from './ReasonChips';
import { Button, Field, Textarea } from './ui';

/** 需要填写原因的操作：退回修改、撤回、冲销、关闭等。原因会写进单据的经办记录。 */
export function ReasonDialog({
  open,
  title,
  description,
  label = '原因',
  confirmLabel,
  danger,
  busy,
  extra,
  reasons,
  testId,
  blocked,
  pointerOnly,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  label?: string;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  extra?: ReactNode;
  /** 快捷原因（数据字典），点一下填进原因框 */
  reasons?: readonly string[];
  /** 浏览器用例用：原因输入框为 `${testId}-reason`，确认按钮为 `${testId}-confirm` */
  testId?: string;
  /** extra 里还有没填好的（8.2.6 退回商城单的必补项）：写着原因、确认按钮不能点 */
  blocked?: string | null;
  /** 只能用鼠标（或触屏）点确认：回车、空格、Tab 到按钮上都不算（CX53「退回这笔」，防键盘连按误退） */
  pointerOnly?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  useResetOnOpen(open, () => setReason(''));
  const ok = reason.trim().length >= 2;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      footer={
        <>
          {blocked ? <span className="mr-auto text-[12.5px] text-clay">{blocked}</span> : pointerOnly && <span className="mr-auto text-[12.5px] text-ink-3">用鼠标点「{confirmLabel}」确认</span>}
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            disabled={!ok || !!blocked}
            loading={busy}
            onClick={(e) => {
              if (pointerOnly && e.detail === 0) return;
              onConfirm(reason.trim());
            }}
            tabIndex={pointerOnly ? -1 : undefined}
            data-testid={testId ? `${testId}-confirm` : undefined}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <Field label={label} htmlFor="reason-text" hint="至少 2 个字，会记在经办记录里">
        {reasons && <ReasonChips reasons={reasons} value={reason} onPick={setReason} />}
        <Textarea id="reason-text" data-autofocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} data-testid={testId ? `${testId}-reason` : undefined} />
      </Field>
      {extra}
    </Dialog>
  );
}
