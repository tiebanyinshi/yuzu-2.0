// 退回一次「全部覆盖」（店主 2026-12-27「这里的全部覆盖太危险了，能不能加一个退回上一个版本或回撤的功能」，docs/ERP_V11.md 第 4.8 节）：
// 导入记录、刚导完的结果上点「退回」→ 先列出来会动什么、哪些不动为什么 → 勾确认 → 退回。只能退最近一次没退过的全部覆盖。
// 退回带操作编号：没收到结果的由页面上方查回、原样重提或作废（与导入同一类 erp_import）。
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Undo2 } from 'lucide-react';
import type { MaterialImportKept, MaterialImportResult, MaterialImportRevertPreview } from '@shared/inventory';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { formatDateTime, uuid } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Dialog, DialogActions } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, ConfirmCheck, Notice, Skeleton } from '../../components/ui';
import { useInvalidateInventory } from './queries';

const LIST_MAX = 300;

/** 「退回」按钮；不能退的写为什么，退过的写谁退的。追加导入什么都不显示 */
export function RevertAction({ h, onRevert }: { h: MaterialImportResult; onRevert: (h: MaterialImportResult) => void }) {
  if (h.revert) {
    return (
      <Badge tone="neutral" data-testid={`material-import-reverted-${h.id}`}>
        已退回 · {h.revert.createdByName} · {formatDateTime(h.revert.createdAt)}
      </Badge>
    );
  }
  if (h.canRevert) {
    return (
      <Button size="sm" variant="secondary" icon={<Undo2 className="size-3.5" />} onClick={() => onRevert(h)} data-testid={`material-import-revert-${h.id}`}>
        退回
      </Button>
    );
  }
  return h.revertBlocked ? <span className="text-[12.5px] text-ink-3">{h.revertBlocked}</span> : null;
}

/** 退回做了什么（导入记录的明细里） */
export function RevertResult({ h }: { h: MaterialImportResult }) {
  const r = h.revert;
  if (!r) return null;
  return (
    <div className="space-y-2" data-testid={`material-import-revert-result-${h.id}`}>
      <p className="text-[13px] text-ink-2">{revertTitle(r)}</p>
      {r.keptCount > 0 && <KeptList items={r.kept} total={r.keptCount} />}
    </div>
  );
}

const revertTitle = (r: { enabled: number; restored: number; deactivated: number; quotesToDraft: number }) =>
  `已退回：恢复启用 ${r.enabled} 样、改回原样 ${r.restored} 样、停用那次新建的 ${r.deactivated} 样${r.quotesToDraft > 0 ? `，报价退回草稿 ${r.quotesToDraft} 条` : ''}`;

/** target 为 null 时关着 */
export function RevertDialog({ target, onClose, onDone }: { target: MaterialImportResult | null; onClose: () => void; onDone: (r: MaterialImportResult) => unknown }) {
  const session = useSession();
  const toast = useToast();
  const invalidate = useInvalidateInventory();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 勾的是看到的那一份：期间资料变了、重新列过，就要重新勾
  const [agreed, setAgreed] = useState<string | null>(null);
  const url = target && `/api/inventory/material-imports/${target.id}/revert`;
  const q = useQuery({ queryKey: ['inv', 'material-import-revert', target?.id], queryFn: () => api.get<MaterialImportRevertPreview>(url!), enabled: target !== null, gcTime: 0, retry: false });
  const blocked = useErpRecorded(['erp_import']).length > 0 && !busy;
  useResetOnOpen(target !== null, () => {
    setError(null);
    setAgreed(null);
  });
  const p = q.data;
  const checked = !!p && agreed === p.digest;

  const run = async () => {
    if (!target || !p || !checked) return;
    const key = uuid();
    setBusy(true);
    setError(null);
    try {
      const r = await sendErpOp<{ import: MaterialImportResult; replayed: boolean }>({
        key,
        type: 'erp_import',
        url: url!,
        body: { clientKey: key, digest: p.digest },
        summary: `退回物料导入 · ${target.fileName}`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      await invalidate();
      toast({ tone: 'success', title: r.import.revert ? revertTitle(r.import.revert) : '已退回', body: target.fileName });
      onDone(r.import);
      onClose();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '退回结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废。' });
        onClose();
        return;
      }
      setError(errorMessage(e));
      if (e instanceof ApiError && e.code === 'REVERT_CHANGED') void q.refetch();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={target !== null}
      onClose={busy ? () => {} : onClose}
      title="退回这次导入？"
      description={target && `${target.fileName} · ${target.createdByName} · ${formatDateTime(target.createdAt)}`}
      width="max-w-3xl"
      footer={
        <DialogActions
          onCancel={onClose}
          cancelDisabled={busy}
          variant="danger"
          icon={<Undo2 className="size-4" />}
          disabled={!checked || blocked}
          loading={busy}
          onClick={() => void run()}
          data-testid="material-import-revert-confirm"
        >
          确认退回
        </DialogActions>
      }
    >
      <div className="space-y-3" data-testid="material-import-revert-dialog">
        {error && <Notice tone="error" title={error} />}
        {blocked && <Notice tone="warning" title="上一次导入或退回的结果待确认：请先在页面上方处理，再退回" />}
        {q.isError ? (
          <Notice tone="error" title={errorMessage(q.error)} />
        ) : !p || q.isPending ? (
          <Skeleton className="h-40" />
        ) : (
          <RevertPreview p={p} checked={checked} onCheck={(v) => setAgreed(v ? p.digest : null)} />
        )}
      </div>
    </Dialog>
  );
}

function RevertPreview({ p, checked, onCheck }: { p: MaterialImportRevertPreview; checked: boolean; onCheck: (v: boolean) => void }) {
  const nothing = p.enable.length + p.restore.length + p.deactivate.length + p.quotesToDraft === 0;
  return (
    <>
      <p className="text-[13px] leading-relaxed text-ink-2">
        物品资料改回这次导入以前的样子：停用的重新启用，改过的改回去，这次新建的停用（不删，要用再启用）。导入以后又有人改过的那几项、已经用上的物品不动。
      </p>
      <div className="flex flex-wrap gap-2">
        <Badge tone="pine">恢复启用 {p.enable.length}</Badge>
        <Badge tone="lake">改回原样 {p.restore.length}</Badge>
        <Badge tone="ember">停用这次新建的 {p.deactivate.length}</Badge>
        {p.quotesToDraft > 0 && <Badge tone="yuzu">报价退回草稿 {p.quotesToDraft}</Badge>}
        {p.kept.length > 0 && <Badge tone="clay">不动的 {p.kept.length}</Badge>}
      </div>
      {nothing && (
        <Notice tone="info" title="没有要改回的">
          这次导入没让资料变样，或者后来都又改过了。退回只记一笔，记完可以接着退前一次。
        </Notice>
      )}
      {p.kept.length > 0 && <KeptList items={p.kept} total={p.kept.length} />}
      {p.quotesKept > 0 && <p className="text-[13px] text-ink-2">这次一并建的报价有 {p.quotesKept} 条已经审核上架过，不动；不要了请到「供应商报价」里停用。</p>}
      {p.enable.length > 0 && <Lines title={`重新启用（${p.enable.length} 样）`} items={p.enable.map((m) => ({ key: m.code, code: m.code, name: m.name }))} testId="material-import-revert-enable" />}
      {p.restore.length > 0 && (
        <Lines
          title={`改回原样（${p.restore.length} 样）`}
          items={p.restore.map((m) => ({
            key: m.code,
            code: m.toCode ? `${m.code} → ${m.toCode}` : m.code,
            name: m.toName ? `${m.name} → ${m.toName}` : m.name,
            extra: `改回：${m.fields.join('、')}`,
          }))}
          testId="material-import-revert-restore"
        />
      )}
      {p.deactivate.length > 0 && (
        <Lines title={`停用（${p.deactivate.length} 样）`} items={p.deactivate.map((m) => ({ key: m.code, code: m.code, name: m.name }))} testId="material-import-revert-deactivate" />
      )}
      <ConfirmCheck tone="clay" checked={checked} onChange={onCheck}>
        <span data-testid="material-import-revert-check">我已核对，退回上面这些</span>
      </ConfirmCheck>
    </>
  );
}

const KeptList = ({ items, total }: { items: MaterialImportKept[]; total: number }) => (
  <Lines
    title={`不动的（${total} 条），要改请到 SKU 维护里手工改`}
    tone="clay"
    total={total}
    items={items.map((k, i) => ({ key: `${i}-${k.code}`, code: k.code, name: k.name, extra: k.reason }))}
    testId="material-import-revert-kept"
  />
);

interface Line {
  key: string;
  code: string;
  name: string;
  extra?: ReactNode;
}
function Lines({ title, items, total = items.length, tone, testId }: { title: string; items: Line[]; total?: number; tone?: 'clay'; testId: string }) {
  const shown = items.slice(0, LIST_MAX);
  return (
    <div className={tone === 'clay' ? 'rounded-lg border border-clay/40 bg-clay-soft/30' : 'rounded-lg border border-line bg-card'} data-testid={testId}>
      <p className="border-b border-line/70 px-4 py-2 text-[12.5px] font-bold text-ink-2">{title}</p>
      <ul className="max-h-56 divide-y divide-line/70 overflow-y-auto text-[13px]">
        {shown.map((l) => (
          <li key={l.key} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-4 py-2">
            <span className="num text-ink-3">{l.code}</span>
            <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{l.name}</span>
            {l.extra && <span className="min-w-0 text-ink-2">{l.extra}</span>}
          </li>
        ))}
      </ul>
      {total > shown.length && (
        <p className="border-t border-line/70 px-4 py-2 text-[12.5px] text-ink-3">
          这里列前 {shown.length} 条，共 {total} 条
        </p>
      )}
    </div>
  );
}
