// 桌台批量导入（店主 2026-12-11：后台「餐饮 → 桌台」新建桌台旁边加批量导入，「下载模板」就是门店给的《桌台列表导入表格》）。
// 下载模板 → 选 Excel（.xlsx）或 CSV → 预览逐行核对 → 导入；有一行不对整份不写，报第几行哪里不对。
// 模板四列照门店的表：桌台号、桌台类型、消费分区、标准用餐人数。落到桌台的：
//   · 桌台号 → 桌号（必填，最多 12 字，不能与已有的、表里别的行重名，不分大小写）；
//   · 桌台类型 → 包房房型：写房型名（「桌台」页上面「包房房型」里的）就是挂这个房型的包房；空着或写「散台」「大厅」这类就不是包房；
//     别的字一律报错（不猜：认错了包房，低消就不对）；
//   · 消费分区 → 分区（「餐饮设置 → 分区」）：空着为不分区；列表里没有的导入时加进列表（与「新建桌台」一样），停用的分区不行；
//   · 标准用餐人数 → 座位（1–99，开台时人数默认按它）：空着按 4。
// 已经有、而且四样都一样的桌算「已有，不变」，不重复建：没收到结果的那一次，原样再导一次就行；已有但不一样的报错（在列表里改）。

import type { TablesAdmin } from './dining';

/** 模板的四列（门店给的表，照原样） */
export const TABLE_IMPORT_COLUMNS = ['桌台号', '桌台类型', '消费分区', '标准用餐人数'] as const;
export type TableImportColumn = (typeof TABLE_IMPORT_COLUMNS)[number];

/** 表头的别的写法（门店自己改过表头的也认） */
export const TABLE_IMPORT_ALIASES: Record<TableImportColumn, readonly string[]> = {
  桌台号: ['桌台号', '桌号', '桌台', '桌台名称', '桌名'],
  桌台类型: ['桌台类型', '类型', '包房房型', '房型'],
  消费分区: ['消费分区', '分区', '区域', '桌台区域'],
  标准用餐人数: ['标准用餐人数', '用餐人数', '座位', '座位数', '人数'],
};

/** 桌台类型写这些（或空着）就是不是包房 */
export const TABLE_IMPORT_PLAIN_TYPES = ['散台', '散桌', '大厅', '普通', '不是包房', '无'] as const;

/** 标准用餐人数空着按几位 */
export const TABLE_IMPORT_DEFAULT_SEATS = 4;

/** 一份最多几行 */
export const MAX_TABLE_IMPORT_ROWS = 500;

/** 下载的模板文件名 */
export const TABLE_IMPORT_TEMPLATE_FILE = '桌台列表导入表格.xlsx';

export interface TableImportFile {
  fileName: string;
  csv?: string;
  xlsxBase64?: string;
}

export interface TableImportRow {
  /** 文件里的第几行（表头是它上面那一行） */
  row: number;
  name: string;
  /** 分区名（空为不分区） */
  area: string;
  seats: number;
  roomTypeId: number | null;
  /** 挂的房型名（不是包房为空） */
  roomTypeName: string | null;
  /** 新建；已经有一张一样的（不变） */
  action: 'create' | 'unchanged';
  /** 这一行的分区不在分区列表里，导入时加进去 */
  newZone: boolean;
}

export interface TableImportIssue {
  row: number;
  message: string;
}

export interface TableImportPreview {
  fileName: string;
  rowCount: number;
  createCount: number;
  unchangedCount: number;
  /** 导入时要加进分区列表的分区 */
  newZones: string[];
  rows: TableImportRow[];
  issues: TableImportIssue[];
}

export interface TableImportResult {
  created: number;
  unchanged: number;
  newZones: string[];
  admin: TablesAdmin;
}
