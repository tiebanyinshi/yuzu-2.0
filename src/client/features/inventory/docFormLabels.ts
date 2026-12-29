import type { InvDocType } from '@shared/inventory';

// ───────────────────────── 每类单据的说明 ─────────────────────────

export const INTRO: Record<InvDocType, string> = {
  opening: '开始用系统管库存时仓里实际有多少：经确认后是这项物料库存流水的起点；每项物料只能录入一次。',
  receipt: '按实际合格数量入库。拒收部分不入库、不形成货款；未到的货不能提前入库。',
  issue: '仓库登记领给哪个部门、谁来领：总仓出、进这个部门的小仓（当面交接即生效）；部门在「部门资产」签收，有差异写明。',
  issue_return: '部门小仓把没用完的东西退回总仓，关联原领料单：部门小仓出、总仓进。',
  direct_use: '总仓的东西直接在仓库区域用掉。领给部门的东西由部门在「部门资产」登记耗用。',
  damage: '已知损坏单独登记并注明原因；与盘点差异分开处理。',
  count: '先记下账面数，再填实盘数。差异先叫「待核差异」，负责人确认后才调整库存。',
  supplier_return: '已验收入库后退回供应商，关联原收货单，同时扣减库存与该批货款。',
  // 调出、调入由「调拨」生成，不在这里新建（8.0.22）
  transfer_out: '门店间调拨的调出：在「调拨」里新建，调出仓扣减、记在途。',
  transfer_in: '门店间调拨的调入：在「调拨」里按实收登记，调入仓增加。',
};

/** 本部门小仓的说明（v0.7.11） */
export const DIRECT_INTRO =
  '库管入库：没有采购单的到货直接入库（直接选物料、填数量，照票据填价；看不到价格的不用填，按参考价记账），其余与收货入库一样：按合格数量入库、挂账供应商记应付、现付的货款走报销。之后可以在单据上「补采购单」。';

export const URGENT_INTRO = '急采：没有采购单、临时给部门买的东西，由采购登记。合计不超过急采上限；提交后按金额分级审批，批了以后仓库到部门验收、进部门小仓，之后补采购单（提交即确认）。';

export const DEPT_INTRO: Partial<Record<InvDocType, string>> = {
  direct_use: '用掉的在后面填数量，没用的不用管。耐用的东西和商品不在这里填。',
  damage: '坏了、丢了的在后面填数量，写明原因；报损要负责人确认。',
  count: '本部门小仓的盘点：差异由部门自己管，提交即生效，差异原因默认「耗用」（客用、日耗品用掉的）。',
  opening: '本部门小仓现有的存货：每项物料只能录入一次初始库存，要负责人确认。',
};

export const QTY_LABEL: Partial<Record<InvDocType, string>> = {
  opening: '初始库存数量',
  issue: '领料数量',
  issue_return: '退回数量',
  direct_use: '耗用数量',
  damage: '报损数量',
  supplier_return: '退货数量',
};

export const OUTBOUND: InvDocType[] = ['issue', 'direct_use', 'damage', 'supplier_return'];

/** 表头备注框占的列数：让每类单据的表头刚好排满 */
export const NOTE_SPAN: Record<InvDocType, string> = {
  opening: 'lg:col-span-3',
  count: 'lg:col-span-3',
  direct_use: 'lg:col-span-4',
  damage: 'col-span-2 lg:col-span-3',
  receipt: 'sm:col-span-2 lg:col-span-4',
  transfer_out: 'lg:col-span-3',
  transfer_in: 'lg:col-span-3',
  issue: 'sm:col-span-2 lg:col-span-4',
  issue_return: 'sm:col-span-2 lg:col-span-4',
  supplier_return: 'sm:col-span-2 lg:col-span-1',
};
