// 门店正式表《汤崎技师项目1.xlsx》（店主 2026-12-08 发来，技师项目与提成 12.08 第 3 批，docs/TECH_COMMISSION_1208.md 第 6 节）。
// 一行一个项目：名称、分类、时长（分钟）、钟型、专业价、资深价（分；只有一档的资深为 null）。名称按表里的原文去掉首尾与多余的空格。
// 「按正式表核对项目」用它：已有的项目只改名称以外的分类、时长、钟型（价格不动，TK15）；系统里没有的按表里的价格新建。
// 表里两处按店主定的默认：「古法艾灸」分类写成「中医师」按「中医」，「伊索清颜修面护理」没有时长和价格、不新建，列为待补（TK16）。

import type { ClockKind } from './catalog';

export interface OfficialItem {
  name: string;
  category: string;
  minutes: number | null;
  clockKind: ClockKind | null;
  /** 专业价（分）；表里没写为 null */
  professional: number | null;
  /** 资深价（分）；只有一档的为 null */
  premium: number | null;
  /** 表里与系统对不上、按店主默认处理的地方 */
  note: string;
}

type Row = [string, string, number | null, ClockKind | null, number | null, number | null];
const ROWS: Row[] = [
  ['瑞典式深度舒压SPA', 'SPA身体', 70, 'single', 59900, 69900],
  ['夏威夷海浪式Lomilomi', 'SPA身体', 90, 'double', 69900, 79900],
  ['暖晶安睡疗愈SPA', 'SPA身体', 90, 'double', 79900, 89900],
  ['颂钵--脉轮疗愈SPA', 'SPA身体', 90, 'double', 99900, 109900],
  ['巴厘岛双栖悦享SPA', 'SPA身体', 70, 'single', 129900, 149900],
  ['瑞典式深度舒压 | 净颜SPA', 'SPA身体', 90, 'double', 79900, 99900],
  ['海蓝之谜清洁面部护理', 'SPA面护', 60, 'single', 80000, 90000],
  ['海蓝之谜水润面部护理', 'SPA面护', 60, 'single', 140000, 150000],
  ['海蓝之谜透亮焕肤面部护理', 'SPA面护', 80, 'double', 160000, 170000],
  ['海蓝之谜抗衰面部护理', 'SPA面护', 90, 'double', 200000, 250000],
  ['法尔曼清洁护理', 'SPA面护', 50, 'single', 70000, 80000],
  ['法尔曼水润护理', 'SPA面护', 60, 'single', 100000, 110000],
  ['法尔曼焕颜亮白护理', 'SPA面护', 70, 'single', 120000, 130000],
  ['法尔曼胶原再生护理', 'SPA面护', 90, 'double', 280000, 300000],
  ['伊索平衡清洁面部护理', 'SPA面护', 45, 'single', 50000, 60000],
  ['伊索水润保湿面部护理', 'SPA面护', 60, 'single', 60000, 70000],
  ['伊索焕亮面部护理', 'SPA面护', 60, 'single', 70000, 80000],
  ['伊索抗衰面部护理', 'SPA面护', 80, 'double', 90000, 100000],
  ['法尔曼水润眼部护理', 'SPA面护', 30, 'single', 50000, 60000],
  ['法尔曼胶原眼部护理', 'SPA面护', 40, 'single', 70000, 80000],
  ['法尔曼水润手护', 'SPA面护', 30, 'single', 50000, 60000],
  ['卡诗双重洗护', '头疗', 40, 'single', 30000, 40000],
  ['卡诗头皮养护', '头疗', 50, 'single', 40000, 50000],
  ['卡诗发质养护', '头疗', 60, 'single', 60000, 70000],
  ['卡诗黑钻头疗', '头疗', 70, 'single', 90000, 100000],
  ['卡诗尊享头疗', '头疗', 80, 'double', 110000, 120000],
  ['卡诗发质清洁（坐洗）', '头疗', 30, 'single', 20000, null],
  ['卡诗深层护发（坐洗）', '头疗', 40, 'single', 30000, null],
  ['古法中式', '康养', 60, 'single', 49900, 59900],
  ['瑜伽泰式', '康养', 60, 'single', 59900, 69900],
  ['经络精油理疗', '康养', 60, 'single', 69900, 79900],
  ['足部疗愈', '足部疗愈', 40, 'single', 30000, 40000],
  ['伊索足浴', '伊索足浴', 60, 'single', 50000, 60000],
  ['腿部经络疏通', '足疗采耳', 45, 'single', 30000, 40000],
  ['精致修脚', '足疗采耳', 45, 'single', 30000, null],
  ['头肩颈深度舒压', '足疗采耳', 45, 'single', 30000, 40000],
  ['匠心采耳静心体验', '足疗采耳', 45, 'single', 30000, 40000],
  ['耳道奢养疗愈', '足疗采耳', 60, 'single', 50000, 60000],
  ['眼部焕活热石疗法', '足疗采耳', 60, 'single', 30000, 40000],
  ['手部精致护理', '足疗采耳', 45, 'single', 30000, 40000],
  ['采耳瑜伽拉伸', '足疗采耳', 60, 'single', 50000, 60000],
  ['精致玉足护理', '足疗采耳', 45, 'single', 50000, 60000],
  ['伊索清颜修面护理', '足疗采耳', null, null, null, null],
  ['茱莉蔻玫瑰护理', '助浴', 45, 'single', 40000, null],
  ['茱莉蔻柑橘护理', '助浴', 45, 'single', 40000, null],
  ['茱莉蔻薰衣草身体护理', '助浴', 45, 'single', 40000, null],
  ['茱莉蔻玫瑰抗衰护理', '助浴', 45, 'single', 40000, null],
  ['法尔曼水润身体护理', '助浴', 60, 'single', 80000, null],
  ['法尔曼护理套餐', '助浴', 90, 'double', 120000, null],
  ['土耳其泡泡浴', '助浴', 60, 'single', 50000, null],
  ['十二经络疏通调理', '中医', 90, 'double', 70000, null],
  ['拔罐', '中医', 30, 'single', 30000, 40000],
  ['刮痧', '康养', 30, 'single', 30000, 40000],
  ['古法艾灸', '中医', 30, 'single', 30000, 40000],
  ['非遗搓澡', '助浴', 45, 'single', 30000, null],
  ['泰式私汤药浴(女宾)', '助浴', 30, 'single', 30000, null],
  ['SPA泡浴(女宾)', '助浴', 30, 'single', 30000, null],
];

const NOTES: Record<string, string> = {
  古法艾灸: '正式表分类写的「中医师」，按「中医」（TK16）',
  伊索清颜修面护理: '正式表没有时长和价格，待补（TK16）',
};

export const TANGQI_ITEMS: readonly OfficialItem[] = ROWS.map(([name, category, minutes, clockKind, professional, premium]) => ({
  name,
  category,
  minutes,
  clockKind,
  professional,
  premium,
  note: NOTES[name] ?? '',
}));

/** 正式表的分类顺序（默认的数字快捷键 1–9 按这个顺序） */
export const TANGQI_CATEGORIES: readonly string[] = ['SPA身体', 'SPA面护', '头疗', '康养', '足部疗愈', '伊索足浴', '足疗采耳', '助浴', '中医'];

/** 名称比对时不管空格、全角半角括号与竖线两边的空格 */
export const officialNameKey = (name: string) => name.replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')').toLowerCase();

/** 核对的一行：same 已一致、update 要改分类 / 时长 / 钟型、create 系统里没有要新建、skip 不处理（缺资料、同名几个、价目表管的） */
export interface OfficialPlanRow {
  name: string;
  category: string;
  minutes: number | null;
  clockKind: ClockKind | null;
  professional: number | null;
  premium: number | null;
  action: 'same' | 'update' | 'create' | 'skip';
  itemId: number | null;
  /** 系统里现在的名字（对上了的） */
  itemName: string | null;
  /** 要改的几样，写成「分类 头疗 → SPA面护」这样 */
  changes: string[];
  note: string;
}

export interface OfficialPlan {
  rows: OfficialPlanRow[];
  counts: Record<OfficialPlanRow['action'], number>;
  /** 生效时带回：预览以后项目被改过、计划不一样了就拒绝，请重新核对 */
  planHash: string;
  /** 上一次套用（没有为 null） */
  lastApplied: { at: string; staffName: string; updated: number; created: number } | null;
}

export interface OfficialApplyResult {
  updated: number;
  created: number;
  plan: OfficialPlan;
  /** 同一个操作编号原样重提，拿回的是第一次的结果 */
  replayed: boolean;
}
