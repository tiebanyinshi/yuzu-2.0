// UI 工作台的版面格式（8.1.1 起，docs/WORKBENCH_V811.md 第 3 节；小程序线照这一份写渲染组件，说明见 docs/STUDIO_MP.md）。
// 前后端共用：编辑器、平板、员工食堂、小程序、服务端读的都是这一份。
//
// 一份版面 = 一个界面（如平板电子菜单）的主题 + 每一屏的一列节点。节点按设计稿的像素摆（平板菜单是 1024×768，手机是 375 宽），
// 后面的盖在前面的上面。节点只有几种：框、矩形、椭圆、文字、图片、按钮、数据字段，以及「功能块」——各界面在代码里登记的、
// 带逻辑的那几块（菜单页、顶栏、语言切换……），设计师改它们放在哪、多大、长什么样，不改它们做什么。
//
// 8.1.2 加的（都是可选项，没写的照 8.1.1 的样子，旧版面一字不改照样能读）：
//   · 自动排列（layout）：框、屏可以「横排 / 竖排」（可换行），里面的节点按顺序排、不看 x / y；间距、内边距、对齐；
//   · 尺寸规则（sizing）：在自动排列里，宽、高可以「固定 / 撑满 / 跟内容」；
//   · 按钮（button）与点了做什么（action，只能从界面登记的动作里选）；数据字段（field，只能从界面登记的字段里选）；
//   · 屏的高度（height）：手机界面会往下滚，一屏多高由设计师定。
//
// 安全：版面里没有 HTML、CSS、脚本字符串；颜色只能是 #rrggbb(aa) 或主题色（$ink）；图片只能引用素材库里的图（按内容的摘要）；
// 功能块只能从界面登记的清单里选，属性按登记的格式核对。所以版面改得再乱也只是难看，不会注入脚本、不会把数据发到别处、
// 不会绕过下单逻辑。服务端存之前按这里的格式核对一遍，平板读到不认识的属性就忽略（新编辑器配旧平板也不白屏）。

import { z } from 'zod';
import { SHADOWS, STUDIO_LIMITS, STUDIO_SCHEMA, walkNodes } from './core';
import { EMENU_GRID_KEY_PATTERN } from '../emenu-grid';
import { EMENU_LOGO_RATIO, EMENU_LOGO_RATIO_V1 } from './emenu-templates';

// 不依赖 zod 的常数与小工具（格式版本、上限、投影、遍历、颜色）在 core.ts：员工食堂等只画版面的地方不用带上 zod；这里照旧都能取到
export { colorValue, isFlow, SHADOWS, STUDIO_LIMITS, walkNodes } from './core';

/** 颜色：#rrggbb、#rrggbbaa，或者主题色（$ink） */
export const ColorSchema = z.string().regex(/^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|\$[a-z][a-zA-Z0-9]{0,23})$/, '颜色写成 #RRGGBB 或主题色');
export type StudioColor = z.infer<typeof ColorSchema>;

const num = (min: number, max: number) => z.number().finite().min(min).max(max);
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, '节点编号只能是字母、数字、- 与 _');
/** 图片的裁切（8.4.x）：焦点（图上哪一点留在框里，百分比）与放大倍数（按框的比例裁，不拉伸） */
export const FocusSchema = z.object({ x: num(0, 100), y: num(0, 100) });
/** 菜单页的一页：「分类编号-第几页」（从 0 起；单独改过的页 pages、嵌在一页里的图都用它） */
export const PageKeySchema = z.string().regex(/^[0-9]{1,10}-[0-9]{1,3}$/, '页的编号不对');
/**
 * 跟着哪一种版式（店主 2026-12-19《工作台优化需求》第 4、5 条，docs/EMENU_STUDIO_1219.md 第 5 节）：11 种版式的名字、自定义版式的编号
 * （grid_…）或新增版式的编号（u…）。写了的图、字只画在用这一种版式的页里（每一页同一个位置），跟着那一页左右翻
 */
export const LayoutPinSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, '版式的编号不对');

const Base = {
  id: Id,
  name: z.string().max(40).default(''),
  x: num(-4096, 8192),
  y: num(-4096, 8192),
  w: num(0, 8192),
  h: num(0, 8192),
  rotate: num(-360, 360).default(0),
  opacity: num(0, 1).default(1),
  hidden: z.boolean().default(false),
  locked: z.boolean().default(false),
  /** 在自动排列的框（或屏）里：宽、高「固定 / 撑满 / 跟内容」（没写是两个都固定；自由摆放时不看这一项） */
  sizing: z.object({ w: z.enum(['fixed', 'fill', 'hug']).default('fixed'), h: z.enum(['fixed', 'fill', 'hug']).default('fixed') }).optional(),
};

const Box = {
  fill: ColorSchema.nullable().default(null),
  stroke: ColorSchema.nullable().default(null),
  strokeWidth: num(0, 40).default(0),
  radius: num(0, 4096).default(0),
  shadow: z.enum(SHADOWS).default('none'),
};

/** 文字的字体：zh / en 是主题里的中文、英文字体 */
export const TEXT_FONTS = ['zh', 'en'] as const;
/** 中英两份的文字（英文没填时显示中文） */
const Bilingual = (max: number) => z.object({ zh: z.string().max(max), en: z.string().max(max).default('') });
/** 字的样子：文字、按钮、数据字段共用 */
const TextStyle = {
  font: z.enum(TEXT_FONTS).default('zh'),
  size: num(4, 400).default(16),
  weight: z.union([z.literal(300), z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(900)]).default(400),
  color: ColorSchema.default('$ink'),
  align: z.enum(['left', 'center', 'right']).default('left'),
  valign: z.enum(['top', 'middle', 'bottom']).default('top'),
  /** 行高：字号的几倍 */
  lineHeight: num(0.5, 4).default(1.4),
  /** 字距：字号的几分之一（em） */
  letterSpacing: num(-0.5, 2).default(0),
  italic: z.boolean().default(false),
  underline: z.boolean().default(false),
};
/**
 * 文字框跟着字变大变小（店主 2026-12-15《工作台优化需求》第 2 条「文本框自适应」，docs/EMENU_STUDIO_1215.md 第 3 节）：
 * wh 宽高都跟着字（不自动换行，回车另起一行）；h 宽固定、高跟着字（到宽就换行）；没写是宽高都固定（8.1.1 原样，旧版面不变）。
 * 只管自由摆放的文字（自动排列里照「尺寸规则」）。x、y、w、h 存的是工作台里量到的中文那一份的框：读不懂这一项的地方
 * （退回旧版本、小程序线还没跟上的渲染）照这个框画，与现在看到的一样大
 */
export const TEXT_AUTO_SIZES = ['wh', 'h'] as const;
export const TextSchema = z.object({
  type: z.literal('text'),
  ...Base,
  text: Bilingual(STUDIO_LIMITS.text),
  ...TextStyle,
  fill: ColorSchema.nullable().default(null),
  autoSize: z.enum(TEXT_AUTO_SIZES).optional(),
  /** 只在菜单页的某一页（店主 2026-12-16，与图片的 page 一样，见 ImageSchema.page） */
  page: PageKeySchema.optional(),
  /** 只在用这一种版式的页（店主 2026-12-19，见 ImageSchema.onLayout） */
  onLayout: LayoutPinSchema.optional(),
});

/** 点了做什么：只能是界面登记的动作（打开哪一页、拨打门店电话……），arg 按登记核对 */
export const ActionSchema = z.object({ action: z.string().regex(/^[a-z][a-zA-Z0-9.]{0,47}$/, '动作的名字不对'), arg: z.string().max(80).default('') });
export type StudioAction = z.infer<typeof ActionSchema>;

/** 按钮：一个框里一行字，点了做登记的动作（没设动作的只是样子） */
export const ButtonSchema = z.object({
  type: z.literal('button'),
  ...Base,
  fill: ColorSchema.nullable().default('$ink'),
  stroke: ColorSchema.nullable().default(null),
  strokeWidth: num(0, 40).default(0),
  radius: num(0, 4096).default(8),
  shadow: z.enum(SHADOWS).default('none'),
  text: Bilingual(80),
  ...TextStyle,
  align: z.enum(['left', 'center', 'right']).default('center'),
  valign: z.enum(['top', 'middle', 'bottom']).default('middle'),
  action: ActionSchema.optional(),
});

/** 数据字段：显示界面登记的一项数据（门店名、营业时间、会员等级……），前后可以加字 */
export const FieldSchema = z.object({
  type: z.literal('field'),
  ...Base,
  field: z.string().regex(/^[a-z][a-zA-Z0-9.]{0,47}$/, '字段的名字不对'),
  prefix: Bilingual(40).default({ zh: '', en: '' }),
  suffix: Bilingual(40).default({ zh: '', en: '' }),
  ...TextStyle,
  fill: ColorSchema.nullable().default(null),
});

/** 矩形、圆形也能只在菜单页的某一页（店主 2026-12-16：分隔线、底块跟着那一页的字走，与图片的 page 一样） */
export const RectSchema = z.object({ type: z.literal('rect'), ...Base, ...Box, page: PageKeySchema.optional(), onLayout: LayoutPinSchema.optional() });
export const EllipseSchema = z.object({ type: z.literal('ellipse'), ...Base, ...Box, page: PageKeySchema.optional(), onLayout: LayoutPinSchema.optional() });

/** 图片：素材库里的图（素材的编号是图片内容的 SHA-256） */
export const ImageSchema = z.object({
  type: z.literal('image'),
  ...Base,
  asset: z.string().regex(/^[0-9a-f]{64}$/, '图片要从素材库里选'),
  fit: z.enum(['cover', 'contain', 'fill']).default('cover'),
  radius: num(0, 4096).default(0),
  fill: ColorSchema.nullable().default(null),
  action: ActionSchema.optional(),
  /** 裁切（8.4.x）：铺满（cover）时图上哪一点留在框里、放大多少；没写是正中、不放大 */
  focus: FocusSchema.optional(),
  zoom: num(1, 4).optional(),
  /**
   * 嵌在菜单页的某一页里（8.4.x 图片导入，docs/STUDIO_IMAGES.md）：「分类编号-第几页」（与 pages 的编号一样）。
   * 只有平板菜单「菜单页」这一屏最外层的图片能写；写了的只画在那一页里、跟着那一页左右翻，没写的照旧每一页都有。
   * 店主 2026-12-16 起文字、矩形、圆形也能写（PAGE_NODE_TYPES，docs/EMENU_STUDIO_1216.md 第 2 节）。
   * 退回旧版本时那边读到就忽略（每一页都画）
   */
  page: PageKeySchema.optional(),
  /**
   * 跟着一种版式（店主 2026-12-19《工作台优化需求》第 4、5 条「选定版式后还能新增图片、文字」，docs/EMENU_STUDIO_1219.md 第 5 节）：
   * 「版式」里选着整种版式时加的图、字写这一项——用这一种版式的每一页都在同一个位置画它、跟着那一页翻；别的版式的页没有。
   * 与 page 只写一个（只这一页写 page）。文字、矩形、圆形一样。退回旧版本时那边读到就忽略（每一页都画）
   */
  onLayout: LayoutPinSchema.optional(),
});

/** 功能块的属性：只能是简单的值，按界面登记的格式再核对 */
/** 组件的编号（8.1.2）：c- 开头 */
export const ComponentId = z.string().regex(/^c-[a-z0-9]{4,20}$/, '组件编号不对');
/**
 * 组件的实例（8.1.2）：屏上放的一个组件。位置、大小、转角、藏不藏、尺寸规则是实例自己的（透明度与组件的相乘），
 * 长什么样跟着组件——改了组件，各处的实例一起变。
 */
export const InstanceSchema = z.object({ type: z.literal('instance'), ...Base, component: ComponentId });

export const BlockPropValue = z.union([z.string().max(200), z.number().finite(), z.boolean()]);
export const BlockSchema = z.object({
  type: z.literal('block'),
  ...Base,
  block: z.string().regex(/^[a-z][a-zA-Z0-9.]{0,47}$/, '功能块的名字不对'),
  props: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,31}$/), BlockPropValue).default({}),
  /** 带图的功能块（起始页的氛围大图）的裁切（8.4.x）：与图片节点的一样 */
  focus: FocusSchema.optional(),
  zoom: num(1, 4).optional(),
});

export type StudioTextNode = z.infer<typeof TextSchema>;
export type StudioRectNode = z.infer<typeof RectSchema>;
export type StudioEllipseNode = z.infer<typeof EllipseSchema>;
export type StudioImageNode = z.infer<typeof ImageSchema>;
export type StudioBlockNode = z.infer<typeof BlockSchema>;
export type StudioButtonNode = z.infer<typeof ButtonSchema>;
export type StudioFieldNode = z.infer<typeof FieldSchema>;
export type StudioFrameNode = z.infer<typeof BaseFrameSchema> & { children: StudioNode[] };
export type StudioInstanceNode = z.infer<typeof InstanceSchema>;
export type StudioNode = StudioTextNode | StudioRectNode | StudioEllipseNode | StudioImageNode | StudioBlockNode | StudioButtonNode | StudioFieldNode | StudioFrameNode | StudioInstanceNode;

/**
 * 自动排列（框、屏都可以有）：free 自由摆放（按 x / y，8.1.1 的样子）；row 横排、column 竖排——里面的节点按先后排，不看 x / y。
 * wrap：横排放不下时换行（网格用「换行 + 每个一样宽」表达，不用 CSS 网格，小程序也照着排得出来）。
 * padding 是上、右、下、左；align 是另一个方向上怎么对齐（stretch：撑满）；justify 是排的方向上怎么分（between：两头对齐、中间平分）。
 */
export const LayoutSchema = z.object({
  mode: z.enum(['free', 'row', 'column']).default('free'),
  wrap: z.boolean().default(false),
  gap: num(0, 400).default(0),
  padding: z.tuple([num(0, 400), num(0, 400), num(0, 400), num(0, 400)]).default([0, 0, 0, 0]),
  align: z.enum(['start', 'center', 'end', 'stretch']).default('start'),
  justify: z.enum(['start', 'center', 'end', 'between']).default('start'),
});
export type StudioLayout = z.infer<typeof LayoutSchema>;

/** 框：里面的节点按框的左上角摆（或按 layout 自动排）；clip 时超出的部分不显示；有 action 的框整块能点（卡片、入口） */
const BaseFrameSchema = z.object({ type: z.literal('frame'), ...Base, ...Box, clip: z.boolean().default(false), layout: LayoutSchema.optional(), action: ActionSchema.optional() });
export const NodeSchema: z.ZodType<StudioNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    TextSchema,
    RectSchema,
    EllipseSchema,
    ImageSchema,
    BlockSchema,
    ButtonSchema,
    FieldSchema,
    InstanceSchema,
    BaseFrameSchema.extend({ children: z.array(NodeSchema).max(STUDIO_LIMITS.nodesPerScreen) }),
  ]),
) as z.ZodType<StudioNode>;

/** 组件（8.1.2）：设计师存下来的一块（框连着里面的也行），屏上放它的实例；里面不能有功能块 */
export const ComponentSchema = z.object({ name: z.string().trim().min(1).max(40), node: NodeSchema });

export const ScreenSchema = z.object({
  /** 这一屏的底色（null：用界面自己的底） */
  background: ColorSchema.nullable().default(null),
  /** 这一屏多高（手机界面往下滚；没写用界面登记的高） */
  height: num(100, 20000).optional(),
  /** 整屏自动排列（手机界面常用竖排：一段一段往下排） */
  layout: LayoutSchema.optional(),
  nodes: z.array(NodeSchema).max(STUDIO_LIMITS.nodesPerScreen),
});
export type StudioScreen = z.infer<typeof ScreenSchema>;

export const ThemeSchema = z.object({
  /** 主题色：键按界面登记（平板菜单是 ink、mute、tan……），值是 #rrggbb(aa) */
  colors: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,23}$/), z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/, '主题色写成 #RRGGBB')),
  /** 中文、英文字体：从界面登记的几种里选 */
  fonts: z.object({ zh: z.string().max(40), en: z.string().max(40) }),
});

// 员工食堂（柚子饭堂网页）的版面随网页在 8.2.47 停用：库里以前存的 canteen 版本照旧留着，工作台不再列、不再改
export const STUDIO_SURFACES = ['emenu', 'mp'] as const;
export type StudioSurface = (typeof STUDIO_SURFACES)[number];
export const STUDIO_SURFACE_LABELS: Record<StudioSurface, string> = { emenu: '平板电子菜单', mp: '微信小程序' };

/**
 * 卡片模板里一块在一档里的改动：只写改了的（没写的照登记的位置）。bottom 只给放大一档里「下沿贴线、往上长」的文字块
 * （照登记的那样往上长，挪的是下沿）；写了 y 的改成从上往下排。
 */
const SlotPatchSchema = z.object({
  x: num(-2048, 4096).optional(),
  y: num(-2048, 4096).optional(),
  w: num(4, 4096).optional(),
  h: num(4, 4096).optional(),
  bottom: num(-2048, 4096).optional(),
  /** 顶栏分类页签的间距（相邻两个分类中心之间，8.4.x 元素自由编辑，docs/STUDIO_FREE_EDIT.md） */
  gap: num(20, 400).optional(),
});

/**
 * 一块里面的一个元素（8.4.x 元素自由编辑，docs/STUDIO_FREE_EDIT.md）在一档里的改动：只写改了的。
 * 坐标、字号都是这一块里面的像素（放大一档整块放大以前的；两档写同一个数，平板上看到的就是按比例的）。
 * dx、dy 是从它原来排的位置挪了多少（挪它不推动旁边的元素）；w、h 是它自己的宽高（h 只在「固定高」时用）。
 */
const PartPatchSchema = z.object({
  dx: num(-1024, 1024).optional(),
  dy: num(-1024, 1024).optional(),
  w: num(4, 1024).optional(),
  h: num(4, 1024).optional(),
  size: num(4, 160).optional(),
  /** 行高：字号的几倍 */
  lh: num(0.5, 4).optional(),
  weight: z.union([z.literal(300), z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(900)]).optional(),
  /** 字距：字号的几分之一（em） */
  ls: num(-0.5, 2).optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  color: ColorSchema.optional(),
});
export type StudioPartPatch = z.infer<typeof PartPatchSchema>;
/** 加号跟随哪一行排（2026-12-31）：name 紧跟菜名（默认，与旧版一致）；price 紧跟价格（不随菜名长度、介绍行数错位） */
export const PlusAnchorSchema = z.enum(['name', 'price']);
export type StudioPlusAnchor = z.infer<typeof PlusAnchorSchema>;
/** 一个元素的改动：两档各自的；藏起来、锁定、固定高两档一起；加号还可选跟随位置 */
export const PartOverrideSchema = z.object({
  design: PartPatchSchema.optional(),
  big: PartPatchSchema.optional(),
  hidden: z.boolean().optional(),
  locked: z.boolean().optional(),
  fixedH: z.boolean().optional(),
  anchor: PlusAnchorSchema.optional(),
});
export type StudioPartOverride = z.infer<typeof PartOverrideSchema>;

/**
 * 卡片模板里一块的改动（8.1.2，平板菜单的 11 种版式）：原样、放大两档各自的位置大小，藏起来，照片的圆角。
 * 8.4.x（元素自由编辑）加的都是可选项（退回旧版本时那边读到就忽略）：里面每个元素各自的改动（parts）、层级（z，1 起，大的在上）、
 * 锁定、文字块「固定高」、照片的裁切焦点与放大
 */
export const SlotOverrideSchema = z.object({
  design: SlotPatchSchema.optional(),
  big: SlotPatchSchema.optional(),
  hidden: z.boolean().optional(),
  radius: num(0, 400).optional(),
  parts: z.record(z.string().regex(/^[a-z]{1,8}$/), PartOverrideSchema).optional(),
  z: z.number().int().min(1).max(99).optional(),
  locked: z.boolean().optional(),
  fixedH: z.boolean().optional(),
  focus: FocusSchema.optional(),
  zoom: num(1, 4).optional(),
  /**
   * 段间距（店主 2026-12-19《工作台优化需求》第 2、3 条，docs/EMENU_STUDIO_1219.md 第 3、4 节）：在登记的间距上多（少）多少，
   * 块里面的像素，两档一起（放大一档整块放大，间距跟着大）。菜名价格那一块是菜名、介绍、价格几段之间；竖排小标题是中文、英文两列之间。
   * 没写是 0（照登记的）；退回旧版本时那边读到就忽略
   */
  pgap: num(-40, 200).optional(),
});
export type StudioSlotOverride = z.infer<typeof SlotOverrideSchema>;
/** 卡片模板的块的编号、版式的名字（内置 11 种、grid_…、var_<基础版式>_u…、header） */
const SlotKey = z.string().regex(/^[a-z0-9][a-z0-9.]{0,15}$/);
const LayoutKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
/** 新增的版式（自定义版式，2026-12-15）的编号：u 开头 */
export const CustomLayoutId = z.string().regex(/^u[a-z0-9]{3,15}$/, '版式的编号不对');
/**
 * 新增的版式（店主 2026-12-15《工作台优化需求》第 4 条「新增版面功能」，docs/EMENU_STUDIO_1215.md 第 5 节）：上传版式文件或照现有的复制一份。
 * 在 11 种版式里的一种（base）上改出来的：几道菜、有哪几块跟着 base；各块的位置、大小、元素的样子存在 slots（格式与 templates 里一块的一样，
 * 只存与 base 登记的不一样的）。哪一页用它在单独改过的一页里记（PageOverrideSchema.variant）
 */
export const CustomLayoutSchema = z.object({ name: z.string().trim().min(1).max(16), base: LayoutKey, slots: z.record(SlotKey, SlotOverrideSchema) });
export type StudioCustomLayout = z.infer<typeof CustomLayoutSchema>;
/** 一份版面里最多新增多少种版式（照现有的复制、上传的，与新建的自定义版式各算各的） */
export const STUDIO_MAX_LAYOUTS = 40;
/** 自定义版式（2026-12-16）的编号：grid_几道_几张_排法_后缀（emenu-grid.ts） */
export const GridLayoutKey = z.string().regex(new RegExp(EMENU_GRID_KEY_PATTERN), '自定义版式的编号不对');
/**
 * 自定义版式（店主 2026-12-16「在版式模块允许自定义创建版式，版式支持自定义添加菜品数量，一个菜品允许添加 1–2 张图片」，
 * docs/EMENU_STUDIO_1216.md 第 6 节）：几道菜、每道几张图、怎么排写在编号里，各块默认在哪照编号算；这里只记设计师起的名字。
 * 挪过、改过的样子与 11 种版式一样存在 templates[编号]；哪一页用它在后台排页时选（数据库里这一页的版式就是这个编号）
 */
export const GridLayoutSchema = z.object({ name: z.string().trim().min(1).max(16) });
/**
 * 单独改过的一页（8.4.x，需求四）：编号是「分类编号-第几页」（从 0 起），记着改的时候是哪种版式——那一页后来换了版式就不再套用。
 * 只存与版式不一样的（slots 的格式与 templates 里一块的一样）。
 * variant（2026-12-15）：这一页用新增的哪一种版式（基础版式要与 layout 一样）；用了的这一页照那一种画，slots 是在它上面再单独改的
 */
export const PageOverrideSchema = z.object({ layout: LayoutKey, slots: z.record(SlotKey, SlotOverrideSchema), variant: CustomLayoutId.optional() });
export type StudioPageOverride = z.infer<typeof PageOverrideSchema>;
/** 一份版面最多单独改多少页 */
export const STUDIO_MAX_PAGES = 400;

/**
 * 每份菜单的氛围大图（店主 2026-12-16「氛围大图可以跟不同菜单在工作台里修改」，docs/EMENU_STUDIO_1216.md 第 3 节）：
 * 起始页（欢迎页）那张大图按菜单换——菜单编号 → 素材库里的图与它的裁切（焦点、放大，与图片节点的一样）。
 * 没写的菜单用后台「电子菜单 → 设置」里传的那张（默认），裁切照起始页「氛围大图」那一块上的。跟着版面存草稿、发布、回滚。
 * 退回旧版本时那边读到就忽略（每份菜单都用默认那张）
 */
export const MenuCoverSchema = z.object({
  asset: z.string().regex(/^[0-9a-f]{64}$/, '氛围大图要从素材库里选'),
  focus: FocusSchema.optional(),
  zoom: num(1, 4).optional(),
});
export type StudioMenuCover = z.infer<typeof MenuCoverSchema>;
/** 菜单的编号（emenu_menus.id） */
export const MenuIdKey = z.string().regex(/^[1-9][0-9]{0,9}$/, '菜单的编号不对');
/** 一份版面最多给多少份菜单单独设氛围大图 */
export const STUDIO_MAX_MENU_COVERS = 60;

/** 菜的三种状态（8.1.2，变体）：售罄、当前时段不可售、已下架——菜单页上照片、文字的样子 */
export const DISH_STATES = ['sold_out', 'closed', 'off'] as const;
export type StudioDishState = (typeof DISH_STATES)[number];
/** 照片上怎么写：居中两行（设计稿）、左上角小标签、只压暗不写字 */
export const DISH_STATE_STYLES = ['center', 'badge', 'dim'] as const;
/** 一种状态的样子：只存改过的项（没写的照设计稿） */
export const DishStateSchema = z.object({
  style: z.enum(DISH_STATE_STYLES).optional(),
  shade: ColorSchema.optional(),
  shadeOpacity: num(0, 0.9).optional(),
  textColor: ColorSchema.optional(),
  textOpacity: num(0.2, 1).optional(),
  grayscale: z.boolean().optional(),
});
export type StudioDishStateStyle = z.infer<typeof DishStateSchema>;

export const DocSchema = z.object({
  schema: z.literal(STUDIO_SCHEMA),
  surface: z.enum(STUDIO_SURFACES),
  theme: ThemeSchema,
  screens: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,23}$/), ScreenSchema),
  /** 卡片模板的改动（8.1.2）：templates[版式][块]，只存改过的；界面登记了模板的才有（平板菜单） */
  templates: z.record(LayoutKey, z.record(SlotKey, SlotOverrideSchema)).optional(),
  /** 单独改过的页（8.4.x，元素自由编辑）：页的编号 → 那一页与版式不一样的几块 */
  pages: z
    .record(PageKeySchema, PageOverrideSchema)
    .refine((o) => Object.keys(o).length <= STUDIO_MAX_PAGES, `最多单独改 ${STUDIO_MAX_PAGES} 页`)
    .optional(),
  /** 新增的版式（2026-12-15）：编号 → 名字、基础版式与各块的样子 */
  layouts: z
    .record(CustomLayoutId, CustomLayoutSchema)
    .refine((o) => Object.keys(o).length <= STUDIO_MAX_LAYOUTS, `最多新增 ${STUDIO_MAX_LAYOUTS} 种版式`)
    .optional(),
  /** 自定义版式（店主 2026-12-16）：编号 → 名字；几道、几张、怎么排在编号里。只有平板菜单有 */
  grids: z
    .record(GridLayoutKey, GridLayoutSchema)
    .refine((o) => Object.keys(o).length <= STUDIO_MAX_LAYOUTS, `最多新建 ${STUDIO_MAX_LAYOUTS} 种自定义版式`)
    .optional(),
  /** 每份菜单的氛围大图（店主 2026-12-16）：菜单编号 → 图与裁切；没写的菜单用后台设置里的那张。只有平板菜单有 */
  menuCovers: z
    .record(MenuIdKey, MenuCoverSchema)
    .refine((o) => Object.keys(o).length <= STUDIO_MAX_MENU_COVERS, `最多给 ${STUDIO_MAX_MENU_COVERS} 份菜单单独设氛围大图`)
    .optional(),
  /** 组件（8.1.2）：编号 → 名字与样子；屏上的实例按编号找 */
  components: z.record(ComponentId, ComponentSchema).optional(),
  /** 菜的几种状态的样子（8.1.2，变体）：只存改过的；与卡片模板一样只有平板菜单有 */
  dishStates: z.object({ sold_out: DishStateSchema.optional(), closed: DishStateSchema.optional(), off: DishStateSchema.optional() }).optional(),
});
export type StudioDoc = z.infer<typeof DocSchema>;

/** 旧格式的版面升到现在的格式（现在只有第 1 版：原样返回，只去掉不用的项）；认不出的抛错 */
export function upgradeStudioDoc(raw: unknown): unknown {
  const v = (raw as { schema?: unknown } | null)?.schema;
  if (v === STUDIO_SCHEMA) return refitLogo(dropRetiredKeys(raw));
  throw new Error(`版面格式第 ${String(v)} 版认不出来`);
}

/** 版面里存颜色的字段（ColorSchema 的几处）：主题色引用「$名字」只会出现在这些字段上 */
const COLOR_FIELDS = new Set(['fill', 'stroke', 'color', 'background', 'shade', 'textColor']);
const HEX_COLOR = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
/** 8.1.8 主题色 dot 的默认值，也是 8.1.9 起样式表里写死的小圆圈颜色（--em-dot） */
const RETIRED_DOT_DEFAULT = '#bf1d25';

/** 把颜色字段上的主题色引用 ref 换成颜色 to；没换到的原样返回（同一个对象） */
function swapColorRef(node: unknown, ref: string, to: string): unknown {
  if (Array.isArray(node)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < node.length; i++) {
      const next = swapColorRef(node[i], ref, to);
      if (next !== node[i]) (out ??= node.slice())[i] = next;
    }
    return out ?? node;
  }
  if (!node || typeof node !== 'object') return node;
  let out: Record<string, unknown> | null = null;
  for (const [k, v] of Object.entries(node)) {
    const next = COLOR_FIELDS.has(k) && v === ref ? to : swapColorRef(v, ref, to);
    if (next !== v) (out ??= { ...(node as Record<string, unknown>) })[k] = next;
  }
  return out ?? node;
}

/**
 * 去掉已经不用的项（读到就去掉，下次存的就没有了）：
 *   · 8.1.8 发布时平板菜单的主题色里有一项 dot（封面标题右下角小圆圈的颜色），8.1.9 起写死在样式表里——
 *     留着它，8.1.9 的核对不认（没有这个主题色），退回 8.1.7 时那边也不认（测试会话对 5fec3e3 的 P1，docs/EMENU.md 16.9）。
 *     8.1.8 的颜色选择器里也能选 dot（例如屏背景选了它）：去掉之前先把引用「$dot」的颜色字段换成当时存的颜色，
 *     不然 8.1.9 显示成样式表里的固定色、8.1.7 显示成透明（测试会话对 e2381e3 的 P2）。没有 dot 却还引用着的（8.1.9 候选读过又存的），
 *     换成 8.1.8 的默认色——与候选显示的一样。
 */
function dropRetiredKeys(raw: unknown): unknown {
  const d = raw as { surface?: unknown; theme?: { colors?: Record<string, unknown> } } | null;
  if (d?.surface !== 'emenu' || !d.theme || typeof d.theme !== 'object') return raw;
  const colors = d.theme.colors && typeof d.theme.colors === 'object' ? d.theme.colors : undefined;
  const hasDot = !!colors && 'dot' in colors;
  const saved = hasDot ? colors!.dot : undefined;
  const to = typeof saved === 'string' && HEX_COLOR.test(saved) ? saved : RETIRED_DOT_DEFAULT;
  const { theme, ...body } = d;
  const swapped = swapColorRef(body, '$dot', to);
  if (swapped === body && !hasDot) return raw;
  let nextTheme = theme;
  if (hasDot) {
    const { dot: _retired, ...rest } = colors!;
    nextTheme = { ...theme, colors: rest };
  }
  // 先摊开原来的，键的先后不变
  return { ...d, ...(swapped as object), theme: nextTheme };
}

/**
 * 顶栏字标换成品牌部给的原图（2026-12-12，宽高比 827 : 155；原来的矢量 79.809 : 15.441，docs/EMENU_STUDIO_1212.md 第 2 节）：
 * 工作台里拉过字标大小的版面（templates.header.logo 的原样 / 放大一档存着宽、高）按原来的比例存的，读到时照高重算宽——
 * 字标按高缩放，左上角不动、往右多出一点，字形不变形；不重算的话核对「只能等比缩放」不过，存不进、平板退回默认版面。
 * 已经是新比例的不动（读几遍都一样）。
 */
function refitLogo(raw: unknown): unknown {
  const d = raw as { surface?: unknown; templates?: Record<string, Record<string, Record<string, unknown>> | undefined> } | null;
  const logo = d?.surface === 'emenu' ? d.templates?.header?.logo : undefined;
  if (!logo || typeof logo !== 'object') return raw;
  let next: Record<string, unknown> | null = null;
  for (const mode of ['design', 'big'] as const) {
    const p = logo[mode] as { w?: unknown; h?: unknown } | undefined;
    if (!p || typeof p !== 'object' || typeof p.w !== 'number' || typeof p.h !== 'number' || !(p.h > 0)) continue;
    if (Math.abs(p.w / p.h / EMENU_LOGO_RATIO_V1 - 1) > 0.02) continue;
    (next ??= { ...logo })[mode] = { ...p, w: Math.round(p.h * EMENU_LOGO_RATIO * 10) / 10 };
  }
  if (!next) return raw;
  return { ...d, templates: { ...d!.templates, header: { ...d!.templates!.header, logo: next } } };
}

/** 一份版面里用到的素材（按出现的先后，不重复；组件里的也算） */
export function docAssets(doc: StudioDoc): string[] {
  const out = new Set<string>();
  for (const s of Object.values(doc.screens)) walkNodes(s.nodes, (n) => n.type === 'image' && out.add(n.asset));
  for (const c of Object.values(doc.components ?? {})) walkNodes([c.node], (n) => n.type === 'image' && out.add(n.asset));
  // 每份菜单的氛围大图（2026-12-16）
  for (const c of Object.values(doc.menuCovers ?? {})) out.add(c.asset);
  return [...out];
}
