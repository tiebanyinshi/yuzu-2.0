// 新增 / 修改协议单位的对话框（8.0.7）：ERP「应收与挂账」用；2026-12-04 收银需求 06 起前台结账选「挂账」时也能在这里新建
//（单独一个文件：收银台不用加载整个应收页）。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ArAccount } from '@shared/ar';
import { centsToInput, parseYuan } from '@shared/money';
import { api } from '../../lib/api';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Field, MoneyInput, Notice } from '../../components/ui';
import { DialogActions, TextField } from '../inventory/formParts';
import { useRun } from '../inventory/useRun';

const KEY = ['erp', 'receivables'] as const;

/**
 * 新增 / 修改协议单位；前台结账挂账时也从这里新建（2026-12-04 收银需求 06），onSaved 给新建好的那一个。
 * 收银台新建的（fromCheckout，收银台改版 CX75）必须填挂账额度，服务端也拦；新建的都进每天的敏感操作日报
 */
export function AccountDialog({
  editing,
  onClose,
  onSaved,
  fromCheckout = false,
}: {
  editing: ArAccount | 'new' | null;
  onClose: () => void;
  onSaved?: (account: ArAccount | null) => void;
  fromCheckout?: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({ code: '', name: '', contact: '', phone: '', limit: '', active: true, note: '' });
  const { run, busy, error, setError } = useRun();
  useResetOnOpen(!!editing, () => {
    const a = editing && editing !== 'new' ? editing : null;
    setForm({
      code: a?.code ?? '',
      name: a?.name ?? '',
      contact: a?.contact ?? '',
      phone: a?.phone ?? '',
      limit: a?.creditLimitCents ? centsToInput(a.creditLimitCents) : '',
      active: a?.active ?? true,
      note: a?.note ?? '',
    });
    setError(null);
  });
  const save = async () => {
    const limit = form.limit.trim() ? parseYuan(form.limit) : null;
    const isNew = !editing || editing === 'new';
    if (isNew && fromCheckout && !form.limit.trim()) return setError('收银台新建的协议单位要填挂账额度');
    if (form.limit.trim() && (limit === null || limit <= 0)) return setError(isNew && fromCheckout ? '额度要填大于 0 的金额' : '额度要填大于 0 的金额，不限就留空');
    await run(async () => {
      const body = { code: form.code.trim(), name: form.name.trim(), contact: form.contact.trim(), phone: form.phone.trim(), creditLimitCents: limit, active: form.active, note: form.note.trim() };
      let saved: ArAccount | null = null;
      if (editing && editing !== 'new') await api.put(`/api/erp/receivables/accounts/${editing.id}`, { ...body, expectedVersion: editing.version });
      else saved = (await api.post<ArAccount[]>('/api/erp/receivables/accounts', { ...body, from: fromCheckout ? 'checkout' : 'erp' })).find((a) => a.code === body.code) ?? null;
      await qc.invalidateQueries({ queryKey: KEY });
      // 前台结账「挂账」能选的协议单位跟着刷新
      await qc.invalidateQueries({ queryKey: ['frontdesk', 'ar-accounts'] });
      onSaved?.(saved);
      toast({ tone: 'success', title: '协议单位已保存', body: body.name });
      onClose();
    });
  };
  return (
    <Dialog
      open={!!editing}
      onClose={busy ? () => {} : onClose}
      title={editing && editing !== 'new' ? `修改协议单位 · ${editing.name}` : '新增协议单位'}
      footer={<DialogActions onCancel={onClose} busy={busy} onConfirm={save} testId="ar-account-save" confirmLabel="保存" />}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField label="编码" id="ar-code" value={form.code} onValue={(v) => setForm({ ...form, code: v })} maxLength={16} className="h-10" data-testid="ar-code" />
        <TextField label="名称" id="ar-name" value={form.name} onValue={(v) => setForm({ ...form, name: v })} maxLength={40} className="h-10" data-testid="ar-name" fieldClassName="sm:col-span-2" />
        <TextField label="联系人" id="ar-contact" value={form.contact} onValue={(v) => setForm({ ...form, contact: v })} maxLength={40} className="h-10" />
        <TextField label="电话" id="ar-phone" value={form.phone} onValue={(v) => setForm({ ...form, phone: v })} maxLength={32} className="h-10" />
        <Field label={editing === 'new' && fromCheckout ? '挂账额度（元，必填）' : '挂账额度（元，空 = 不限）'} htmlFor="ar-limit">
          <MoneyInput id="ar-limit" value={form.limit} onChange={(e) => setForm({ ...form, limit: e.target.value })} className="h-10" data-testid="ar-limit" />
        </Field>
        <TextField label="备注" id="ar-note" value={form.note} onValue={(v) => setForm({ ...form, note: v })} maxLength={200} className="h-10" fieldClassName="sm:col-span-3" />
        {editing !== 'new' && (
          <label className="flex items-center gap-2 text-[13.5px] font-semibold text-ink-2 sm:col-span-3">
            <input type="checkbox" className="size-4 accent-[var(--color-pine)]" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
            在用（停用的前台结账时选不到）
          </label>
        )}
      </div>
      {error && <Notice tone="error" title={error} className="mt-3" />}
    </Dialog>
  );
}
