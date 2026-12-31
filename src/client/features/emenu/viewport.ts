// 平板点餐页的舞台怎么摆（8.0.13，docs/EMENU.md 第 11.2 节）与翻页的手感（第 11.3 节）：只有算术，不碰页面，方便单测。
//
// 键盘：部分安卓平板弹出键盘时会把网页可用的高度压小。舞台原来按「窗口高度」等比缩放，高度一变小整页（连同菜品图）跟着缩小。
// 现在记一份「稳定的窗口大小」：宽度变了（旋转、换窗口大小）或高度变大才更新；正在输入时高度变小当作键盘弹起，不更新。
// 缩放只按稳定的大小算，所以键盘弹起、收起页面大小都不变；键盘盖住输入框时把舞台往上挪到输入框露出来为止。

export const STAGE_W = 1024;
export const STAGE_H = 768;

export interface StableSize {
  w: number;
  h: number;
}

/** 全面屏安全区（iPad Pro 11 英寸第一代等无 Home 键设备在 PWA / Safari 下的顶部状态栏与底部 Home 指示条，屏幕像素） */
export interface SafeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const ZERO_INSETS: SafeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

export interface ViewportNow {
  /** 布局视口（window.innerWidth / innerHeight） */
  width: number;
  height: number;
  /** 看得见的那一块（visualViewport）：离布局视口上沿多远、多高。键盘盖在页面上的平板（iPad）只有这一块变小 */
  visibleTop: number;
  visibleHeight: number;
  /** 正在输入（焦点在输入框里，或刚离开不到一秒——键盘收起比失去焦点晚一点） */
  editing: boolean;
}

/** 稳定的窗口大小：键盘弹起（正在输入时高度变小）不算窗口变了 */
export function nextStable(prev: StableSize | null, now: ViewportNow): StableSize {
  if (!prev || now.width !== prev.w || now.height >= prev.h) return { w: now.width, h: now.height };
  return now.editing ? prev : { w: now.width, h: now.height };
}

export interface StageLayout {
  scale: number;
  left: number;
  /** 舞台上沿（已经减去为了露出输入框往上挪的那一段） */
  top: number;
  /** 往上挪了多少（屏幕像素） */
  shift: number;
  /** 键盘上面还看得见的高度，换算成设计稿的像素（从舞台上沿起；没有键盘时是 768） */
  visible: number;
  keyboard: boolean;
  /**
   * 出血（8.1.6，docs/EMENU.md 第 15.2 节）：屏幕比设计稿多出来的那一圈，换算成设计稿的像素。
   * 4:3 且无安全区的屏都是 0；iPad Pro 11 英寸第一代（1194 × 834）无安全区时左右各约 37.75，
   * PWA 全面屏扣除状态栏 / Home 指示条后四边各自延伸到物理屏边，交互内容严丝合缝留在安全区内。
   */
  bleedX: number;
  bleedY: number;
  bleedLeft: number;
  bleedRight: number;
  bleedTop: number;
  bleedBottom: number;
  /** 当前为竖屏拿持（宽小于高） */
  portrait: boolean;
}

/** 键盘至少盖住这么多才算（浏览器地址栏收放、系统手势条的几十像素不算） */
const KEYBOARD_MIN = 80;

/**
 * 舞台的位置。focusBottom：输入框下沿在「没有往上挪」时离布局视口上沿多远（没有输入框为 null）。
 * safe：全面屏四边安全区（默认全 0，桌面与普通安卓平板计算与原逻辑逐像素一致）；非 0 时舞台缩放在安全区内居中，
 * 四边出血仍铺满整块物理屏幕，避免 iPad Pro 11 英寸（第一代）顶部状态栏和底部 Home 指示条压住按钮或翻页圆点。
 * 键盘盖住的部分 = 稳定高度 − 现在看得见的下沿；输入框在键盘下面时往上挪到它露出来（留 12 设计像素），最多挪键盘那么高。
 */
export function stageLayout(stable: StableSize, now: ViewportNow, focusBottom: number | null, safe: SafeInsets = ZERO_INSETS): StageLayout {
  const rawL = Math.max(0, safe.left);
  const rawR = Math.max(0, safe.right);
  const rawT = Math.max(0, safe.top);
  const rawB = Math.max(0, safe.bottom);
  const inL = rawL + rawR < stable.w ? rawL : 0;
  const inR = rawL + rawR < stable.w ? rawR : 0;
  const inT = rawT + rawB < stable.h ? rawT : 0;
  const inB = rawT + rawB < stable.h ? rawB : 0;
  const safeW = Math.max(1, stable.w - inL - inR);
  const safeH = Math.max(1, stable.h - inT - inB);
  const scale = Math.min(safeW / STAGE_W, safeH / STAGE_H);
  const left = inL + (safeW - STAGE_W * scale) / 2;
  const baseTop = inT + (safeH - STAGE_H * scale) / 2;
  const visibleBottom = Math.min(stable.h, now.visibleTop + Math.min(now.visibleHeight, now.height));
  const covered = stable.h - visibleBottom;
  const keyboard = now.editing && covered >= KEYBOARD_MIN;
  let shift = 0;
  if (keyboard && focusBottom !== null) shift = Math.max(0, Math.min(covered, focusBottom + 12 * scale - visibleBottom));
  const visible = keyboard ? Math.max(0, Math.min(STAGE_H, (visibleBottom - (baseTop - shift)) / scale)) : STAGE_H;
  const bleedLeft = scale > 0 ? Math.max(0, left / scale) : 0;
  const bleedRight = scale > 0 ? Math.max(0, (stable.w - (left + STAGE_W * scale)) / scale) : 0;
  const bleedTop = scale > 0 ? Math.max(0, baseTop / scale) : 0;
  const bleedBottom = scale > 0 ? Math.max(0, (stable.h - (baseTop + STAGE_H * scale)) / scale) : 0;
  return {
    scale,
    left,
    top: baseTop - shift,
    shift,
    visible,
    keyboard,
    bleedX: Math.max(bleedLeft, bleedRight),
    bleedY: Math.max(bleedTop, bleedBottom),
    bleedLeft,
    bleedRight,
    bleedTop,
    bleedBottom,
    portrait: stable.h > stable.w,
  };
}

// ───────────────────────── 翻页 ─────────────────────────

/** 拖过头的阻尼（苹果那种橡皮筋）：拖得越远走得越少，最多走到 size 的一半多一点 */
export function rubberBand(distance: number, size: number): number {
  if (distance <= 0) return 0;
  return (1 - 1 / ((distance * 0.55) / size + 1)) * size;
}

/** 拖动时页面走到哪：在第一页与最后一页之间跟手，出了两头带阻尼 */
export function dragPosition(base: number, dragged: number, count: number): number {
  const max = Math.max(0, count - 1) * STAGE_W;
  const x = base - dragged;
  if (x < 0) return -rubberBand(-x, STAGE_W);
  if (x > max) return max + rubberBand(x - max, STAGE_W);
  return x;
}

/** 松手时翻到第几页：拖过了五分之一屏，或者甩得够快（每毫秒 0.35 设计像素），就翻一页；一次最多翻一页 */
export function settlePage(from: number, moved: number, velocity: number, count: number): number {
  let target = from;
  if (moved > STAGE_W * 0.2 || velocity > 0.35) target = from + 1;
  else if (moved < -STAGE_W * 0.2 || velocity < -0.35) target = from - 1;
  return Math.max(0, Math.min(Math.max(0, count - 1), target));
}

// ───────────────────────── 菜品详情图片自适应 ─────────────────────────

/** 菜品详情简介卡片下沿（设计稿 y 坐标，贴底留 40） */
export const DETAIL_CARD_BOTTOM = 728;
/** 菜品详情简介卡片高度（设计稿原样 153 / 放大一档 200） */
export const DETAIL_CARD_H = { design: 153, big: 200 } as const;
/** 菜品详情前景主图的左右留边：让开放大档 42px 的上一道 / 下一道 / 关闭圆按钮（边界 76 / 948）并留 12px 间距 */
const DETAIL_STAGE_PAD_X = 88;
/** 菜品详情前景主图的上下留边：距顶栏下沿与简介卡片上沿各留 16px，避免压图 */
const DETAIL_STAGE_PAD_Y = 16;

interface DetailRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 菜品详情页里，简介卡片上方的安全展示区（相对顶栏下沿 headerH 的设计稿坐标）。
 * 无论「原样」还是「放大」档，菜品主图都严格落在该区域内，不与卡片及圆按钮重叠。
 */
export function detailPhotoStage(headerH: number, large: boolean): DetailRect {
  const cardH = large ? DETAIL_CARD_H.big : DETAIL_CARD_H.design;
  const cardTop = DETAIL_CARD_BOTTOM - headerH - cardH;
  return {
    x: DETAIL_STAGE_PAD_X,
    y: DETAIL_STAGE_PAD_Y,
    w: STAGE_W - DETAIL_STAGE_PAD_X * 2,
    h: Math.max(0, cardTop - DETAIL_STAGE_PAD_Y * 2),
  };
}

/**
 * 按图片原始宽高比等比自适应到卡片上方展示区（contain）：
 * 竖图、方图、横图与超宽图均完整显现且居中，不裁切、不拉伸，也不会落入下方简介卡片遮挡区。
 */
export function fitDetailPhoto(stage: DetailRect, naturalW: number, naturalH: number): DetailRect {
  if (stage.w <= 0 || stage.h <= 0 || naturalW <= 0 || naturalH <= 0) return stage;
  const scale = Math.min(stage.w / naturalW, stage.h / naturalH);
  const w = naturalW * scale;
  const h = naturalH * scale;
  return {
    x: stage.x + (stage.w - w) / 2,
    y: stage.y + (stage.h - h) / 2,
    w,
    h,
  };
}

// ───────────────────────── 竖向触控滚动白名单（2026-12-31 禁止整页上下滑动） ─────────────────────────

/** 触控链路上的轻量节点抽象（便于在无 DOM 的纯单测与浏览器中复用） */
export interface TouchScrollNode {
  editable: boolean;
  /** 显式标为可竖向滚动的局部容器（如 .emenu-scroll / data-emenu-scroll="y"）或 overflowY 为 auto / scroll */
  scrollableY: boolean;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * 判断一次单指竖向触控是否应放行浏览器默认滚动：
 * 仅当触控点落在输入框/选择框，或落在确实存在纵向溢出内容的内部滚动容器（订单抽屉、搜索结果、做法抽屉、选桌列表等）内时放行；
 * 主菜单画布、顶栏、封面与边缘留白区一律拦截，杜绝平板整页上下拖动或露出底部空白。
 */
export function shouldAllowVerticalTouchScroll(chain: readonly TouchScrollNode[]): boolean {
  for (const node of chain) {
    if (node.editable) return true;
    if (node.scrollableY && node.scrollHeight > node.clientHeight + 1) return true;
  }
  return false;
}
