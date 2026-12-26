// ERP 右侧抽屉（单据、报销、需求单、发票详情）共用的几块：还没取到时画什么、抬头、右上角的关闭、经办记录。

import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import type { InvDoc } from '@shared/inventory';
import { errorMessage } from '../../lib/api';
import { cn, formatDateTime } from '../../lib/utils';
import { IconButton, Notice, Spinner } from '../../components/ui';

/** 抽屉里还没取到时画什么：出错写原因，取数中转圈；取到了是 null，后面接 ?? 画内容 */
export const waitingSheet = (query: { error: unknown; data?: unknown }) =>
  query.error ? (
    <Notice tone="error" title={errorMessage(query.error)} className="m-5" />
  ) : !query.data ? (
    <div className="flex flex-1 items-center justify-center">
      <Spinner />
    </div>
  ) : null;

/** 抬头右上角的关闭 */
export function SheetClose({ onClose, className = '-mr-2' }: { onClose: () => void; className?: string }) {
  return (
    <IconButton label="关闭" onClick={onClose} className={className}>
      <X className="size-[18px]" />
    </IconButton>
  );
}

/** 一行抬头：圆底图标、单号，children 是下面一行小字（谁在什么时候登记的），右边关闭 */
export function SheetTitle({ icon, tone = 'bg-lake-soft text-lake', title, onClose, children }: { icon: ReactNode; tone?: string; title: string; onClose: () => void; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 border-b border-line px-5 py-4">
      <span className={cn('flex size-8 items-center justify-center rounded-full', tone)}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="num text-[16px] font-bold">{title}</p>
        {children && <p className="text-[12.5px] text-ink-3">{children}</p>}
      </div>
      <button type="button" onClick={onClose} className="rounded-md p-1.5 text-ink-3 hover:bg-paper-2" aria-label="关闭">
        <X className="size-5" />
      </button>
    </div>
  );
}

/** 库存单据的经办叫法；采购单在这上面改几个 */
export const DOC_ACTION_LABELS: Record<InvDoc['approvals'][number]['action'], string> = {
  create: '创建',
  submit: '提交',
  approve: '确认生效',
  return: '退回修改',
  cancel: '撤回',
  void: '冲销',
  close: '关闭',
  revise: '修改版本',
  sign: '部门签收',
  supplier_agree: '供应商已同意',
  supplier_reject: '供应商不同意',
  reissue_request: '要求补发',
};

/** 经办记录：一条竖线，每次经办一个点（同意绿、bad 里的红），写做了什么、谁、什么时候、原因 */
export function DocTimeline<A extends string>({
  items,
  labels,
  bad = ['return', 'void'],
  showRevision,
}: {
  items: readonly { id: number; action: A; actorName: string; createdAt: string; reason?: string | null; revision?: number | null }[];
  labels: Readonly<Partial<Record<A, string>>>;
  bad?: readonly string[];
  /** 改过版的写第几版 */
  showRevision?: boolean;
}) {
  return (
    <ol className="space-y-2 border-l-2 border-line pl-4">
      {items.map((a) => (
        <li key={a.id} className="relative text-[12.5px]">
          <span className={cn('absolute top-1.5 -left-[21px] size-2.5 rounded-full ring-2 ring-paper', a.action === 'approve' ? 'bg-pine' : bad.includes(a.action) ? 'bg-clay' : 'bg-ink-4')} />
          <span className="font-bold">{labels[a.action] ?? a.action}</span>
          {showRevision && !!a.revision && a.revision > 1 && <span className="text-ink-3"> · 第 {a.revision} 版</span>}
          <span className="text-ink-2"> · {a.actorName}</span>
          <span className="num text-ink-3"> · {formatDateTime(a.createdAt)}</span>
          {a.reason && <p className="text-ink-2">{a.reason}</p>}
        </li>
      ))}
    </ol>
  );
}
