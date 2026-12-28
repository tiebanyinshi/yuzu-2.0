// 财务 → 开票 → 通联开票（店主 2026-12-19 TL28「印码自助＋前台代开」，TL29–TL35；docs/ALLINPAY.md 第 13 节）。
// 看：现在交不交通联（不交的写原因）、重复开票（客人扫码开了、前台也开了，等财务冲红其中一张）。
// 改（店主、店总，settings.manage）：总开关、印码、前台自动交，两类开票内容（名称、税收分类编码、税率、优惠政策、单位），发票备注。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ReceiptText } from 'lucide-react';
import { formatAmount } from '@shared/money';
import { EINVOICE_POLICY_LABELS, EINVOICE_RATES, type EinvoiceItem, type EinvoiceRules, type EinvoiceSettingsView } from '@shared/sales-invoices';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useCan } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { formatDateTime } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, Select } from '../../components/ui';
import { DialogActions, ValueOptions, TextField } from '../inventory/formParts';
import { useRun } from '../inventory/useRun';

export const EINVOICE_KEY = ['sales-invoices', 'einvoice'] as const;
const rateText = (r: number | null) => (r === null ? '没填' : `${r / 100}%`);

export function EinvoiceSettingsCard() {
  const can = useCan();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const { run, busy: checking } = useRun({ toastErrors: true });
  const q = useQuery({ queryKey: EINVOICE_KEY, queryFn: () => api.get<EinvoiceSettingsView>('/api/erp/einvoice/settings') });
  const v = q.data;
  if (!v) return null;
  const manage = can('settings.manage');
  const askOpen = () =>
    run(async () => {
      const r = await api.post<{ opened: boolean; message: string }>('/api/erp/einvoice/open-status', {});
      toast({ tone: r.opened ? 'success' : 'error', title: r.opened ? '通联说：这个商户号开通了数电发票' : '通联说：这个商户号还没开通数电发票', body: r.message || undefined });
    });
  return (
    <Card className="space-y-3 p-4" data-testid="einvoice-settings-card">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex size-8 items-center justify-center rounded-full bg-lake-soft text-lake">
          <ReceiptText className="size-4" />
        </span>
        <p className="text-[15px] font-bold">通联全电发票</p>
        <Badge tone={v.active ? 'pine' : 'clay'}>{v.active ? '在交通联' : '没在交'}</Badge>
        {v.env && <Badge tone={v.env === 'prod' ? 'ink' : 'yuzu'}>{v.env === 'prod' ? '正式环境' : '通联测试环境（开出来的不是真发票）'}</Badge>}
        <span className="ml-auto flex flex-wrap gap-2">
          {manage && (
            <Button size="sm" variant="ghost" loading={checking} onClick={() => void askOpen()} data-testid="einvoice-open-status">
              问通联开通了没有
            </Button>
          )}
          {manage && (
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)} data-testid="einvoice-settings-edit">
              设置
            </Button>
          )}
        </span>
      </div>
      {v.active ? (
        <p className="text-[13px] text-ink-2">
          {v.rules.autoIssue ? '前台登记抬头以后一分钟以内交通联开' : '前台登记以后，财务点「交给通联开」'}
          {v.rules.printQr ? '；结账小票印通联开票码，客人微信扫码自己开（发票进微信卡包）' : '；结账小票不印通联的码'}。开好、冲好由柚子每分钟去通联查回，PDF 存进柚子。 服务类按「
          {v.rules.service.goodsName}」{rateText(v.rules.service.ratePermyriad)}，会员充值按「{v.rules.recharge.goodsName}」{rateText(v.rules.recharge.ratePermyriad)}
          {v.rules.recharge.policyCode !== null ? `（${EINVOICE_POLICY_LABELS[v.rules.recharge.policyCode] ?? `政策 ${v.rules.recharge.policyCode}`}）` : ''}。
        </p>
      ) : (
        <Notice tone="warning" title="现在不交通联开票，也不在小票上印通联的码" data-testid="einvoice-blockers">
          <ul className="list-disc pl-5">
            {v.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
          {v.configured && <p className="mt-1">已经交出去的照样每分钟查回、冲红照样能交。</p>}
        </Notice>
      )}
      {!!v.lateIssues?.length && (
        <Notice tone="error" title="旧开票单号后来开出了发票，请财务核对" data-testid="einvoice-late-issues">
          <p>先核对原申请与通联记录，避免再次开票。若已重复开票，请核对后冲红多开的一张。下列旧单号查到已冲红后会自动撤下。</p>
          <ul className="mt-1.5 space-y-0.5">
            {v.lateIssues.map((item) => (
              <li key={item.orderNo} className="num">
                申请 {item.requestNo} · 旧单号 {item.orderNo} · 查到已开 {formatDateTime(item.detectedAt)}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {v.duplicates.length > 0 && (
        <Notice tone="error" title={`重复开票 ${v.duplicates.length} 张：客人扫小票上的码开了，这张结账单又有一张前台的`} data-testid="einvoice-duplicates">
          <p>请冲红其中一张（一般冲红前台那张：在下面找到它点「作废」）；冲红以后客人扫码开的那张会自动记进来。</p>
          <ul className="mt-1.5 space-y-0.5">
            {v.duplicates.map((d) => (
              <li key={d.qrId} className="num">
                结账单 {d.checkoutNo} · 客人开的 {d.invoiceNo} ¥{formatAmount(d.issuedCents)}
                {d.activeRequestNo ? ` · 前台的 ${d.activeRequestNo}` : ''} · {formatDateTime(d.createdAt)}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      <EinvoiceSettingsDialog open={editing} rules={v.rules} onClose={() => setEditing(false)} />
    </Card>
  );
}

function ItemFields({ prefix, value, onChange }: { prefix: string; value: EinvoiceItem; onChange: (v: EinvoiceItem) => void }) {
  const set = (patch: Partial<EinvoiceItem>) => onChange({ ...value, ...patch });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <TextField label="开票内容（商品名称）" id={`${prefix}-name`} value={value.goodsName} onValue={(v) => set({ goodsName: v })} maxLength={40} data-testid={`${prefix}-name`} />
      <Field label="税收分类编码（19 位）" htmlFor={`${prefix}-code`}>
        <Input
          id={`${prefix}-code`}
          value={value.taxCode}
          maxLength={19}
          inputMode="numeric"
          className="num"
          onChange={(e) => set({ taxCode: e.target.value.replace(/\D/g, '') })}
          data-testid={`${prefix}-code`}
        />
      </Field>
      <Field label="税率" htmlFor={`${prefix}-rate`} hint="以会计说的为准">
        <Select
          id={`${prefix}-rate`}
          value={value.ratePermyriad === null ? '' : String(value.ratePermyriad)}
          onChange={(e) => set({ ratePermyriad: e.target.value === '' ? null : Number(e.target.value) })}
          data-testid={`${prefix}-rate`}
        >
          <option value="">没填（不交通联）</option>
          <ValueOptions values={EINVOICE_RATES} labels={rateText} />
        </Select>
      </Field>
      <Field label="优惠政策" htmlFor={`${prefix}-policy`}>
        <Select id={`${prefix}-policy`} value={value.policyCode === null ? '' : String(value.policyCode)} onChange={(e) => set({ policyCode: e.target.value === '' ? null : Number(e.target.value) })}>
          <option value="">没有</option>
          {Object.entries(EINVOICE_POLICY_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      <TextField label="单位（可空）" id={`${prefix}-unit`} value={value.unit} onValue={(v) => set({ unit: v })} maxLength={10} />
    </div>
  );
}

function EinvoiceSettingsDialog({ open, rules, onClose }: { open: boolean; rules: EinvoiceRules; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<EinvoiceRules>(rules);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useResetOnOpen(open, () => {
    setDraft(rules);
    setError(null);
  });
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.put('/api/erp/einvoice/settings', draft);
      toast({ tone: 'success', title: '通联开票设置已保存' });
      onClose();
    } catch (e) {
      // 超时、断网、5xx：可能已经存上了。设置是整份覆盖，原样再点一次结果一样
      setError(isRejected(e) ? errorMessage(e) : `结果待确认：${errorMessage(e)}。关掉看一眼卡片上的设置，没改上再点一次保存`);
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ['sales-invoices'] });
    }
  };
  const check = (key: 'enabled' | 'printQr' | 'autoIssue', title: string, desc: string) => (
    <label className="flex items-start gap-2 text-[13px] text-ink-2">
      <input type="checkbox" checked={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })} className="mt-0.5" data-testid={`einvoice-${key}`} />
      <span>
        <span className="font-semibold">{title}</span>：{desc}
      </span>
    </label>
  );
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title="通联开票设置"
      description="开票内容、税收分类编码、税率请按会计给的填；税率没填的不交通联。"
      width="max-w-2xl"
      footer={<DialogActions onCancel={onClose} busy={busy} onConfirm={save} testId="einvoice-settings-save" confirmLabel="保存" />}
    >
      {/* 保存在路上时整张表锁住（R37）：回来以前改的不会被盖掉、也不会混进这次 */}
      <fieldset disabled={busy} className="space-y-4">
        <div className="space-y-2">
          {check('enabled', '交通联开票', '打开以后，下面两项才起作用')}
          {check('printQr', '结账小票印通联开票码', '客人微信扫码、自己填抬头开，发票进微信卡包')}
          {check('autoIssue', '前台登记以后自动交通联开', '关着时由财务在这里点「交给通联开」')}
        </div>
        <section className="space-y-2">
          <p className="text-[13px] font-bold">结账单、协议单位回款开什么</p>
          <ItemFields prefix="einvoice-service" value={draft.service} onChange={(service) => setDraft({ ...draft, service })} />
        </section>
        <section className="space-y-2">
          <p className="text-[13px] font-bold">会员充值开什么</p>
          <ItemFields prefix="einvoice-recharge" value={draft.recharge} onChange={(recharge) => setDraft({ ...draft, recharge })} />
        </section>
        <TextField label="发票备注（可空，最多 100 字）" id="einvoice-remark" value={draft.remark} onValue={(v) => setDraft({ ...draft, remark: v })} maxLength={100} />
        {error && <Notice tone="error" title={error} />}
      </fieldset>
    </Dialog>
  );
}
