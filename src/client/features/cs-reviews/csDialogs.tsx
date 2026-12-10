// 差评评查的两个填写面：登记差评（弹窗）、转发抄送（右侧抽屉）。
// 都带操作编号：打开时生成一次，提交失败（被拒绝）可以改了再提交；没收到结果的进「结果待确认」，只能原样重提。

import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ImagePlus, Send, X } from 'lucide-react';
import { CS_MAX_CONTENT, CS_MAX_FORWARD_NOTE, CS_MAX_IMAGES, CS_MAX_RECIPIENTS, CS_MAX_SUMMARY, type CsDepartment, type CsReviewRow, type CsStaffOption } from '@shared/cs-reviews';
import type { OaAttachment } from '@shared/oa';
import { api, errorMessage, isRejected } from '../../lib/api';
import { uuid } from '../../lib/utils';
import { Dialog, Sheet } from '../../components/Overlay';
import { StaffPicker } from '../../components/StaffPicker';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, IconButton, Input, Notice, Segmented, Select, Textarea } from '../../components/ui';
import { uploadPhoto } from '../oa/oaImage';
import { CS_KEY, useCsOp, useCsRefresh } from './csApi';

/** 登记一条差评；保存后自动抄送这个部门的负责人（KF8） */
export function SubmitDialog({ open, onClose, depts, today, onSaved }: { open: boolean; onClose: () => void; depts: CsDepartment[]; today: string; onSaved: (id: number) => void }) {
  const send = useCsOp();
  const refresh = useCsRefresh();
  const toast = useToast();
  const key = useRef(uuid());
  const [occurredOn, setOccurredOn] = useState(today);
  const [deptKey, setDeptKey] = useState('');
  const [content, setContent] = useState('');
  const [summary, setSummary] = useState('');
  const [images, setImages] = useState<OaAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [errors, setErrors] = useState<{ dept?: string; content?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const dept = depts.find((d) => d.key === deptKey);

  const reset = () => {
    key.current = uuid();
    setOccurredOn(today);
    setDeptKey('');
    setContent('');
    setSummary('');
    setImages([]);
    setErrors({});
  };
  const addImages = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      const room = CS_MAX_IMAGES - images.length;
      for (const f of [...files].slice(0, room)) {
        const a = await uploadPhoto(f, `差评-${occurredOn}.jpg`);
        setImages((old) => [...old, a]);
      }
    } catch (e) {
      setErrors((x) => ({ ...x, form: `图片没传上：${errorMessage(e)}` }));
    } finally {
      setUploading(false);
      if (file.current) file.current.value = '';
    }
  };
  const submit = async () => {
    const next = { dept: deptKey ? undefined : '请选择部门', content: content.trim() ? undefined : '请填写差评内容' };
    setErrors(next);
    if (next.dept || next.content) return;
    setBusy(true);
    try {
      const r = await send<{ id: number }>('/api/cs-reviews', {
        clientKey: key.current,
        occurredOn,
        deptKey,
        content: content.trim(),
        summary: summary.trim(),
        imageIds: images.map((i) => i.id),
      });
      toast({ tone: 'success', title: dept?.head ? `已登记，已抄送${dept.name}负责人 ${dept.head.name}` : `已登记；${dept?.name ?? ''}没有负责人，抄送记为「没有负责人」` });
      void refresh();
      reset();
      onSaved(r.id);
      onClose();
    } catch (e) {
      setErrors({ form: isRejected(e) ? errorMessage(e) : `没收到结果：${errorMessage(e)}。页面上方会列出这一笔，原样重提核对。` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="登记差评"
      description="保存后公示栏全店可看，并自动抄送这个部门的负责人"
      width="max-w-xl"
      footer={
        <div className="flex w-full justify-end gap-3">
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={uploading} onClick={() => void submit()} data-testid="cs-submit">
            保存并抄送负责人
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4" data-testid="cs-submit-form">
        {errors.form && <Notice tone="error" title={errors.form} />}
        <div className="flex flex-wrap gap-3">
          <Field label="差评日期" htmlFor="cs-new-date">
            <Input id="cs-new-date" type="date" fullWidth={false} className="w-44" value={occurredOn} max={today} onChange={(e) => setOccurredOn(e.target.value)} />
          </Field>
          <Field label="部门" htmlFor="cs-new-dept" error={errors.dept} className="min-w-0 flex-1">
            <Select id="cs-new-dept" value={deptKey} onChange={(e) => setDeptKey(e.target.value)} aria-invalid={!!errors.dept || undefined}>
              <option value="">选择部门</option>
              {depts.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {dept && <p className="text-[12.5px] text-ink-3">{dept.head ? `将抄送负责人：${dept.head.name}` : '这个部门没有负责人：抄送记为「没有负责人」，请人事在组织架构里指定'}</p>}
        <Field label="差评内容" htmlFor="cs-new-content" error={errors.content}>
          <Textarea id="cs-new-content" value={content} maxLength={CS_MAX_CONTENT} onChange={(e) => setContent(e.target.value)} className="min-h-28" placeholder="客人原话或平台评价原文" />
        </Field>
        <Field label="总结（可不填）" htmlFor="cs-new-summary">
          <Textarea id="cs-new-summary" value={summary} maxLength={CS_MAX_SUMMARY} onChange={(e) => setSummary(e.target.value)} placeholder="例：出菜慢、服务态度" />
        </Field>
        <Field label={`图片（最多 ${CS_MAX_IMAGES} 张）`}>
          <div className="flex flex-wrap items-center gap-2">
            {images.map((img) => (
              <div key={img.id} className="relative size-16 overflow-hidden rounded-md border border-line">
                <img src={img.thumbUrl ?? img.url} alt="" className="size-full object-cover" width={64} height={64} />
                <IconButton label="删掉这张" className="absolute top-0.5 right-0.5 size-6 bg-card/90" onClick={() => setImages((old) => old.filter((x) => x.id !== img.id))}>
                  <X className="size-3.5" aria-hidden />
                </IconButton>
              </div>
            ))}
            {images.length < CS_MAX_IMAGES && (
              <Button size="sm" loading={uploading} icon={<ImagePlus className="size-4" aria-hidden />} onClick={() => file.current?.click()}>
                加图片
              </Button>
            )}
            <input ref={file} type="file" accept="image/*" multiple className="hidden" onChange={(e) => void addImages(e.target.files)} />
          </div>
        </Field>
      </div>
    </Dialog>
  );
}

const DUE_OPTIONS = [
  { value: 'none', label: '不限' },
  { value: '24', label: '24 小时内' },
  { value: '48', label: '48 小时内' },
] as const;

/** 转发抄送：选收件人；所选差评所在部门的负责人自动抄送、不能去掉（KF8） */
export function ForwardSheet({ rows, depts, onClose, onDone }: { rows: CsReviewRow[] | null; depts: CsDepartment[]; onClose: () => void; onDone: () => void }) {
  const open = rows !== null;
  const send = useCsOp();
  const refresh = useCsRefresh();
  const toast = useToast();
  const staff = useQuery({ queryKey: [...CS_KEY, 'staff'], queryFn: () => api.get<CsStaffOption[]>('/api/cs-reviews/staff'), enabled: open, staleTime: 60_000 });
  const key = useRef(uuid());
  const [to, setTo] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const [due, setDue] = useState<(typeof DUE_OPTIONS)[number]['value']>('24');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const heads = useMemo(() => {
    const keys = [...new Set((rows ?? []).map((r) => r.deptKey))];
    return keys.map((k) => ({ key: k, name: depts.find((d) => d.key === k)?.name ?? k, head: depts.find((d) => d.key === k)?.head ?? null }));
  }, [rows, depts]);
  const people = (staff.data ?? []).filter((s) => !to.includes(s.id)).map((s) => ({ id: s.id, name: s.name, department: s.deptName }));
  const nameOf = (id: number) => staff.data?.find((s) => s.id === id)?.name ?? `#${id}`;

  const submit = async () => {
    if (!rows?.length) return;
    setBusy(true);
    setError(null);
    try {
      await send('/api/cs-reviews/forward', {
        clientKey: key.current,
        ids: rows.map((r) => r.id),
        to,
        note: note.trim(),
        dueHours: due === 'none' ? null : Number(due),
      });
      toast({ tone: 'success', title: `已转发 ${rows.length} 条差评，负责人已抄送` });
      key.current = uuid();
      setTo([]);
      setNote('');
      void refresh();
      onDone();
    } catch (e) {
      setError(isRejected(e) ? errorMessage(e) : `没收到结果：${errorMessage(e)}。页面上方会列出这一笔，原样重提核对。`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} label="转发抄送" width="w-[min(480px,100vw)]">
      <div className="flex h-full min-h-0 flex-col">
        <div className="border-b border-line px-5 py-4">
          <h2 className="text-[18px] font-semibold">转发抄送</h2>
          <p className="mt-1 text-[13px] text-ink-3">已选 {rows?.length ?? 0} 条差评</p>
        </div>
        <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-5 py-4" data-testid="cs-forward">
          {error && <Notice tone="error" title={error} />}
          <Field label="自动抄送的部门负责人" hint="按差评所在的部门从组织架构带出，不能去掉">
            <div className="flex flex-wrap gap-1.5">
              {heads.map((h) => (
                <Badge key={h.key} tone={h.head ? 'pine' : 'neutral'}>
                  {h.name}：{h.head?.name ?? '没有负责人'}
                </Badge>
              ))}
            </div>
          </Field>
          <Field label={`另外发给（可不选，最多 ${CS_MAX_RECIPIENTS} 位）`}>
            <div className="flex flex-col gap-2">
              {to.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {to.map((id) => (
                    <span key={id} className="inline-flex items-center gap-1 rounded-full bg-paper-2 py-0.5 pr-0.5 pl-2.5 text-[13px]">
                      {nameOf(id)}
                      <IconButton label={`去掉 ${nameOf(id)}`} className="size-6" onClick={() => setTo((old) => old.filter((x) => x !== id))}>
                        <X className="size-3.5" aria-hidden />
                      </IconButton>
                    </span>
                  ))}
                </div>
              )}
              {to.length < CS_MAX_RECIPIENTS && (
                <StaffPicker
                  value={null}
                  people={people}
                  loading={staff.isPending}
                  onChange={(id) => setTo((old) => [...old, id])}
                  placeholder="加一位收件人"
                  title="选收件人"
                  testId="cs-forward-to"
                />
              )}
            </div>
          </Field>
          <Field label="反馈时限" hint="过了时限部门还没回复整改的，公示栏整行标红">
            <Segmented ariaLabel="反馈时限" value={due} onChange={setDue} options={DUE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} />
          </Field>
          <Field label="转发备注（可不填）" htmlFor="cs-forward-note">
            <Textarea id="cs-forward-note" value={note} maxLength={CS_MAX_FORWARD_NOTE} onChange={(e) => setNote(e.target.value)} placeholder="例：请本周内给出整改措施" />
          </Field>
        </div>
        <div className="flex justify-end gap-3 border-t border-line px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]">
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={busy} icon={<Send className="size-4" aria-hidden />} onClick={() => void submit()} data-testid="cs-forward-submit">
            转发并抄送负责人
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
