import { money } from './format';
import { uuid } from '../../lib/utils';
import { conciergeFetch as fetch } from './api';

import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Camera, Check, ChevronRight, FileText, ImagePlus, Plus, RefreshCw, Wallet, X } from 'lucide-react';
import type { Balance, Member, Receipt, Upload } from './types';
import { useSubmit } from '../../lib/useSubmit';
import { Field } from './WorkspaceParts';
import { EvidenceImages, prepareEvidence } from './ReceiptEvidence';
import { Dialog, Notice, date, displayMoney } from './ReceiptParts';

// 操作编号：内网用 http://IP 打开时没有 crypto.randomUUID（只在 HTTPS / localhost 下有），统一用带降级的 uuid()（8.0.15）
const uid = () => uuid();

export function BalanceEvidencePicker({
  memberId,
  receipts,
  onUploading,
  onDirty,
  existingUploadIds = [],
  existingReceiptIds = [],
}: {
  memberId: string;
  receipts: Receipt[];
  onUploading?: (working: boolean) => void;
  onDirty?: () => void;
  existingUploadIds?: string[];
  existingReceiptIds?: string[];
}) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const { busy: working, error, setError, submit } = useSubmit((e) => (e instanceof Error ? e.message : '上传失败，请重试。'));
  const [search, setSearch] = useState('');
  const candidates = receipts.filter((r) => (r.memberId === memberId || r.payments.some((p) => p.memberId === memberId)) && (!search || `${r.number} ${r.store}`.includes(search)));
  async function upload(files: FileList | null) {
    if (!files?.length || working) return;
    if (files.length > 4) {
      setError('每次最多上传4张图片。');
      return;
    }
    onUploading?.(true);
    await submit(async () => {
      const prepared = await prepareEvidence(Array.from(files));
      const fd = new FormData();
      prepared.forEach((f) => fd.append('files', f));
      fd.append('memberId', memberId);
      const response = await fetch('/api/concierge/uploads', {
        method: 'POST',
        body: fd,
      });
      const body = (await response.json()) as {
        uploads?: Upload[];
        error?: string;
      };
      if (!response.ok || !body.uploads?.length) throw new Error(body.error || '图片上传失败。');
      setUploads((old) => {
        const combined = [...old, ...body.uploads!];
        return combined.filter((u, i) => combined.findIndex((v) => v.id === u.id) === i && !existingUploadIds.includes(u.id));
      });
      onDirty?.();
    });
    onUploading?.(false);
  }
  return (
    <div className="balance-evidence-picker">
      <div className="receipt-section-title">
        <span>
          <Camera size={14} />
        </span>
        <h3>核对依据与手工关联</h3>
      </div>
      <p className="items-help">可附收银余额照片，并手工选择已登记消费单。不会按时间、金额或当前会员自动关联。</p>
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      <div className="evidence-pick-actions">
        <label className="btn btn-secondary small-btn">
          <Camera size={15} />
          拍摄余额依据
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            disabled={working}
            onChange={(e) => {
              void upload(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
        <label className="btn btn-secondary small-btn">
          <ImagePlus size={15} />
          选择图片
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            disabled={working}
            onChange={(e) => {
              void upload(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
        {working && (
          <span className="evidence-uploading">
            <RefreshCw size={14} className="spin" />
            正在上传，完成后可保存
          </span>
        )}
      </div>
      {uploads.length > 0 && (
        <div className="new-evidence-images">
          {uploads.map((u) => (
            <div key={u.id}>
              <img src={`/api/concierge/uploads/${u.id}`} alt="新上传余额核对依据" />
              <button
                type="button"
                aria-label="移除此次新增附件"
                onClick={() => {
                  setUploads((v) => v.filter((x) => x.id !== u.id));
                  onDirty?.();
                }}
              >
                <X size={14} />
              </button>
              <input type="hidden" name="uploadIds" value={u.id} />
            </div>
          ))}
        </div>
      )}
      <label className="search-field receipt-link-search">
        <FileText size={15} />
        <input aria-label="筛选可关联消费单" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="按单号或门店查找该会员相关记录" />
      </label>
      <div className="receipt-link-selection-count">已手工选择 {selected.length} 条消费记录；筛选不清除已选项。</div>
      {selected.map((id) => (
        <input key={id} type="hidden" name="receiptIds" value={id} />
      ))}
      <div className="receipt-link-options">
        {candidates.length ? (
          candidates.map((r) => {
            const existing = existingReceiptIds.includes(r.id);
            return (
              <label className={`receipt-link-option ${existing ? 'already-linked' : ''}`} key={r.id}>
                <input
                  type="checkbox"
                  value={r.id}
                  checked={existing || selected.includes(r.id)}
                  disabled={existing}
                  onChange={(e) => {
                    setSelected((old) => (e.target.checked ? [...old, r.id] : old.filter((id) => id !== r.id)));
                    onDirty?.();
                  }}
                />
                <span>
                  <strong>
                    {r.number || '单号待核'}
                    <em>{r.status}</em>
                    {existing && <b>已关联</b>}
                  </strong>
                  <small>
                    {r.store || '门店待核'} · {date(r.occurredAt)} · {r.amountCents == null ? '金额未知' : `¥ ${money(r.amountCents)}`}
                  </small>
                </span>
              </label>
            );
          })
        ) : (
          <p className="items-help">没有符合条件的消费记录。可以只附照片，不需要补造消费单。</p>
        )}
      </div>
      <Notice>选择关联只补充核对依据，不从消费金额推算余额，也不改变原消费记录。</Notice>
    </div>
  );
}

export function BalanceDetail({
  balance,
  member,
  receipts,
  busy,
  error,
  onClose,
  onReceipt,
  onAttach,
  readOnly = false,
}: {
  balance: Balance;
  readOnly?: boolean;
  member?: Member;
  receipts: Receipt[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onReceipt: (receipt: Receipt) => void;
  onAttach: (payload: Record<string, unknown>, requestId: string) => Promise<boolean>;
}) {
  const [adding, setAdding] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [localError, setLocalError] = useState('');
  const request = useRef('');
  const uploadIds = balance.uploadIds || [];
  const receiptIds = balance.receiptIds || [];
  function close() {
    if (busy || uploading) return;
    if (dirty && !confirm('新增依据尚未保存，确定关闭吗？')) return;
    onClose();
  }
  function openReceipt(r: Receipt) {
    if (busy || uploading) return;
    if (dirty && !confirm('新增依据尚未保存，查看消费凭证会放弃本次未保存追加。确定继续吗？')) return;
    onReceipt(r);
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readOnly || uploading || busy) return;
    const fd = new FormData(e.currentTarget);
    const uploaded = fd.getAll('uploadIds').map(String);
    const selected = fd.getAll('receiptIds').map(String);
    if (!uploaded.length && !selected.length) {
      setLocalError('请至少添加一张依据照片，或手工勾选一条相关消费记录。');
      return;
    }
    request.current ||= uid();
    if (
      await onAttach(
        {
          balanceId: balance.id,
          uploadIds: uploaded,
          receiptIds: selected,
          reason: String(fd.get('reason') || '').trim(),
        },
        request.current,
      )
    ) {
      setAdding(false);
      setDirty(false);
      request.current = '';
      setLocalError('');
    }
  }
  return (
    <Dialog title="余额核对记录与凭证" subtitle={`${member?.code || ''} ${member?.name || '关联会员'} · 历史核对记录`} onClose={close} wide>
      <div className="modal-content balance-detail-content">
        <div className="receipt-detail-banner balance-detail-banner">
          <div>
            <span>本次收银核实余额快照</span>
            <strong>¥ {money(balance.amountCents)}</strong>
            <p>核对发生时间：{date(balance.checkedAt)}</p>
          </div>
          <Wallet size={29} />
        </div>
        <Notice>这是某一时点的余额快照，不是一笔消费或充值。系统不会根据时间、余额差异自动扣款或关联消费。</Notice>
        <div className="balance-evidence-grid">
          <EvidenceImages ids={uploadIds} title="余额核对依据照片" compact />
          <section>
            <dl className="detail-grid">
              <div>
                <dt>核对操作人</dt>
                <dd>{balance.actorName}</dd>
              </div>
              <div>
                <dt>系统登记时间</dt>
                <dd>{date(balance.createdAt)}</dd>
              </div>
              <div>
                <dt>核对来源</dt>
                <dd>{balance.source || '未填写'}</dd>
              </div>
              <div>
                <dt>历史记录编号</dt>
                <dd>{balance.id}</dd>
              </div>
            </dl>
            <h3 className="detail-section-title">当时填写的核对依据</h3>
            <div className="preferences-box">{balance.note || '此记录未填写说明。'}</div>
            <h3 className="detail-section-title">
              人工关联的消费凭证 <span className="count-tag">{receiptIds.length}单</span>
            </h3>
            {receiptIds.length ? (
              <div className="linked-receipts">
                {receiptIds.map((id) => {
                  const r = receipts.find((x) => x.id === id);
                  return r ? (
                    <button key={id} className="linked-receipt" disabled={busy || uploading} onClick={() => openReceipt(r)}>
                      <FileText size={19} />
                      <span>
                        <strong>{r.number || '单号待核'}</strong>
                        <small>
                          {r.kind} · {r.status} · {date(r.occurredAt)}
                        </small>
                      </span>
                      <b>{displayMoney(r.amountCents)}</b>
                      <ChevronRight size={15} />
                    </button>
                  ) : (
                    <div className="linked-record-missing" key={id}>
                      关联记录暂未载入：{id}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="unlinked-balance">
                <FileText size={25} />
                <strong>这条历史余额尚未关联消费凭证</strong>
                <p>已有金额、说明和依据按历史保留；当前余额统一读取会员系统。</p>
              </div>
            )}
            {!readOnly && (
              <button
                className="btn btn-secondary full-width"
                onClick={() => {
                  if (adding && dirty && !confirm('新增依据尚未保存，确定收起吗？')) return;
                  setAdding((v) => !v);
                  setDirty(false);
                  setLocalError('');
                  request.current = '';
                }}
                disabled={busy || uploading}
              >
                <Plus size={15} />
                {adding ? '收起追加依据' : '追加照片 / 手工关联消费单'}
              </button>
            )}
          </section>
        </div>
        {!readOnly && adding && (
          <form className="append-evidence-form" onSubmit={submit}>
            {(error || localError) && (
              <div className="alert alert-error" role="alert">
                {localError || error}
              </div>
            )}
            <BalanceEvidencePicker
              memberId={balance.memberId}
              receipts={receipts}
              onUploading={setUploading}
              onDirty={() => setDirty(true)}
              existingUploadIds={uploadIds}
              existingReceiptIds={receiptIds}
            />
            <Field label="本次追加依据说明">
              <input name="reason" maxLength={1000} placeholder="例如：补充当时收银查询照片、人工核实关联原单" onChange={() => setDirty(true)} />
            </Field>
            <div className="append-evidence-actions">
              <small>只追加依据，不改金额、原核对人或核对时间。</small>
              <button className="btn btn-primary" disabled={busy || uploading}>
                {busy || uploading ? <RefreshCw size={15} className="spin" /> : <Check size={15} />} {busy ? '正在保存…' : uploading ? '等待图片上传' : '保存追加依据'}
              </button>
            </div>
          </form>
        )}
      </div>
      <div className="modal-footer">
        <span className="muted small">原始快照与追加操作均保留追溯</span>
        <button className="btn btn-secondary" disabled={busy || uploading} onClick={close}>
          关闭
        </button>
      </div>
    </Dialog>
  );
}
