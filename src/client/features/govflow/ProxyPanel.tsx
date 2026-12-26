import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { GF_ROLE_SHORT, type GfMeta, type GfRoleMember } from '@shared/govflow';
import type { ProxyView } from '@shared/govflow-control';
import { Button, Field, Input, Options, Select } from '../../components/ui';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { api, errorMessage } from '../../lib/api';
import { sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';

const url = '/api/gf/proxies';
export function ProxyPanel({ members, meta }: { members: GfRoleMember[]; meta: GfMeta }) {
  const toast = useToast();
  const session = useSession();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['gf', 'proxies'], queryFn: () => api.get<ProxyView[]>(url) });
  const pending = useErpRecorded(['gf_act']).some((op) => op.url === url && op.staffId === session.staff.id);
  const [memberId, member] = useState('');
  const [agentId, agent] = useState('');
  const [from, setFrom] = useState(session.calendarToday);
  const [until, setUntil] = useState('');
  const [reason, setReason] = useState('');
  const [revoke, setRevoke] = useState<number | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const clientKey = uuid();
      const op = revoke ? { action: 'revoke', id: revoke } : { action: 'grant', memberId: Number(memberId), agentId: Number(agentId), validFrom: from, validUntil: until };
      return sendErpOp<ProxyView[]>({
        key: clientKey,
        type: 'gf_act',
        url,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
        summary: revoke ? '撤销审批代理' : '设置审批代理',
        body: { clientKey, ...op, reason },
      });
    },
    onSuccess: (rows) => {
      qc.setQueryData(['gf', 'proxies'], rows);
      void qc.invalidateQueries({ queryKey: ['gf', 'docs'] });
      setReason('');
      setRevoke(null);
      agent('');
      member('');
    },
    onError: (e) => toast({ tone: 'error', title: '请核对代理结果', body: errorMessage(e) }),
  });
  const source = members.find((m) => String(m.id) === memberId);
  return (
    <section className="space-y-2 border-t border-line pt-3" data-testid="gf-proxies">
      <h3 className="text-[15px] font-bold text-ink">限期审批代理</h3>
      <p className="text-[13px] text-ink-2">代理沿用所选授权的主体、部门和期限，仅能办理审批。原授权人和代理人都须回避本人事项，不能转授、代执行或代裁决。</p>
      <ErpPendingPanel types={['gf_act']} filter={(op) => op.url === url && op.staffId === session.staff.id} onFound={() => void list.refetch()} />
      {list.isError && (
        <Button variant="secondary" onClick={() => void list.refetch()}>
          重新读取代理
        </Button>
      )}
      {list.data?.map((p) => (
        <div key={p.id} className="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
          <span>
            {p.agent} 代理 {p.principal} · {members.find((m) => m.id === p.memberId)?.role ? GF_ROLE_SHORT[members.find((m) => m.id === p.memberId)!.role] : '原授权已撤销'} · {p.validFrom} 至{' '}
            {p.validUntil} · {p.reason}
          </span>
          {p.revoked ? (
            '已撤销'
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setRevoke(p.id);
                setReason('');
              }}
            >
              撤销代理
            </Button>
          )}
        </div>
      ))}
      {!revoke ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="原授权" htmlFor="gf-proxy-source">
            <Select
              id="gf-proxy-source"
              value={memberId}
              onChange={(e) => {
                member(e.target.value);
                agent('');
              }}
            >
              <option value="">请选择</option>
              <Options
                of={members.filter((m) => !['internal_control', 'performer', 'cashier', 'seal_keeper'].includes(m.role))}
                label={(m) => `${m.staffName} · ${GF_ROLE_SHORT[m.role]} · ${m.entityName ?? '全部主体'} · ${m.scopeDepartmentName ?? '全部部门'}`}
              />
            </Select>
          </Field>
          <Field label="代理人" htmlFor="gf-proxy-agent">
            <Select id="gf-proxy-agent" value={agentId} onChange={(e) => agent(e.target.value)}>
              <option value="">请选择</option>
              <Options of={meta.staff.filter((s) => s.id !== source?.staffId && s.id !== session.staff.id)} />
            </Select>
          </Field>
          <Field label="开始日" htmlFor="gf-proxy-from">
            <Input id="gf-proxy-from" type="date" min={source?.validFrom ?? undefined} value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="截止日" htmlFor="gf-proxy-until">
            <Input id="gf-proxy-until" type="date" min={from} max={source?.validUntil ?? undefined} value={until} onChange={(e) => setUntil(e.target.value)} />
          </Field>
        </div>
      ) : (
        <p className="text-[14px]">
          撤销 {list.data?.find((p) => p.id === revoke)?.agent} 的第 {revoke} 号代理，原结论保留。
        </p>
      )}
      <Field label={revoke ? '撤销原因' : '代理原因'} htmlFor="gf-proxy-reason">
        <Input id="gf-proxy-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <Button disabled={pending || reason.trim().length < 2 || (!revoke && (!memberId || !agentId || !from || until < from))} loading={save.isPending} onClick={() => save.mutate()}>
        {revoke ? '确认撤销' : '设置代理'}
      </Button>
      {revoke && (
        <Button variant="ghost" onClick={() => setRevoke(null)}>
          取消
        </Button>
      )}
    </section>
  );
}
