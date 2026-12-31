// 券模板列表与编辑对话框（docs/COUPONS.md）。已发券的模板只允许修改部分字段，提交时带编辑前的版本号。
import { useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CopyPlus, Search } from 'lucide-react';
import { ISO_DATE } from '@shared/business-date';
import {
  COUPON_KIND_LABELS,
  COUPON_KINDS,
  COUPON_SCOPE_LABELS,
  COUPON_SCOPES,
  type CouponKind,
  type CouponMeta,
  type CouponScope,
  type CouponTemplate,
  type CouponValidity,
  WEEKDAY_LABELS,
} from '@shared/coupons';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpPending } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { invalidateDomain } from '../../lib/queryDomains';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, MoneyInput, Notice, PendingBadge, SectionTitle, Segmented, Skeleton, Textarea } from '../../components/ui';
import { COUPON_KIND_TONES, couponKeys, templateExpired, templateValidityText, useCouponMeta, useCouponTemplates } from '../coupons/queries';
import { AddButton, DialogActions, EditButton, OnOffSwitch } from './formParts';
import { pendingToast, levelLabel, levelsText, digits, IdSelect, EMPTY_BOX } from './couponFormParts';
import { type Draft, MAX_NAME, draftOf, buildBody } from './couponTemplateDraft';

type TemplateTarget = { mode: 'new' } | { mode: 'edit'; template: CouponTemplate } | { mode: 'copy'; template: CouponTemplate } | null;

export function CouponTemplatesCard() {
  const session = useSession();
  const templates = useCouponTemplates();
  const meta = useCouponMeta();
  // 新建的结果待确认时先处理那一笔（查回、重提或作废），免得同一个模板建两个
  const pendingNew = useErpPending(['coupon_template']).length > 0;
  const [target, setTarget] = useState<TemplateTarget>(null);
  const [showInactive, setShowInactive] = useState(false);
  const failed = templates.error ?? meta.error;
  if (failed) return <Notice tone="error" title={errorMessage(failed)} />;
  if (!templates.data || !meta.data) return <Skeleton className="h-64" />;
  const list = templates.data;
  const inactive = list.filter((t) => !t.active).length;
  const shown = showInactive ? list : list.filter((t) => t.active);
  return (
    <Card className="p-5" data-testid="coupon-templates">
      <SectionTitle
        aside={
          <AddButton
            label="新建券模板"
            disabled={pendingNew}
            title={pendingNew ? '上一次新建的结果待确认：先在页面上方查回、重提或作废' : undefined}
            onClick={() => setTarget({ mode: 'new' })}
            data-testid="coupon-template-new"
          />
        }
      >
        <span className="inline-flex items-center gap-2">
          券模板 <PendingBadge title="券的种类、门槛、范围与有效期按洗浴、餐饮、酒店常见的会员营销做法定，待店主确认" />
        </span>
      </SectionTitle>
      <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3">
        代金券：面额，满多少可用，不找零；折扣券：几折，可设最多减多少；兑换券：抵账单上指定项目（或票种）的一份。有效期按营业日。发过券的模板，面额、折扣、有效期、档级不能改；门槛、适用范围、能用的时间和门店能改，没用掉的券马上按新条件用。停用后不能再发（自动规则也跳过），已发的照常可用。
      </p>
      {list.length === 0 ? (
        <p className={EMPTY_BOX}>还没有券模板。点「新建券模板」，例如「洗浴代金券」面额 ¥30、满 ¥100 可用，发券后 30 天有效。</p>
      ) : shown.length === 0 ? (
        <p className={EMPTY_BOX}>没有启用的券模板。</p>
      ) : (
        <ul className="mt-3 divide-y divide-line/70 rounded-lg border border-line">
          {shown.map((t) => (
            <TemplateRow key={t.id} t={t} levels={meta.data.levels} today={session.today} onEdit={() => setTarget({ mode: 'edit', template: t })} />
          ))}
        </ul>
      )}
      {inactive > 0 && (
        <button type="button" className="mt-2 text-[12.5px] font-semibold text-pine hover:underline" onClick={() => setShowInactive(!showInactive)} data-testid="coupon-template-show-inactive">
          {showInactive ? '收起已停用的模板' : `显示已停用的 ${inactive} 个模板`}
        </button>
      )}
      <TemplateDialog target={target} meta={meta.data} templates={list} onClose={() => setTarget(null)} onCopy={(t) => setTarget({ mode: 'copy', template: t })} />
    </Card>
  );
}

function TemplateRow({ t, levels, today, onEdit }: { t: CouponTemplate; levels: CouponMeta['levels']; today: string; onEdit: () => void }) {
  return (
    <li className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-3', !t.active && 'bg-paper-2/50')} data-testid={`coupon-template-${t.id}`}>
      <div className="min-w-0 flex-1 basis-[260px]">
        <p className="flex flex-wrap items-center gap-1.5">
          <span className="text-[14.5px] font-bold break-all text-ink">{t.name}</span>
          <Badge tone={COUPON_KIND_TONES[t.kind]}>{COUPON_KIND_LABELS[t.kind]}</Badge>
          {t.stackable && <Badge tone="pine">可同享</Badge>}
          {t.active ? <Badge tone="pine">启用</Badge> : <Badge tone="clay">已停用</Badge>}
          {templateExpired(t, today) && <Badge tone="ember">有效期已过</Badge>}
        </p>
        <p className="mt-0.5 text-[13px] text-ink-2">
          {t.summary}
          {t.giftOutText && <span className="text-ink-3"> · 核销后{t.giftOutText}</span>}
        </p>
        <p className="mt-0.5 text-[12px] text-ink-3">
          {templateValidityText(t)} · {levelsText(levels, t.levels)}
          {t.note ? ` · ${t.note}` : ''}
        </p>
      </div>
      <span className="text-[12.5px] whitespace-nowrap text-ink-3" data-testid={`coupon-template-issued-${t.id}`}>
        已发 <b className="num text-ink-2">{t.issued}</b> 张
      </span>
      <EditButton onClick={onEdit} data-testid={`coupon-template-edit-${t.id}`} />
    </li>
  );
}

function TemplateDialog({
  target,
  meta,
  templates,
  onClose,
  onCopy,
}: {
  target: TemplateTarget;
  meta: CouponMeta;
  templates: CouponTemplate[];
  onClose: () => void;
  onCopy: (t: CouponTemplate) => void;
}) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [opened, setOpened] = useState<TemplateTarget>(null);
  /** 编辑时载入的那一版（提交时带它的版本号） */
  const [base, setBase] = useState<CouponTemplate | null>(null);
  const [draft, setDraft] = useState<Draft>(() => draftOf(null, session.today));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (target !== opened) {
    setOpened(target);
    setBase(target?.mode === 'edit' ? target.template : null);
    setDraft(draftOf(target && target.mode !== 'new' ? target.template : null, session.today, target?.mode === 'copy'));
    setError(null);
  }
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const editing = target?.mode === 'edit' && base !== null;
  const locked = editing && base.issued > 0;
  // 列表里的最新一版：别人改过（版本号变了），或刚发出了券（条件锁定了），要先载入最新内容
  const fresh = editing ? templates.find((x) => x.id === base.id) : undefined;
  const nowLocked = editing && !!fresh && base.issued === 0 && fresh.issued > 0;
  const outdated = editing && !!fresh && (fresh.version !== base.version || nowLocked);
  const { body, problem } = buildBody(draft, locked ? base : null);
  const fixedPassed = !locked && draft.validity === 'fixed' && ISO_DATE.test(draft.validTo) && draft.validTo < session.today;

  const save = async () => {
    if (problem) return;
    setBusy(true);
    setError(null);
    try {
      // 新建：发出前把操作编号与原请求存在本机并读回核对（存不了就不发），没收到结果时记录留着，刷新后也能查回、重提或作废；
      // 改模板带版本号，没收到结果再保存会因版本号对不上被拒绝，不会改两次
      const key = uuid();
      const saved =
        editing && base
          ? await api.put<CouponTemplate>(`/api/coupons/templates/${base.id}`, { ...body, expectedVersion: base.version })
          : await sendErpOp<CouponTemplate>({
              key,
              type: 'coupon_template',
              url: '/api/coupons/templates',
              body: { ...body, clientKey: key },
              summary: `券模板「${draft.name.trim()}」`,
              staffName: session.staff.displayName,
            });
      qc.setQueryData<CouponTemplate[]>(couponKeys.templates, (list) => list && (editing ? list.map((x) => (x.id === saved.id ? saved : x)) : [saved, ...list.filter((x) => x.id !== saved.id)]));
      void invalidateDomain(qc, 'packages', { keep: couponKeys.templates });
      toast({ tone: 'success', title: editing ? `已保存「${saved.name}」` : `已新建券模板「${saved.name}」`, body: saved.summary });
      onClose();
    } catch (e) {
      if (e instanceof UncertainError && !editing) {
        // 新建没收到结果：记录在本机，到页面上方处理
        toast(pendingToast('新建券模板'));
        onClose();
      } else {
        // 改模板没收到结果：再保存时版本号对不上会被拒绝（不会改两次），载入最新内容核对即可
        setError(e instanceof UncertainError ? `${e.message}，不确定有没有保存上：载入最新内容核对后再改` : errorMessage(e));
      }
      void qc.invalidateQueries({ queryKey: couponKeys.templates });
    } finally {
      setBusy(false);
    }
  };

  const title = !target ? '' : target.mode === 'edit' ? '编辑券模板' : target.mode === 'copy' ? `按「${target.template.name}」另建券模板` : '新建券模板';
  return (
    <Dialog
      open={!!target}
      onClose={busy ? () => {} : onClose}
      width="max-w-2xl"
      title={title}
      description={editing && base ? `已发 ${base.issued} 张 · ${base.createdByName} ${formatDateTime(base.createdAt)} 建` : '金额按元填；有效期按营业日算'}
      footer={
        <DialogActions busy={busy} onCancel={onClose} onConfirm={save} disabled={!!problem || outdated} testId="coupon-template-save">
          {problem && (
            <span className="mr-auto self-center text-[12.5px] text-ink-3" data-testid="coupon-template-problem">
              {problem}
            </span>
          )}
        </DialogActions>
      }
    >
      <div className="space-y-5" data-testid="coupon-template-dialog">
        {outdated && fresh && (
          <Notice
            tone="warning"
            title={nowLocked ? '这个模板刚刚发出了券，面额、折扣、有效期不能再改' : '这个模板刚刚被别人改过'}
            action={
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setBase(fresh);
                  setDraft(draftOf(fresh, session.today));
                  setError(null);
                }}
                data-testid="coupon-template-reload"
              >
                载入最新内容
              </Button>
            }
          >
            载入最新内容后再改；这里还没保存的修改会丢掉。
          </Notice>
        )}
        {locked && base && (
          <Notice
            tone="info"
            title={`已经发过 ${base.issued} 张券：面额、折扣、有效期、档级不能改`}
            action={
              <Button size="sm" variant="secondary" icon={<CopyPlus className="size-4" />} onClick={() => onCopy(base)} data-testid="coupon-template-copy">
                按这个模板另建一个
              </Button>
            }
          >
            使用条件（门槛、适用范围、哪几天、几点、哪几家店、点钟、优惠同享）可以改，保存后没用掉的券马上按新条件用，改动记审计；面额、折扣、兑换什么、有效期、限定档级是已经许给客人的，要改请另建模板，再把这个停用。
          </Notice>
        )}
        <Field label="名称" htmlFor="coupon-name" hint={`最多 ${MAX_NAME} 字，会员详情和结账时都显示，例如「洗浴代金券」「生日八八折」`}>
          <Input id="coupon-name" value={draft.name} maxLength={MAX_NAME} onChange={(e) => set({ name: e.target.value })} disabled={busy} data-autofocus data-testid="coupon-template-name" />
        </Field>
        {/* 发过券的模板：钱、有效期、档级禁用，使用条件照常能改（fieldset 默认最小宽度是内容宽度，手机上会撑出横向滚动，所以 min-w-0） */}
        <fieldset disabled={busy} className="min-w-0">
          <TermsFields draft={draft} set={set} meta={meta} locked={locked} />
        </fieldset>
        <fieldset disabled={locked || busy} className="min-w-0 space-y-5">
          <Field label="有效期" hint="按营业日算，过了最后一天自动失效">
            <Segmented<CouponValidity>
              ariaLabel="有效期"
              value={draft.validity}
              onChange={(v) => set({ validity: v })}
              options={[
                { value: 'days', label: <span data-testid="coupon-template-validity-days">发券后 N 天</span> },
                { value: 'fixed', label: <span data-testid="coupon-template-validity-fixed">固定日期</span> },
              ]}
            />
          </Field>
          {draft.validity === 'days' ? (
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
              发券后
              <Input
                fullWidth={false}
                type="number"
                inputMode="numeric"
                min={1}
                max={3650}
                value={draft.validDays}
                onChange={(e) => set({ validDays: digits(e.target.value) })}
                className="num w-24"
                aria-label="有效天数"
                data-testid="coupon-template-days"
              />
              天内有效（发券当天算第 1 天）
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
                <Input
                  fullWidth={false}
                  type="date"
                  value={draft.validFrom}
                  max={draft.validTo || undefined}
                  onChange={(e) => set({ validFrom: e.target.value })}
                  className="w-[160px]"
                  aria-label="开始日期"
                  data-testid="coupon-template-from"
                />
                至
                <Input
                  fullWidth={false}
                  type="date"
                  value={draft.validTo}
                  min={draft.validFrom || undefined}
                  onChange={(e) => set({ validTo: e.target.value })}
                  className="w-[160px]"
                  aria-label="结束日期"
                  data-testid="coupon-template-to"
                />
              </div>
              {fixedPassed && <p className="text-[12.5px] font-semibold text-ember">结束日期已经过了：这个模板发不出券（自动规则也会跳过）</p>}
            </div>
          )}
          <Field label="限定发放档级" hint="不选 = 不限。限定后只发给这些档级的会员（发出去以后档级变了照样能用）；会员权益自动发的券不看这里，按权益自己的档级发；无记名券不能用限定了档级的模板">
            <div className="flex flex-wrap gap-2">
              {[...new Set([...meta.levels.map((l) => l.level), ...draft.levels])]
                .sort((a, b) => a - b)
                .map((level) => (
                  <CheckChip
                    key={level}
                    checked={draft.levels.includes(level)}
                    onChange={(on) => set({ levels: on ? [...draft.levels, level].sort((a, b) => a - b) : draft.levels.filter((x) => x !== level) })}
                    testId={`coupon-template-level-${level}`}
                  >
                    {levelLabel(meta.levels, level)}
                  </CheckChip>
                ))}
            </div>
          </Field>
        </fieldset>
        {/* 8.1.40 使用限制：星期、时段、门店、点钟券（8.1.44 起发过券以后也能改，马上生效） */}
        <fieldset disabled={busy} className="min-w-0 space-y-5">
          <Field label="哪几天能用" hint="不选 = 每天都能用；按营业日算">
            <div className="flex flex-wrap gap-2">
              {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                <CheckChip
                  key={d}
                  checked={draft.weekdays.includes(d)}
                  onChange={(on) => set({ weekdays: on ? [...draft.weekdays, d].sort((a, b) => a - b) : draft.weekdays.filter((x) => x !== d) })}
                  testId={`coupon-template-weekday-${d}`}
                >
                  {WEEKDAY_LABELS[d]}
                </CheckChip>
              ))}
            </div>
          </Field>
          <Field label="每天几点能用" hint="都空着 = 全天；结束不晚于开始表示到次日（例如 22:00–02:00）">
            <div className="flex flex-wrap items-center gap-2">
              <Input type="time" value={draft.timeFrom} onChange={(e) => set({ timeFrom: e.target.value })} className="w-[130px]" aria-label="开始时间" data-testid="coupon-template-time-from" />
              <span className="text-ink-3">至</span>
              <Input type="time" value={draft.timeTo} onChange={(e) => set({ timeTo: e.target.value })} className="w-[130px]" aria-label="结束时间" data-testid="coupon-template-time-to" />
            </div>
          </Field>
          {session.stores.length > 1 && (
            <Field label="哪几家店能用" hint="不选 = 全公司都能用">
              <div className="flex flex-wrap gap-2">
                {session.stores.map((st) => (
                  <CheckChip
                    key={st.id}
                    checked={draft.storeIds.includes(st.id)}
                    onChange={(on) => set({ storeIds: on ? [...draft.storeIds, st.id] : draft.storeIds.filter((x) => x !== st.id) })}
                    testId={`coupon-template-store-${st.id}`}
                  >
                    {st.name}
                  </CheckChip>
                ))}
              </div>
            </Field>
          )}
          {(draft.kind === 'cash' || draft.kind === 'discount') && (
            <Field label="点钟券" hint="勾上：只抵客人点名（点钟）的技师项目，轮钟、别的项目不抵">
              <CheckChip checked={draft.designatedOnly} onChange={(on) => set({ designatedOnly: on })} testId="coupon-template-designated">
                只抵点钟
              </CheckChip>
            </Field>
          )}
          <Field label="与其他优惠同享" hint="不勾（默认）：本单有收银台人工优惠（单项折/赠、门票折/赠、整单减免/打折）时整单不可用；勾上：允许同单使用，且严格不折上折">
            <CheckChip checked={draft.stackable} onChange={(on) => set({ stackable: on })} testId="coupon-template-stackable">
              可与其他优惠同享
            </CheckChip>
          </Field>
        </fieldset>
        <Field label="备注" htmlFor="coupon-note" hint="选填，只在后台显示，最多 200 字">
          <Textarea id="coupon-note" value={draft.note} maxLength={200} onChange={(e) => set({ note: e.target.value })} disabled={busy} data-testid="coupon-template-note" />
        </Field>
        {editing && (
          <Field label="状态" hint="停用后不能再发（自动规则也跳过）；已发的照常可用">
            <OnOffSwitch
              ariaLabel="模板状态"
              value={draft.active}
              onChange={(on) => set({ active: on })}
              on={<span data-testid="coupon-template-active-on">启用</span>}
              off={<span data-testid="coupon-template-active-off">停用</span>}
              disabled={busy}
            />
          </Field>
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

/** 种类与条件：面额 / 几折 / 兑换什么，门槛，最多减（抵），适用范围；发过券的（locked）只有门槛与适用范围能改 */
function TermsFields({ draft, set, meta, locked }: { draft: Draft; set: (patch: Partial<Draft>) => void; meta: CouponMeta; locked: boolean }) {
  const itemGroups = useMemo(() => {
    const map = new Map<string, CouponMeta['items']>();
    for (const i of meta.items) map.set(i.category, [...(map.get(i.category) ?? []), i]);
    return [...map];
  }, [meta.items]);
  const threshold = (
    <Field label="门槛" htmlFor="coupon-threshold" hint="适用的项目满多少可用；不填为不限">
      <MoneyInput id="coupon-threshold" value={draft.threshold} onChange={(e) => set({ threshold: e.target.value })} placeholder="不限" data-testid="coupon-template-threshold" />
    </Field>
  );
  const maxOff = (
    <Field
      label={draft.kind === 'exchange' || draft.kind === 'bogo' ? '最多抵' : '最多减'}
      htmlFor="coupon-maxoff"
      hint={draft.kind === 'exchange' ? '不填为不限；例如门票只抵 12 小时档，就填那一档的价格' : draft.kind === 'bogo' ? '不填为不限；抵赠的那一份（账单上这个项目单价最低的一份）' : '不填为不限'}
    >
      <MoneyInput id="coupon-maxoff" value={draft.maxOff} onChange={(e) => set({ maxOff: e.target.value })} placeholder="不限" data-testid="coupon-template-maxoff" />
    </Field>
  );
  const itemSelect = (id: string, value: number | null, onChange: (v: number | null) => void, placeholder: string, testId: string) => (
    <IdSelect id={id} value={value} onChange={onChange} placeholder={placeholder} testId={testId}>
      {itemGroups.map(([category, items]) => (
        <optgroup key={category} label={category}>
          {activeOptions(items, value)}
        </optgroup>
      ))}
    </IdSelect>
  );
  const giftMaterial = meta.materials.find((m) => m.id === draft.giftMaterialId);
  return (
    <div className="space-y-5">
      <fieldset disabled={locked} className="min-w-0 space-y-5">
        <Field label="种类">
          <Segmented<CouponKind>
            ariaLabel="券的种类"
            value={draft.kind}
            onChange={(k) => set({ kind: k })}
            options={COUPON_KINDS.map((k) => ({ value: k, label: <span data-testid={`coupon-template-kind-${k}`}>{COUPON_KIND_LABELS[k]}</span> }))}
          />
        </Field>
        {draft.kind === 'cash' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="面额" htmlFor="coupon-face" hint="抵扣 = 面额与适用金额取小的，不找零">
              <MoneyInput id="coupon-face" value={draft.faceValue} onChange={(e) => set({ faceValue: e.target.value })} placeholder="0.00" data-testid="coupon-template-face" />
            </Field>
            {!locked && threshold}
          </div>
        )}
        {draft.kind === 'discount' && (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="几折" htmlFor="coupon-rate" hint="1 到 9.9，例如 8.8">
              <div className="relative">
                <Input
                  id="coupon-rate"
                  inputMode="decimal"
                  autoComplete="off"
                  value={draft.rate}
                  onChange={(e) => set({ rate: e.target.value })}
                  placeholder="8.8"
                  className="num pr-10 font-semibold"
                  data-testid="coupon-template-rate"
                />
                <span className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[14px] font-semibold text-ink-3">折</span>
              </div>
            </Field>
            {maxOff}
            {!locked && threshold}
          </div>
        )}
        {draft.kind === 'exchange' && (
          <>
            <Field label="兑换什么" hint="抵账单上这个项目（票种）单价最高的那一份；门票抵一位客人的门票金额（含跳档）">
              <Segmented
                ariaLabel="兑换价目项目还是门票"
                value={draft.exchangeTarget}
                onChange={(v) => set({ exchangeTarget: v })}
                options={[
                  { value: 'item', label: <span data-testid="coupon-template-exchange-item-mode">价目项目</span> },
                  { value: 'ticket', label: <span data-testid="coupon-template-exchange-ticket-mode">门票票种</span> },
                ]}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              {draft.exchangeTarget === 'item' ? (
                <Field label="项目" htmlFor="coupon-exchange-item">
                  {itemSelect('coupon-exchange-item', draft.exchangeItemId, (v) => set({ exchangeItemId: v }), '选择项目', 'coupon-template-exchange-item')}
                </Field>
              ) : (
                <Field label="票种" htmlFor="coupon-exchange-ticket">
                  <IdSelect
                    id="coupon-exchange-ticket"
                    value={draft.exchangeTicketTypeId}
                    onChange={(exchangeTicketTypeId) => set({ exchangeTicketTypeId })}
                    placeholder="选择票种"
                    testId="coupon-template-exchange-ticket"
                  >
                    {activeOptions(meta.ticketTypes, draft.exchangeTicketTypeId)}
                  </IdSelect>
                </Field>
              )}
              {maxOff}
            </div>
          </>
        )}
        {draft.kind === 'bogo' && (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="买的项目" htmlFor="coupon-buy-item" hint="账单上有这个项目才能用">
                {itemSelect('coupon-buy-item', draft.buyItemId, (v) => set({ buyItemId: v }), '选择项目', 'coupon-template-buy-item')}
              </Field>
              <Field label="赠的项目" htmlFor="coupon-gift-item" hint="同一个项目时账单上要有 2 份">
                {itemSelect('coupon-gift-item', draft.exchangeItemId, (v) => set({ exchangeItemId: v }), '同买的项目（买一送一）', 'coupon-template-gift-item')}
              </Field>
              {maxOff}
            </div>
            <div className="space-y-3 rounded-lg bg-paper-2/60 px-4 py-3">
              <label className="flex cursor-pointer items-center gap-2 text-[13.5px] font-semibold text-ink">
                <input type="checkbox" className="size-4 accent-pine" checked={draft.giftOut} onChange={(e) => set({ giftOut: e.target.checked })} data-testid="coupon-template-gift-out" />
                核销后赠品自动出库（库存记账）
              </label>
              <p className="text-[12.5px] text-ink-3">
                结账用了这张券，系统账号「赠品出库」在选的仓开一张直接耗用单；库存不够不挡结账，记「出库失败」，补完库存后在「数据看板 → 营销成本」重试；反结账自动冲销当月的单。
              </p>
              {draft.giftOut && (
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="物料" htmlFor="coupon-gift-material">
                    <IdSelect
                      id="coupon-gift-material"
                      value={draft.giftMaterialId}
                      onChange={(giftMaterialId) => set({ giftMaterialId })}
                      placeholder="选择物料"
                      testId="coupon-template-gift-material"
                    >
                      {activeOptions(meta.materials, draft.giftMaterialId)}
                    </IdSelect>
                  </Field>
                  <Field label="每份出库" htmlFor="coupon-gift-qty" hint="按库存单位，最多三位小数">
                    <div className="relative">
                      <Input
                        id="coupon-gift-qty"
                        inputMode="decimal"
                        autoComplete="off"
                        value={draft.giftQty}
                        onChange={(e) => set({ giftQty: e.target.value })}
                        placeholder="1"
                        className="num pr-12 font-semibold"
                        data-testid="coupon-template-gift-qty"
                      />
                      <span className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[13px] font-semibold text-ink-3">{giftMaterial?.unit ?? ''}</span>
                    </div>
                  </Field>
                  <Field label="从哪个仓出" htmlFor="coupon-gift-warehouse">
                    <IdSelect
                      id="coupon-gift-warehouse"
                      value={draft.giftWarehouseId}
                      onChange={(giftWarehouseId) => set({ giftWarehouseId })}
                      placeholder="选择仓"
                      testId="coupon-template-gift-warehouse"
                    >
                      {activeOptions(meta.warehouses, draft.giftWarehouseId)}
                    </IdSelect>
                  </Field>
                </div>
              )}
            </div>
          </>
        )}
      </fieldset>
      {locked && (draft.kind === 'cash' || draft.kind === 'discount') && <div className="sm:w-1/2">{threshold}</div>}
      {draft.kind !== 'exchange' && draft.kind !== 'bogo' && (
        <>
          <Field label="适用范围" hint="门槛与抵扣都只按适用的明细算；储值充值、押金不是账单明细，用不了券">
            <Segmented<CouponScope>
              ariaLabel="适用范围"
              value={draft.scope}
              onChange={(s) => set({ scope: s })}
              options={COUPON_SCOPES.map((s) => ({ value: s, label: <span data-testid={`coupon-template-scope-${s}`}>{COUPON_SCOPE_LABELS[s]}</span> }))}
            />
          </Field>
          {draft.scope === 'categories' &&
            (() => {
              const roomGroups = meta.itemRoomGroups ?? [];
              const groupNames = new Set(roomGroups.map((g) => g.name));
              const otherCats = [...new Set([...meta.categories, ...draft.scopeCategories])].filter((c) => !groupNames.has(c));
              return (
                <div className="space-y-3" data-testid="coupon-template-categories">
                  {roomGroups.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[12px] font-semibold text-ink-3">按摩及助浴项目分类（按分类编号联动，改名不失效）</p>
                      <div className="flex flex-wrap gap-2">
                        {roomGroups.map((g) => {
                          const checked = draft.scopeCategoryIds.includes(g.id);
                          return (
                            <CheckChip
                              key={`group-${g.id}`}
                              checked={checked}
                              onChange={(on) =>
                                set({
                                  scopeCategoryIds: on ? [...new Set([...draft.scopeCategoryIds, g.id])] : draft.scopeCategoryIds.filter((x) => x !== g.id),
                                  // 按 ID 关联后清理同名字符串镜像，避免取消勾选时被旧名称重新带回
                                  scopeCategories: draft.scopeCategories.filter((x) => x !== g.name),
                                })
                              }
                              testId={`coupon-template-category-${g.name}`}
                            >
                              {g.name}
                            </CheckChip>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div className="space-y-1.5">
                    {roomGroups.length > 0 && <p className="text-[12px] font-semibold text-ink-3">其他部门与消费分类</p>}
                    <div className="flex flex-wrap gap-2">
                      {otherCats.map((c) => (
                        <CheckChip
                          key={c}
                          checked={draft.scopeCategories.includes(c)}
                          onChange={(on) => set({ scopeCategories: on ? [...draft.scopeCategories, c] : draft.scopeCategories.filter((x) => x !== c) })}
                          testId={`coupon-template-category-${c}`}
                        >
                          {c}
                        </CheckChip>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })()}
          {draft.scope === 'items' && <ItemPicker items={meta.items} value={draft.scopeItems} onChange={(v) => set({ scopeItems: v })} />}
        </>
      )}
    </div>
  );
}

/** 指定项目：按分类列出，可以搜；停用的项目只在已选时列出 */
function ItemPicker({ items, value, onChange }: { items: CouponMeta['items']; value: number[]; onChange: (v: number[]) => void }) {
  const [q, setQ] = useState('');
  const selected = new Set(value);
  const term = q.trim().toLowerCase();
  const byCategory = new Map<string, CouponMeta['items']>();
  for (const i of items) {
    if (!i.active && !selected.has(i.id)) continue;
    if (term && !i.name.toLowerCase().includes(term) && !i.category.toLowerCase().includes(term)) continue;
    byCategory.set(i.category, [...(byCategory.get(i.category) ?? []), i]);
  }
  const groups = [...byCategory];
  return (
    <div className="overflow-hidden rounded-lg border border-line" data-testid="coupon-template-items">
      <div className="flex flex-wrap items-center gap-2 border-b border-line/70 bg-paper-2/50 px-3 py-2">
        <div className="relative min-w-0 flex-1 basis-40">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜项目或分类" className="pl-9 text-[13px]" aria-label="搜索项目" data-testid="coupon-template-item-search" />
        </div>
        <span className="text-[12.5px] text-ink-3">已选 {value.length} 个</span>
        {value.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => onChange([])}>
            清空
          </Button>
        )}
      </div>
      <div className="scroll-thin max-h-64 overflow-y-auto">
        {groups.length === 0 ? (
          <p className="px-3 py-4 text-center text-[13px] text-ink-3">{items.length === 0 ? '价目表里还没有项目' : '没有找到项目'}</p>
        ) : (
          groups.map(([category, list]) => (
            <div key={category}>
              <p className="sticky top-0 z-[1] bg-paper-2 px-3 py-1 text-[12px] font-bold text-ink-3">{category}</p>
              <ul>
                {list.map((i) => (
                  <li key={i.id}>
                    <label className="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 hover:bg-paper-2/60">
                      <input
                        type="checkbox"
                        className="size-4 accent-pine"
                        checked={selected.has(i.id)}
                        onChange={(e) => onChange(e.target.checked ? [...value, i.id] : value.filter((x) => x !== i.id))}
                        data-testid={`coupon-template-item-${i.id}`}
                      />
                      <span className="min-w-0 flex-1 truncate text-[13.5px]">{i.name}</span>
                      {!i.active && <Badge>已停用</Badge>}
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/** 停用的点不了（现在就选着它的除外），名称后面写明 */
const activeOptions = (list: readonly { id: number; name: string; active: boolean }[], current: number | null) =>
  list.map((x) => (
    <option key={x.id} value={x.id} disabled={!x.active && x.id !== current}>
      {x.name}
      {x.active ? '' : '（已停用）'}
    </option>
  ));

function CheckChip({ checked, onChange, children, testId }: { checked: boolean; onChange: (on: boolean) => void; children: ReactNode; testId?: string }) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] transition-colors has-[:disabled]:cursor-default has-[:disabled]:opacity-70',
        checked ? 'border-pine/60 bg-pine-tint font-semibold text-pine' : 'border-line text-ink-2 hover:border-line-strong',
      )}
    >
      <input type="checkbox" className="size-4 accent-pine" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      {children}
    </label>
  );
}
