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
import { EMENU_LAYOUT_INFO, type EmenuLayout } from '@shared/emenu';
import {
  editSlot,
  effectiveOverride,
  EMENU_ALL_TEMPLATES,
  EMENU_HEADER_LAYOUT,
  EMENU_SURFACE,
  findPartDef,
  layerOrder,
  moveSlotLayer,
  pageKeyOf,
  pageSlots,
  partDefs,
  partEdit,
  partMove,
  partOf,
  resetPage,
  resetPart,
  resolveSlot,
  setPartFlags,
  slotSpot,
  syncedGapEdit,
  syncedSpotEdit,
  applyPageToLayout,
  autoHeight,
  autoPartHeight,
  type EmenuSlotDef,
  type StudioDoc,
  type StudioPartPatch,
} from '@shared/studio';
import { cn } from '../../lib/utils';
import { Button } from '../../components/ui';
import { ColorField, NumberInput, PanelTitle, Row } from './panels';
import { round1, type Box } from './model';
import { alignMid, alignPlan, type AlignHow } from './snapping';
import { moveSlotBy, type TplEditor } from './tplEditor';
import { CanvasImageFocus } from './focusField';

type Change = (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;
const seg = (on: boolean) => cn('h-7 flex-1 rounded border text-[12px]', on ? 'border-pine bg-pine-tint text-pine' : 'border-line text-ink-2');
/** 放大一档里文字块整块放大的倍数（= 平板 stage.tsx 的 BIG.dish），量到的高换算回块里面的像素 */
const BIG_DISH = 1.4;

/** 这一层（这一页、或整种版式）自己写了的改动 */
export function ownOverride(doc: StudioDoc, tpl: Pick<TplEditor, 'scope'>, key: string) {
  const { layout, page } = tpl.scope;
  return page && layout !== EMENU_HEADER_LAYOUT ? pageSlots(doc.pages, page, layout)?.[key] : doc.templates?.[layout]?.[key];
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
      .filter(([, p]) => p.layout === tpl.layout)
      .map(([k]) => k),
  );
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
            {tpl.whole
              ? `改的是「${EMENU_LAYOUT_INFO[tpl.layout as EmenuLayout].label}」这种版式：没单独改过的页都跟着变；画布上是版式的样子。`
              : `改的只是「${name}」，同版式的别的页不受影响。${ownN ? `这一页单独改过 ${ownN} 块。` : ''}`}
          </p>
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

// ───────────────────────── 对齐、等距 ─────────────────────────

/**
 * 几块对齐 / 等距（需求六）：这一档按画布上量到的框；两档联动时另一档按它自己的框再算一遍（两档都对齐、都等距，
 * 不是照搬这一档挪的量）
 */
export function alignDoc(d: StudioDoc, tpl: Pick<TplEditor, 'scope' | 'layout'>, boxes: ReadonlyMap<string, Box>, how: AlignHow, mode: 'design' | 'big', sync: boolean): StudioDoc {
  const header = tpl.layout === EMENU_HEADER_LAYOUT;
  const mid = alignMid(header);
  let out = d;
  for (const [k, mv] of alignPlan(boxes, how, mid)) out = moveSlotBy(out, tpl.scope, k, mode, mv.dx, mv.dy, false);
  if (!sync) return out;
  const other = mode === 'design' ? 'big' : 'design';
  const ob = new Map<string, Box>();
  for (const [k, b] of boxes) {
    const def = EMENU_ALL_TEMPLATES[tpl.layout]?.slots.find((x) => x.key === k);
    if (!def) continue;
    const s = resolveSlot(def, effectiveOverride(d, tpl.scope, k));
    const sc = slotSpot(s, mode);
    const so = slotSpot(s, other);
    const r = sc.w > 0 ? so.w / sc.w : 1;
    const top = (p: typeof sc) => (p.bottom !== undefined ? p.bottom - p.h : p.y);
    const w = b.w * r;
    // 手牌：原样一档左边贴住、放大一档右边贴住（字长了往另一边长），按贴住的那一边换算
    const x = def.kind === 'tag' && other === 'big' ? so.x + so.w - w : def.kind === 'tag' ? so.x : so.x + (b.x - sc.x) * r;
    ob.set(k, { x, y: top(so) + (b.y - top(sc)) * r, w, h: b.h * r });
  }
  for (const [k, mv] of alignPlan(ob, how, mid)) out = moveSlotBy(out, tpl.scope, k, other, mv.dx, mv.dy, false);
  return out;
}

const ALIGN_BUTTONS: [AlignHow, string, string][] = [
  ['left', '左对齐', 'studio-align-left'],
  ['right', '右对齐', 'studio-align-right'],
  ['vcenter', '上下居中', 'studio-align-vcenter'],
  ['hspace', '横向等距', 'studio-align-hspace'],
  ['vspace', '竖向等距', 'studio-align-vspace'],
];

export function AlignPanel({ tpl, keys, big, onChange }: { tpl: TplEditor; keys: string[]; big: boolean; onChange: Change }) {
  const mode = big ? 'big' : 'design';
  const boxes = new Map(keys.flatMap((k) => (tpl.boxes?.get(k) ? [[k, tpl.boxes.get(k)!] as const] : [])));
  const label = (k: string) => EMENU_ALL_TEMPLATES[tpl.layout]?.slots.find((x) => x.key === k)?.label ?? k;
  return (
    <div className="space-y-2" data-testid="studio-align">
      <PanelTitle>选中了 {keys.length} 块</PanelTitle>
      <p className="text-[12px] leading-snug text-ink-3">{keys.map(label).join('、')}</p>
      <div className="grid grid-cols-3 gap-1.5">
        {ALIGN_BUTTONS.map(([how, text, testId]) => (
          <button
            key={how}
            type="button"
            className="h-8 rounded border border-line text-[12px] text-ink-2 hover:border-pine hover:text-pine disabled:opacity-40"
            disabled={(how === 'hspace' || how === 'vspace') && boxes.size < 3}
            title={how === 'hspace' || how === 'vspace' ? '两头的不动，中间的挪到间距一样（至少三块）' : undefined}
            onClick={() => onChange((d) => alignDoc(d, tpl, boxes, how, mode, tpl.sync))}
            data-testid={testId}
          >
            {text}
          </button>
        ))}
      </div>
      <p className="text-[12px] leading-snug text-ink-3">Shift 点画布上的块加选、去掉；{tpl.sync ? '两档联动开着：另一档也按它自己的位置对齐、等距。' : '只改这一档。'}</p>
      <button type="button" className="text-[12px] text-pine underline" onClick={() => tpl.select(null)}>
        取消选中
      </button>
    </div>
  );
}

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
              <select
                className="h-8 w-full rounded-md border border-line bg-card px-1.5 text-[12.5px]"
                value={weight}
                onChange={(e) => edit({ weight: Number(e.target.value) as StudioPartPatch['weight'] }, { weight }, 'weight')}
                data-testid="studio-part-weight"
              >
                {WEIGHTS.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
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
      <div className="space-y-1.5">
        <PanelTitle>开关</PanelTitle>
        {pd.hide ? (
          <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
            <input type="checkbox" checked={!!ov?.hidden} onChange={(e) => flags({ hidden: e.target.checked })} data-testid="studio-part-hidden" />
            藏起来（两档一起）
          </label>
        ) : (
          <p className="text-[12px] text-ink-3">{key === 'plus' ? '加号客人要点得到，不能藏、不能删。' : `${pd.label}客人要看得到，不能藏、不能删。`}</p>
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
        <p className="text-[12px] leading-snug text-ink-3">
          复制：版式里的块与菜一一对应，不能复制（要多一道菜在后台换一种版式）。删除：{isHead ? '顶栏的几块客人随时要用，不能删。' : '用上面的「藏起来」（可以恢复）。'}
        </p>
      </div>
    </>
  );
}
