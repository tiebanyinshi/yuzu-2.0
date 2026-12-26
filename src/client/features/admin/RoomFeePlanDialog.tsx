// 房型的「改收费」（店主 2026-12-15 第 2 批，docs/ROOM_BILLING_1215.md 第 3.2 节）：收费方式、价格、套餐几档、开房时怎么问与几样开关。
// 房型树的房型详情、「价格总览」两处都从这里改；存到 PUT /api/admin/room-categories/:id/fee-plan，带看到的版本号。
// 这一批只配不收：结账照旧走原来的房费设置，第 3 批「新房费计价」打开以后才按这里收。
import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { RoomCategoriesAdmin, RoomCategory } from '@shared/room-center';
import { FEE_MODE_LABELS, FEE_MODES_BY_SOURCE, MAX_FEE_PACKAGES, OPEN_ASK_LABELS, OPEN_ASKS, type RoomFeePlanView } from '@shared/room-fees';
import { api } from '../../lib/api';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, ConfirmCheck, Field, IconButton, Input, MoneyInput, Notice, Segmented } from '../../components/ui';
import { draftOf, planOfDraft, switchMode, type FeePlanDraft } from './roomFeePlanDraft';
import { DialogActions } from './formParts';
import { useSaving } from './useSaving';

const PACKAGE_HINT = {
  hourly: '按小时累计到套餐价时改按套餐收（勾下面「满额自动转」）；不填就是不封顶',
  package: '开房必须选一档；超时自动往上升',
  hotel: '钟点几小时多少钱；超出钟点加宽限转过夜',
  none: '',
} as const;

export function FeePlanDialog({ category, plan, onClose, onSaved }: { category: RoomCategory; plan: RoomFeePlanView | null; onClose: () => void; onSaved: (d: RoomCategoriesAdmin) => void }) {
  const toast = useToast();
  const [draft, setDraft] = useState<FeePlanDraft>(() => draftOf(plan, category.source));
  const { busy, error, run } = useSaving();
  const set = (patch: Partial<FeePlanDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const setPackage = (i: number, patch: Partial<FeePlanDraft['packages'][number]>) => set({ packages: draft.packages.map((p, k) => (k === i ? { ...p, ...patch } : p)) });
  const result = planOfDraft(draft, category.source);
  const problem = typeof result === 'string' ? result : null;
  const modes = FEE_MODES_BY_SOURCE[category.source];
  const charged = draft.mode !== 'none';
  const save = async () => {
    if (typeof result === 'string') return;
    await run(async () => {
      onSaved(await api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/${category.id}/fee-plan`, { ...result, version: plan?.version }));
      toast({ tone: 'success', title: `「${category.name}」的收费已保存` });
      onClose();
    });
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      width="max-w-2xl"
      title={`收费 · ${category.name}`}
      description="只有技师服务的房、价格表还没设「怎么收」、又打开了「新房费计价」的，才按这里收；价格表设了的照价格表，开单计时的房和客房不看这里。"
      footer={
        <DialogActions busy={busy} onCancel={onClose} onConfirm={save} size="lg" disabled={!!problem} testId="fee-plan-save">
          {problem && (
            <span className="mr-auto self-center text-[13px] text-clay" data-testid="fee-plan-problem">
              {problem}
            </span>
          )}
        </DialogActions>
      }
    >
      <fieldset disabled={busy} className="space-y-4" data-testid="fee-plan-dialog">
        {error && <Notice tone="error">{error}</Notice>}
        <Field label="收费方式">
          <Segmented ariaLabel="收费方式" value={draft.mode} onChange={(m) => setDraft((d) => switchMode(d, m))} options={modes.map((m) => ({ value: m, label: FEE_MODE_LABELS[m] }))} />
        </Field>
        {draft.mode === 'hourly' && (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="每小时" htmlFor="fee-hour-price">
              <MoneyInput id="fee-hour-price" value={draft.hourPrice} onChange={(e) => set({ hourPrice: e.target.value })} placeholder="88" data-testid="fee-plan-hour-price" />
            </Field>
            <Field label="起开几小时" htmlFor="fee-min-hours" hint="0 = 不设">
              <Input id="fee-min-hours" inputMode="numeric" value={draft.minHours} onChange={(e) => set({ minHours: e.target.value })} data-testid="fee-plan-min-hours" />
            </Field>
            <Field label="整点后几分钟内不加收" htmlFor="fee-grace">
              <Input id="fee-grace" inputMode="numeric" value={draft.graceMinutes} onChange={(e) => set({ graceMinutes: e.target.value })} data-testid="fee-plan-grace" />
            </Field>
          </div>
        )}
        {draft.mode === 'package' && (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="超出几分钟内不升档" htmlFor="fee-grace" hint="超出选的档过了这几分钟升到盖得住的一档">
              <Input id="fee-grace" inputMode="numeric" value={draft.graceMinutes} onChange={(e) => set({ graceMinutes: e.target.value })} data-testid="fee-plan-grace" />
            </Field>
          </div>
        )}
        {draft.mode === 'hotel' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="过夜" htmlFor="fee-night-price">
              <MoneyInput id="fee-night-price" value={draft.nightPrice} onChange={(e) => set({ nightPrice: e.target.value })} placeholder="599" data-testid="fee-plan-night-price" />
            </Field>
            <Field label="钟点宽限（分钟）" htmlFor="fee-grace" hint="超出钟点加这几分钟转过夜">
              <Input id="fee-grace" inputMode="numeric" value={draft.graceMinutes} onChange={(e) => set({ graceMinutes: e.target.value })} data-testid="fee-plan-grace" />
            </Field>
          </div>
        )}
        {charged && (
          <Field label={draft.mode === 'hotel' ? '钟点套餐' : '套餐'} hint={PACKAGE_HINT[draft.mode]}>
            <div className="space-y-2" data-testid="fee-plan-packages">
              {draft.packages.map((p, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input
                    fullWidth={false}
                    className="w-20"
                    inputMode="numeric"
                    aria-label={`第 ${i + 1} 档几小时`}
                    value={p.hours}
                    onChange={(e) => setPackage(i, { hours: e.target.value })}
                    data-testid={`fee-plan-package-hours-${i}`}
                  />
                  <span className="text-[14px] text-ink-2">小时</span>
                  <div className="w-36">
                    <MoneyInput aria-label={`第 ${i + 1} 档价格`} value={p.price} onChange={(e) => setPackage(i, { price: e.target.value })} data-testid={`fee-plan-package-price-${i}`} />
                  </div>
                  <IconButton label={`去掉第 ${i + 1} 档`} onClick={() => set({ packages: draft.packages.filter((_, k) => k !== i) })} data-testid={`fee-plan-package-remove-${i}`}>
                    <X className="size-4" />
                  </IconButton>
                </div>
              ))}
              {draft.packages.length < MAX_FEE_PACKAGES && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Plus className="size-4" />}
                  onClick={() => set({ packages: [...draft.packages, { hours: '', price: '' }] })}
                  data-testid="fee-plan-package-add"
                >
                  加一档
                </Button>
              )}
            </div>
          </Field>
        )}
        {draft.mode === 'hourly' && (
          <ConfirmCheck checked={draft.autoPackage} onChange={(v) => set({ autoPackage: v })}>
            满额自动转：按小时累计到套餐价，改按套餐收；套餐用完接着按小时
          </ConfirmCheck>
        )}
        {charged && (
          <Field label="开房时默认" hint="现在不起作用：选哪个，开房后都会问">
            <Segmented ariaLabel="开房时默认" value={draft.openAsk} onChange={(v) => set({ openAsk: v })} options={OPEN_ASKS.map((a) => ({ value: a, label: OPEN_ASK_LABELS[a] }))} />
          </Field>
        )}
        {charged && category.source !== 'party' && (
          <ConfirmCheck checked={draft.freeForService} onChange={(v) => set({ freeForService: v })}>
            为做按摩开的房不计费（现在不起作用：勾不勾，都要前台点「开始计费」才收房费）
          </ConfirmCheck>
        )}
        {category.source !== 'hall' && category.source !== 'hotel' && (
          <ConfirmCheck checked={draft.corkage} onChange={(v) => set({ corkage: v })}>
            {category.source === 'party' ? '能挂开瓶费（现在不起作用：轰趴房、棋牌房这类房挂不了）' : '能挂开瓶费'}
          </ConfirmCheck>
        )}
        {category.source !== 'hall' && (
          <ConfirmCheck checked={draft.capacityBlock} onChange={(v) => set({ capacityBlock: v })}>
            超人数拦住（现在不起作用：技师服务的房拦不拦，看「规则」页的「按房间核定人数拦」）
          </ConfirmCheck>
        )}
      </fieldset>
    </Dialog>
  );
}
