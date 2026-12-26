// 差评公示的两个填写面：登记差评（弹窗，支持多部门选择联动）、转发抄送（右侧抽屉）。
// 都带操作编号：打开时生成一次，提交失败（被拒绝）可以改了再提交；没收到结果的进「结果待确认」，只能原样重提。

import { useMemo, useRef, useState } from 'react';
import { Check, Send, X } from 'lucide-react';
import { CS_MAX_CONTENT, CS_MAX_DEPTS, CS_MAX_FORWARD_NOTE, CS_MAX_IMAGES, CS_MAX_RECIPIENTS, CS_MAX_SUMMARY, csHeadNote, type CsDepartment, type CsReviewRow } from '@shared/cs-reviews';
import type { OaAttachment } from '@shared/oa';
import { errorMessage, isRejected } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { cn, uuid } from '../../lib/utils';
import { Dialog, DialogActions, Sheet } from '../../components/Overlay';
import { StaffPicker } from '../../components/StaffPicker';
import { useToast } from '../../components/Toast';
import { Badge, Field, IconButton, Input, Notice, Segmented, Textarea } from '../../components/ui';
import { useCsOp, useCsRefresh, useCsStaff } from './csApi';
import { CsImageUploader } from './csParts';

/** 登记一条差评（支持勾选多个部门联动抄送各部门 WCP 负责人） */
export function SubmitDialog({ open, onClose, depts, today, onSaved }: { open: boolean; onClose: () => void; depts: CsDepartment[]; today: string; onSaved: (id: number) => void }) {
  const send = useCsOp();
  const refresh = useCsRefresh();
  const toast = useToast();
  const key = useRef(uuid());
  const [occurredOn, setOccurredOn] = useState(today);
  const [deptKeys, setDeptKeys] = useState<string[]>([]);
  const [content, setContent] = useState('');
  const [summary, setSummary] = useState('');
  const [images, setImages] = useState<OaAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [errors, setErrors] = useState<{ dept?: string; content?: string; form?: string }>({});
  const { busy, submit: run } = useSubmit((e) => setErrors({ form: isRejected(e) ? errorMessage(e) : `没收到结果：${errorMessage(e)}。页面上方会列出这一笔，原样重提核对。` }));

  const selectedDepts = useMemo(() => deptKeys.map((k) => depts.find((d) => d.key === k)).filter((d): d is CsDepartment => !!d), [deptKeys, depts]);

  const toggleDept = (k: string) => {
    setDeptKeys((old) => {
      if (old.includes(k)) return old.filter((x) => x !== k);
      if (old.length >= CS_MAX_DEPTS) return old;
      return [...old, k];
    });
    setErrors((e) => ({ ...e, dept: undefined }));
  };

  const reset = () => {
    key.current = uuid();
    setOccurredOn(today);
    setDeptKeys([]);
    setContent('');
    setSummary('');
    setImages([]);
    setErrors({});
  };

  const submit = async () => {
    const next = { dept: deptKeys.length ? undefined : '请至少选择一个涉及部门', content: content.trim() ? undefined : '请填写差评内容' };
    setErrors(next);
    if (next.dept || next.content) return;
    await run(async () => {
      const r = await send<{ id: number }>('/api/cs-reviews', {
        clientKey: key.current,
        occurredOn,
        deptKeys,
        deptKey: deptKeys[0],
        content: content.trim(),
        summary: summary.trim(),
        imageIds: images.map((i) => i.id),
      });
      const heads = selectedDepts.filter((d) => d.head).map((d) => `${d.name} ${d.head!.name}`);
      const noHeads = selectedDepts.filter((d) => !d.head).map((d) => d.name);
      const summaryText = [heads.length ? `已抄送 ${heads.join('、')}` : '', noHeads.length ? `${noHeads.join('、')}无负责人` : ''].filter(Boolean).join('；');
      toast({ tone: 'success', title: `已登记（${selectedDepts.length} 个部门）${summaryText ? `，${summaryText}` : ''}` });
      void refresh();
      reset();
      onSaved(r.id);
      onClose();
    });
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="登记差评"
      description="支持勾选多个涉及部门：保存后实时同步到汤崎 WCP 员工小程序，并自动推送提醒给所有所选部门负责人"
      width="max-w-2xl"
      footer={
        <div className="flex w-full justify-end gap-3">
          <DialogActions onCancel={onClose} loading={busy} disabled={uploading} onClick={() => void submit()} data-testid="cs-submit">
            保存并抄送所选部门负责人
          </DialogActions>
        </div>
      }
    >
      <div className="flex flex-col gap-4" data-testid="cs-submit-form">
        {errors.form && <Notice tone="error" title={errors.form} />}
        <Field label="差评日期" htmlFor="cs-new-date">
          <Input id="cs-new-date" type="date" fullWidth={false} className="w-44" value={occurredOn} max={today} onChange={(e) => setOccurredOn(e.target.value)} />
        </Field>
        <Field label={`涉及部门（可多选，已选 ${deptKeys.length} 个）`} error={errors.dept} hint="勾选多个部门后，将同步推送提醒给每一位选中部门的 WCP 负责人查看并整改回复">
          <div className="flex flex-col gap-2" data-testid="cs-new-depts">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {depts.map((d) => {
                const on = deptKeys.includes(d.key);
                return (
                  <button
                    key={d.key}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    onClick={() => toggleDept(d.key)}
                    data-testid={`cs-new-dept-${d.key}`}
                    className={cn(
                      'tap relative flex items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors',
                      on ? 'border-pine bg-pine-soft text-ink' : 'border-line bg-card text-ink-2 hover:border-ink-4',
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn('mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded border', on ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-paper')}
                    >
                      {on && <Check className="size-3" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold">{d.name}</span>
                      <span className="block truncate text-[12px] text-ink-3">{d.head ? `负责人 ${d.head.name}` : '未指定负责人'}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {deptKeys.length > 0 && (
              <div className="flex items-center justify-between text-[12px] text-ink-3">
                <span>主部门：{selectedDepts[0]?.name}</span>
                <button type="button" className="text-pine hover:underline" onClick={() => setDeptKeys([])}>
                  清空已选部门
                </button>
              </div>
            )}
          </div>
        </Field>
        {selectedDepts.length > 0 && <MultiHeadCcNote depts={selectedDepts} />}
        <Field label="差评内容" htmlFor="cs-new-content" error={errors.content}>
          <Textarea id="cs-new-content" value={content} maxLength={CS_MAX_CONTENT} onChange={(e) => setContent(e.target.value)} className="min-h-28" placeholder="客人原话或平台评价原文" />
        </Field>
        <Field label="总结（可不填）" htmlFor="cs-new-summary">
          <Textarea id="cs-new-summary" value={summary} maxLength={CS_MAX_SUMMARY} onChange={(e) => setSummary(e.target.value)} placeholder="例：出菜慢、服务态度" />
        </Field>
        <CsImageUploader
          images={images}
          onChange={setImages}
          uploading={uploading}
          onUploadingChange={setUploading}
          onError={(msg) => setErrors((x) => ({ ...x, form: msg }))}
          filePrefix={`差评-${occurredOn}`}
          label={`图片（最多 ${CS_MAX_IMAGES} 张）`}
          buttonText="加图片"
          testId="cs-new-images"
          inputTestId="cs-new-images-input"
        />
      </div>
    </Dialog>
  );
}

/** 选了多个部门以后，逐个列出抄送给哪位汤崎 WCP 部门负责人及消息同步渠道 */
function MultiHeadCcNote({ depts }: { depts: CsDepartment[] }) {
  const missing = depts.filter((d) => !d.head);
  const ready = depts.filter((d) => d.head);
  return (
    <div className="flex flex-col gap-2" data-testid="cs-new-head">
      {ready.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-pine/30 bg-pine-soft/50 px-3 py-2.5 text-[12.5px] text-ink-2">
          <p className="flex items-center gap-1.5 font-semibold text-pine">
            <Badge tone="pine">将实时提醒以下部门负责人</Badge>
            <span>共 {ready.length} 位</span>
          </p>
          <ul className="space-y-1">
            {ready.map((d) => (
              <li key={d.key} className="[overflow-wrap:anywhere]">
                <strong className="font-semibold text-ink">{d.name}：</strong>
                {csHeadNote(d.head!)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {missing.length > 0 && (
        <Notice tone="warning" title={`${missing.map((d) => d.name).join('、')}在汤崎 WCP 组织架构里没有负责人`}>
          照样能登记，抄送记为「没有负责人」；请人事在「组织架构」里给这些部门指定主管。
        </Notice>
      )}
    </div>
  );
}

const DUE_OPTIONS = [
  { value: 'none', label: '不限' },
  { value: '24', label: '24 小时内' },
  { value: '48', label: '48 小时内' },
] as const;

/** 转发抄送：选收件人；所选差评涉及的全部部门负责人自动抄送、不能去掉（KF8） */
export function ForwardSheet({ rows, depts, onClose, onDone }: { rows: CsReviewRow[] | null; depts: CsDepartment[]; onClose: () => void; onDone: () => void }) {
  const open = rows !== null;
  const send = useCsOp();
  const refresh = useCsRefresh();
  const toast = useToast();
  const staff = useCsStaff(open);
  const key = useRef(uuid());
  const [to, setTo] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const [due, setDue] = useState<(typeof DUE_OPTIONS)[number]['value']>('24');
  const { busy, error, submit: run } = useSubmit((e) => (isRejected(e) ? errorMessage(e) : `没收到结果：${errorMessage(e)}。页面上方会列出这一笔，原样重提核对。`));
  const heads = useMemo(() => {
    const keys = [...new Set((rows ?? []).flatMap((r) => (r.departments.length ? r.departments.map((d) => d.key) : [r.deptKey])))];
    return keys.map((k) => ({ key: k, name: depts.find((d) => d.key === k)?.name ?? k, head: depts.find((d) => d.key === k)?.head ?? null }));
  }, [rows, depts]);
  const people = (staff.data ?? []).filter((s) => !to.includes(s.id)).map((s) => ({ id: s.id, name: s.name, department: s.deptName }));
  const nameOf = (id: number) => staff.data?.find((s) => s.id === id)?.name ?? `#${id}`;

  const submit = async () => {
    if (!rows?.length) return;
    await run(async () => {
      await send('/api/cs-reviews/forward', {
        clientKey: key.current,
        ids: rows.map((r) => r.id),
        to,
        note: note.trim(),
        dueHours: due === 'none' ? null : Number(due),
      });
      toast({ tone: 'success', title: `已转发 ${rows.length} 条差评，全部涉及部门负责人已抄送` });
      key.current = uuid();
      setTo([]);
      setNote('');
      void refresh();
      onDone();
    });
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
          <Field label="自动抄送的部门负责人" hint="按差评涉及的全部部门，从汤崎 WCP 组织架构的部门主管带出，不能去掉；没绑小程序的只在门户铃铛里收得到">
            <div className="flex flex-wrap gap-1.5">
              {heads.map((h) => (
                <Badge key={h.key} tone={h.head ? 'pine' : 'neutral'}>
                  {h.name}：{h.head?.name ?? '没有负责人'}
                  {h.head && !h.head.wcp ? '（没绑小程序）' : ''}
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
          <DialogActions onCancel={onClose} loading={busy} icon={<Send className="size-4" aria-hidden />} onClick={() => void submit()} data-testid="cs-forward-submit">
            转发并抄送负责人
          </DialogActions>
        </div>
      </div>
    </Sheet>
  );
}
