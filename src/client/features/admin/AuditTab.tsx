import { useState } from 'react';
import { Download } from 'lucide-react';
import { auditQuery, useAudit } from '../../lib/queries';
import { useSession } from '../../lib/session';
import { downloadUrl, formatDateTime } from '../../lib/utils';
import { DateNav } from '../../components/DateNav';
import { EmptyState } from '../../components/EmptyState';
import { Badge, Button, Card, Segmented, Skeleton } from '../../components/ui';

const ACTION_LABELS: Record<string, { label: string; tone: 'neutral' | 'pine' | 'clay' | 'lake' | 'yuzu' | 'ember' }> = {
  login: { label: '登录', tone: 'neutral' },
  login_failed: { label: '登录失败', tone: 'clay' },
  auth_granted: { label: '当场授权', tone: 'ember' },
  auth_failed: { label: '授权失败', tone: 'clay' },
  logout: { label: '退出', tone: 'neutral' },
  password_changed: { label: '修改密码', tone: 'neutral' },
  price_catalog: { label: '全品类价目表', tone: 'neutral' },
  price_sync_failed: { label: '价目表没同步到房间、台位', tone: 'clay' },
  price_sync_retried: { label: '重新同步价目表', tone: 'neutral' },
  product_library: { label: '商品库', tone: 'neutral' },
  leisure_setup: { label: '按价目表建台位', tone: 'neutral' },
  staff_created: { label: '添加员工', tone: 'pine' },
  staff_updated: { label: '修改员工', tone: 'pine' },
  staff_password_reset: { label: '重置密码', tone: 'ember' },
  org_department_updated: { label: '改部门名称、上级与主管', tone: 'neutral' },
  org_department_created: { label: '新建部门', tone: 'neutral' },
  org_department_deleted: { label: '删除部门', tone: 'clay' },
  employee_profile_updated: { label: '改员工档案', tone: 'neutral' },
  employee_left: { label: '办理离职', tone: 'ember' },
  employee_rehired: { label: '办理复职', tone: 'neutral' },
  oa_shift_saved: { label: '考勤班次', tone: 'neutral' },
  oa_location_saved: { label: '打卡点', tone: 'neutral' },
  oa_group_saved: { label: '考勤组', tone: 'neutral' },
  oa_schedule_saved: { label: '排班', tone: 'neutral' },
  oa_face_reviewed: { label: '人脸审核', tone: 'neutral' },
  oa_face_consent: { label: '人脸同意', tone: 'neutral' },
  oa_face_rules_saved: { label: '刷脸规则', tone: 'neutral' },
  oa_avatar: { label: '换头像', tone: 'neutral' },
  oa_attendance_settled: { label: '重新结算考勤', tone: 'neutral' },
  oa_attendance_outwork: { label: '外勤算不算出勤', tone: 'neutral' },
  oa_leave_type_saved: { label: '假种设置', tone: 'neutral' },
  oa_leave_adjusted: { label: '调整假期余额', tone: 'neutral' },
  oa_leave_granted: { label: '发放年假', tone: 'neutral' },
  oa_approval_template_saved: { label: '审批模板设置', tone: 'neutral' },
  oa_holidays_saved: { label: '节假日表', tone: 'neutral' },
  oa_staff_imported: { label: '批量开通员工账号', tone: 'neutral' },
  oa_im_dept_group_created: { label: '建部门群', tone: 'neutral' },
  oa_im_group_dissolved: { label: '解散群聊', tone: 'neutral' },
  oa_directory_settings_saved: { label: '通讯录手机号可见范围', tone: 'neutral' },
  oa_payslip_template_saved: { label: '工资条模板', tone: 'neutral' },
  oa_payroll_batch_created: { label: '新建工资表', tone: 'neutral' },
  oa_payroll_imported: { label: '导入工资表', tone: 'neutral' },
  oa_payroll_edited: { label: '修改工资表', tone: 'neutral' },
  oa_payroll_batch_voided: { label: '作废工资表', tone: 'ember' },
  oa_payroll_published: { label: '发放工资条', tone: 'pine' },
  oa_payroll_reminded: { label: '提醒签收工资条', tone: 'neutral' },
  position_chosen: { label: '自选新岗位', tone: 'pine' },
  member_created: { label: '新建会员', tone: 'lake' },
  member_updated: { label: '修改会员', tone: 'lake' },
  recharge_created: { label: '充值', tone: 'lake' },
  consumption_created: { label: '消费', tone: 'yuzu' },
  consumption_reversed: { label: '撤销', tone: 'clay' },
  consume_rejected: { label: '余额不足', tone: 'yuzu' },
  duplicate_blocked: { label: '重复提交', tone: 'ember' },
  operation_abandoned: { label: '作废待确认记账', tone: 'ember' },
  settlement_closed: { label: '确认日结', tone: 'pine' },
  settings_updated: { label: '修改规则', tone: 'ember' },
  blob_read_failed: { label: '附件读取失败', tone: 'clay' },
  blob_backfilled: { label: '附件回填到库外', tone: 'neutral' },
  blob_pulled_back: { label: '附件搬回库里', tone: 'neutral' },
  blob_gc_quarantined: { label: '附件移入隔离区', tone: 'ember' },
  blob_gc_restored: { label: '附件从隔离区拿回', tone: 'pine' },
  blob_gc_purged: { label: '隔离期满清理附件', tone: 'clay' },
  blob_db_copies_purged: { label: '清理附件库内旧副本', tone: 'clay' },
  blob_purge_validated: { label: '封口核验附件清列约束', tone: 'pine' },
  store_saved: { label: '门店档案', tone: 'ember' },
  entity_saved: { label: '公司主体', tone: 'ember' },
  staff_stores_saved: { label: '员工挂门店', tone: 'ember' },
  store_switched: { label: '换门店', tone: 'neutral' },
  canteen_employee: { label: '员工食堂名单', tone: 'pine' },
  canteen_menu_import: { label: '导入饭堂菜单', tone: 'ember' },
  plan_saved: { label: '保存套餐', tone: 'neutral' },
  item_saved: { label: '保存项目', tone: 'neutral' },
  item_no_service_fee: { label: '改不收服务费', tone: 'neutral' },
  item_deleted: { label: '删除项目', tone: 'clay' },
  item_restored: { label: '恢复项目', tone: 'neutral' },
  export: { label: '导出', tone: 'neutral' },
  opening_imported: { label: '导入期初余额', tone: 'ember' },
  member_history_imported: { label: '导入旧系统流水', tone: 'ember' },
  member_history_voided: { label: '作废旧系统流水', tone: 'clay' },
  opening_voided: { label: '作废期初', tone: 'clay' },
  frontdesk_checkin: { label: '接待发牌', tone: 'pine' },
  frontdesk_swap: { label: '换牌', tone: 'lake' },
  frontdesk_group: { label: '同行绑牌', tone: 'lake' },
  frontdesk_bind_member: { label: '买单时记会员', tone: 'lake' },
  frontdesk_detach_member: { label: '撤下会员', tone: 'clay' },
  frontdesk_pay_by: { label: '设 / 撤代付', tone: 'lake' },
  member_pay_pin_set: { label: '设消费密码', tone: 'lake' },
  member_pay_pin_change: { label: '改消费密码', tone: 'lake' },
  member_pay_pin_cancel: { label: '取消消费密码', tone: 'clay' },
  wallet_pay_proof: { label: '储值付款当场凭证', tone: 'lake' },
  wallet_pay_grant: { label: '经理授权储值付款', tone: 'clay' },
  frontdesk_cancel: { label: '撤销来访', tone: 'clay' },
  frontdesk_post: { label: '手牌挂账', tone: 'yuzu' },
  frontdesk_line_discount: { label: '单项打折', tone: 'ember' },
  frontdesk_line_discount_revoke: { label: '撤下单项折扣', tone: 'neutral' },
  tag_deposit_received: { label: '收手牌押金', tone: 'yuzu' },
  tag_away_locked: { label: '锁牌外出', tone: 'clay' },
  tag_away_unlocked: { label: '锁牌解锁', tone: 'lake' },
  tag_away_due: { label: '外出到点', tone: 'ember' },
  overtime_reminder_dismissed: { label: '取消超时提醒', tone: 'yuzu' },
  guest_handled: { label: '客人待处理：已处理', tone: 'yuzu' },
  frontdesk_bill_locked: { label: '结账锁单', tone: 'clay' },
  frontdesk_bill_unlocked: { label: '结账解锁', tone: 'lake' },
  frontdesk_bill_adjustment: { label: '整单调整', tone: 'yuzu' },
  frontdesk_bill_adjustment_revoke: { label: '撤销整单调整', tone: 'lake' },
  frontdesk_ticket_downgrade: { label: '门票降档', tone: 'yuzu' },
  frontdesk_ticket_downgrade_revoke: { label: '撤销门票降档', tone: 'lake' },
  frontdesk_group_buy_hold: { label: '登记团购券', tone: 'yuzu' },
  frontdesk_group_buy_hold_remove: { label: '撤掉团购券', tone: 'lake' },
  group_package_saved: { label: '保存管家套餐', tone: 'yuzu' },
  group_booking_created: { label: '新建团队预订', tone: 'yuzu' },
  group_booking_updated: { label: '改团队预订', tone: 'yuzu' },
  group_booking_count: { label: '团队调人数', tone: 'yuzu' },
  group_booking_completed: { label: '团队结束接待', tone: 'lake' },
  group_booking_reopened: { label: '团队重新打开', tone: 'lake' },
  group_booking_cancelled: { label: '取消团队预订', tone: 'lake' },
  group_booking_signed: { label: '团队负责人签字', tone: 'yuzu' },
  group_booking_imported: { label: '导入团队预订', tone: 'yuzu' },
  frontdesk_team_leave: { label: '团队成员先离场', tone: 'lake' },
  frontdesk_pay_by_leave: { label: '代付离场', tone: 'lake' },
  team_preauth: { label: '团队预授权', tone: 'ember' },
  frontdesk_ticket_discount: { label: '门票打折', tone: 'yuzu' },
  frontdesk_ticket_discount_revoke: { label: '门票恢复原价', tone: 'lake' },
  cashier_request_submit: { label: '提交收银申请', tone: 'ember' },
  cashier_request_decide: { label: '处理收银申请', tone: 'lake' },
  dining_kitchen_flags: { label: '等叫 / 起菜 / 加急 / 打包', tone: 'yuzu' },
  tag_deposit_refunded: { label: '退手牌押金', tone: 'lake' },
  emenu_order: { label: '平板点餐下单', tone: 'yuzu' },
  // 管家部（8.0.12）：建档、余额核对、凭证、预约接待、交班、名称核准、导出等都记在这一类，详情里的「label」写着具体是哪一样
  concierge_record: { label: '管家部记录', tone: 'pine' },
  concierge_upload: { label: '管家部上传凭证照片', tone: 'lake' },
  emenu_saved: { label: '电子菜单', tone: 'neutral' },
  emenu_draft: { label: '电子菜单初稿', tone: 'neutral' },
  order_pin_set: { label: '生成点单密码', tone: 'ember' },
  auth_pin_set: { label: '生成授权密码', tone: 'ember' },
  auth_pin_cleared: { label: '收回授权密码', tone: 'neutral' },
  auth_card_bound: { label: '绑权限卡', tone: 'ember' },
  auth_card_unbound: { label: '解绑权限卡', tone: 'neutral' },
  auth_quick_abandoned: { label: '作废没回音的授权设置', tone: 'neutral' },
  order_pin_cleared: { label: '收回点单密码', tone: 'ember' },
  order_pin_failed: { label: '点单密码不对', tone: 'clay' },
  frontdesk_void: { label: '作废明细', tone: 'clay' },
  frontdesk_abandon: { label: '作废待确认操作', tone: 'ember' },
  frontdesk_ticket: { label: '改票种', tone: 'lake' },
  frontdesk_checkout: { label: '结账', tone: 'pine' },
  frontdesk_checkout_void: { label: '反结账', tone: 'clay' },
  ticket_type_saved: { label: '保存票种', tone: 'neutral' },
  shift_started: { label: '开班', tone: 'lake' },
  shift_closed: { label: '交班', tone: 'pine' },
  shift_blind_counted: { label: '交班报实点', tone: 'lake' },
  shift_joined: { label: '加入钱箱', tone: 'lake' },
  shift_left: { label: '离开钱箱', tone: 'neutral' },
  hand_tags_created: { label: '建手牌', tone: 'neutral' },
  hand_tags_imported: { label: '导入柜号清单', tone: 'ember' },
  hand_tag_locked: { label: '锁定手牌', tone: 'ember' },
  hand_tag_unlocked: { label: '解锁手牌', tone: 'neutral' },
  locker_opened: { label: '远程开柜', tone: 'ember' },
  locker_card_written: { label: '发卡器写手牌', tone: 'ember' },
  locker_card_cleared: { label: '发卡器清手牌', tone: 'neutral' },
  locker_select_opened: { label: '远程开手机柜', tone: 'ember' },
  locker_select_released: { label: '释放手机柜', tone: 'neutral' },
  locker_clothes_synced: { label: '同步衣柜锁态', tone: 'lake' },
  locker_clothes_reconciled: { label: '对账衣柜锁态', tone: 'neutral' },
  locker_clothes_cleaned: { label: '刷新衣柜清洁', tone: 'pine' },
  hand_tag_updated: { label: '修改手牌', tone: 'neutral' },
  master_tag_created: { label: '新增万能卡', tone: 'pine' },
  master_tag_updated: { label: '修改万能卡', tone: 'neutral' },
  master_tag_card: { label: '万能卡录 / 解绑芯片号', tone: 'lake' },
  master_tag_deleted: { label: '删除万能卡', tone: 'clay' },
  master_tag_locker_opened: { label: '万能卡刷开锁柜', tone: 'ember' },
  master_tag_card_synced: { label: '发卡器写万能卡', tone: 'lake' },
  technician_saved: { label: '保存技师', tone: 'neutral' },
  commission_call_confirmed: { label: '确认扩钟提成', tone: 'ember' },
  technician_phone_viewed: { label: '看技师电话', tone: 'lake' },
  technicians_imported: { label: '导入技师名册', tone: 'ember' },
  items_technician_updated: { label: '调整需要技师的项目', tone: 'neutral' },
  member_refund: { label: '退储值', tone: 'clay' },
  refund_request: { label: '退储值申请', tone: 'clay' },
  refund_check: { label: '退储值核对', tone: 'pine' },
  recharge_online: { label: '线上充值', tone: 'lake' },
  member_status_changed: { label: '停用 / 启用会员', tone: 'ember' },
  member_phone_changed: { label: '改会员手机号', tone: 'ember' },
  member_merged: { label: '合并会员', tone: 'ember' },
  // 8.1.15 前台（块 A）：芯片号、黑名单、发牌前风控、发牌后的异常处置
  hand_tag_card: { label: '手牌绑 / 解绑芯片号', tone: 'neutral' },
  blacklist_added: { label: '加入黑名单', tone: 'clay' },
  blacklist_lifted: { label: '解除黑名单', tone: 'lake' },
  checkin_blocked: { label: '发牌被黑名单拦下', tone: 'clay' },
  visit_incident: { label: '异常处置', tone: 'yuzu' },
  incident_assigned: { label: '异常待办指派', tone: 'lake' },
  incident_resolved: { label: '异常待办处理结果', tone: 'pine' },
  // 8.1.44 前台备注
  visit_remark: { label: '前台备注', tone: 'neutral' },
  // 1 米以下儿童（店主 2026-12-17）：在店里改记在这张牌上的男童、女童人数
  visit_kids: { label: '改儿童人数', tone: 'neutral' },
  visit_remark_removed: { label: '撤下前台备注', tone: 'clay' },
  visit_category: { label: '改客人类别', tone: 'lake' },
  guest_preferences: { label: '改客人偏好', tone: 'lake' },
  complaint_resolved: { label: '客诉标已处理', tone: 'pine' },
  // 8.1.15 块 B（docs/DINING_V8115.md）：桌台动作
  table_clear: { label: '清台', tone: 'neutral' },
  table_maintenance: { label: '桌台维修', tone: 'clay' },
  table_restore: { label: '桌台恢复', tone: 'pine' },
  table_merge: { label: '并台', tone: 'lake' },
  table_split: { label: '拆台', tone: 'lake' },
  table_park: { label: '包房转挂账', tone: 'ember' },
  // 餐厅第 4 批（docs/DINING_BUFFET_ROOM.md 第 5.3 节）
  table_room_close: { label: '包房结单', tone: 'ember' },
  table_room_reopen: { label: '撤销结单', tone: 'clay' },
  // 8.2.4 餐饮（docs/V8224_DINING.md）
  items_station_pinned: { label: '菜品单独设档口', tone: 'neutral' },
  dining_room_type_saved: { label: '保存包房房型', tone: 'neutral' },
  table_return: { label: '返台补低消', tone: 'ember' },
  coupon_ledger_export: { label: '导出券台账', tone: 'lake' },
  coupon_terms_changed: { label: '改已发券的使用条件', tone: 'clay' },
  gift_card_batch: { label: '生成礼品卡', tone: 'lake' },
  // 菜品管理（8.1.15，docs/DISHES_V8115.md）
  dish_saved: { label: '保存菜品', tone: 'neutral' },
  dish_active_set: { label: '菜品上下架', tone: 'neutral' },
  dish_price_changed: { label: '菜品改价', tone: 'ember' },
  dish_price_mode: { label: '菜品计价方式', tone: 'ember' },
  dishes_imported: { label: '导入菜品', tone: 'ember' },
  // 8.1.15 房态中心
  room_center_register: { label: '房态中心 · 登记', tone: 'lake' },
  room_terminal_bind: { label: '包房终端 · 绑定房间', tone: 'neutral' },
  seat_order_placed: { label: '座位屏 · 刷手牌下单', tone: 'neutral' },
  seat_order_cancelled: { label: '休息按摩 · 钟房撤销', tone: 'ember' },
  massage_unlock_card_saved: { label: '按摩权限卡 · 绑定', tone: 'neutral' },
  massage_unlock_card_revoked: { label: '按摩权限卡 · 停用', tone: 'ember' },
  guest_massage_unlocked: { label: '对客按摩 · 权限卡解锁', tone: 'neutral' },
  guest_massage_order_placed: { label: '对客按摩 · 刷手牌下单', tone: 'neutral' },
  guest_massage_extended: { label: '对客按摩 · 二次确认加钟', tone: 'yuzu' },
  guest_massage_order_arranged: { label: '对客按摩 · 康美已排房', tone: 'pine' },
  guest_massage_order_cancelled: { label: '对客按摩 · 取消待排房单', tone: 'ember' },
  guest_massage_device_bind: { label: '对客按摩 · 电视绑定位置', tone: 'neutral' },
  guest_massage_device_unbind: { label: '对客按摩 · 电视解绑', tone: 'ember' },
  room_terminal_unbind: { label: '包房终端 · 解绑', tone: 'neutral' },
  room_terminal_pause: { label: '包房终端 · 暂停计时', tone: 'yuzu' },
  room_terminal_resume: { label: '包房终端 · 恢复计时', tone: 'lake' },
  room_terminal_request: { label: '包房终端 · 提交钟房申请', tone: 'yuzu' },
  room_terminal_request_handled: { label: '包房终端 · 钟房处理申请', tone: 'lake' },
  room_terminal_call: { label: '包房终端 · 呼叫服务', tone: 'neutral' },
  room_center_extend: { label: '房态中心 · 续钟', tone: 'lake' },
  room_center_move: { label: '房态中心 · 换房', tone: 'yuzu' },
  room_center_checkout: { label: '房态中心 · 退房', tone: 'pine' },
  room_center_auto_checkout: { label: '房态中心 · 下钟后自动转待清', tone: 'pine' },
  room_center_batch_register: { label: '房态中心 · 项目安排一次出单', tone: 'pine' },
  room_center_overnight: { label: '房态中心 · 改过夜', tone: 'lake' },
  room_center_merge: { label: '房态中心 · 并房 / 拆并', tone: 'yuzu' },
  room_center_revoke: { label: '房态中心 · 撤房', tone: 'clay' },
  room_center_backfill: { label: '房态中心 · 补单', tone: 'yuzu' },
  room_fee_start: { label: '房态中心 · 开始计费', tone: 'pine' },
  room_fee_still_here: { label: '房态中心 · 还在（接着计费）', tone: 'pine' },
  room_fee_revoke: { label: '房态中心 · 撤销计费', tone: 'clay' },
  room_fee_payer: { label: '房态中心 · 房费换付费人', tone: 'clay' },
  session_amend: { label: '房态中心 · 改已做完的安排', tone: 'clay' },
  room_center_overnight_photo: { label: '房态中心 · 留夜确认单', tone: 'lake' },
  cs_review_submit: { label: '差评公示 · 登记', tone: 'lake' },
  cs_review_edit: { label: '差评公示 · 修改差评', tone: 'yuzu' },
  cs_review_update: { label: '差评公示 · 对客回复', tone: 'lake' },
  cs_review_forward: { label: '差评公示 · 转发抄送', tone: 'lake' },
  cs_review_reply: { label: '差评公示 · 部门回复', tone: 'lake' },
  cs_review_seen: { label: '差评公示 · 查看留痕', tone: 'pine' },
  cs_reviews_settings_saved: { label: '差评公示 · 应用开关', tone: 'yuzu' },
  room_center_add_item: { label: '房态中心 · 加项目', tone: 'lake' },
  // 房态功能优化（店主 2026-12-11）
  room_reminder: { label: '房态中心 · 客人提醒', tone: 'lake' },
  room_clean_assign: { label: '房态中心 · 指派查房', tone: 'pine' },
  room_inspectors_set: { label: '房态中心 · 设清房员 / 查房员', tone: 'pine' },
  room_credit: { label: '房态中心 · 提成人 / 扩钟人', tone: 'yuzu' },
  frontdesk_line_split: { label: '前台 · 拆项', tone: 'yuzu' },
  room_wait: { label: '房态中心 · 排队等房', tone: 'lake' },
  room_center_goods: { label: '房态中心 · 零售与杂项', tone: 'yuzu' },
  room_center_wormhole: { label: '房态中心 · 虫洞', tone: 'lake' },
  hall_zone_saved: { label: '休息大厅分区', tone: 'neutral' },
  room_center_state: { label: '房态中心 · 改房态', tone: 'ember' },
  room_category: { label: '房态中心 · 房型', tone: 'pine' },
  room_fee_plan: { label: '房间 · 房型收费', tone: 'yuzu' },
  room_price_table: { label: '房间 · 价格表', tone: 'yuzu' },
  // 8.1.15 技师管理
  technician_group: { label: '技师组别', tone: 'neutral' },
  technician_shift: { label: '技师班次', tone: 'neutral' },
  technician_schedule: { label: '技师排班', tone: 'neutral' },
  technician_leave: { label: '技师休假', tone: 'ember' },
  clock_announcer: { label: '叫号播报终端', tone: 'neutral' },
  // 会员实体卡（v0.7.28）与押金、退卡（8.1.15）
  member_card_issued: { label: '发卡 / 补卡', tone: 'lake' },
  member_card_lost: { label: '挂失会员卡', tone: 'ember' },
  member_card_deposit: { label: '会员卡押金', tone: 'pine' },
  member_card_returned: { label: '退卡', tone: 'clay' },
  // 8.1.16 菜品维护结果待确认时确认作废
  dish_op_abandoned: { label: '作废菜品操作', tone: 'clay' },
  // 8.1.37
  clock_session_room: { label: '钟单换房间', tone: 'neutral' },
  mp_unbind: { label: '解绑微信', tone: 'ember' },
  // 8.1.17 第二家店改本店价（BW-11）
  store_price_changed: { label: '改本店价', tone: 'ember' },
  dishes_sorted: { label: '菜品排序', tone: 'neutral' },
  dish_sheet_uploaded: { label: '上传菜品表', tone: 'neutral' },
  dish_locations_converted: { label: '换成按菜品表点单', tone: 'neutral' },
  kitchen_station_outlets_filled: { label: '档口写上属于哪一处', tone: 'neutral' },
  dish_group_stations_materialized: { label: '分组默认档口落到菜上', tone: 'neutral' },
  dish_sheet_rolled_back: { label: '退回菜品表', tone: 'neutral' },
  dish_one_price: { label: '升级：菜只留一个售价', tone: 'neutral' },
  dish_one_price_notice_ack: { label: '一个售价的清单：知道了', tone: 'neutral' },
  dishes_active_bulk: { label: '菜品批量上下架', tone: 'neutral' },
  dishes_fields_bulk: { label: '菜品批量改档口、餐段、分区', tone: 'neutral' },
  dish_deleted: { label: '删除菜品', tone: 'clay' },
  dish_restored: { label: '恢复菜品', tone: 'neutral' },
  dishes_purged: { label: '清掉已删除的菜', tone: 'clay' },
};

function describe(detail: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof detail.docNo === 'string') parts.push(detail.docNo);
  if (typeof detail.visitNo === 'string') parts.push(detail.visitNo);
  if (Array.isArray(detail.tags)) parts.push(`手牌 ${detail.tags.join('、')}`);
  if (typeof detail.from === 'string' && typeof detail.to === 'string') parts.push(`${detail.from} → ${detail.to}`);
  if (typeof detail.code === 'string') parts.push(`手牌 ${detail.code}`);
  if (typeof detail.username === 'string') parts.push(`账号 ${detail.username}`);
  // 当场授权：授权人与授权的柜
  if (typeof detail.approverName === 'string') parts.push(`授权人 ${detail.approverName}`);
  const scope = detail.scope as { tags?: { code: string }[]; kind?: 'recharge' | 'consume'; amount?: number } | undefined;
  if (Array.isArray(scope?.tags)) parts.push(`VIP 柜 ${scope.tags.map((t) => t.code).join('、')}`);
  if (scope?.kind && typeof scope.amount === 'number') parts.push(`超过单笔上限的${scope.kind === 'recharge' ? '充值' : '消费'} ¥${(scope.amount / 100).toFixed(2)}`);
  if (typeof detail.overLimitApproverName === 'string') parts.push(`超限由${detail.overLimitApproverName}当场授权`);
  const vip = detail.vipOverride as { approverName?: string } | undefined;
  if (vip?.approverName) parts.push(`VIP 柜由${vip.approverName}当场授权`);
  if (typeof detail.lostFee === 'number') parts.push(`丢牌赔偿 ¥${(detail.lostFee / 100).toFixed(2)}`);
  if (typeof detail.total === 'number' && typeof detail.created === 'number') {
    parts.push(`清单 ${detail.total} 个：新建 ${detail.created} · 更新 ${detail.updated ?? 0} · 停用 ${detail.deactivated ?? 0}`);
  }
  if (typeof detail.name === 'string') parts.push(detail.name);
  if (typeof detail.reason === 'string') parts.push(detail.reason);
  if (typeof detail.note === 'string' && detail.note) parts.push(detail.note);
  if (typeof detail.summary === 'string' && detail.summary) parts.push(detail.summary);
  // 8.1.37：手动金额逐行
  if (Array.isArray(detail.manualLines))
    parts.push(
      `手动金额 ${(detail.manualLines as { name: string; amount: number; quantity?: number }[]).map((l) => `${l.name} ¥${(l.amount / 100).toFixed(2)}${l.quantity ? ` ×${l.quantity}` : ''}`).join('、')}`,
    );
  if (detail.via === 'cli') parts.push('命令行');
  return parts.join(' · ');
}

/** 操作审计：按自然日查看登录、余额操作、配置变更 */
export function AuditTab() {
  const session = useSession();
  const [date, setDate] = useState(session.today);
  // 8.1.37：全部 / 敏感操作（动钱、动余额、撤销、授权、改身份的一组）；可导出 CSV
  const [kind, setKind] = useState<'all' | 'sensitive'>('all');
  const actions = kind === 'sensitive' ? 'sensitive' : undefined;
  const audit = useAudit(date, actions);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DateNav value={date} today={session.today} onChange={setDate} />
        <Segmented
          size="sm"
          ariaLabel="看哪些操作"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'all', label: '全部' },
            { value: 'sensitive', label: '敏感操作' },
          ]}
        />
        <Button size="sm" variant="secondary" icon={<Download className="size-3.5" />} onClick={() => downloadUrl(`/api/audit.csv?${auditQuery(date, actions)}`)} data-testid="audit-export">
          导出
        </Button>
        <p className="text-[12.5px] text-ink-3">
          审计记录只追加、不可修改，按自然日显示最近 {kind === 'sensitive' ? '2000' : '200'} 条。敏感操作：会员扣款与撤销、退储值、反结账、退款、作废、当场授权、改手机号、解绑微信等。
        </p>
      </div>
      <Card>
        {audit.isPending ? (
          <div className="space-y-2 p-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-10" />
            ))}
          </div>
        ) : (audit.data ?? []).length === 0 ? (
          <EmptyState art="calm" title="这一天没有操作记录" />
        ) : (
          <ul className="divide-y divide-line/70">
            {audit.data!.map((a) => {
              const meta = ACTION_LABELS[a.action] ?? { label: a.action, tone: 'neutral' as const };
              return (
                <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-[13px]">
                  <span className="num w-24 shrink-0 text-ink-3">{formatDateTime(a.createdAt)}</span>
                  <Badge tone={meta.tone}>{meta.label}</Badge>
                  <span className="font-semibold">{a.staffName ?? '系统'}</span>
                  <span className="min-w-0 flex-1 truncate text-ink-2">{describe(a.detail)}</span>
                  {a.ip && <span className="num text-[12px] text-ink-4">{a.ip}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
