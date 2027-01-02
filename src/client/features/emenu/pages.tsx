// 菜单页的 11 种版面（docs/EMENU.md 第 5 节）：位置、字号、颜色照设计师的《点餐系统版面模板-26.11.11》逐屏量的，
// 坐标按 1024×768 整页算（顶栏占最上面 102）。平板点餐页与后台的版面预览用的是同一份。
// 8.1.2（GZ13）：每一块在哪抽到 @shared/studio 的 EMENU_TEMPLATES（卡片模板），叠上工作台里设计师改过的（templates.tsx），
// 没改过时数与以前一模一样。

import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { dishBlock, emenuHasZh, stdBaseLayout, type EmenuBlock, type EmenuDishView, type EmenuPageView, type EmenuSpecView, type EmenuStdLayout } from '@shared/emenu';
import { blockLabel, dishAttrs, dishDescription, dishNames, dishTagline, dishUnit, EnName, marketPriceText, namePair, useLang, useM } from './i18n';
import { COVER_RING_PATH, COVER_RING_VIEWBOX } from './coverRing';
import { PlusDot } from './icons';
import { designPoint, FadeImg } from './motion';
import { BIG, box, useBig, ZoomAt } from './stage';
import { EMENU_PLUS_GAP, EMENU_PLUS_PRICE_GAP, emenuTemplate, partOf, slotScale, type EmenuPlusKind, type ResolvedPart } from '@shared/studio';
import { EmenuPageKey, EmenuPageLayout, inkCss, shadeCss, useDishState, useSlotPos, useSlots, type ResolvedSlot } from './templates';
import { Part, textStyle } from './parts';
import { PaidBadge } from './paid';
import { imageCrop } from '../../studio-render/StudioNodes';
import type { EmenuCrops } from '@shared/emenu-crops';

/** 这一页各个图片位置的裁切（店主 2026-12-11，后台「分类与版面」点图片裁的）：有的照它画，比工作台里这个位置的裁切优先 */
const PageCrops = createContext<EmenuCrops | undefined>(undefined);

export interface PageCtx {
  /** 这一页所在的分类：封面用它的名字；不在供应时段时整页的菜都标「当前时段不可售」 */
  categoryName: string;
  categoryNameEn?: string;
  open: boolean;
  /** 后台预览：没配图的位置写上「餐品展示」「特写图」，不能点 */
  preview?: boolean;
  /** origin：点的那个位置（设计稿坐标），菜品详情从那里放大出来 */
  onOpen?: (dish: EmenuDishView, origin?: { x: number; y: number } | null) => void;
  /** from：点的那个加号（加进去以后小圆点从它飞向订单图标） */
  onAdd?: (dish: EmenuDishView, from?: Element) => void;
  /** 搜索跳过来的那道菜闪几下 */
  flashId?: number | null;
  /** 自助桌（店主 2027-01-02）：要另收费的酒水在价格旁标「另收费」；收费区、后台预览、工作台不标 */
  buffet?: boolean;
  /** 这一页的编号（分类编号-第几页，8.4.x）：单独改过的页叠上那一页的改动 */
  pageKey?: string;
}

/** 一块叠好的改动（8.4.x）：里面各元素、固定高、层级 */
type SlotCfg = ResolvedSlot & { zIndex?: number };
/** 一块里的元素：工作台量位置用的编号与这一档的改动（不在卡片模板里的地方都是空的） */
interface PartsOf {
  id: (key: string) => string | undefined;
  ov: (key: string) => ResolvedPart | undefined;
}
const NO_PARTS: PartsOf = { id: () => undefined, ov: () => undefined };
const partsOf = (slot: string | undefined, cfg: SlotCfg | undefined, large: boolean): PartsOf => (slot ? { id: (k) => `${slot}/${k}`, ov: (k) => partOf(cfg, k, large) } : NO_PARTS);

const MUTE = 'var(--em-mute)';

/** 分 → 元：整数不带小数（42），有零头的带到分（42.5、42.05） */
export function yuan(cents: number): string {
  if (cents % 100 === 0) return String(cents / 100);
  return (cents / 100).toFixed(2).replace(/0$/, '');
}

/** 一道菜显示哪个规格的价格：第一个能点的，都不能点就第一个 */
export const displaySpec = (dish: EmenuDishView): EmenuSpecView | undefined => dish.specs.find((s) => s.state === 'ok') ?? dish.specs[0];

/** ¥42/份（设计稿：¥ 8 号、数字 14 号、斜杠 10 号、单位 7.5 号，同一条基线；¥ 占 4.9 宽、数字从 ¥ 的左边往右 6.6 开始）。切到英文时单位是 /portion */
export function Price({
  cents,
  dish,
  scale = 1,
  style,
  parts = NO_PARTS,
}: {
  cents: number;
  dish: Pick<EmenuDishView, 'unit' | 'unitEn' | 'marketPrice'>;
  scale?: number;
  style?: CSSProperties;
  /** 卡片模板里的一道菜（8.4.x）：货币符号、价格、单位各自的改动 */
  parts?: PartsOf;
}) {
  const lang = useLang();
  const unit = dishUnit(dish, lang);
  if (dish.marketPrice)
    return (
      <span className={lang === 'en' ? 'em-en' : undefined} style={{ whiteSpace: 'nowrap', ...style }}>
        <Part id={parts.id('price')} ov={parts.ov('price')} style={{ fontFamily: lang === 'en' ? undefined : 'var(--em-zh)', fontSize: 10 * scale, lineHeight: `${14 * scale}px` }}>
          {marketPriceText(lang)}
        </Part>
      </span>
    );
  // 单位改了字号：前面的斜杠按比例跟着（斜杠 10.05、单位 7.54 / 8）
  const u = parts.ov('unit');
  const unitBase = unit.en ? 8 : 7.54;
  const slash = u?.size !== undefined ? { ...u, size: (u.size * 10.05) / unitBase } : u;
  return (
    <span className="em-en" style={{ display: 'inline-flex', alignItems: 'baseline', whiteSpace: 'nowrap', ...style }}>
      <Part id={parts.id('cur')} ov={parts.ov('cur')} style={{ fontSize: 8 * scale, width: 4.9 * scale, marginRight: 1.7 * scale, flex: 'none' }}>
        ¥
      </Part>
      <Part id={parts.id('price')} ov={parts.ov('price')} style={{ fontSize: 14 * scale, lineHeight: `${14 * scale}px` }}>
        {yuan(cents)}
      </Part>
      {/* 切到英文、单位没有英文：连斜杠一起不画（EE3） */}
      {unit.text && (
        <Part id={parts.id('unit')} ov={slash} style={{ fontFamily: 'var(--em-zh)', fontSize: 10.05 * scale, letterSpacing: 0 }}>
          /
        </Part>
      )}
      {!unit.text ? null : unit.en ? (
        <Part id={parts.id('unit')} ov={u} style={{ fontSize: 8 * scale }}>
          {unit.text}
        </Part>
      ) : (
        <Part id={parts.id('unit')} ov={u} style={{ fontFamily: 'var(--em-zh)', fontSize: 7.54 * scale, letterSpacing: 0 }}>
          {unit.text}
        </Part>
      )}
    </span>
  );
}

/** 加号的大小：设计稿 12.6；放大的一档圆点本身再大一点（连同整块的放大，屏幕上约 21） */
export const plusSize = (large: boolean) => (large ? 15 : 12.6);

/**
 * 加号与菜名的间距（8.1.5，PP5，EMENU_PLUS_GAP）：一段能缩的空，照理是加号大小的 3.5 倍（带图片的版式）/ 2 倍（大图 + 文字、文字陈列；8.1.14 品牌部改的数）；
 * 菜名长、地方不够时这段空往下收，最少 1 倍——所以菜名最宽给到「能用的宽 − 加号 − 1 倍的空」
 */
function PlusGap({ kind, large }: { kind: EmenuPlusKind; large: boolean }) {
  const size = plusSize(large);
  return <span aria-hidden style={{ flex: `0 1 ${EMENU_PLUS_GAP[kind] * size}px`, minWidth: size }} />;
}
const nameRoom = (width: number, large: boolean) => width - 2 * plusSize(large);

/**
 * 加号改为「跟价格」时（2026-12-31），价格里的货币符号 / 数字 / 单位若在工作台里单独改过字号或偏移（Part 的占位不动、可见字绝对定位），
 * 这里按同一套公式算出价格视觉右沿与竖直中心的位移，让加号始终紧跟在价格实际位置右侧、竖直居中，不随菜名长度或介绍行数乱飞
 */
export function pricePlusAnchorOffset(opts: { priceOv?: ResolvedPart; curOv?: ResolvedPart; unitOv?: ResolvedPart; hasUnit: boolean; digitsLen: number; unitLen?: number; unitEn?: boolean }): {
  x: number;
  y: number;
} {
  const pSize = opts.priceOv?.size ?? 14;
  const y = opts.priceOv?.dy !== undefined || opts.priceOv?.size !== undefined ? (opts.priceOv?.dy ?? 0) + (pSize - 14) / 2 : (opts.curOv?.dy ?? opts.unitOv?.dy ?? 0);
  const unitShown = opts.hasUnit && !opts.unitOv?.hidden;
  const priceExtraW = Math.max(0, (pSize - 14) * opts.digitsLen * 0.58);
  const unitBase = opts.unitEn ? 8 : 7.54;
  const unitExtraW = unitShown && opts.unitOv?.size !== undefined ? Math.max(0, (opts.unitOv.size - unitBase) * (opts.unitLen ?? 1) * (opts.unitEn ? 0.55 : 1)) : 0;
  let x = 0;
  if (unitShown) {
    if (opts.unitOv?.dx !== undefined) x = opts.unitOv.dx + unitExtraW;
    else if (opts.priceOv?.dx !== undefined) x = opts.priceOv.dx + priceExtraW + unitExtraW;
    else x = priceExtraW + unitExtraW;
  } else {
    x = (opts.priceOv?.dx ?? opts.curOv?.dx ?? 0) + priceExtraW;
  }
  return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
}

/**
 * 加号：图标只有 12.6 大，点按区域放到 44。竖直方向比菜名的文字框高 0.9（设计稿）。
 * 卡片模板里改过加号（8.4.x）：原来的位置留一个同样大的占位，加号按改的大小、挪的位置画（不推动菜名）；
 * priceAnchor 有值时表示「跟价格」：紧跟在价格后面、竖直居中，ov.dx / ov.dy 在价格位置上做微调
 */
export function PlusButton({
  dish,
  ctx,
  block,
  style,
  part,
  ov,
  priceAnchor,
}: {
  dish: EmenuDishView;
  ctx: PageCtx;
  block: EmenuBlock | null;
  style?: CSSProperties;
  part?: string;
  ov?: ResolvedPart;
  priceAnchor?: { x: number; y: number };
}) {
  const lang = useLang();
  const m = useM();
  const disabled = !!block || ctx.preview;
  const large = useBig();
  const size = plusSize(large);
  const topMargin = priceAnchor ? 0 : large ? -2.1 : -0.9;
  // 加号删掉（藏起来）了（2026-12-12，任何元素都能删）：原来的位置留一个同样大的空，菜名、价格不挪
  if (ov?.hidden) return <span aria-hidden style={{ display: 'block', width: size, height: size, marginTop: topMargin, flex: 'none', ...style }} />;
  const totalDx = (priceAnchor?.x ?? 0) + (ov?.dx ?? 0);
  const totalDy = (priceAnchor?.y ?? 0) + (ov?.dy ?? 0);
  const moved = priceAnchor ? ov?.size !== undefined || totalDx !== 0 || totalDy !== 0 : !!ov && (ov.size !== undefined || ov.dx !== undefined || ov.dy !== undefined);
  if (moved) {
    const s2 = ov?.size ?? size;
    return (
      <span style={{ position: 'relative', display: 'block', width: size, height: size, marginTop: topMargin, overflow: 'visible', flex: 'none', ...style }}>
        <PlusButton
          dish={dish}
          ctx={ctx}
          block={block}
          part={part}
          style={{ position: 'absolute', left: totalDx - (s2 - size) / 2, top: totalDy - (s2 - size) / 2, width: s2, height: s2, marginTop: 0 }}
        />
      </span>
    );
  }
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        ctx.onAdd?.(dish, e.currentTarget);
      }}
      aria-label={m.addAria(dishNames(dish, lang).main)}
      className="em-tap"
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        marginTop: topMargin,
        padding: 0,
        border: 0,
        background: 'none',
        lineHeight: 0,
        overflow: 'visible',
        flex: 'none',
        ...style,
      }}
      data-testid={`emenu-add-${dish.id}`}
      data-studio-part={part}
    >
      <span style={{ position: 'absolute', inset: -15.7 }} />
      <PlusDot size={typeof style?.width === 'number' ? style.width : size} muted={!!block} />
    </button>
  );
}

/** 图片位：没配图是设计稿的浅灰底；不能点的菜压暗写原因（设计稿「售罄状态」） */
export function Photo({
  url,
  x,
  y,
  w,
  h,
  dish,
  ctx,
  label,
  tint,
  slot,
  focus,
  zoom,
  zIndex,
}: {
  url: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  dish: EmenuDishView | null;
  ctx: PageCtx;
  /** 预览时没配图的位置上写的字 */
  label: string;
  /** 两张图挨着时第二张的底色浅一点（设计稿「两个菜」并排的那一版） */
  tint?: boolean;
  /** 卡片模板里的哪一块（工作台的画布按它量位置、画框） */
  slot?: string;
  /** 裁切（8.4.x）：图上哪一点留在框里（百分比）、放大多少；按框的比例铺满，不拉伸 */
  focus?: { x: number; y: number };
  zoom?: number;
  zIndex?: number;
}) {
  const lang = useLang();
  // 放大的一档：压在图上的「已售罄」等字大一档
  const f = useBig() ? BIG.dish : 1;
  const block = dish ? dishBlock(dish, ctx.open) : null;
  const why = block ? blockLabel(block, lang, dish ?? undefined) : null;
  // 售罄、当前时段不可售、已下架的样子（8.1.2 变体，工作台里改；没改过是设计稿：压暗 55%、浅色字居中两行）
  const st = useDishState(block);
  // 店主 2026-12-24（BQ2）：取消点击菜品图片放大菜品详情功能，图片不再响应点击与浮起放大动效
  return (
    <div
      // 照片一律直角（8.1.8，品牌部，PENDING_DECISIONS.md PB3）：以前在工作台里加过的圆角不生效，大小不变
      style={{ ...box(x, y, w, h), background: tint ? '#e2e2e2' : 'var(--em-photo)', overflow: 'hidden', ...(zIndex !== undefined ? { zIndex } : {}) }}
      data-testid={dish ? `emenu-photo-${dish.id}` : undefined}
      data-studio-slot={slot}
    >
      {url ? (
        <FadeImg
          src={url}
          loading="lazy"
          decoding="async"
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', ...imageCrop(focus, zoom), ...(why && st.grayscale ? { filter: 'grayscale(1)' } : {}) }}
        />
      ) : (
        ctx.preview && <span style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16 }}>{label}</span>
      )}
      {why && url && st.style !== 'center' && (
        // 左上角小标签 / 只压暗
        <span style={{ position: 'absolute', inset: 0, background: shadeCss(st.shade, st.shadeOpacity) }} data-testid={`emenu-block-${dish!.id}`} data-style={st.style}>
          {st.style === 'badge' && (
            <span
              className={why.mainEn ? 'em-en' : undefined}
              style={{
                position: 'absolute',
                left: 10 * f,
                top: 10 * f,
                padding: `${4 * f}px ${8 * f}px`,
                borderRadius: 999,
                background: shadeCss(st.shade, Math.max(0.75, st.shadeOpacity)),
                color: inkCss(st.textColor),
                fontSize: 11 * f,
                lineHeight: `${12 * f}px`,
                whiteSpace: 'nowrap',
              }}
            >
              {why.main}
            </span>
          )}
        </span>
      )}
      {why && url && st.style === 'center' && (
        <span
          style={{
            position: 'absolute',
            inset: 0,
            background: shadeCss(st.shade, st.shadeOpacity),
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            color: inkCss(st.textColor),
          }}
          data-testid={`emenu-block-${dish!.id}`}
        >
          {why.mainEn ? (
            <>
              <span className="em-en" style={{ fontSize: 15 * f, lineHeight: `${15 * f}px` }}>
                {why.main}
              </span>
              {why.sub && <span style={{ fontSize: 9 * f, lineHeight: `${9 * f}px`, marginTop: 3 * f }}>{why.sub}</span>}
            </>
          ) : (
            <>
              <span style={{ fontSize: 16 * f, lineHeight: `${16 * f}px` }}>{why.main}</span>
              <span className="em-en" style={{ fontSize: 8 * f, lineHeight: `${8 * f}px`, marginTop: 0.7 * f }}>
                {why.sub}
              </span>
            </>
          )}
        </span>
      )}
    </div>
  );
}

/** 没有图压暗的地方（文字版面、没配图的菜）：价格旁写一行小字 */
function BlockNote({ block, dish }: { block: EmenuBlock; dish: EmenuDishView }) {
  const why = blockLabel(block, useLang(), dish);
  return (
    <span className={why.mainEn ? 'em-en' : undefined} style={{ fontSize: 9, color: MUTE, marginLeft: 8, whiteSpace: 'nowrap' }}>
      {why.main}
    </span>
  );
}

/** 名称后面的小字（中文的补括号；英文的也补） */
function Tagline({ dish }: { dish: EmenuDishView }) {
  const tag = dishTagline(dish, useLang());
  if (!tag.text) return null;
  return (
    <span className={tag.en ? 'em-en' : undefined} style={{ fontSize: tag.en ? 9 : 10, lineHeight: 0, color: MUTE, marginLeft: tag.en ? 3 : undefined }}>
      {wrapParen(tag.text)}
    </span>
  );
}

/**
 * 一道菜的文字：菜名（后面可以带小字）、加号、英文名、介绍、价格。
 * 设计稿每一版里这几行离菜名文字框上沿的距离都一样：英文名 16.7；介绍 51.4（tight 是 35.7，「两个菜」一大一小那一版），
 * 每行 13；价格（14 号的数字）在介绍最后一行下面 23.6，没有介绍时在 37.4；加号比菜名高 0.9、紧跟在菜名后面，
 * 间距是加号大小的 3.5 倍（带图片）/ 2 倍（大图 + 文字、文字陈列，plus = 'text'）（EMENU_PLUS_GAP；图文列表原来按列对齐）。
 * desc：normal / tight 见上；none 不要介绍。
 * 切到英文（8.0.13）：英文名为主（14 号、放不下折成两行），中文名在下面一行小字；介绍用英文介绍。
 *
 * 放大的一档（8.0.15）：里面的字号不变，整块放大 BIG.dish 倍（菜名 22、介绍 13、价格 20），行与行之间原来留得很宽的空收紧一些；
 * 位置、宽度用 big 里给的（没给的沿用设计稿的），big.bottom 是文字块的下沿贴在哪条线上（往上长，用在文字下面紧挨着图的版面）。
 */
export interface BigSpot {
  x?: number;
  y?: number;
  w?: number;
  bottom?: number;
  /** 介绍最多几行（默认 4） */
  lines?: number;
}

export function DishText({
  dish,
  x,
  y,
  w,
  ctx,
  desc = 'none',
  plus = 'photo',
  noteByPrice,
  big,
  slot,
  cfg,
}: {
  dish: EmenuDishView;
  x: number;
  y: number;
  w: number;
  ctx: PageCtx;
  desc?: 'normal' | 'tight' | 'none';
  /** 加号与菜名的间距按哪一种算（EMENU_PLUS_GAP）：photo 带图片的版式 3.5 倍、text 大图 + 文字与文字陈列 2 倍 */
  plus?: EmenuPlusKind;
  big?: BigSpot;
  /** 这道菜在这一页没有图可以压暗：不能点的原因写在价格旁 */
  noteByPrice?: boolean;
  /** 卡片模板里的哪一块（工作台的画布量的是放大以后看到的这一块） */
  slot?: string;
  /** 这一块叠好的改动（8.4.x）：里面各元素、固定高、层级 */
  cfg?: SlotCfg;
}) {
  const lang = useLang();
  const block = dishBlock(dish, ctx.open);
  const textOpacity = useDishState(block).textOpacity;
  const spec = displaySpec(dish);
  const name = dishNames(dish, lang);
  const intro = dishDescription(dish, lang);
  const showDesc = desc !== 'none' && !!intro.text;
  const clickable = !ctx.preview && !!ctx.onOpen;
  const large = useBig();
  const k = large ? BIG.dish : 1;
  const at = large ? { x: big?.x ?? x, y: big?.y ?? y, w: big?.w ?? w, bottom: big?.bottom } : { x, y, w, bottom: undefined };
  // 里面能用的宽（放大以前的像素）；加号跟菜名时菜名最宽给到「能用的宽 − 加号 − 1 倍的空」，跟价格时菜名占满整行
  const inner = at.w / k;
  const pp = partsOf(slot, cfg, large);
  const plusOv = pp.ov('plus');
  const plusByPrice = plusOv?.anchor === 'price' && !!spec;
  const nameWidth = plusByPrice ? inner : nameRoom(inner, large);
  const gapUnderName = name.sub ? 0 : 8.7;
  // 段间距（店主 2026-12-19《工作台优化需求》第 2 条）：菜名、介绍、价格几段之间在登记的间距上多（少）这么多（块里面的像素，
  // 放大一档整块放大、跟着大）；最少收到 0（不叠在一起）。块的高跟着内容，所以工作台里的框跟着变
  const pgap = cfg?.pgap ?? 0;
  const para = (base: number) => (pgap ? Math.max(0, base + pgap) : base);
  const unit = dishUnit(dish, lang);
  const paid = !!ctx.buffet && !!spec?.extraCharge;
  // 加号、「另收费」小标都跟着价格：工作台里挪过、放大过价格的也跟着
  const priceAnchor =
    spec && (plusByPrice || paid)
      ? pricePlusAnchorOffset({
          priceOv: pp.ov('price'),
          curOv: pp.ov('cur'),
          unitOv: pp.ov('unit'),
          hasUnit: !!unit.text,
          digitsLen: yuan(spec.price).length,
          unitLen: unit.text.length,
          unitEn: unit.en,
        })
      : undefined;
  // 固定高（8.4.x）：文字块按设的高裁掉多出来的；没设是跟随内容
  const fixedH = cfg?.fixedH ? (large ? (cfg.big?.h ?? cfg.h) : cfg.h) : undefined;
  return (
    <div
      className={fixedH !== undefined ? 'em-fixed-h' : undefined}
      style={{
        position: 'absolute',
        left: at.x,
        ...(at.bottom === undefined ? { top: at.y } : { bottom: 768 - at.bottom }),
        width: at.w,
        opacity: block && noteByPrice ? textOpacity : 1,
        ...(fixedH !== undefined ? { height: fixedH } : {}),
        ...(cfg?.zIndex !== undefined ? { zIndex: cfg.zIndex } : {}),
      }}
      data-testid={`emenu-dish-${dish.id}`}
      data-block={block ?? undefined}
    >
      <div
        className={ctx.flashId === dish.id ? 'em-flash' : undefined}
        style={large ? { width: inner, transform: `scale(${k})`, transformOrigin: at.bottom === undefined ? '0 0' : '0 100%' } : undefined}
        data-studio-slot={slot}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', minHeight: 16, position: 'relative' }}>
          <Part
            id={pp.id('name')}
            ov={pp.ov('name')}
            role={clickable ? 'button' : undefined}
            onClick={clickable ? (e) => ctx.onOpen!(dish, designPoint(e.currentTarget)) : undefined}
            className={`em-clamp ${name.mainEn ? 'em-en ' : ''}${clickable ? 'em-press' : ''}`.trim()}
            style={
              name.mainEn
                ? { ...TWO_LINES, fontSize: 16, lineHeight: '18px', minWidth: 0, flex: 'none', cursor: clickable ? 'pointer' : undefined, maxWidth: nameWidth }
                : { ...TWO_LINES, fontSize: 16, lineHeight: '16px', minWidth: 0, flex: 'none', cursor: clickable ? 'pointer' : undefined, maxWidth: nameWidth }
            }
            data-testid={`emenu-name-${dish.id}`}
          >
            {name.mainEn ? <EnName>{name.main}</EnName> : name.main}
            <Tagline dish={dish} />
          </Part>
          {!plusByPrice && (
            <>
              <PlusGap kind={plus} large={large} />
              <PlusButton dish={dish} ctx={ctx} block={block} part={pp.id('plus')} ov={plusOv} />
            </>
          )}
        </div>
        {name.sub &&
          (name.mainEn ? (
            <Part as="div" block id={pp.id('en')} ov={pp.ov('en')} className="em-clip" style={{ fontSize: 9, lineHeight: '9px', marginTop: 2.4, color: MUTE, maxWidth: nameWidth + 40 }}>
              {name.sub}
            </Part>
          ) : (
            <Part as="div" block id={pp.id('en')} ov={pp.ov('en')} className="em-en-display em-clip" style={{ fontSize: 8, lineHeight: '8px', marginTop: 0.7, color: MUTE }}>
              {name.sub}
            </Part>
          ))}
        {showDesc && (
          <Part
            as="div"
            block
            id={pp.id('desc')}
            ov={pp.ov('desc')}
            className={intro.en ? 'em-en' : undefined}
            style={
              large
                ? {
                    fontSize: 9.5,
                    lineHeight: '13.5px',
                    letterSpacing: intro.en ? '0.2px' : '0.5px',
                    color: MUTE,
                    marginTop: para((desc === 'tight' ? 9 : 12) + gapUnderName),
                    maxWidth: Math.min(inner, 310),
                    overflow: 'hidden',
                    display: '-webkit-box',
                    WebkitLineClamp: big?.lines ?? 4,
                    WebkitBoxOrient: 'vertical',
                  }
                : {
                    fontSize: 9,
                    lineHeight: '13px',
                    letterSpacing: intro.en ? '0.2px' : '0.62px',
                    color: MUTE,
                    marginTop: para((desc === 'tight' ? 9 : 24.7) + gapUnderName),
                    maxWidth: 262,
                    overflow: 'hidden',
                    display: '-webkit-box',
                    WebkitLineClamp: 4,
                    WebkitBoxOrient: 'vertical',
                  }
            }
          >
            {intro.text}
          </Part>
        )}
        {spec && (
          <div
            style={{
              marginTop: para(large ? (showDesc ? 14 : 10 + gapUnderName) : showDesc ? 23.6 : 12.7 + gapUnderName),
              display: 'flex',
              alignItems: 'baseline',
              ...(paid ? { flexWrap: 'wrap', rowGap: 4 } : {}),
            }}
            data-studio-para="price"
          >
            {plusByPrice ? (
              <span style={{ display: 'inline-flex', alignItems: 'center' }} data-studio-plus-anchor="price">
                <Price cents={spec.price} dish={dish} parts={pp} />
                <PlusButton dish={dish} ctx={ctx} block={block} part={pp.id('plus')} ov={plusOv} priceAnchor={priceAnchor} style={{ marginLeft: EMENU_PLUS_PRICE_GAP }} />
              </span>
            ) : (
              <Price cents={spec.price} dish={dish} parts={pp} />
            )}
            {paid && <PaidBadge style={badgeAt(priceAnchor)} />}
            {block && noteByPrice && <BlockNote block={block} dish={dish} />}
          </div>
        )}
      </div>
    </div>
  );
}

/** 价格后面的「另收费」小标：跟着价格实际画在哪 */
const badgeAt = (at: { x: number; y: number } | undefined): CSSProperties => ({ alignSelf: 'center', marginLeft: 7, position: 'relative', left: at?.x ?? 0, top: at?.y ?? 0 });

/** 名称后面的小字：没写括号的补上（煎档 → (煎档)） */
export function wrapParen(text: string): string {
  const t = text.trim();
  return /^[（(].*[）)]$/.test(t) ? t : `(${t})`;
}

/**
 * 竖排小标题：中文一字一行，英文转 90 度（精品推荐 BEST SELLERS / 酒水 BEVERAGE）。x、y 是设计稿里第一个中文字的文字框。
 * 设计稿是竖排文字：字的原点在文字框上沿、基线在下沿；这里一字一行横排，基线在行框上沿往下 0.707，所以整体往下挪 16 × (1 − 0.707) = 4.7。
 * 英文 14 号，文字框在中文左边 19.4、比中文低 2.4 开始。
 */
/** 竖排小标题里英文那一列的右边到中文那一列的左边登记的是多少（19.4 − 14） */
const VTITLE_COL_GAP = 5.4;
function VerticalTitle({ x, y, title, titleEn, slot, cfg }: { x: number; y: number; title: string; titleEn: string; slot?: string; cfg?: SlotCfg }) {
  // 切到英文：英文那一竖用深色；中文那一竖不画（8.4.x EE1：英文页面不留中文，原来是浅色）；位置不动
  const langEn = useLang() === 'en';
  const en = langEn && !!titleEn;
  const showZh = !!title && !(langEn && emenuHasZh(title));
  // 中文那一竖删掉（藏起来）了：下面按 zh?.hidden 不画
  // 放大的一档：整块绕中文第一个字的左上角放大（x、y 由各版面另给）
  const large = useBig();
  // 工作台里整块拉大拉小过（8.4.x）：再乘上放大的倍数
  const k = (large ? BIG.row : 1) * (cfg ? slotScale(cfg, large ? 'big' : 'design') : 1);
  const pp = partsOf(slot, cfg, large);
  const zh = pp.ov('zh');
  const enOv = pp.ov('en');
  // 段间距（店主 2026-12-19《工作台优化需求》第 3 条）：中文、英文两列之间在登记的 5.4 上多（少）这么多——英文那一列往左（右）挪，
  // 中文那一列不动（整块的位置照旧按中文第一个字）；最少收到两列挨着
  const colGap = cfg?.pgap ? Math.max(-VTITLE_COL_GAP, cfg.pgap) : 0;
  return (
    <ZoomAt x={x} y={y} k={k} style={cfg?.zIndex !== undefined ? { zIndex: cfg.zIndex } : undefined}>
      {titleEn && !enOv?.hidden && (
        <div
          className="em-en"
          style={textStyle(
            { ...box(-19.4 - colGap, 3.4), writingMode: 'vertical-rl', fontSize: 14, lineHeight: '14px', letterSpacing: '0.062em', color: en ? 'var(--em-ink)' : MUTE, whiteSpace: 'nowrap' },
            enOv,
          )}
          data-studio-slot={slot}
          data-studio-part={pp.id('en')}
        >
          {titleEn}
        </div>
      )}
      {showZh && !zh?.hidden && (
        <div
          // 竖排一字一行：改了字号，这一竖的宽跟着字号
          style={textStyle({ ...box(0, 4.7), width: zh?.size ?? 16, fontSize: 16, lineHeight: '16px', wordBreak: 'break-all', textAlign: 'center', color: en ? MUTE : undefined }, zh)}
          data-testid="emenu-vtitle"
          data-studio-slot={slot}
          data-studio-part={pp.id('zh')}
        >
          {title}
        </div>
      )}
    </ZoomAt>
  );
}

type Slot = EmenuDishView | null | undefined;

/** 没配图的菜在有图的版面里：图片位是灰底、压不暗，原因写在价格旁 */
const noteIfNoImage = (_dish: EmenuDishView, url: string | null) => !url;

/** 卡片模板里的一张图（照片位）：藏起来的不画；当前这一档的位置；用菜品的餐品图或特写图 */
function SlotPhoto({ s, dish, ctx }: { s: SlotCfg; dish: Slot; ctx: PageCtx }) {
  const pos = useSlotPos();
  const en = useLang() === 'en';
  const crop = useContext(PageCrops)?.[s.def.key];
  if (s.hidden) return null;
  const p = pos(s);
  // 自定义版式的第 2 张图（2026-12-16，WP9）：菜品没有详情大图时用餐品图
  const url = s.def.source === 'detail' ? (dish?.detailUrl ?? (s.def.fallback ? dish?.imageUrl : null) ?? null) : (dish?.imageUrl ?? null);
  return (
    <Photo
      url={url}
      x={p.x}
      y={p.y}
      w={p.w}
      h={p.h}
      dish={dish ?? null}
      ctx={ctx}
      label={en ? (s.def.source === 'detail' ? 'Close-up' : 'Dish photo') : s.def.source === 'detail' ? '特写图' : '餐品展示'}
      tint={s.def.tint}
      slot={s.def.key}
      focus={crop ? { x: crop.x, y: crop.y } : s.focus}
      zoom={crop ? crop.zoom : s.zoom}
      zIndex={s.zIndex}
    />
  );
}

/** 卡片模板里一道菜的文字（菜名、介绍、价格、加号）：原样的位置 + 放大一档另给的（DishText 自己按档取） */
function SlotText({ s, dish, ctx, noteByPrice }: { s: SlotCfg; dish: EmenuDishView; ctx: PageCtx; noteByPrice: boolean }) {
  // 整块删掉（藏起来）了（2026-12-12，任何元素都能删）：这道菜的文字不画
  if (s.hidden) return null;
  return <DishText dish={dish} x={s.x} y={s.y} w={s.w} ctx={ctx} desc={s.def.desc} plus={s.def.plus} noteByPrice={noteByPrice} big={s.big} slot={s.def.key} cfg={s} />;
}

/**
 * 分类封面大标题右下角的小圆圈（8.1.8，品牌部「点餐首页中“中式午餐”右下角需向图片内标明同款圆形」，PENDING_DECISIONS.md PB2）：
 * 照品牌部给的图量的——直径 0.35 个字；圆心落在最后一个字的右下角（中文：字形下缘往上 0.075 个字、右缘往里 0.02 个字；
 * 英文按大写字母的底线）。挂在标题那一行字上，跟着字号、位置走；标题藏起来时一起不显示。颜色固定（样式表里的 --em-dot，不进工作台的主题色）。
 * 8.1.14（品牌部《工作台需求汇总 1.2》第 3 条，PC3）：细线正圆换成手绘的不规则圆环（coverRing.ts 的矢量路径），大小、颜色不变。
 * 中文的位置不变（与品牌部的图一样，圆环贴着最后一笔的收尾）。英文原来圆心压在最后一个字母的右下角——细线时不显眼，换成有粗细的
 * 笔触就压在字母的竖笔上了（「不压字」）：整个往右挪到最后一个字母的外面（左沿离标题那一行的右边 0.02 个字；标题自带 0.04 的字距，
 * 所以圆环在最后一个字母的字框外面 0.02 个字，什么字母收尾都碰不到），上下不动。
 */
function CoverDot({ en }: { en: boolean }) {
  return (
    <svg aria-hidden className="em-cover-dot" viewBox={COVER_RING_VIEWBOX} style={en ? { right: '-0.33em', bottom: '0.155em' } : { right: '-0.12em', bottom: '0.055em' }} data-testid="emenu-cover-dot">
      <path d={COVER_RING_PATH} />
    </svg>
  );
}

function Cover({ page, ctx }: { page: EmenuPageView; ctx: PageCtx }) {
  const d: Slot = page.dishes[0];
  const slot = useSlots('cover');
  const pos = useSlotPos();
  const title = namePair(ctx.categoryName, ctx.categoryNameEn ?? '', useLang());
  // 英文的大标题按长短收字号：左半边能用的宽度约 480
  const enSize = Math.max(22, Math.min(44, Math.floor(480 / (Math.max(title.main.length, 1) * 0.66))));
  // 封面标题：设计稿里中文在 (37.4, 218.5)；英文为主的两行跟着一起挪
  const t = slot('title');
  const tp = pos(t);
  // 大标题、副标题的字（8.4.x）：字号、字重、字距、颜色在工作台里改；位置跟着整块
  const large = useBig();
  const pp = partsOf('title', t, large);
  const main = pp.ov('main');
  const sub = pp.ov('sub');
  const z = t.zIndex !== undefined ? { zIndex: t.zIndex } : {};
  // 工作台里整块拉大拉小过（8.4.x）：两行绕标题框的左上角一起放大；没改过时 k 是 1，与原来逐像素一样
  const k = slotScale(t, large ? 'big' : 'design');
  return (
    <>
      {t.hidden ? null : (
        <ZoomAt x={tp.x} y={tp.y} k={k} style={z}>
          {title.mainEn ? (
            <>
              {/* 大标题删掉（藏起来）了（2026-12-12，任何元素都能删）：不画，副标题照旧 */}
              {!main?.hidden && (
                <div
                  className="em-en"
                  style={textStyle({ ...box(38.6 - t.def.x, 222.5 - t.def.y), fontSize: enSize, lineHeight: '44px', whiteSpace: 'nowrap', letterSpacing: '0.04em', ...z }, main)}
                  data-testid="emenu-cover-title"
                  data-studio-slot="title"
                  data-studio-part="title/main"
                >
                  <span style={{ position: 'relative' }}>
                    {title.main}
                    <CoverDot en />
                  </span>
                </div>
              )}
              {!sub?.hidden && title.sub && (
                <div
                  style={textStyle({ ...box(40 - t.def.x, 274 - t.def.y), fontSize: 15, lineHeight: '15px', color: MUTE, whiteSpace: 'nowrap', ...z }, sub)}
                  data-studio-slot="title"
                  data-studio-part="title/sub"
                >
                  {title.sub}
                </div>
              )}
            </>
          ) : main?.hidden ? null : (
            <div
              style={textStyle({ ...box(0, 0), fontSize: 48, lineHeight: '48px', whiteSpace: 'nowrap', ...z }, main)}
              data-testid="emenu-cover-title"
              data-studio-slot="title"
              data-studio-part="title/main"
            >
              <span style={{ position: 'relative' }}>
                {title.main}
                <CoverDot en={false} />
              </span>
            </div>
          )}
        </ZoomAt>
      )}
      {/* 放大的一档：文字的下沿贴在特写图上面 24（往上长） */}
      {d && <SlotText s={slot('text')} dish={d} ctx={ctx} noteByPrice={noteIfNoImage(d, d.imageUrl)} />}
      <SlotPhoto s={slot('detail')} dish={d} ctx={ctx} />
      <SlotPhoto s={slot('photo')} dish={d} ctx={ctx} />
    </>
  );
}

function ListImage({ page, ctx }: { page: EmenuPageView; ctx: PageCtx }) {
  const first: Slot = page.dishes.find((d) => d);
  const slot = useSlots('list_image');
  const pos = useSlotPos();
  // 放大的一档：小标题与两列往左挪（图右边到页边的空都用上），三行拉开（位置在卡片模板里）
  const t = slot('title');
  const tp = pos(t);
  return (
    <>
      <SlotPhoto s={slot('photo')} dish={first} ctx={ctx} />
      {!t.hidden && <VerticalTitle x={tp.x} y={tp.y} title={page.title} titleEn={page.titleEn} slot="title" cfg={t} />}
      {page.dishes.slice(0, 6).map((d, i) => (d ? <SlotText key={d.id} s={slot(`d${i}`)} dish={d} ctx={ctx} noteByPrice /> : null))}
    </>
  );
}

function SingleWide({ page, ctx }: { page: EmenuPageView; ctx: PageCtx }) {
  const d: Slot = page.dishes[0];
  const slot = useSlots('single_wide');
  const pos = useSlotPos();
  const intro = d ? dishDescription(d, useLang()) : null;
  const large = useBig();
  const it = slot('intro');
  const ip = pos(it);
  // 介绍的字（8.4.x）：字号、行高、字重、字距、对齐、颜色在工作台里改；位置、宽跟着整块
  const io = partsOf('intro', it, large).ov('text');
  // 介绍那一段字删掉（藏起来）了：与整块藏起来一样不画
  const introHidden = it.hidden || !!io?.hidden;
  const iz = it.zIndex !== undefined ? { zIndex: it.zIndex } : undefined;
  return (
    <>
      <SlotPhoto s={slot('photo')} dish={d} ctx={ctx} />
      {d && <SlotText s={slot('text')} dish={d} ctx={ctx} noteByPrice={noteIfNoImage(d, d.imageUrl)} />}
      {intro?.text && large && !introHidden && (
        <ZoomAt x={ip.x} y={ip.y} k={BIG.dish} style={iz}>
          <div
            className={intro.en ? 'em-en' : undefined}
            style={textStyle(
              {
                width: ip.w / BIG.dish,
                fontSize: 9.5,
                lineHeight: '13.5px',
                letterSpacing: intro.en ? '0.2px' : '0.5px',
                color: MUTE,
                overflow: 'hidden',
                display: '-webkit-box',
                WebkitLineClamp: 6,
                WebkitBoxOrient: 'vertical',
              },
              io,
            )}
            data-studio-slot="intro"
            data-studio-part="intro/text"
          >
            {intro.text}
          </div>
        </ZoomAt>
      )}
      {intro?.text && !large && !introHidden && (
        <div
          className={intro.en ? 'em-en' : undefined}
          style={textStyle(
            {
              ...box(ip.x, ip.y, ip.w),
              ...iz,
              fontSize: 9,
              lineHeight: '13px',
              letterSpacing: intro.en ? '0.2px' : '0.62px',
              color: MUTE,
              overflow: 'hidden',
              display: '-webkit-box',
              WebkitLineClamp: 5,
              WebkitBoxOrient: 'vertical',
            },
            io,
          )}
          data-studio-slot="intro"
          data-studio-part="intro/text"
        >
          {intro.text}
        </div>
      )}
    </>
  );
}

function SingleLeft({ page, ctx }: { page: EmenuPageView; ctx: PageCtx }) {
  const d: Slot = page.dishes[0];
  const slot = useSlots('single_left');
  return (
    <>
      <SlotPhoto s={slot('photo')} dish={d} ctx={ctx} />
      <SlotPhoto s={slot('detail')} dish={d} ctx={ctx} />
      {d && <SlotText s={slot('text')} dish={d} ctx={ctx} noteByPrice={noteIfNoImage(d, d.imageUrl)} />}
    </>
  );
}

function SingleRight({ page, ctx }: { page: EmenuPageView; ctx: PageCtx }) {
  const d: Slot = page.dishes[0];
  const slot = useSlots('single_right');
  return (
    <>
      {d && <SlotText s={slot('text')} dish={d} ctx={ctx} noteByPrice={noteIfNoImage(d, d.imageUrl)} />}
      <SlotPhoto s={slot('detail')} dish={d} ctx={ctx} />
      <SlotPhoto s={slot('photo')} dish={d} ctx={ctx} />
    </>
  );
}

function DuoStagger({ page, ctx }: { page: EmenuPageView; ctx: PageCtx }) {
  const [a, b]: Slot[] = page.dishes;
  const slot = useSlots('duo_stagger');
  return (
    <>
      <SlotPhoto s={slot('a.photo')} dish={a} ctx={ctx} />
      {a && <SlotText s={slot('a.text')} dish={a} ctx={ctx} noteByPrice={noteIfNoImage(a, a.imageUrl)} />}
      {/* 放大的一档：第二道的文字下沿贴在它的图上面 24（往上长），介绍最多 3 行 */}
      {b && <SlotText s={slot('b.text')} dish={b} ctx={ctx} noteByPrice={noteIfNoImage(b, b.imageUrl)} />}
      <SlotPhoto s={slot('b.photo')} dish={b} ctx={ctx} />
    </>
  );
}

function DuoRow({ page, ctx }: { page: EmenuPageView; ctx: PageCtx }) {
  const [a, b]: Slot[] = page.dishes;
  const slot = useSlots('duo_row');
  return (
    <>
      <SlotPhoto s={slot('a.photo')} dish={a} ctx={ctx} />
      <SlotPhoto s={slot('b.photo')} dish={b} ctx={ctx} />
      {a && <SlotText s={slot('a.text')} dish={a} ctx={ctx} noteByPrice={noteIfNoImage(a, a.imageUrl)} />}
      {b && <SlotText s={slot('b.text')} dish={b} ctx={ctx} noteByPrice={noteIfNoImage(b, b.imageUrl)} />}
    </>
  );
}

function DuoMixed({ page, ctx }: { page: EmenuPageView; ctx: PageCtx }) {
  const [a, b]: Slot[] = page.dishes;
  const slot = useSlots('duo_mixed');
  return (
    <>
      {/* 放大的一档：第一道的文字下沿贴在它的图上面 24（往上长） */}
      {a && <SlotText s={slot('a.text')} dish={a} ctx={ctx} noteByPrice={noteIfNoImage(a, a.imageUrl)} />}
      <SlotPhoto s={slot('a.photo')} dish={a} ctx={ctx} />
      <SlotPhoto s={slot('b.photo')} dish={b} ctx={ctx} />
      {b && <SlotText s={slot('b.text')} dish={b} ctx={ctx} noteByPrice={noteIfNoImage(b, b.imageUrl)} />}
    </>
  );
}

/** 三道菜的两种版式：摆法一样，位置各按各的卡片模板 */
function Trio({ layout, page, ctx }: { layout: 'trio_row' | 'trio_mixed'; page: EmenuPageView; ctx: PageCtx }) {
  const slot = useSlots(layout);
  return (
    <>
      {(['a', 'b', 'c'] as const).map((k, i) => {
        const d: Slot = page.dishes[i];
        return (
          <div key={k}>
            <SlotPhoto s={slot(`${k}.photo`)} dish={d} ctx={ctx} />
            {d && <SlotText s={slot(`${k}.text`)} dish={d} ctx={ctx} noteByPrice={noteIfNoImage(d, d.imageUrl)} />}
          </div>
        );
      })}
    </>
  );
}

/** 文字陈列的一行里，菜名连同后面的加号最多排到哪（价格从 196.2 开始，留 8 的空） */
const TEXT_ROW_NAME_W = 188;
/** 文字陈列里价格已移到菜名下方且加号跟价格时，英文菜名可占满整行 232px，避免较长英文饮品名过早截断 */
const TEXT_ROW_FULL_W = 232;

/**
 * 菜名最多两行，第二行放不下的末尾显示「…」（MU16、MU17；点开详情看全名）。多出来的行由样式表里的 .em-clamp 裁掉
 * （店主 2026-12-19《工作台优化需求》第 1 条：行框只有 1em 高，字的上缘伸出去一点，整块 overflow: hidden 会把它切掉一丝；
 * .em-clamp 只裁下面多出来的行、不裁上缘），所以用它的元素都要带 em-clamp 这个类
 */
const TWO_LINES: CSSProperties = { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' };

/** 这一行的菜名实际折成了两行没有（量排出来的高度，不靠估字数） */
function useNameLines(row: RefObject<HTMLDivElement | null>, text: string): boolean {
  const [two, setTwo] = useState(false);
  useLayoutEffect(() => {
    const el = row.current?.querySelector<HTMLElement>('[data-testid^="emenu-name-"]');
    if (!el) return;
    const check = () => setTwo(el.offsetHeight > 24);
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [row, text]);
  return two;
}

/**
 * 文字陈列的一行：名称、英文名、属性行在左，价格在右上（各处离名称文字框左上角的距离是设计稿量的）；加号紧跟在名称后面，
 * 间距是加号大小的 2 倍（EMENU_PLUS_GAP 的 text；8.1.5 起跟在名称后面，原来在价格下面）。
 * 切到英文（8.0.13）：英文名为主、放不下折成两行，下面依次是中文名、属性行（一行行往下排，不压在一起）。
 */
function TextRow({ dish, x, y, ctx, slot, cfg }: { dish: EmenuDishView; x: number; y: number; ctx: PageCtx; slot?: string; cfg?: SlotCfg }) {
  const lang = useLang();
  const block = dishBlock(dish, ctx.open);
  const spec = displaySpec(dish);
  const name = dishNames(dish, lang);
  const attrs = dishAttrs(dish, lang);
  const why = block ? blockLabel(block, lang, dish ?? undefined) : null;
  const textOpacity = useDishState(block).textOpacity;
  const clickable = !ctx.preview && !!ctx.onOpen;
  const open = clickable ? (e: { currentTarget: Element }) => ctx.onOpen!(dish, designPoint(e.currentTarget)) : undefined;
  // 放大的一档：这一行整块放大（x、y 由 ListText 另给）
  const large = useBig();
  // 工作台里整块拉大拉小过（8.4.x）：再乘上放大的倍数
  const k = (large ? BIG.row : 1) * (cfg ? slotScale(cfg, large ? 'big' : 'design') : 1);
  const pp = partsOf(slot, cfg, large);
  const plusOv = pp.ov('plus');
  const priceOv = pp.ov('price');
  const plusByPrice = plusOv?.anchor === 'price' && !!spec;
  const priceMovedDown = (priceOv?.dy ?? 0) >= 24;
  const rowNameMaxW = plusByPrice ? TEXT_ROW_NAME_W : nameRoom(TEXT_ROW_NAME_W, large);
  const enRowNameW = plusByPrice && priceMovedDown ? TEXT_ROW_FULL_W : TEXT_ROW_NAME_W;
  const enRowNameMaxW = plusByPrice ? enRowNameW : nameRoom(enRowNameW, large);
  const unit = dishUnit(dish, lang);
  const paid = !!ctx.buffet && !!spec?.extraCharge;
  const priceAnchor =
    spec && (plusByPrice || paid)
      ? pricePlusAnchorOffset({
          priceOv,
          curOv: pp.ov('cur'),
          unitOv: pp.ov('unit'),
          hasUnit: !!unit.text,
          digitsLen: yuan(spec.price).length,
          unitLen: unit.text.length,
          unitEn: unit.en,
        })
      : undefined;
  // 长菜名（MU16、MU17）：中文名最多折两行，折了两行时英文名与属性跟着往下挪一行（一键导入已在它后面空出一格）
  const nameRow = useRef<HTMLDivElement>(null);
  const twoLines = useNameLines(nameRow, name.main);
  const drop = !name.mainEn && twoLines ? 16 : 0;
  const plus = plusByPrice ? null : (
    <>
      <PlusGap kind="text" large={large} />
      <PlusButton dish={dish} ctx={ctx} block={block} part={pp.id('plus')} ov={plusOv} />
    </>
  );
  const attrRows = (
    <>
      {attrs.list.map((a) => (
        <div key={a} className="em-clip" style={{ marginBottom: 1.8 }}>
          {a}
        </div>
      ))}
    </>
  );
  return (
    <div
      style={{ ...box(x, y, 232 * k, 74 * k), opacity: block ? textOpacity : 1, ...(cfg?.zIndex !== undefined ? { zIndex: cfg.zIndex } : {}) }}
      data-testid={`emenu-dish-${dish.id}`}
      data-block={block ?? undefined}
      data-studio-slot={slot}
    >
      <div className={ctx.flashId === dish.id ? 'em-flash' : undefined} style={{ ...box(0, 0, 232, 74), transform: k === 1 ? undefined : `scale(${k})`, transformOrigin: '0 0' }}>
        {name.mainEn ? (
          <div style={{ width: enRowNameW }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', width: enRowNameW }}>
              <Part
                as="div"
                id={pp.id('name')}
                ov={pp.ov('name')}
                role={clickable ? 'button' : undefined}
                onClick={open}
                className={`em-clamp em-en${clickable ? ' em-press' : ''}`}
                style={{
                  ...TWO_LINES,
                  fontSize: 16,
                  lineHeight: '18px',
                  minWidth: 0,
                  maxWidth: enRowNameMaxW,
                  flex: 'none',
                  cursor: clickable ? 'pointer' : undefined,
                }}
                data-testid={`emenu-name-${dish.id}`}
              >
                <EnName>{name.main}</EnName>
                <Tagline dish={dish} />
              </Part>
              {plus}
            </div>
            {name.sub && (
              <Part as="div" block id={pp.id('en')} ov={pp.ov('en')} className="em-clip" style={{ fontSize: 9, lineHeight: '9px', marginTop: 2.6, color: MUTE }}>
                {name.sub}
              </Part>
            )}
            {(attrs.list.length > 0 || why) && (
              <Part as="div" block id={pp.id('attrs')} ov={pp.ov('attrs')} className={attrs.en ? 'em-en' : undefined} style={{ fontSize: 9, lineHeight: '9px', color: MUTE, marginTop: 6 }}>
                {attrRows}
                {why && <div className="em-en">{why.main}</div>}
              </Part>
            )}
          </div>
        ) : (
          <>
            <div ref={nameRow} style={{ display: 'flex', alignItems: 'flex-start', width: TEXT_ROW_NAME_W }}>
              <Part
                as="div"
                id={pp.id('name')}
                ov={pp.ov('name')}
                role={clickable ? 'button' : undefined}
                onClick={open}
                className={clickable ? 'em-clamp em-press' : 'em-clamp'}
                style={{ ...TWO_LINES, fontSize: 16, lineHeight: '16px', minWidth: 0, maxWidth: rowNameMaxW, flex: 'none', cursor: clickable ? 'pointer' : undefined }}
                data-testid={`emenu-name-${dish.id}`}
              >
                {name.main}
                <Tagline dish={dish} />
              </Part>
              {plus}
            </div>
            {name.sub && (
              <Part as="div" block id={pp.id('en')} ov={pp.ov('en')} className="em-en-display em-clip" style={{ ...box(1, 16.7 + drop, 186), fontSize: 8, lineHeight: '8px', color: MUTE }}>
                {name.sub}
              </Part>
            )}
            {/* 属性行：第一行的文字框在名称上沿往下 34.3，每行隔 10.8（行高等于字号、行与行之间用外边距隔开，各家浏览器位置一样） */}
            <Part
              as="div"
              block
              id={pp.id('attrs')}
              ov={pp.ov('attrs')}
              className={attrs.en ? 'em-en' : undefined}
              style={{ ...box(1, 34.3 + drop, 186), fontSize: 9, lineHeight: '9px', color: MUTE }}
            >
              {attrRows}
              {why && <div className={why.mainEn ? 'em-en' : undefined}>{why.main}</div>}
            </Part>
          </>
        )}
        {spec &&
          (plusByPrice ? (
            <div style={{ ...box(196.2, 0.6), display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' }} data-studio-plus-anchor="price">
              <Price cents={spec.price} dish={dish} parts={pp} />
              <PlusButton dish={dish} ctx={ctx} block={block} part={pp.id('plus')} ov={plusOv} priceAnchor={priceAnchor} style={{ marginLeft: EMENU_PLUS_PRICE_GAP }} />
            </div>
          ) : (
            <Price cents={spec.price} dish={dish} style={{ ...box(196.2, 0.6) }} parts={pp} />
          ))}
        {/* 这一行右边就到下一列：小标写在价格正下面、右边齐着这一行；工作台里把价格挪到菜名下面的，跟在价格后面 */}
        {paid &&
          (priceMovedDown ? (
            <div style={{ ...box(196.2, 0.6), display: 'flex', whiteSpace: 'nowrap' }}>
              <span style={{ visibility: 'hidden', display: 'inline-flex' }} aria-hidden>
                <Price cents={spec!.price} dish={dish} />
                {plusByPrice && <span style={{ width: plusSize(large) + EMENU_PLUS_PRICE_GAP }} />}
              </span>
              <PaidBadge style={badgeAt(priceAnchor)} />
            </div>
          ) : (
            <PaidBadge style={{ position: 'absolute', right: 0, top: 17 }} />
          ))}
      </div>
    </div>
  );
}

function ListText({ page, ctx }: { page: EmenuPageView; ctx: PageCtx }) {
  const slot = useSlots('list_text');
  const pos = useSlotPos();
  // 放大的一档：小标题与两列往左挪（左边原来空着的一大块用上），5 行的间隔从 90 拉到 112（位置在卡片模板里）
  const t = slot('title');
  const tp = pos(t);
  return (
    <>
      {!t.hidden && <VerticalTitle x={tp.x} y={tp.y} title={page.title} titleEn={page.titleEn} slot="title" cfg={t} />}
      {page.dishes.slice(0, 10).map((d, i) => {
        if (!d) return null;
        const s = slot(`r${i}`);
        if (s.hidden) return null;
        const r = pos(s);
        return <TextRow key={d.id} dish={d} x={r.x} y={r.y} ctx={ctx} slot={`r${i}`} cfg={s} />;
      })}
    </>
  );
}

/**
 * 自定义版式（2026-12-16，docs/EMENU_STUDIO_1216.md 第 6 节）：照编号算出来的各块一道道画——每道菜的图（1 或 2 张）与文字。
 * 这一页没放菜的位置图是灰底、没有文字，与三菜等宽一样
 */
function GridPage({ page, ctx }: { page: EmenuPageView; ctx: PageCtx }) {
  const slot = useSlots(page.layout);
  const defs = emenuTemplate(page.layout)?.slots ?? [];
  return (
    <>
      {defs.map((def) => {
        const d: Slot = page.dishes[def.dish ?? 0];
        if (def.kind === 'photo') return <SlotPhoto key={def.key} s={slot(def.key)} dish={d} ctx={ctx} />;
        return d ? <SlotText key={def.key} s={slot(def.key)} dish={d} ctx={ctx} noteByPrice={noteIfNoImage(d, d.imageUrl)} /> : null;
      })}
    </>
  );
}

const LAYOUTS: Record<EmenuStdLayout, (p: { page: EmenuPageView; ctx: PageCtx }) => ReactNode> = {
  cover: Cover,
  list_image: ListImage,
  single_wide: SingleWide,
  single_left: SingleLeft,
  single_right: SingleRight,
  duo_stagger: DuoStagger,
  duo_row: DuoRow,
  duo_mixed: DuoMixed,
  trio_row: (p) => <Trio layout="trio_row" {...p} />,
  trio_mixed: (p) => <Trio layout="trio_mixed" {...p} />,
  list_text: ListText,
};

/** 一整页（1024×768，顶栏那一条留空给外面画） */
export function PageCanvas({ page, ctx, style }: { page: EmenuPageView; ctx: PageCtx; style?: CSSProperties }) {
  const std = stdBaseLayout(page.layout);
  const Layout = std ? LAYOUTS[std] : GridPage;
  return (
    <div style={{ position: 'relative', width: 1024, height: 768, flex: 'none', overflow: 'hidden', ...style }} data-layout={page.layout}>
      <EmenuPageLayout value={page.layout}>
        <EmenuPageKey value={ctx.pageKey}>
          <PageCrops.Provider value={page.crops}>
            <Layout page={page} ctx={ctx} />
          </PageCrops.Provider>
        </EmenuPageKey>
      </EmenuPageLayout>
    </div>
  );
}
