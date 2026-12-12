// 停用的空间、停用的房型多选删除（店主 2026-12-12，docs/CRM_ROOM_FLOW.md 第 46 节）：平时照旧一排点开详情；
// 点「多选删除」变成勾选框，全选 / 勾几个 → 「删除所选」→ 二次确认（勾上「页面上不能恢复」才能删）。
// 删除 = 从台账拿掉（台账、房态房型、停用列表都不再列），历史单据照旧显示原房号；服务端带版本号核对，已经删了的不再算，
// 所以超时、断网以后重新读一遍再看就行（删过的就不在列表里了）。

import { useState, type ReactNode } from 'react';
import { Trash2 } from 'lucide-react';
import { errorMessage, isRejected } from '../../lib/api';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, ConfirmCheck, Notice } from '../../components/ui';

export interface DeleteItem {
  id: number;
  version: number;
  /** 房号、房型名 */
  label: string;
  /** 业态、显示名之类，勾选时写在名字后面 */
  sub?: string;
}

export function DeletePicker({
  items,
  noun,
  note,
  testId,
  onDelete,
  onUncertain,
  children,
}: {
  items: readonly DeleteItem[];
  /** 空间 / 房型 */
  noun: string;
  /** 确认框里补一句删了以后怎样（房号再导入会恢复、名字可以给新房型用） */
  note: string;
  testId: string;
  /** 发删除请求；被拒抛出 */
  onDelete: (picked: { id: number; version: number }[]) => Promise<void>;
  /** 超时、断网、服务器出错：结果不确定，重新读一遍 */
  onUncertain: () => void;
  /** 平时（不在勾选）的样子：一排点开详情 */
  children: ReactNode;
}) {
  const toast = useToast();
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 列表变了（删掉了、别人启用了）：只留还在的
  const live = items.filter((x) => picked.has(x.id));
  const all = items.length > 0 && live.length === items.length;
  const flip = (id: number) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const stop = () => {
    setPicking(false);
    setPicked(new Set());
    setError(null);
  };
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDelete(live.map((x) => ({ id: x.id, version: x.version })));
      toast({ tone: 'success', title: `删除了 ${live.length} 个停用的${noun}` });
      setConfirm(false);
      stop();
    } catch (e) {
      setConfirm(false);
      if (isRejected(e)) setError(errorMessage(e));
      else {
        setError(`结果待确认：${errorMessage(e)}。已重新读取：删掉了的就不在列表里了，还在的再勾上删一次`);
        setPicked(new Set());
        onUncertain();
      }
    } finally {
      setBusy(false);
    }
  };
  if (!picking) {
    return (
      <div className="space-y-2">
        {children}
        {items.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setPicking(true)} data-testid={`${testId}-pick`}>
            <Trash2 className="size-4" aria-hidden />
            多选删除
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-2" data-testid={`${testId}-picker`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="tap relative inline-flex cursor-pointer items-center gap-2 text-[13px] font-semibold text-ink">
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-pine)]"
            checked={all}
            onChange={() => setPicked(all ? new Set() : new Set(items.map((x) => x.id)))}
            data-testid={`${testId}-all`}
          />
          全选（{items.length} 个）
        </label>
        <span className="num text-[13px] text-ink-2" data-testid={`${testId}-count`}>
          已选 {live.length} 个
        </span>
        <span className="ml-auto flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={stop} disabled={busy}>
            取消
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabled={live.length === 0}
            onClick={() => {
              setSure(false);
              setConfirm(true);
            }}
            data-testid={`${testId}-delete`}
          >
            删除所选{live.length > 0 ? ` ${live.length} 个` : ''}
          </Button>
        </span>
      </div>
      {error && <Notice tone="error" title={error} />}
      <ul className="flex flex-wrap gap-1.5">
        {items.map((x) => {
          const on = picked.has(x.id);
          return (
            <li key={x.id}>
              <label
                className={cn(
                  'tap relative inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1 text-[13px]',
                  on ? 'border-clay bg-clay-soft/50' : 'border-line bg-paper hover:bg-paper-2',
                )}
                title={x.sub}
              >
                <input type="checkbox" className="size-4 accent-[var(--color-clay)]" checked={on} onChange={() => flip(x.id)} data-testid={`${testId}-item-${x.label}`} />
                <span className="num font-semibold text-ink">{x.label}</span>
                {x.sub && <span className="max-w-40 truncate text-[12px] text-ink-3">{x.sub}</span>}
              </label>
            </li>
          );
        })}
      </ul>
      {confirm && (
        <Dialog
          open
          onClose={busy ? () => {} : () => setConfirm(false)}
          title={`删除 ${live.length} 个停用的${noun}`}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>
                取消
              </Button>
              <Button variant="danger" loading={busy} disabled={!sure} onClick={() => void run()} data-testid={`${testId}-confirm`}>
                确认删除
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-[14px] leading-relaxed text-ink-2" data-testid={`${testId}-dialog`}>
            <p className="num break-words font-semibold text-ink">
              {live
                .slice(0, 30)
                .map((x) => x.label)
                .join('、')}
              {live.length > 30 ? ` 等 ${live.length} 个` : ''}
            </p>
            <p>删掉以后，空间台账、房态房型和停用列表里都不再列；历史单据、钟单、报表照旧显示原来的房号与名字。{note}</p>
            <ConfirmCheck checked={sure} onChange={setSure} tone="clay">
              <span data-testid={`${testId}-sure`}>我知道删掉以后页面上不能恢复</span>
            </ConfirmCheck>
          </div>
        </Dialog>
      )}
    </div>
  );
}
