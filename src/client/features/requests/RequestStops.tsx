// 申请后终止（docs/DEPT_ITEMS.md 第 4 节）：需求单详情与采购商城的单据详情共用。
// 部门勾不要的几行、写原因；没下单的主管确认，已下单的采购问过供应商再确认。终止的是还没到的全部，到了的走部门退库。

import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban } from 'lucide-react';
import { formatQty } from '@shared/quantity';
import { REQUEST_STOP_STATUS_LABELS, type RequestStop, type RequestStopLine, type RequestStops } from '@shared/request-stops';
import { api, errorMessage } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { formatDateTime } from '../../lib/utils';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Dialog } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Badge, Button, Card, ConfirmCheck, Field, Notice, Textarea } from '../../components/ui';
import { useDeptSubmit } from '../dept-items/useDeptSubmit';
import { DialogActions, AreaField } from '../inventory/formParts';

const STATUS_TONE = { pending: 'yuzu', approved: 'neutral', declined: 'clay', withdrawn: 'neutral' } as const;
const REASONS = ['不需要了', '数量报多了', '已经从别处买到', '型号选错了'];

const names = (lines: { name: string }[]) =>
  `${lines
    .slice(0, 3)
    .map((l) => l.name)
    .join('、')}${lines.length > 3 ? ` 等 ${lines.length} 样` : ''}`;

type Ask = { kind: 'approve' | 'decline'; lines: RequestStopLine[] };

/** version：需求单的进度变了就重新取 */
export function RequestStopsPanel({ requestId, version }: { requestId: number; version: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['inv', 'request-stops', requestId, version], queryFn: () => api.get<RequestStops>(`/api/erp/requests/${requestId}/stops`), placeholderData: (p) => p });
  const pending = useErpPending(['request_stop']);
  const { submit, busy, error, clearError } = useDeptSubmit('request_stop');
  const [asking, setAsking] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const url = `/api/erp/requests/${requestId}/stops`;

  const lines = q.data?.lines ?? [];
  const shown = lines.filter((l) => l.stop || l.past.length > 0);
  const open = lines.filter((l) => l.can.request);
  const deciding = lines.filter((l) => l.can.decide);
  const ready = deciding.filter((l) => l.plan);
  const send = async (o: { url: string; body: Record<string, unknown>; summary: string; done: string }) => {
    const ok = await submit(o);
    // 商城的单据详情用自己的一套缓存
    await qc.invalidateQueries({ queryKey: ['shop'] });
    return ok;
  };
  const withdraw = (l: RequestStopLine) => void send({ url: `${url}/act`, body: { action: 'withdraw', items: [{ stopId: l.stop!.id }] }, summary: `撤回终止：${l.name}`, done: '已撤回，照常采购' });
  const startAsk = (a: Ask) => {
    clearError();
    setAsk(a);
  };

  if (q.error) return <Notice tone="error" title={`终止的情况没有取回来：${errorMessage(q.error)}`} />;
  if (!shown.length && !open.length && !pending.length) return null;
  const blocked = busy || pending.length > 0;
  return (
    <Card className="space-y-3 p-4" data-testid="request-stops">
      <ErpPendingPanel types={['request_stop']} onFound={() => void qc.invalidateQueries({ queryKey: ['shop'] })} />
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-[14px] font-bold">不要了</h3>
        {ready.length > 1 && (
          <Button size="sm" variant="primary" disabled={blocked} onClick={() => startAsk({ kind: 'approve', lines: ready })} data-testid="stop-approve-all">
            全部同意（{ready.length}）
          </Button>
        )}
        {open.length > 0 && (
          <Button
            size="sm"
            variant="secondary"
            icon={<Ban className="size-3.5" />}
            disabled={blocked}
            onClick={() => {
              clearError();
              setAsking(true);
            }}
            data-testid="stop-add"
          >
            终止采购
          </Button>
        )}
      </div>
      <p className="text-[12.5px] text-ink-3">还没到的可以终止；已经到部门的，在「部门资产」退库。</p>
      {shown.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {shown.map((l) => (
            <StopRow key={l.lineId} l={l} disabled={blocked} onWithdraw={() => withdraw(l)} onAsk={(kind) => startAsk({ kind, lines: [l] })} />
          ))}
        </ul>
      )}
      {error && !asking && !ask && <Notice tone="error" title={error} />}

      <StopForm
        open={asking}
        lines={lines}
        busy={busy}
        error={error}
        onClose={() => setAsking(false)}
        onSubmit={async (picked, reason) => {
          const direct = picked.every((l) => l.can.direct);
          const ok = await send({ url, body: { reason, lineIds: picked.map((l) => l.lineId) }, summary: `终止 ${names(picked)}`, done: direct ? '已终止' : '已申请终止，等确认' });
          if (ok) setAsking(false);
        }}
      />
      <ApproveDialog
        lines={ask?.kind === 'approve' ? ask.lines : null}
        busy={busy}
        error={error}
        onClose={() => setAsk(null)}
        onSubmit={async (items, note) => {
          const ok = await send({ url: `${url}/act`, body: { action: 'approve', note, items }, summary: `同意终止 ${names(ask!.lines)}`, done: '已终止' });
          if (ok) setAsk(null);
        }}
      />
      <ReasonDialog
        open={ask?.kind === 'decline'}
        title="不同意终止"
        description="写清为什么，申请人会收到。东西照常采购。"
        confirmLabel="不同意"
        danger
        busy={busy}
        testId="stop-decline"
        extra={error ? <Notice tone="error" title={error} className="mt-3" /> : null}
        onClose={() => setAsk(null)}
        onConfirm={(note) =>
          void send({
            url: `${url}/act`,
            body: { action: 'decline', note, items: ask!.lines.map((l) => ({ stopId: l.stop!.id })) },
            summary: `不同意终止 ${names(ask!.lines)}`,
            done: '已回复不同意',
          }).then((ok) => {
            if (ok) setAsk(null);
          })
        }
      />
    </Card>
  );
}

function StopRow({ l, disabled, onWithdraw, onAsk }: { l: RequestStopLine; disabled: boolean; onWithdraw: () => void; onAsk: (kind: Ask['kind']) => void }) {
  const s: RequestStop = l.stop ?? l.past[0]!;
  return (
    <li className="space-y-1.5 px-3 py-2.5" data-testid={`stop-line-${l.lineNo}`}>
      <p className="flex flex-wrap items-center gap-2 text-[13.5px]">
        <span className="font-semibold">{l.name}</span>
        <Badge tone={STATUS_TONE[s.status]}>{REQUEST_STOP_STATUS_LABELS[s.status]}</Badge>
        {s.status === 'approved' && s.qtyMilli !== null && (
          <span className="num text-[12.5px] text-ink-2">
            少要 {formatQty(s.qtyMilli)} / {formatQty(l.qtyMilli)} {l.unit}
          </span>
        )}
      </p>
      <p className="text-[12.5px] text-ink-2">
        {s.requestedBy.name} {formatDateTime(s.requestedAt)} 申请：{s.reason}
      </p>
      {s.decidedAt && s.status !== 'withdrawn' && (
        <p className="text-[12.5px] text-ink-3">
          {s.decidedByName} {formatDateTime(s.decidedAt)} {s.status === 'approved' ? '确认' : '不同意'}
          {s.decideNote && `：${s.decideNote}`}
        </p>
      )}
      {s.status === 'pending' && (
        <>
          <p className="text-[12.5px] text-ink-2">{l.blocked ? <span className="font-semibold text-ember">现在不能确认：{l.blocked}</span> : <PlanText l={l} />}</p>
          <div className="flex flex-wrap gap-2">
            {l.can.decide && (
              <>
                <Button size="sm" variant="primary" disabled={disabled || !l.plan} onClick={() => onAsk('approve')} data-testid={`stop-approve-${l.lineNo}`}>
                  同意终止
                </Button>
                <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onAsk('decline')} data-testid={`stop-decline-${l.lineNo}`}>
                  不同意
                </Button>
              </>
            )}
            {l.can.withdraw && (
              <Button size="sm" variant="ghost" disabled={disabled} onClick={onWithdraw} data-testid={`stop-withdraw-${l.lineNo}`}>
                撤回，还是要买
              </Button>
            )}
            {!l.can.decide && <span className="self-center text-[12.5px] text-ink-3">{l.plan?.stage === 'ordered' ? '等采购问过供应商后确认' : '等部门主管或采购确认'}</span>}
          </div>
        </>
      )}
    </li>
  );
}

function PlanText({ l }: { l: RequestStopLine }) {
  const p = l.plan;
  if (!p) return null;
  return (
    <span className="num">
      还没到、可以终止的：{formatQty(p.qtyMilli)} {l.unit}
      {p.po && p.baseMilli !== null && `，采购单 ${p.po.docNo} 少到 ${formatQty(p.baseMilli)} ${p.inventoryUnit}${p.extraMilli > 0 ? `（含按整箱多订的 ${formatQty(p.extraMilli)}）` : ''}`}
      {p.othersWaiting > 0 && `；同一行里另外 ${p.othersWaiting} 行需求照常等货`}
    </span>
  );
}

function StopForm({
  open,
  lines,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  lines: RequestStopLine[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (picked: RequestStopLine[], reason: string) => void;
}) {
  const [picked, setPicked] = useState<number[]>([]);
  const [reason, setReason] = useState('');
  const choices = lines.filter((l) => l.can.request);
  useResetOnOpen(open, () => {
    // 只有一行能终止的直接勾好
    setPicked(choices.length === 1 ? [choices[0]!.lineId] : []);
    setReason('');
  });
  const chosen = choices.filter((l) => picked.includes(l.lineId));
  const others = lines.filter((l) => !l.can.request && !l.stop && l.blocked);
  const direct = chosen.filter((l) => l.can.direct).length;
  const problem = chosen.length === 0 ? '请勾选不要的东西' : reason.trim().length < 2 ? '请写原因（至少 2 个字）' : null;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="终止采购"
      description="勾选不要的东西。终止的是还没到的全部数量；只想少买一点，请找采购改采购单。"
      footer={
        <>
          {problem && <span className="mr-auto text-[12.5px] text-ink-3">{problem}</span>}
          <DialogActions
            onCancel={onClose}
            keepCancel
            busy={busy}
            disabled={!!problem}
            danger
            onConfirm={() => onSubmit(chosen, reason.trim())}
            testId="stop-submit"
            confirmLabel={chosen.length > 0 && direct === chosen.length ? '直接终止' : '申请终止'}
          />
        </>
      }
    >
      <div className="space-y-3">
        <div className="space-y-2" data-testid="stop-choices">
          {choices.map((l) => (
            <ConfirmCheck key={l.lineId} tone="clay" checked={picked.includes(l.lineId)} onChange={(v) => setPicked((p) => (v ? [...p, l.lineId] : p.filter((x) => x !== l.lineId)))}>
              <span className="font-bold">{l.name}</span>
              <span className="block text-[12.5px] font-normal text-ink-2">{l.plan && <PlanText l={l} />}</span>
              <span className="block text-[12.5px] font-normal text-ink-3">
                {l.can.direct ? '还没下单，你可以直接终止' : l.plan?.stage === 'unordered' ? '还没下单，部门主管或采购确认后终止' : '采购问过供应商后确认'}
              </span>
            </ConfirmCheck>
          ))}
        </div>
        {others.map((l) => (
          <p key={l.lineId} className="text-[12.5px] text-ink-3">
            「{l.name}」{l.blocked}
          </p>
        ))}
        <Field label="原因" htmlFor="stop-reason">
          <Chips value={reason} onPick={setReason} />
          <Textarea id="stop-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} data-testid="stop-reason" />
        </Field>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

const Chips = ({ value, onPick }: { value: string; onPick: (v: string) => void }) => (
  <div className="mb-2 flex flex-wrap gap-2">
    {REASONS.map((r) => (
      <Button key={r} size="sm" variant={value === r ? 'primary' : 'secondary'} onClick={() => onPick(r)}>
        {r}
      </Button>
    ))}
  </div>
);

interface ApproveItem {
  stopId: number;
  expectedBaseMilli: number | null;
  expectedQtyMilli: number;
  keepExtra: boolean;
}

function ApproveDialog({
  lines,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  lines: RequestStopLine[] | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (items: ApproveItem[], note: string) => void;
}) {
  const [asked, setAsked] = useState(false);
  const [keep, setKeep] = useState<number[]>([]);
  const [note, setNote] = useState('');
  useResetOnOpen(lines !== null, () => {
    setAsked(false);
    setKeep([]);
    setNote('');
  });
  const list = lines ?? [];
  const ordered = list.some((l) => l.plan?.stage === 'ordered');
  const closes = [...new Set(list.filter((l) => l.plan?.closesPo && !keep.includes(l.lineId)).map((l) => l.plan!.po!.docNo))];
  return (
    <Dialog
      open={lines !== null}
      onClose={onClose}
      title="同意终止"
      footer={
        <>
          {ordered && !asked && <span className="mr-auto text-[12.5px] text-ink-3">请先问过供应商</span>}
          <DialogActions
            onCancel={onClose}
            keepCancel
            busy={busy}
            disabled={ordered && !asked}
            danger
            onConfirm={() =>
              onSubmit(
                list.map((l) => ({ stopId: l.stop!.id, expectedBaseMilli: l.plan!.baseMilli, expectedQtyMilli: l.plan!.qtyMilli, keepExtra: keep.includes(l.lineId) })),
                note.trim(),
              )
            }
            testId="stop-approve-submit"
            confirmLabel="同意终止"
          />
        </>
      }
    >
      <div className="space-y-3">
        <ul className="divide-y divide-line rounded-lg border border-line">
          {list.map((l) => (
            <li key={l.lineId} className="space-y-1 px-3 py-2.5">
              <p className="text-[14px] font-bold">{l.name}</p>
              <p className="text-[12.5px] text-ink-2">
                <PlanText l={l} />
              </p>
              <p className="text-[12.5px] text-ink-3">原因：{l.stop?.reason}</p>
              {!!l.plan?.extraMilli && (
                <ConfirmCheck checked={!keep.includes(l.lineId)} onChange={(v) => setKeep((k) => (v ? k.filter((x) => x !== l.lineId) : [...k, l.lineId]))}>
                  按整箱多订的 {formatQty(l.plan.extraMilli)} {l.plan.inventoryUnit} 也一起终止
                </ConfirmCheck>
              )}
            </li>
          ))}
        </ul>
        {closes.length > 0 && <Hint>采购单 {closes.join('、')} 没有要到的东西了，会一起关闭。</Hint>}
        {ordered && <Hint>付过款、报销过或开过票的，系统会通知财务跟进退款。以前发给供应商的确认、发货链接会作废，还有东西要到的请重新发一份。</Hint>}
        {ordered && (
          <ConfirmCheck checked={asked} onChange={setAsked}>
            已经问过供应商，没到的不再送来
          </ConfirmCheck>
        )}
        <AreaField label="说明（选填）" id="stop-note" value={note} onValue={setNote} maxLength={200} data-testid="stop-note" />
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

const Hint = ({ children }: { children: ReactNode }) => <p className="text-[12.5px] text-ink-2">{children}</p>;
