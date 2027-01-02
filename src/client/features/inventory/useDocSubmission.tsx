import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Link } from 'react-router';
import { CloudOff, RotateCw, Search } from 'lucide-react';
import type { InvDoc } from '@shared/inventory';
import type { ErpOpLookup } from '@shared/erp';
import { api, ApiError, errorMessage, isRejected, notSentAsRejection } from '../../lib/api';
import { uuid } from '../../lib/utils';
import { Button, Notice } from '../../components/ui';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import type { FormState } from './docDraft';
import { type DocDraftStore, type DocPending, draftWarning } from './docDraftStorage';
import type { FormScope } from './docFormScope';

type Phase =
  | { kind: 'edit' }
  | { kind: 'submitting' }
  | { kind: 'uncertain'; pending: DocPending; checking?: boolean; notFound?: boolean; message?: string; original?: InvDoc }
  | { kind: 'editUnknown' }
  | { kind: 'done'; doc: InvDoc; replayed: boolean; docs?: InvDoc[] };

interface Options {
  today: string;
  scope: FormScope;
  editing?: InvDoc;
  draft?: DocDraftStore;
  form: FormState;
  setForm: Dispatch<SetStateAction<FormState>>;
  invalidate: () => void;
  refreshMaterials: () => void;
  onReset?: () => void;
}

export function useDocSubmission({ today, scope, editing, draft, form, setForm, invalidate, refreshMaterials, onReset }: Options) {
  const toast = useToast();
  const [phase, setPhase] = useState<Phase>(() => (draft?.initial?.pending ? { kind: 'uncertain', pending: draft.initial.pending } : { kind: 'edit' }));
  const [error, setError] = useState<ApiError | null>(null);
  const [storageFailed, setStorageFailed] = useState(false);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const busy = useRef(false);

  // 页面切走、刷新或从物品档案回来时，最后一次输入也要能找回。提交中的原请求不可被草稿覆盖。
  useLayoutEffect(() => {
    if (!draft || phase.kind !== 'edit') return;
    const empty =
      form.docDate === today &&
      !form.lines.length &&
      !form.note &&
      !form.handler &&
      !form.supplierId &&
      !form.selfMode &&
      !form.perLineWarehouse &&
      !form.departmentId &&
      !form.sourceDocId &&
      !form.purchaseOrderId &&
      !form.photos?.length &&
      !form.arrivedOn &&
      !form.warehouseId &&
      !form.coAcceptorId &&
      !form.usePurpose &&
      !form.countLocations?.length;
    setStorageFailed(!draft.save(empty ? null : { form }));
  }, [draft, form, phase.kind, today]);

  const clear = () => {
    if (!draft || !draft.save(null)) {
      setStorageFailed(true);
      return false;
    }
    return true;
  };

  const finish = (doc: InvDoc, replayed: boolean, docs?: InvDoc[]) => {
    if (!editing && !clear()) toast({ tone: 'info', title: '单据已保存，请核对本机草稿', body: '本机记录有变化，请勿重复登记。' });
    invalidate();
    setPhase({ kind: 'done', doc, replayed, docs });
  };

  const send = async (body: unknown) => {
    const retry = phase.kind === 'uncertain';
    if (busy.current || (!retry && phase.kind !== 'edit')) return;
    const pending = retry ? phase.pending : { body };
    if (!editing && !draft?.save({ form, pending })) {
      setStorageFailed(true);
      return;
    }
    busy.current = true;
    setError(null);
    setStorageFailed(false);
    setPhase({ kind: 'submitting' });
    try {
      if (editing) {
        const doc = await api.put<InvDoc>(`${scope.api}/${editing.id}`, body);
        finish(doc, false);
      } else {
        const result = await api.post<{ doc: InvDoc; docs?: InvDoc[]; replayed: boolean }>(scope.api, pending.body, { timeoutMs: 20_000, ...(retry ? { pendingRetry: true } : {}) });
        if (!result?.doc?.id) throw new Error('没有收到完整单据');
        finish(result.doc, result.replayed, result.docs);
      }
    } catch (raw) {
      const e = retry ? raw : notSentAsRejection(raw);
      const conflict = e instanceof ApiError && e.code === 'IDEMPOTENCY_CONFLICT';
      if (editing && !isRejected(e)) {
        setPhase({ kind: 'editUnknown' });
      } else if (!editing && (retry || conflict || !isRejected(e))) {
        const saved = conflict ? { ...pending, conflict: true } : pending;
        if (conflict && !draft?.save({ form, pending: saved })) setStorageFailed(true);
        setPhase({ kind: 'uncertain', pending: saved, message: retry && isRejected(e) ? '重提未通过，之前的请求仍可能生效。' : undefined });
      } else {
        if (!editing && !draft?.save({ form })) setStorageFailed(true);
        setPhase({ kind: 'edit' });
        if (e instanceof ApiError) {
          setError(e);
          if (e.code === 'COUNT_STALE' || e.code === 'INSUFFICIENT_STOCK') refreshMaterials();
        }
      }
    } finally {
      busy.current = false;
    }
  };

  const check = async (abandon = false) => {
    if (phase.kind !== 'uncertain' || busy.current) return;
    busy.current = true;
    setConfirmAbandon(false);
    setPhase({ ...phase, checking: true });
    try {
      if (abandon) {
        const decision = await api.post<ErpOpLookup>(`/api/erp/ops/${form.clientKey}/abandon`, { type: 'inv_doc', summary: '库存单据未查到结果，经办人确认作废原操作编号' });
        if (decision.abandoned && !decision.found) {
          const next = { ...form, clientKey: uuid() };
          if (!draft?.save({ form: next })) {
            setStorageFailed(true);
            setPhase({ ...phase, checking: false });
            return;
          }
          setForm(next);
          setPhase({ kind: 'edit' });
          toast({ tone: 'info', title: '原操作编号已作废，请核对内容后再提交' });
          return;
        }
      }
      const result = await api.get<{ found: boolean; doc?: InvDoc; docs?: InvDoc[] }>(`${scope.api}/by-key/${form.clientKey}`);
      if (result.found && result.doc?.id) {
        if (phase.pending.conflict) setPhase({ ...phase, checking: false, notFound: false, original: result.doc });
        else finish(result.doc, true, result.docs);
      } else if (result.found === false) setPhase({ ...phase, checking: false, notFound: true });
      else throw new Error('没有收到完整的核对结果');
    } catch (e) {
      setPhase({ ...phase, checking: false, message: `暂时无法确认，请保留本页。${errorMessage(e)}` });
    } finally {
      busy.current = false;
    }
  };

  const notice = (
    <>
      {storageFailed && <Notice tone="error" title={draftWarning} />}
      {phase.kind === 'editUnknown' && editing && (
        <Notice tone="warning" title="修改结果待确认">
          <Link to={scope.docLink(editing.id)} className="underline">
            查看原单 {editing.docNo}
          </Link>
          ，核对后再处理。
        </Notice>
      )}
      {phase.kind === 'uncertain' && (
        <Notice
          tone="warning"
          title={phase.pending.conflict ? '操作编号已被使用，请核对原单' : '结果待确认'}
          icon={<CloudOff className="size-5" />}
          action={
            <>
              <Button size="sm" variant="primary" loading={phase.checking} icon={<Search className="size-4" />} onClick={() => void check()}>
                查回结果
              </Button>
              {phase.notFound && (
                <>
                  {!phase.pending.conflict && (
                    <Button size="sm" variant="secondary" disabled={phase.checking} icon={<RotateCw className="size-4" />} onClick={() => void send(phase.pending.body)}>
                      按原内容重新提交
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={phase.checking} onClick={() => setConfirmAbandon(true)}>
                    作废原编号
                  </Button>
                </>
              )}
              {phase.original && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={phase.checking}
                  onClick={() => {
                    if (clear()) onReset?.();
                  }}
                >
                  已核对原单，放弃本次填写
                </Button>
              )}
            </>
          }
        >
          {phase.original ? (
            <Link className="underline" target="_blank" rel="noopener" to={scope.docLink(phase.original.id)}>
              查看原单 {phase.original.docNo}
            </Link>
          ) : phase.notFound ? (
            '暂未查到，原请求仍可能生效。请勿另开新单。'
          ) : (
            '请先查回原单，避免重复记账。'
          )}
          {phase.message && <p>{phase.message}</p>}
        </Notice>
      )}
      <Dialog
        open={confirmAbandon}
        onClose={() => setConfirmAbandon(false)}
        title="作废原操作编号？"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmAbandon(false)}>
              继续核对
            </Button>
            <Button variant="primary" onClick={() => void check(true)}>
              确认作废原编号
            </Button>
          </>
        }
      >
        服务器确认尚未登记后才会作废编号，保留已填内容供你核对。已经登记的单据不会撤销。
      </Dialog>
    </>
  );
  return { phase, send, error, setError, clear, notice };
}
