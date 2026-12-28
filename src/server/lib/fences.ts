// 「确认作废」登记（op_fences）：操作编号 + 声明的业务类型 + 经办人。
//
// 串行：登记作废与「原请求写入操作编号」都先按编号取事务级咨询锁，二者不会交错。
//   · 作废先登记：原请求写编号前发现同一类型的作废登记 → 整笔回滚（OP_ABANDONED）；
//   · 原请求先写编号：作废等它提交后看到编号已有结果 → 只返回查回结果，不作废。
// 只认「声明类型 = 原请求真实类型」的登记：伪报类型或从别的模块作废，都拦不下原请求；
// 作废接口按声明的类型检查权限，所以能让作废生效的人，必须具备这项业务本身的权限。

import type { Db, Tx } from '../db';

export const FENCED_OPS = [
  'recharge',
  'consume',
  'reversal',
  'checkin',
  'bill_post',
  'tag_swap',
  'checkout',
  'table_open',
  'table_post',
  'table_checkout',
  // S7 客房（v0.7.4）
  'room_checkin',
  'room_extend',
  'room_deposit',
  'room_refund',
  'room_close',
  // 收银完善（v0.7.6）：转单
  'line_move',
  // ERP（v0.7.8）：费用报销、备用金打款与退回补付、部门需求单
  'expense_claim',
  'petty_advance',
  'petty_settlement',
  'purchase_request',
  // 供应商结算（v0.7.12）：核销、供应商退款、批量导入
  'ap_offset',
  'supplier_refund',
  'erp_import',
  // 对账登记（v0.7.13）与撤销（v0.7.14）
  'supplier_recon',
  'supplier_recon_void',
  // 空间台账导入（v0.7.14）
  'board_release',
  'space_import',
  // 手牌按规则批量添加（迁移 261）：编号记在 hand_tag_generate_ops.op_key，不进 idempotency_keys
  'hand_tag_generate',
  // 模拟刷卡（v0.7.17）：编号记在位置事件上（location_events.op_key），不进 idempotency_keys
  'location_report',
  // 派对房等的使用单（v0.7.19）：开单、结束、撤单
  'usage_open',
  'usage_end',
  'usage_cancel',
  // 房间价格表 5e-3b（迁移 1009）：按人按小时的使用单加人、移出、换付费人
  'usage_guest',
  // 退款单（v0.7.20，离店后部分退款）
  'checkout_refund',
  // 券与会员权益（v0.7.20）：编号记在各自的表上（client_key），不进 idempotency_keys
  'coupon_template',
  'coupon_rule',
  'coupon_batch',
  'coupon_issue',
  // 批量发券（8.0.4，迁移 094）：编号记在发券单上（coupon_campaigns.client_key）
  'coupon_campaign',
  // 生成礼品卡（8.1.40，迁移 322）：编号记在批次上（gift_card_batches.client_key）
  'gift_card_batch',
  // 硬件连接（v0.7.21）：编号记在设备、打印任务上（client_key）
  'device_create',
  'device_job',
  // 出单机配置表导入（店主 2026-12-19，#874，迁移 1094）：编号记在 idempotency_keys（ref_id 是这次导入的审计记录）
  'device_config',
  // 供应商付款、期初未付登记（v0.7.22，迁移 039）
  'payment',
  'opening_payable',
  // 手动调整会员档阶（v0.7.23，迁移 040）：编号记在状态变化记录上（member_grade_events.client_key）
  'grade_adjust',
  // 登记会员权益使用（v0.7.24，迁移 041）：编号记在使用登记上（benefit_uses.client_key）
  'benefit_use',
  // 邀请体验、赠送会籍（v0.7.25，迁移 042）：编号记在临时身份上（member_trials.client_key）
  'member_trial',
  // 会员体系收尾（v0.7.26，迁移 047）：退储值、停用 / 启用、合并会员；编号记在各自的单子上（client_key）
  'member_refund',
  // 退储值审批（迁移 1131）：编号记在 idempotency_keys（ref_id 是申请单、核对记录）
  'refund_request',
  'refund_check',
  'member_status',
  'member_merge',
  // 收银台改版 ⑦（迁移 941，Codex #334 第 1 轮）：设 / 改消费密码（前台）、取消消费密码（会员管理页）；编号记在 member_pin_events.client_key
  'member_pay_pin',
  'member_pay_pin_cancel',
  // 预约（v0.7.28，迁移 053）：新建、改动（确认、改时间、到店、取消、爽约）
  'booking_create',
  'booking_change',
  // 次卡（v0.7.28，迁移 054）：售卡、退卡；编号记在卡、退卡单上（client_key）
  'count_card_sale',
  'count_card_refund',
  // 平台核销补录（v0.7.28，迁移 055）：补登记、打款登记；编号记在各自的行上（client_key）
  'platform_redemption',
  'platform_settlement',
  // 业务单据打到小票机（v0.7.28，迁移 056）：编号记在打印任务上（device_jobs.client_key）
  'doc_print',
  // 会员实体卡（v0.7.28，迁移 057）：发卡、补卡；编号记在卡上（member_cards.client_key）
  'member_card',
  // 审批中心（v0.7.30，迁移 073）：新建审批规则、设代理人；编号记在各自的行上（client_key）
  'approval_rule',
  'approval_delegation',
  // 合同与法务审查（v0.7.31，迁移 077）：新建合同、变更单、用印申请；编号记在各自的行上（client_key）
  'contract_create',
  'contract_change',
  'contract_seal',
  // 付款流（v0.7.32，迁移 080、081）：付款申请、合同付款、验收登记、质量问题登记、登记发票；编号记在各自的行上（client_key）
  'payment_request',
  'contract_payout',
  'contract_acceptance',
  'contract_quality',
  'supplier_invoice',
  // 员工食堂第二期（迁移 092）：柚子信箱的回信；编号记在 idempotency_keys（ref_id 是那一条）
  'canteen_reply',
  // 8.0.1 采购组整改（迁移 093）：集采导入、赠品登记；编号记在 idempotency_keys（ref_id 是那次导入、那条赠品登记）
  'request_import',
  'gift_receipt',
  // 8.0.7 ERP P2（迁移 101）：回款登记、资产建卡；编号记在各自的行上（client_key）
  'ar_collection',
  'asset_card',
  // 8.0.7 合并前 Codex 审查（迁移 106）：开始扫码盘点；编号记在盘点上
  'asset_stocktake',
  // 8.0.8 合并前 Codex 审查（迁移 110）：技师停牌、复牌、休假；编号记在 idempotency_keys（ref_id 是那位技师）
  'technician_state',
  // 8.0.9 安保巡场（迁移 111）：新建场所；编号记在场所上（patrol_points.client_key）
  'patrol_point',
  // 8.0.20 布草洗涤（迁移 140）：布草单据；编号记在单据上（linen_docs.client_key）
  'linen_doc',
  // 成本卡系统第一批（迁移 880）：建卡、一键出单、作废；编号记在卡、出单上（cost_cards.client_key / void_key、cost_card_issues.client_key）
  'cost_card',
  'cost_card_issue',
  'cost_card_void',
  // 成本卡按店主样稿重做（迁移 883）：新增原料、改采购价、删除原料、转交记录；编号记在原料、换价流水、转交记录上
  // （cost_items.client_key / delete_key、cost_item_prices.client_key、cost_card_sends.client_key）
  'cost_item',
  'cost_item_price',
  'cost_item_delete',
  'cost_card_send',
  // 成本卡第三次开发（迁移 886）：修改卡、移除快捷成本卡；编号记在接替的新卡、快捷成本卡上（cost_cards.client_key、cost_card_quicks.remove_key）；
  // 第四次优化（2026-12-14）的修改快捷成本卡也用 cost_card_quick，编号记在随即作废的那张新卡上（cost_cards.client_key）
  'cost_card_revise',
  'cost_card_quick',
  // 成本卡导入的后台页面入口（迁移 888）：编号记在导入记录上（cost_card_imports.client_key）
  'cost_card_import',
  // 8.0.21 开票申请（迁移 143）：编号记在申请上（invoice_requests.client_key）
  'invoice_request',
  // 8.0.21 网银流水导入（迁移 144）：编号记在导入上（bank_imports.client_key）
  'bank_import',
  // 8.0.21 批量付款（迁移 145）：编号记在批次上（payment_batches.client_key）
  'payment_batch',
  // 8.0.21 扫码收款（迁移 148）：编号记在交易上（pay_transactions.client_key）
  'pay_terminal',
  // 8.0.21 平台验券（迁移 149）：编号记在验券记录上（platform_verifications.client_key）
  'platform_verify',
  // 8.0.21 渠道订单导入（迁移 150）：编号记在导入记录上（ota_imports.client_key）
  'ota_import',
  'customer_note',
  'customer_binding_request',
  'customer_binding_review',
  'customer_credit_claim',
  'customer_credit_review',
  'customer_target',
  // 8.0.22 门店间调拨（迁移 155）：编号记在 idempotency_keys（ref_id 是那张调拨单）
  'stock_transfer',
  // 8.1.1 UI 工作台：发布、回滚（迁移 164；编号记在 studio_versions.client_key）
  'studio_publish',
  // 备用金申用（8.1.42 迁移 340；原来 8.1.9 零采备用金的 pool_use。编号记在 idempotency_keys，ref_id 是那笔申用，也记在 petty_uses.client_key）
  'petty_use',
  // 8.1.9 库管入库台账导入（迁移 183；编号记在 idempotency_keys，ref_id 是那次导入，也记在 receipt_imports.client_key）
  'receipt_import',
  // 8.1.20 出入库台账导入（迁移 200；编号记在 idempotency_keys，ref_id 是那次导入，也记在 ledger_imports.client_key）
  'ledger_import',
  // 8.3.60 采购商城 SKU 批量导入（迁移 832；编号记在 idempotency_keys，ref_id 是那次导入 erp_imports）
  'mall_sku_import',
  // 8.1.9 签赠（迁移 184）：新建签赠券类型（编号记在 coupon_templates.client_key）、签赠发放（编号记在 coupon_issues.client_key）
  'gift_type',
  'gift_issue',
  // 8.1.10 核库转领用（迁移 185；编号记在 idempotency_keys，ref_id 是那张需求单）
  'request_stock',
  // 8.1.15 发牌后的异常处置（迁移 187）：提醒、加收、上报、外出、返回、未结离店；编号记在 idempotency_keys（ref_id 是那次来访），也记在 visit_incidents.op_key
  'visit_incident',
  // 8.1.15 会员建档（迁移 192；编号记在 members.client_key）、退卡退押金（编号记在 member_card_returns.client_key）
  'member_create',
  'member_card_return',
  // 8.1.15 桌台动作（迁移 188 已在约束里加了这两个类型）：清台、维修、恢复（table_state），并台、拆台（table_merge）；
  // 编号记在 idempotency_keys（ref_id 是记下的第一条 table_events）。结果待确认时照前台的规矩查回、确认作废（Codex 审查 9ef9424）
  'table_state',
  'table_merge',
  // 8.1.16 房态中心的房间动作（迁移 193 在约束里加了这两个类型）：维修、恢复、标待清、清洁完成（space_state），换房、退房、并房、拆并（space_dispatch）；
  // 编号记在 idempotency_keys（ref_id 是记下的第一条 space_room_events）。登记、续钟照旧是挂账（bill_post），派对房开单照旧是 usage_open
  'space_state',
  'space_dispatch',
  // 房态点单（回测整改 P07）：按出品口各一类，只有一个出品口下单权限的人作废时碰不到别的挂账、另一个出品口的点单
  'room_order_water',
  'room_order_fruit',
  // 8.2.1（迁移 530）：单项打折（编号记在 idempotency_keys，ref_id 是那次来访，也记在 bill_line_discounts.client_key）；
  // 手牌押金的收、退（ref_id 是那一笔押金，收的编号也记在 tag_deposits.client_key）
  'line_discount',
  'tag_deposit',
  'tag_deposit_refund',
  // 8.2.5（迁移 570）：返台补低消（编号记在 idempotency_keys，ref_id 是那次开台，也记在 table_session_returns.client_key）
  'table_return',
  // 8.2.7（迁移 590）：锁牌外出、客人回来解锁（编号记在 idempotency_keys，ref_id 是那次来访；锁的编号也记在 visit_tag_locks.client_key）
  'tag_away_lock',
  'tag_away_unlock',
  // 8.3.27（迁移 800）：结账锁单、解锁（编号记在 idempotency_keys，ref_id 是一起锁的第一张来访）
  'bill_lock',
  'bill_unlock',
  // 8.3.30（迁移 806）：整单调整、撤销（编号记在 idempotency_keys，ref_id 是挂的那张来访；记的编号也记在 visit_bill_adjustments.client_key）
  'bill_adjustment',
  'bill_adjustment_revoke',
  // 8.3.31（迁移 808）：门票一键降档、撤销（编号记在 idempotency_keys，ref_id 是那位客人的来访；降档的编号也记在 visit_ticket_adjustments.client_key）
  'ticket_downgrade',
  'ticket_downgrade_revoke',
  'ticket_discount',
  'ticket_discount_revoke',
  // 8.3.34（迁移 814）：团购券收款前登记、撤掉（编号记在 idempotency_keys，ref_id 是那位客人的来访；登记的编号也记在 visit_group_buys.client_key）
  'group_buy_hold',
  'group_buy_hold_remove',
  // 8.3.39（迁移 822）：团队成员先离场（编号记在 idempotency_keys，ref_id 是离场的那张来访）
  'team_leave',
  // 1205-06（迁移 857）：团队换主手牌（编号记在 idempotency_keys，ref_id 是新的主手牌来访）
  'group_master',
  // 收银台改版 ⑦（迁移 941）：撤下会员、设 / 撤代付（编号记在 idempotency_keys，ref_id 是那张手牌的来访）
  'member_detach',
  'visit_pay_by',
  // 代付离场（店主 2026-12-16，迁移 703）：编号记在 idempotency_keys，ref_id 是第一张离场的来访
  'visit_pay_by_leave',
  // 收银台改版 CX23（迁移 939）：团队预授权的登记、做单、撤销（编号记在 idempotency_keys，ref_id 是这个团的主手牌来访；登记的编号也记在 team_preauths.client_key）
  'team_preauth',
  // 收银台改版 CX37（迁移 937）：取消超时提醒（编号记在 idempotency_keys，ref_id 是那次来访，也记在 visit_overtime_dismissals.client_key）
  'overtime_dismiss',
  // 客人待处理点「已处理」（店主 2026-12-27，迁移 1160）：编号记在 idempotency_keys，ref_id 是那次来访，也记在 visit_handlings.client_key
  'guest_handled',
  // 发卡台登记 1 米以下儿童（店主 2026-12-17，迁移 1014，docs/KIDS_REGISTRATION.md）：在店里改男童、女童人数（ref_id 是那次来访，编号也记在 visit_kids.op_key）
  'visit_kids',
  // 1206-05（迁移 872，Codex #291 第 1 轮）：排队等房（编号记在排队上 room_waits.client_key，不进 idempotency_keys）
  'room_wait',
  // 8.2.8（迁移 600）：餐厅入口登记进餐（编号记在 idempotency_keys，ref_id 是那次来访，也记在 meal_entries.client_key）
  'meal_entry',
  // 8.2.30（迁移 760）：收银申请（编号记在 idempotency_keys，ref_id 是那张申请，也记在 cashier_requests.client_key）
  'cashier_request',
  // 8.2.30（迁移 760）：批准反结账申请（编号记在 idempotency_keys，ref_id 是那张申请；批准退款申请用退款单自己的编号）
  'cashier_void_approve',
  // OA-02 批量开通（迁移 211）：编号记在 idempotency_keys（ref_id 是那次开通 oa_staff_imports）
  'oa_staff_import',
  // OA-04 考勤设置（迁移 213）：新建班次、打卡点、考勤组；编号记在 idempotency_keys（ref_id 是新建的那一行）
  'oa_attendance_setup',
  // OA-05 排班保存（迁移 214）：编号记在 idempotency_keys（ref_id 是考勤组）
  'oa_schedule_save',
  // 员工办公 v1.1 第 2 批（迁移 291、292）：排班发布（ref_id 是发布批次或考勤组）、排班授权（ref_id 是授权行）
  'oa_schedule_publish',
  'oa_schedule_grant',
  // OA-06 打卡（迁移 215）：编号记在 idempotency_keys（ref_id 是那条 oa_punches）
  'oa_punch',
  // OA-07 提交人脸录入（迁移 216）：编号记在 idempotency_keys（ref_id 是那份 oa_face_enrollments）
  'oa_face_enroll',
  // OA-07 人脸审核（迁移 216）：编号记在 idempotency_keys（ref_id 是那份 oa_face_enrollments）
  'oa_face_review',
  // 价目表录入（迁移 234）：导入草稿、整体回滚；编号记在 price_catalog_import_ops / price_catalog_set_ops
  'price_import',
  'price_rollback',
  // 价目表单条新增、修改、停用 / 启用（迁移 235）：编号记在 price_catalog_changes.op_key
  'price_entry',
  // 价目表切换生效、放弃草稿（迁移 236）：编号记在 price_catalog_set_ops
  'price_set',
  // 价目表对接收银项目（迁移 237）：编号记在 price_catalog_link_ops
  'price_link',
  'oa_leave_type',
  'oa_leave_adjust',
  'oa_approval_submit',
  'oa_approval_act',
  // OA-14 建群（迁移 223）：编号记在 idempotency_keys（ref_id 是那个会话）
  'oa_im_group',
  // 员工办公 v1.1 第 5 批（迁移 294）：公司公告发布 / 撤回；编号记在 idempotency_keys（ref_id 是那条公告）
  'oa_announcement',
  // 采购商城 V1.1（迁移 370）：主数据维护（供应商编辑/启停、物料编辑/启停、批量改分类）；编号记在 idempotency_keys
  'shop_master',
  // 部门资产 A 线（迁移 1099）：物品分类的增改、导入、整批归类（ref_id 是审计记录）；新增与修改 SKU（ref_id 是物料）
  'material_category',
  'material_save',
  // 旧货入库、出库（迁移 1090、1147，docs/OLD_STOCK.md；ref_id 是那一次，也记在 old_stock_imports.client_key）；并到已有物品（ref_id 是合并记录）
  'old_stock',
  'old_stock_out',
  'material_merge',
  // 8.1.51 商城试点（迁移 520）：记成交方案、原单补资料重提；编号记在 idempotency_keys（ref_id 是那张需求单）
  'mall_quote',
  'mall_resubmit',
  'mall_quote_act',
  // 8.2.6（迁移 580）：补发物料（ref_id 是需求行）、终止申购（ref_id 是需求单）
  'request_dispatch',
  'mall_terminate',
  // 8.2.32（迁移 771）：采购单行拒收后「要求补发」「按实收关闭」（ref_id 是采购单）
  'po_reject_followup',
  // WCP RD-04 新建部门（迁移 772，Codex 审查 4acb976 的 P1）：编号记在 idempotency_keys（ref_id 是新部门的 org_departments.id）
  'oa_org_dept_create',
  // WCP 组织架构调整层级（迁移 920，Codex 审查 #295 P1）：编号记在 idempotency_keys（ref_id 是这次改了几个部门）
  'oa_org_layout',
  // 人脸审核批量通过、批量退回（迁移 960）：编号记在 idempotency_keys（ref_id 是这次改了几份录入）
  'oa_face_review_batch',
  // 8.2.46 业财法审批的发起与处理（员工小程序线要的「确认作废」，迁移 782）
  'gf_create',
  'gf_act',
  'gf_advance',
  // 8.3.64 新建审批模板、员工信息导入覆盖（迁移 836，Codex 安全审查 713ae22）：编号记在 oa_approval_templates.client_key、oa_staff_overwrites.client_key
  'oa_template_create',
  'oa_staff_overwrite',
  // 部门自己的东西（迁移 1083，docs/DEPT_ITEMS.md）：虚拟资产的登记与改动（ref_id 是那条资产）、部门退库的提交与处理（ref_id 是那张申请）
  'virtual_asset',
  'dept_return',
  // 部门按位置盘点（迁移 1108）：开始、存一处、提交、不盘了（ref_id 是那次盘点）
  'stock_count',
  // 申请后终止（迁移 1085）：申请、同意、不同意、撤回（ref_id 是那张需求单）
  'request_stop',
  // 部门入库（迁移 1114，docs/DEPT_ASSETS.md 第 6.2 节）：登记、撤回、签字、退回、补物料（ref_id 是那张登记）
  'dept_inbound',
  // 部门最低数量（ref_id 是物料）、库管直接下单（ref_id 是采购单）（迁移 1120）
  'dept_minimum',
  'keeper_order',
  // 小仓的位置（迁移 1104，docs/DEPT_ASSETS.md 第 4 节）：设位置、标东西放哪（ref_id 是那个小仓）
  'dept_place',
  // 库存单据（迁移 1104）：部门资产页上直接填的耗用、报损走「结果待确认」（ref_id 是那张单）
  'inv_doc',
  // 部门的设备（迁移 1106）：换保管人与位置、申请报损、撤回（ref_id 是那张资产卡片）
  'dept_asset',
  // 入库价格差（迁移 1112，docs/DEPT_ASSETS.md 第 6 节）：库管补报、撤回，采购确认（ref_id 是那张收货单）
  'receipt_price',
  // 申购留货（迁移 1117）：调给别人、放掉、重新排队（ref_id 是那一行申购）
  'request_hold',
  // 泰格衣柜清洁完成（单柜 / 本区批量，迁移 1171）：编号记在 locker_clean_ops.client_key
  'locker_clean',
] as const;
export type FencedOp = (typeof FENCED_OPS)[number];

const lockKey = (tx: Tx, key: string) => tx`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;

/**
 * 同一操作编号的提交排队（v0.7.9 修正）：在查「这个编号是否已有结果」之前先取这把锁，
 * 同一编号的两次提交（重提、连点）就不会都以为是第一次，后一次等前一次提交后直接返回原结果，
 * 而不是在业务检查里报「已被占用」之类的错。与登记作废用的是同一把锁。
 */
export const lockOpKey = lockKey;

/** 是否已有给定类型之一的作废登记（只读，不加锁） */
export async function isFenced(db: Db, key: string, opTypes: readonly FencedOp[]): Promise<boolean> {
  const [row] = await db<{ hit: number }[]>`SELECT 1 AS hit FROM op_fences WHERE key = ${key} AND op_type IN ${db(opTypes)}`;
  return !!row;
}

/** 原请求写入操作编号之前调用：与登记作废串行，并确认这笔没有被作废（同一类型） */
export async function assertNotFenced(tx: Tx, key: string, opType: FencedOp, abandoned: () => Error) {
  await lockKey(tx, key);
  if (await isFenced(tx, key, [opType])) throw abandoned();
}

/**
 * 登记作废（在调用方的事务里，与原请求写编号串行）。
 * 编号已有结果时返回 { existingOpType }，由调用方查回；否则登记（重复登记不报错）。
 */
export async function fenceKey(tx: Tx, key: string, opType: FencedOp, staffId: number): Promise<{ existingOpType: string } | { inserted: boolean }> {
  await lockKey(tx, key);
  const [existing] = await tx<{ opType: string }[]>`SELECT op_type FROM idempotency_keys WHERE key = ${key}`;
  if (existing) return { existingOpType: existing.opType };
  if (opType === 'board_release') {
    const [release] = await tx`SELECT id, request_hash FROM board_releases WHERE client_key=${key}::uuid`;
    if (release) return { existingOpType: opType };
  }
  if (opType === 'location_report') {
    const [event] = await tx<{ id: number }[]>`SELECT id FROM location_events WHERE op_key = ${key}`;
    if (event) return { existingOpType: opType };
  }
  // 手牌批量添加：已经建了的不能再作废（作废了原样重提就查不回原来那批；Codex 审查 PR #191）
  if (opType === 'hand_tag_generate') {
    const [gen] = await tx<{ id: number }[]>`SELECT id FROM hand_tag_generate_ops WHERE op_key = ${key}`;
    if (gen) return { existingOpType: opType };
  }
  if (isCouponOp(opType) && (await couponOpRef(tx, key, opType)) !== null) return { existingOpType: opType };
  if (isDeviceOp(opType) && (await deviceOpRef(tx, key, opType)) !== null) return { existingOpType: opType };
  if (opType === 'grade_adjust' && (await gradeOpRef(tx, key)) !== null) return { existingOpType: opType };
  if (opType === 'benefit_use' && (await benefitUseOpRef(tx, key)) !== null) return { existingOpType: opType };
  if (opType === 'member_trial' && (await trialOpRef(tx, key)) !== null) return { existingOpType: opType };
  if (isMemberOp(opType) && (await memberOpRef(tx, key, opType)) !== null) return { existingOpType: opType };
  if (isCountCardOp(opType) && (await countCardOpRef(tx, key, opType)) !== null) return { existingOpType: opType };
  if (isPlatformOp(opType) && (await platformOpRef(tx, key, opType)) !== null) return { existingOpType: opType };
  if (isApprovalOp(opType) && (await approvalOpRef(tx, key, opType)) !== null) return { existingOpType: opType };
  if (isContractOp(opType) && (await contractOpRef(tx, key, opType)) !== null) return { existingOpType: opType };
  if (isPaymentFlowOp(opType) && (await paymentFlowOpRef(tx, key, opType)) !== null) return { existingOpType: opType };
  if (isErpP2Op(opType) && (await erpP2OpRef(tx, key, opType)) !== null) return { existingOpType: opType };
  if (opType === 'pay_terminal' && (await tx`SELECT 1 FROM pay_transactions WHERE client_key = ${key}`).length) return { existingOpType: opType };
  if (opType === 'platform_verify' && (await tx`SELECT 1 FROM platform_verifications WHERE client_key = ${key}`).length) return { existingOpType: opType };
  if (opType === 'ota_import' && (await tx`SELECT 1 FROM ota_imports WHERE client_key = ${key}`).length) return { existingOpType: opType };
  if (opType === 'studio_publish' && (await tx`SELECT 1 FROM studio_versions WHERE client_key = ${key}`).length) return { existingOpType: opType };
  if (isMemberFormOp(opType) && (await memberFormOpRef(tx, key, opType)) !== null) return { existingOpType: opType };
  // 8.2.46 业财法审批：发起记在 gf_docs.client_key、处理记在 gf_flow_actions.client_key，已提交的查回，不登记作废（Codex 审查 #102）
  if (opType === 'gf_create' && (await tx`SELECT 1 FROM gf_docs WHERE client_key = ${key}::uuid`).length) return { existingOpType: opType };
  if (opType === 'gf_act' && (await tx`SELECT 1 FROM gf_flow_actions WHERE client_key = ${key}::uuid`).length) return { existingOpType: opType };
  if (opType === 'oa_template_create' && (await tx`SELECT 1 FROM oa_approval_templates WHERE client_key = ${key}::uuid`).length) return { existingOpType: opType };
  if (opType === 'oa_staff_overwrite' && (await tx`SELECT 1 FROM oa_staff_overwrites WHERE client_key = ${key}::uuid`).length) return { existingOpType: opType };
  // 1206-05 排队等房：已经排上的（不管哪家店）查回，不登记作废
  if (opType === 'room_wait' && (await tx`SELECT 1 FROM room_waits WHERE client_key = ${key}`).length) return { existingOpType: opType };
  // 泰格衣柜清洁完成（单柜 / 本区批量，迁移 1171）：已提交的查回，不登记作废
  if (opType === 'locker_clean' && (await tx`SELECT 1 FROM locker_clean_ops WHERE client_key = ${key}::uuid`).length) return { existingOpType: opType };
  const rows = await tx`
    INSERT INTO op_fences (key, op_type, staff_id) VALUES (${key}, ${opType}, ${staffId})
    ON CONFLICT (key, op_type) DO NOTHING RETURNING key`;
  return { inserted: rows.length > 0 };
}

const COUPON_OPS = ['coupon_template', 'coupon_rule', 'coupon_batch', 'coupon_issue', 'coupon_campaign', 'gift_type', 'gift_issue', 'gift_card_batch'] as const;
type CouponOp = (typeof COUPON_OPS)[number];
export const isCouponOp = (op: string): op is CouponOp => (COUPON_OPS as readonly string[]).includes(op);

/** 券与会员权益（v0.7.20）的操作编号记在各自的表上：查到时返回那条记录的编号（模板、规则、发券记录） */
export async function couponOpRef(db: Db, key: string, opType: CouponOp): Promise<number | null> {
  const rows =
    opType === 'coupon_template' || opType === 'gift_type'
      ? await db<{ id: number }[]>`SELECT id FROM coupon_templates WHERE client_key = ${key} AND gift = ${opType === 'gift_type'}`
      : opType === 'coupon_rule'
        ? await db<{ id: number }[]>`SELECT id FROM coupon_rules WHERE client_key = ${key}`
        : opType === 'coupon_campaign'
          ? await db<{ id: number }[]>`SELECT id FROM coupon_campaigns WHERE client_key = ${key}`
          : opType === 'gift_card_batch'
            ? await db<{ id: number }[]>`SELECT id FROM gift_card_batches WHERE client_key = ${key}`
            : opType === 'gift_issue'
              ? await db<{ id: number }[]>`SELECT id FROM coupon_issues WHERE client_key = ${key} AND authorized_by IS NOT NULL`
              : await db<{ id: number }[]>`SELECT id FROM coupon_issues WHERE client_key = ${key} AND kind = ${opType === 'coupon_batch' ? 'batch' : 'manual'} AND authorized_by IS NULL`;
  return rows[0] ? Number(rows[0].id) : null;
}

const APPROVAL_OPS = ['approval_rule', 'approval_delegation'] as const;
type ApprovalOp = (typeof APPROVAL_OPS)[number];
export const isApprovalOp = (op: string): op is ApprovalOp => (APPROVAL_OPS as readonly string[]).includes(op);

/** 审批中心（v0.7.30）的操作编号记在审批规则、代理设置上：查到时返回那一条的编号 */
export async function approvalOpRef(db: Db, key: string, opType: ApprovalOp): Promise<number | null> {
  const rows =
    opType === 'approval_rule'
      ? await db<{ id: number }[]>`SELECT id FROM approval_rules WHERE client_key = ${key}`
      : await db<{ id: number }[]>`SELECT id FROM approval_delegations WHERE client_key = ${key}`;
  return rows[0] ? Number(rows[0].id) : null;
}

const CONTRACT_OPS = ['contract_create', 'contract_change', 'contract_seal'] as const;
type ContractOp = (typeof CONTRACT_OPS)[number];
export const isContractOp = (op: string): op is ContractOp => (CONTRACT_OPS as readonly string[]).includes(op);

/** 合同（v0.7.31）的操作编号记在合同、变更单、用印登记上：查到时返回那一条的编号 */
export async function contractOpRef(db: Db, key: string, opType: ContractOp): Promise<number | null> {
  const rows =
    opType === 'contract_create'
      ? await db<{ id: number }[]>`SELECT id FROM contracts WHERE client_key = ${key}`
      : opType === 'contract_change'
        ? await db<{ id: number }[]>`SELECT id FROM contract_changes WHERE client_key = ${key}`
        : await db<{ id: number }[]>`SELECT id FROM contract_seals WHERE client_key = ${key}`;
  return rows[0] ? Number(rows[0].id) : null;
}

const PAYMENT_FLOW_OPS = ['payment_request', 'contract_payout', 'contract_acceptance', 'contract_quality', 'supplier_invoice'] as const;
type PaymentFlowOp = (typeof PAYMENT_FLOW_OPS)[number];
export const isPaymentFlowOp = (op: string): op is PaymentFlowOp => (PAYMENT_FLOW_OPS as readonly string[]).includes(op);

/** 付款流（v0.7.32）的操作编号记在付款申请、合同付款、验收登记、质量问题、发票上：查到时返回那一条的编号 */
export async function paymentFlowOpRef(db: Db, key: string, opType: PaymentFlowOp): Promise<number | null> {
  const rows =
    opType === 'payment_request'
      ? await db<{ id: number }[]>`SELECT id FROM payment_requests WHERE client_key = ${key}`
      : opType === 'contract_payout'
        ? await db<{ id: number }[]>`SELECT id FROM contract_payouts WHERE client_key = ${key}`
        : opType === 'contract_acceptance'
          ? await db<{ id: number }[]>`SELECT id FROM contract_acceptances WHERE client_key = ${key}`
          : opType === 'contract_quality'
            ? await db<{ id: number }[]>`SELECT id FROM contract_quality_issues WHERE client_key = ${key}`
            : await db<{ id: number }[]>`SELECT id FROM supplier_invoices WHERE client_key = ${key}`;
  return rows[0] ? Number(rows[0].id) : null;
}

const DEVICE_OPS = ['device_create', 'device_job', 'doc_print'] as const;
type DeviceOp = (typeof DEVICE_OPS)[number];
export const isDeviceOp = (op: string): op is DeviceOp => (DEVICE_OPS as readonly string[]).includes(op);

/** 硬件连接（v0.7.21）的操作编号记在设备、打印任务上（v0.7.28 起打印单据也是打印任务）：查到时返回那一台设备、那个任务的编号 */
export async function deviceOpRef(db: Db, key: string, opType: DeviceOp): Promise<number | null> {
  const rows =
    opType === 'device_create' ? await db<{ id: number }[]>`SELECT id FROM devices WHERE client_key = ${key}` : await db<{ id: number }[]>`SELECT id FROM device_jobs WHERE client_key = ${key}`;
  return rows[0] ? Number(rows[0].id) : null;
}

/** 手动调整会员档阶（v0.7.23）的操作编号记在状态变化记录上：查到时返回那位会员的编号 */
export async function gradeOpRef(db: Db, key: string): Promise<number | null> {
  const [row] = await db<{ memberId: number }[]>`SELECT member_id FROM member_grade_events WHERE client_key = ${key}`;
  return row ? Number(row.memberId) : null;
}

/** 登记会员权益使用（v0.7.24）的操作编号记在使用登记上：查到时返回那条登记的编号 */
export async function benefitUseOpRef(db: Db, key: string): Promise<number | null> {
  const [row] = await db<{ id: number }[]>`SELECT id FROM benefit_uses WHERE client_key = ${key}`;
  return row ? Number(row.id) : null;
}

/** 邀请体验、赠送会籍（v0.7.25）的操作编号记在临时身份上：查到时返回那条临时身份的编号 */
export async function trialOpRef(db: Db, key: string): Promise<number | null> {
  const [row] = await db<{ id: number }[]>`SELECT id FROM member_trials WHERE client_key = ${key}`;
  return row ? Number(row.id) : null;
}

const MEMBER_OPS = ['member_refund', 'member_status', 'member_merge', 'member_pay_pin', 'member_pay_pin_cancel'] as const;
type MemberOp = (typeof MEMBER_OPS)[number];
export const isMemberOp = (op: string): op is MemberOp => (MEMBER_OPS as readonly string[]).includes(op);

/**
 * 会员体系收尾（v0.7.26）的操作编号记在各自的单子上：退储值单、停用 / 启用记录、合并单；收银台改版 ⑦ 起还有消费密码的设、改、取消记录。
 * 查到时返回那张单子的编号（停用 / 启用返回那位会员，页面据此刷新会员详情）
 */
export async function memberOpRef(db: Db, key: string, op: MemberOp): Promise<number | null> {
  if (op === 'member_refund') {
    const [row] = await db<{ id: number }[]>`SELECT id FROM member_refunds WHERE client_key = ${key}`;
    return row ? Number(row.id) : null;
  }
  if (op === 'member_status') {
    const [row] = await db<{ memberId: number }[]>`SELECT member_id FROM member_status_events WHERE client_key = ${key}`;
    return row ? Number(row.memberId) : null;
  }
  // 消费密码（收银台改版 ⑦）：设 / 改、取消的记录（refId 是那位会员，页面据此刷新密码状态）
  if (op === 'member_pay_pin' || op === 'member_pay_pin_cancel') {
    const kinds = op === 'member_pay_pin' ? ['set', 'change'] : ['cancel'];
    const [row] = await db<{ memberId: number }[]>`SELECT member_id FROM member_pin_events WHERE client_key = ${key} AND kind IN ${db(kinds)}`;
    return row ? Number(row.memberId) : null;
  }
  const [row] = await db<{ id: number }[]>`SELECT id FROM member_merges WHERE client_key = ${key}`;
  return row ? Number(row.id) : null;
}

const COUNT_CARD_OPS = ['count_card_sale', 'count_card_refund'] as const;
type CountCardOp = (typeof COUNT_CARD_OPS)[number];
export const isCountCardOp = (op: string): op is CountCardOp => (COUNT_CARD_OPS as readonly string[]).includes(op);

/** 次卡（v0.7.28）的操作编号记在卡（售卡）、退卡单上：查到时返回那张卡的编号 */
export async function countCardOpRef(db: Db, key: string, op: CountCardOp): Promise<number | null> {
  const [row] =
    op === 'count_card_sale'
      ? await db<{ id: number }[]>`SELECT id FROM count_cards WHERE client_key = ${key}`
      : await db<{ id: number }[]>`SELECT card_id AS id FROM count_card_refunds WHERE client_key = ${key}`;
  return row ? Number(row.id) : null;
}

const PLATFORM_OPS = ['platform_redemption', 'platform_settlement'] as const;
type PlatformOp = (typeof PLATFORM_OPS)[number];
export const isPlatformOp = (op: string): op is PlatformOp => (PLATFORM_OPS as readonly string[]).includes(op);

/** 平台核销补录（v0.7.28）的操作编号记在补登记、打款登记上：查到时返回那一行的编号 */
export async function platformOpRef(db: Db, key: string, op: PlatformOp): Promise<number | null> {
  const [row] =
    op === 'platform_redemption'
      ? await db<{ id: number }[]>`SELECT id FROM platform_redemptions WHERE client_key = ${key}`
      : await db<{ id: number }[]>`SELECT id FROM platform_settlements WHERE client_key = ${key}`;
  return row ? Number(row.id) : null;
}

/** 会员实体卡（v0.7.28）的发卡、补卡编号记在卡上：查到时返回那张卡的编号 */
export async function memberCardOpRef(db: Db, key: string): Promise<number | null> {
  const [row] = await db<{ id: number }[]>`SELECT id FROM member_cards WHERE client_key = ${key}`;
  return row ? Number(row.id) : null;
}

const ERP_P2_OPS = [
  'ar_collection',
  'asset_card',
  'asset_stocktake',
  'patrol_point',
  'linen_doc',
  'invoice_request',
  'bank_import',
  'payment_batch',
  'ota_import',
  'cost_card',
  'cost_card_issue',
  'cost_card_void',
  'cost_item',
  'cost_item_price',
  'cost_item_delete',
  'cost_card_send',
  'cost_card_revise',
  'cost_card_quick',
  'cost_card_import',
] as const;
type ErpP2Op = (typeof ERP_P2_OPS)[number];
export const isErpP2Op = (op: string): op is ErpP2Op => (ERP_P2_OPS as readonly string[]).includes(op);

/** 8.0.7 ERP P2 的操作编号记在回款登记、资产卡片、扫码盘点上（8.0.9 起还有巡场场所，8.0.20 起还有布草单据）：查到时返回那一行的编号 */
export async function erpP2OpRef(db: Db, key: string, op: ErpP2Op): Promise<number | null> {
  const [row] =
    op === 'ar_collection'
      ? await db<{ id: number }[]>`SELECT id FROM ar_collections WHERE client_key = ${key}`
      : op === 'asset_stocktake'
        ? await db<{ id: number }[]>`SELECT id FROM asset_stocktakes WHERE client_key = ${key}`
        : op === 'patrol_point'
          ? await db<{ id: number }[]>`SELECT id FROM patrol_points WHERE client_key = ${key}`
          : op === 'linen_doc'
            ? await db<{ id: number }[]>`SELECT id FROM linen_docs WHERE client_key = ${key}`
            : op === 'invoice_request'
              ? await db<{ id: number }[]>`SELECT id FROM invoice_requests WHERE client_key = ${key}`
              : op === 'bank_import'
                ? await db<{ id: number }[]>`SELECT id FROM bank_imports WHERE client_key = ${key}`
                : op === 'payment_batch'
                  ? await db<{ id: number }[]>`SELECT id FROM payment_batches WHERE client_key = ${key}`
                  : op === 'ota_import'
                    ? await db<{ id: number }[]>`SELECT id FROM ota_imports WHERE client_key = ${key}`
                    : op === 'cost_card'
                      ? await db<{ id: number }[]>`SELECT id FROM cost_cards WHERE client_key = ${key}`
                      : op === 'cost_card_issue'
                        ? await db<{ id: number }[]>`SELECT id FROM cost_card_issues WHERE client_key = ${key}`
                        : op === 'cost_card_void'
                          ? await db<{ id: number }[]>`SELECT id FROM cost_cards WHERE void_key = ${key}`
                          : op === 'cost_item'
                            ? await db<{ id: number }[]>`SELECT id FROM cost_items WHERE client_key = ${key}`
                            : op === 'cost_item_price'
                              ? await db<{ id: number }[]>`SELECT item_id AS id FROM cost_item_prices WHERE client_key = ${key}`
                              : op === 'cost_item_delete'
                                ? await db<{ id: number }[]>`SELECT id FROM cost_items WHERE delete_key = ${key}`
                                : op === 'cost_card_send'
                                  ? await db<{ id: number }[]>`SELECT id FROM cost_card_sends WHERE client_key = ${key}`
                                  : op === 'cost_card_revise'
                                    ? await db<{ id: number }[]>`SELECT id FROM cost_cards WHERE client_key = ${key} AND revises_id IS NOT NULL`
                                    : op === 'cost_card_quick'
                                      ? // 移除记在快捷成本卡上；修改（第四次优化）记在那张随即作废的新卡上（client_key，作废原因「修改快捷成本卡」）
                                        await db<{ id: number }[]>`
                                          SELECT id FROM cost_card_quicks WHERE remove_key = ${key}
                                          UNION ALL SELECT id FROM cost_cards WHERE client_key = ${key} AND void_reason = '修改快捷成本卡'
                                          LIMIT 1`
                                      : op === 'cost_card_import'
                                        ? await db<{ id: number }[]>`SELECT id FROM cost_card_imports WHERE client_key = ${key}`
                                        : await db<{ id: number }[]>`SELECT id FROM asset_cards WHERE client_key = ${key} ORDER BY id LIMIT 1`;
  return row ? Number(row.id) : null;
}

const MEMBER_FORM_OPS = ['member_create', 'member_card_return'] as const;
type MemberFormOp = (typeof MEMBER_FORM_OPS)[number];
export const isMemberFormOp = (op: string): op is MemberFormOp => (MEMBER_FORM_OPS as readonly string[]).includes(op);

/** 8.1.15 会员建档、退卡退押金的操作编号记在会员一行、退卡记录上：查到时返回那位会员的编号 */
export async function memberFormOpRef(db: Db, key: string, op: MemberFormOp): Promise<number | null> {
  const [row] =
    op === 'member_create'
      ? await db<{ id: number }[]>`SELECT id FROM members WHERE client_key = ${key}`
      : await db<{ id: number }[]>`SELECT member_id AS id FROM member_card_returns WHERE client_key = ${key}`;
  return row ? Number(row.id) : null;
}
