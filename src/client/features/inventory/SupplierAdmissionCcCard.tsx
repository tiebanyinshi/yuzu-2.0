// 供应商准入抄送（店主 2026-12-13「同意供应商准入后，能够抄送这个通知给到哪个管理者这个设置」）：
//   · 卡片放在 ERP 设置「采购规则」里：选几位在职员工（最多 10 个），供应商准入通过后给他们各发一条站内通知；
//     改要「维护采购规则」（默认只有店主），别人只能看。名单里已经离职或停用的标出来，保存时去掉（服务端也只收在职的）。
//   · 准入按钮旁、批量准入对话框里的一行小字（AdmissionCcLine）：告诉准入的人这次通过后会抄送给谁。
// 发通知在服务端准入的同一个事务里（modules/inventory/admission.ts）；批量准入每位抄送人只收一条汇总。

import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCw, X } from 'lucide-react';
import type { ApprovalPerson } from '@shared/oa-approval';
import { ADMISSION_CC_MAX, type SupplierAdmissionCc } from '@shared/supply';
import { api } from '../../lib/api';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { StaffPicker } from '../../components/StaffPicker';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, IconButton, Notice, PendingBadge, Skeleton } from '../../components/ui';
import { useRun } from './useRun';

const CC_KEY = ['inv', 'supplier-admission-cc'] as const;
const CC_URL = '/api/inventory/supplier-admission-cc';
/** 改抄送人的地方：ERP 设置「采购规则」 */
const CC_SETTINGS_PATH = '/erp/settings/purchase';

type CcPerson = SupplierAdmissionCc['staff'][number];

const useAdmissionCc = (enabled = true) => useQuery({ queryKey: CC_KEY, queryFn: () => api.get<SupplierAdmissionCc>(CC_URL), enabled });

/**
 * 准入按钮旁、批量准入对话框里的一行小字：准入通过后抄送给谁（只算在职的；没设就说没设）。
 * 能改抄送人的（「维护采购规则」）带一个去设置的链接。名单取不回来不挡准入，只在这一行里说明、给重试。
 */
export function AdmissionCcLine({ enabled = true, className }: { enabled?: boolean; className?: string }) {
  const can = useCan();
  const cc = useAdmissionCc(enabled);
  if (!enabled) return null;
  const data = cc.data;
  if (!data) {
    if (!cc.isError) return <Skeleton className={cn('h-5 w-56', className)} />;
    return (
      <p className={cn('flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3', className)} data-testid="admission-cc-line">
        准入通过后抄送给谁没有取回来（不影响准入）
        <Button size="sm" variant="ghost" icon={<RotateCw className="size-3.5" />} loading={cc.isFetching} onClick={() => void cc.refetch()}>
          重试
        </Button>
      </p>
    );
  }
  const names = data.staff.filter((p) => p.active).map((p) => p.name);
  return (
    <p className={cn('text-[12.5px] text-ink-3 [overflow-wrap:anywhere]', className)} data-testid="admission-cc-line">
      准入通过后抄送：{names.length ? names.join('、') : '还没设抄送人'}
      {can('purchase.rules') && (
        <Link to={CC_SETTINGS_PATH} className="ml-2 font-semibold text-lake hover:underline" data-testid="admission-cc-settings-link">
          {names.length ? '改抄送人' : '去设置'}
        </Link>
      )}
    </p>
  );
}

/** ERP 设置「采购规则」里的卡片：供应商准入通过后抄送给谁 */
export function SupplierAdmissionCcCard() {
  const can = useCan();
  const editable = can('purchase.rules');
  const qc = useQueryClient();
  const toast = useToast();
  const cc = useAdmissionCc();
  // 能选的人：在职员工（与审批模板选人同一份名单）；只看的人用不着取
  const people = useQuery({ queryKey: ['oa', 'approval-people'], queryFn: () => api.get<ApprovalPerson[]>('/api/oa/approval/people'), enabled: editable });
  // 改过还没保存的名单；null = 没改过，照服务端的显示
  const [draft, setDraft] = useState<CcPerson[] | null>(null);
  const { run, busy, error, setError } = useRun();

  const data = cc.data;
  if (!data) {
    if (!cc.isError) return <Skeleton className="h-36" />;
    return <LoadFailed title="准入抄送的名单没有取回来" onRetry={() => void cc.refetch()} retrying={cc.isFetching} testId="admission-cc-failed" />;
  }

  const list = draft ?? data.staff;
  const gone = list.filter((p) => !p.active);
  const full = list.length >= ADMISSION_CC_MAX;
  const candidates = (people.data ?? []).filter((p) => !list.some((x) => x.id === p.id));
  // 名单里有离职的也算要保存（保存时去掉）
  const dirty = draft !== null || gone.length > 0;
  const add = (id: number) => {
    const p = people.data?.find((x) => x.id === id);
    if (!p || list.some((x) => x.id === id) || full) return;
    setError(null);
    setDraft([...list, { id: p.id, name: p.name, active: true }]);
  };
  const remove = (id: number) => {
    setError(null);
    setDraft(list.filter((x) => x.id !== id));
  };
  const save = () =>
    run(async () => {
      // 离职、停用的收不到，保存时去掉
      const next = await api.put<SupplierAdmissionCc>(CC_URL, { staffIds: list.filter((p) => p.active).map((p) => p.id) });
      qc.setQueryData(CC_KEY, next);
      setDraft(null);
      toast({ tone: 'success', title: '准入抄送人已保存', body: next.staff.length ? next.staff.map((p) => p.name).join('、') : '现在不抄送给任何人' });
    });

  return (
    <Card className="space-y-4 p-5" data-testid="admission-cc-card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[15px] font-bold">供应商准入抄送</h2>
        <PendingBadge title="只发站内通知、暂停时不抄送、最多 10 人是按推荐先做的，待确认（docs/PENDING_DECISIONS.md ES48）" />
        <span className="text-[12.5px] text-ink-3">{editable ? '改了之后，之后准入的供应商按新名单抄送' : '只能看：改抄送人要「维护采购规则」（默认只有店主）'}</span>
        {editable && (
          <Button variant="primary" size="sm" className="ml-auto" loading={busy} disabled={!dirty} onClick={() => void save()} data-testid="admission-cc-save">
            保存抄送人
          </Button>
        )}
      </div>
      <p className="text-[13px] leading-relaxed text-ink-2">
        负责人同意一家供应商准入以后，系统给下面的人各发一条站内通知（在「通知」里看），写明是哪家供应商、谁准入的。批量准入时每人只收一条汇总。最多设 {ADMISSION_CC_MAX} 个人；不设就不抄送。
      </p>
      {list.length === 0 ? (
        <p className="rounded-md border border-dashed border-line-strong px-4 py-4 text-[13px] text-ink-3" data-testid="admission-cc-empty">
          还没设抄送人：供应商准入通过后不会通知任何人。
        </p>
      ) : (
        <ul className="flex flex-wrap gap-2" data-testid="admission-cc-list">
          {list.map((p) => (
            <li key={p.id} className="flex items-center gap-1.5 rounded-md border border-line-strong bg-card py-1 pr-1 pl-3 text-[13.5px]" data-testid={`admission-cc-person-${p.id}`}>
              <span className={cn('font-semibold', !p.active && 'text-ink-3 line-through')}>{p.name}</span>
              {!p.active && <Badge tone="clay">已离职或停用</Badge>}
              {editable ? (
                <IconButton label={`不再抄送给 ${p.name}`} onClick={() => remove(p.id)} disabled={busy} data-testid={`admission-cc-remove-${p.id}`}>
                  <X className="size-4" />
                </IconButton>
              ) : (
                <span className="w-2" />
              )}
            </li>
          ))}
        </ul>
      )}
      {gone.length > 0 && (
        <Notice tone="warning" title={`${gone.map((p) => p.name).join('、')} 已经离职或停用，收不到通知`}>
          {editable ? '点「保存抄送人」会把他们从名单里去掉。' : '请有「维护采购规则」的人把他们从名单里去掉。'}
        </Notice>
      )}
      {editable &&
        (people.isError && !people.data ? (
          <LoadFailed title="员工名单没有取回来，暂时加不了人" onRetry={() => void people.refetch()} retrying={people.isFetching} />
        ) : full ? (
          <p className="text-[12.5px] text-ink-3">
            已经设了 {ADMISSION_CC_MAX} 个人（最多 {ADMISSION_CC_MAX} 个）：要加别人，先去掉一位。
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <StaffPicker
              value={0}
              people={candidates}
              onChange={add}
              placeholder="加一位抄送人"
              title="选抄送人"
              className="w-full sm:w-64"
              disabled={busy}
              loading={people.isPending}
              testId="admission-cc-add"
            />
            <span className="text-[12.5px] text-ink-3">只能选在职员工；选完记得点「保存抄送人」。</span>
          </div>
        ))}
      {error && <Notice tone="error" title={error} />}
    </Card>
  );
}
