// 供应商的准入与证照（8.0.7 供应链收尾 2.1）：待准入 / 已准入 / 暂停；证照（营业执照、食品经营许可证、卫生许可证、其他）的
// 号码、有效期至（空 = 长期）、照片或 PDF。负责人（「审核」权限）准入、暂停。
// 店主 2026-12-10（docs/ERP_SUPPLY_1209.md 第 13 节）：证照由新增供应商的人在「新增供应商」里一并填好（LicenseDraftsEditor），
// 档案里打开一家供应商是管理与审批：证照只读、负责人准入或暂停；到期换证、补登收在「补登 / 换证」后面，维护档案的人点开才有。
// 接口不变（证照照旧一张一张登记，撤下写原因、留记录）。

import { useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FilePlus2, FileText, Plus, ShieldCheck, Trash2, Upload } from 'lucide-react';
import type { Supplier } from '@shared/inventory';
import { LICENSE_KIND_LABELS, LICENSE_KINDS, SUPPLIER_ADMISSION_LABELS, type LicenseKind, type SupplierAdmission, type SupplierAdmissionView, type SupplierLicense } from '@shared/supply';
import { pdfMaxBytes } from '@shared/tunables';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { formatDateTime } from '../../lib/utils';
import { imagePayload } from '../../components/Images';
import { ReasonDialog } from '../../components/ReasonDialog';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, IconButton, Input, Notice, Select, Skeleton } from '../../components/ui';
import { useInvalidateInventory } from './queries';

const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error ?? new Error('读不了这个文件'));
    r.readAsDataURL(file);
  });

export const ADMISSION_TONES: Record<SupplierAdmission, 'pine' | 'yuzu' | 'clay'> = { approved: 'pine', pending: 'yuzu', suspended: 'clay' };

/** 供应商卡片上的准入与证照到期标记 */
export function AdmissionBadges({ s, today, remindDays }: { s: Supplier; today: string; remindDays: number }) {
  const days = s.licenseDue ? Math.round((Date.parse(`${s.licenseDue}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : null;
  return (
    <>
      {s.admission !== 'approved' && <Badge tone={ADMISSION_TONES[s.admission]}>{SUPPLIER_ADMISSION_LABELS[s.admission]}</Badge>}
      {days !== null && days <= remindDays && <Badge tone={days < 0 ? 'clay' : 'yuzu'}>{days < 0 ? '证照已过期' : `证照 ${days} 天后到期`}</Badge>}
    </>
  );
}

// ───────────────────────── 填一张证照（新增供应商时、补登换证时共用） ─────────────────────────

/** 还没登记的一张证照（页面上填着的） */
export interface LicenseDraft {
  /** 页面上区分每一张用（不发给服务端） */
  key: number;
  kind: LicenseKind;
  name: string;
  licenseNo: string;
  /** 有效期至；空 = 长期 */
  validUntil: string;
  file: File | null;
}

export const blankLicense = (key: number, kind: LicenseKind = 'business'): LicenseDraft => ({ key, kind, name: '', licenseNo: '', validUntil: '', file: null });

/** 这一张有没有填：号码、名称、文件都空着的算没填（新增供应商时可以不填证照） */
export const licenseDraftEmpty = (d: LicenseDraft) => !d.licenseNo.trim() && !d.name.trim() && !d.validUntil && !d.file;

/** 填了的这一张缺什么；没问题返回 null */
export function licenseDraftProblem(d: LicenseDraft, pdfMaxMb: number): string | null {
  if (!d.licenseNo.trim()) return '请填写证照号码';
  if (d.kind === 'other' && !d.name.trim()) return '「其他」证照请写名称';
  if (d.file && isPdf(d.file) && d.file.size > pdfMaxMb * 1024 * 1024) return `文件不能超过 ${pdfMaxMb} MB`;
  return null;
}

const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

/** 登记一张证照（同一种、同一个号码、同一个有效期的已经登记着的，服务端不另记一份，重提不会多出来） */
export async function registerLicense(supplierId: number, d: LicenseDraft, rules: { pdfMaxMb: number }): Promise<SupplierAdmissionView> {
  let media: Record<string, string> = {};
  if (d.file) {
    if (isPdf(d.file)) {
      if (d.file.size > pdfMaxBytes(rules)) throw new Error(`文件不能超过 ${rules.pdfMaxMb} MB`);
      media = { mime: 'application/pdf', data: await toBase64(d.file) };
    } else media = await imagePayload(d.file);
  }
  return api.post<SupplierAdmissionView>(
    `/api/inventory/suppliers/${supplierId}/licenses`,
    { kind: d.kind, name: d.name.trim(), licenseNo: d.licenseNo.trim(), validUntil: d.validUntil || null, ...media },
    { timeoutMs: 60_000 },
  );
}

/** 一张证照的几项（种类、名称、号码、有效期、照片或 PDF）；三列（四列时「营业执照」放不下）；testPrefix 不给时用原来的 license-no / license-until */
function LicenseFields({ draft, onChange, idPrefix, testPrefix, extra }: { draft: LicenseDraft; onChange: (d: LicenseDraft) => void; idPrefix: string; testPrefix?: string; extra?: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<LicenseDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className="grid gap-2 rounded-md bg-paper-2 p-2.5 sm:grid-cols-3">
      <Field label="种类" htmlFor={`${idPrefix}-kind`}>
        <Select id={`${idPrefix}-kind`} value={draft.kind} onChange={(e) => set({ kind: e.target.value as LicenseKind })} className="h-10">
          {LICENSE_KINDS.map((k) => (
            <option key={k} value={k}>
              {LICENSE_KIND_LABELS[k]}
            </option>
          ))}
        </Select>
      </Field>
      {draft.kind === 'other' && (
        <Field label="名称" htmlFor={`${idPrefix}-name`}>
          <Input id={`${idPrefix}-name`} value={draft.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} className="h-10" />
        </Field>
      )}
      <Field label="证照号码" htmlFor={`${idPrefix}-no`}>
        <Input
          id={`${idPrefix}-no`}
          value={draft.licenseNo}
          maxLength={64}
          onChange={(e) => set({ licenseNo: e.target.value })}
          className="h-10"
          data-testid={testPrefix ? `${testPrefix}-no` : 'license-no'}
        />
      </Field>
      <Field label="有效期至（空 = 长期）" htmlFor={`${idPrefix}-until`}>
        <Input
          id={`${idPrefix}-until`}
          type="date"
          value={draft.validUntil}
          onChange={(e) => set({ validUntil: e.target.value })}
          className="h-10"
          data-testid={testPrefix ? `${testPrefix}-until` : 'license-until'}
        />
      </Field>
      <div className="flex flex-wrap items-end gap-2 sm:col-span-3">
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp,application/pdf,.pdf"
          className="hidden"
          onChange={(e) => set({ file: e.target.files?.[0] ?? null })}
          data-testid={testPrefix ? `${testPrefix}-file` : undefined}
        />
        <Button size="sm" variant="secondary" icon={<Upload className="size-4" />} onClick={() => input.current?.click()}>
          {draft.file ? draft.file.name.slice(0, 24) : '照片或 PDF（选填）'}
        </Button>
        {extra}
      </div>
    </div>
  );
}

/**
 * 新增供应商时一并填的证照（店主 2026-12-10：由新增供应商的人填，负责人只看、只准入）。可以填几张，也可以都不填
 * （没有营业执照的准入不了，负责人看得到）；保存供应商以后逐张登记。
 */
export function LicenseDraftsEditor({ drafts, onChange, disabled = false }: { drafts: LicenseDraft[]; onChange: (next: LicenseDraft[]) => void; disabled?: boolean }) {
  const nextKey = () => Math.max(0, ...drafts.map((d) => d.key)) + 1;
  return (
    // 保存的请求没回来之前锁住（改了也不会随这次保存登记）
    <fieldset disabled={disabled} className="min-w-0 space-y-2.5 rounded-lg border border-line p-3 sm:col-span-3" data-testid="supplier-new-licenses">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="size-4 text-ink-3" />
        <span className="text-[13.5px] font-bold">证照资料</span>
        <span className="text-[12.5px] text-ink-3">由新增供应商的人填；准入要一张没过期（或长期）的营业执照</span>
      </div>
      {drafts.map((d, i) => (
        <LicenseFields
          key={d.key}
          draft={d}
          idPrefix={`new-lic-${d.key}`}
          testPrefix={`new-license-${i}`}
          onChange={(next) => onChange(drafts.map((x) => (x.key === d.key ? next : x)))}
          extra={
            drafts.length > 1 && (
              <IconButton label={`去掉第 ${i + 1} 张证照`} className="ml-auto" onClick={() => onChange(drafts.filter((x) => x.key !== d.key))}>
                <Trash2 className="size-4" />
              </IconButton>
            )
          }
        />
      ))}
      <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => onChange([...drafts, blankLicense(nextKey(), 'food')])} data-testid="new-license-more">
        再加一张证照
      </Button>
    </fieldset>
  );
}

// ───────────────────────── 档案里的准入与证照（管理与审批） ─────────────────────────

/** openForm：新增供应商时有证照没登记上，转到这家供应商后直接展开「补登 / 换证」 */
export function AdmissionSection({ supplier, openForm = false }: { supplier: Supplier; openForm?: boolean }) {
  const can = useCan();
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const invalidate = useInvalidateInventory();
  const key = ['inv', 'supplier-admission', supplier.id] as const;
  const view = useQuery({ queryKey: key, queryFn: () => api.get<SupplierAdmissionView>(`/api/inventory/suppliers/${supplier.id}/admission`) });
  const manage = can('inventory.master');
  const approver = can('inventory.approve');
  // 补登 / 换证：维护档案的人点开才有，默认收着（打开一家供应商是来管理、审批的）
  const [filling, setFilling] = useState(openForm && manage);
  const [draft, setDraft] = useState<LicenseDraft>(() => blankLicense(0));
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SupplierLicense | null>(null);
  const [suspending, setSuspending] = useState(false);
  const done = async (next: SupplierAdmissionView) => {
    qc.setQueryData(key, next);
    await invalidate();
  };
  const add = async () => {
    setError(null);
    const sent = draft;
    const problem = licenseDraftProblem(sent, session.rules.pdfMaxMb);
    if (problem) return setError(problem);
    setBusy('add');
    try {
      await done(await registerLicense(supplier.id, sent, session.rules));
      toast({ tone: 'success', title: '证照已登记', body: `${LICENSE_KIND_LABELS[sent.kind]} ${sent.licenseNo.trim()}` });
      // 只清这一次登记的那份（填写框在请求路上是锁着的，这里防万一）；换一个 key 让选文件的框重新来过
      setDraft((cur) => (cur === sent ? blankLicense(0) : cur));
      setFormKey((k) => k + 1);
    } catch (e) {
      // 结果不确定（超时、断网、服务器出错）：可能已经登记上了。原样再登记一次不会多记一张（同种类、号码、有效期的服务端不重复记）
      setError(e instanceof UncertainError ? `${errorMessage(e)}：结果待确认，先看上面的列表里有没有这张；没有就原样再点「登记证照」（不会重复记）` : errorMessage(e));
      if (e instanceof UncertainError) void view.refetch();
    } finally {
      setBusy(null);
    }
  };
  const approve = async () => {
    setBusy('approve');
    setError(null);
    try {
      await done(await api.post<SupplierAdmissionView>(`/api/inventory/suppliers/${supplier.id}/admission`, { action: 'approve' }));
      toast({ tone: 'success', title: '已准入', body: supplier.name });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const v = view.data;
  return (
    <section className="space-y-2.5 rounded-lg border border-line p-3 sm:col-span-3" data-testid="supplier-admission">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="size-4 text-ink-3" />
        <span className="text-[13.5px] font-bold">准入与证照</span>
        {v && <Badge tone={ADMISSION_TONES[v.admission]}>{SUPPLIER_ADMISSION_LABELS[v.admission]}</Badge>}
        {v?.admissionByName && (
          <span className="text-[12px] text-ink-3">
            {v.admissionByName} · {formatDateTime(v.admissionAt!)}
            {v.admissionNote ? ` · ${v.admissionNote}` : ''}
          </span>
        )}
        {v && approver && (
          <span className="ml-auto flex gap-1.5">
            {v.admission !== 'approved' && (
              <Button size="sm" variant="primary" loading={busy === 'approve'} disabled={!v.canApprove} onClick={() => void approve()} data-testid="admission-approve">
                准入
              </Button>
            )}
            {v.admission !== 'suspended' && (
              <Button size="sm" variant="ghost" onClick={() => setSuspending(true)} data-testid="admission-suspend">
                暂停
              </Button>
            )}
          </span>
        )}
      </div>
      {v && v.admission !== 'approved' && !v.canApprove && (
        <p className="text-[12.5px] text-ink-3" data-testid="admission-need-license">
          准入前要有一张没过期（或长期）的营业执照：请新增这家供应商的同事补登。
        </p>
      )}
      {!v ? (
        <Skeleton className="h-16" />
      ) : v.licenses.length === 0 ? (
        <p className="text-[12.5px] text-ink-3">还没有登记证照。</p>
      ) : (
        <ul className="divide-y divide-line/70 rounded-md border border-line" data-testid="supplier-licenses">
          {v.licenses.map((l) => {
            const days = l.validUntil ? Math.round((Date.parse(`${l.validUntil}T00:00:00Z`) - Date.parse(`${session.calendarToday}T00:00:00Z`)) / 86_400_000) : null;
            return (
              <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13px]">
                <span className="font-semibold">{l.kind === 'other' ? l.name : LICENSE_KIND_LABELS[l.kind]}</span>
                <span className="num text-ink-2">{l.licenseNo}</span>
                <span className="text-[12.5px] text-ink-3">{l.validUntil ? `有效期至 ${l.validUntil}` : '长期'}</span>
                {days !== null && days < 0 && <Badge tone="clay">已过期</Badge>}
                {days !== null && days >= 0 && days <= session.rules.licenseRemindDays && <Badge tone="yuzu">{days} 天后到期</Badge>}
                {l.media && (
                  <a href={l.media.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-lake hover:underline">
                    <FileText className="size-3.5" />
                    {l.media.kind === 'pdf' ? 'PDF' : '照片'}
                  </a>
                )}
                <span className="text-[12px] text-ink-3">{l.addedByName} 登记</span>
                {filling && (
                  <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setRemoving(l)}>
                    撤下
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {manage &&
        (filling ? (
          <div className="space-y-2" data-testid="license-fill">
            <p className="text-[12.5px] text-ink-3">补登漏填的证照，或到期换证（换证 = 撤下旧的、登记新的）。</p>
            <fieldset disabled={busy === 'add'} className="min-w-0">
              <LicenseFields
                key={formKey}
                draft={draft}
                onChange={setDraft}
                idPrefix="lic"
                extra={
                  <>
                    <Button size="sm" variant="primary" loading={busy === 'add'} onClick={() => void add()} data-testid="license-add">
                      登记证照
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setFilling(false);
                        setError(null);
                      }}
                    >
                      收起
                    </Button>
                  </>
                }
              />
            </fieldset>
          </div>
        ) : (
          <Button size="sm" variant="ghost" icon={<FilePlus2 className="size-4" />} onClick={() => setFilling(true)} data-testid="license-fill-open">
            补登 / 换证
          </Button>
        ))}
      {error && <Notice tone="error" title={error} />}
      <ReasonDialog
        open={!!removing}
        title={removing ? `撤下证照 · ${removing.licenseNo}` : '撤下证照'}
        description="证照不能删，撤下以后记录保留（换证 = 撤下旧的、登记新的）。"
        confirmLabel="撤下"
        onClose={() => setRemoving(null)}
        onConfirm={async (reason) => {
          if (!removing) return;
          try {
            await done(await api.post<SupplierAdmissionView>(`/api/inventory/supplier-licenses/${removing.id}/remove`, { reason }));
            setRemoving(null);
          } catch (e) {
            toast({ tone: 'error', title: errorMessage(e) });
          }
        }}
      />
      <ReasonDialog
        open={suspending}
        title={`暂停 · ${supplier.name}`}
        description="暂停以后下采购单时提醒；经营规则里打开「采购单只能给已准入的供应商」时直接拦。"
        confirmLabel="暂停"
        onClose={() => setSuspending(false)}
        onConfirm={async (reason) => {
          try {
            await done(await api.post<SupplierAdmissionView>(`/api/inventory/suppliers/${supplier.id}/admission`, { action: 'suspend', note: reason }));
            setSuspending(false);
          } catch (e) {
            toast({ tone: 'error', title: errorMessage(e) });
          }
        }}
      />
    </section>
  );
}
