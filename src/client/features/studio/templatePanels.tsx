// UI 工作台里改卡片模板的两栏（8.1.2，GZ13）：左边「版式」列出菜单页的 11 种版式与每种里面的各块，右边是选中那一块的
// 位置、大小、藏起来、照片圆角与「恢复默认」。傻瓜：一块改了以后用这种版式的每一页都跟着变；改坏了点「恢复默认」。
// 8.1.6（QZ8、QZ9）：最上面多了「顶栏」——字标、分类、中英切换、搜索、订单、手牌六块各自挪、等比改大小，右边多一栏「间距」：
// 从左到右每两块之间、两头到屏幕边各多远，直接改数字（改哪一个只动那一条，分类那一块收放）。
// 2026-12-15（《工作台优化需求》第 4 条，docs/EMENU_STUDIO_1215.md 第 5 节）：「版式」旁边「+ 添加版式」（上传版式文件、照现有的复制一份），
// 11 种下面列新增的各种；选中一种可以导出版式文件，新增的还能改名、删掉（layoutDialog.tsx）。

import { useState } from 'react';
import { Lock, Plus, RotateCcw } from 'lucide-react';
import { emenuLayoutInfo, EMENU_LAYOUTS, gridSpecLabel, isStdLayout, parseVariantLayout, variantLayoutKey, type EmenuLayout, type EmenuMenu } from '@shared/emenu';
import {
  DISH_STATE_DEFAULT,
  DISH_STATE_LABELS,
  DISH_STATES,
  dishStateStyle,
  editSlot,
  effectiveOverride,
  emenuTemplate,
  gridLayoutsOf,
  layoutName,
  EMENU_HEADER_LAYOUT,
  EMENU_HEADER_TEMPLATE,
  EMENU_SURFACE,
  scalableSize,
  slotRatio,
  slotScalable,
  pageVariant,
  resetCustomLayout,
  resetLayoutTemplate,
  resetSlot,
  resetSlotIn,
  resolveSlot,
  setDishState,
  setSlotSpot,
  slotResizable,
  slotSpot,
  syncedSpotEdit,
  type EmenuScope,
  type EmenuSlotKind,
  type StudioDishState,
  type StudioDishStateStyle,
  type StudioDoc,
} from '@shared/studio';
import { cn } from '../../lib/utils';
import { Button } from '../../components/ui';
import { ColorField, NumberInput, PanelTitle, Row } from './panels';
import { round1, type Box } from './model';
import { ratioSize } from './snapping';
import { pagesOfVariant } from './templateModel';
import { customLayouts, LayoutFileBar, variantLabel } from './layoutDialog';
import { CATS_MIN_W, editHeaderGap, headerGaps, roundSpot } from './headerGaps';
import { HeaderQuick, ownOverride, PartPanel, ScopeBar, SlotExtras } from './elementPanel';
import { AlignHint, AlignPanel } from './alignPanel';
import type { TplEditor } from './tplEditor';
import { TplAddPanel } from './tplNodes';

const roundSize = (z: { w: number; h: number }) => ({ w: round1(z.w), h: round1(z.h) });

type TplLayout = EmenuLayout | typeof EMENU_HEADER_LAYOUT;
const HEAD_LABEL = '顶栏';
const HEAD_HINT = '平板每一屏最上面那一条：字标、分类、中英切换、搜索、订单、手牌。能挪、改大小，也能删（藏起来，可以恢复）；客人要用的删了，发布前检查会提醒。';
const layoutLabel = (l: TplLayout, doc?: Pick<StudioDoc, 'grids' | 'layouts'>) => (l === EMENU_HEADER_LAYOUT ? HEAD_LABEL : layoutName(doc, l));
const layoutHint = (l: TplLayout) => (l === EMENU_HEADER_LAYOUT ? HEAD_HINT : emenuLayoutInfo(l).hint);

type Change = (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;

const KIND_LABELS: Record<EmenuSlotKind, string> = {
  photo: '图',
  text: '文字',
  title: '小标题',
  coverTitle: '大标题',
  intro: '介绍',
  row: '一行',
  logo: '字标',
  cats: '分类',
  icon: '图标',
  tag: '手牌',
};

/**
 * 这种版式里改过几块：整种版式改过的，加上单独改过的页里改过的（同一块只算一次，8.4.x）。
 * 衍生版式（新编号 var_<基础版式>_u… 或传 variant）同时计入新编号页与旧版 base + variant 的页
 */
export const changedSlots = (doc: StudioDoc, layout: string, variant: string | null = null) => {
  const parsed = !variant ? parseVariantLayout(layout) : null;
  const vid = variant ?? (parsed && doc.layouts?.[parsed.id]?.base === parsed.base ? parsed.id : null);
  const keys = new Set(Object.keys((vid ? doc.layouts?.[vid]?.slots : doc.templates?.[layout]) ?? {}));
  for (const [k, p] of Object.entries(doc.pages ?? {})) {
    const match = parsed ? p.layout === layout || (p.layout === parsed.base && pageVariant(doc, k, parsed.base) === parsed.id) : p.layout === layout && pageVariant(doc, k, layout) === variant;
    if (match) for (const s of Object.keys(p.slots)) keys.add(s);
  }
  return keys.size;
};

export function TemplatesPanel({
  doc,
  menu,
  layout,
  variant = null,
  onLayout,
  onAddLayout,
  slot,
  onSlot,
  state,
  onState,
  onChange,
  scope,
  added,
}: {
  doc: StudioDoc;
  menu: EmenuMenu | null;
  layout: TplLayout;
  /** 在看新增的哪一种（2026-12-15；layout 是它的基础版式） */
  variant?: string | null;
  onLayout: (l: TplLayout, variant?: string | null) => void;
  /** 「+ 添加版式」 */
  onAddLayout?: () => void;
  slot: string | null;
  onSlot: (key: string | null) => void;
  /** 在改菜的哪种状态（变体）；选了就不选块 */
  state: StudioDishState | null;
  onState: (s: StudioDishState | null) => void;
  onChange: Change;
  /** 改到哪（8.4.x）：列表里的「改过」「藏起来了」按画布上这一页看到的 */
  scope?: EmenuScope;
  /** 在版式上新增图片、文字、文案（店主 2026-12-19 第 4、5 条，tplNodes.tsx）；顶栏里没有 */
  added?: Omit<Parameters<typeof TplAddPanel>[0], 'doc' | 'scope'>;
}) {
  const changed = changedSlots(doc, layout, variant);
  const customs = customLayouts(doc);
  const grids = gridLayoutsOf(doc);
  const parsedVar = layout === EMENU_HEADER_LAYOUT ? null : parseVariantLayout(layout);
  const activeCustomId = variant ?? (parsedVar && doc.layouts?.[parsedVar.id]?.base === parsedVar.base ? parsedVar.id : null);
  const curLabel = layout === EMENU_HEADER_LAYOUT ? HEAD_LABEL : variantLabel(doc, layout, variant);
  return (
    <div className="space-y-4" data-testid="studio-templates">
      <p className="text-[12px] leading-relaxed text-ink-3">
        菜单页的 11
        种版式与自定义的：每一种里面照片、菜名价格、小标题放在哪、多大。默认只改画布上这一页，也可以改整种版式或把这一页「应用到同版式的所有页」；哪一页用哪种版式在后台「电子菜单」里排。「+
        添加版式」能新建几道菜、每道几张图自己定的一种。
      </p>
      {added && scope && layout !== EMENU_HEADER_LAYOUT && <TplAddPanel doc={doc} scope={scope} {...added} />}
      <div>
        <PanelTitle>顶栏</PanelTitle>
        <button
          type="button"
          className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px]', layout === EMENU_HEADER_LAYOUT ? 'bg-pine-tint text-pine' : 'text-ink-2 hover:bg-paper-2')}
          onClick={() => {
            onLayout(EMENU_HEADER_LAYOUT);
            onSlot(null);
          }}
          data-testid="studio-layout-header"
        >
          <span className="min-w-0 flex-1 truncate">顶栏（字标、分类、右上角四样）</span>
          {changedSlots(doc, EMENU_HEADER_LAYOUT) > 0 && <span className="shrink-0 rounded bg-yuzu-soft px-1 text-[12px] text-yuzu-deep">改过 {changedSlots(doc, EMENU_HEADER_LAYOUT)} 块</span>}
        </button>
      </div>
      <div>
        <PanelTitle
          aside={
            onAddLayout && (
              <button type="button" className="flex items-center gap-1 text-[12px] text-pine hover:underline" onClick={onAddLayout} data-testid="studio-layout-add">
                <Plus className="size-3" /> 添加版式
              </button>
            )
          }
        >
          版式
        </PanelTitle>
        <div className="space-y-0.5">
          {EMENU_LAYOUTS.map((l) => {
            const n = changedSlots(doc, l);
            const used = pagesOfVariant(doc, menu, l, null).length;
            return (
              <button
                key={l}
                type="button"
                className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px]', l === layout && !variant ? 'bg-pine-tint text-pine' : 'text-ink-2 hover:bg-paper-2')}
                onClick={() => {
                  onLayout(l);
                  onSlot(null);
                }}
                data-testid={`studio-layout-${l}`}
              >
                <span className="min-w-0 flex-1 truncate">{emenuLayoutInfo(l).label}</span>
                {n > 0 && <span className="shrink-0 rounded bg-yuzu-soft px-1 text-[12px] text-yuzu-deep">改过 {n} 块</span>}
                <span className={cn('shrink-0 text-[12px]', used ? 'text-ink-3' : 'text-ink-3/50')} title="菜单里用这种版式的页数">
                  {used} 页
                </span>
              </button>
            );
          })}
        </div>
        {(grids.length > 0 || customs.length > 0) && (
          <div className="mt-2 space-y-0.5" data-testid="studio-layout-grids">
            <div className="px-2 text-[12px] text-ink-3">自定义</div>
            {grids.map((g) => {
              const n = changedSlots(doc, g.key);
              const used = pagesOfVariant(doc, menu, g.key, null).length;
              return (
                <button
                  key={g.key}
                  type="button"
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px]',
                    g.key === layout && !variant ? 'bg-pine-tint text-pine' : 'text-ink-2 hover:bg-paper-2',
                  )}
                  onClick={() => {
                    onLayout(g.key);
                    onSlot(null);
                  }}
                  title={gridSpecLabel(g.spec)}
                  data-testid={`studio-layout-grid-${g.key}`}
                >
                  <span className="min-w-0 flex-1 truncate">{g.name}</span>
                  <span className="shrink-0 text-[12px] text-ink-3">{g.spec.dishes} 道</span>
                  {n > 0 && <span className="shrink-0 rounded bg-yuzu-soft px-1 text-[12px] text-yuzu-deep">改过 {n} 块</span>}
                  <span className={cn('shrink-0 text-[12px]', used ? 'text-ink-3' : 'text-ink-3/50')} title="菜单里用这种版式的页数（在后台排页时选）">
                    {used} 页
                  </span>
                </button>
              );
            })}
            {customs.map(([id, c]) => {
              const stdBase = isStdLayout(c.base);
              const key: EmenuLayout = isStdLayout(c.base) ? variantLayoutKey(c.base, id) : (c.base as EmenuLayout);
              const v = stdBase ? null : id;
              const n = changedSlots(doc, key, v);
              const used = pagesOfVariant(doc, menu, key, v).length;
              const active = stdBase ? layout === key && !variant : variant === id;
              const dishes = emenuLayoutInfo(key).slots;
              return (
                <button
                  key={id}
                  type="button"
                  className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px]', active ? 'bg-pine-tint text-pine' : 'text-ink-2 hover:bg-paper-2')}
                  onClick={() => {
                    onLayout(key, v);
                    onSlot(null);
                  }}
                  title={`基于「${layoutName(doc, c.base)}」`}
                  data-testid={`studio-layout-custom-${id}`}
                >
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  <span className="shrink-0 text-[12px] text-ink-3">{dishes} 道</span>
                  {n > 0 && <span className="shrink-0 rounded bg-yuzu-soft px-1 text-[12px] text-yuzu-deep">改过 {n} 块</span>}
                  <span className={cn('shrink-0 text-[12px]', used ? 'text-ink-3' : 'text-ink-3/50')} title="菜单里用这种版式的页数（在后台排页时选）">
                    {used} 页
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {layout !== EMENU_HEADER_LAYOUT && (
          <div className="mt-2">
            <LayoutFileBar doc={doc} menu={menu} layout={layout} variant={variant} onChange={onChange} onLayout={(l) => onLayout(l)} />
          </div>
        )}
      </div>
      <div>
        <PanelTitle
          aside={
            changed > 0 && (
              <button
                type="button"
                className="flex items-center gap-1 text-[12px] text-ink-3 hover:text-clay"
                onClick={() => {
                  if (window.confirm(`「${curLabel}」里改过的 ${changed} 块都恢复成设计稿的样子？（可以撤销）`))
                    onChange((d) => (activeCustomId ? resetCustomLayout(d, activeCustomId) : resetLayoutTemplate(d, layout)));
                }}
                data-testid="studio-layout-reset"
              >
                <RotateCcw className="size-3" /> 整个{layout === EMENU_HEADER_LAYOUT ? '顶栏' : '版式'}恢复默认
              </button>
            )
          }
        >
          {layout === EMENU_HEADER_LAYOUT ? '顶栏里的各块' : '这种版式里的各块'}
        </PanelTitle>
        <p className="mb-1.5 text-[12px] text-ink-3">
          {activeCustomId ? `自定义「${curLabel}」：基于「${layoutLabel(parsedVar?.base ?? layout, doc)}」调整，改它不影响原版式，在后台「电子菜单」排页时可选。` : ''}
          {layoutHint(layout)}
        </p>
        <div className="space-y-0.5">
          {emenuTemplate(layout)!.slots.map((def) => {
            const o = effectiveOverride(doc, scope ?? { layout }, def.key);
            return (
              <button
                key={def.key}
                type="button"
                className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12.5px]', slot === def.key ? 'bg-[#2f7cf6]/10 text-[#2f7cf6]' : 'text-ink-2 hover:bg-paper-2')}
                onClick={() => {
                  onState(null);
                  onSlot(def.key);
                }}
                data-testid={`studio-slot-item-${def.key}`}
              >
                <span className="w-9 shrink-0 text-[12px] text-ink-3">{KIND_LABELS[def.kind]}</span>
                <span className={cn('min-w-0 flex-1 truncate', o?.hidden && 'line-through opacity-60')}>{def.label}</span>
                {o?.hidden && <span className="shrink-0 text-[12px] text-ink-3">藏起来了</span>}
                {o && !o.hidden && <span className="size-1.5 shrink-0 rounded-full bg-yuzu" title="改过" />}
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <PanelTitle>菜的几种样子（变体）</PanelTitle>
        <p className="mb-1.5 text-[12px] text-ink-3">卖完了、不在出餐时间、下架了的菜在菜单页上怎么显示（所有版式通用）。选一种，画布上这一页的菜都变成这个样子。</p>
        <div className="space-y-0.5">
          {DISH_STATES.map((k) => (
            <button
              key={k}
              type="button"
              className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12.5px]', state === k ? 'bg-[#2f7cf6]/10 text-[#2f7cf6]' : 'text-ink-2 hover:bg-paper-2')}
              onClick={() => {
                onSlot(null);
                onState(state === k ? null : k);
              }}
              data-testid={`studio-state-${k}`}
            >
              <span className="min-w-0 flex-1 truncate">{DISH_STATE_LABELS[k]}</span>
              {doc.dishStates?.[k] && <span className="size-1.5 shrink-0 rounded-full bg-yuzu" title="改过" />}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

const STYLE_LABELS: Record<NonNullable<StudioDishStateStyle['style']>, string> = { center: '居中写字', badge: '角上小标签', dim: '只压暗' };
const seg = (on: boolean) => cn('h-7 flex-1 rounded border text-[12px]', on ? 'border-pine bg-pine-tint text-pine' : 'border-line text-ink-2');

/** 菜的一种状态（变体）的样子：照片上怎么写、压暗的颜色与深浅、字的颜色、没有图时文字变浅到多少、照片变灰 */
export function DishStatePanel({ doc, state, onChange }: { doc: StudioDoc; state: StudioDishState; onChange: Change }) {
  const st = dishStateStyle(doc.dishStates, state);
  const changed = !!doc.dishStates?.[state];
  const set = (patch: StudioDishStateStyle, field: string) => onChange((d) => setDishState(d, state, patch), `state.${state}.${field}`);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <div className="space-y-4" data-testid="studio-state-panel">
      <div>
        <PanelTitle>{DISH_STATE_LABELS[state]}</PanelTitle>
        <p className="text-[12px] leading-relaxed text-ink-3">
          {state === 'sold_out' ? '厨房沽清、今天卖完了的菜。' : state === 'closed' ? '现在不在 SKU 表的出餐时间的菜，平板上灰显、写几点开卖。' : '后台下架了、还排在页上的菜。'}
          所有版式通用；客人点不了，点了会说明原因。
        </p>
      </div>
      <div className="space-y-2">
        <PanelTitle>照片上</PanelTitle>
        <div className="flex gap-1">
          {(['center', 'badge', 'dim'] as const).map((k) => (
            <button key={k} type="button" className={seg(st.style === k)} onClick={() => set({ style: k }, 'style')} data-testid={`studio-state-style-${k}`}>
              {STYLE_LABELS[k]}
            </button>
          ))}
        </div>
        <Row label="压暗颜色">
          <ColorField value={st.shade} onChange={(v) => v && set({ shade: v }, 'shade')} surface={EMENU_SURFACE} doc={doc} testId="studio-state-shade" />
        </Row>
        <Row label="压暗多少">
          <input
            type="range"
            min={0}
            max={0.9}
            step={0.05}
            value={st.shadeOpacity}
            onChange={(e) => set({ shadeOpacity: Number(e.target.value) }, 'shadeOpacity')}
            className="min-w-0 flex-1 accent-[var(--color-pine)]"
            data-testid="studio-state-shade-opacity"
          />
          <span className="w-10 text-right text-[12px] tabular-nums text-ink-3">{pct(st.shadeOpacity)}</span>
        </Row>
        {st.style !== 'dim' && (
          <Row label="字的颜色">
            <ColorField value={st.textColor} onChange={(v) => v && set({ textColor: v }, 'textColor')} surface={EMENU_SURFACE} doc={doc} testId="studio-state-text" />
          </Row>
        )}
        <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <input type="checkbox" checked={st.grayscale} onChange={(e) => set({ grayscale: e.target.checked }, 'grayscale')} data-testid="studio-state-gray" />
          照片变成黑白
        </label>
      </div>
      <div className="space-y-2">
        <PanelTitle>没有图的菜</PanelTitle>
        <Row label="文字浅到">
          <input
            type="range"
            min={0.2}
            max={1}
            step={0.05}
            value={st.textOpacity}
            onChange={(e) => set({ textOpacity: Number(e.target.value) }, 'textOpacity')}
            className="min-w-0 flex-1 accent-[var(--color-pine)]"
            data-testid="studio-state-text-opacity"
          />
          <span className="w-10 text-right text-[12px] tabular-nums text-ink-3">{pct(st.textOpacity)}</span>
        </Row>
        <p className="text-[12px] leading-relaxed text-ink-3">文字陈列、没配图的菜：菜名价格那一块变浅，价格旁写原因。</p>
      </div>
      <Button size="sm" variant="secondary" disabled={!changed} onClick={() => onChange((d) => setDishState(d, state, { ...DISH_STATE_DEFAULT }))} data-testid="studio-state-reset">
        <RotateCcw className="size-3.5" /> 恢复设计稿的样子
      </Button>
    </div>
  );
}

/** 顶栏的「间距」（8.1.6，QZ9）：从左到右每两块之间、两头到屏幕边各多远；改一个数只动那一条（分类那一块收放） */
function HeaderGapsPanel({ boxes, big, onChange }: { boxes: ReadonlyMap<string, Box>; big: boolean; onChange: Change }) {
  const [error, setError] = useState<string | null>(null);
  const mode = big ? 'big' : 'design';
  const gaps = headerGaps(boxes);
  const name = (k: string) => EMENU_HEADER_TEMPLATE.slots.find((x) => x.key === k)?.label ?? k;
  const label = (g: (typeof gaps)[number]) => (g.left === null ? '左页边' : g.right === null ? '右页边' : `${name(g.left)} ↔ ${name(g.right)}`);
  const apply = (index: number, value: number) => {
    const edit = editHeaderGap(boxes, index, value);
    if (!edit) {
      setError(`分类那一块会窄过 ${CATS_MIN_W}（放不下分类页签），这条间距改不了这么多`);
      return;
    }
    setError(null);
    if (!edit.moves.length && !edit.cats) return;
    onChange((d) => {
      let next = d;
      for (const mv of edit.moves) {
        const def = EMENU_HEADER_TEMPLATE.slots.find((x) => x.key === mv.key);
        if (!def) continue;
        const p = slotSpot(resolveSlot(def, next.templates?.[EMENU_HEADER_LAYOUT]?.[mv.key]), mode);
        next = setSlotSpot(next, EMENU_HEADER_LAYOUT, mv.key, mode, { x: roundSpot(p.x + mv.dx) });
      }
      // 分类那一块按画布上量到的范围收放（后台关了中英切换时没改过的分类排得宽一些，以看到的为准）
      const c = boxes.get('cats');
      if (edit.cats && c) next = setSlotSpot(next, EMENU_HEADER_LAYOUT, 'cats', mode, { x: roundSpot(c.x + edit.cats.dx), w: roundSpot(c.w + edit.cats.dw) });
      return next;
    });
  };
  return (
    <div className="space-y-1.5" data-testid="studio-head-gaps">
      <PanelTitle>间距（「{big ? '放大' : '原样'}」一档）</PanelTitle>
      <p className="text-[12px] leading-relaxed text-ink-3">从左到右每两块之间、两头到屏幕边各多远（设计稿像素）。改哪一个只动那一条：分类那一块跟着收放，别的间距不变。</p>
      {gaps.map((g) => (
        <label key={g.index} className="flex items-center gap-2 text-[12.5px]">
          <span className="min-w-0 flex-1 truncate text-ink-3">{label(g)}</span>
          <span className="w-20 shrink-0">
            <NumberInput value={round1(g.value)} min={0} max={600} onChange={(v) => apply(g.index, round1(v))} testId={`studio-head-gap-${g.index}`} />
          </span>
        </label>
      ))}
      {error && (
        <p className="text-[12px] text-clay" data-testid="studio-head-gap-error">
          {error}
        </p>
      )}
    </div>
  );
}

export function SlotPanel({
  doc,
  tpl,
  big,
  onToggleBig,
  onChange,
}: {
  doc: StudioDoc;
  /** 卡片模板的状态（版式、选中的块与元素、改到哪、两档联动、量到的框；8.4.x） */
  tpl: TplEditor;
  big: boolean;
  onToggleBig: () => void;
  onChange: Change;
}) {
  const layout = tpl.layout;
  const mode = big ? 'big' : 'design';
  const modeName = big ? '放大' : '原样';
  const isHead = layout === EMENU_HEADER_LAYOUT;
  const curLabel = isHead ? HEAD_LABEL : variantLabel(doc, layout, tpl.variant);
  const def = tpl.slot ? emenuTemplate(layout)!.slots.find((s) => s.key === tpl.slot) : undefined;
  const scopeBar = <ScopeBar tpl={tpl} doc={doc} onChange={onChange} />;
  const gapsPanel = isHead && tpl.boxes && tpl.boxes.size > 1 ? <HeaderGapsPanel boxes={tpl.boxes} big={big} onChange={onChange} /> : null;
  const modeBar = (
    <div className="rounded-md border border-line bg-paper-2/60 px-2.5 py-2 text-[12px] text-ink-2">
      在改<b className="mx-0.5 text-ink">「{modeName}」</b>一档的位置
      <button type="button" className="ml-2 text-pine underline" onClick={onToggleBig} data-testid="studio-slot-mode">
        改{big ? '原样' : '放大'}一档
      </button>
      <div className="mt-0.5 text-[12px] text-ink-3">{tpl.sync ? '两档联动开着：另一档按比例跟着。' : big ? '放大一档没改的项跟着原样一档。' : '只改原样一档：放大一档照原来的不动。'}</div>
    </div>
  );
  if (def && tpl.extra.length) {
    return (
      <div className="space-y-4" data-testid="studio-slot-panel">
        {scopeBar}
        <AlignPanel tpl={tpl} doc={doc} big={big} onChange={onChange} />
      </div>
    );
  }
  if (def && tpl.part) {
    return (
      <div className="space-y-4">
        {scopeBar}
        <AlignHint />
        <PartPanel tpl={tpl} doc={doc} def={def} big={big} modeBar={modeBar} onChange={onChange} />
      </div>
    );
  }
  if (!def) {
    return (
      <div className="space-y-3 text-[12.5px] leading-relaxed text-ink-2" data-testid="studio-slot-panel-empty">
        <PanelTitle>{curLabel}</PanelTitle>
        {scopeBar}
        <p>
          {isHead
            ? '点画布上的一块（字标、分类、中英切换、搜索、订单、手牌）选中：拖着挪位置，拉角等比改大小（分类那一块拉左右两边改宽）；拖着、选中时它与左右两块的间距实时标出来。方向键微调，Shift + 方向键挪 10。'
            : '点画布上的一块（照片、菜名价格、小标题……）选中：拖着挪位置，拉边角改大小；选中以后再点里面的菜名、价格、加号……单独改。方向键微调，Shift + 方向键挪 10；按住 Ctrl（Mac 是 ⌘）点加选别的菜的元素或几块，按先选中的那个对齐、等距。'}
        </p>
        <p className="text-ink-3">
          两档各有一套位置：现在改的是 <b className="text-ink">「{modeName}」</b>一档（顶栏的「原样 / 放大」切换）。平板用哪一档在后台「电子菜单 → 设置 → 字与按钮的大小」里定。
        </p>
        {gapsPanel}
        {isHead && <HeaderQuick tpl={tpl} big={big} onChange={onChange} />}
      </div>
    );
  }
  const o = ownOverride(doc, tpl, def.key);
  const s = resolveSlot(def, effectiveOverride(doc, tpl.scope, def.key));
  const p = slotSpot(s, mode);
  const can = slotResizable(def);
  const canH = can.h || (def.kind === 'text' && s.fixedH);
  const ratio = slotRatio(def);
  const base = slotSpot(resolveSlot(def, undefined), mode);
  const coalesce = `slot.${layout}.${tpl.scope.page ?? tpl.scope.variant ?? ''}.${def.key}.${mode}`;
  const set = (next: Parameters<typeof setSlotSpot>[4], field: string) => onChange((d) => editSlot(d, tpl.scope, def.key, (x) => syncedSpotEdit(def, x, mode, next, tpl.sync)), `${coalesce}.${field}`);
  const onPage = !!tpl.scope.page && !isHead;
  const kindHint: Partial<Record<EmenuSlotKind, string>> = {
    text: '菜名、英文名、介绍、价格与加号是一整块：可以挪、改宽，高跟着内容走（也可以固定高）；里面每一项也能单独改。',
    intro: '介绍是一整块：可以挪、改宽，高跟着内容走（最多几行照设计稿）；字的样子在「里面的元素」里改。',
    title: '竖排的小标题（后台排页时填的）：可以挪、整块等比改大小（拉四角，或输大小的百分比）；中文、英文的字样子在「里面的元素」里改。',
    coverTitle: '分类大标题（分类的名字）：可以挪、整块等比改大小（中英文两行一起）；两行的字样子在「里面的元素」里改。',
    row: '文字陈列的一行（名称、英文名、属性、价格）：可以挪、整块等比改大小（拉四角，或输大小的百分比）；里面每一项也能单独改。',
    photo: '照片位：可以挪、改宽高（图按比例铺满、多出来的裁掉），可以定裁切焦点、放大、藏起来。',
    logo: '汤崎横排字标：可以挪、等比改大小——拉四角或上下边，或输宽、高（另一边按比例跟着，字形不变形）。',
    cats: '分类页签排开的范围：可以挪、改宽。分类多时页签在这个范围里排开，放不下时整排缩小一点。',
    icon: '可以挪、等比改大小（点按的范围跟着变）。也能删（藏起来）：藏了客人在平板上就点不到它。',
    tag: '手牌色块：可以挪、等比改大小。原样一档左边贴住、字长了往右长；放大一档右边贴住、往左长。',
  };
  return (
    <div className="space-y-4" data-testid="studio-slot-panel">
      <div>
        <PanelTitle>
          {def.label}
          {s.locked && <Lock className="ml-1 inline size-3.5 text-ink-3" />}
        </PanelTitle>
        <p className="text-[12px] leading-relaxed text-ink-3">
          {curLabel} · {kindHint[def.kind]}
        </p>
      </div>
      {scopeBar}
      <AlignHint />
      {modeBar}
      <div className="space-y-2">
        <PanelTitle>位置与大小</PanelTitle>
        <div className="grid grid-cols-2 gap-2">
          <Row label="X" narrow>
            <NumberInput value={p.x} onChange={(v) => set({ x: round1(v) }, 'x')} testId="studio-slot-x" />
          </Row>
          {p.bottom !== undefined ? (
            <Row label="下沿" narrow>
              <NumberInput value={p.bottom} onChange={(v) => set({ bottom: round1(v) }, 'bottom')} testId="studio-slot-bottom" />
            </Row>
          ) : (
            <Row label="Y" narrow>
              <NumberInput value={p.y} onChange={(v) => set({ y: round1(v) }, 'y')} testId="studio-slot-y" />
            </Row>
          )}
          {ratio !== null && def.kind === 'logo' && (
            <>
              {/* 字标的宽、高（《工作台需求汇总 1.3》需求 2）：改一个另一个按比例跟着，字形不变形 */}
              <Row label="宽" narrow>
                <NumberInput value={p.w} onChange={(v) => set(roundSize(ratioSize('w', v, base.h, ratio)), 'size')} testId="studio-slot-w" />
              </Row>
              <Row label="高" narrow>
                <NumberInput value={p.h} onChange={(v) => set(roundSize(ratioSize('h', v, base.h, ratio)), 'size')} testId="studio-slot-h" />
              </Row>
            </>
          )}
          {ratio !== null ? (
            <Row label="大小" narrow>
              <NumberInput
                value={Math.round((p.h / base.h) * 100)}
                min={50}
                max={250}
                onChange={(v) => {
                  const h = (base.h * v) / 100;
                  // 菜单页整块等比缩放的块：宽从高按登记的比例算、夹在一半到两倍半（与画布上拉角同一个算法）
                  set(slotScalable(def) ? scalableSize(def, mode, h) : { w: round1(h * ratio), h: round1(h) }, 'size');
                }}
                testId="studio-slot-scale"
              />
              <span className="shrink-0 text-[12px] text-ink-3">%</span>
            </Row>
          ) : (
            <>
              {can.w && (
                <Row label="宽" narrow>
                  <NumberInput value={p.w} min={def.kind === 'photo' ? 24 : def.kind === 'cats' ? CATS_MIN_W : 80} max={1024} onChange={(v) => set({ w: round1(v) }, 'w')} testId="studio-slot-w" />
                </Row>
              )}
              {canH && (
                <Row label="高" narrow>
                  <NumberInput value={p.h} min={24} max={768} onChange={(v) => set({ h: round1(v) }, 'h')} testId="studio-slot-h" />
                </Row>
              )}
            </>
          )}
        </div>
        {p.bottom !== undefined && <p className="text-[12px] leading-relaxed text-ink-3">这一块在放大一档里下沿贴线、往上长（介绍长了往上多出来，不压到下面的图）；挪的是下沿。</p>}
      </div>
      {/* 每一块都能藏（删除）：店主 2026-12-12《品牌部工作台优化需求》第 2 条，一道菜的文字整块、顶栏的几块也一样 */}
      <div className="space-y-2">
        <PanelTitle>样子</PanelTitle>
        <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <input type="checkbox" checked={s.hidden} onChange={(e) => onChange((d) => editSlot(d, tpl.scope, def.key, (x) => ({ ...x, hidden: e.target.checked })))} data-testid="studio-slot-hidden" />
          藏起来（{isHead ? '每一页的顶栏都' : onPage ? '只这一页' : '用这种版式的每一页'}不显示，两档一起；相当于删除，可以恢复）
        </label>
        {/* 8.1.8（品牌部，PENDING_DECISIONS.md PB3）：照片一律直角、大小不变，不再给改圆角 */}
        {def.kind === 'photo' && (
          <p className="text-[12px] leading-snug text-ink-3" data-testid="studio-slot-square">
            照片一律直角（品牌规定）：四个角都是直角，大小照上面的宽、高。
          </p>
        )}
      </div>
      <SlotExtras tpl={tpl} doc={doc} def={def} big={big} onChange={onChange} />
      {gapsPanel}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={!o?.[mode]}
          onClick={() =>
            onChange((d) =>
              onPage
                ? editSlot(d, tpl.scope, def.key, (x) => {
                    // 这一页的这一档回到版式的样子
                    const t = d.templates?.[layout]?.[def.key];
                    const n = { ...x };
                    if (t?.[mode]) n[mode] = t[mode];
                    else delete n[mode];
                    return n;
                  })
                : resetSlot(d, layout, def.key, mode),
            )
          }
          data-testid="studio-slot-reset-mode"
        >
          <RotateCcw className="size-3.5" /> 「{modeName}」一档恢复默认
        </Button>
        <Button size="sm" variant="ghost" disabled={!o} onClick={() => onChange((d) => resetSlotIn(d, tpl.scope, def.key))} data-testid="studio-slot-reset">
          这一块全部恢复默认{onPage ? '（回到版式的样子）' : ''}
        </Button>
      </div>
    </div>
  );
}
