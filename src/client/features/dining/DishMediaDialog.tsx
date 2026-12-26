// 菜品理顺第 2 批（店主 2026-12-13 LS3，docs/DISH_UNIFY.md 第 4 节）：一道菜在平板上的图文——平板菜名、英文、单位、小字、介绍、口味标签、图片与详情大图。
// 原来在「电子菜单 → 菜品图文」里另存一份，现在只存在菜品上，平板 15 秒内跟着变。
// 店主 2026-12-14（docs/EMENU_MENUS.md 第 5 节）：在 Design → 电子菜单 → 菜品图文里打开；设计师也能改平板上的菜名（MU17），
// 中文单位挪进菜品编辑（MU33），这里只显示；英文不齐（MU14）、名字两行放不下（MU17）当场提醒。
// 写入照菜品的规矩：带操作编号与打开时的版本，没收到结果的进「结果待确认」，处理好之前这道菜的图文不能再改。

import { useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { dishEnglishGaps, longNameIssues } from '@shared/dish-media-sheet';
import { DISH_MEDIA_LIMITS as L, type DishMediaInput, type DishRow, type DishSaveResult } from '@shared/dishes';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { useSession } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { cn, uuid } from '../../lib/utils';
import { dishImagePayload } from '../emenu/dishImagePrep';
import { Dialog } from '../../components/Overlay';
import { Button, Field, Input, Notice, Textarea } from '../../components/ui';
import { DishPendingNotice } from './DishPendingNotice';
import { pendingOf, sendDishOp, useDishPending } from './dishPendingStore';

interface Form {
  menuName: string;
  nameEn: string;
  unit: string;
  unitEn: string;
  tagline: string;
  taglineEn: string;
  intro: string;
  introEn: string;
  /** 口味标签：一行一个 */
  attrs: string;
  attrsEn: string;
  imageId: number | null;
  imageUrl: string | null;
  detailImageId: number | null;
  detailImageUrl: string | null;
}

const formOf = (d: DishRow | null): Form => ({
  menuName: d?.media.menuName ?? '',
  nameEn: d?.nameEn ?? '',
  unit: d?.unit ?? '',
  unitEn: d?.media.unitEn ?? '',
  tagline: d?.media.tagline ?? '',
  taglineEn: d?.media.taglineEn ?? '',
  intro: d?.media.intro ?? '',
  introEn: d?.media.introEn ?? '',
  attrs: (d?.media.attrs ?? []).join('\n'),
  attrsEn: (d?.media.attrsEn ?? []).join('\n'),
  imageId: d?.imageId ?? null,
  imageUrl: d?.imageUrl ?? null,
  detailImageId: d?.media.detailImageId ?? null,
  detailImageUrl: d?.media.detailImageUrl ?? null,
});

const linesOf = (text: string) =>
  text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

export function DishMediaDialog({
  dish,
  onClose,
  onSaved,
  onRejected,
}: {
  dish: DishRow | null;
  onClose: () => void;
  onSaved: (dish: DishRow) => void;
  /** 服务端明确拒绝了（别人刚改过……）：外面把菜品表刷新一下 */
  onRejected: () => void;
}) {
  const session = useSession();
  const pending = useDishPending();
  const [f, setF] = useState<Form>(() => formOf(null));
  const [busy, setBusy] = useState<'save' | 'image' | 'detail' | null>(null);
  const [error, setError] = useState<string | null>(null);
  useResetOnOpen(
    dish !== null,
    () => {
      setF(formOf(dish));
      setBusy(null);
      setError(null);
    },
    [dish?.id, dish?.rev],
  );
  if (!dish) return null;
  const waiting = pendingOf(pending, 'media', dish.id);
  const set = (patch: Partial<Form>) => {
    setF((cur) => ({ ...cur, ...patch }));
    setError(null);
  };

  const upload = async (which: 'image' | 'detail', file: File | undefined) => {
    if (!file) return;
    setBusy(which);
    setError(null);
    try {
      const img = await api.post<{ id: number; url: string }>('/api/dining/dishes/images', await dishImagePayload(file), { timeoutMs: 60_000 });
      set(which === 'image' ? { imageId: img.id, imageUrl: img.url } : { detailImageId: img.id, detailImageUrl: img.url });
    } catch (e) {
      setError(`图片没传上去：${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const attrs = linesOf(f.attrs);
  const attrsEn = linesOf(f.attrsEn);
  const gaps = dishEnglishGaps({ ...f, attrs, attrsEn });
  const long = longNameIssues({ name: dish.name, menuName: f.menuName, nameEn: f.nameEn });
  const problem = attrs.length > L.attrs ? `口味标签最多 ${L.attrs} 行` : attrsEn.length > L.attrs ? `口味标签的英文最多 ${L.attrs} 行` : null;

  const save = async () => {
    if (problem) {
      setError(problem);
      return;
    }
    if (waiting) return;
    const key = uuid();
    setBusy('save');
    setError(null);
    try {
      const r = await sendDishOp<DishSaveResult>({
        key,
        type: 'media',
        itemId: dish.id,
        method: 'post',
        url: `/api/dining/dishes/${dish.id}/media`,
        body: {
          clientKey: key,
          rev: dish.rev,
          menuName: f.menuName,
          nameEn: f.nameEn,
          unit: f.unit,
          unitEn: f.unitEn,
          tagline: f.tagline,
          taglineEn: f.taglineEn,
          intro: f.intro,
          introEn: f.introEn,
          attrs,
          attrsEn,
          imageId: f.imageId,
          detailImageId: f.detailImageId,
        } satisfies DishMediaInput & { clientKey: string; rev: string },
        summary: `「${dish.name}」改图文`,
        staffName: session.staff.displayName,
      });
      onSaved(r.dish);
    } catch (e) {
      // 没收到结果：记录留在本机，弹窗上方出现「结果待确认」那一条
      if (!(e instanceof UncertainError)) setError(errorMessage(e));
      if (e instanceof ApiError) onRejected();
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`平板图文 · ${dish.name}`}
      description="餐桌平板上这道菜的样子：改完平板 15 秒内跟上。价格、上下架、档口在菜品表上改。"
      width="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            className="min-h-11 min-w-[112px]"
            loading={busy === 'save'}
            disabled={busy === 'image' || busy === 'detail' || !!waiting}
            onClick={() => void save()}
            data-testid="dish-media-save"
          >
            保存图文
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="dish-media-dialog">
        {waiting && <DishPendingNotice op={waiting} onApplied={(saved) => (saved ? onSaved(saved) : onRejected())} onAbandoned={onRejected} />}
        {(gaps.length > 0 || long.length > 0) && (
          <Notice tone="warning" title={gaps.length ? `英文还不齐：${gaps.join('、')}` : long.join('、')} data-testid="dish-media-gaps">
            {gaps.length ? '英文齐了才能进菜单、上平板（写了中文的都要有英文；单位不用填）。' : ''}
            {long.length ? `平板上最多两行：${long.join('、')}，请在「平板上的菜名」写个短的（小票、厨房照旧用菜名）。` : ''}
          </Notice>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="平板上的菜名" htmlFor="dm-menu-name" hint={`空着就用菜名「${dish.name}」；名字长、平板上两行放不下时写个短的`}>
            <Input id="dm-menu-name" value={f.menuName} maxLength={L.menuName} placeholder={dish.name} onChange={(e) => set({ menuName: e.target.value })} data-testid="dish-media-menu-name" />
          </Field>
          <Field label="英文名" htmlFor="dm-name-en" hint="外宾切到 EN 时显示；空着显示中文">
            <Input id="dm-name-en" value={f.nameEn} maxLength={L.nameEn} onChange={(e) => set({ nameEn: e.target.value })} data-testid="dish-media-name-en" />
          </Field>
          <Field label="菜名后的小字" htmlFor="dm-tagline" hint={`如「招牌」「微辣」，最多 ${L.tagline} 个字`}>
            <Input id="dm-tagline" value={f.tagline} maxLength={L.tagline} onChange={(e) => set({ tagline: e.target.value })} data-testid="dish-media-tagline" />
          </Field>
          <Field label="小字的英文" htmlFor="dm-tagline-en">
            <Input id="dm-tagline-en" value={f.taglineEn} maxLength={L.taglineEn} onChange={(e) => set({ taglineEn: e.target.value })} data-testid="dish-media-tagline-en" />
          </Field>
          <Field label="单位的英文" htmlFor="dm-unit-en" hint={`中文单位「${f.unit || '没有'}」在菜品编辑里改；英文空着用系统自带的（份 → portion）`}>
            <Input id="dm-unit-en" value={f.unitEn} maxLength={L.unitEn} onChange={(e) => set({ unitEn: e.target.value })} data-testid="dish-media-unit-en" />
          </Field>
          <Field label="介绍" htmlFor="dm-intro" hint={`点开这道菜时显示，最多 ${L.intro} 个字`}>
            <Textarea id="dm-intro" rows={3} value={f.intro} maxLength={L.intro} onChange={(e) => set({ intro: e.target.value })} data-testid="dish-media-intro" />
          </Field>
          <Field label="英文介绍" htmlFor="dm-intro-en">
            <Textarea id="dm-intro-en" rows={3} value={f.introEn} maxLength={L.introEn} onChange={(e) => set({ introEn: e.target.value })} data-testid="dish-media-intro-en" />
          </Field>
          <Field label="口味标签" htmlFor="dm-attrs" hint={`一行一个，最多 ${L.attrs} 行，如「产地：法国」`}>
            <Textarea id="dm-attrs" rows={3} value={f.attrs} onChange={(e) => set({ attrs: e.target.value })} data-testid="dish-media-attrs" />
          </Field>
          <Field label="口味标签的英文" htmlFor="dm-attrs-en" hint="与左边一行对一行">
            <Textarea id="dm-attrs-en" rows={3} value={f.attrsEn} onChange={(e) => set({ attrsEn: e.target.value })} data-testid="dish-media-attrs-en" />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <ImageField
            label="图片"
            hint="菜品表、点单页、平板各版面的大图"
            url={f.imageUrl}
            busy={busy === 'image'}
            onPick={(file) => void upload('image', file)}
            onClear={() => set({ imageId: null, imageUrl: null })}
            testId="dish-media-image"
          />
          <ImageField
            label="详情大图"
            hint="封面页、「单菜」版面的特写；没传的用上面那张"
            url={f.detailImageUrl}
            busy={busy === 'detail'}
            onPick={(file) => void upload('detail', file)}
            onClear={() => set({ detailImageId: null, detailImageUrl: null })}
            testId="dish-media-detail"
          />
        </div>
        {error && <Notice tone="error" title={error} data-testid="dish-media-error" />}
      </div>
    </Dialog>
  );
}

function ImageField({
  label,
  hint,
  url,
  busy,
  onPick,
  onClear,
  testId,
}: {
  label: string;
  hint: string;
  url: string | null;
  busy: boolean;
  onPick: (file: File | undefined) => void;
  onClear: () => void;
  testId: string;
}) {
  return (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-3">
        {url ? (
          <img src={url} alt="" className="size-14 rounded-md border border-line object-cover" data-testid={`${testId}-preview`} />
        ) : (
          <span className="flex size-14 items-center justify-center rounded-md border border-dashed border-line-strong text-[12px] text-ink-4">没有</span>
        )}
        <label
          className={cn(
            'tap relative inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-semibold hover:border-ink-4',
            busy && 'pointer-events-none opacity-60',
          )}
        >
          <ImagePlus className="size-4" aria-hidden />
          {busy ? '上传中…' : url ? '换一张' : '传一张'}
          <input type="file" accept="image/*" className="sr-only" onChange={(e) => onPick(e.target.files?.[0])} data-testid={`${testId}-file`} />
        </label>
        {url && (
          <Button variant="ghost" className="min-h-11" icon={<X className="size-4" />} onClick={onClear} data-testid={`${testId}-clear`}>
            去掉
          </Button>
        )}
      </div>
    </Field>
  );
}
