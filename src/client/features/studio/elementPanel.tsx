// UI 工作台卡片模板右边的属性栏（8.4.x，《工作台元素自由编辑需求》需求二、四、五、六、七，docs/STUDIO_FREE_EDIT.md）：
//   · 改到哪：只改这一页（默认）/ 整种版式；这一页单独改过的「应用到同版式的所有页」（先列出会改到哪几页）、这一页恢复默认；
//   · 两档联动（默认开）：改一档时另一档按比例跟着；
//   · 元素（菜名、英文名、介绍、货币符号、价格、单位、加号……）：X / Y、宽、高（跟随内容 / 固定高）、字号、行高、字重、字距、
//     对齐、颜色，藏起来、锁定、恢复默认；
//   · 一块：里面的元素、层级（上移 / 下移 / 置顶 / 置底）、锁定、文字块固定高、照片的裁切焦点与放大、复制 / 删除说明；
//   · 选了几块（Shift 点）：左对齐 / 右对齐 / 上下居中 / 横向等距 / 竖向等距（两档各按各的框算，两档都等距）；
//   · 顶栏：右上角几样一键等距、都放在顶栏中线上，分类页签的间距。

import { useEffect, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsDown, ChevronsUp, Lock, RotateCcw } from 'lucide-react';
import type { EmenuLayout } from '@shared/emenu';
import {
  layoutName,
  editSlot,
  effectiveOverride,
  EMENU_HEADER_LAYOUT,
  EMENU_PGAP,
  EMENU_SURFACE,
  findPartDef,
  layerOrder,
  layerOverride,
  moveSlotLayer,
  pageKeyOf,
  pageSlots,
  pageVariant,
  partDefs,
  partEdit,
  partMove,
  partOf,
  pgapEdit,
  resetPage,
  resetPart,
  resolveSlot,
  setPartFlags,
  slotHasPgap,
  slotSpot,
  syncedGapEdit,
  syncedSpotEdit,
  applyPageToLayout,
  autoHeight,
  autoPartHeight,
  type EmenuSlotDef,
  type ResolvedSlot,
  type StudioDoc,
  type StudioPartPatch,
} from '@shared/studio';
import { cn } from '../../lib/utils';
import { Button, Select } from '../../components/ui';
import { ColorField, NumberInput, PanelTitle, Row } from './panels';
import { round1 } from './model';
import { alignDoc } from './pickAlign';
import type { TplEditor } from './tplEditor';
import { CanvasImageFocus } from './focusField';

type Change = (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;
const seg = (on: boolean) => cn('h-7 flex-1 rounded border text-[12px]', on ? 'border-pine bg-pine-tint text-pine' : 'border-line text-ink-2');
/** 放大一档里文字块整块放大的倍数（= 平板 stage.tsx 的 BIG.dish），量到的高换算回块里面的像素 */
const BIG_DISH = 1.4;

/** 这一层（这一页、或整种版式、或新增的一种）自己写了的改动 */
export function ownOverride(doc: StudioDoc, tpl: Pick<TplEditor, 'scope'>, key: string) {
  const { layout, page } = tpl.scope;
  return page && layout !== EMENU_HEADER_LAYOUT ? pageSlots(doc.pages, page, layout)?.[key] : layerOverride(doc, tpl.scope, key);
}

/** 这一页用的版式（2026-12-15，docs/EMENU_STUDIO_1215.md 第 5 节）：基础版式或在它上面新增的各种，换了这一页单独改的去掉 */
function PageLayoutSelect({ tpl, doc, ownN }: { tpl: TplEditor; doc: StudioDoc; ownN: number }) {
  const layout = tpl.layout as EmenuLayout;
  const options = Object.entries(doc.layouts ?? {})
    .filter(([, l]) => l.base === layout)
    .sort(([, a], [, b]) => a.name.localeCompare(b.name, 'zh'));
  const cur = tpl.pageKey ? pageVariant(doc, tpl.pageKey, layout) : null;
  if (!options.length || !tpl.pageKey) return null;
  return (
    <label className="flex items-center gap-2">
      <span className="shrink-0">这一页用的版式</span>
      <Select
        fullWidth={false}
        className="h-7 min-w-0 flex-1 text-[12px]"
        value={cur ?? ''}
        onChange={(e) => {
          const v = e.target.value || null;
          if (ownN && !window.confirm(`换了以后这一页单独改的 ${ownN} 块去掉（是照原来那一种改的），可以撤销。换吗？`)) return;
          tpl.movePage(v);
        }}
        title="11 种版式在后台「电子菜单」排页时选；在它上面新增的各种在这里换"
        data-testid="studio-page-variant"
      >
        <option value="">{layoutName(doc, layout)}（原来的）</option>
        {options.map(([id, l]) => (
          <option key={id} value={id}>
            {l.name}
          </option>
        ))}
      </Select>
    </label>
  );
}

// ───────────────────────── 改到哪、两档联动 ─────────────────────────

export function ScopeBar({ tpl, doc, onChange }: { tpl: TplEditor; doc: StudioDoc; onChange: Change }) {
  const [asking, setAsking] = useState(false);
  const isHead = tpl.layout === EMENU_HEADER_LAYOUT;
  const own = tpl.pageKey ? pageSlots(doc.pages, tpl.pageKey, tpl.layout) : undefined;
  const ownN = own ? Object.keys(own).length : 0;
  const at = tpl.pages[tpl.pageNo];
  const name = at ? `${at.category.name} 第 ${at.pageNo + 1} 页` : '';
  const changedKeys = new Set(
    Object.entries(doc.pages ?? {})
      .filter(([k, p]) => p.layout === tpl.layout && Object.keys(p.slots).length > 0 && pageVariant(doc, k, tpl.layout) === tpl.variant)
      .map(([k]) => k),
  );
  const label = tpl.variant ? (doc.layouts?.[tpl.variant]?.name ?? '') : isHead ? '' : layoutName(doc, tpl.layout);
  useEffect(() => setAsking(false), [tpl.pageKey, tpl.layout]);
  return (
    <div className="space-y-2 rounded-md border border-line bg-paper-2/60 px-2.5 py-2 text-[12px] text-ink-2" data-testid="studio-scope">
      {isHead ? (
        <p>顶栏每一页都一样：改了所有页一起变。</p>
      ) : tpl.pageKey ? (
        <>
          <div className="flex gap-1">
            <button type="button" className={seg(!tpl.whole)} onClick={() => tpl.setWhole(false)} data-testid="studio-scope-page">
              只改这一页
            </button>
            <button type="button" className={seg(tpl.whole)} onClick={() => tpl.setWhole(true)} data-testid="studio-scope-layout">
              整种版式
            </button>
          </div>
          <p className="leading-snug text-ink-3">
            {tpl.whole ? `改的是「${label}」这种版式：没单独改过的页都跟着变；画布上是版式的样子。` : `改的只是「${name}」，同版式的别的页不受影响。${ownN ? `这一页单独改过 ${ownN} 块。` : ''}`}
          </p>
          {!tpl.whole && <PageLayoutSelect tpl={tpl} doc={doc} ownN={ownN} />}
          {!tpl.whole && ownN > 0 && (
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="secondary" onClick={() => setAsking((v) => !v)} data-testid="studio-apply-all">
                应用到同版式的所有页
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onChange((d) => resetPage(d, tpl.pageKey!))} data-testid="studio-page-reset">
                <RotateCcw className="size-3.5" /> 这一页恢复默认
              </Button>
            </div>
          )}
          {asking && !tpl.whole && ownN > 0 && (
            <div className="space-y-1.5 rounded border border-yuzu/50 bg-yuzu-soft px-2 py-1.5 text-yuzu-deep" data-testid="studio-apply-list">
              <p>这一页的样子写进版式，用这种版式的 {tpl.pages.length} 页都变成这样：</p>
              <ul className="max-h-36 list-disc overflow-y-auto pl-4">
                {tpl.pages.map((p) => {
                  const k = pageKeyOf(p.category.id, p.pageNo);
                  return (
                    <li key={k} data-page={k}>
                      {p.category.name} 第 {p.pageNo + 1} 页{k === tpl.pageKey ? '（这一页）' : changedKeys.has(k) ? '（单独改过的也改成这样）' : ''}
                    </li>
                  );
                })}
              </ul>
              <div className="flex gap-1.5">
                <Button
                  size="sm"
                  onClick={() => {
                    onChange((d) => applyPageToLayout(d, tpl.pageKey!));
                    setAsking(false);
                  }}
                  data-testid="studio-apply-confirm"
                >
                  应用到这 {tpl.pages.length} 页
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
                  先不
                </Button>
              </div>
            </div>
          )}
        </>
      ) : (
        <p className="leading-snug">在看示例菜：改的是整种版式（用这种版式的每一页）。只改某一页的话，在上面的页码里选那一页。</p>
      )}
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-0.5" checked={tpl.sync} onChange={(e) => tpl.setSync(e.target.checked)} data-testid="studio-sync" />
        <span>两档联动：改「原样」「放大」中的一档，另一档按比例跟着（位置挪多少跟着挪多少，大小按两档的比例）</span>
      </label>
    </div>
  );
}

// ───────────────────────── 顶栏一键排齐 ─────────────────────────

// 几块对齐、等距与按住 Ctrl 多选按参考对齐（2026-12-11）在 alignPanel.tsx、pickAlign.ts

/** 顶栏一键（需求一、六）：右上角几样等距、都放在顶栏中线上 */
export function HeaderQuick({ tpl, big, onChange }: { tpl: TplEditor; big: boolean; onChange: Change }) {
  if (!tpl.boxes) return null;
  const mode = big ? 'big' : 'design';
  const pick = (keys: string[]) => new Map(keys.flatMap((k) => (tpl.boxes!.get(k) ? [[k, tpl.boxes!.get(k)!] as const] : [])));
  const right = pick(['lang', 'search', 'order', 'tag']);
  const all = pick(['logo', 'cats', 'lang', 'search', 'order', 'tag']);
  return (
    <div className="space-y-1.5" data-testid="studio-head-quick">
      <PanelTitle>一键排齐</PanelTitle>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="secondary" disabled={right.size < 3} onClick={() => onChange((d) => alignDoc(d, tpl, right, 'hspace', mode, tpl.sync))} data-testid="studio-head-distribute">
          右上角几样等距均分
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => onChange((d) => [...all].reduce((acc, [k, b]) => alignDoc(acc, tpl, new Map([[k, b]]), 'vcenter', mode, tpl.sync), d))}
          data-testid="studio-head-vcenter"
        >
          都放在顶栏中线上
        </Button>
      </div>
      <p className="text-[12px] leading-snug text-ink-3">顶栏每一页都一样；两档联动时另一档也排齐。</p>
    </div>
  );
}

// ───────────────────────── 一块里的元素 ─────────────────────────

const WEIGHTS = [300, 400, 500, 600, 700] as const;
const ALIGNS = [
  ['left', '左'],
  ['center', '中'],
  ['right', '右'],
] as const;

/** 量到的颜色（rgb(…)）写成 #rrggbb */
function cssHex(c: string): string | null {
  const m = c.match(/rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/);
  if (!m) return null;
  return `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * 段间距（店主 2026-12-19《工作台优化需求》第 2、3 条，docs/EMENU_STUDIO_1219.md 第 3、4 节）：文字块里菜名、介绍、价格几段之间，
 * 竖排小标题里中文、英文两列之间。选中整块、选中里面的一个元素时右边都有
 */
function PgapField({ def, s, set }: { def: EmenuSlotDef; s: ResolvedSlot; set: (fn: Parameters<typeof editSlot>[3], coalesce?: string) => void }) {
  if (!slotHasPgap(def)) return null;
  return (
    <div className="space-y-1.5" data-testid="studio-slot-pgap-box">
      <PanelTitle
        aside={
          <button
            type="button"
            className="text-[12px] text-pine underline disabled:text-ink-3 disabled:no-underline"
            disabled={!s.pgap}
            onClick={() => set((o) => pgapEdit(o, 0))}
            data-testid="studio-slot-pgap-reset"
          >
            恢复默认
          </button>
        }
      >
        段间距
      </PanelTitle>
      <div className="flex items-center gap-2">
        <span className="w-20 shrink-0">
          <NumberInput value={s.pgap ?? 0} min={EMENU_PGAP.min} max={EMENU_PGAP.max} onChange={(v) => set((o) => pgapEdit(o, v), 'pgap')} testId="studio-slot-pgap" />
        </span>
        <input
          type="range"
          className="min-w-0 flex-1"
          min={EMENU_PGAP.min}
          max={120}
          step={1}
          value={Math.min(120, s.pgap ?? 0)}
          onChange={(e) => set((o) => pgapEdit(o, Number(e.target.value)), 'pgap')}
          aria-label="段间距"
          data-testid="studio-slot-pgap-range"
        />
      </div>
      <p className="text-[12px] leading-snug text-ink-3">
        {def.kind === 'title'
          ? '竖排的中文、英文两列之间隔多远：0 是设计稿的间距，正数拉开、负数收紧（最少收到两列挨着）。一列里字与字的间距在「里面的元素」里改：中文改行高，英文改字距。'
          : '菜名、介绍、价格几段之间隔多远：0 是设计稿的间距，正数拉开、负数收紧（最少收到挨着）。整块的高跟着变，画布上的框也跟着；两档一起改（放大一档按比例）。'}
      </p>
    </div>
  );
}

export function PartPanel({ tpl, doc, def, big, modeBar, onChange }: { tpl: TplEditor; doc: StudioDoc; def: EmenuSlotDef; big: boolean; modeBar: ReactNode; onChange: Change }) {
  const key = tpl.part!;
  const pd = findPartDef(def, key);
  if (!pd) return null;
  const mode = big ? 'big' : 'design';
  const s = resolveSlot(def, effectiveOverride(doc, tpl.scope, def.key));
  const ov = partOf(s, key, big);
  const info = tpl.parts?.get(key);
  const k = info?.k || 1;
  const coalesce = `part.${tpl.layout}.${tpl.scope.page ?? ''}.${def.key}.${key}.${mode}`;
  const edit = (patch: Parameters<typeof partEdit>[3], pin: StudioPartPatch, field: string) =>
    onChange((d) => editSlot(d, tpl.scope, def.key, (o) => partEdit(o, key, mode, patch, { sync: tpl.sync, pin })), `${coalesce}.${field}`);
  const move = (ddx: number, ddy: number, field: string) =>
    onChange((d) => editSlot(d, tpl.scope, def.key, (o) => partMove(o, key, mode, round1(ddx / k), round1(ddy / k), tpl.sync)), `${coalesce}.${field}`);
  const flags = (f: Parameters<typeof setPartFlags>[2]) => onChange((d) => editSlot(d, tpl.scope, def.key, (o) => setPartFlags(o, key, f)));
  const size = ov?.size ?? info?.size ?? 12;
  const lh = ov?.lh ?? (info ? Math.round((info.lh / info.size) * 100) / 100 : 1.2);
  const weight = (ov?.weight ?? info?.weight ?? 400) as NonNullable<StudioPartPatch['weight']>;
  const ls = ov?.ls ?? (info ? Math.round(info.ls * 100) / 100 : 0);
  const align = ov?.align ?? (info?.align === 'center' || info?.align === 'right' ? info.align : 'left');
  const color = ov?.color ?? (info ? cssHex(info.color) : null);
  const locked = s.locked || !!ov?.locked;
  return (
    <div className="space-y-4" data-testid="studio-part-panel">
      <div>
        <PanelTitle>
          {def.label} · {pd.label}
        </PanelTitle>
        <p className="text-[12px] leading-relaxed text-ink-3">
          {pd.move ? '单独挪、改样子，不推动旁边的元素。' : '字的样子在这里改；位置跟着整块（选中整块挪）。'}
          {big ? '放大一档整块再放大，字号、宽高写的是块里面的像素。' : ''}
        </p>
        <button type="button" className="mt-1 text-[12px] text-pine underline" onClick={() => tpl.setPart(null)} data-testid="studio-part-back">
          回到整块「{def.label}」
        </button>
        <div className="mt-2">
          <PartChips tpl={tpl} s={s} />
        </div>
      </div>
      {modeBar}
      {locked && (
        <p className="flex items-center gap-1 text-[12px] text-ink-3">
          <Lock className="size-3.5" /> 锁定了：画布上拖不动，这里照样能改。
        </p>
      )}
      <div className="space-y-2">
        <PanelTitle>位置与大小</PanelTitle>
        {!info && <p className="text-[12px] text-ink-3">{ov?.hidden ? '藏起来了，画布上没有它。' : '画布上没量到（这一页这道菜没有这一项）。'}</p>}
        {info && (
          <div className="grid grid-cols-2 gap-2">
            {pd.move && (
              <>
                <Row label="X" narrow>
                  <NumberInput value={info.box.x} onChange={(v) => move(v - info.box.x, 0, 'x')} testId="studio-part-x" />
                </Row>
                <Row label="Y" narrow>
                  <NumberInput value={info.box.y} onChange={(v) => move(0, v - info.box.y, 'y')} testId="studio-part-y" />
                </Row>
              </>
            )}
            {(pd.width || !pd.text) && (
              <Row label="宽" narrow>
                <NumberInput
                  value={info.box.w}
                  min={4}
                  max={1024}
                  onChange={(v) =>
                    // 加号这类不是字的元素：宽高一起，存成「大小」（平板按 size 画，核对也只认 size）
                    pd.text ? edit({ w: round1(v / k) }, { w: round1(info.box.w / k) }, 'w') : edit({ size: round1(v / k) }, { size: round1(info.box.w / k) }, 'size')
                  }
                  testId="studio-part-w"
                />
              </Row>
            )}
            {pd.width && ov?.fixedH && (
              <Row label="高" narrow>
                <NumberInput value={(ov.h ?? info.box.h / k) * k} min={4} max={768} onChange={(v) => edit({ h: round1(v / k) }, { h: round1(info.box.h / k) }, 'h')} testId="studio-part-h" />
              </Row>
            )}
          </div>
        )}
        {pd.width && info && (
          <div className="flex gap-1">
            <button type="button" className={seg(!ov?.fixedH)} onClick={() => onChange((d) => editSlot(d, tpl.scope, def.key, (o) => autoPartHeight(o, key)))} data-testid="studio-part-auto-h">
              高跟随内容
            </button>
            <button
              type="button"
              className={seg(!!ov?.fixedH)}
              onClick={() =>
                onChange((d) =>
                  editSlot(d, tpl.scope, def.key, (o) =>
                    setPartFlags(partEdit(o, key, mode, { h: round1(info.box.h / k), w: ov?.w ?? round1(info.box.w / k) }, { sync: tpl.sync }), key, { fixedH: true }),
                  ),
                )
              }
              data-testid="studio-part-fixed-h"
            >
              固定高（多的裁掉）
            </button>
          </div>
        )}
      </div>
      {pd.text && (
        <div className="space-y-2">
          <PanelTitle>字</PanelTitle>
          <div className="grid grid-cols-2 gap-2">
            <Row label="字号" narrow>
              <NumberInput value={size} min={4} max={120} step={0.5} onChange={(v) => edit({ size: v }, { size: info?.size ?? size }, 'size')} testId="studio-part-size" />
            </Row>
            <Row label="行高" narrow>
              <NumberInput value={lh} min={0.5} max={4} step={0.05} digits={2} onChange={(v) => edit({ lh: v }, { lh }, 'lh')} testId="studio-part-lh" />
            </Row>
            <Row label="字重" narrow>
              <Select
                className="h-8 text-[12.5px]"
                value={weight}
                onChange={(e) => edit({ weight: Number(e.target.value) as StudioPartPatch['weight'] }, { weight }, 'weight')}
                data-testid="studio-part-weight"
              >
                {WEIGHTS.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </Select>
            </Row>
            <Row label="字距" narrow>
              <NumberInput value={ls} min={-0.2} max={1} step={0.01} digits={2} onChange={(v) => edit({ ls: v }, { ls }, 'ls')} testId="studio-part-ls" />
            </Row>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-10 shrink-0 text-[12px] text-ink-3">对齐</span>
            {ALIGNS.map(([a, t]) => (
              <button key={a} type="button" className={seg(align === a)} onClick={() => edit({ align: a }, { align }, 'align')} data-testid={`studio-part-align-${a}`}>
                {t}
              </button>
            ))}
          </div>
          <Row label="颜色">
            <ColorField value={color} onChange={(v) => edit({ color: v }, color ? { color } : {}, 'color')} surface={EMENU_SURFACE} doc={doc} testId="studio-part-color" />
          </Row>
          <p className="text-[12px] leading-snug text-ink-3">字号、行高写的是「原样」一档的像素；放大一档整块再放大，两档用同一个数正好按比例。</p>
        </div>
      )}
      <PgapField def={def} s={s} set={(fn, c) => onChange((d) => editSlot(d, tpl.scope, def.key, fn), c)} />
      <div className="space-y-1.5">
        <PanelTitle>开关</PanelTitle>
        {/* 每个元素都能藏（删除）：店主 2026-12-12《品牌部工作台优化需求》第 2 条，菜名、价格、加号也一样 */}
        <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <input type="checkbox" checked={!!ov?.hidden} onChange={(e) => flags({ hidden: e.target.checked })} data-testid="studio-part-hidden" />
          藏起来（两档一起；相当于删除，可以恢复）
        </label>
        {ov?.hidden && (key === 'plus' || key === 'price') && (
          <p className="text-[12px] leading-snug text-clay" data-testid="studio-part-hidden-warn">
            {key === 'plus' ? '加号藏起来了：客人在这里点不到加号（点菜名、图进详情照样能加）。' : '价格藏起来了：客人在这里看不到价。'}
          </p>
        )}
        <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <input type="checkbox" checked={!!ov?.locked} onChange={(e) => flags({ locked: e.target.checked })} data-testid="studio-part-locked" />
          锁定（画布上拖不动）
        </label>
        <p className="text-[12px] text-ink-3">元素跟着菜走，不能复制；要多一道菜在后台换一种版式。</p>
      </div>
      <Button
        size="sm"
        variant="secondary"
        disabled={!ownOverride(doc, tpl, def.key)?.parts?.[key]}
        onClick={() => onChange((d) => editSlot(d, tpl.scope, def.key, (o) => resetPart(o, key)))}
        data-testid="studio-part-reset"
      >
        <RotateCcw className="size-3.5" /> 「{pd.label}」恢复默认
      </Button>
    </div>
  );
}

/** 一块里的几个元素：点一个选中（改过的标黄、藏起来的划掉） */
function PartChips({ tpl, s }: { tpl: TplEditor; s: ReturnType<typeof resolveSlot> }) {
  return (
    <div className="flex flex-wrap gap-1">
      {partDefs(s.def).map((p) => {
        const ov = s.parts?.[p.key];
        return (
          <button
            key={p.key}
            type="button"
            className={cn(
              'h-7 rounded border px-2 text-[12px]',
              tpl.part === p.key ? 'border-pine bg-pine-tint text-pine' : ov ? 'border-yuzu bg-yuzu-soft text-yuzu-deep' : 'border-line text-ink-2 hover:border-pine',
              ov?.hidden && 'line-through opacity-60',
            )}
            onClick={() => tpl.setPart(p.key)}
            data-testid={`studio-part-item-${p.key}`}
          >
            {p.label}
          </button>
        );
      })}
    </div>
  );
}

// ───────────────────────── 一块的其余几项 ─────────────────────────

const LAYER_BUTTONS = [
  ['top', ChevronsUp, '置顶'],
  ['up', ArrowUp, '上移'],
  ['down', ArrowDown, '下移'],
  ['bottom', ChevronsDown, '置底'],
] as const;

export function SlotExtras({ tpl, doc, def, big, onChange }: { tpl: TplEditor; doc: StudioDoc; def: EmenuSlotDef; big: boolean; onChange: Change }) {
  const mode = big ? 'big' : 'design';
  const s = resolveSlot(def, effectiveOverride(doc, tpl.scope, def.key));
  const isHead = tpl.layout === EMENU_HEADER_LAYOUT;
  const parts = partDefs(def);
  const order = layerOrder(doc, tpl.scope);
  const at = order.indexOf(def.key);
  const set = (fn: Parameters<typeof editSlot>[3], coalesce?: string) => onChange((d) => editSlot(d, tpl.scope, def.key, fn), coalesce);
  const measuredH = tpl.boxes?.get(def.key)?.h;
  const gap = s.gap?.[mode];
  return (
    <>
      {parts.length > 0 && (
        <div className="space-y-1.5">
          <PanelTitle>里面的元素</PanelTitle>
          <PartChips tpl={tpl} s={s} />
          <p className="text-[12px] leading-snug text-ink-3">点一项单独改（画布上选中这一块以后也能直接点里面的元素）。</p>
        </div>
      )}
      <PgapField def={def} s={s} set={set} />
      {def.kind === 'cats' && (
        <div className="space-y-1.5">
          <PanelTitle>分类页签的间距（「{big ? '放大' : '原样'}」一档）</PanelTitle>
          <div className="flex items-center gap-2">
            <span className="w-20 shrink-0">
              <NumberInput value={gap ?? 147} min={20} max={400} onChange={(v) => set((o) => syncedGapEdit(def, o, mode, round1(v), tpl.sync), `gap.${mode}`)} testId="studio-cats-gap" />
            </span>
            <button
              type="button"
              className="text-[12px] text-pine underline"
              disabled={gap === undefined}
              onClick={() => set((o) => syncedGapEdit(def, o, mode, null, tpl.sync))}
              data-testid="studio-cats-even"
            >
              等距均分（自动）
            </button>
          </div>
          <p className="text-[12px] leading-snug text-ink-3">分类页签一个隔一个排开、间距都一样；分类多时放不下自动收紧。字号在「里面的元素」里改。</p>
        </div>
      )}
      {def.kind === 'photo' && (
        <div className="space-y-1.5">
          <PanelTitle>裁切</PanelTitle>
          <CanvasImageFocus
            key={`${tpl.layout}.${tpl.pageKey}.${def.key}`}
            selector={`[data-testid="studio-template-canvas"] [data-studio-slot="${def.key}"] img`}
            focus={s.focus}
            zoom={s.zoom}
            onFocus={(f) => set((o) => ({ ...o, focus: f }), 'focus')}
            onZoom={(z) => set((o) => ({ ...o, zoom: z }), 'zoom')}
            onReset={() =>
              set((o) => {
                const n = { ...o };
                delete n.focus;
                delete n.zoom;
                return n;
              })
            }
            testId="studio-slot-focus"
          />
        </div>
      )}
      {!isHead && (
        <div className="space-y-1.5">
          <PanelTitle
            aside={
              <span className="text-[12px] text-ink-3">
                第 {at + 1} 层 / 共 {order.length} 层
              </span>
            }
          >
            层级
          </PanelTitle>
          <div className="flex gap-1">
            {LAYER_BUTTONS.map(([dir, Icon, label]) => (
              <button
                key={dir}
                type="button"
                className="flex h-7 flex-1 items-center justify-center gap-1 rounded border border-line text-[12px] text-ink-2 hover:border-pine disabled:opacity-40"
                disabled={dir === 'top' || dir === 'up' ? at === order.length - 1 : at === 0}
                onClick={() => onChange((d) => moveSlotLayer(d, tpl.scope, def.key, dir))}
                data-testid={`studio-layer-${dir}`}
              >
                <Icon className="size-3.5" />
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="space-y-1.5">
        <PanelTitle>开关</PanelTitle>
        <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <input type="checkbox" checked={s.locked} onChange={(e) => set((o) => ({ ...o, locked: e.target.checked }))} data-testid="studio-slot-locked" />
          锁定（画布上拖不动、拉不动，这里照样能改）
        </label>
        {def.kind === 'text' && (
          <div className="flex gap-1">
            <button type="button" className={seg(!s.fixedH)} onClick={() => set(autoHeight)} data-testid="studio-slot-auto-h">
              高跟随内容
            </button>
            <button
              type="button"
              className={seg(s.fixedH)}
              onClick={() =>
                set((o) => {
                  const h = measuredH ? round1(measuredH / (big ? BIG_DISH : 1)) : slotSpot(s, mode).h;
                  return { ...syncedSpotEdit(def, o, mode, { h }, tpl.sync), fixedH: true };
                })
              }
              data-testid="studio-slot-fixed-h"
            >
              固定高（多的裁掉）
            </button>
          </div>
        )}
        <p className="text-[12px] leading-snug text-ink-3">复制：版式里的块与菜一一对应，不能复制（要多一道菜在后台换一种版式）。删除：用上面的「藏起来」或最上面的「删除」（可以恢复）。</p>
      </div>
    </>
  );
}
