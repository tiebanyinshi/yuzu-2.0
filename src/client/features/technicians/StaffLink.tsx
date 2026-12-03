// 技师 12.02（docs/TECH_V1202.md 第 3、5 节）：技师名册上的两样小东西。
//   · 看电话：门店管理者（技师电话权限）点一下看这位技师的完整手机号，每看一次记审计；名册上平时只显示中间打码的；
//   · 绑员工账号：技师在员工端（WCP「审批 → 请假」）提交的请假，审批通过后同步成他的技师休假单——先要在这里把技师绑到他的员工账号。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { RosterTechnician } from '@shared/technician-admin';
import { api, errorMessage } from '../../lib/api';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Field, Notice, Select } from '../../components/ui';
import { useTechAdminRefresh } from './queries';

/** 打码的手机号；点「看」取完整的（记审计） */
export function PhoneReveal({ t, canPhone }: { t: RosterTechnician; canPhone: boolean }) {
  const toast = useToast();
  const [full, setFull] = useState<string | null>(null);
  if (!t.phoneMasked) return null;
  if (full) return <span className="num text-[12.5px] font-semibold text-ink">{full}</span>;
  return (
    <span className="num text-[12.5px] text-ink-3">
      {t.phoneMasked}
      {canPhone && (
        <button
          type="button"
          className="ml-1.5 font-semibold text-pine underline-offset-2 hover:underline"
          onClick={async () => {
            try {
              setFull((await api.get<{ phone: string | null }>(`/api/technician-admin/technicians/${t.id}/phone`)).phone ?? '没登记');
            } catch (e) {
              toast({ tone: 'error', title: '没取到电话', body: errorMessage(e) });
            }
          }}
          data-testid={`tech-phone-${t.techNo}`}
        >
          看
        </button>
      )}
    </span>
  );
}

/** 绑员工账号（一个员工账号只能绑一位技师；选「不绑」就是解绑） */
export function StaffLinkDialog({ target, onClose }: { target: RosterTechnician | null; onClose: () => void }) {
  const toast = useToast();
  const refresh = useTechAdminRefresh();
  const options = useQuery({
    queryKey: ['technician-admin', 'staff-options'],
    queryFn: () => api.get<{ staff: { id: number; displayName: string; username: string }[] }>('/api/technician-admin/staff-options'),
    enabled: !!target,
  });
  const [staffId, setStaffId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useResetOnOpen(
    !!target,
    () => {
      setStaffId(target?.staff ? String(target.staff.id) : '');
      setError(null);
    },
    [target?.id],
  );
  if (!target) return null;
  const label = `${target.techNo} 号 ${target.name}`;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.put(`/api/technician-admin/technicians/${target.id}/staff`, { staffId: staffId ? Number(staffId) : null });
      refresh();
      toast({ tone: 'success', title: staffId ? `${label}绑好了员工账号` : `${label}解绑了员工账号`, body: staffId ? '他在员工端提交的请假，审批通过后自动成为技师休假单' : undefined });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`员工账号 · ${label}`}
      description="绑了以后，他在员工端「审批 → 请假」提交的请假，领导审批通过时同步成这里已批准的休假单：钟房、排位、整班上班都按它排除。"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={staffId === (target.staff ? String(target.staff.id) : '')} onClick={() => void save()} data-testid="staff-link-save">
            保存
          </Button>
        </>
      }
    >
      <Field label="员工账号" htmlFor="staff-link" hint="只列在职的员工；一个账号只能绑一位技师">
        <Select id="staff-link" value={staffId} onChange={(e) => setStaffId(e.target.value)} disabled={options.isPending} data-testid="staff-link-select">
          <option value="">不绑</option>
          {(options.data?.staff ?? []).map((s) => (
            <option key={s.id} value={String(s.id)}>
              {s.displayName}（{s.username}）
            </option>
          ))}
        </Select>
      </Field>
      {options.isError && <Notice tone="error" title="员工账号没取到" className="mt-3" />}
      {error && <Notice tone="error" title={error} className="mt-3" />}
    </Dialog>
  );
}
