// 单据清单的一行（2026-12-24）：电脑上几列排成一行，手机上单号和状态同一行、摘要与金额各占整行。
// 以前手机上只写「两列」、让格子自己往里填：摘要是一整句不折行的长字，占满第二列，把单号那一列挤到只剩十几像素，
// 单号和摘要叠在一起（采购需求单、合同、询价、急采、小仓单据都这样）。新写的单据清单用这一份。
// 用法：这一行写 cn('grid', DOC_ROW.grid, 'md:grid-cols-[150px_minmax(0,1fr)_120px_minmax(96px,auto)]')，
// 电脑上最后一列写 minmax(最小宽度,auto)，不写 auto：每一行各算各的宽度，只写 auto 时上下几行的列对不齐。

/** 从 md 起排成一行 */
export const DOC_ROW = {
  grid: 'grid-cols-[auto_minmax(0,1fr)]',
  /** 摘要：手机上占整行 */
  summary: 'col-span-2 min-w-0 md:col-span-1',
  /** 金额：手机上占整行、靠右 */
  amount: 'col-span-2 text-right md:col-span-1',
  /** 状态：手机上在单号右边 */
  status: 'col-start-2 row-start-1 flex flex-wrap items-center justify-end gap-1.5 md:col-auto md:row-auto',
} as const;

/**
 * 列多的（库存单据、采购单，六列）从 xl 起才排成一行：1024 宽时左边菜单占去 212，六列一排，摘要只剩几十像素。
 * 金额、到货、状态几格包在 tail 里：窄时一起排在单号右边，xl 起这一层不占位（contents），几格各进各的列。
 */
export const DOC_ROW_WIDE = {
  grid: DOC_ROW.grid,
  summary: 'col-span-2 min-w-0 xl:col-span-1',
  tail: 'col-start-2 row-start-1 flex items-center justify-end gap-x-4 xl:contents',
} as const;
