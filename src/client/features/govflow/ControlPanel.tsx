import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { GfDocDetail } from '@shared/govflow';
import { CONTROL_LABELS, CONTROL_STATES, type ControlAction } from '@shared/govflow-control';
import { Badge, Button, Card, Field, Input, Options, Select, Textarea } from '../../components/ui';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { errorMessage } from '../../lib/api';
import { formatDateTime, uuid } from '../../lib/utils';

export function ControlPanel({ doc, onDone, refresh }: { doc: GfDocDetail; onDone: (d: GfDocDetail) => void; refresh: () => void }) {
  const session = useSession();
  const toast = useToast();
  const current = doc.control;
  const [action, setAction] = useState<ControlAction | ''>('');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [requirement, setRequirement] = useState('');
  const [due, setDue] = useState('');
  const url = `/api/gf/docs/${doc.id}/control`;
  const pending = useErpRecorded(['gf_act']).some((op) => op.staffId === session.staff.id && op.url === url);
  const correction = action === 'condition' || action === 'uphold' || action === 'return' || action === 'hard';
  const save = useMutation({
    mutationFn: () => {
      if (!action) throw new Error('请选择处理方式');
      const clientKey = uuid();
      return sendErpOp<GfDocDetail>({
        key: clientKey,
        type: 'gf_act',
        url,
        staffId: session.staff.id,
        staffName: session.staff.displayName,
        summary: `${doc.bizNo} · ${CONTROL_LABELS[action]}`,
        body: {
          clientKey,
          version: doc.version,
          flowId: doc.flowId,
          level: doc.currentLevel ?? doc.nodes.length,
          action,
          reason,
          evidence,
          requirement: correction ? requirement : '',
          dueOn: correction ? due : null,
        },
      });
    },
    onSuccess: (d) => {
      onDone(d);
      toast({ tone: 'success', title: '处理意见已记录' });
    },
    onError: (e) => toast({ tone: 'error', title: '请核对处理结果', body: errorMessage(e) }),
  });
  if (!current) return null;
  const latest = current.history.at(-1);
  return (
    <>
      <ErpPendingPanel types={['gf_act']} filter={(op) => op.url === url && op.staffId === session.staff.id} onFound={refresh} />
      {(!!latest || !!current.actions.length) && (
        <Card className="space-y-3 p-4" data-testid="gf-control">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-bold text-ink">内控处理</h2>
            {latest && <Badge tone={current.paused ? 'clay' : 'moss'}>{CONTROL_STATES[latest.state]}</Badge>}
          </div>
          {current.paused && latest && (
            <p className="rounded-md bg-paper-2 p-3 text-[14px] text-ink">
              第 {latest.level} 级已停止办理，审批与执行均被拦截。{current.responsible && `当前由 ${current.responsible} 处理。`}
              {latest.requirement && `请在 ${latest.dueOn} 前补正 ${latest.requirement}`}
            </p>
          )}
          <ol className="space-y-2 text-[13px] break-words text-ink-2">
            {current.history.map((e) => (
              <li key={e.id} className="border-l-2 border-line pl-3">
                <p className="font-semibold">
                  {CONTROL_LABELS[e.action]} · {e.actorName} · 第 {e.level} 级 · {formatDateTime(e.createdAt)}
                </p>
                <p>{e.reason}</p>
                <p>依据　{e.evidence}</p>
                {e.requirement && (
                  <p>
                    发起人于 {e.dueOn} 前补正　{e.requirement}
                  </p>
                )}
              </li>
            ))}
          </ol>
          {current.actions.length > 0 && (
            <div className="space-y-2">
              <Field label="处理方式" htmlFor="gf-control-action">
                <Select id="gf-control-action" value={action} onChange={(e) => setAction(e.target.value as ControlAction | '')}>
                  <option value="">请选择</option>
                  <Options of={current.actions} label={(a) => CONTROL_LABELS[a]} />
                </Select>
              </Field>
              {action && (
                <>
                  <p className="text-[13px] text-ink-2">裁决只处理经营争议，恢复后仍需完成原审批。违法、越权或缺强制凭证须先硬性拦截，补正后由内控复核。</p>
                  <Field label="事实、风险及书面意见" htmlFor="gf-control-reason">
                    <Textarea id="gf-control-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
                  </Field>
                  <Field label="凭据编号或书面依据" htmlFor="gf-control-evidence">
                    <Input id="gf-control-evidence" maxLength={500} value={evidence} onChange={(e) => setEvidence(e.target.value)} />
                  </Field>
                  {correction && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Field label={`由发起人 ${doc.createdByName} 补正`} htmlFor="gf-control-requirement">
                        <Input id="gf-control-requirement" value={requirement} maxLength={500} onChange={(e) => setRequirement(e.target.value)} />
                      </Field>
                      <Field label="补正截止日" htmlFor="gf-control-due">
                        <Input id="gf-control-due" type="date" value={due} min={session.calendarToday} onChange={(e) => setDue(e.target.value)} />
                      </Field>
                    </div>
                  )}
                  <Button
                    variant={action === 'terminate' ? 'danger' : 'primary'}
                    disabled={pending || reason.trim().length < 2 || evidence.trim().length < 2 || (correction && (!due || requirement.trim().length < 2))}
                    loading={save.isPending}
                    onClick={() => save.mutate()}
                    data-testid="gf-control-save"
                  >
                    {CONTROL_LABELS[action]}
                  </Button>
                </>
              )}
            </div>
          )}
        </Card>
      )}
    </>
  );
}
