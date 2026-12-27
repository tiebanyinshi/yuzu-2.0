// 工作台的目标设备（8.4.x 品牌部《电子菜单工作台需求汇总》第 1 条，docs/STUDIO_DEVICE.md）。
//
// 平板电子菜单的版面一直按 1024 × 768 的设计稿坐标写（存的版面、11 种版式、平板的渲染都按它），整页等比缩放到屏幕，
// 屏幕比 4:3 宽出来的那一圈是「出血」（底色、压暗层、大图铺过去，docs/EMENU.md 第 15.2 节）。
// 品牌部与门店电子菜单的统一目标设备是 Apple iPad Pro 11 英寸（第一代，2018；店主 2026-12-27 确认，docs/DEVICES.md DV10）：
// 2388 × 1668 实际像素、264 ppi（网页看到的是 1194 × 834、2 倍）。
// 坐标系不改（改了旧版面全部跑位），工作台改成按目标设备的整块屏幕画：设计稿 4:3 那一块按平板上同样的倍数放、两边的出血一起画出来，
// 所以画布上看到的就是这台平板上看到的（1:1）。这里只有算术，前后端、单测共用。

/** 设计稿的大小（与 EMENU_SURFACE.size、平板舞台 STAGE_W / STAGE_H 一致） */
export const EMENU_DESIGN = { w: 1024, h: 768 } as const;

export interface EmenuDevice {
  key: string;
  label: string;
  /** 屏幕的实际像素（横屏） */
  px: { w: number; h: number };
  /** 每英寸像素 */
  ppi: number;
  /** 浏览器的像素倍数（网页的 1 像素是几个实际像素） */
  dpr: number;
}

/** 可选的目标设备：第一个是默认（Apple iPad Pro 11 英寸第一代，2388 × 1668 · 264 ppi） */
export const EMENU_DEVICES: readonly EmenuDevice[] = [
  { key: 'tab11', label: 'iPad Pro 11 英寸（第一代）', px: { w: 2388, h: 1668 }, ppi: 264, dpr: 2 },
  { key: 'mi124', label: '小米平板 6S Pro 12.4', px: { w: 3048, h: 2032 }, ppi: 295, dpr: 2.25 },
  { key: 'ipad43', label: '4:3 平板（设计稿原比例）', px: { w: 2048, h: 1536 }, ppi: 264, dpr: 2 },
];

export const DEFAULT_EMENU_DEVICE = EMENU_DEVICES[0]!;

export const emenuDevice = (key: string | null | undefined): EmenuDevice => EMENU_DEVICES.find((d) => d.key === key) ?? DEFAULT_EMENU_DEVICE;

export interface DeviceStage {
  /** 网页看到的屏幕大小（实际像素 ÷ 倍数） */
  css: { w: number; h: number };
  /** 设计稿放大几倍铺到屏幕上（与平板舞台 stageLayout 一样：取宽、高两个比例里小的那个） */
  scale: number;
  /** 出血（设计稿的像素）：左右各 x、上下各 y */
  bleed: { x: number; y: number };
  /** 整块屏幕折成设计稿的像素有多大（设计稿 + 两边出血） */
  frame: { w: number; h: number };
  /** 设计稿的 1 像素在这台平板上是几个实际像素 */
  devicePerDesign: number;
}

/** 这台设备上舞台怎么摆（只算横屏） */
export function deviceStage(d: EmenuDevice): DeviceStage {
  const css = { w: d.px.w / d.dpr, h: d.px.h / d.dpr };
  const scale = Math.min(css.w / EMENU_DESIGN.w, css.h / EMENU_DESIGN.h);
  const bleed = { x: (css.w / scale - EMENU_DESIGN.w) / 2, y: (css.h / scale - EMENU_DESIGN.h) / 2 };
  return {
    css,
    scale,
    bleed,
    frame: { w: EMENU_DESIGN.w + 2 * bleed.x, h: EMENU_DESIGN.h + 2 * bleed.y },
    devicePerDesign: scale * d.dpr,
  };
}

/** 设计稿里的一个框在这台平板上的实际像素位置（从屏幕左上角量，取整） */
export function devicePx(d: EmenuDevice, b: { x: number; y: number; w: number; h: number }): { x: number; y: number; w: number; h: number } {
  const st = deviceStage(d);
  const k = st.devicePerDesign;
  return { x: Math.round((b.x + st.bleed.x) * k), y: Math.round((b.y + st.bleed.y) * k), w: Math.round(b.w * k), h: Math.round(b.h * k) };
}

/** 设备的一行说明：「11 寸平板 · 2388 × 1668 · 264 ppi」 */
export const deviceLabel = (d: EmenuDevice) => `${d.label} · ${d.px.w} × ${d.px.h} · ${d.ppi} ppi`;

/**
 * 一张图放进一个框里在这台平板上要放大几倍（实际像素 ÷ 图的像素）：大于 1 是把图拉大了。
 * cover（铺满裁掉多的）按宽、高里放得多的那一边算，contain 按少的那一边，fill 按两边里大的；zoom 是裁切的放大。
 */
export function imageUpscale(d: EmenuDevice, img: { w: number; h: number }, box: { w: number; h: number }, fit: 'cover' | 'contain' | 'fill' = 'cover', zoom = 1): number {
  if (img.w <= 0 || img.h <= 0) return 0;
  const sx = box.w / img.w;
  const sy = box.h / img.h;
  const s = fit === 'contain' ? Math.min(sx, sy) : Math.max(sx, sy);
  return s * zoom * deviceStage(d).devicePerDesign;
}
