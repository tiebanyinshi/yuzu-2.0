// ERP 单据「结果待确认」的查回与确认作废（v0.7.8，修正 v0.7.7）：费用报销、备用金打款与退回补付、部门需求单；
// v0.7.12 起还有核销、供应商退款、批量导入；v0.7.13 起还有对账登记；v0.7.22 起还有供应商付款与期初未付登记；后台的空间台账导入（v0.7.14）、模拟刷卡（v0.7.17）也借用这一套。
//
// 页面提交前把操作编号和原请求存在本机（读回核对，存不了就不发请求）；断网或超时后：
//   · 查回：按编号只读查询。查不到不能断定没有登记（原请求可能还在路上或在等锁）；
//   · 按原内容重新提交：同一编号，服务端保证只登记一次；
//   · 确认作废：服务端登记「编号 + 原业务类型」的作废，原请求之后即使到达也整笔回滚，然后才允许重新填写。
// 作废按原业务类型的登记权限检查，只拦同类型的原请求（与会员记账、前台一致，见 lib/fences.ts）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ERP_OP_TYPES, type ErpOpLookup, type ErpOpType } from '@shared/erp';
import { can, type Permission } from '@shared/permissions';
import type { Db } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps } from '../lib/context';
import { todayIn } from '../lib/dates';
import { conflict, forbidden } from '../lib/errors';
import { resolveScheduleAccess } from './oa/schedule-grants';
import {
  erpP2OpRef,
  isErpP2Op,
  approvalOpRef,
  benefitUseOpRef,
  contractOpRef,
  countCardOpRef,
  memberCardOpRef,
  couponOpRef,
  platformOpRef,
  deviceOpRef,
  fenceKey,
  gradeOpRef,
  isCouponOp,
  isContractOp,
  isCountCardOp,
  isApprovalOp,
  isDeviceOp,
  isFenced,
  isMemberFormOp,
  isMemberOp,
  isPaymentFlowOp,
  isPlatformOp,
  memberFormOpRef,
  memberOpRef,
  paymentFlowOpRef,
  trialOpRef,
} from '../lib/fences';
import { parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';

/** 成本卡的建卡、出单、删除：四个板块之一或「成本卡：全部」（迁移 883 起按板块分） */
const COST_CARD_PERMS: readonly Permission[] = ['costcard.dining', 'costcard.ent', 'costcard.kangmei', 'costcard.daily', 'costcard.all'];

export const erpOpAbandoned = () => conflict('OP_ABANDONED', '这笔已确认作废，没有登记；如仍需办理，请重新填写后提交');

/** 登记（也就是作废）要的权限：与原来的提交接口一致 */
const WRITE: Record<ErpOpType, Permission[]> = {
  customer_note: ['customer.operate'],
  customer_binding_request: ['customer.operate'],
  customer_binding_review: ['customer.manage'],
  customer_credit_claim: ['customer.operate'],
  customer_credit_review: ['customer.manage'],
  customer_target: ['customer.manage'],
  expense_claim: ['expense.manage'],
  petty_advance: ['petty.manage'],
  petty_settlement: ['petty.manage'],
  purchase_request: ['request.create'],
  ap_offset: ['payable.manage'],
  supplier_refund: ['payable.manage'],
  erp_import: ['inventory.master', 'payable.manage'],
  // 对账登记（v0.7.13）：月结由对账付款，按批次由采购经办或对账付款；接口里按种类再核对一次
  supplier_recon: ['payable.manage', 'purchase.manage'],
  supplier_recon_void: ['payable.manage', 'purchase.manage'],
  board_release: ['board.submit', 'board.review'],
  // 空间台账导入（v0.7.14）：店主、店总（与后台「客房」同一组权限）
  space_import: ['settings.manage', 'catalog.manage'],
  // 手牌按规则批量添加：与生成接口一致
  hand_tag_generate: ['frontdesk.tags'],
  // 模拟刷卡（v0.7.17）：与上报接口一致
  location_report: ['location.report'],
  // 券与会员权益（v0.7.20）：与各自的提交接口一致
  coupon_template: ['coupon.manage'],
  coupon_rule: ['coupon.manage'],
  coupon_batch: ['coupon.manage'],
  coupon_campaign: ['coupon.manage'],
  // 生成礼品卡（8.1.40）：与生成接口一致（管券的）
  gift_card_batch: ['coupon.manage'],
  coupon_issue: ['coupon.issue'],
  // 硬件连接（v0.7.21）
  device_create: ['device.manage'],
  device_job: ['device.test'],
  // 供应商付款、期初未付登记（v0.7.22）
  payment: ['payable.manage'],
  opening_payable: ['payable.manage'],
  // 手动调整会员档阶（v0.7.23）：只有店主
  grade_adjust: ['member.adjust'],
  // 登记会员权益使用（v0.7.24）
  benefit_use: ['benefit.use'],
  // 邀请体验、赠送会籍（v0.7.25）：与登记权益使用同一个权限（M56）
  member_trial: ['benefit.use'],
  // 会员体系收尾（v0.7.26）：退储值、停用 / 启用、合并会员
  member_refund: ['member.refund'],
  member_status: ['member.status'],
  member_merge: ['member.merge'],
  // 收银台改版 ⑦：设 / 改消费密码在收银台、发卡台（与那个接口同一项），取消在会员管理页（改资料）
  member_pay_pin: ['frontdesk.operate', 'frontdesk.checkout'],
  member_pay_pin_cancel: ['member.write'],
  // 次卡（v0.7.28）
  count_card_sale: ['countcard.sell'],
  count_card_refund: ['countcard.refund'],
  // 平台核销补录（v0.7.28）
  platform_redemption: ['platform.redeem'],
  platform_settlement: ['platform.settle'],
  // 业务单据打到小票机（v0.7.28）
  doc_print: ['print.network'],
  // 会员实体卡（v0.7.28）
  member_card: ['member.card'],
  // 审批中心（v0.7.30）：新建审批规则要「维护审批规则」；设代理人与接口一致（能进审批中心的）
  approval_rule: ['approval.rules'],
  approval_delegation: ['approval.act', 'inventory.approve', 'expense.approve'],
  // 合同与法务审查（v0.7.31）：新建合同、变更单、用印申请都要「维护合同」
  contract_create: ['contract.manage'],
  contract_change: ['contract.manage'],
  contract_seal: ['contract.manage'],
  // 付款流（v0.7.32）：付款申请要「发起付款申请」，合同付款、登记发票要「登记期初未付、付款……」，验收、质量问题要「维护合同」
  payment_request: ['payment.request'],
  contract_payout: ['payable.manage'],
  contract_acceptance: ['contract.manage'],
  contract_quality: ['contract.manage'],
  // 8.0.3：台账里直接登记的发票也是这一类（要「管理进项发票」）
  supplier_invoice: ['payable.manage', 'invoice.manage'],
  // 员工食堂第二期：柚子信箱的回信，与回信接口一致
  canteen_reply: ['canteen.manage', 'canteen.mailbox'],
  request_import: ['request.review'],
  gift_receipt: ['inventory.operate', 'purchase.manage'],
  ar_collection: ['ar.manage'],
  asset_card: ['asset.manage'],
  asset_stocktake: ['asset.manage'],
  patrol_point: ['patrol.manage'],
  linen_doc: ['linen.manage'],
  cost_card: [...COST_CARD_PERMS],
  cost_card_issue: [...COST_CARD_PERMS],
  cost_card_void: [...COST_CARD_PERMS],
  cost_item: ['costcard.price', 'costcard.all'],
  cost_item_price: ['costcard.price', 'costcard.all'],
  cost_item_delete: ['costcard.price', 'costcard.all'],
  cost_card_send: [...COST_CARD_PERMS],
  cost_card_revise: [...COST_CARD_PERMS],
  cost_card_quick: [...COST_CARD_PERMS],
  // 导入成本卡表（迁移 888）：与导入接口一致，只有「成本卡：全部」
  cost_card_import: ['costcard.all'],
  invoice_request: ['frontdesk.checkout', 'recharge.create', 'ar.manage', 'invoice.issue'],
  bank_import: ['payable.manage'],
  payment_batch: ['payable.manage'],
  ota_import: ['booking.manage'],
  stock_transfer: ['inventory.operate'],
  studio_publish: ['studio.publish'],
  petty_use: ['petty.use'],
  receipt_import: ['inventory.operate'],
  ledger_import: ['inventory.operate'],
  // 与 SKU 新建一致（8.3.60）
  mall_sku_import: ['purchase.manage'],
  gift_type: ['gift.manage'],
  gift_issue: ['gift.issue'],
  // 与答复替代的接口一致：只有「审核需求单」的部门主管也答复得了替代，结果待确认时自己能确认作废（Codex 审查 d9b58a2）
  request_stock: ['request.stock', 'request.create', 'request.review'],
  // 8.1.15 会员建档、退卡退押金：与各自的提交接口一致
  member_create: ['member.write'],
  member_card_return: ['member.card'],
  // OA-02 批量开通：与开通接口一致
  oa_staff_import: ['hr.org', 'staff.manage'],
  // OA-04 考勤设置：与新建接口一致
  oa_attendance_setup: ['hr.attendance'],
  oa_schedule_save: ['hr.attendance'],
  oa_schedule_publish: ['hr.attendance'],
  oa_schedule_grant: ['hr.attendance'],
  // OA-06 打卡：登录就能打，只能查回、作废自己的（SELF_OPS）
  oa_punch: [],
  oa_face_enroll: [],
  // OA-07 人脸审核：与审核接口一致
  oa_face_review: ['hr.attendance'],
  // 菜品 SKU 表第 3 批（3c）：价目表不再管菜，「导入菜品表」只管菜品管理的《菜品SKU》表，价目表的几个只认能管价目的人
  price_import: ['catalog.manage'],
  price_rollback: ['catalog.manage'],
  price_entry: ['catalog.manage'],
  price_set: ['catalog.manage'],
  price_link: ['catalog.manage'],
  // OA-09 假种与假期余额：与新建、调整接口一致
  oa_leave_type: ['hr.attendance'],
  oa_leave_adjust: ['hr.attendance'],
  // OA-10 办公审批：登录就能提交、处理，只能查回、作废自己的（SELF_OPS）
  oa_approval_submit: [],
  oa_approval_act: [],
  // OA-14 建群：登录就能建，只能查回、作废自己的（SELF_OPS）
  oa_im_group: [],
  // 员工办公 v1.1 第 5 批：公司公告（发布 / 撤回）
  oa_announcement: ['oa.announce'],
  // 采购商城 V1.1：主数据维护（供应商、物料、批量改分类）
  shop_master: ['inventory.master'],
  // 部门资产 A 线：归类两边都能做（财务管分类、采购管 SKU）；库管补条码、库位也记成 material_save
  material_category: ['inventory.category', 'inventory.master'],
  material_save: ['inventory.master', 'inventory.category', 'inventory.operate'],
  // 8.1.51 商城试点：记成交方案与提交接口同一组权限；补资料重提只能查回、作废自己的（SELF_OPS）
  mall_quote: ['purchase.manage', 'request.review'],
  mall_resubmit: [],
  mall_quote_act: [],
  // 8.2.6：补发物料与核库同一组权限；终止申购只能查回、作废自己的（SELF_OPS）
  request_dispatch: ['inventory.operate', 'request.stock'],
  mall_terminate: [],
  // 8.2.32：拒收后处理与关闭采购单同一组（采购经办或负责人）
  po_reject_followup: ['purchase.manage', 'inventory.approve'],
  // WCP RD-04 新建部门：与新建接口一致（管组织架构的）
  oa_org_dept_create: ['hr.org', 'staff.manage'],
  oa_org_layout: ['hr.org', 'staff.manage'],
  // 人脸审核批量通过、批量退回：与审核接口一致
  oa_face_review_batch: ['hr.attendance'],
  // 8.2.46 业财法审批：登录就能发起、处理，只能查回、作废自己的（SELF_OPS）
  gf_create: [],
  gf_act: [],
  gf_advance: [],
  // 部门自己的东西（迁移 1083）：谁能办按部门在接口里核对，这里只能查回、作废自己的（SELF_OPS）
  virtual_asset: [],
  dept_return: [],
  stock_count: [],
  request_stop: [],
  dept_place: [],
  inv_doc: [],
  dept_asset: [],
  receipt_price: [],
  request_hold: [],
  dept_minimum: [],
  keeper_order: ['request.stock'],
};
/** 查回要的权限 */
const READ: Record<ErpOpType, Permission[]> = {
  customer_note: ['customer.read'],
  customer_binding_request: ['customer.read'],
  customer_binding_review: ['customer.manage'],
  customer_credit_claim: ['customer.read'],
  customer_credit_review: ['customer.manage'],
  customer_target: ['customer.manage'],
  expense_claim: ['expense.read'],
  petty_advance: ['expense.read'],
  petty_settlement: ['expense.read'],
  purchase_request: ['request.create', 'request.review'],
  ap_offset: ['payable.read'],
  supplier_refund: ['payable.read'],
  erp_import: ['inventory.master', 'payable.manage', 'inventory.approve'],
  supplier_recon: ['payable.read'],
  supplier_recon_void: ['payable.read'],
  board_release: ['board.submit', 'board.review'],
  space_import: ['settings.manage', 'catalog.manage'],
  hand_tag_generate: ['frontdesk.tags'],
  location_report: ['location.report'],
  coupon_template: ['coupon.manage'],
  coupon_rule: ['coupon.manage'],
  coupon_batch: ['coupon.manage'],
  coupon_campaign: ['coupon.manage'],
  gift_card_batch: ['coupon.manage'],
  coupon_issue: ['coupon.issue'],
  device_create: ['device.manage'],
  device_job: ['device.test'],
  payment: ['payable.read'],
  opening_payable: ['payable.read'],
  grade_adjust: ['member.adjust'],
  benefit_use: ['benefit.use'],
  member_trial: ['benefit.use'],
  member_refund: ['member.refund'],
  member_status: ['member.status'],
  member_merge: ['member.merge'],
  member_pay_pin: ['frontdesk.read', 'frontdesk.operate', 'frontdesk.checkout'],
  member_pay_pin_cancel: ['member.read'],
  count_card_sale: ['countcard.sell', 'member.read'],
  count_card_refund: ['countcard.refund'],
  platform_redemption: ['platform.redeem', 'platform.settle'],
  platform_settlement: ['platform.settle'],
  doc_print: ['print.network'],
  member_card: ['member.card', 'member.read'],
  approval_rule: ['approval.rules'],
  approval_delegation: ['approval.act', 'inventory.approve', 'expense.approve'],
  contract_create: ['contract.read'],
  contract_change: ['contract.read'],
  contract_seal: ['contract.read'],
  payment_request: ['payable.read', 'payment.request'],
  contract_payout: ['payable.read'],
  contract_acceptance: ['contract.read'],
  contract_quality: ['contract.read'],
  supplier_invoice: ['payable.read', 'invoice.manage'],
  canteen_reply: ['canteen.manage', 'canteen.mailbox'],
  request_import: ['request.review'],
  gift_receipt: ['inventory.read'],
  ar_collection: ['ar.read'],
  asset_card: ['asset.read'],
  asset_stocktake: ['asset.read'],
  patrol_point: ['patrol.read', 'patrol.manage'],
  linen_doc: ['linen.read'],
  cost_card: [...COST_CARD_PERMS],
  cost_card_issue: [...COST_CARD_PERMS],
  cost_card_void: [...COST_CARD_PERMS],
  cost_item: ['costcard.price', 'costcard.all'],
  cost_item_price: ['costcard.price', 'costcard.all'],
  cost_item_delete: ['costcard.price', 'costcard.all'],
  cost_card_send: [...COST_CARD_PERMS],
  cost_card_revise: [...COST_CARD_PERMS],
  cost_card_quick: [...COST_CARD_PERMS],
  // 导入成本卡表（迁移 888）：与导入接口一致，只有「成本卡：全部」
  cost_card_import: ['costcard.all'],
  invoice_request: ['frontdesk.checkout', 'recharge.create', 'ar.read', 'invoice.issue'],
  bank_import: ['payable.read'],
  payment_batch: ['payable.read'],
  ota_import: ['booking.manage'],
  stock_transfer: ['inventory.read'],
  studio_publish: ['studio.edit'],
  petty_use: ['petty.use', 'expense.read'],
  receipt_import: ['inventory.read'],
  ledger_import: ['inventory.read'],
  mall_sku_import: ['purchase.manage'],
  gift_type: ['gift.manage'],
  gift_issue: ['gift.issue', 'gift.read'],
  request_stock: ['request.stock', 'request.create', 'request.review'],
  member_create: ['member.write', 'member.read'],
  member_card_return: ['member.card', 'member.read'],
  oa_staff_import: ['hr.org', 'staff.manage'],
  oa_attendance_setup: ['hr.attendance'],
  oa_schedule_save: ['hr.attendance'],
  oa_schedule_publish: ['hr.attendance'],
  oa_schedule_grant: ['hr.attendance'],
  // OA-06 打卡：登录就能打，只能查回、作废自己的（SELF_OPS）
  oa_punch: [],
  oa_face_enroll: [],
  // OA-07 人脸审核：与审核接口一致
  oa_face_review: ['hr.attendance'],
  // 菜品 SKU 表第 3 批（3c）：价目表不再管菜，「导入菜品表」只管菜品管理的《菜品SKU》表，价目表的几个只认能管价目的人
  price_import: ['catalog.manage'],
  price_rollback: ['catalog.manage'],
  price_entry: ['catalog.manage'],
  price_set: ['catalog.manage'],
  price_link: ['catalog.manage'],
  // OA-09 假种与假期余额：与新建、调整接口一致
  oa_leave_type: ['hr.attendance'],
  oa_leave_adjust: ['hr.attendance'],
  // OA-10 办公审批：登录就能提交、处理，只能查回、作废自己的（SELF_OPS）
  oa_approval_submit: [],
  oa_approval_act: [],
  // OA-14 建群：登录就能建，只能查回、作废自己的（SELF_OPS）
  oa_im_group: [],
  // 员工办公 v1.1 第 5 批：公司公告
  oa_announcement: ['oa.announce'],
  // 采购商城 V1.1：主数据维护
  shop_master: ['inventory.master'],
  // 部门资产 A 线：归类两边都能做（财务管分类、采购管 SKU）；库管补条码、库位也记成 material_save
  material_category: ['inventory.category', 'inventory.master'],
  material_save: ['inventory.master', 'inventory.category', 'inventory.operate'],
  mall_quote: ['purchase.manage', 'request.review'],
  mall_resubmit: [],
  mall_quote_act: [],
  // 8.2.6：补发物料与核库同一组权限；终止申购只能查回、作废自己的（SELF_OPS）
  request_dispatch: ['inventory.operate', 'request.stock'],
  mall_terminate: [],
  // 8.2.32：拒收后处理与关闭采购单同一组（采购经办或负责人）
  po_reject_followup: ['purchase.manage', 'inventory.approve'],
  // WCP RD-04 新建部门：与新建接口一致（管组织架构的）
  oa_org_dept_create: ['hr.org', 'staff.manage'],
  oa_org_layout: ['hr.org', 'staff.manage'],
  // 人脸审核批量通过、批量退回：与审核接口一致
  oa_face_review_batch: ['hr.attendance'],
  // 8.2.46 业财法审批：登录就能发起、处理，只能查回、作废自己的（SELF_OPS）
  gf_create: [],
  gf_act: [],
  gf_advance: [],
  // 部门自己的东西（迁移 1083）：谁能办按部门在接口里核对，这里只能查回、作废自己的（SELF_OPS）
  virtual_asset: [],
  dept_return: [],
  stock_count: [],
  request_stop: [],
  dept_place: [],
  inv_doc: [],
  dept_asset: [],
  receipt_price: [],
  request_hold: [],
  dept_minimum: [],
  keeper_order: ['request.stock'],
};

export async function lookupErpOp(db: Db, key: string, type: ErpOpType): Promise<ErpOpLookup> {
  if (type === 'board_release') {
    const [event] = await db<{ id: number }[]>`SELECT id FROM board_releases WHERE client_key=${key}::uuid AND store_id=${currentStoreId()}`;
    return event ? { found: true, abandoned: false, refId: event.id } : { found: false, abandoned: await isFenced(db, key, [type]) };
  }
  const [row] = await db<{ opType: string; refId: number }[]>`SELECT op_type, ref_id FROM idempotency_keys WHERE key = ${key}`;
  if (row) {
    if (row.opType !== type) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号属于其他业务');
    const refId = Number(row.refId);
    if (type === 'petty_settlement') {
      const [s] = await db<{ advanceId: number }[]>`SELECT advance_id FROM petty_settlements WHERE id = ${refId}`;
      return { found: true, abandoned: false, refId, advanceId: s ? Number(s.advanceId) : undefined };
    }
    return { found: true, abandoned: false, refId };
  }
  // 业财法审批（8.2.46）：发起的编号记在事项上（refId 是事项），处理的记在审批记录上（refId 是事项）
  if (type === 'gf_create') {
    const [d] = await db<{ id: number }[]>`SELECT id FROM gf_docs WHERE client_key = ${key}::uuid`;
    if (d) return { found: true, abandoned: false, refId: Number(d.id) };
  }
  if (type === 'gf_act') {
    const [a] = await db<{ docId: number }[]>`SELECT f.doc_id FROM gf_flow_actions x JOIN gf_flows f ON f.id = x.flow_id WHERE x.client_key = ${key}::uuid`;
    if (a) return { found: true, abandoned: false, refId: Number(a.docId) };
  }
  // UI 工作台（8.1.1）的发布、回滚：编号记在版本上，refId 是那一版
  // 价目表录入：导入草稿的编号记在 price_catalog_import_ops（refId 是那份草稿；已被替换、放弃的没有 refId），
  // 整体回滚的记在 price_catalog_set_ops（refId 是恢复生效的那份）
  if (type === 'price_import') {
    const [op] = await db<{ setId: number | null }[]>`SELECT set_id FROM price_catalog_import_ops WHERE op_key = ${key}`;
    if (op) return { found: true, abandoned: false, ...(op.setId !== null ? { refId: Number(op.setId) } : {}) };
  }
  // 单条新增、修改、停用 / 启用：refId 是那一项
  if (type === 'price_entry') {
    const [op] = await db<{ entryId: number }[]>`SELECT entry_id FROM price_catalog_changes WHERE op_key = ${key}`;
    if (op) return { found: true, abandoned: false, refId: Number(op.entryId) };
  }
  // 切换生效：refId 是生效的那份；放弃草稿没有 refId（草稿已删）
  if (type === 'price_set') {
    const [op] = await db<{ toSetId: number | null }[]>`SELECT to_set_id FROM price_catalog_set_ops WHERE op_key = ${key} AND action IN ('activate', 'discard')`;
    if (op) return { found: true, abandoned: false, ...(op.toSetId !== null ? { refId: Number(op.toSetId) } : {}) };
  }
  // 对接收银项目：没有 refId（结果在编号上）
  if (type === 'price_link') {
    const [op] = await db<{ action: string }[]>`SELECT action FROM price_catalog_link_ops WHERE op_key = ${key}`;
    if (op) return { found: true, abandoned: false };
  }
  if (type === 'price_rollback') {
    const [op] = await db<{ toSetId: number }[]>`SELECT to_set_id FROM price_catalog_set_ops WHERE op_key = ${key}`;
    if (op) return { found: true, abandoned: false, refId: Number(op.toSetId) };
  }
  if (type === 'studio_publish') {
    const [v] = await db<{ id: number }[]>`SELECT id FROM studio_versions WHERE client_key = ${key}`;
    if (v) return { found: true, abandoned: false, refId: Number(v.id) };
  }
  // 手牌按规则批量添加的编号记在 hand_tag_generate_ops：refId 是那一次生成
  if (type === 'hand_tag_generate') {
    const [op] = await db<{ id: number }[]>`SELECT id FROM hand_tag_generate_ops WHERE op_key = ${key}`;
    if (op) return { found: true, abandoned: false, refId: Number(op.id) };
  }
  // 模拟刷卡（v0.7.17）的编号记在位置事件上：refId 是那条位置事件
  if (type === 'location_report') {
    const [event] = await db<{ id: number }[]>`SELECT id FROM location_events WHERE op_key = ${key}`;
    if (event) return { found: true, abandoned: false, refId: Number(event.id) };
  }
  // 券与会员权益（v0.7.20）的编号记在模板、规则、发券记录上：refId 是那条记录
  if (isCouponOp(type)) {
    const refId = await couponOpRef(db, key, type);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 硬件连接（v0.7.21）的编号记在设备、打印任务上
  if (isDeviceOp(type)) {
    const refId = await deviceOpRef(db, key, type);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 手动调整会员档阶（v0.7.23）的编号记在状态变化记录上：refId 是那位会员
  if (type === 'grade_adjust') {
    const refId = await gradeOpRef(db, key);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 登记会员权益使用（v0.7.24）的编号记在使用登记上：refId 是那条登记
  if (type === 'benefit_use') {
    const refId = await benefitUseOpRef(db, key);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 邀请体验、赠送会籍（v0.7.25）的编号记在临时身份上：refId 是那条临时身份
  if (type === 'member_trial') {
    const refId = await trialOpRef(db, key);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 会员体系收尾（v0.7.26）：退储值单、停用 / 启用记录（refId 是那位会员）、合并单
  if (isMemberOp(type)) {
    const refId = await memberOpRef(db, key, type);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 次卡（v0.7.28）：售卡、退卡的编号记在卡、退卡单上：refId 是那张卡
  if (isCountCardOp(type)) {
    const refId = await countCardOpRef(db, key, type);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 平台核销补录（v0.7.28）：refId 是那笔补登记、那笔打款登记
  if (isPlatformOp(type)) {
    const refId = await platformOpRef(db, key, type);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 8.0.7 ERP P2：refId 是那笔回款登记、那张资产卡片（一次建几张的是第一张）
  if (isErpP2Op(type)) {
    const refId = await erpP2OpRef(db, key, type);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 会员实体卡（v0.7.28）：refId 是那张卡
  if (type === 'member_card') {
    const refId = await memberCardOpRef(db, key);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 审批中心（v0.7.30）：refId 是那条审批规则、那条代理设置
  if (isApprovalOp(type)) {
    const refId = await approvalOpRef(db, key, type);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 合同与法务审查（v0.7.31）：refId 是那份合同、那张变更单、那条用印登记
  if (isContractOp(type)) {
    const refId = await contractOpRef(db, key, type);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 付款流（v0.7.32）：refId 是那张付款申请、那笔合同付款、那条验收 / 质量问题登记、那张发票
  if (isPaymentFlowOp(type)) {
    const refId = await paymentFlowOpRef(db, key, type);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  // 8.1.15 会员建档、退卡退押金：refId 是那位会员
  if (isMemberFormOp(type)) {
    const refId = await memberFormOpRef(db, key, type);
    if (refId !== null) return { found: true, abandoned: false, refId };
  }
  return { found: false, abandoned: await isFenced(db, key, [type]) };
}

const KeyParam = z.object({ key: z.uuid('操作编号格式不正确') });
const TypeQuery = z.object({ type: z.enum(ERP_OP_TYPES, '缺少原操作的业务类型') });
const AbandonInput = TypeQuery.extend({ summary: z.string().trim().max(200).default('') });

/** 登录就能做、只能查回与作废自己那一笔的操作（OA-06 打卡、OA-07 提交人脸录入、OA-10 办公审批的提交与处理、8.1.51 商城补资料重提、选定 / 撤下方案） */
const SELF_OPS: ReadonlySet<ErpOpType> = new Set([
  'oa_punch',
  'oa_face_enroll',
  'oa_approval_submit',
  'oa_approval_act',
  'oa_im_group',
  'mall_resubmit',
  'mall_quote_act',
  'mall_terminate',
  'gf_create',
  'gf_act',
  'gf_advance',
  'virtual_asset',
  'dept_return',
  'stock_count',
  'request_stop',
  'dept_place',
  'inv_doc',
  'dept_asset',
  'receipt_price',
  'request_hold',
  'dept_minimum',
]);
/** 排班与排班授权：考勤管理员全看全作废；部门经理与被授权人只能查回与作废自己那一笔 */
const SCHEDULE_OPS: ReadonlySet<ErpOpType> = new Set(['oa_schedule_save', 'oa_schedule_publish', 'oa_schedule_grant']);

async function scheduleOpScope(db: Db, key: string, type: ErpOpType, actor: Actor, tz: string, checkAccessIfAbsent: boolean) {
  if (!SCHEDULE_OPS.has(type) || can(actor, 'hr.attendance')) return;
  const owners = await db`SELECT staff_id FROM idempotency_keys WHERE key=${key}::uuid UNION SELECT staff_id FROM op_fences WHERE key=${key}::uuid AND op_type=${type}`;
  if (owners.some((row) => Number(row.staffId) !== actor.id)) throw forbidden('只能查回或作废自己发起的排班或授权操作');
  if (owners.length > 0 || !checkAccessIfAbsent) return;
  const access = await resolveScheduleAccess(db, actor, todayIn(tz));
  const ok = type === 'oa_schedule_save' ? access.summary.canEdit : type === 'oa_schedule_publish' ? access.summary.canPublish : access.summary.canGrant;
  if (!ok) throw forbidden();
}

async function customerOpScope(db: Db, key: string, type: ErpOpType, actor: Parameters<typeof can>[0] & { id: number }) {
  if (type === 'board_release') {
    const rows = await db`SELECT actor_id AS staff_id,store_id FROM board_releases WHERE client_key=${key}::uuid
      UNION ALL SELECT staff_id,${currentStoreId()}::bigint AS store_id FROM op_fences WHERE key=${key}::uuid AND op_type=${type}`;
    if (rows.some((row) => Number(row.staffId) !== actor.id || Number(row.storeId) !== currentStoreId())) throw forbidden('只能查回本店本人发起的报表操作');
    return;
  }
  if (SELF_OPS.has(type)) {
    // 业财法审批（8.2.46）：编号记在事项、审批记录自己的表里（发起人、处理人）
    const own =
      type === 'gf_create'
        ? db`UNION SELECT created_by AS staff_id FROM gf_docs WHERE client_key = ${key}::uuid`
        : type === 'gf_act'
          ? db`UNION SELECT actor_id AS staff_id FROM gf_flow_actions WHERE client_key = ${key}::uuid`
          : db``;
    const owners = await db`SELECT staff_id FROM idempotency_keys WHERE key=${key}::uuid UNION SELECT staff_id FROM op_fences WHERE key=${key}::uuid AND op_type=${type} ${own}`;
    if (owners.some((row) => Number(row.staffId) !== actor.id)) throw forbidden('只能查回或作废自己的这类操作（打卡、人脸录入、办公审批）');
    return;
  }
  if (!type.startsWith('customer_') || can(actor, 'customer.manage')) return;
  const owners = await db`SELECT staff_id FROM idempotency_keys WHERE key=${key}::uuid UNION SELECT staff_id FROM op_fences WHERE key=${key}::uuid AND op_type=${type}`;
  if (owners.some((row) => Number(row.staffId) !== actor.id)) throw forbidden('不能查回或作废其他员工的客户部操作');
}

export function registerErpOpsRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const tz = deps.config.timezone;
  const allowed = (actor: Parameters<typeof can>[0], perms: Permission[]) => perms.some((p) => can(actor, p));

  app.get('/api/erp/ops/:key', { preHandler: guard() }, async (req) => {
    const { key } = parse(KeyParam, req.params);
    const { type } = parse(TypeQuery, req.query ?? {});
    if (SCHEDULE_OPS.has(type)) {
      await scheduleOpScope(sql, key, type, req.actor, tz, true);
    } else if (!SELF_OPS.has(type) && !allowed(req.actor, READ[type])) {
      throw forbidden();
    }
    await customerOpScope(sql, key, type, req.actor);
    const result = await lookupErpOp(sql, key, type);
    // A foreign submission may have committed between the first check and lookup.
    await customerOpScope(sql, key, type, req.actor);
    await scheduleOpScope(sql, key, type, req.actor, tz, false);
    return result;
  });

  app.post('/api/erp/ops/:key/abandon', { preHandler: guard() }, async (req) => {
    const { key } = parse(KeyParam, req.params);
    const input = parse(AbandonInput, req.body ?? {});
    if (SCHEDULE_OPS.has(input.type)) {
      await scheduleOpScope(sql, key, input.type, req.actor, tz, true);
    } else if (!SELF_OPS.has(input.type) && !allowed(req.actor, WRITE[input.type])) {
      throw forbidden();
    }
    const outcome = await sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const result = await fenceKey(tx, input.type === 'board_release' ? key.toLowerCase() : key, input.type, req.actor.id);
      await customerOpScope(tx, key, input.type, req.actor);
      await scheduleOpScope(tx, key, input.type, req.actor, tz, false);
      if ('inserted' in result && result.inserted) {
        await writeAudit(tx, {
          staffId: req.actor.id,
          action: 'erp_op_abandoned',
          targetType: 'operation',
          targetId: key,
          detail: { idempotencyKey: key, type: input.type, summary: input.summary },
          ip: req.ip,
        });
      }
      return result;
    });
    if ('existingOpType' in outcome && outcome.existingOpType !== input.type) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号属于其他业务，不能在这里作废');
    return lookupErpOp(sql, key, input.type);
  });
}
