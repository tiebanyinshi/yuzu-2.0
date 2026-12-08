// 新增 / 修改协议单位的对话框（8.0.7）：ERP「应收与挂账」用；2026-12-04 收银需求 06 起前台结账选「挂账」时也能在这里新建
//（单独一个文件：收银台不用加载整个应收页）。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ArAccount } from '@shared/ar';
import { centsToInput, parseYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, MoneyInput, Notice } from '../../components/ui';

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
    setBusy(true);
    setError(null);
    try {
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
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!!editing}
      onClose={busy ? () => {} : onClose}
      title={editing && editing !== 'new' ? `修改协议单位 · ${editing.name}` : '新增协议单位'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()} data-testid="ar-account-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="编码" htmlFor="ar-code">
          <Input id="ar-code" value={form.code} maxLength={16} onChange={(e) => setForm({ ...form, code: e.target.value })} className="h-10" data-testid="ar-code" />
        </Field>
        <Field label="名称" htmlFor="ar-name" className="sm:col-span-2">
          <Input id="ar-name" value={form.name} maxLength={40} onChange={(e) => setForm({ ...form, name: e.target.value })} className="h-10" data-testid="ar-name" />
        </Field>
        <Field label="联系人" htmlFor="ar-contact">
          <Input id="ar-contact" value={form.contact} maxLength={40} onChange={(e) => setForm({ ...form, contact: e.target.value })} className="h-10" />
        </Field>
        <Field label="电话" htmlFor="ar-phone">
          <Input id="ar-phone" value={form.phone} maxLength={32} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="h-10" />
        </Field>
        <Field label={editing === 'new' && fromCheckout ? '挂账额度（元，必填）' : '挂账额度（元，空 = 不限）'} htmlFor="ar-limit">
          <MoneyInput id="ar-limit" value={form.limit} onChange={(e) => setForm({ ...form, limit: e.target.value })} className="h-10" data-testid="ar-limit" />
        </Field>
        <Field label="备注" htmlFor="ar-note" className="sm:col-span-3">
          <Input id="ar-note" value={form.note} maxLength={200} onChange={(e) => setForm({ ...form, note: e.target.value })} className="h-10" />
        </Field>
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
