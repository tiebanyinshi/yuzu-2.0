import type { Db } from '../db';
import { currentRequestId, currentStoreId, DEFAULT_STORE_ID } from './store-context';

export type AuditAction =
  | 'customer_record'
  | 'concierge_record'
  | 'concierge_upload'
  | 'login'
  | 'login_failed'
  | 'auth_granted'
  | 'auth_failed'
  | 'logout'
  | 'password_changed'
  | 'staff_created'
  | 'staff_updated'
  | 'staff_password_reset'
  // OA-01 组织架构与员工档案（docs/OA.md 第 4 节）
  | 'org_department_updated'
  // WCP RD-04 新建、删除部门（docs/V8232_WCP.md）
  | 'org_department_created'
  | 'org_department_deleted'
  | 'employee_profile_updated'
  | 'employee_left'
  | 'employee_rehired'
  // OA-04 考勤组、班次、打卡点（docs/OA.md 第 7 节）
  | 'oa_shift_saved'
  | 'oa_location_saved'
  | 'oa_group_saved'
  // OA-05 排班
  | 'oa_schedule_saved'
  | 'oa_face_reviewed'
  // 人脸 2.0（8.3.85）：员工同意 / 不同意 / 撤回、刷脸规则（试运行或拦、门槛）
  | 'oa_face_consent'
  | 'oa_face_rules_saved'
  | 'oa_avatar'
  | 'oa_attendance_settled'
  | 'oa_attendance_outwork'
  | 'oa_leave_type_saved'
  | 'oa_leave_adjusted'
  | 'oa_leave_granted'
  | 'oa_approval_template_saved'
  | 'oa_holidays_saved'
  | 'oa_staff_imported'
  | 'oa_job_title'
  | 'oa_staff_overwrite'
  // OA-16 通讯录与群管理
  | 'oa_im_dept_group_created'
  | 'oa_im_group_dissolved'
  | 'oa_directory_settings_saved'
  | 'oa_payslip_template_saved'
  | 'oa_payroll_batch_created'
  | 'oa_payroll_imported'
  | 'oa_payroll_edited'
  | 'oa_payroll_batch_voided'
  | 'oa_payroll_published'
  // 员工培训（2026-11-25）：文件夹的新建与修改；培训文件的上传、换版本、改标题、移动、上下架
  | 'training_folder_saved'
  // 汤崎学堂（docs/ACADEMY.md）
  | 'academy_course_saved'
  | 'academy_path_saved'
  | 'academy_assignment_saved'
  | 'academy_question_saved'
  | 'academy_signoff'
  | 'academy_certificate_revoked'
  | 'academy_pack_imported'
  | 'academy_questions_imported'
  | 'training_file_saved'
  // 附件存到库外（QM14 S1）：读库外对象时丢了、摘要不对（读的人、后台核对都记）
  | 'blob_read_failed'
  // 附件存到库外（QM14 S2）：回填到库外、搬回库里（运维命令，一份一条）
  | 'blob_backfilled'
  | 'blob_pulled_back'
  // 附件存到库外（QM14 S4）：GC 移入隔离区、从隔离区拿回（人工或重新引用自动拿回）、隔离期满清理
  | 'blob_gc_quarantined'
  | 'blob_gc_restored'
  | 'blob_gc_purged'
  // 附件存到库外（QM14 S7）：按批清理 external 行的库内旧副本、--validate 封口核验守卫约束
  | 'blob_db_copies_purged'
  | 'blob_purge_validated'
  // 业财法审批流（2026-11-26，docs/APPROVAL_V4.md）：角色映射、事项（新建 / 提交 / 撤回 / 执行）、审批动作、微信特批
  | 'gf_role'
  | 'gf_doc'
  | 'gf_act'
  | 'gf_special'
  | 'gf_supply'
  | 'gf_petty'
  | 'gf_contract'
  | 'gf_payment'
  | 'gf_expense'
  | 'gf_hr'
  // 8.2.15 业财法「流程与阈值」：改阈值、存 / 清除某类事项的流程（带改前改后）
  | 'gf_config'
  | 'oa_payroll_reminded'
  | 'position_chosen'
  | 'member_created'
  | 'member_updated'
  | 'recharge_created'
  | 'consumption_created'
  | 'consumption_reversed'
  | 'consume_rejected'
  | 'duplicate_blocked'
  | 'operation_abandoned'
  | 'settlement_closed'
  | 'settings_updated'
  | 'store_saved'
  | 'entity_saved'
  | 'staff_stores_saved'
  | 'store_switched'
  | 'plan_saved'
  | 'item_saved'
  // 不收服务费的项目在服务费卡片里集中设（2026-12-18，FJ56，service-fee-exempt.ts）
  | 'item_no_service_fee'
  // 消费项目的删除、恢复（店主 2026-12-11，与菜品管理同一个删除标记）
  | 'item_deleted'
  | 'item_restored'
  | 'price_list_imported'
  | 'bonus_expired'
  | 'opening_imported'
  | 'opening_voided'
  | 'member_history_imported'
  | 'member_history_voided'
  | 'export'
  | 'inventory_master_saved'
  // 部门资产 A 线：物品分类的增改、导入、把 SKU 归类（谁、什么时候、归到哪个小类都在里面）
  | 'material_category_saved'
  // 旧货入库、出库、新建的并到已有物品（detail.op 写是哪一样；docs/OLD_STOCK.md）
  | 'old_stock'
  // 每月使用成本从哪个月开始算
  | 'dept_cost_start'
  | 'inventory_doc'
  | 'purchase_order'
  | 'payable_doc'
  | 'erp_import'
  | 'expense_doc'
  | 'petty_doc'
  | 'petty_account'
  | 'sourcing_doc'
  | 'approval_rule'
  | 'approval_delegation'
  | 'approval_batch'
  | 'contract_doc'
  | 'payment_doc'
  | 'purchase_request'
  | 'erp_image'
  | 'erp_op_abandoned'
  | 'inventory_settings_updated'
  | 'frontdesk_checkin'
  | 'frontdesk_swap'
  | 'frontdesk_group'
  // 8.1.44：买单时把会员记到手牌上（现场建档或查到的老会员）
  | 'frontdesk_bind_member'
  // 收银台改版 ⑦：撤下会员（CX66）、设 / 撤代付（CX49）、消费密码的设、改、取消（CX61、CX63、CX65）
  | 'frontdesk_detach_member'
  | 'frontdesk_pay_by'
  | 'member_pay_pin_set'
  | 'member_pay_pin_change'
  | 'member_pay_pin_cancel'
  // 亮会员码结账：换到一张储值付款的当场凭证（LM5）、凭经理授权的凭证扣了储值（LM13，进日报）
  | 'wallet_pay_proof'
  | 'wallet_pay_grant'
  | 'frontdesk_cancel'
  | 'frontdesk_post'
  | 'frontdesk_void'
  | 'clock_assign'
  | 'clock_transfer'
  | 'clock_change'
  // 技师板块第 3 批：叫来加班与技师的回复
  | 'clock_call_in'
  | 'clock_call_in_reply'
  | 'technician_targets_saved'
  // 技师 12.02：看技师完整手机号（每次记一条）
  | 'technician_phone_viewed'
  | 'technicians_imported_web'
  | 'clock_session_room'
  | 'frontdesk_move'
  // 8.2.1：单项打折、撤下折扣；手牌押金的收、退
  | 'frontdesk_line_discount'
  | 'frontdesk_line_discount_revoke'
  | 'tag_deposit_received'
  | 'tag_away_locked'
  | 'tag_away_unlocked'
  // 收银台改版 CX34：限时外出到点（不解锁，通知值班经理一次）；CX37：值班经理取消一张浴票的超时提醒
  | 'tag_away_due'
  | 'overtime_reminder_dismissed'
  // 客人待处理点了「已处理」（店主 2026-12-27，docs/GUEST_PENDING.md）
  | 'guest_handled'
  // 8.3.27 结账锁单、解锁（每张手牌一条，操作记录按来访读）
  | 'frontdesk_bill_locked'
  | 'frontdesk_bill_unlocked'
  | 'frontdesk_bill_adjustment'
  | 'frontdesk_bill_adjustment_revoke'
  | 'frontdesk_ticket_downgrade'
  | 'frontdesk_ticket_downgrade_revoke'
  | 'frontdesk_ticket_discount'
  | 'frontdesk_ticket_discount_revoke'
  // 8.3.34 团购券收款前登记、撤掉
  | 'frontdesk_group_buy_hold'
  | 'frontdesk_group_buy_hold_remove'
  // 8.3.38 团队接待：管家套餐、团队预订（新建、改、调人数、结束、取消、签字、导入）
  | 'group_package_saved'
  | 'group_booking_created'
  | 'group_booking_updated'
  | 'group_booking_count'
  | 'group_booking_completed'
  | 'group_booking_reopened'
  | 'group_booking_cancelled'
  | 'group_booking_signed'
  | 'group_booking_imported'
  | 'group_master_changed'
  // 8.3.39 团队成员先离场（挂主走 / 自付部分收了预付 / 主手牌收了全团预付）
  | 'frontdesk_team_leave'
  // 代付离场（店主 2026-12-16）：被代付的手牌不付钱先离场，账记到付钱的那张
  | 'frontdesk_pay_by_leave'
  // 收银台改版 CX23：团队负责人先离场的预授权（登记、做单、撤销，detail.op 写哪一样）；CX25 负责人回来另发的普通牌记在接待发牌的审计里
  | 'team_preauth'
  // 8.2.30 收银申请：提交、处理（批准 / 驳回 / 失效 / 撤回）
  | 'cashier_request_submit'
  | 'cashier_request_decide'
  // 8.2.30 出品单的等叫、起菜、加急、打包
  | 'dining_kitchen_flags'
  | 'leisure_setup'
  | 'technician_card_bound'
  | 'tag_deposit_refunded'
  | 'frontdesk_abandon'
  | 'frontdesk_ticket'
  | 'frontdesk_checkout'
  | 'frontdesk_checkout_void'
  | 'ticket_type_saved'
  | 'shift_started'
  | 'shift_closed'
  | 'shift_blind_counted'
  | 'shift_joined'
  | 'shift_left'
  | 'hand_tags_created'
  | 'hand_tags_imported'
  | 'hand_tag_locked'
  | 'locker_opened'
  // 柜锁发卡器、自选柜与泰格 V4.0 衣柜同步（docs/LOCKERS_V8149.md 第 6、7、9 节）
  | 'locker_card_written'
  | 'locker_card_cleared'
  | 'locker_select_opened'
  | 'locker_select_released'
  | 'locker_clothes_synced'
  | 'locker_clothes_reconciled'
  | 'locker_clothes_cleaned'
  | 'hand_tag_unlocked'
  | 'hand_tag_updated'
  // 万能卡手牌分类与独立开柜日志（2026-12-21）
  | 'master_tag_created'
  | 'master_tag_updated'
  | 'master_tag_card'
  | 'master_tag_deleted'
  | 'master_tag_locker_opened'
  | 'master_tag_card_synced'
  | 'technician_saved'
  | 'commission_call_confirmed'
  // 8.1.35 福田迁移：技师名册导入
  | 'technicians_imported'
  | 'items_technician_updated'
  // 餐饮（S5 第一步）：出品档口、菜品的出品档口、沽清
  | 'kitchen_station_saved'
  // 餐厅第 2 批：传菜方案与传菜口、区域打印机
  | 'kitchen_pass_saved'
  | 'items_station_updated'
  // 8.1.7：菜品的点单分类（餐厅 / 水吧 / 果吧）
  | 'items_slot_updated'
  | 'dish_limit_set'
  | 'dining_table_saved'
  // 2026-12-11：桌台批量导入
  | 'dining_tables_imported'
  // 饮品扫码页资料批量导入（店主 2026-12-14，docs/PRINT_DESIGN.md 第 2 节）
  | 'drink_cards_imported'
  // 菜单配置第 2 批：分区（增改、停用、自助开关、排序、删除）
  | 'dining_zone_saved'
  | 'dining_zone_deleted'
  // 按摩项目分类（店主 2026-12-18，docs/ITEM_ROOM_GROUPS.md）：新加、改名、排先后、删除，项目归哪一类
  | 'item_room_group_saved'
  | 'item_room_group_deleted'
  | 'item_room_group_assigned'
  // 菜单配置第 3a 批：分类在各分区能不能点
  | 'dining_category_rules_saved'
  | 'table_open'
  | 'table_update'
  | 'table_move'
  | 'table_cancel'
  | 'table_post'
  | 'table_void'
  // 点餐系统 · 平板电子菜单（8.0.10，docs/EMENU.md）：平板下单、电子菜单的保存与生成初稿、点单密码
  | 'emenu_order'
  | 'emenu_saved'
  | 'emenu_draft'
  | 'order_pin_set'
  | 'order_pin_cleared'
  | 'order_pin_failed'
  // 当场授权的快捷方式（8.3.29，I17）
  | 'auth_pin_set'
  | 'auth_pin_cleared'
  | 'auth_card_bound'
  | 'auth_card_unbound'
  | 'auth_quick_abandoned'
  // 客房（S7，v0.7.4）
  | 'room_type_saved'
  | 'room_saved'
  | 'room_checkin'
  | 'room_extend'
  | 'room_update'
  | 'room_move'
  | 'room_cancel'
  | 'room_deposit'
  | 'room_close'
  | 'room_housekeeping'
  | 'room_audit'
  // 8–10 月旧账只读对照（v0.7.10）
  | 'legacy_imported'
  | 'legacy_import_voided'
  // 空间台账（RQ-004 第一段，v0.7.14）：空间（含别名、核对、批量设区域）、楼层与区域、导入
  | 'space_saved'
  | 'space_zone_saved'
  | 'space_import'
  // 底图转换（RQ-004 第二段，v0.7.15）：上传图纸、启用一批底图
  | 'floorplan_upload'
  | 'floorplan_activate'
  // 第一级实时位置（RQ-004，v0.7.17）：刷卡点、项目所在区域
  | 'location_reader_saved'
  | 'items_zone_updated'
  // 平面图收尾（v0.7.19）：派对房等的使用单；换回旧底图、补画轮廓；对客导览的图标
  | 'usage_open'
  | 'usage_end'
  | 'usage_cancel'
  // 房间价格表 5e-3b：按人按小时的使用单加人、移出、换付费人（detail.action 写哪一样）
  | 'usage_guest'
  | 'booking_create'
  | 'booking_confirm'
  | 'booking_reschedule'
  | 'booking_cancel'
  | 'booking_no_show'
  | 'booking_arrive'
  // 12.13 预约技师（docs/TECH_1213.md 第 6 节）：登记已付款、技师接单、钟房确认
  | 'booking_step'
  // 迁移 740：8.2.4 的一报多预约补「有意重叠」标记（迁移写的，经办人为空）
  | 'booking_overlap_backfill'
  // 次卡（v0.7.28 ④）
  | 'count_card_type_saved'
  | 'count_card_sale'
  | 'count_card_refund'
  | 'count_card_expire'
  | 'count_card_opening'
  // 平台核销补录（v0.7.28 ⑤）
  | 'platform_redemption'
  | 'platform_redemption_void'
  | 'platform_settlement'
  | 'platform_settlement_void'
  | 'floorplan_restore'
  | 'floorplan_outline'
  | 'guide_marker_saved'
  | 'guide_markers_detected'
  // 收银完善（RQ-006，v0.7.20）：退款单与作废；券模板、发券规则、发券、无记名券、作废券
  | 'checkout_refund'
  | 'checkout_refund_void'
  | 'coupon_template_saved'
  // 8.1.44：发过券的模板改使用条件（改前、改后、已发几张）
  | 'coupon_terms_changed'
  | 'coupon_rule_saved'
  | 'coupon_issued'
  | 'coupon_batch_created'
  | 'coupon_batch_exported'
  // 8.0.4 会员体系整改（docs/MEMBERSHIP_V804.md）
  | 'member_tag_saved'
  | 'member_tags_exported'
  | 'member_records_exported'
  | 'coupon_campaign_created'
  | 'coupon_campaign_finished'
  | 'coupon_usage_exported'
  | 'sms_outbox_exported'
  | 'sms_sent'
  | 'gift_out_done'
  | 'gift_out_failed'
  | 'gift_out_retried'
  | 'marketing_cost_param_saved'
  | 'marketing_cost_exported'
  | 'coupon_voided'
  // 硬件连接（RQ-001，v0.7.21）：设备登记、启用停用、按采购清单导入、打印任务
  | 'device_created'
  | 'device_updated'
  | 'device_enabled'
  | 'devices_imported'
  // 设备按表格导入（店主 2026-12-16）
  | 'devices_sheet_imported'
  | 'device_job_created'
  // 取消排队、等打印机恢复的打印任务（v0.7.28）
  | 'device_job_canceled'
  // 会员实体卡（v0.7.28）：发卡、补卡；挂失
  | 'member_card_issued'
  | 'member_card_lost'
  // 会员体系 v2（v0.7.23）：已有会员上线定档、手动调整档阶、他店查询
  | 'membership_live'
  | 'member_grade_adjusted'
  // 会员权益（v0.7.24）：导入清单、修改、发布 / 暂缓、自动发放、登记使用、作废登记
  | 'benefits_imported'
  | 'benefit_saved'
  | 'benefit_status'
  | 'benefit_granted'
  | 'benefit_used'
  | 'benefit_use_voided'
  | 'member_lookup'
  // 会员体系 v2 第三期（v0.7.25）：邀请体验、赠送会籍的发起与撤销
  | 'member_trial_created'
  | 'member_trial_cancelled'
  // 会员体系收尾（v0.7.26）：退储值、小程序线上充值入账、停用 / 启用、改手机号、合并
  | 'member_refund'
  // 退储值审批（迁移 1131）：申请单的每一步；每日核对
  | 'refund_request'
  | 'refund_check'
  | 'recharge_online'
  | 'member_status_changed'
  | 'member_phone_changed'
  | 'member_merged'
  // 微信小程序（小程序线）：解绑会员的微信、维护小程序内容、作废结果不确定的操作
  | 'mp_unbind'
  | 'mp_content_saved'
  | 'mp_op_abandoned'
  // 小程序线第二期：店主处理「已付款待处理」的线上充值单
  | 'mp_recharge_resolved'
  // 小程序线第二期 2d：原路退回没退成的，店主重试、已另行处理
  | 'mp_refund_retried'
  | 'mp_refund_handled'
  // 小程序在线客服与客服部工作台（方案 B）
  | 'mp_support_claimed'
  | 'mp_support_replied'
  | 'mp_support_transferred'
  | 'mp_support_closed'
  | 'mp_support_ticket_handled'
  // 员工食堂 · 柚子饭堂（docs/CANTEEN.md）：员工名单的新建、修改、停用、重新开通、员工自己登记；跟柚子说的回信
  | 'canteen_employee'
  | 'canteen_feedback'
  | 'canteen_terminal'
  // 后台「导入一周菜单」（店主 2026-12-12，docs/CANTEEN.md 第 7.1 节）
  | 'canteen_menu_import'
  // 8.0.1 采购组整改：签约供应商的合同 PDF（08）、收货附件（11）、集采导入（06）、赠品台账（09）
  | 'supplier_contract_file'
  | 'supplier_contract_file_removed'
  | 'receipt_attachment'
  | 'request_import'
  | 'gift_receipt'
  | 'stock_transfer'
  // 8.0.3 费用预算与进项发票台账：改预算额度；台账里的发票（登记、认证状态、照片、作废）
  | 'expense_budget'
  | 'input_invoice'
  // 8.0.7 供应链收尾与 ERP P2（docs/ERP_V807.md）：证照与准入、验收标准模板、对账确认链接与供应商的回复、
  // 协议单位与回款、资产卡片与扫码盘点、企业微信推送
  | 'supplier_license'
  | 'supplier_admission'
  | 'acceptance_template'
  | 'recon_link'
  | 'recon_reply'
  | 'ar_unit'
  | 'ar_collection'
  | 'asset_card'
  | 'asset_stocktake'
  // 部门自己的东西（迁移 1083，docs/DEPT_ITEMS.md）：虚拟资产的登记与改动、部门退库的提交与处理
  | 'virtual_asset'
  | 'dept_return'
  // 部门按位置盘点（迁移 1108，docs/DEPT_ASSETS.md 第 5.1 节）
  | 'stock_count'
  // 申请后终止（迁移 1085）
  | 'request_stop'
  // 小仓的位置（迁移 1104）
  | 'dept_place'
  // 入库价格差（迁移 1112）
  | 'receipt_price'
  // 申购留货（迁移 1117）
  | 'request_hold'
  // 部门入库登记（迁移 1114）
  | 'dept_inbound'
  // 部门最低数量（迁移 1120）
  | 'dept_minimum'
  | 'wecom_push'
  // 8.0.9 安保巡场（docs/PATROL_V809.md）：场所的新建、修改、换码、停用 / 启用；作废打卡记录
  | 'patrol_point'
  | 'patrol_checkin_void'
  // 8.0.20 用料与扣料（docs/ERP_V8020.md）：改项目的用料
  | 'item_recipe'
  /** 8.4.5 撤销一条厨房损耗（扣的料一起冲回） */
  | 'kitchen_waste_void'
  /** 餐厅第 1 批：厨房单人点补打、点「不用打了」（docs/DINING_BUFFET_ROOM.md 第 4 节） */
  | 'kitchen_ticket_reprint'
  | 'kitchen_ticket_dismissed'
  /** 水吧下单自动出杯贴（店主 2026-12-12）：后台选杯贴标签机、人点补打、点「不用打了」 */
  | 'cup_label_printer_saved'
  | 'cup_label_reprint'
  | 'cup_label_dismissed'
  // 8.0.20 布草洗涤：品类的新建与修改、开单、作废
  | 'linen_item'
  | 'linen_doc'
  | 'cost_card'
  | 'cost_card_void'
  | 'cost_card_issue'
  // 成本卡按店主样稿重做（迁移 883）：外联部填单换价——新增原料、改价、删除原料
  | 'cost_item'
  | 'cost_item_price'
  | 'cost_item_delete'
  // 成本卡第三次开发（迁移 886）：修改卡、设 / 移除快捷成本卡
  | 'cost_card_revise'
  | 'cost_card_quick'
  | 'cost_card_quick_remove'
  // 成本卡第四次优化（2026-12-14，docs/COST_CARDS.md 第 13 节）：在快捷成本卡面板里改原料与用量
  | 'cost_card_quick_update'
  // 成本卡导入（2026-12-12，docs/COST_CARDS.md 第 12 节）：命令行把厨房的成本卡 Excel 导成原料与快捷成本卡，一次导入记一条
  | 'cost_card_import'
  | 'material_ref_price'
  | 'linen_doc_void'
  // 8.0.21 自定义字段（docs/FINANCE_V8021.md 第 1 节）
  | 'custom_field_def'
  | 'custom_field_value'
  // 8.0.21 开票申请（docs/FINANCE_V8021.md 第 3 节）：申请、登记已开、交给服务商开、驳回、作废
  | 'invoice_request'
  // 8.0.21 银行账户与网银流水（docs/FINANCE_V8021.md 第 4 节）：账户、导入、勾对
  | 'bank_account'
  | 'bank_import'
  | 'bank_match'
  // 8.0.21 批量付款（同上第 5 节）：生成、导出、下载、作废、记已付 / 失败
  | 'payment_batch'
  // 8.0.21 合同模板（同上第 6 节）：新建、改版、停用、导出 Word
  | 'contract_template'
  // 8.0.21 供应商门户（同上第 7 节）：发链接、作废，供应商在链接里报价、确认、发货预告
  | 'supplier_link'
  | 'supplier_reply'
  // 8.0.21 扫码收款（docs/INTEGRATIONS_V8021.md 第 2 节）：开始收款、原路退回、重试、线下已退
  | 'pay_terminal'
  // 8.0.21 平台验券（同上第 3 节）：验券、撤销核销、转补录
  | 'platform_verify'
  // 8.0.21 OTA 渠道订单（同上第 4 节）：渠道的新建与修改、导入、订单建 / 改 / 取消预约
  | 'ota_channel'
  | 'ota_import'
  | 'ota_order'
  // 8.0.21 供应商收款账户（Codex 安全审查后补，迁移 151）：应付岗改账户、另一人复核
  | 'supplier_bank'
  // 8.1.1 UI 工作台：发布、回滚（谁、什么时候、改了哪几屏，GZ3）；8.1.2 撤销定时发布、导入设计包
  | 'studio_publish'
  | 'studio_rollback'
  | 'studio_cancel'
  | 'studio_pack_import'
  // 采购商城（8.1.32）：SKU 的新建、修改、提交、审核、停用、改动（detail.action 写是哪一样）
  | 'mall_sku'
  // Design 素材库（店主 2026-11-24，docs/BOARDS.md 第 4 节）
  | 'design_asset_upload'
  | 'design_asset_edit'
  | 'material_images'
  | 'material_images_imported'
  | 'request_dispatch'
  | 'mall_terminate'
  | 'po_reject_followup'
  | 'design_asset_archive'
  | 'design_slot_assign'
  // 备用金申用（8.1.42；8.1.42 以前的记录是 pool_use）：申用、提交 / 撤回报销、更新补单、作废（detail.action 写是哪一样）
  | 'petty_use'
  // 8.1.9 库管入库台账导入
  | 'receipt_import'
  // 8.1.20 出入库台账导入
  | 'ledger_import'
  // 8.3.60 采购商城 SKU 批量导入（detail 写建了哪些、是否提交审核）
  | 'mall_sku_import'
  // 价目表录入（docs/PRICE_CATALOG.md）：导入草稿、切换生效、回滚、改价、停用（detail.action 写是哪一样）
  | 'price_catalog'
  | 'price_sync_failed'
  | 'price_sync_retried'
  // 商品库（docs/PRODUCT_LIBRARY.md）：建类目、改类目、归类（含换码）、改备注（detail.action 写是哪一样）；自动同步建档不记审计
  | 'product_library'
  // 8.1.9 签赠：新建、修改签赠券类型（知识库），签赠发放；作废签赠券记 coupon_voided（与券一样）
  | 'gift_type'
  | 'gift_issue'
  // 8.1.10 急采后补合同；核库转领用（库管核库、部门答复替代，detail 写领用、替代、转采购）
  | 'po_contract_added'
  | 'request_stock'
  // 8.1.15 前台（块 A，docs/FRONTDESK_RISK_V8115.md）：手牌绑 / 解绑芯片号、黑名单的登记与解除、发牌被黑名单拦下、
  // 发牌后的异常处置（提醒、加收、上报、外出、返回、未结离店）与待办的指派、处理结果
  | 'hand_tag_card'
  | 'blacklist_added'
  | 'blacklist_lifted'
  | 'checkin_blocked'
  | 'visit_incident'
  | 'incident_assigned'
  | 'incident_resolved'
  // 8.1.15 块 B1（docs/DINING_V8115.md）：桌台动作——清台、维修、恢复、并台、拆台
  | 'table_clear'
  | 'table_maintenance'
  | 'table_restore'
  | 'table_merge'
  | 'table_split'
  // 8.1.15 菜品管理（docs/DISHES_V8115.md）：新增 / 编辑、上下架、改价、导入
  | 'dish_saved'
  | 'dish_active_set'
  | 'dish_price_changed'
  | 'dishes_imported'
  // 8.1.39：菜品的计价方式（按价目 / 时价、杂项 / 称重）；包房转挂账
  | 'dish_price_mode'
  | 'table_park'
  // 8.2.4 餐饮（docs/V8224_DINING.md）：菜品单独设档口、包房房型、返台
  | 'items_station_pinned'
  | 'dining_room_type_saved'
  | 'table_return'
  // 餐厅第 4 批（docs/DINING_BUFFET_ROOM.md 第 5.3 节）：包房结单、撤销结单
  | 'table_room_close'
  | 'table_room_reopen'
  // 8.1.40：导出券的发放台账；生成一批礼品卡
  | 'coupon_ledger_export'
  | 'gift_card_batch'
  // 8.1.15 房态中心：服务房间的登记、续钟、换房、退房、并房 / 拆并，改房态（待清、清洁完成、维修、恢复），后台的房型
  | 'room_center_register'
  | 'room_center_extend'
  // 包房技师终端（店主 2026-12-09，docs/ROOM_TERMINAL.md）：绑定 / 解绑、暂停 / 恢复计时、提交给钟房的申请与处理、呼叫服务
  | 'room_terminal_bind'
  | 'room_terminal_unbind'
  | 'room_terminal_pause'
  | 'room_terminal_resume'
  | 'room_terminal_request'
  | 'room_terminal_request_handled'
  | 'room_terminal_call'
  // 座位屏（技师板块第 6 批，docs/TECH_1216.md 第 5 节）：刷手牌下单、钟房 2 分钟内撤销
  | 'seat_order_placed'
  | 'seat_order_cancelled'
  // 对客按摩双 APK（包房按摩 / 休息按摩，2026-12-19）：员工固定权限卡管理、解锁、方式 C 下单与康美排房
  | 'massage_unlock_card_saved'
  | 'massage_unlock_card_revoked'
  | 'guest_massage_unlocked'
  | 'guest_massage_order_placed'
  | 'guest_massage_extended'
  | 'guest_massage_order_arranged'
  | 'guest_massage_order_cancelled'
  | 'guest_massage_session_start'
  | 'guest_massage_session_finish'
  // 对客按摩双 APK 的设备绑定（店主 2026-12-23，docs/ROOM_TERMINAL.md 第 11 节）：后台输入电视上的终端号绑位置、解绑
  | 'guest_massage_device_bind'
  | 'guest_massage_device_unbind'
  | 'room_center_move'
  | 'room_center_checkout'
  // CRM 房态 P02：下钟后自动转待清（每分钟的任务，经办人「系统」）、项目安排一次出单
  | 'room_center_auto_checkout'
  | 'room_center_batch_register'
  // CRM 房态第二份文档 需求 8：详情里切换过夜 / 不过夜
  | 'room_center_overnight'
  | 'room_center_merge'
  | 'room_center_revoke'
  | 'room_center_backfill'
  // 第 3 批 3b（店主 2026-12-15）：开始计费、撤销计费；3d-1：换付费人
  | 'room_fee_start'
  | 'room_fee_revoke'
  | 'room_fee_payer'
  // 房间价格表 5e-2a（JG18）：按摩类房计费中又上钟，下钟后免费到点前台点「还在」
  | 'room_fee_still_here'
  // 8.3.57 FL4（房5）：改已做完的安排
  | 'session_amend'
  | 'room_center_overnight_photo'
  // 差评评查（店主 2026-12-09，docs/CS_REVIEWS.md）
  | 'cs_review_submit'
  | 'cs_review_edit'
  | 'cs_review_update'
  | 'cs_review_forward'
  | 'cs_review_reply'
  | 'cs_review_seen'
  | 'cs_reviews_settings_saved'
  | 'room_center_add_item'
  // 1206-05：排队等房（排进去、取消）
  | 'room_wait'
  // 房态功能优化（店主 2026-12-11，docs/CRM_ROOM_FLOW.md 第 32–37 节）：客人提醒、待清指排、提成人 / 扩钟人、拆项
  | 'room_reminder'
  | 'room_clean_assign'
  // 查房员（店主 2026-12-14，docs/CRM_ROOM_FLOW.md 第 49 节）：设今天的查房员；第 50 节起清房员也是这一种（detail.duty）
  | 'room_inspectors_set'
  | 'room_credit'
  | 'frontdesk_line_split'
  | 'room_center_goods'
  | 'room_center_wormhole'
  | 'hall_zone_saved'
  | 'room_center_state'
  | 'room_category'
  // 店主 2026-12-15 房间第 2 批：房型的收费方案（detail.before / after，docs/ROOM_BILLING_1215.md 第 3.2 节）
  | 'room_fee_plan'
  // 店主 2026-12-16 房间价格表 5d：价格表的组头、行、一起改、改回去（detail.summary；明细在 room_price_changes）
  | 'room_price_table'
  // 8.1.15 技师管理（docs/TECHNICIANS_V8115.md）：组别、班次、排班与临时调班、休假单（detail.action：申请、批准、驳回、撤回、销假）、主播报终端的接管与放下
  | 'technician_group'
  | 'technician_shift'
  | 'technician_schedule'
  | 'technician_leave'
  | 'clock_announcer'
  // 8.1.15 会员卡押金（收、退，detail.kind 写是哪一样）、退卡
  | 'member_card_deposit'
  | 'member_card_returned'
  // 8.1.17 第二家店改本店价（docs/FRONTDESK_V8117.md 第 6 节，BW-11）：改前改后、那时的全公司价、原因；菜品的另记进改价记录
  | 'store_price_changed'
  // 8.1.17 菜品（docs/DISHES_V8117.md 第 6 节）：排序、批量上下架、删除（下架并隐藏）、恢复
  | 'dishes_sorted'
  | 'dishes_active_bulk'
  // 菜品理顺第 3c 批：批量改档口、售卖餐段、能点的分区
  | 'dishes_fields_bulk'
  | 'dish_deleted'
  | 'dish_restored'
  // 菜品理顺第 1 批（docs/DISH_UNIFY.md 第 3 节，LS12）：要清理的菜成批删除
  | 'dishes_cleanup'
  // 店主 2026-12-16（LS17）：升级 763 一次清掉当时「已删除的菜」，每道一条（staff_id 为空，照 918）
  | 'dishes_purged'
  // 菜品 SKU 表（店主 2026-12-14，dish-sheet.ts）：上传一份表、退回上一份
  | 'dish_sheet_uploaded'
  | 'dish_locations_converted'
  | 'kitchen_station_outlets_filled'
  // 第 3 批 3a（SM8）：升级时分组默认档口落到菜上
  | 'dish_group_stations_materialized'
  | 'dish_sheet_rolled_back'
  // 第 3 批 3d（SM11）：升级 918 把几档价并成一个售价（迁移里每道菜写一条 dish_one_price）、菜品管理顶上那份清单点了「知道了」
  | 'dish_one_price'
  | 'dish_one_price_notice_ack'
  // 菜品理顺第 4d 批（docs/DISH_UNIFY.md 第 6 节，LS4）：同名菜确认合并
  | 'dishes_merged'
  // 8.1.16 菜品维护的「结果待确认」：确认作废一个操作编号（Codex 审查 d12390f 的 P1，docs/DISHES_V8115.md 第 9 节）
  | 'dish_op_abandoned'
  // 8.1.44 前台备注（docs/V8144_CASHIER.md）：写一条、撤下一条
  | 'visit_remark'
  | 'visit_remark_removed'
  // 1 米以下儿童（店主 2026-12-17，docs/KIDS_REGISTRATION.md）：在店里改记在这张牌上的男童、女童人数
  | 'visit_kids'
  // 8.2.3 前台（docs/V8223_FRONTDESK.md）：改客人类别、改客人偏好、客诉标已处理
  | 'visit_category'
  | 'guest_preferences'
  | 'complaint_resolved'
  // 员工办公 v1.1 第 2 批（docs/OA_MOBILE.md）：排班发布、排班授权与撤销
  | 'oa_schedule_published'
  | 'oa_schedule_grant_created'
  | 'oa_schedule_grant_revoked'
  // 员工办公 v1.1 第 5 批（docs/OA_MOBILE.md）：公司公告发布、编辑与撤回
  | 'oa_announcement_published'
  | 'oa_announcement_updated'
  | 'oa_announcement_recalled'
  // 员工小程序线（docs/STAFF_MP.md）：微信绑定与解开、后台的开关（登录、退出、改密码照用上面的，detail 里写 via: staffmp）
  | 'staffmp_wechat_bound'
  | 'staffmp_wechat_unbound'
  | 'staffmp_settings_changed'
  // 员工小程序线 E：员工账号与柚子饭堂账号对上、解开（docs/STAFF_MP.md 第 5.4 节）
  | 'staffmp_canteen_linked'
  | 'staffmp_canteen_unlinked'
  // 技师手机端（docs/TECH_MOBILE.md）：设置、一人一机绑定与强解、换机审批、预约接钟确认与婉拒、提成申诉
  | 'tech_mobile_settings_saved'
  | 'tech_mobile_device_bound'
  | 'tech_mobile_device_unbound'
  | 'tech_mobile_rebind_requested'
  | 'tech_mobile_rebind_decided'
  | 'tech_mobile_booking_push'
  | 'tech_mobile_booking_confirm'
  | 'tech_mobile_booking_decline'
  | 'tech_mobile_dispatch_accept'
  | 'tech_mobile_session_start'
  | 'tech_mobile_session_finish'
  | 'tech_mobile_dispute_created'
  | 'tech_mobile_dispute_resolved'
  // 技师 0→1 断点治理第 2 批（店主 2026-12-22）：漏起钟补录时长、OA 工资表一键拉取技师提成
  | 'tech_duration_adjusted'
  | 'oa_payroll_tech_commission_pulled'
  | 'board_release';

export interface AuditEntry {
  staffId: number | null;
  action: AuditAction;
  targetType?: string;
  targetId?: string | number;
  detail?: Record<string, unknown>;
  ip?: string;
  businessDate?: string;
}

/** 审计记在当前门店（8.0.22）：不在事务里写的也记对（门店显式传，不靠事务开头的设置）。返回这一条的编号（桌台导入的操作编号指向它，2026-12-13） */
export async function writeAudit(db: Db, entry: AuditEntry & { storeId?: number }): Promise<number> {
  const storeId = entry.storeId ?? currentStoreId();
  // 本店照旧不写这一列（默认值就是本店，只有一家店时与以往完全一样）
  const storeCol = storeId === DEFAULT_STORE_ID ? db`` : db`, store_id`;
  const storeVal = storeId === DEFAULT_STORE_ID ? db`` : db`, ${storeId}`;
  // 请求编号（8.1.48，迁移 490）：请求里写的记上，日志与审计能对上；自动任务里没有
  const [row] = await db<{ id: number }[]>`
    INSERT INTO audit_logs (staff_id, action, target_type, target_id, detail, ip, business_date, request_id ${storeCol})
    VALUES (${entry.staffId}, ${entry.action}, ${entry.targetType ?? null},
            ${entry.targetId == null ? null : String(entry.targetId)},
            ${db.json((entry.detail ?? {}) as never)}, ${entry.ip ?? null}, ${entry.businessDate ?? null}, ${currentRequestId() ?? null} ${storeVal})
    RETURNING id`;
  return Number(row!.id);
}
