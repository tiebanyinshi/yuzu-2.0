// 登记和修改共用差评表单。转发另选收件人。

import { useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Lock, Send, Users, X } from 'lucide-react';
import {
  CS_MAX_CC_STAFF,
  CS_MAX_CONTENT,
  CS_MAX_DEPTS,
  CS_MAX_FORWARD_NOTE,
  CS_MAX_IMAGES,
  CS_MAX_RECIPIENTS,
  CS_MAX_SUMMARY,
  csHeadNote,
  type CsCcStaffInput,
  type CsDepartment,
  type CsReviewDetail,
  type CsReviewRow,
  type CsStaffOption,
} from '@shared/cs-reviews';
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

type Recipients = { deptKeys: string[]; ccStaff: CsCcStaffInput[] };

function DeptAndStaffPicker({
  depts,
  selectedDepts,
  staffList,
  staffLoading,
  value: { deptKeys, ccStaff },
  onChange,
  testPrefix,
}: {
  depts: CsDepartment[];
  selectedDepts: CsDepartment[];
  staffList: CsStaffOption[];
  staffLoading: boolean;
  value: Recipients;
  onChange: (value: Recipients) => void;
  testPrefix: string;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleDept = (key: string) => {
    if (deptKeys.includes(key)) {
      onChange({ deptKeys: deptKeys.filter((k) => k !== key), ccStaff: ccStaff.filter((c) => c.deptKey !== key) });
    } else if (deptKeys.length < CS_MAX_DEPTS) {
      onChange({ deptKeys: [...deptKeys, key], ccStaff });
    }
  };
  const toggleStaff = (deptKey: string, staffId: number, checked: boolean) => {
    if (checked) {
      onChange({ deptKeys, ccStaff: ccStaff.filter((c) => c.deptKey !== deptKey || c.staffId !== staffId) });
    } else if (ccStaff.length < CS_MAX_CC_STAFF) {
      onChange({ deptKeys, ccStaff: [...ccStaff, { deptKey, staffId }] });
    }
  };
  const staffByDept = useMemo(() => {
    const map = new Map<string, CsStaffOption[]>();
    for (const s of staffList) {
      if (!s.deptKey) continue;
      const list = map.get(s.deptKey) ?? [];
      list.push(s);
      map.set(s.deptKey, list);
    }
    return map;
  }, [staffList]);

  const toggleExpand = (k: string) => {
    setExpanded((old) => {
      const next = new Set(old);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  return (
    <div className="flex flex-col gap-3" data-testid={`${testPrefix}-depts`}>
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
              data-testid={`${testPrefix}-dept-${d.key}`}
              className={cn(
                'tap relative flex items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors',
                on ? 'border-pine bg-pine-soft text-ink' : 'border-line bg-card text-ink-2 hover:border-ink-4',
              )}
            >
              <span aria-hidden className={cn('mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded border', on ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-paper')}>
                {on && <Check className="size-3" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold">{d.name}</span>
                <span className="block truncate text-[12px] text-ink-3">{d.head ? `负责人 ${d.head.name}（必选）` : '未指定负责人'}</span>
              </span>
            </button>
          );
        })}
      </div>

      {selectedDepts.length > 0 && (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-paper-2/50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
            <span className="font-semibold text-ink-2">
              已选 {selectedDepts.length} 个部门（主部门：{selectedDepts[0]?.name}）· 抄送员工可代表部门回复
            </span>
            <button type="button" className="text-pine hover:underline" onClick={() => onChange({ deptKeys: [], ccStaff: [] })}>
              清空已选部门
            </button>
          </div>
          <div className="flex flex-col gap-2">
            {selectedDepts.map((d) => {
              const members = (staffByDept.get(d.key) ?? []).filter((s) => s.id !== d.head?.id);
              const pickedInDept = ccStaff.filter((c) => c.deptKey === d.key);
              const isOpen = expanded.has(d.key);
              return (
                <div key={d.key} className="rounded-md border border-line bg-card">
                  <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => toggleExpand(d.key)}
                      data-testid={`${testPrefix}-expand-${d.key}`}
                      className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink hover:text-pine"
                    >
                      {isOpen ? <ChevronDown className="size-4 text-ink-3" aria-hidden /> : <ChevronRight className="size-4 text-ink-3" aria-hidden />}
                      <span>{d.name}</span>
                    </button>
                    {d.head ? (
                      <Badge tone="pine" icon={<Lock className="size-3" aria-hidden />}>
                        负责人 {d.head.name}（必选）
                      </Badge>
                    ) : (
                      <Badge tone="neutral">暂无负责人</Badge>
                    )}
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => toggleExpand(d.key)}
                      data-testid={`${testPrefix}-expand-btn-${d.key}`}
                      className="ml-auto inline-flex items-center gap-1 rounded px-2 py-0.5 text-[12px] font-medium text-pine hover:bg-pine-soft"
                    >
                      <Users className="size-3.5" aria-hidden />
                      {isOpen ? '收起部门员工' : `展开选其余员工${pickedInDept.length ? `（已选 ${pickedInDept.length}）` : members.length ? `（${members.length} 人）` : ''}`}
                    </button>
                  </div>
                  {isOpen && (
                    <div className="border-t border-line px-3 py-2.5" data-testid={`${testPrefix}-members-${d.key}`}>
                      {staffLoading ? (
                        <p className="text-[12px] text-ink-3">正在加载部门员工…</p>
                      ) : members.length === 0 ? (
                        <p className="text-[12px] text-ink-3">该部门暂无其他在职员工</p>
                      ) : (
                        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                          {members.map((m) => {
                            const checked = ccStaff.some((c) => c.deptKey === d.key && c.staffId === m.id);
                            return (
                              <button
                                key={m.id}
                                type="button"
                                role="checkbox"
                                aria-checked={checked}
                                onClick={() => toggleStaff(d.key, m.id, checked)}
                                data-testid={`${testPrefix}-cc-${d.key}-${m.id}`}
                                className={cn(
                                  'tap relative flex items-center gap-1.5 rounded border px-2 py-1.5 text-left text-[12.5px] transition-colors',
                                  checked ? 'border-pine bg-pine-soft text-ink' : 'border-line bg-paper text-ink-2 hover:border-ink-4',
                                )}
                              >
                                <span
                                  aria-hidden
                                  className={cn('inline-flex size-3.5 shrink-0 items-center justify-center rounded border', checked ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card')}
                                >
                                  {checked && <Check className="size-2.5" />}
                                </span>
                                <span className="truncate">{m.name}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function ReviewDialog({
  open,
  detail,
  depts,
  today,
  onClose,
  onSaved,
}: {
  open: boolean;
  detail?: CsReviewDetail;
  depts: CsDepartment[];
  today: string;
  onClose: () => void;
  onSaved: (id: number) => void;
}) {
  const send = useCsOp();
  const refresh = useCsRefresh();
  const toast = useToast();
  const staff = useCsStaff(open);
  const [clientKey, setClientKey] = useState(uuid);
  const [occurredOn, setOccurredOn] = useState(detail?.occurredOn ?? today);
  const [recipients, setRecipients] = useState<Recipients>(() => ({
    deptKeys: detail ? (detail.departments.length ? detail.departments.map((d) => d.key) : [detail.deptKey]) : [],
    ccStaff: detail?.ccStaff.map(({ deptKey, staffId }) => ({ deptKey, staffId })) ?? [],
  }));
  const { deptKeys, ccStaff } = recipients;
  const selectedDepts = useMemo(() => deptKeys.map((k) => depts.find((d) => d.key === k)).filter((d): d is CsDepartment => !!d), [deptKeys, depts]);
  const [content, setContent] = useState(detail?.content ?? '');
  const [summary, setSummary] = useState(detail?.summary ?? '');
  const [images, setImages] = useState<OaAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [errors, setErrors] = useState<{ dept?: string; content?: string; form?: string }>({});
  const { busy, submit: run } = useSubmit((e) => setErrors({ form: isRejected(e) ? errorMessage(e) : `没收到结果：${errorMessage(e)}。页面上方会列出这一笔，原样重提核对。` }));
  const slots = CS_MAX_IMAGES - (detail?.images.length ?? 0);
  const prefix = detail ? 'cs-edit' : 'cs-new';
  const close = () => {
    if (!busy && !uploading) onClose();
  };

  const submit = async () => {
    const next = { dept: deptKeys.length ? undefined : '请至少选择一个涉及部门', content: content.trim() ? undefined : '请填写差评内容' };
    setErrors(next);
    if (next.dept || next.content) return;
    await run(async () => {
      const fields = { clientKey, occurredOn, deptKeys, ccStaff, content: content.trim(), summary: summary.trim() };
      const imageIds = images.map((i) => i.id);
      let id: number;
      if (detail) {
        id = detail.id;
        await send(`/api/cs-reviews/${id}/edit`, { ...fields, version: detail.version, addImageIds: imageIds });
        toast({ tone: 'success', title: `已保存差评 #${id} 的修改（新增涉及部门/抄送员工已自动补发提醒）` });
      } else {
        const saved = await send<{ id: number }>('/api/cs-reviews', { ...fields, deptKey: deptKeys[0], imageIds });
        id = saved.id;
        const heads = selectedDepts.filter((d) => d.head).map((d) => `${d.name} ${d.head!.name}`);
        const noHeads = selectedDepts.filter((d) => !d.head).map((d) => d.name);
        const summaryText = [heads.length ? `已抄送 ${heads.join('、')}` : '', ccStaff.length ? `另抄送 ${ccStaff.length} 位部门员工` : '', noHeads.length ? `${noHeads.join('、')}无负责人` : '']
          .filter(Boolean)
          .join('；');
        toast({ tone: 'success', title: `已登记（${selectedDepts.length} 个部门）${summaryText ? `，${summaryText}` : ''}` });

        setOccurredOn(today);
        setRecipients({ deptKeys: [], ccStaff: [] });
        setContent('');
        setSummary('');
        setImages([]);
      }
      setClientKey(uuid());
      void refresh();
      onSaved(id);
      onClose();
    });
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={detail ? `修改差评 #${detail.id}` : '登记差评'}
      description={detail ? '新增的部门负责人和抄送员工会收到小程序提醒。' : '部门负责人和抄送员工会收到小程序提醒。'}
      width="max-w-2xl"
      footer={
        <div className="flex w-full justify-end gap-3">
          <DialogActions onCancel={close} loading={busy} disabled={uploading} onClick={() => void submit()} data-testid={detail ? 'cs-edit-submit' : 'cs-submit'}>
            {detail ? '保存修改' : '保存并抄送部门人员'}
          </DialogActions>
        </div>
      }
    >
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4" data-testid={detail ? 'cs-edit-form' : 'cs-submit-form'}>
        {errors.form && <Notice tone="error" title={errors.form} />}
        <Field label="差评日期" htmlFor={`${prefix}-date`}>
          <Input id={`${prefix}-date`} type="date" fullWidth={false} className="w-44" value={occurredOn} max={today} onChange={(e) => setOccurredOn(e.target.value)} />
        </Field>
        <Field label="涉及部门与抄送人员" error={errors.dept}>
          <DeptAndStaffPicker
            depts={depts}
            selectedDepts={selectedDepts}
            staffList={staff.data ?? []}
            staffLoading={staff.isPending}
            value={recipients}
            onChange={(value) => {
              setRecipients(value);
              if (errors.dept) setErrors({ ...errors, dept: undefined });
            }}
            testPrefix={prefix}
          />
        </Field>
        {selectedDepts.length > 0 && <MultiHeadCcNote depts={selectedDepts} extraCount={ccStaff.length} />}
        <Field label="差评内容" htmlFor={`${prefix}-content`} error={errors.content}>
          <Textarea id={`${prefix}-content`} value={content} maxLength={CS_MAX_CONTENT} onChange={(e) => setContent(e.target.value)} className="min-h-28" placeholder="客人原话或平台评价原文" />
        </Field>
        <Field label="总结（可不填）" htmlFor={`${prefix}-summary`}>
          <Textarea id={`${prefix}-summary`} value={summary} maxLength={CS_MAX_SUMMARY} onChange={(e) => setSummary(e.target.value)} placeholder="例：出菜慢、服务态度" />
        </Field>
        {slots > 0 && (
          <CsImageUploader
            images={images}
            limit={slots}
            onChange={setImages}
            uploading={uploading || busy}
            onUploadingChange={setUploading}
            onError={(msg) => setErrors((x) => ({ ...x, form: msg }))}
            filePrefix={detail ? `差评补充-${detail.id}` : `差评-${occurredOn}`}
            label={detail ? `补充原始图片（还可加 ${slots} 张）` : `图片（最多 ${slots} 张）`}
            buttonText={detail ? '补充图片' : '加图片'}
            testId={`${prefix}-images`}
            inputTestId={`${prefix}-images-input`}
          />
        )}
      </fieldset>
    </Dialog>
  );
}
/** 选了多个部门以后，逐个列出抄送给哪位汤崎 WCP 部门负责人及消息同步渠道 */
function MultiHeadCcNote({ depts, extraCount = 0 }: { depts: CsDepartment[]; extraCount?: number }) {
  const missing = depts.filter((d) => !d.head);
  const ready = depts.filter((d) => d.head);
  return (
    <div className="flex flex-col gap-2" data-testid="cs-new-head">
      {ready.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-pine/30 bg-pine-soft/50 px-3 py-2.5 text-[12.5px] text-ink-2">
          <p className="flex flex-wrap items-center gap-1.5 font-semibold text-pine">
            <Badge tone="pine">将实时占屏提醒以下部门负责人{extraCount > 0 ? `及 ${extraCount} 位勾选员工` : ''}</Badge>
            <span>负责人 {ready.length} 位</span>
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
          照样能登记，也可展开勾选该部门其余在职员工并赋予回复权；抄送负责人栏记为「没有负责人」。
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
          <Field label="反馈时限" hint="过了时限部门还没提交部门回复的，公示栏整行标红">
            <Segmented ariaLabel="反馈时限" value={due} onChange={setDue} options={DUE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} />
          </Field>
          <Field label="转发备注（可不填）" htmlFor="cs-forward-note">
            <Textarea id="cs-forward-note" value={note} maxLength={CS_MAX_FORWARD_NOTE} onChange={(e) => setNote(e.target.value)} placeholder="例：请本周内给出部门回复" />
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
