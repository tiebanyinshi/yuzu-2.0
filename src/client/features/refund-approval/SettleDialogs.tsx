// 批准以后的两种办法：CompleteDialog 照原收款方式退（收银员）；PayDialog 公司转账，填流水号、传凭证（财务）。
import { useRef, useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { formatYuan } from '@shared/money';
import type { OaAttachment } from '@shared/oa';
import type { RefundRequestView } from '@shared/refund-requests';
import { errorMessage } from '../../lib/api';
import { Dialog } from '../../components/Overlay';
import { Button, Field, IconButton, Input, Notice } from '../../components/ui';
import { RefundDrawerField, RefundLineList, useRefundLines } from '../membership/RefundLines';
import { uploadPhoto } from '../oa/oaImage';
import { useRefundOp } from './useRefundOp';

const VOUCHER_MAX = 5;

export function CompleteDialog({ r, onClose }: { r: RefundRequestView; onClose: () => void }) {
  const op = useRefundOp();
  const fill = useRefundLines(r.memberId, r.plan.lines, r.onlineRoute);
  const [tried, setTried] = useState(false);
  const submit = async () => {
    setTried(true);
    if (!fill.ready) return;
    const ok = await op.submit({ url: `/api/refund-requests/${r.id}/complete`, body: fill.body, summary: `${r.memberName}退储值 ${formatYuan(r.amount)}`, done: '已退储值' });
    if (ok) onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`给${r.memberName}退 ${formatYuan(r.amount)}`}
      description="扫码、银行卡先在商户后台原路退回，再把退款单号填在这里。退了不能作废。"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={op.busy}>
            取消
          </Button>
          <Button variant="danger" loading={op.busy} onClick={() => void submit()} data-testid="refund-complete-submit">
            确认已退给客人
          </Button>
        </div>
      }
    >
      <div className="grid gap-4">
        <RefundLineList state={fill} onlineRoute={r.onlineRoute} title="按原收款方式退" disabled={op.busy} />
        <RefundDrawerField state={fill} disabled={op.busy} />
        {tried && !fill.ready && <Notice tone="error" title={fill.missingRef ? '请填商户后台的退款单号' : '请选择从哪个钱箱退现金'} />}
        {op.error && <Notice tone="error" title={op.error} />}
      </div>
    </Dialog>
  );
}

export function PayDialog({ r, onClose }: { r: RefundRequestView; onClose: () => void }) {
  const op = useRefundOp();
  const [bankRef, setBankRef] = useState('');
  const [files, setFiles] = useState<OaAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const add = async (list: FileList | null) => {
    setUploading(true);
    setUploadError(null);
    try {
      for (const f of [...(list ?? [])].slice(0, VOUCHER_MAX - files.length)) {
        const a = await uploadPhoto(f, `${f.name.replace(/\.\w+$/, '') || '转账凭证'}.jpg`);
        setFiles((x) => [...x, a]);
      }
    } catch (e) {
      setUploadError(errorMessage(e));
    } finally {
      setUploading(false);
    }
  };
  const refError = bankRef.trim().length < 4 ? '请填银行流水号（至少 4 位）' : null;
  const submit = async () => {
    setTried(true);
    if (refError || files.length === 0) return;
    const ok = await op.submit({
      url: `/api/refund-requests/${r.id}/pay`,
      body: { bankRef: bankRef.trim(), attachmentIds: files.map((f) => f.id) },
      summary: `${r.memberName}退储值 ${formatYuan(r.amount)}，已转账`,
      done: '已登记打款',
    });
    if (ok) onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`登记打款 ${formatYuan(r.amount)}`}
      description="先从公司账户转账，再填流水号、传凭证。登记以后才算退完。"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={op.busy}>
            取消
          </Button>
          <Button variant="primary" loading={op.busy} disabled={uploading} onClick={() => void submit()} data-testid="refund-pay-submit">
            登记已打款
          </Button>
        </div>
      }
    >
      <div className="grid gap-4">
        <PayeeInfo r={r} />
        <Field label="银行流水号" htmlFor="refund-bank-ref" error={tried ? refError : null}>
          <Input id="refund-bank-ref" className="num" value={bankRef} maxLength={64} onChange={(e) => setBankRef(e.target.value)} />
        </Field>
        <div>
          <p className="text-[13px] font-semibold text-ink-2">转账凭证（最多 {VOUCHER_MAX} 张图片）</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {files.map((f) => (
              <li key={f.id} className="relative">
                <img src={f.thumbUrl ?? f.url} alt={f.fileName} className="size-20 rounded-md border border-line object-cover" />
                <IconButton label={`拿掉 ${f.fileName}`} className="absolute -right-2 -top-2 bg-card shadow-card" onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))}>
                  <Trash2 className="size-4" />
                </IconButton>
              </li>
            ))}
          </ul>
          <input
            ref={picker}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            className="hidden"
            aria-label="选择转账凭证"
            data-testid="refund-voucher"
            onChange={(e) => {
              void add(e.target.files);
              e.target.value = '';
            }}
          />
          {files.length < VOUCHER_MAX && (
            <Button className="mt-2" size="sm" variant="secondary" icon={<ImagePlus className="size-4" />} loading={uploading} onClick={() => picker.current?.click()}>
              上传凭证
            </Button>
          )}
          {(uploadError || (tried && files.length === 0)) && (
            <p className="mt-1.5 text-[12.5px] font-medium text-clay" role="alert">
              {uploadError ?? '请上传转账凭证'}
            </p>
          )}
        </div>
        {op.error && <Notice tone="error" title={op.error} />}
      </div>
    </Dialog>
  );
}

/** 转给谁：收款人和付款人不一致时醒目提示原因 */
export function PayeeInfo({ r }: { r: RefundRequestView }) {
  const rows = [
    ['付款人', r.payerName],
    ['收款人', r.payeeName],
    ['开户行', r.payeeBank],
    ['收款账号', r.payeeAccount],
  ];
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink-3">{k}</dt>
            <dd className="num min-w-0 font-semibold text-ink [overflow-wrap:anywhere]">{v}</dd>
          </div>
        ))}
      </dl>
      {r.payeeReason && <Notice tone="warning" title={`收款人和付款人不是同一个人：${r.payeeReason}`} data-testid="refund-payee-differs" />}
    </div>
  );
}
