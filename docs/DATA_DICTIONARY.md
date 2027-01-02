# 数据字典

> 由 `scripts/gen-data-dictionary.mjs` 从迁移跑完的库生成，**不要手改**。说明取自库内注释（`COMMENT ON`，迁移 `481` 起），
> 改表的迁移里同时写注释，再按脚本开头的命令重新生成；`tests/schema-health.test.ts` 核对这份文档与库一致。评估与规则见 `docs/DB_REVIEW_V8147.md`。

通用约定：金额一律整数「分」（`*_cents`、`amount`、`price` 等整数列）；时刻一律 `timestamptz`；营业日用 `date`；
「只追加」的表（账本、流水、审批动作、归档表）有触发器拒绝改删，改错走冲正或作废登记。
列表里「键」：`PK` 主键；「引用」是外键指向的表。

共 679 张表、8216 列。

## 目录

- **核心与其他**（507）：[academy_assignments](#academy_assignments) · [academy_attempts](#academy_attempts) · [academy_bulk_ops](#academy_bulk_ops) · [academy_cards](#academy_cards) · [academy_certificates](#academy_certificates) · [academy_courses](#academy_courses) · [academy_credits](#academy_credits) · [academy_feedback](#academy_feedback) · [academy_lessons](#academy_lessons) · [academy_mastery](#academy_mastery) · [academy_path_completions](#academy_path_completions) · [academy_path_courses](#academy_path_courses) · [academy_paths](#academy_paths) · [academy_progress](#academy_progress) · [academy_questions](#academy_questions) · [academy_reviews](#academy_reviews) · [academy_signoffs](#academy_signoffs) · [academy_study_days](#academy_study_days) · [academy_tutor_questions](#academy_tutor_questions) · [acceptance_templates](#acceptance_templates) · [ai_questions](#ai_questions) · [ai_summaries](#ai_summaries) · [ap_entries](#ap_entries) · [ap_offset_lines](#ap_offset_lines) · [ap_offsets](#ap_offsets) · [approval_actions](#approval_actions) · [approval_delegations](#approval_delegations) · [approval_logs](#approval_logs) · [approval_requests](#approval_requests) · [approval_rules](#approval_rules) · [ar_accounts](#ar_accounts) · [ar_allocations](#ar_allocations) · [ar_charges](#ar_charges) · [ar_collections](#ar_collections) · [asset_cards](#asset_cards) · [asset_changes](#asset_changes) · [asset_scrap_photos](#asset_scrap_photos) · [asset_scrap_requests](#asset_scrap_requests) · [asset_stocktake_scans](#asset_stocktake_scans) · [asset_stocktakes](#asset_stocktakes) · [audit_logs](#audit_logs) · [auth_grants](#auth_grants) · [backfill_entries](#backfill_entries) · [bank_accounts](#bank_accounts) · [bank_imports](#bank_imports) · [bank_matches](#bank_matches) · [bank_statement_lines](#bank_statement_lines) · [benefit_grants](#benefit_grants) · [benefit_uses](#benefit_uses) · [benefits](#benefits) · [bill_line_discounts](#bill_line_discounts) · [bill_line_moves](#bill_line_moves) · [bill_line_sellers](#bill_line_sellers) · [bill_lines](#bill_lines) · [bill_supplements](#bill_supplements) · [bills](#bills) · [blob_gc_quarantine](#blob_gc_quarantine) · [blob_manifests](#blob_manifests) · [blob_objects](#blob_objects) · [blob_purge_seals](#blob_purge_seals) · [board_releases](#board_releases) · [bonus_expiries](#bonus_expiries) · [bonus_lot_moves](#bonus_lot_moves) · [bonus_lots](#bonus_lots) · [bookings](#bookings) · [buffet_tray_events](#buffet_tray_events) · [buffet_trays](#buffet_trays) · [cashier_requests](#cashier_requests) · [checkout_bills](#checkout_bills) · [checkout_items](#checkout_items) · [checkout_payments](#checkout_payments) · [checkouts](#checkouts) · [commission_call_reviews](#commission_call_reviews) · [commission_rule_versions](#commission_rule_versions) · [consumption_lines](#consumption_lines) · [consumptions](#consumptions) · [contract_acceptances](#contract_acceptances) · [contract_changes](#contract_changes) · [contract_files](#contract_files) · [contract_lines](#contract_lines) · [contract_payouts](#contract_payouts) · [contract_quality_issues](#contract_quality_issues) · [contract_reviews](#contract_reviews) · [contract_revisions](#contract_revisions) · [contract_seals](#contract_seals) · [contract_templates](#contract_templates) · [contract_versions](#contract_versions) · [contracts](#contracts) · [cost_card_imports](#cost_card_imports) · [cost_card_issue_cards](#cost_card_issue_cards) · [cost_card_issues](#cost_card_issues) · [cost_card_item_lines](#cost_card_item_lines) · [cost_card_lines](#cost_card_lines) · [cost_card_quicks](#cost_card_quicks) · [cost_card_sends](#cost_card_sends) · [cost_cards](#cost_cards) · [cost_item_prices](#cost_item_prices) · [cost_items](#cost_items) · [count_card_moves](#count_card_moves) · [count_card_refunds](#count_card_refunds) · [count_card_types](#count_card_types) · [count_cards](#count_cards) · [coupon_campaign_members](#coupon_campaign_members) · [coupon_campaigns](#coupon_campaigns) · [coupon_events](#coupon_events) · [coupon_gift_outs](#coupon_gift_outs) · [coupon_issues](#coupon_issues) · [coupon_rules](#coupon_rules) · [coupon_templates](#coupon_templates) · [coupons](#coupons) · [cs_review_cc_staff](#cs_review_cc_staff) · [cs_review_departments](#cs_review_departments) · [cs_review_events](#cs_review_events) · [cs_review_recipients](#cs_review_recipients) · [cs_review_send_items](#cs_review_send_items) · [cs_review_sends](#cs_review_sends) · [cs_reviews](#cs_reviews) · [cup_label_prints](#cup_label_prints) · [cup_label_settings](#cup_label_settings) · [cup_label_station_printers](#cup_label_station_printers) · [cup_label_tickets](#cup_label_tickets) · [current_locations](#current_locations) · [custom_field_defs](#custom_field_defs) · [custom_field_values](#custom_field_values) · [customer_binding_events](#customer_binding_events) · [customer_binding_requests](#customer_binding_requests) · [customer_bindings](#customer_bindings) · [customer_credit_events](#customer_credit_events) · [customer_month_targets](#customer_month_targets) · [customer_recharge_credits](#customer_recharge_credits) · [customer_service_notes](#customer_service_notes) · [customer_target_versions](#customer_target_versions) · [daily_settlements](#daily_settlements) · [departments](#departments) · [dept_inbound_lines](#dept_inbound_lines) · [dept_inbound_photos](#dept_inbound_photos) · [dept_inbounds](#dept_inbounds) · [dept_minimum_runs](#dept_minimum_runs) · [dept_minimums](#dept_minimums) · [dept_return_lines](#dept_return_lines) · [dept_returns](#dept_returns) · [design_asset_versions](#design_asset_versions) · [design_assets](#design_assets) · [design_assign_fences](#design_assign_fences) · [design_slot_assignments](#design_slot_assignments) · [desk_conflict_daily](#desk_conflict_daily) · [device_events](#device_events) · [device_jobs](#device_jobs) · [devices](#devices) · [dining_room_types](#dining_room_types) · [dining_tables](#dining_tables) · [dining_zones](#dining_zones) · [dish_addons](#dish_addons) · [dish_combo_items](#dish_combo_items) · [dish_combo_swaps](#dish_combo_swaps) · [dish_limits](#dish_limits) · [dish_method_groups](#dish_method_groups) · [dish_methods](#dish_methods) · [dish_ops](#dish_ops) · [dish_price_changes](#dish_price_changes) · [dish_print_stations](#dish_print_stations) · [dish_sheet_uploads](#dish_sheet_uploads) · [dish_station_windows](#dish_station_windows) · [doc_counters](#doc_counters) · [einvoice_followups](#einvoice_followups) · [einvoice_qr_codes](#einvoice_qr_codes) · [emenu_categories](#emenu_categories) · [emenu_dish_specs](#emenu_dish_specs) · [emenu_dishes](#emenu_dishes) · [emenu_images](#emenu_images) · [emenu_menus](#emenu_menus) · [emenu_orders](#emenu_orders) · [emenu_page_dishes](#emenu_page_dishes) · [emenu_pages](#emenu_pages) · [entry_claims](#entry_claims) · [erp_drafts](#erp_drafts) · [erp_files](#erp_files) · [erp_images](#erp_images) · [erp_imports](#erp_imports) · [expense_budgets](#expense_budgets) · [expense_claim_lines](#expense_claim_lines) · [expense_claim_petty_uses](#expense_claim_petty_uses) · [expense_claims](#expense_claims) · [floorplan_activations](#floorplan_activations) · [floorplan_batches](#floorplan_batches) · [floorplan_floors](#floorplan_floors) · [floorplan_originals](#floorplan_originals) · [floorplan_room_outlines](#floorplan_room_outlines) · [floorplan_rooms](#floorplan_rooms) · [floors](#floors) · [gift_card_batches](#gift_card_batches) · [gift_receipts](#gift_receipts) · [group_booking_returns](#group_booking_returns) · [group_bookings](#group_bookings) · [group_buy_coupons](#group_buy_coupons) · [group_packages](#group_packages) · [guest_blacklist](#guest_blacklist) · [guest_massage_devices](#guest_massage_devices) · [guest_massage_orders](#guest_massage_orders) · [guest_massage_unlocks](#guest_massage_unlocks) · [guest_preferences](#guest_preferences) · [guide_markers](#guide_markers) · [hall_zones](#hall_zones) · [hand_tag_generate_ops](#hand_tag_generate_ops) · [hand_tags](#hand_tags) · [idempotency_keys](#idempotency_keys) · [integration_calls](#integration_calls) · [inv_doc_attachments](#inv_doc_attachments) · [inv_doc_lines](#inv_doc_lines) · [inv_docs](#inv_docs) · [inv_issue_sources](#inv_issue_sources) · [invoice_requests](#invoice_requests) · [item_recipe_lines](#item_recipe_lines) · [item_recipes](#item_recipes) · [item_room_groups](#item_room_groups) · [kangmei_commission_rule_versions](#kangmei_commission_rule_versions) · [kitchen_area_printers](#kitchen_area_printers) · [kitchen_item_copies](#kitchen_item_copies) · [kitchen_item_parts](#kitchen_item_parts) · [kitchen_items](#kitchen_items) · [kitchen_pass_printers](#kitchen_pass_printers) · [kitchen_pass_settings](#kitchen_pass_settings) · [kitchen_rushes](#kitchen_rushes) · [kitchen_station_printers](#kitchen_station_printers) · [kitchen_stations](#kitchen_stations) · [kitchen_ticket_prints](#kitchen_ticket_prints) · [kitchen_tickets](#kitchen_tickets) · [kitchen_waste](#kitchen_waste) · [ledger_entries](#ledger_entries) · [ledger_imports](#ledger_imports) · [legal_entities](#legal_entities) · [linen_doc_lines](#linen_doc_lines) · [linen_docs](#linen_docs) · [linen_items](#linen_items) · [location_events](#location_events) · [location_readers](#location_readers) · [location_tracks](#location_tracks) · [locker_sync_states](#locker_sync_states) · [marketing_cost_params](#marketing_cost_params) · [massage_unlock_cards](#massage_unlock_cards) · [master_hand_tags](#master_hand_tags) · [master_tag_logs](#master_tag_logs) · [material_categories](#material_categories) · [material_images](#material_images) · [material_import_reverts](#material_import_reverts) · [material_import_snapshots](#material_import_snapshots) · [material_merges](#material_merges) · [material_places](#material_places) · [material_price_changes](#material_price_changes) · [materials](#materials) · [meal_entries](#meal_entries) · [member_card_deposits](#member_card_deposits) · [member_card_returns](#member_card_returns) · [member_cards](#member_cards) · [member_grade_events](#member_grade_events) · [member_history_imports](#member_history_imports) · [member_history_rows](#member_history_rows) · [member_merges](#member_merges) · [member_notices](#member_notices) · [member_phone_changes](#member_phone_changes) · [member_pin_events](#member_pin_events) · [member_pin_failures](#member_pin_failures) · [member_refund_lines](#member_refund_lines) · [member_refunds](#member_refunds) · [member_status_events](#member_status_events) · [member_tag_links](#member_tag_links) · [member_tags](#member_tags) · [member_trials](#member_trials) · [members](#members) · [membership_job_runs](#membership_job_runs) · [netcafe_admin_ops](#netcafe_admin_ops) · [netcafe_game_launches](#netcafe_game_launches) · [netcafe_games](#netcafe_games) · [netcafe_machines](#netcafe_machines) · [netcafe_power_events](#netcafe_power_events) · [netcafe_request_ops](#netcafe_request_ops) · [netcafe_requests](#netcafe_requests) · [old_stock_imports](#old_stock_imports) · [op_fences](#op_fences) · [opening_balances](#opening_balances) · [opening_imports](#opening_imports) · [opening_payables](#opening_payables) · [org_departments](#org_departments) · [ota_channels](#ota_channels) · [ota_imports](#ota_imports) · [ota_order_bookings](#ota_order_bookings) · [ota_orders](#ota_orders) · [patrol_checkin_repeats](#patrol_checkin_repeats) · [patrol_checkins](#patrol_checkins) · [patrol_points](#patrol_points) · [pay_refunds](#pay_refunds) · [pay_transactions](#pay_transactions) · [pay_tx_events](#pay_tx_events) · [payment_allocations](#payment_allocations) · [payment_batch_items](#payment_batch_items) · [payment_batches](#payment_batches) · [payment_request_targets](#payment_request_targets) · [payment_requests](#payment_requests) · [payments](#payments) · [petty_accounts](#petty_accounts) · [petty_advances](#petty_advances) · [petty_merge_log](#petty_merge_log) · [petty_settlements](#petty_settlements) · [petty_uses](#petty_uses) · [pickup_calls](#pickup_calls) · [pickup_tickets](#pickup_tickets) · [platform_recon_issues](#platform_recon_issues) · [platform_recon_runs](#platform_recon_runs) · [platform_redemptions](#platform_redemptions) · [platform_settlements](#platform_settlements) · [platform_verifications](#platform_verifications) · [po_line_reject_followups](#po_line_reject_followups) · [po_match_releases](#po_match_releases) · [po_supplier_confirmations](#po_supplier_confirmations) · [position_catalog](#position_catalog) · [position_config_log](#position_config_log) · [position_suggestions](#position_suggestions) · [prep_batches](#prep_batches) · [prep_items](#prep_items) · [price_item_code_counters](#price_item_code_counters) · [price_item_codes](#price_item_codes) · [purchase_order_line_images](#purchase_order_line_images) · [purchase_order_line_requests](#purchase_order_line_requests) · [purchase_order_lines](#purchase_order_lines) · [purchase_order_revisions](#purchase_order_revisions) · [purchase_order_self_receipts](#purchase_order_self_receipts) · [purchase_orders](#purchase_orders) · [purchase_request_imports](#purchase_request_imports) · [purchase_request_line_images](#purchase_request_line_images) · [purchase_request_lines](#purchase_request_lines) · [purchase_request_progress_marks](#purchase_request_progress_marks) · [purchase_request_versions](#purchase_request_versions) · [purchase_requests](#purchase_requests) · [queued_clocks](#queued_clocks) · [receipt_imports](#receipt_imports) · [receipt_photo_uploads](#receipt_photo_uploads) · [receipt_price_diffs](#receipt_price_diffs) · [recharge_plans](#recharge_plans) · [recharges](#recharges) · [recon_links](#recon_links) · [refund_items](#refund_items) · [refund_payments](#refund_payments) · [refunds](#refunds) · [replenish_runs](#replenish_runs) · [request_fix_items](#request_fix_items) · [request_hold_events](#request_hold_events) · [request_holds](#request_holds) · [request_line_issues](#request_line_issues) · [request_line_stock](#request_line_stock) · [request_line_stops](#request_line_stops) · [request_terminations](#request_terminations) · [reversals](#reversals) · [room_audits](#room_audits) · [room_categories](#room_categories) · [room_category_fee_plans](#room_category_fee_plans) · [room_clean_tasks](#room_clean_tasks) · [room_credit_marks](#room_credit_marks) · [room_deposits](#room_deposits) · [room_fee_charges](#room_fee_charges) · [room_fee_runs](#room_fee_runs) · [room_groups](#room_groups) · [room_housekeeping_events](#room_housekeeping_events) · [room_inspector_saves](#room_inspector_saves) · [room_inspectors](#room_inspectors) · [room_moves](#room_moves) · [room_order_lines](#room_order_lines) · [room_orders](#room_orders) · [room_price_changes](#room_price_changes) · [room_registrations](#room_registrations) · [room_reminders](#room_reminders) · [room_service_calls](#room_service_calls) · [room_set_meals](#room_set_meals) · [room_stay_charges](#room_stay_charges) · [room_stays](#room_stays) · [room_tag_checks](#room_tag_checks) · [room_terminal_requests](#room_terminal_requests) · [room_terminals](#room_terminals) · [room_type_imports](#room_type_imports) · [room_type_member_prices](#room_type_member_prices) · [room_types](#room_types) · [room_waits](#room_waits) · [rooms](#rooms) · [schema_migrations](#schema_migrations) · [service_item_prices](#service_item_prices) · [service_item_spec_history](#service_item_spec_history) · [service_item_store_prices](#service_item_store_prices) · [service_items](#service_items) · [session_amendments](#session_amendments) · [sessions](#sessions) · [settings](#settings) · [shift_blind_counts](#shift_blind_counts) · [shift_members](#shift_members) · [shifts](#shifts) · [sms_outbox](#sms_outbox) · [sourcing_events](#sourcing_events) · [sourcing_line_requests](#sourcing_line_requests) · [sourcing_lines](#sourcing_lines) · [sourcing_quote_lines](#sourcing_quote_lines) · [sourcing_quotes](#sourcing_quotes) · [space_aliases](#space_aliases) · [space_imports](#space_imports) · [space_room_events](#space_room_events) · [space_room_states](#space_room_states) · [space_usage_charges](#space_usage_charges) · [space_usage_guests](#space_usage_guests) · [space_usages](#space_usages) · [spaces](#spaces) · [staff](#staff) · [staff_order_pins](#staff_order_pins) · [staff_profiles](#staff_profiles) · [staff_stores](#staff_stores) · [stock_alerts](#stock_alerts) · [stock_count_assets](#stock_count_assets) · [stock_count_entries](#stock_count_entries) · [stock_count_reminders](#stock_count_reminders) · [stock_count_results](#stock_count_results) · [stock_count_spots](#stock_count_spots) · [stock_counts](#stock_counts) · [stock_moves](#stock_moves) · [stock_transfer_lines](#stock_transfer_lines) · [stock_transfers](#stock_transfers) · [stock_usage_batches](#stock_usage_batches) · [stock_usage_events](#stock_usage_events) · [store_settings](#store_settings) · [stores](#stores) · [studio_assets](#studio_assets) · [studio_comments](#studio_comments) · [studio_designs](#studio_designs) · [studio_preview_codes](#studio_preview_codes) · [studio_version_cancels](#studio_version_cancels) · [studio_versions](#studio_versions) · [supplier_contract_files](#supplier_contract_files) · [supplier_invoice_attachments](#supplier_invoice_attachments) · [supplier_invoice_lines](#supplier_invoice_lines) · [supplier_invoices](#supplier_invoices) · [supplier_licenses](#supplier_licenses) · [supplier_link_replies](#supplier_link_replies) · [supplier_links](#supplier_links) · [supplier_reconciliation_docs](#supplier_reconciliation_docs) · [supplier_reconciliations](#supplier_reconciliations) · [supplier_refunds](#supplier_refunds) · [suppliers](#suppliers) · [table_events](#table_events) · [table_session_moves](#table_session_moves) · [table_session_returns](#table_session_returns) · [table_sessions](#table_sessions) · [tag_deposits](#tag_deposits) · [team_leave_discounts](#team_leave_discounts) · [team_overage_alerts](#team_overage_alerts) · [team_preauths](#team_preauths) · [tech_mobile_devices](#tech_mobile_devices) · [tech_mobile_disputes](#tech_mobile_disputes) · [tech_mobile_events](#tech_mobile_events) · [tech_mobile_rebind_requests](#tech_mobile_rebind_requests) · [technician_announcer](#technician_announcer) · [technician_calls](#technician_calls) · [technician_events](#technician_events) · [technician_groups](#technician_groups) · [technician_leaves](#technician_leaves) · [technician_photos](#technician_photos) · [technician_schedule](#technician_schedule) · [technician_schedule_changes](#technician_schedule_changes) · [technician_session_changes](#technician_session_changes) · [technician_session_duration_adjustments](#technician_session_duration_adjustments) · [technician_session_pauses](#technician_session_pauses) · [technician_sessions](#technician_sessions) · [technician_shifts](#technician_shifts) · [technician_status](#technician_status) · [technician_targets](#technician_targets) · [technicians](#technicians) · [ticket_types](#ticket_types) · [vip_queue_state](#vip_queue_state) · [virtual_asset_events](#virtual_asset_events) · [virtual_assets](#virtual_assets) · [visit_bill_adjustments](#visit_bill_adjustments) · [visit_category_changes](#visit_category_changes) · [visit_group_buys](#visit_group_buys) · [visit_group_events](#visit_group_events) · [visit_groups](#visit_groups) · [visit_handlings](#visit_handlings) · [visit_incident_events](#visit_incident_events) · [visit_incidents](#visit_incidents) · [visit_kids](#visit_kids) · [visit_overtime_dismissals](#visit_overtime_dismissals) · [visit_remark_removals](#visit_remark_removals) · [visit_remark_resolutions](#visit_remark_resolutions) · [visit_remarks](#visit_remarks) · [visit_risk_alerts](#visit_risk_alerts) · [visit_signatures](#visit_signatures) · [visit_tag_changes](#visit_tag_changes) · [visit_tag_locks](#visit_tag_locks) · [visit_ticket_adjustments](#visit_ticket_adjustments) · [visit_ticket_changes](#visit_ticket_changes) · [visits](#visits) · [wallet_lot_moves](#wallet_lot_moves) · [wallet_lots](#wallet_lots) · [wallet_pay_proofs](#wallet_pay_proofs) · [wallet_refund_checks](#wallet_refund_checks) · [wallet_refund_request_events](#wallet_refund_request_events) · [wallet_refund_requests](#wallet_refund_requests) · [warehouse_places](#warehouse_places) · [warehouse_stock](#warehouse_stock) · [warehouses](#warehouses) · [web_push_keys](#web_push_keys) · [wecom_pushes](#wecom_pushes) · [wormhole_stays](#wormhole_stays) · [zones](#zones)
- **业财法审批（gf_）**（47）：[gf_advance_events](#gf_advance_events) · [gf_alloc_rule_versions](#gf_alloc_rule_versions) · [gf_alloc_rules](#gf_alloc_rules) · [gf_alloc_runs](#gf_alloc_runs) · [gf_cc](#gf_cc) · [gf_contract_tasks](#gf_contract_tasks) · [gf_contract_versions](#gf_contract_versions) · [gf_control_events](#gf_control_events) · [gf_dept_quotas](#gf_dept_quotas) · [gf_docs](#gf_docs) · [gf_erp_account_events](#gf_erp_account_events) · [gf_erp_account_reviews](#gf_erp_account_reviews) · [gf_files](#gf_files) · [gf_flow_actions](#gf_flow_actions) · [gf_flow_configs](#gf_flow_configs) · [gf_flows](#gf_flows) · [gf_hr_batch_lines](#gf_hr_batch_lines) · [gf_hr_batches](#gf_hr_batches) · [gf_hr_checks](#gf_hr_checks) · [gf_hr_payouts](#gf_hr_payouts) · [gf_license_loans](#gf_license_loans) · [gf_licenses](#gf_licenses) · [gf_materials](#gf_materials) · [gf_overdue_reviews](#gf_overdue_reviews) · [gf_payment_authorities](#gf_payment_authorities) · [gf_payment_contracts](#gf_payment_contracts) · [gf_payment_control_ops](#gf_payment_control_ops) · [gf_payment_events](#gf_payment_events) · [gf_payout_tasks](#gf_payout_tasks) · [gf_payouts](#gf_payouts) · [gf_petty_aliases](#gf_petty_aliases) · [gf_petty_deliveries](#gf_petty_deliveries) · [gf_petty_offsets](#gf_petty_offsets) · [gf_petty_receipts](#gf_petty_receipts) · [gf_quota_ledger](#gf_quota_ledger) · [gf_quota_specials](#gf_quota_specials) · [gf_quota_weeks](#gf_quota_weeks) · [gf_role_members](#gf_role_members) · [gf_role_proxies](#gf_role_proxies) · [gf_settings](#gf_settings) · [gf_sku_prices](#gf_sku_prices) · [gf_skus](#gf_skus) · [gf_specials](#gf_specials) · [gf_supplier_versions](#gf_supplier_versions) · [gf_suppliers](#gf_suppliers) · [gf_travel_budgets](#gf_travel_budgets) · [gf_travel_ledger](#gf_travel_ledger)
- **办公 OA（oa_）**（46）：[oa_announcement_reads](#oa_announcement_reads) · [oa_announcements](#oa_announcements) · [oa_approval_cc](#oa_approval_cc) · [oa_approval_events](#oa_approval_events) · [oa_approval_steps](#oa_approval_steps) · [oa_approval_templates](#oa_approval_templates) · [oa_approvals](#oa_approvals) · [oa_attachments](#oa_attachments) · [oa_attendance_covers](#oa_attendance_covers) · [oa_attendance_daily](#oa_attendance_daily) · [oa_attendance_groups](#oa_attendance_groups) · [oa_face_challenges](#oa_face_challenges) · [oa_face_consents](#oa_face_consents) · [oa_face_enrollments](#oa_face_enrollments) · [oa_face_features](#oa_face_features) · [oa_group_locations](#oa_group_locations) · [oa_group_members](#oa_group_members) · [oa_holiday_years](#oa_holiday_years) · [oa_holidays](#oa_holidays) · [oa_im_conversations](#oa_im_conversations) · [oa_im_members](#oa_im_members) · [oa_im_message_hides](#oa_im_message_hides) · [oa_im_messages](#oa_im_messages) · [oa_job_titles](#oa_job_titles) · [oa_leave_balances](#oa_leave_balances) · [oa_leave_entries](#oa_leave_entries) · [oa_leave_types](#oa_leave_types) · [oa_locations](#oa_locations) · [oa_notifications](#oa_notifications) · [oa_payroll_audit](#oa_payroll_audit) · [oa_payroll_batches](#oa_payroll_batches) · [oa_payroll_files](#oa_payroll_files) · [oa_payslip_templates](#oa_payslip_templates) · [oa_payslips](#oa_payslips) · [oa_punches](#oa_punches) · [oa_schedule_grants](#oa_schedule_grants) · [oa_schedule_publishes](#oa_schedule_publishes) · [oa_schedules](#oa_schedules) · [oa_shifts](#oa_shifts) · [oa_staff_avatars](#oa_staff_avatars) · [oa_staff_imports](#oa_staff_imports) · [oa_staff_overwrite_rows](#oa_staff_overwrite_rows) · [oa_staff_overwrites](#oa_staff_overwrites) · [oa_template_editors](#oa_template_editors) · [oa_template_favorites](#oa_template_favorites) · [oa_template_versions](#oa_template_versions)
- **小程序（mp_，小程序线）**（20）：[mp_banners](#mp_banners) · [mp_bindings](#mp_bindings) · [mp_booking_ops](#mp_booking_ops) · [mp_coupon_claims](#mp_coupon_claims) · [mp_food_orders](#mp_food_orders) · [mp_images](#mp_images) · [mp_invites](#mp_invites) · [mp_item_intros](#mp_item_intros) · [mp_op_fences](#mp_op_fences) · [mp_recharge_events](#mp_recharge_events) · [mp_recharge_orders](#mp_recharge_orders) · [mp_recharge_recons](#mp_recharge_recons) · [mp_refund_events](#mp_refund_events) · [mp_refund_orders](#mp_refund_orders) · [mp_reminder_consents](#mp_reminder_consents) · [mp_reminder_messages](#mp_reminder_messages) · [mp_stores](#mp_stores) · [mp_support_messages](#mp_support_messages) · [mp_support_sessions](#mp_support_sessions) · [mp_support_tickets](#mp_support_tickets)
- **员工小程序（staffmp_，员工小程序线）**（4）：[staffmp_bindings](#staffmp_bindings) · [staffmp_canteen_links](#staffmp_canteen_links) · [staffmp_canteen_sessions](#staffmp_canteen_sessions) · [staffmp_sessions](#staffmp_sessions)
- **员工食堂（canteen_）**（13）：[canteen_checkins](#canteen_checkins) · [canteen_employees](#canteen_employees) · [canteen_face_fences](#canteen_face_fences) · [canteen_feedback](#canteen_feedback) · [canteen_feedback_reply_ops](#canteen_feedback_reply_ops) · [canteen_likes](#canteen_likes) · [canteen_menus](#canteen_menus) · [canteen_push_prefs](#canteen_push_prefs) · [canteen_push_subscriptions](#canteen_push_subscriptions) · [canteen_reminder_deliveries](#canteen_reminder_deliveries) · [canteen_reminder_runs](#canteen_reminder_runs) · [canteen_sessions](#canteen_sessions) · [canteen_terminals](#canteen_terminals)
- **客户关系（concierge_）**（9）：[concierge_balance_evidence](#concierge_balance_evidence) · [concierge_members](#concierge_members) · [concierge_operations](#concierge_operations) · [concierge_praise](#concierge_praise) · [concierge_praise_evidence](#concierge_praise_evidence) · [concierge_records](#concierge_records) · [concierge_revisions](#concierge_revisions) · [concierge_sync](#concierge_sync) · [concierge_uploads](#concierge_uploads)
- **价目表（price_catalog_）**（7）：[price_catalog_changes](#price_catalog_changes) · [price_catalog_entries](#price_catalog_entries) · [price_catalog_import_ops](#price_catalog_import_ops) · [price_catalog_link_ops](#price_catalog_link_ops) · [price_catalog_links](#price_catalog_links) · [price_catalog_set_ops](#price_catalog_set_ops) · [price_catalog_sets](#price_catalog_sets)
- **商品库（product_）**（3）：[product_categories](#product_categories) · [product_sku_changes](#product_sku_changes) · [product_skus](#product_skus)
- **员工培训（training_）**（8）：[training_blob_chunks](#training_blob_chunks) · [training_blobs](#training_blobs) · [training_file_versions](#training_file_versions) · [training_files](#training_files) · [training_folders](#training_folders) · [training_upload_chunks](#training_upload_chunks) · [training_uploads](#training_uploads) · [training_views](#training_views)
- **采购商城（mall_）**（4）：[mall_request_quotes](#mall_request_quotes) · [mall_request_sourcing](#mall_request_sourcing) · [mall_sku_changes](#mall_sku_changes) · [mall_skus](#mall_skus)
- **旧系统导入（legacy_）**（7）：[legacy_brand_requests](#legacy_brand_requests) · [legacy_images](#legacy_images) · [legacy_imports](#legacy_imports) · [legacy_ledger_lines](#legacy_ledger_lines) · [legacy_material_lines](#legacy_material_lines) · [legacy_ordered_lines](#legacy_ordered_lines) · [legacy_payment_days](#legacy_payment_days)
- **归档（archived_）**（4）：[archived_integration_calls](#archived_integration_calls) · [archived_location_events](#archived_location_events) · [archived_location_tracks](#archived_location_tracks) · [archived_wecom_pushes](#archived_wecom_pushes)

## 核心与其他

### academy_assignments

学堂指派规则：一张地图或一门课 × 对象（全员 / 部门 / 岗位 / 个人）；员工命中的规则合起来是「我的必修 / 推荐」，新员工、调岗自动带上

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_assignments_id_seq'::regclass) |  |  |
| path_id | bigint |  | 是 |  | academy_paths |  |
| course_id | bigint |  | 是 |  | academy_courses |  |
| audience | text |  |  |  |  |  |
| department_key | text |  | 是 |  | org_departments |  |
| position_key | text |  | 是 |  | position_catalog |  |
| staff_id | bigint |  | 是 |  | staff |  |
| required | boolean |  |  | true |  | true 必修 / false 推荐（选修） |
| due_days | smallint |  | 是 |  |  | 几天内完成：截止日 = max(starts_on, 入职日) + due_days；为空不设截止 |
| starts_on | date |  |  |  |  | 指派生效日（营业日） |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### academy_attempts

学堂测验的一次作答：抽到的题当场存快照（题干、选项、答案），交卷后整行不能再改

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_attempts_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| lesson_id | bigint |  |  |  | academy_lessons |  |
| client_key | uuid |  |  |  |  |  |
| questions | jsonb |  |  |  |  | 抽到的题的快照：[{id, kind, skill, stem, options, rights?, answer, explanation}]；排序、配对存打乱后的样子（answer 是打乱后的下标） |
| pass_pct | smallint |  |  |  |  | 这次的及格线（百分制，开卷时取课时的设置） |
| total | smallint |  |  |  |  |  |
| answers | jsonb |  | 是 |  |  | 交卷时的作答（每题一个选项下标数组） |
| correct | smallint |  | 是 |  |  |  |
| score | smallint |  | 是 |  |  | 得分（百分制，答对题数 / 总题数） |
| passed | boolean |  | 是 |  |  |  |
| started_at | timestamp with time zone |  |  | now() |  |  |
| submitted_at | timestamp with time zone |  | 是 |  |  |  |

### academy_bulk_ops

学堂的批量操作（导入内置课件包、表格导入题、AI 出题）：带操作编号与原请求摘要，原样重提返回第一次的结果

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_bulk_ops_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| status | text |  |  | 'running'::text |  |  |
| result | jsonb |  | 是 |  |  | 做完的结果（导入了哪些课、建了哪些题） |
| error | text |  | 是 |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |

### academy_cards

每日一练的记忆卡（FSRS 间隔复习）：每人每题一张；没有卡的题是「新题」

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| question_id | bigint | PK |  |  | academy_questions |  |
| stability | double precision |  |  |  |  | 记忆稳定度（天）：可提取概率降到 0.9 要多少天 |
| difficulty | double precision |  |  |  |  | 难度（1–10） |
| due_on | date |  |  |  |  | 下次该复习的营业日 |
| reps | integer |  |  | 0 |  |  |
| lapses | integer |  |  | 0 |  | 忘了（评 1）的次数 |
| last_review_on | date |  | 是 |  |  | 上一次复习的营业日（算间隔天数） |
| created_at | timestamp with time zone |  |  | now() |  |  |

### academy_certificates

学堂证书：完成一张学习地图自动发；有效期按地图（为空长期有效）；撤销记人与原因，同一人同一张地图只有一张没撤销的

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_certificates_id_seq'::regclass) |  |  |
| cert_no | text |  |  |  |  | 证书编号（XT + 颁发日 + 当天序号） |
| staff_id | bigint |  |  |  | staff |  |
| path_id | bigint |  |  |  | academy_paths |  |
| title | text |  |  |  |  |  |
| issued_on | date |  |  |  |  |  |
| expires_on | date |  | 是 |  |  | 到期日；为空长期有效 |
| revoked_at | timestamp with time zone |  | 是 |  |  |  |
| revoked_by | bigint |  | 是 |  | staff |  |
| revoke_reason | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### academy_courses

学堂课程（docs/ACADEMY.md）：一门课 = 学习地图上的一个阶段；分类即知识中心的栏目；来自内置课件包的记包版本与内容摘要

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_courses_id_seq'::regclass) |  |  |
| code | text |  | 是 |  |  | 课程编号（内置课件包用它对上已导入的课程）；自己新建的为空 |
| title | text |  |  |  |  |  |
| summary | text |  |  | ''::text |  |  |
| category | text |  |  |  |  | culture 汤崎之道 / must_know 应知应会 / industry 行业通识 / skill 岗位技能 / system 系统小课堂 / safety 安全 / management 管理 / humanities 人文素养 |
| department_key | text |  | 是 |  | org_departments | 属于哪个部门的知识中心；为空是全员通用 |
| dept_only | boolean |  |  | false |  | 只本部门（与被指派的人）看得到（XT02） |
| cover | text |  |  | 'pine'::text |  |  |
| status | text |  |  | 'draft'::text |  |  |
| sort | integer |  |  | 100 |  |  |
| pack_version | integer |  | 是 |  |  |  |
| pack_hash | text |  | 是 |  |  | 从内置课件包导入时内容的 SHA-256；包有新版且 local_edited = false 时才能直接更新 |
| local_edited | boolean |  |  | false |  | 导入以后管理员改过（再导新版不覆盖） |
| version | integer |  |  | 1 |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  | 新建时原请求的摘要：同一操作编号重提时内容不一样的拒绝（后台新建的都带编号；从内置课件包导入的两列都为空） |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| published_at | timestamp with time zone |  | 是 |  |  |  |

### academy_credits

学分流水（只追加）：同一人同一件事只给一次（XT04）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_credits_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| points | integer |  |  |  |  | 学分 |
| reason | text |  |  |  |  | lesson 完成课时（含测验及格、实操通过）/ daily 每日一练 / path 完成学习地图 |
| ref_no | bigint |  |  |  |  | lesson：课时编号；path：地图编号；daily：营业日 yyyymmdd |
| note | text |  |  | ''::text |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### academy_feedback

课程评分（柯氏一级评估：学完的人打 1–5 星、写一句话）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| course_id | bigint | PK |  |  | academy_courses |  |
| rating | smallint |  |  |  |  |  |
| comment | text |  |  | ''::text |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### academy_lessons

学堂课时（学习任务）：article 图文互动课件（body 是课件文本）/ file 员工培训的文件 / quiz 测验 / practical 实操签核（body 每行一个检查项）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_lessons_id_seq'::regclass) |  |  |
| course_id | bigint |  |  |  | academy_courses |  |
| pack_key | text |  | 是 |  |  | 内置课件包里的课时编号（同一门课里唯一）；自己加的为空 |
| seq | integer |  |  | 100 |  |  |
| title | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| body | text |  |  | ''::text |  | article：学堂课件文本（扩展 Markdown，src/shared/academy-markup.ts）；practical：每行一个检查项 |
| file_id | bigint |  | 是 |  | training_files |  |
| quiz_count | smallint |  | 是 |  |  | 测验每次抽几道题 |
| quiz_pass | smallint |  | 是 |  |  | 测验及格线（百分制） |
| minutes | smallint |  |  | 5 |  | 预计学习时长（分钟） |
| credits | smallint |  |  | 1 |  | 完成这一课时给的学分（第一次完成才给） |
| active | boolean |  |  | true |  | 下架的课时不算进课程完成 |
| version | integer |  |  | 1 |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### academy_mastery

知识点掌握度（贝叶斯知识追踪 BKT）：每次作答更新；≥ 0.95 已掌握、< 0.6 薄弱

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| skill | text | PK |  |  |  |  |
| p_known | double precision |  |  |  |  | 掌握了的概率（0–1） |
| attempts | integer |  |  | 0 |  |  |
| correct | integer |  |  | 0 |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### academy_path_completions

谁学完了哪张学习地图（只追加）：记下的那一刻给地图学分（以后还发证书）；地图后来才上架、加了已学完的课，也在上架时补记

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| path_id | bigint | PK |  |  | academy_paths |  |
| completed_on | date |  |  |  |  | 学完的营业日 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### academy_path_courses

学习地图的阶段：一个阶段一门课，按 seq 排

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| path_id | bigint | PK |  |  | academy_paths |  |
| course_id | bigint | PK |  |  | academy_courses |  |
| seq | integer |  |  |  |  |  |

### academy_paths

学习地图（docs/ACADEMY.md 第 4 节）：按岗位或计划排好顺序的一串课程，全部完成发证书

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_paths_id_seq'::regclass) |  |  |
| code | text |  | 是 |  |  |  |
| title | text |  |  |  |  |  |
| summary | text |  |  | ''::text |  |  |
| cover | text |  |  | 'pine'::text |  |  |
| status | text |  |  | 'draft'::text |  |  |
| sort | integer |  |  | 100 |  |  |
| credits | smallint |  |  | 5 |  | 完成整张地图另给的学分 |
| valid_months | smallint |  | 是 |  |  | 证书有效几个月（安全类默认 12）；为空是长期有效 |
| pack_version | integer |  | 是 |  |  |  |
| pack_hash | text |  | 是 |  |  |  |
| local_edited | boolean |  |  | false |  |  |
| version | integer |  |  | 1 |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| published_at | timestamp with time zone |  | 是 |  |  |  |

### academy_progress

每人每课时的学习进度：第一次打开、完成时刻、累计学习时长

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| lesson_id | bigint | PK |  |  | academy_lessons |  |
| started_at | timestamp with time zone |  |  | now() |  |  |
| completed_at | timestamp with time zone |  | 是 |  |  |  |
| seconds | integer |  |  | 0 |  | 累计学习时长（秒）：页面在前台才计，服务端按两次上报的间隔封顶 |
| last_ping_at | timestamp with time zone |  | 是 |  |  | 上一次上报时长的时刻（下一次最多只认这段间隔） |

### academy_questions

学堂题库：题挂在课上（测验从这门课启用的题里抽，问答卡只进每日一练）；AI 出的题先是草稿，人审过才启用

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_questions_id_seq'::regclass) |  |  |
| course_id | bigint |  |  |  | academy_courses |  |
| pack_key | text |  | 是 |  |  | 内置课件包里的题号（课程编号-序号），导入时用它对上已导入的题 |
| skill | text |  |  |  |  | 知识点（掌握度按它算） |
| kind | text |  |  |  |  | single 单选 / multi 多选 / judge 判断 / recall 问答卡（自己评记没记住）/ order 排序（选项按正确顺序存）/ match 配对（每项「左｜右」） |
| level | smallint |  |  | 1 |  | 难度：1 记住、2 理解、3 应用（布鲁姆分类三档） |
| stem | text |  |  |  |  |  |
| options | jsonb |  |  | '[]'::jsonb |  |  |
| answer | jsonb |  |  | '[]'::jsonb |  | 对的选项（从 0 起的下标数组） |
| answer_text | text |  |  | ''::text |  | 问答卡的答案 |
| explanation | text |  |  | ''::text |  |  |
| source | text |  |  |  |  |  |
| status | text |  |  | 'active'::text |  |  |
| version | integer |  |  | 1 |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  | 后台新建时原请求的摘要：同一操作编号重提时内容不一样的拒绝（课件包导入、AI 出题的两列为空） |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### academy_reviews

每日一练与测验的作答流水（只追加）：评分、答对没有、这次之后的稳定度、难度、下次复习日

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_reviews_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| question_id | bigint |  |  |  | academy_questions |  |
| client_key | uuid |  | 是 |  |  |  |
| source | text |  |  |  |  |  |
| grade | smallint |  |  |  |  | 1 忘了 / 2 模糊 / 3 记得 / 4 很熟（客观题：答错 1、答对 3） |
| correct | boolean |  | 是 |  |  | 客观题答对没有；问答卡为空（自己评） |
| was_new | boolean |  |  |  |  | 这道题第一次练（新题每天有上限） |
| elapsed_days | double precision |  |  |  |  | 距上一次复习过了几天 |
| stability | double precision |  |  |  |  |  |
| difficulty | double precision |  |  |  |  |  |
| due_on | date |  |  |  |  |  |
| reviewed_on | date |  |  |  |  | 营业日 |
| reviewed_at | timestamp with time zone |  |  | now() |  |  |
| shown_answer | jsonb |  | 是 |  |  | 每日一练：这次给页面看的正确答案（选项下标；排序、配对是打乱后的下标），原样重提照它返回；测验与 8.3.5 以前的为空 |

### academy_signoffs

实操签核（柯氏三级评估，只追加）：带教在岗看过，逐项打勾，签「通过」或「再练」；不能给自己签

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_signoffs_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff | 被考核的员工 |
| lesson_id | bigint |  |  |  | academy_lessons |  |
| result | text |  |  |  |  |  |
| checks | jsonb |  |  |  |  | 每个检查项是否达标（与 items 一一对应） |
| items | jsonb |  |  |  |  | 签的时候的检查项原文：课时后来改了、调了顺序，历史记录照这一份显示 |
| comment | text |  |  | ''::text |  |  |
| signed_by | bigint |  |  |  | staff |  |
| client_key | uuid |  |  |  |  |  |
| signed_at | timestamp with time zone |  |  | now() |  |  |

### academy_study_days

每人每天的学习时长（时长榜按月汇总）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| day | date | PK |  |  |  |  |
| seconds | integer |  |  | 0 |  | 这一天的学习时长（秒） |

### academy_tutor_questions

问柚子（学堂 AI 助教）：只按这门课的课件回答，记下引用了哪几个课时；只发课件正文与问题，不发员工、会员数据

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('academy_tutor_questions_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| course_id | bigint |  |  |  | academy_courses |  |
| client_key | uuid |  |  |  |  |  |
| question | text |  |  |  |  |  |
| answer | text |  | 是 |  |  |  |
| sources | jsonb |  |  | '[]'::jsonb |  | 回答引用的课时：[{lessonId, title}] |
| status | text |  |  | 'answering'::text |  | answering 回答中 / done 答完 / failed 没答出来 / unconfigured 没配模型服务 |
| model | text |  | 是 |  |  |  |
| input_tokens | integer |  | 是 |  |  |  |
| output_tokens | integer |  | 是 |  |  |  |
| error | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |

### acceptance_templates

8.0.7 供应链收尾 2.5 与 A4（docs/ERP_V807.md）： · 验收标准模板：名称与逐条标准；合同的「验收」一节可以选模板，逐条标准写进合同内容（随合同版本走，不在这里存）； · 验收登记的逐条结果（合格 / 不合格）：有一条不合格整次就是不合格；之前的登记为空（没有逐条）； （建表：099_acceptance_templates）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('acceptance_templates_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| items | jsonb |  |  |  |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### ai_questions

8.0.22 AI 辅助（docs/AI_V8022.md，MD-D）：每天的经营小结、问数的记录；对外调用记录多一种「ai」。 只读、只出文字：这两张表只记 AI 写的文字与用到的汇总数，不碰任何业务表。 （建表：158_ai）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ai_questions_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| store_id | bigint |  |  |  | stores |  |
| client_key | uuid |  |  |  |  |  |
| question | text |  |  |  |  |  |
| answer | text |  | 是 |  |  |  |
| tool_calls | jsonb |  |  | '[]'::jsonb |  |  |
| model | text |  | 是 |  |  |  |
| input_tokens | integer |  |  | 0 |  |  |
| output_tokens | integer |  |  | 0 |  |  |
| status | text |  |  |  |  |  |
| error | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |

### ai_summaries

8.0.22 AI 辅助（docs/AI_V8022.md，MD-D）：每天的经营小结、问数的记录；对外调用记录多一种「ai」。 只读、只出文字：这两张表只记 AI 写的文字与用到的汇总数，不碰任何业务表。 （建表：158_ai）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ai_summaries_id_seq'::regclass) |  |  |
| store_id | bigint |  | 是 |  | stores | 空 = 全公司合并的那一份 |
| business_date | date |  |  |  |  |  |
| kind | text |  |  | 'daily'::text |  |  |
| facts | jsonb |  |  |  |  |  |
| facts_hash | text |  |  |  |  |  |
| text | text |  | 是 |  |  |  |
| model | text |  | 是 |  |  |  |
| input_tokens | integer |  |  | 0 |  |  |
| output_tokens | integer |  |  | 0 |  |  |
| status | text |  |  |  |  |  |
| attempts | smallint |  |  | 0 |  |  |
| lease_until | timestamp with time zone |  | 是 |  |  |  |
| error | text |  | 是 |  |  |  |
| pushed_at | timestamp with time zone |  | 是 |  |  | 推企业微信（MD11）：推出去的时间；没推出去的原因（只推一次，不重试） |
| push_error | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### ap_entries

应付流水：正数增加应付（期初、收货），负数减少（退货扣款、付款） （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ap_entries_id_seq'::regclass) |  |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| entry_type | text |  |  |  |  |  |
| amount_delta_cents | bigint |  |  |  |  | 单位：分 |
| inv_doc_id | bigint |  | 是 |  | inv_docs |  |
| opening_payable_id | bigint |  | 是 |  | opening_payables |  |
| payment_id | bigint |  | 是 |  | payments |  |
| entry_date | date |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| supplier_refund_id | bigint |  | 是 |  | supplier_refunds | 应付流水加「供应商退款」（正数，把负的往来余额补回来） |

### ap_offset_lines

核销到哪几笔应付（收货单或期初未付）；只追加 （建表：030_supplier_settlement）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ap_offset_lines_id_seq'::regclass) |  |  |
| offset_id | bigint |  |  |  | ap_offsets |  |
| receipt_doc_id | bigint |  | 是 |  | inv_docs |  |
| opening_payable_id | bigint |  | 是 |  | opening_payables |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |

### ap_offsets

核销：预付款、退货余额抵扣以后的应付（#25、#20） （建表：030_supplier_settlement）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ap_offsets_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| offset_date | date |  |  |  |  |  |
| credit_payment_id | bigint |  | 是 |  | payments | 可抵扣的一方：预付款（付款没核销完的部分）或退货余额（挂账的退货单） |
| credit_return_id | bigint |  | 是 |  | inv_docs |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| note | text |  |  | ''::text |  |  |
| status | text |  |  |  |  |  |
| client_key | uuid |  | 是 |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |

### approval_actions

v0.7.30（主线）审批中心（docs/APPROVALS.md，默认 A1–A10 待确认）： · 审批规则：单据类型 × 金额区间（含下限、不含上限）× 部门 → 一到三级审批链（每级一个岗位组或指定的人，或签 / 会签）； （建表：073_approval_center）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('approval_actions_id_seq'::regclass) |  |  |
| request_id | bigint |  |  |  | approval_requests |  |
| level | integer |  |  |  |  |  |
| action | text |  |  |  |  |  |
| actor_id | bigint |  |  |  | staff |  |
| on_behalf_of | bigint |  | 是 |  | staff |  |
| comment | text |  |  | ''::text |  |  |
| batch | boolean |  |  | false |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### approval_delegations

v0.7.30（主线）审批中心（docs/APPROVALS.md，默认 A1–A10 待确认）： · 审批规则：单据类型 × 金额区间（含下限、不含上限）× 部门 → 一到三级审批链（每级一个岗位组或指定的人，或签 / 会签）； （建表：073_approval_center）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('approval_delegations_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| delegate_id | bigint |  |  |  | staff |  |
| starts_on | date |  |  |  |  |  |
| ends_on | date |  |  |  |  |  |
| reason | text |  |  | ''::text |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| revoked_by | bigint |  | 是 |  | staff |  |
| revoked_at | timestamp with time zone |  | 是 |  |  |  |

### approval_logs

审批记录（提交、确认、退回、撤回、冲销） （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('approval_logs_id_seq'::regclass) |  |  |
| doc_kind | text |  |  |  |  |  |
| doc_id | bigint |  |  |  |  |  |
| action | text |  |  |  |  |  |
| actor_id | bigint |  |  |  | staff |  |
| reason | text |  |  | ''::text |  |  |
| revision | integer |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### approval_requests

v0.7.30（主线）审批中心（docs/APPROVALS.md，默认 A1–A10 待确认）： · 审批规则：单据类型 × 金额区间（含下限、不含上限）× 部门 → 一到三级审批链（每级一个岗位组或指定的人，或签 / 会签）； （建表：073_approval_center）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('approval_requests_id_seq'::regclass) |  |  |
| doc_kind | text |  |  |  |  |  |
| doc_id | bigint |  |  |  |  |  |
| doc_type | text |  |  |  |  |  |
| doc_no | text |  |  |  |  |  |
| amount_cents | bigint |  | 是 |  |  | 单位：分 |
| department_id | bigint |  | 是 |  | departments |  |
| rule_id | bigint |  | 是 |  | approval_rules |  |
| rule_version | integer |  | 是 |  |  |  |
| steps | jsonb |  |  |  |  |  |
| allow_self | boolean |  |  |  |  |  |
| current_level | integer |  |  | 1 |  |  |
| level_started_at | timestamp with time zone |  |  | now() |  |  |
| status | text |  |  | 'pending'::text |  |  |
| submitted_by | bigint |  |  |  | staff |  |
| submitted_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |
| finished_by | bigint |  | 是 |  | staff |  |

### approval_rules

v0.7.30（主线）审批中心（docs/APPROVALS.md，默认 A1–A10 待确认）： · 审批规则：单据类型 × 金额区间（含下限、不含上限）× 部门 → 一到三级审批链（每级一个岗位组或指定的人，或签 / 会签）； （建表：073_approval_center）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('approval_rules_id_seq'::regclass) |  |  |
| doc_type | text |  |  |  |  |  |
| min_cents | bigint |  |  | 0 |  | 单位：分 |
| max_cents | bigint |  | 是 |  |  | 单位：分 |
| department_id | bigint |  | 是 |  | departments |  |
| steps | jsonb |  |  |  |  | 审批链：[{ "group": "manager" \| "finance" \| "store_manager" \| "owner" } 或 { "staffIds": [..] }，加 "mode": "any" \| "all"]，一到三级 |
| allow_self | boolean |  |  | false |  |  |
| note | text |  |  | ''::text |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| client_key | uuid |  |  |  |  | 新建时的操作编号与原请求摘要（同一编号重提返回原来那条，内容不一样拒绝） |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### ar_accounts

8.0.7 ERP P2 3.1（docs/ERP_V807.md）：应收与挂账。 · 协议单位 ar_accounts：名称、联系人、电话、挂账额度（空 = 不限，V11）、启用；不能删，不用了停用。 · 结账多一种收款方式「挂账」（on_account）：选协议单位、写签单人；要岗位权限「挂账」（V12）。 （建表：101_receivables）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ar_accounts_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| contact | text |  |  | ''::text |  |  |
| phone | text |  |  | ''::text |  |  |
| credit_limit_cents | bigint |  | 是 |  |  | 挂账额度（分）：空 = 不限 |
| active | boolean |  |  | true |  |  |
| note | text |  |  | ''::text |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### ar_allocations

8.0.7 ERP P2 3.1（docs/ERP_V807.md）：应收与挂账。 · 协议单位 ar_accounts：名称、联系人、电话、挂账额度（空 = 不限，V11）、启用；不能删，不用了停用。 · 结账多一种收款方式「挂账」（on_account）：选协议单位、写签单人；要岗位权限「挂账」（V12）。 （建表：101_receivables）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| collection_id | bigint | PK |  |  | ar_collections |  |
| charge_id | bigint | PK |  |  | ar_charges |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |

### ar_charges

挂账 （建表：101_receivables）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ar_charges_id_seq'::regclass) |  |  |
| account_id | bigint |  |  |  | ar_accounts |  |
| checkout_id | bigint |  |  |  | checkouts |  |
| payment_id | bigint |  |  |  | checkout_payments |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| business_date | date |  |  |  |  |  |
| signer | text |  |  |  |  |  |
| status | text |  |  | 'open'::text |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| note | text |  |  | ''::text |  | CX100：这笔挂账的说明——团员结账离场时挂的写「团员 B8205 · 主手牌 B8191」；普通结账挂的为空串 |

### ar_collections

回款与核销 （建表：101_receivables）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ar_collections_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| account_id | bigint |  |  |  | ar_accounts |  |
| collected_on | date |  |  |  |  |  |
| method | text |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| evidence | text |  |  | ''::text |  |  |
| note | text |  |  | ''::text |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |

### asset_cards

8.0.7 ERP P2 3.2（docs/ERP_V807.md）：资产与易耗台账。 · 资产卡片 asset_cards：编号（ZC…）、名称、类别（固定资产 / 低值易耗）、使用部门、存放位置、保管人、原值、取得日期、 状态（在用 / 闲置 / 维修 / 报废）； （建表：102_assets）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('asset_cards_id_seq'::regclass) |  |  |
| asset_no | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| category | text |  |  |  |  |  |
| department_id | bigint |  | 是 |  | departments |  |
| location | text |  |  | ''::text |  |  |
| keeper | text |  |  | ''::text |  |  |
| original_cents | bigint |  |  |  |  | 单位：分 |
| acquired_on | date |  |  |  |  |  |
| status | text |  |  | 'in_use'::text |  |  |
| material_id | bigint |  | 是 |  | materials |  |
| receipt_line_id | bigint |  | 是 |  | inv_doc_lines |  |
| note | text |  |  | ''::text |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| place_id | bigint |  | 是 |  | warehouse_places | 放在小仓的哪个位置；空 = 没标。原来的文字「存放位置」location 照旧留着 |
| useful_months | integer |  | 是 |  |  | 设备按几个月分摊（每月使用成本里单列，不进合计）；空 = 默认 36 个月 |

### asset_changes

8.0.7 ERP P2 3.2（docs/ERP_V807.md）：资产与易耗台账。 · 资产卡片 asset_cards：编号（ZC…）、名称、类别（固定资产 / 低值易耗）、使用部门、存放位置、保管人、原值、取得日期、 状态（在用 / 闲置 / 维修 / 报废）； （建表：102_assets）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('asset_changes_id_seq'::regclass) |  |  |
| asset_id | bigint |  |  |  | asset_cards |  |
| kind | text |  |  |  |  |  |
| detail | jsonb |  |  | '{}'::jsonb |  |  |
| reason | text |  |  | ''::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### asset_scrap_photos

设备报损申请的照片

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| request_id | bigint | PK |  |  | asset_scrap_requests |  |
| image_id | bigint | PK |  |  | erp_images |  |

### asset_scrap_requests

设备报损申请（docs/DEPT_ASSETS.md 第 4 节）：批准后资产卡片才变「报废」；一件设备同时只有一张在等审批。不能删

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('asset_scrap_requests_id_seq'::regclass) |  |  |
| request_no | text |  |  |  |  |  |
| asset_id | bigint |  |  |  | asset_cards |  |
| department_id | bigint |  |  |  | departments |  |
| reason | text |  |  |  |  |  |
| status | text |  |  | 'submitted'::text |  | submitted 等审批 / confirmed 已批准、卡片已报废 / returned 不同意 / cancelled 部门撤回 |
| handle_note | text |  |  | ''::text |  | 不同意的原因 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| handled_by | bigint |  | 是 |  | staff |  |
| handled_at | timestamp with time zone |  | 是 |  |  |  |

### asset_stocktake_scans

8.0.7 ERP P2 3.2（docs/ERP_V807.md）：资产与易耗台账。 · 资产卡片 asset_cards：编号（ZC…）、名称、类别（固定资产 / 低值易耗）、使用部门、存放位置、保管人、原值、取得日期、 状态（在用 / 闲置 / 维修 / 报废）； （建表：102_assets）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| stocktake_id | bigint | PK |  |  | asset_stocktakes |  |
| code | text | PK |  |  |  |  |
| asset_id | bigint |  | 是 |  | asset_cards |  |
| scanned_by | bigint |  |  |  | staff |  |
| scanned_at | timestamp with time zone |  |  | now() |  |  |

### asset_stocktakes

8.0.7 ERP P2 3.2（docs/ERP_V807.md）：资产与易耗台账。 · 资产卡片 asset_cards：编号（ZC…）、名称、类别（固定资产 / 低值易耗）、使用部门、存放位置、保管人、原值、取得日期、 状态（在用 / 闲置 / 维修 / 报废）； （建表：102_assets）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('asset_stocktakes_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| department_id | bigint |  | 是 |  | departments |  |
| status | text |  |  | 'open'::text |  |  |
| note | text |  |  | ''::text |  |  |
| started_by | bigint |  |  |  | staff |  |
| started_at | timestamp with time zone |  |  | now() |  |  |
| closed_by | bigint |  | 是 |  | staff |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| result | jsonb |  | 是 |  |  |  |
| client_key | uuid |  | 是 |  |  | 8.0.7 合并前 Codex 审查（0048165）：开始扫码盘点也带操作编号（AGENTS.md：写操作带幂等键）。 · 回复丢了以后按原内容重提，返回原来那次盘点，不再多开一次（盘点记录不能删）； · 「确认作废」加业务类型 asset_stocktake（查回、作废与资产建卡一样，编号记在盘点上）。 只加两列、放宽约束：已有的盘点没有编号（为空）。 |
| request_hash | text |  | 是 |  |  |  |

### audit_logs

操作审计 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('audit_logs_id_seq'::regclass) |  |  |
| staff_id | bigint |  | 是 |  | staff |  |
| action | text |  |  |  |  |  |
| target_type | text |  | 是 |  |  |  |
| target_id | text |  | 是 |  |  |  |
| detail | jsonb |  |  | '{}'::jsonb |  |  |
| ip | text |  | 是 |  |  |  |
| business_date | date |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| request_id | text |  | 是 |  |  | 写这条审计的那次请求的编号（响应头 x-request-id、日志里的 reqId）；自动任务写的为空（迁移 490） |

### auth_grants

当场授权凭据（Batch 2.4 的单笔超限授权也使用） （建表：008_locker_pool）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | uuid | PK |  | gen_random_uuid() |  |  |
| purpose | text |  |  |  |  |  |
| requested_by | bigint |  |  |  | staff |  |
| approved_by | bigint |  |  |  | staff |  |
| scope | jsonb |  |  |  |  | 授权对象，例如 {"tagCodes": ["9058"], "memberId": 12} |
| created_at | timestamp with time zone |  |  | now() |  |  |
| expires_at | timestamp with time zone |  |  |  |  |  |
| used_at | timestamp with time zone |  | 是 |  |  |  |
| used_ref | text |  | 是 |  |  | 用在哪一笔业务（操作编号） |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### backfill_entries

R1.9 按实际时间补录纸质单（店主 2026-10-29 决定要做，见 docs/PENDING_DECISIONS.md「按实际时间补录纸质单」）（增量迁移） · 系统停用期间前台用预编号的纸质应急单记录接待、挂账与结账，恢复后按纸质单上的实际时间补录： 门票按实际在店时长计价，营业日、日结、对账都按实际时间归属； （建表：018_backfill）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('backfill_entries_id_seq'::regclass) |  |  |
| slip_no | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| op_key | uuid |  |  |  |  | 这一步的操作编号：接待的 visits.checkin_key、挂账的 bill_lines.post_key、结账的 checkouts.client_key |
| visit_id | bigint |  | 是 |  | visits |  |
| checkout_id | bigint |  | 是 |  | checkouts |  |
| actual_at | timestamp with time zone |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| entered_by | bigint |  |  |  | staff |  |
| entered_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### bank_accounts

8.0.21 银行账户与网银流水（docs/FINANCE_V8021.md 第 4 节，CW-C / CW3 / CW16 / CW17）。 · bank_accounts：本公司的银行账户。只存开户行与账号后四位（CW16），完整账号不进库；记住这个账户导入时列怎么对（column_map）。 （建表：144_bank_statements）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| name | text |  |  |  |  |  |
| bank_name | text |  |  |  |  |  |
| account_tail | text |  |  |  |  |  |
| template | text |  |  | 'generic'::text |  | 网银导出 / 批量付款用哪家的格式（第 5 节的批量付款文件也按它） |
| column_map | jsonb |  |  | '{}'::jsonb |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| entity_id | bigint |  |  | yuzu_entity() | legal_entities |  |

### bank_imports

8.0.21 银行账户与网银流水（docs/FINANCE_V8021.md 第 4 节，CW-C / CW3 / CW16 / CW17）。 · bank_accounts：本公司的银行账户。只存开户行与账号后四位（CW16），完整账号不进库；记住这个账户导入时列怎么对（column_map）。 （建表：144_bank_statements）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| account_id | bigint |  |  |  | bank_accounts |  |
| file_sha256 | text |  |  |  |  |  |
| file_name | text |  |  |  |  |  |
| line_count | integer |  |  |  |  |  |
| new_count | integer |  |  |  |  |  |
| dup_count | integer |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### bank_matches

8.0.21 银行账户与网银流水（docs/FINANCE_V8021.md 第 4 节，CW-C / CW3 / CW16 / CW17）。 · bank_accounts：本公司的银行账户。只存开户行与账号后四位（CW16），完整账号不进库；记住这个账户导入时列怎么对（column_map）。 （建表：144_bank_statements）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| line_id | bigint |  |  |  | bank_statement_lines |  |
| target_type | text |  |  |  |  |  |
| target_id | bigint |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| auto | boolean |  |  | false |  |  |
| status | text |  |  | 'active'::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |

### bank_statement_lines

8.0.21 银行账户与网银流水（docs/FINANCE_V8021.md 第 4 节，CW-C / CW3 / CW16 / CW17）。 · bank_accounts：本公司的银行账户。只存开户行与账号后四位（CW16），完整账号不进库；记住这个账户导入时列怎么对（column_map）。 （建表：144_bank_statements）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| account_id | bigint |  |  |  | bank_accounts |  |
| import_id | bigint |  |  |  | bank_imports |  |
| txn_date | date |  |  |  |  |  |
| direction | text |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| balance_cents | bigint |  | 是 |  |  | 单位：分 |
| counterparty | text |  |  | ''::text |  |  |
| counterparty_account | text |  |  | ''::text |  |  |
| summary | text |  |  | ''::text |  |  |
| bank_ref | text |  |  | ''::text |  |  |
| dedupe_key | text |  |  |  |  |  |
| status | text |  |  | 'open'::text |  |  |
| ignore_reason | text |  | 是 |  |  |  |
| version | integer |  |  | 1 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### benefit_grants

发放记录：一次发放一条（只追加），对应一条发券记录。 · 券类：这一期（2026-11 / 2026）与发完以后这一期应得的累计张数（target）； （建表：041_benefits）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('benefit_grants_id_seq'::regclass) |  |  |
| benefit_id | bigint |  |  |  | benefits |  |
| benefit_version | integer |  |  |  |  |  |
| member_id | bigint |  |  |  | members |  |
| reason | text |  |  |  |  |  |
| period_key | text |  | 是 |  |  |  |
| target | smallint |  | 是 |  |  |  |
| event_key | text |  | 是 |  |  |  |
| quantity | smallint |  |  |  |  |  |
| coupon_issue_id | bigint |  |  |  | coupon_issues |  |
| grade | smallint |  |  |  |  | 发放时会员的档阶 |
| tier | smallint |  | 是 |  |  |  |
| business_date | date |  |  |  |  |  |
| dedupe_key | text |  |  |  |  |  |
| staff_id | bigint |  | 是 |  | staff | 触发它的员工（手动调整档阶的店主）；自动的为空 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### benefit_uses

使用登记：服务的同事点「登记使用」一次一条；设了次数的记下这一期与当时的上限（自检核对没有超过），不计次的两者都空。 登记错的只能作废（写原因、记经办人），不能改、不能删 （建表：041_benefits）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('benefit_uses_id_seq'::regclass) |  |  |
| benefit_id | bigint |  |  |  | benefits |  |
| member_id | bigint |  |  |  | members |  |
| business_date | date |  |  |  |  |  |
| period_key | text |  | 是 |  |  |  |
| quantity | smallint |  |  |  |  |  |
| limit_at | smallint |  | 是 |  |  |  |
| note | text |  |  | ''::text |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  | 页面的操作编号（没收到结果再提交返回原来那条；结果待确认时可以确认作废） |
| status | text |  |  | 'active'::text |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| plate | text |  | 是 |  |  |  |
| hours | smallint |  | 是 |  |  |  |

### benefits

041 会员体系 v2 第二期（v0.7.24，docs/BENEFITS.md）：本店权益自动发放。 ① 权益清单 benefits：会员文档附录三 A「汤崎洗浴与会员服务」57 项与 F 补充 2 项（导入为草稿，店主、店总逐项发布； （建表：041_benefits）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('benefits_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| category | text |  |  |  |  |  |
| start_grade | smallint |  | 是 |  |  | 配置起点：档级 L0–L6 与阶位（L0 没有阶位）；空 = 未配置（设好才能发布） |
| start_tier | smallint |  | 是 |  |  |  |
| period | text |  |  | 'none'::text |  | 券类按月、按年发；服务类次数按天、月、年数；不计次（none）只列出来 |
| quantity | smallint |  | 是 |  |  | 券类：每期张数；事件礼：每次张数；服务类：每期上限（空 = 不限次） |
| tier_quantities | jsonb |  |  | '[]'::jsonb |  | 各档阶数量：[{grade, tier, quantity}]，从这个状态起（含更高的）按它，不相加 |
| template_id | bigint |  | 是 |  | coupon_templates |  |
| events | text[] |  |  | '{}'::text[] |  |  |
| festival_dates | date[] |  |  | '{}'::date[] |  | 节日关怀的日期（农历节日每年由店主填当年的日期） |
| content | text |  |  | ''::text |  |  |
| conditions | text |  |  | ''::text |  |  |
| status | text |  |  | 'draft'::text |  |  |
| version | integer |  |  | 1 |  |  |
| sort_order | integer |  |  | 0 |  |  |
| created_by | bigint |  | 是 |  | staff | 导入的人（命令行导入为空）、最后修改的人 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| published_at | timestamp with time zone |  | 是 |  |  |  |
| discount_target | text |  | 是 |  |  |  |
| weekdays | smallint[] |  |  | '{}'::smallint[] |  |  |
| month_days | smallint[] |  |  | '{}'::smallint[] |  |  |
| companion_count | smallint |  | 是 |  |  |  |
| companion_counts | jsonb |  |  | '[]'::jsonb |  |  |
| visit_target | smallint |  | 是 |  |  |  |
| is_parking | boolean |  |  | false |  |  |
| parking_hours | smallint |  | 是 |  |  |  |
| parking_hours_by_tier | jsonb |  |  | '[]'::jsonb |  |  |
| discount_room_groups | text[] |  |  | '{}'::text[] |  | 包房房费折扣打哪几个房间类型（价格表的组名，JG20）：只管按价格表收的房费明细；旧的客房房费、派对房房费照旧 |
| stackable | boolean |  |  | false |  | 2026-12-27 收银台优惠权限重构：折扣类会员权益是否可与收银台人工优惠同单同享；false 不同享（默认），true 允许同单且严格不折上折 |

### bill_line_discounts

单项打折（8.2.1）：账单的一行打折；金额单位分。明细本身不改，折掉的钱结账时记一笔「单项折扣」；只能撤下、不能改

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('bill_line_discounts_id_seq'::regclass) |  |  |
| line_id | bigint |  |  |  | bill_lines | 打折的那一行明细 |
| bill_id | bigint |  |  |  | bills | 明细所在的账单（结账时按账单汇总） |
| list_amount | bigint |  |  |  |  | 打折前这一行的金额（分，= 明细金额） |
| final_amount | bigint |  |  |  |  | 折后这一行收多少（分）；0 = 这一行免单 |
| rate | smallint |  | 是 |  |  | 按折扣打的：收原价的百分之几（80 = 八折，0 = 免单）；按折后价填的为空 |
| reason | text |  |  | ''::text |  | 打折的原因（选填） |
| tier | text |  |  |  |  | 打折人当时的折扣层级：WCP 四层级 staff 部门员工 / dept_lead 部门负责人 / gmo 总经办成员 / president 总裁；auto 系统自动折扣；历史行保留旧键 cashier / duty / lead / owner |
| floor_pct | smallint |  |  |  |  | 打折人当时那一档的下限（收原价的百分之几）；超了要当场授权 |
| staff_id | bigint |  |  |  | staff | 打折的人 |
| approved_by | bigint |  | 是 |  | staff | 超过打折人下限时当场授权的人；没超的为空 |
| grant_id | uuid |  | 是 |  | auth_grants | 当场授权的编号（只能用一次） |
| client_key | uuid |  |  |  |  | 操作编号（同一编号只记一次） |
| business_date | date |  |  |  |  | 营业日 |
| created_at | timestamp with time zone |  |  | now() |  | 打折的时间 |
| status | text |  |  | 'active'::text |  | active 有效 / revoked 已撤下（恢复原价或改了别的折扣） |
| revoked_by | bigint |  | 是 |  | staff | 撤下的人 |
| revoked_at | timestamp with time zone |  | 是 |  |  | 撤下的时间 |
| revoke_reason | text |  | 是 |  |  | 撤下的原因 |
| rule | text |  | 是 |  |  | 8.2.8：系统按规则打的自动折扣（档 auto）是哪条规则：included_meal 含餐、buffet 自助、first_cup 首杯赠（8.2.19，945 起不再记）、round_off 手牌结账自动抹零（迁移 854）、play_pass 随门票结的娱乐与新生乐园门票（迁移 878）、group_package 团队套餐内用掉的明细（迁移 876）、water_gift 水吧赠饮、massage_gift 按摩礼遇减掉的门票（迁移 945）、team_member 团员结账离场时打过的会员折扣（迁移 1139）；人工打的为空 |

### bill_line_moves

② 明细转到另一张手牌 （建表：025_cashier）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('bill_line_moves_id_seq'::regclass) |  |  |
| op_key | uuid |  |  |  |  | 转单的操作编号（同一次转的几条明细共用） |
| from_line_id | bigint |  |  |  | bill_lines |  |
| to_line_id | bigint |  |  |  | bill_lines |  |
| from_visit_id | bigint |  |  |  | visits |  |
| to_visit_id | bigint |  |  |  | visits |  |
| reason | text |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### bill_line_sellers

康美部房内加项目/加钟独立指定出单员（店主 2026-12-19）：仅当加单时显式指定出单员才写入一行，未写则默认继承所属登记单首单开单员；与技师提成人/扩钟人（room_credit_marks）完全独立；不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('bill_line_sellers_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| bill_line_id | bigint |  |  |  | bill_lines | 关联的消费明细（bill_lines.id，一条明细最多独立指定一次） |
| seller_no | text |  |  |  |  | 独立指定的出单员工号或登录名快照 |
| seller_name | text |  |  |  |  | 独立指定的出单员姓名快照 |
| created_by | bigint |  |  |  | staff | 记录该条出单员归属的操作人（staff.id） |
| created_at | timestamp with time zone |  |  | now() |  |  |

### bill_lines

账单明细（挂账）：价格随明细留存，后续改价不影响 （建表：004_frontdesk）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('bill_lines_id_seq'::regclass) |  |  |
| bill_id | bigint |  |  |  | bills |  |
| source | text |  |  |  |  | 消费来源：洗浴与项目 / 餐饮（S5）/ 技师（S6）/ 客房（S7）/ 其他 |
| item_id | bigint |  | 是 |  | service_items |  |
| name | text |  |  |  |  |  |
| unit_price | bigint |  |  |  |  | 单价（分） |
| quantity | integer |  |  |  |  |  |
| amount | bigint |  |  |  |  | 金额（分）= 单价 × 数量 |
| status | text |  |  | 'active'::text |  |  |
| post_key | uuid |  |  |  |  | 同一次挂账提交（可能多行）共用一个操作编号 |
| business_date | date |  |  |  |  |  |
| posted_by | bigint |  |  |  | staff |  |
| posted_at | timestamp with time zone |  |  | now() |  |  |
| void_reason | text |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| tier | text |  | 是 |  |  |  |
| ticket_type_id | bigint |  | 是 |  | ticket_types |  |
| ticket_segments | smallint |  | 是 |  |  |  |
| technician_id | bigint |  | 是 |  | technicians |  |
| call_type | text |  | 是 |  |  |  |
| session_id | bigint |  | 是 |  | technician_sessions |  |
| addon_of | bigint |  | 是 |  | bill_lines |  |
| charge_kind | text |  | 是 |  |  |  |
| clock_extension | boolean |  |  | false |  | 加钟（8.2.2）：这条技师明细是在上钟中的钟单上后加的钟；报表与提成里单列「加钟」 |
| tech_star | smallint |  | 是 |  |  | 挂账时技师的星级（1–10，8.2.2）；没设星级为空。提成按星级取规则时用它 |
| clock_extend_mode | text |  | 是 |  |  | 单双钟加钟选择（single 加单钟 / double 加双钟）；空为普通挂账或未区分 |
| planned_minutes | integer |  | 是 |  |  | 本明细计划时长（分钟），用于双钟加单钟半时长等；空时按项目默认时长乘以数量 |
| no_dispatch | boolean |  |  | false |  | 只记账、不派钟（1206-01）：收银台补单挂上的要技师的项目、没选技师的为 true——不进钟房「待派钟」、不能补派；其余为 false |
| room_category_id | bigint |  | 是 |  | room_categories | 房费明细是哪个房型（价格表的行，5e-1）：按价格表收的房费才有，商品库按它对 SKU 编码；别的为空 |
| room_department | text |  | 是 |  |  | 这一行房费记哪项营业额（JG21，挂账那一刻的「营业额项」或房间类型名）；为空的算「客房」 |
| posted_login | text |  | 是 |  |  | 哪一处登录挂的（登录会话的短标记，认不回令牌）：重复下单提醒用来区分同一个账号的两处登录；系统入账、升级前的为空 |

### bill_supplements

补单（8.2.3）：有「补单」权限的人按实际时间、出单员给在店客人补录的挂账（餐饮不打厨房单）；明细（bill_lines.post_key = op_key）与 backfill_entries 照旧记

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('bill_supplements_id_seq'::regclass) |  |  |
| op_key | uuid |  |  |  |  | 这一笔挂账的操作编号（= bill_lines.post_key） |
| visit_id | bigint |  |  |  | visits | 补到哪一次来访 |
| issuer_id | bigint |  |  |  | staff | 出单员（实际下单、开单的人） |
| actual_at | timestamp with time zone |  |  |  |  | 实际时间（明细的 posted_at 也是它） |
| created_by | bigint |  |  |  | staff | 录入补单的人 |
| created_at | timestamp with time zone |  |  | now() |  | 录入时间 |

### bills

共同账单：各模块消费明细的汇聚点（S5 餐饮、S7 客房可新增账单类型） （建表：004_frontdesk）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('bills_id_seq'::regclass) |  |  |
| bill_no | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| status | text |  |  | 'open'::text |  |  |
| amount_cents | bigint |  |  | 0 |  | 有效明细的合计与行数（同一事务内随明细更新；自检核对与明细一致）；单位：分 |
| line_count | integer |  |  | 0 |  |  |
| business_date | date |  |  |  |  |  |
| opened_at | timestamp with time zone |  |  | now() |  |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### blob_gc_quarantine

QM14 S4：库外附件 GC 隔离区台账（docs/BLOB_OFFLOAD.md 第 6.3 节）；同时满足四条件才移入同卷 .quarantine/<key>，隔离期满再查一遍才真删，真删后保留台账行（不删行）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('blob_gc_quarantine_id_seq'::regclass) |  |  |
| object_id | bigint |  | 是 |  | blob_objects | 关联的 blob_objects 编号；卷上未登记的孤儿文件（orphan_file）为空 |
| domain | text |  |  |  |  |  |
| key | text |  |  |  |  |  |
| sha256 | text |  |  |  |  |  |
| size_bytes | bigint |  |  |  |  | 对象长度（字节） |
| status | text |  |  | 'quarantined'::text |  | quarantined 在隔离区 / restored 已原样拿回 / purged 期满已真删 |
| reason | text |  |  |  |  | 进隔离区原因：unreferenced 无业务引用且满足四条件 / orphan_file 卷上超 24 小时未登记孤儿文件 |
| quarantined_at | timestamp with time zone |  |  | now() |  |  |
| expires_at | timestamp with time zone |  |  |  |  | 隔离期满时刻（默认 7 天后；期满再核对四条件才真删） |
| quarantined_by | bigint |  | 是 |  | staff |  |
| restored_at | timestamp with time zone |  | 是 |  |  |  |
| restored_by | bigint |  | 是 |  | staff |  |
| restore_reason | text |  | 是 |  |  | 拿回原因：manual 人工拿回 / re_referenced 期满前重新被引用自动拿回 / in_backup_manifest / in_flight_upload |
| purged_at | timestamp with time zone |  | 是 |  |  |  |
| purged_by | bigint |  | 是 |  | staff |  |

### blob_manifests

QM14：每份数据库备份的对象清单（docs/BLOB_OFFLOAD.md 第 6.1 节，S3 写、S4 的 GC 读）；对象列表与摘要写下以后不能改；total_bytes 单位字节

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('blob_manifests_id_seq'::regclass) |  |  |
| backup | text |  |  |  |  |  |
| algorithm | text |  |  | 'blob-manifest-v1'::text |  |  |
| object_count | integer |  |  |  |  |  |
| total_bytes | bigint |  |  |  |  | 清单里对象的总长度（字节） |
| objects | jsonb |  |  |  |  |  |
| digest | text |  |  |  |  | objects 按 key 排序后的 SHA-256 |
| verified | boolean |  |  | false |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| expires_at | timestamp with time zone |  | 是 |  |  | 这份备份的保留期到哪天（过了 GC 才不看它） |

### blob_objects

QM14 S1/S4：库外对象的登记（docs/BLOB_OFFLOAD.md B6/B12）；key = <安全域>/<摘要前两位>/<摘要>，不可变；长度单位字节；status：stored 在、missing 丢了、corrupt 摘要不对、quarantined 已移入隔离区、deleted 隔离期满已真删

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('blob_objects_id_seq'::regclass) |  |  |
| domain | text |  |  |  |  |  |
| key | text |  |  |  |  |  |
| sha256 | text |  |  |  |  |  |
| size_bytes | bigint |  |  |  |  | 对象长度（字节） |
| status | text |  |  | 'stored'::text |  | stored 在 / missing 丢了 / corrupt 长度或摘要不对 / quarantined 已进隔离区 / deleted 隔离期满已清理 |
| verified_at | timestamp with time zone |  | 是 |  |  | 最近一次后台核对对上的时刻 |
| backed_up_at | timestamp with time zone |  | 是 |  |  | 最近一次进了备份目标的时刻（S3 写） |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### blob_purge_seals

QM14 S7：已清完库内旧副本并通过守卫核验（blob-purge-db-copies --validate）的安全域登记；未登记前允许 S6 回填按 B13 保留旧副本，登记后库外行禁止再留存库内字节

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| domain | text | PK |  |  |  | 已完成 S7 清旧列并封口核验的安全域（training / oa / erp / govflow / payroll / design / media） |
| sealed_at | timestamp with time zone |  |  | now() |  | 最近一次通过 --validate 封口核验的时刻 |
| sealed_by | bigint |  | 是 |  | staff | 经办店主账号（staff.id） |
| note | text |  |  | ''::text |  | 可选备注（如停机窗口说明） |

### board_releases

数据管理中心单店单营业日发布与历史事件，按编号追加。预检后直接发布或回退产生新快照，兼容历史待复核记录，撤下保留历史

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('board_releases_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | board_releases, stores |  |
| business_date | date |  |  |  | board_releases |  |
| action | text |  |  |  |  |  |
| target_id | bigint |  | 是 |  | board_releases | 直接发布时为空；兼容处理历史待复核时指向原送审记录；回退与撤下指向历史发布版本 |
| actor_id | bigint |  |  |  | staff |  |
| author_id | bigint |  |  |  | staff | 本份数据最初提交或发布人，回退与撤下不改变 |
| note | text |  |  |  |  |  |
| evidence | text |  |  |  |  | 日结核对依据，外部日结须人工核对 |
| settlement_rev | integer |  | 是 |  |  |  |
| summary | jsonb |  |  |  |  | 项目经营汇总，金额均为整数分。无明细编号、手牌或原始文件 |
| source_digest | text |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### bonus_expiries

Batch 2.4c：赠金有效期（店主 2026-10-27 #2：档位、赠送金额和赠金有效期——包括不设有效期——都由店主在后台维护） · 充值套餐可设赠金有效期（天），不设为长期有效；自定义赠金按经营规则里的默认有效期（默认不设）； · 每笔赠金是一个「赠金批次」，记下金额、剩余与到期时间； （建表：012_bonus_expiry）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('bonus_expiries_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| member_id | bigint |  |  |  | members |  |
| amount | bigint |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| reversal_id | bigint |  | 是 |  | reversals | 撤销消费时恢复到已到期批次、随即作废的，记下是哪张撤销单 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### bonus_lot_moves

批次的每一笔变动：消费扣用（负）、撤销恢复（正）、到期作废（负） （建表：012_bonus_expiry）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('bonus_lot_moves_id_seq'::regclass) |  |  |
| lot_id | bigint |  |  |  | bonus_lots |  |
| kind | text |  |  |  |  |  |
| amount | bigint |  |  |  |  |  |
| consumption_id | bigint |  | 是 |  | consumptions |  |
| reversal_id | bigint |  | 是 |  | reversals |  |
| expiry_id | bigint |  | 是 |  | bonus_expiries |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| opening_id | bigint |  | 是 |  | opening_balances |  |
| member_refund_id | bigint |  | 是 |  | member_refunds |  |
| member_merge_id | bigint |  | 是 |  | member_merges |  |

### bonus_lots

Batch 2.4c：赠金有效期（店主 2026-10-27 #2：档位、赠送金额和赠金有效期——包括不设有效期——都由店主在后台维护） · 充值套餐可设赠金有效期（天），不设为长期有效；自定义赠金按经营规则里的默认有效期（默认不设）； · 每笔赠金是一个「赠金批次」，记下金额、剩余与到期时间； （建表：012_bonus_expiry）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('bonus_lots_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| source | text |  |  |  |  |  |
| recharge_id | bigint |  | 是 |  | recharges |  |
| amount | bigint |  |  |  |  |  |
| remaining | bigint |  |  |  |  |  |
| expires_at | timestamp with time zone |  | 是 |  |  | 空为长期有效 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| opening_id | bigint |  | 是 |  | opening_balances | 期初赠金进入赠金批次；批次作废（整批期初作废时）记一笔 void 变动 |
| member_merge_id | bigint |  | 是 |  | member_merges |  |
| origin_lot_id | bigint |  | 是 |  | bonus_lots |  |
| wallet_lot_id | bigint |  | 是 |  | wallet_lots | 属于哪一批储值（docs/WALLET_LOTS.md）；空 = 这位会员还没分批 |

### bookings

v0.7.28 ③（主线）：预约（设计见 docs/SCHEDULE_FINISH.md 第 4 节；小程序第三期 3d，docs/MP_PHASE3.md 第 4 节，MP34–MP37；客房电话预订，飞书 Q17）。 （建表：053_bookings）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('bookings_id_seq'::regclass) |  |  |
| booking_no | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| source | text |  |  |  |  |  |
| status | text |  |  | 'confirmed'::text |  |  |
| member_id | bigint |  | 是 |  | members |  |
| guest_name | text |  |  | ''::text |  |  |
| guest_phone | text |  |  | ''::text |  |  |
| guests | integer |  |  | 1 |  |  |
| item_id | bigint |  | 是 |  | service_items |  |
| technician_id | bigint |  | 是 |  | technicians |  |
| space_id | bigint |  | 是 |  | spaces |  |
| room_type_id | bigint |  | 是 |  | room_types |  |
| starts_at | timestamp with time zone |  |  |  |  |  |
| ends_at | timestamp with time zone |  |  |  |  |  |
| hold_until | timestamp with time zone |  | 是 |  |  | 客房：保留到几点（过了自动释放、记爽约） |
| note | text |  |  | ''::text |  |  |
| business_date | date |  |  |  |  | 开始那一刻的营业日（看板按它分天） |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| confirmed_by | bigint |  | 是 |  | staff |  |
| confirmed_at | timestamp with time zone |  | 是 |  |  |  |
| arrived_by | bigint |  | 是 |  | staff |  |
| arrived_at | timestamp with time zone |  | 是 |  |  |  |
| arrival_visit_id | bigint |  | 是 |  | visits |  |
| arrival_ref | text |  | 是 |  |  | 到店转成的单据：派对房的使用单号（技师、客房到店后由前台另行派钟、开房，这里记手牌号） |
| cancelled_by | bigint |  | 是 |  | staff |  |
| cancelled_at | timestamp with time zone |  | 是 |  |  |  |
| cancel_reason | text |  | 是 |  |  |  |
| no_show_at | timestamp with time zone |  | 是 |  |  |  |
| no_show_by | bigint |  | 是 |  | staff |  |
| version | integer |  |  | 1 |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| tag_code | text |  |  | ''::text |  | 预约时报的手牌号（8.2.2 一报多，可空）：到店时参考，不锁手牌 |
| technician_overlap | boolean |  |  | false |  | 8.2.5：一报多（8.2.2）建的技师预约——指定技师时有意不查他同一时段别的预约；前台自检「预约不重叠」不把它当错误 |
| booking_type | text |  |  | 'store'::text |  | 12.13 预约技师：预约类型 store 到店 / outside 店外 / invite 技师邀约（技师自己约的，不用技师接单） |
| item_tier | text |  | 是 |  |  | 12.13 预约技师：项目等级（专业 / 资深，默认技师的等级）；以前的预约为空 |
| credit_no | text |  |  | ''::text |  | 12.13 预约技师：提成人工号（找法同房态的提成人）；没有为空字符串 |
| credit_name | text |  |  | ''::text |  | 12.13 预约技师：提成人名字（新建时按工号找到的，留底） |
| stage | text |  | 是 |  |  | 12.13 预约技师：订单进度 unpaid 待支付 / accepting 待接单 / confirming 待确认 / ready 待使用；以前的预约为空（照原来）。到店只认 ready 或空 |
| paid_at | timestamp with time zone |  | 是 |  |  | 12.13 预约技师：登记已付款的时刻（只记一笔，不在这里收钱，TO7） |
| paid_by | bigint |  | 是 |  | staff |  |
| accepted_at | timestamp with time zone |  | 是 |  |  | 12.13 预约技师：技师接单的时刻（到店、店外两类） |
| accepted_by | bigint |  | 是 |  | staff |  |
| tech_confirm_status | text |  | 是 |  |  | 技师手机端接钟确认状态（迁移 977）：pending 待技师本人确认 / confirmed 技师已确认并回传钟房 / declined 技师已婉拒；未推送为空 |
| tech_confirm_pushed_at | timestamp with time zone |  | 是 |  |  | 技师手机端接钟确认：钟房推送到技师本人手机端的时刻 |
| tech_confirmed_at | timestamp with time zone |  | 是 |  |  | 技师手机端接钟确认：技师本人确认接钟或婉拒的回执时刻 |
| tech_confirmed_by | bigint |  | 是 |  | staff | 技师手机端接钟确认：完成确认或婉拒的技师 WCP 员工账号 |
| tech_decline_reason | text |  |  | ''::text |  | 技师手机端接钟确认：技师婉拒时的原因说明，最多 200 字 |

### buffet_tray_events

8.3.89 自助餐托盘的「低了 / 补满了」，只追加；托盘现在怎样取最新的一条

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('buffet_tray_events_id_seq'::regclass) |  |  |
| tray_id | bigint |  |  |  | buffet_trays |  |
| kind | text |  |  |  |  | low 楼面报快空了 / refilled 后厨补满了 |
| client_key | uuid |  |  |  |  | 操作编号：同一次点击重发只记一条 |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### buffet_trays

8.3.89 自助餐托盘：自助餐台上的每个托盘（菜盘）；停用不删

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('buffet_trays_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  | 托盘名，例如「红烧肉」「水果」，1–16 个字 |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### cashier_requests

8.2.30 收银申请：没有权限的收银员申请退款单或反结账，有权限的人批准时按当时的数据重新核对、走原来的退款 / 反结账再执行（金额单位：分）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cashier_requests_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| request_no | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| checkout_id | bigint |  |  |  | checkouts |  |
| payload | jsonb |  |  |  |  |  |
| amount | integer |  |  |  |  | 申请退的金额（分）；反结账是结账单的金额 |
| reason | text |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| requested_by | bigint |  |  |  | staff |  |
| requested_at | timestamp with time zone |  |  |  |  |  |
| expires_at | timestamp with time zone |  |  |  |  |  |
| status | text |  |  | 'pending'::text |  | pending 待审批、approved 已批准并执行、rejected 驳回、expired 失效（超时或单子已经变了）、cancelled 申请人撤回 |
| decided_by | bigint |  | 是 |  | staff |  |
| decided_at | timestamp with time zone |  | 是 |  |  |  |
| decision_note | text |  |  | ''::text |  | 驳回的原因、失效的原因或批准时的说明 |
| refund_id | bigint |  | 是 |  | refunds |  |

### checkout_bills

结账单包含的账单（一张或同行多张），记下结账时的门票计算 （建表：014_checkout）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| checkout_id | bigint | PK |  |  | checkouts |  |
| bill_id | bigint | PK |  |  | bills |  |
| visit_id | bigint |  | 是 |  | visits |  |
| amount | bigint |  |  |  |  | 该账单结账时的合计（含门票） |
| stay_minutes | integer |  |  |  |  |  |
| ticket_type_id | bigint |  | 是 |  | ticket_types |  |
| ticket_name | text |  | 是 |  |  |  |
| ticket_segments | smallint |  | 是 |  |  |  |
| ticket_amount | bigint |  | 是 |  |  | 这张账单结账时的门票金额（分）；桌台账单为空 |
| table_session_id | bigint |  | 是 |  | table_sessions |  |
| guests | smallint |  |  | 1 |  |  |
| ticket_extension_minutes | smallint |  |  | 0 |  |  |
| ticket_extension_benefit_id | bigint |  | 是 |  | benefits |  |
| ticket_detail | jsonb |  | 是 |  |  | 1206-06 / 07 / 08：结账时定出来的门票——cards 每张票（票种、档、档位价分、各含哪几餐、另收的餐价分）、reason 为什么、auto 是否按实际判定、mealAmount 随票餐费（分）；只记录，不参与计算；升级前的为空 |

### checkout_items

① 部门营业额快照 （建表：025_cashier）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| checkout_id | bigint | PK |  |  | checkouts |  |
| category | text | PK |  |  |  | 部门：门票、客房、其他（手动金额、赔偿等）、价目里的分类（没填的记「未分类」） |
| name | text | PK |  |  |  | 项目：明细名称；房费按种类合并（房费（全天房）、超时半天、钟点房） |
| quantity | integer |  |  |  |  |  |
| amount | bigint |  |  |  |  | 这一行的金额（分），优惠前 |
| discount | bigint |  |  |  |  | 分摊到这一项的优惠 / 免单 |

### checkout_payments

④ 收款明细 （建表：014_checkout）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('checkout_payments_id_seq'::regclass) |  |  |
| checkout_id | bigint |  |  |  | checkouts |  |
| method | text |  |  |  |  |  |
| amount | bigint |  |  |  |  | 这一笔收款计入结账的金额（分）；外币另见 fx_* 几列 |
| ref | text |  |  | ''::text |  |  |
| member_id | bigint |  | 是 |  | members |  |
| consumption_id | bigint |  | 是 |  | consumptions |  |
| coupon_id | bigint |  | 是 |  | group_buy_coupons |  |
| approved_by | bigint |  | 是 |  | staff |  |
| grant_id | uuid |  | 是 |  | auth_grants |  |
| store_coupon_id | bigint |  | 是 |  | coupons |  |
| coupon_lines | bigint[] |  | 是 |  |  |  |
| discount_member_id | bigint |  | 是 |  | members |  |
| benefit_id | bigint |  | 是 |  | benefits |  |
| benefit_version | integer |  | 是 |  |  |  |
| discount_rate | smallint |  | 是 |  |  |  |
| count_card_id | bigint |  | 是 |  | count_cards |  |
| count_card_uses | integer |  | 是 |  |  |  |
| ar_account_id | bigint |  | 是 |  | ar_accounts |  |
| pay_tx_id | bigint |  | 是 |  | pay_transactions | 收款明细、充值单记下用的是哪一笔扫码收款 |
| company_reason | text |  | 是 |  |  | 8.2.4 公司承担的原因：unwell 客人身体不适 / hosting 招待 / other 其他（说明写在 ref）；别的收款方式为空 |
| fx_currency | text |  | 是 |  |  | 8.2.30：收的是外币现金时的币种（只有 HKD）；空 = 人民币 |
| fx_tendered | integer |  | 是 |  |  | 8.2.30：客人实给的港元（港仙），全部进钱箱 |
| fx_rate_ppm | integer |  | 是 |  |  | 8.2.30：收款时的汇率快照：每 1 港元折多少人民币（百万分之一，920000 = 0.92） |
| fx_worth | integer |  | 是 |  |  | 8.2.30：实给的港元折成人民币（分，向下取整）= 这笔收款 amount + 找零 fx_change |
| fx_change | integer |  | 是 |  |  | 8.2.30：从钱箱找给客人的人民币（分） |

### checkouts

② 结账单 （建表：014_checkout）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('checkouts_id_seq'::regclass) |  |  |
| checkout_no | text |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| status | text |  |  | 'completed'::text |  |  |
| total_amount | bigint |  |  |  |  | 账单合计（含门票）= 收款合计：结清才能离店 |
| paid_amount | bigint |  |  |  |  | 收款合计（分），等于账单合计 total_amount |
| note | text |  |  | ''::text |  |  |
| business_date | date |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  |  |  |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| void_reason | text |  | 是 |  |  |  |
| void_business_date | date |  | 是 |  |  | 反结账记入的营业日（日结按它汇总） |
| shift_id | bigint |  | 是 |  | shifts |  |
| void_shift_id | bigint |  | 是 |  | shifts |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| invoice_qr_token | text |  | 是 | replace((gen_random_uuid())::text, '-'::text, ''::text) |  | 开票二维码的令牌（8.3.35 I20）：32 位十六进制，结账时生成；打在结账小票上，客人扫码申请开票。8.3.35 以前的结账单为空（不出开票码） |

### commission_call_reviews

技师项目与提成 12.08：扩钟提成的确认（只追加，同一条明细以编号最大的为准）。金额列 suggested_amount / confirmed_amount 单位：分

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('commission_call_reviews_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| bill_line_id | bigint |  |  |  | bill_lines |  |
| technician_id | bigint |  |  |  | technicians |  |
| suggested_amount | bigint |  |  |  |  | 确认那一刻按规则算的建议金额（分，实际分钟 × 板块单价） |
| confirmed_amount | bigint |  |  |  |  | 确认的提成金额（分）；报表与提成导出里这条扩钟按它算 |
| reason | text |  |  | ''::text |  |  |
| previous_id | bigint |  | 是 |  | commission_call_reviews | 确认时页面看到的上一次确认（第一次为空）：期间别人确认过的拒绝 |
| client_key | uuid |  |  |  |  | 操作编号：同一次确认原样重提拿回这一行 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### commission_rule_versions

v0.7.1 S6 技师第二步（ROADMAP 第 10 节）：钟房看板、轮钟排队、上下钟计时、提成。 · 钟单（technician_sessions）：一位技师给一位客人的一段连续服务（含加钟）。钱仍只在账单明细里，钟单只记钟数、时长与状态； 明细挂账时写上钟单编号（随明细只追加、不可改）。 （建表：021_clockroom）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('commission_rule_versions_id_seq'::regclass) |  |  |
| rules | jsonb |  |  |  |  |  |
| effective_at | timestamp with time zone |  |  | now() |  |  |
| note | text |  |  | ''::text |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  | 是 |  | stores | 门店（8.2.2，各店提成不同）；为空是 8.2.2 以前全公司一份的规则，本店没保存过自己的规则时用它 |

### consumption_lines

浴族 yuzu 初始结构 约定：金额一律为整数「分」(bigint)；已入账的单据与流水只追加，不修改、不删除， 纠错通过新增撤销/冲正记录完成。 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('consumption_lines_id_seq'::regclass) |  |  |
| consumption_id | bigint |  |  |  | consumptions |  |
| item_id | bigint |  | 是 |  | service_items |  |
| name | text |  |  |  |  |  |
| unit_price | bigint |  |  |  |  |  |
| quantity | integer |  |  |  |  |  |
| amount | bigint |  |  |  |  |  |
| tier | text |  | 是 |  |  |  |

### consumptions

消费单 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('consumptions_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| member_id | bigint |  |  |  | members |  |
| total_amount | bigint |  |  |  |  |  |
| principal_amount | bigint |  |  |  |  |  |
| bonus_amount | bigint |  |  |  |  |  |
| deduction_rule | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'completed'::text |  |  |
| business_date | date |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| over_limit_approved_by | bigint |  | 是 |  | staff |  |
| checkout_id | bigint |  | 是 |  | checkouts | 会员储值支付生成的消费单指向结账单 |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| discount_saved | bigint |  | 是 |  |  | 这笔储值消费享受的会员折扣省了多少（分）：结账的会员折扣按「储值付的 ÷ 折后应付」分摊；空 = 升级前没记 |

### contract_acceptances

验收登记（只追加；登错了作废，以最近一条没作废的为准） （建表：080_payment_requests）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('contract_acceptances_id_seq'::regclass) |  |  |
| contract_id | bigint |  |  |  | contracts |  |
| accepted_on | date |  |  |  |  |  |
| result | text |  |  |  |  |  |
| signer | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| items | jsonb |  | 是 |  |  | 验收登记的逐条结果 |

### contract_changes

变更单（改价、改量、延期；C10） （建表：077_contracts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('contract_changes_id_seq'::regclass) |  |  |
| change_no | text |  |  |  |  |  |
| contract_id | bigint |  |  |  | contracts |  |
| base_version | integer |  |  |  |  | 在第几版上改 |
| kinds | text[] |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| draft | jsonb |  |  |  |  | 改后的全部内容（与合同的草稿同一个格式） |
| total_cents | bigint |  |  |  |  | 单位：分 |
| delta_cents | bigint |  |  |  |  | 改后与改前总价之差的绝对值（审批规则按它匹配）；单位：分 |
| status | text |  |  | 'draft'::text |  |  |
| version | integer |  |  | 1 |  |  |
| result_version | integer |  | 是 |  |  | 同意后合同的第几版 |
| closed_reason | text |  | 是 |  |  |  |
| closed_by | bigint |  | 是 |  | staff |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### contract_files

扫描件（按页拍照，图片沿用 erp_images；不删，传错的标记删掉） （建表：077_contracts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('contract_files_id_seq'::regclass) |  |  |
| contract_id | bigint |  |  |  | contracts |  |
| image_id | bigint |  | 是 |  | erp_images |  |
| sort_no | integer |  |  |  |  |  |
| added_by | bigint |  |  |  | staff |  |
| added_at | timestamp with time zone |  |  | now() |  |  |
| removed_by | bigint |  | 是 |  | staff |  |
| removed_at | timestamp with time zone |  | 是 |  |  |  |
| file_id | bigint |  | 是 |  | erp_files |  |
| name | text |  |  | ''::text |  |  |

### contract_lines

单价表（挂在提交记录上；只追加） （建表：077_contracts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('contract_lines_id_seq'::regclass) |  |  |
| revision_id | bigint |  |  |  | contract_revisions |  |
| line_no | integer |  |  |  |  |  |
| material_id | bigint |  | 是 |  | materials |  |
| item_name | text |  |  |  |  |  |
| spec | text |  |  | ''::text |  |  |
| unit | text |  |  |  |  |  |
| price_cents | bigint |  |  |  |  | 含税单价（每个单位，整数分）、税率（万分比） |
| tax_rate_bp | integer |  |  |  |  |  |
| qty_milli | bigint |  | 是 |  |  | 合同数量（千分之一单位；空 = 不限量） |

### contract_payouts

合同付款（服务、租赁、其他合同：没有收货单、不记应付，不进供应商往来） （建表：080_payment_requests）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('contract_payouts_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| payment_request_id | bigint |  |  |  | payment_requests |  |
| pay_date | date |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| method | text |  |  |  |  |  |
| evidence | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'confirmed'::text |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| entity_id | bigint |  |  | yuzu_entity() | legal_entities |  |

### contract_quality_issues

质量问题登记（未处理 → 已处理，或登错了作废） （建表：080_payment_requests）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('contract_quality_issues_id_seq'::regclass) |  |  |
| contract_id | bigint |  |  |  | contracts |  |
| found_on | date |  |  |  |  |  |
| description | text |  |  |  |  |  |
| status | text |  |  | 'open'::text |  |  |
| resolved_on | date |  | 是 |  |  |  |
| resolution | text |  | 是 |  |  |  |
| resolved_by | bigint |  | 是 |  | staff |  |
| resolved_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### contract_reviews

法务审查清单的结论（C3；法务那一级同意或退回时逐条给，挂在提交记录上；只追加） （建表：077_contracts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('contract_reviews_id_seq'::regclass) |  |  |
| revision_id | bigint |  |  |  | contract_revisions |  |
| approval_request_id | bigint |  |  |  | approval_requests |  |
| level | integer |  |  |  |  |  |
| action | text |  |  |  |  |  |
| items | jsonb |  |  |  |  | [{ key, verdict: pass \| revise \| risk, note }] |
| reviewer_id | bigint |  |  |  | staff |  |
| on_behalf_of | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### contract_revisions

提交记录（每次提交审查存一份当时的内容；只追加） （建表：077_contracts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('contract_revisions_id_seq'::regclass) |  |  |
| contract_id | bigint |  |  |  | contracts |  |
| change_id | bigint |  | 是 |  | contract_changes | 变更单的提交记录记下是哪张变更单（合同本身的提交为空） |
| seq | integer |  |  |  |  | 这份合同的第几次提交（合同与变更单的提交一起排） |
| content | jsonb |  |  |  |  | 标题、起止日、总价、税率、运费卸货、付款节点、质保、验收标准、备注（单价表在 contract_lines） |
| approval_request_id | bigint |  | 是 |  | approval_requests |  |
| submitted_by | bigint |  |  |  | staff |  |
| submitted_at | timestamp with time zone |  |  | now() |  |  |

### contract_seals

用印登记（C7；提交即走审批） （建表：077_contracts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('contract_seals_id_seq'::regclass) |  |  |
| seal_no | text |  |  |  |  |  |
| contract_id | bigint |  |  |  | contracts |  |
| seal_type | text |  |  |  |  |  |
| copies | integer |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff | 用印人 |
| seal_date | date |  |  |  |  |  |
| purpose | text |  |  | ''::text |  |  |
| status | text |  |  | 'reviewing'::text |  |  |
| version | integer |  |  | 1 |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### contract_templates

8.0.21 合同模板与起草（docs/FINANCE_V8021.md 第 6 节，CW-E / CW20）。 · contract_templates：合同正文的模板。正文是纯文本加段落，用 {{字段}} 占位（内置字段 + 模板自己的可填字段）；可选条款起草时勾选。 （建表：146_contract_templates）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| code | text |  |  |  |  |  |
| version | integer |  |  |  |  |  |
| name | text |  |  |  |  |  |
| category | text |  |  |  |  |  |
| body | text |  |  |  |  |  |
| fields | jsonb |  |  | '[]'::jsonb |  | 可填字段：[{ key, label, type: text\|number\|date, required }] |
| clauses | jsonb |  |  | '[]'::jsonb |  | 可选条款：[{ key, title, text, default }] |
| status | text |  |  | 'active'::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| retired_by | bigint |  | 是 |  | staff |  |
| retired_at | timestamp with time zone |  | 是 |  |  |  |

### contract_versions

版本：审批通过的提交记录（第 1 版是合同审批通过的那份，之后每张同意的变更单加一版；只追加） （建表：077_contracts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('contract_versions_id_seq'::regclass) |  |  |
| contract_id | bigint |  |  |  | contracts |  |
| version_no | integer |  |  |  |  |  |
| revision_id | bigint |  |  |  | contract_revisions |  |
| change_id | bigint |  | 是 |  | contract_changes |  |
| approved_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### contracts

合同 （建表：077_contracts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('contracts_id_seq'::regclass) |  |  |
| contract_no | text |  |  |  |  |  |
| category | text |  |  |  |  |  |
| supplier_id | bigint |  | 是 |  | suppliers |  |
| counterparty | text |  |  |  |  |  |
| department_id | bigint |  | 是 |  | departments |  |
| handler_id | bigint |  |  |  | staff |  |
| renewal_of | bigint |  | 是 |  | contracts | 续签：新合同指向被续签的旧合同 |
| status | text |  |  | 'draft'::text |  |  |
| draft | jsonb |  |  |  |  | 起草中、已退回时编辑的内容（标题、起止日、总价、税率、运费卸货、四要素、单价表、备注）；审批通过以后改走变更单 |
| title | text |  |  |  |  | 台账用的当前内容：没生效前取草稿，生效后取生效的那一版 |
| start_date | date |  | 是 |  |  |  |
| end_date | date |  | 是 |  |  |  |
| total_cents | bigint |  |  |  |  | 单位：分 |
| current_revision_id | bigint |  | 是 |  | contract_revisions | 生效的那份提交记录与版本号（审批通过以后才有；变更单同意后换成新的一份、版本号加 1） |
| current_version | integer |  |  | 0 |  |  |
| version | integer |  |  | 1 |  | 改内容、改状态的乐观锁（两人同时改，后保存的被拒） |
| signed_on | date |  | 是 |  |  | 签署登记 |
| our_signatory | text |  | 是 |  |  |  |
| their_signatory | text |  | 是 |  |  |  |
| signed_by | bigint |  | 是 |  | staff |  |
| signed_at | timestamp with time zone |  | 是 |  |  |  |
| archive_no | text |  | 是 |  |  | 归档 |
| archive_location | text |  | 是 |  |  |  |
| archived_by | bigint |  | 是 |  | staff |  |
| archived_at | timestamp with time zone |  | 是 |  |  |  |
| closed_reason | text |  | 是 |  |  | 作废（没签署的）、终止（签署以后的） |
| closed_on | date |  | 是 |  |  |  |
| closed_by | bigint |  | 是 |  | staff |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| entity_id | bigint |  |  | yuzu_entity() | legal_entities |  |

### cost_card_imports

成本卡导入记录（2026-12-12）：每导入一份厨房的成本卡表记一行（后台页面与命令行都记），操作编号唯一；只追加。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cost_card_imports_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| client_key | uuid |  |  |  |  | 操作编号：后台页面带的，同一编号原样重提返回这一行；命令行每次另起一个 |
| request_hash | text |  |  |  |  | 原请求的摘要（文件摘要 + 部门 + 预览摘要）：同一编号内容不同的拒绝 |
| file_name | text |  |  |  |  |  |
| file_sha256 | text |  |  |  |  | 导入的文件的 SHA-256（十六进制） |
| board | text |  |  |  |  |  |
| dept | text |  | 是 |  |  | 导成哪个部门的快捷成本卡（org_departments.key，默认出品部 kitchen）；空 = 不限部门 |
| cards | integer |  |  |  |  | 认出的成本卡张数 = 快捷成本卡新建 + 换成新卡 + 没变跳过 |
| items_created | integer |  |  |  |  |  |
| items_reused | integer |  |  |  |  |  |
| quicks_created | integer |  |  |  |  |  |
| quicks_replaced | integer |  |  |  |  |  |
| quicks_same | integer |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### cost_card_issue_cards

一次出单（cost_card_issues）里的成本卡与出单时每张卡按现价的成本；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| issue_id | bigint | PK |  |  | cost_card_issues |  |
| card_id | bigint | PK |  |  | cost_cards |  |
| cents | bigint |  |  |  |  | 出单时这张卡的成本合计（分，按当时原料的采购价） |
| line_count | integer |  |  |  |  |  |

### cost_card_issues

成本卡系统（2026-12-06）一键出单：勾选的成本卡一起出，出单号 RCyyyymmdd-NNNN；只记成本、不扣库存（CC2）；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cost_card_issues_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| issue_no | text |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| card_count | integer |  |  |  |  |  |
| total_cents | bigint |  |  |  |  | 出单时这几张卡的成本合计（分，按各卡建单时的快照） |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| issued_by | bigint |  |  |  | staff |  |
| issued_at | timestamp with time zone |  |  | now() |  |  |

### cost_card_item_lines

成本卡（2026-12-09 起建的）的原料行：用量与建单时的采购价、小计；只追加；卡的现价合计按原料现在的采购价重算

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cost_card_item_lines_id_seq'::regclass) |  |  |
| card_id | bigint |  |  |  | cost_cards |  |
| item_id | bigint |  |  |  | cost_items |  |
| qty_milli | bigint |  |  |  |  | 用量：克 / 毫升 / 件的千分之一 |
| price_cents | bigint |  |  |  |  | 建单时的采购价（分 / 采购单位） |
| line_cents | bigint |  |  |  |  | 建单时这一行的成本（分）= 用量 × 采购价 ÷ 每采购单位含量，四舍五入 |

### cost_card_lines

成本卡系统（2026-12-06）成本卡的原料行：用量（库存单位的千分之一）、损耗（万分比）、建单时的单价与金额；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cost_card_lines_id_seq'::regclass) |  |  |
| card_id | bigint |  |  |  | cost_cards |  |
| material_id | bigint |  |  |  | materials |  |
| material_name | text |  |  |  |  |  |
| unit | text |  |  |  |  |  |
| qty_milli | bigint |  |  |  |  |  |
| loss_bp | integer |  |  | 0 |  |  |
| unit_cost_e4 | bigint |  |  |  |  | 建单时的单价：每库存单位 1/10000 分（ERP 移动平均成本，没入库过的按参考价起算，CC1） |
| cost_known | boolean |  |  |  |  |  |
| line_cents | bigint |  |  |  |  | 这一行的成本（分）= 用量 ×（1 + 损耗）× 单价，四舍五入 |

### cost_card_quicks

快捷成本卡（2026-12-10）：建单时设的常用菜品 / 项目，按板块 + 部门 + 品名记一张卡，下次建单点它带出全部原料与用量；再设一次换成新卡，移除是标记

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cost_card_quicks_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| board | text |  |  |  |  |  |
| dept | text |  | 是 |  |  | 部门（照那张卡的 cost_cards.dept）；只管板块的人只看本部门的快捷成本卡 |
| name | text |  |  |  |  |  |
| card_id | bigint |  |  |  | cost_cards | 带出原料与用量的那张卡（cost_card_item_lines 只追加，卡删了、改了照旧能带） |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| removed_at | timestamp with time zone |  | 是 |  |  |  |
| removed_by | bigint |  | 是 |  | staff |  |
| remove_key | uuid |  | 是 |  |  |  |

### cost_card_sends

成本卡、出单表转交的记录（发到邮箱 / 转发到微信，收件人照填的记）；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cost_card_sends_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| card_id | bigint |  | 是 |  | cost_cards |  |
| issue_id | bigint |  | 是 |  | cost_card_issues |  |
| channel | text |  |  |  |  |  |
| recipient | text |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| sent_by | bigint |  |  |  | staff |  |
| sent_at | timestamp with time zone |  |  | now() |  |  |

### cost_cards

成本卡系统（2026-12-06）成本卡：业务部门从原料货架（ERP 物料）建的卡，可挂价目项目也可不挂；存建单时的成本快照；只能出单一次或作废一次

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cost_cards_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| card_no | text |  |  |  |  |  |
| board | text |  |  |  |  | 板块：dining 餐饮 / ent 娱乐 / kangmei 康美 / daily 每日用品（CC5） |
| name | text |  |  |  |  |  |
| item_id | bigint |  | 是 |  | service_items |  |
| source_recipe_id | bigint |  | 是 |  | item_recipes |  |
| made_by_staff_id | bigint |  | 是 |  | staff |  |
| made_by_name | text |  |  | ''::text |  |  |
| note | text |  |  | ''::text |  |  |
| business_date | date |  |  |  |  |  |
| base_total_cents | bigint |  |  |  |  | 建单时的成本合计（分）= Σ 各行金额；原料以后改价不改它（第二批另算现价） |
| cost_incomplete | boolean |  |  | false |  | 建单时有原料还没有成本（没入库过也没有参考价），合计偏低 |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| issue_id | bigint |  | 是 |  | cost_card_issues |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| void_reason | text |  | 是 |  |  |  |
| void_key | uuid |  | 是 |  |  |  |
| dept | text |  | 是 |  |  | 建卡人建卡时岗位所在的部门（org_departments.key，照当时记；修改接替的卡照原卡）；空 = 建卡人没有岗位。只管板块的人只看本部门的卡 |
| revises_id | bigint |  | 是 |  | cost_cards | 这张卡接替的原卡（历史记录里「修改」：原卡作废、原因记「修改」）；不是修改出来的为空 |
| revised_by | bigint |  | 是 |  | staff | 修改的人（建卡人照原卡记在 created_by） |
| revised_at | timestamp with time zone |  | 是 |  |  | 修改的时刻（建单时刻照原卡记在 created_at） |

### cost_item_prices

成本卡原料的换价流水（原价 → 现价），只追加；「价格浮动」的曲线与明细按它画

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cost_item_prices_id_seq'::regclass) |  |  |
| item_id | bigint |  |  |  | cost_items |  |
| from_cents | bigint |  |  |  |  | 改价前的采购价（分 / 采购单位） |
| to_cents | bigint |  |  |  |  | 改价后的采购价（分 / 采购单位） |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| changed_by | bigint |  |  |  | staff |  |
| changed_at | timestamp with time zone |  |  | now() |  |  |

### cost_items

成本卡系统（2026-12-09 按店主样稿重做）的原料：四个板块各一份，外联部新增、删除、改采购价；建好后只改采购价，删除是标记

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cost_items_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| board | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| unit | text |  |  |  |  |  |
| pack | text |  |  |  |  |  |
| size_milli | bigint |  |  |  |  | 每采购单位含量（克 / 毫升 / 件）的千分之一，如一斤 500 克记 500000 |
| pc_label | text |  |  | ''::text |  |  |
| price_cents | bigint |  |  |  |  | 现在的采购价（分 / 采购单位）；改价同时追加一条 cost_item_prices |
| price_changed_at | timestamp with time zone |  |  | now() |  | 最近一次改价的时刻（没改过的是新增的时刻） |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| deleted_at | timestamp with time zone |  | 是 |  |  |  |
| deleted_by | bigint |  | 是 |  | staff |  |
| delete_key | uuid |  | 是 |  |  |  |

### count_card_moves

v0.7.28 ④（主线）：次卡（设计见 docs/SCHEDULE_FINISH.md 第 5 节，N5 待确认）。 · count_card_types：卡种——能抵的价目项目、票种，几次、售价、有效期（天，空为长期）；改了只影响之后卖的卡； （建表：054_count_cards）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('count_card_moves_id_seq'::regclass) |  |  |
| card_id | bigint |  |  |  | count_cards |  |
| kind | text |  |  |  |  |  |
| delta | integer |  |  |  |  |  |
| amount | bigint |  |  | 0 |  | 售卡：售价；结账使用、反结账退回：抵的金额（按明细的价钱）；退卡：退的钱；期初、过期：0 |
| checkout_id | bigint |  | 是 |  | checkouts |  |
| refund_id | bigint |  | 是 |  | count_card_refunds |  |
| note | text |  |  | ''::text |  |  |
| staff_id | bigint |  |  |  | staff |  |
| at | timestamp with time zone |  |  |  |  |  |
| business_date | date |  |  |  |  |  |

### count_card_refunds

v0.7.28 ④（主线）：次卡（设计见 docs/SCHEDULE_FINISH.md 第 5 节，N5 待确认）。 · count_card_types：卡种——能抵的价目项目、票种，几次、售价、有效期（天，空为长期）；改了只影响之后卖的卡； （建表：054_count_cards）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('count_card_refunds_id_seq'::regclass) |  |  |
| refund_no | text |  |  |  |  |  |
| card_id | bigint |  |  |  | count_cards |  |
| uses | integer |  |  |  |  |  |
| amount | bigint |  |  |  |  |  |
| method | text |  |  |  |  |  |
| ref | text |  |  | ''::text |  |  |
| reason | text |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| shift_id | bigint |  | 是 |  | shifts |  |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |

### count_card_types

v0.7.28 ④（主线）：次卡（设计见 docs/SCHEDULE_FINISH.md 第 5 节，N5 待确认）。 · count_card_types：卡种——能抵的价目项目、票种，几次、售价、有效期（天，空为长期）；改了只影响之后卖的卡； （建表：054_count_cards）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('count_card_types_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| item_ids | bigint[] |  |  | '{}'::bigint[] |  |  |
| ticket_type_ids | bigint[] |  |  | '{}'::bigint[] |  |  |
| uses | integer |  |  |  |  |  |
| price | bigint |  |  |  |  |  |
| valid_days | integer |  | 是 |  |  |  |
| active | boolean |  |  | true |  |  |
| note | text |  |  | ''::text |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  | 是 |  |  |  |

### count_cards

v0.7.28 ④（主线）：次卡（设计见 docs/SCHEDULE_FINISH.md 第 5 节，N5 待确认）。 · count_card_types：卡种——能抵的价目项目、票种，几次、售价、有效期（天，空为长期）；改了只影响之后卖的卡； （建表：054_count_cards）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('count_cards_id_seq'::regclass) |  |  |
| card_no | text |  |  |  |  |  |
| member_id | bigint |  |  |  | members |  |
| type_id | bigint |  | 是 |  | count_card_types |  |
| name | text |  |  |  |  |  |
| item_ids | bigint[] |  |  | '{}'::bigint[] |  |  |
| ticket_type_ids | bigint[] |  |  | '{}'::bigint[] |  |  |
| total_uses | integer |  |  |  |  |  |
| remaining | integer |  |  |  |  |  |
| price | bigint |  |  |  |  |  |
| expires_on | date |  | 是 |  |  |  |
| source | text |  |  |  |  |  |
| status | text |  |  | 'active'::text |  |  |
| payment_method | text |  | 是 |  |  |  |
| payment_ref | text |  |  | ''::text |  |  |
| shift_id | bigint |  | 是 |  | shifts |  |
| business_date | date |  |  |  |  |  |
| sold_by | bigint |  |  |  | staff |  |
| sold_at | timestamp with time zone |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  |  |
| version | integer |  |  | 1 |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### coupon_campaign_members

圈到的会员（新建时按圈选条件定下来，之后按名单发；跳过的写原因） （建表：089_coupon_campaigns）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| campaign_id | bigint | PK |  |  | coupon_campaigns |  |
| member_id | bigint | PK |  |  | members |  |
| status | text |  |  | 'pending'::text |  |  |
| issue_id | bigint |  | 是 |  | coupon_issues |  |
| skip_reason | text |  | 是 |  |  |  |

### coupon_campaigns

8.0.4 会员体系整改（docs/MEMBERSHIP_V804.md）： · 第 9.1 节 买一赠一券：券模板加种类 bogo——买的项目 buy_item_id，赠的项目沿用 exchange_item_id； 可选的赠品出库设置（物料、每份出库数量、出哪个仓）； （建表：089_coupon_campaigns）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('coupon_campaigns_id_seq'::regclass) |  |  |
| campaign_no | text |  |  |  |  |  |
| template_id | bigint |  |  |  | coupon_templates |  |
| quantity | integer |  |  |  |  | 每人几张 |
| audience | jsonb |  |  |  |  | 圈选条件（发券当时的）：{"grades": [..], "tagIds": [..], "tagNames": [..]} |
| reason | text |  |  |  |  |  |
| notify_sms | boolean |  |  |  |  |  |
| notify_popup | boolean |  |  |  |  |  |
| remind_days | integer |  | 是 |  |  | 会员端弹窗：到期前几天再提醒一次 |
| status | text |  |  |  |  |  |
| targeted | integer |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| business_date | date |  |  |  |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |

### coupon_events

券的变动：用（结账）、退回（反结账）、作废，只追加；券的状态与这些记录一致（自检核对） （建表：037_refunds_coupons）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('coupon_events_id_seq'::regclass) |  |  |
| coupon_id | bigint |  |  |  | coupons |  |
| kind | text |  |  |  |  |  |
| checkout_id | bigint |  | 是 |  | checkouts |  |
| amount | bigint |  | 是 |  |  |  |
| reason | text |  |  | ''::text |  |  |
| staff_id | bigint |  |  |  | staff |  |
| at | timestamp with time zone |  |  |  |  |  |
| business_date | date |  |  |  |  |  |

### coupon_gift_outs

8.0.4 会员体系整改（docs/MEMBERSHIP_V804.md）： · 第 9.1 节 买一赠一券：券模板加种类 bogo——买的项目 buy_item_id，赠的项目沿用 exchange_item_id； 可选的赠品出库设置（物料、每份出库数量、出哪个仓）； （建表：089_coupon_campaigns）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('coupon_gift_outs_id_seq'::regclass) |  |  |
| coupon_id | bigint |  |  |  | coupons |  |
| checkout_id | bigint |  |  |  | checkouts |  |
| template_id | bigint |  |  |  | coupon_templates |  |
| item_id | bigint |  | 是 |  | service_items |  |
| material_id | bigint |  |  |  | materials |  |
| qty_milli | bigint |  |  |  |  |  |
| warehouse_id | bigint |  |  |  | warehouses |  |
| status | text |  |  | 'pending'::text |  | 待出库 → 已出库 / 出库失败（补完库存后重试）；反结账：待出库的取消，已出库的冲销（失败的记下来由仓库手工处理） |
| client_key | uuid |  |  | gen_random_uuid() |  | 开库存单用的操作编号（重试也用它，不会开出两张） |
| inv_doc_id | bigint |  | 是 |  | inv_docs |  |
| attempts | integer |  |  | 0 |  |  |
| last_error | text |  | 是 |  |  |  |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### coupon_issues

发券记录：一次发券一条（手动、无记名批次、自动规则），只追加 （建表：037_refunds_coupons）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('coupon_issues_id_seq'::regclass) |  |  |
| issue_no | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| template_id | bigint |  |  |  | coupon_templates |  |
| member_id | bigint |  | 是 |  | members |  |
| quantity | integer |  |  |  |  |  |
| rule_id | bigint |  | 是 |  | coupon_rules |  |
| recharge_id | bigint |  | 是 |  | recharges |  |
| level | smallint |  | 是 |  |  | 升级礼：达到的等级；生日礼：发券时的等级 |
| reason | text |  |  | ''::text |  |  |
| client_key | uuid |  | 是 |  |  | 手动、批次：页面的操作编号（重复提交返回原记录）；自动：去重键（规则 + 会员 + 年份 / 充值单） |
| dedupe_key | text |  | 是 |  |  |  |
| issued_by | bigint |  | 是 |  | staff | 自动发券记触发它的员工（建档、充值的经办人）；生日礼由定时任务发，为空 |
| issued_at | timestamp with time zone |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| campaign_id | bigint |  | 是 |  | coupon_campaigns |  |
| authorized_by | bigint |  | 是 |  | staff |  |
| gift_channel | text |  | 是 |  |  |  |

### coupon_rules

发券规则：开卡礼（不分等级）、升级礼（达到的等级）、生日礼（发券时的等级）、充值赠券（充值套餐）。 规则不能改，只能停用后另加；自动发券按「规则 + 会员 + 年份 / 充值单」去重 （建表：037_refunds_coupons）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('coupon_rules_id_seq'::regclass) |  |  |
| kind | text |  |  |  |  |  |
| level | smallint |  | 是 |  |  |  |
| plan_id | bigint |  | 是 |  | recharge_plans |  |
| template_id | bigint |  |  |  | coupon_templates |  |
| quantity | integer |  |  |  |  |  |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| deactivated_by | bigint |  | 是 |  | staff |  |
| deactivated_at | timestamp with time zone |  | 是 |  |  |  |
| client_key | uuid |  | 是 |  |  | 新建时页面的操作编号（没收到结果再提交返回原来那条：重复的规则会重复发券） |

### coupon_templates

② 券与会员权益 （建表：037_refunds_coupons）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('coupon_templates_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| kind | text |  |  |  |  | 代金券 / 折扣券 / 兑换券 |
| face_value | bigint |  | 是 |  |  |  |
| rate_percent | integer |  | 是 |  |  | 折扣券：按百分比，88 = 8.8 折 |
| max_off | bigint |  | 是 |  |  | 折扣券「最多减」、兑换券「最多抵」；空 = 不限 |
| threshold | bigint |  |  | 0 |  | 满多少可用（按适用的明细算）；0 = 不限 |
| scope | text |  |  | 'all'::text |  |  |
| scope_categories | text[] |  |  | '{}'::text[] |  |  |
| scope_items | bigint[] |  |  | '{}'::bigint[] |  |  |
| exchange_item_id | bigint |  | 是 |  | service_items |  |
| exchange_ticket_type_id | bigint |  | 是 |  | ticket_types |  |
| validity | text |  |  |  |  | 有效期按营业日：固定起止日期，或发券后 N 天（发券当天算第 1 天） |
| valid_from | date |  | 是 |  |  |  |
| valid_to | date |  | 是 |  |  |  |
| valid_days | integer |  | 是 |  |  |  |
| levels | smallint[] |  |  | '{}'::smallint[] |  | 限定发放等级（空 = 不限） |
| note | text |  |  | ''::text |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  | 是 |  |  | 新建时页面的操作编号（没收到结果再提交返回原来那个，不会多建一个） |
| buy_item_id | bigint |  | 是 |  | service_items |  |
| gift_material_id | bigint |  | 是 |  | materials |  |
| gift_qty_milli | bigint |  | 是 |  |  |  |
| gift_warehouse_id | bigint |  | 是 |  | warehouses |  |
| gift | boolean |  |  | false |  |  |
| gift_segment | text |  |  | ''::text |  |  |
| gift_content | text |  |  | ''::text |  |  |
| gift_rules | text |  |  | ''::text |  |  |
| weekdays | smallint[] |  |  | '{}'::smallint[] |  |  |
| time_from | integer |  | 是 |  |  |  |
| time_to | integer |  | 是 |  |  |  |
| store_ids | bigint[] |  |  | '{}'::bigint[] |  |  |
| designated_only | boolean |  |  | false |  |  |
| stackable | boolean |  |  | false |  | 2026-12-27 收银台优惠权限重构：是否可与收银台人工优惠（单项折/赠、门票折/赠、整单减免/打折）同单同享；false 不同享（默认），true 允许同单且严格不折上折 |
| scope_category_ids | bigint[] |  |  | '{}'::bigint[] |  | 按项目分类限定（scope = categories）时对应的唯一项目分类 ID 列表（item_room_groups.id，MC3）；改名后老券与新券均按 ID 核销 |

### coupons

券：12 位券码（去掉易混的 0、O、1、I）；有效期按营业日（发券时按模板算好）。 状态是变动记录的结果：可用 → 已用（结账）→ 可用（反结账退回）；可用 → 作废。过期不改数据，按日期算 （建表：037_refunds_coupons）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('coupons_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| issue_id | bigint |  |  |  | coupon_issues |  |
| template_id | bigint |  |  |  | coupon_templates |  |
| member_id | bigint |  | 是 |  | members |  |
| valid_from | date |  |  |  |  |  |
| valid_to | date |  |  |  |  |  |
| status | text |  |  | 'available'::text |  |  |
| checkout_id | bigint |  | 是 |  | checkouts | 用在哪张结账单（已用时） |
| created_at | timestamp with time zone |  |  |  |  |  |

### cs_review_cc_staff

差评登记或编辑时按涉及部门展开勾选抄送的员工（迁移 1157）：与涉及部门负责人共同享有该条差评的部门回复权限；未闭环前可随编辑调整，已闭环后锁死只读

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| review_id | bigint | PK |  |  | cs_reviews | 关联的差评编号 |
| dept_key | text | PK |  |  |  | 勾选该员工时对应的涉及部门键 |
| staff_id | bigint | PK |  |  | staff | 被勾选抄送并享有回复权限的员工编号 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### cs_review_departments

差评涉及的部门（多部门选择联动，迁移 968）：一条差评可勾选多个部门并联动抄送各部门 WCP 负责人；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| review_id | bigint | PK |  |  | cs_reviews | 关联的差评编号（未闭环时可随编辑调整，闭环后锁死只读） |
| dept_key | text | PK |  |  |  | 涉及的部门键（组织架构内置或自建部门） |
| dept_name | text |  |  |  |  | 登记时的部门名快照 |

### cs_review_events

差评的评查流水（时间线与详情的唯一来源）：登记、评查更新、转发、部门负责人回复整改；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cs_review_events_id_seq'::regclass) |  |  |
| review_id | bigint |  |  |  | cs_reviews |  |
| client_key | uuid |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| status | text |  | 是 |  |  | 登记、评查更新之后的状态；转发、回复为空 |
| note | text |  |  | ''::text |  | 评查结论 / 转发备注 / 回复的整改措施 |
| owner_name | text |  |  | ''::text |  |  |
| plan_date | date |  | 是 |  |  | 部门回复的预计完成日期（选填） |
| send_id | bigint |  | 是 |  | cs_review_sends |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| owner_staff_ids | bigint[] |  |  | '{}'::bigint[] |  | 这一步评查多选的责任人员工编号列表（迁移 968，默认空数组） |
| request_hash | text |  | 是 |  |  | 原写请求归一化后的 SHA-256 摘要（迁移 1157）：用于 submit/edit 结果待确认重放时按不可变操作快照校验幂等，不受后续编辑或人员变更影响 |

### cs_review_recipients

一次发送的收件人（to）与强制抄送的部门负责人（cc，按差评所在部门带出、不能取消）；只能记一次「看过」（KF10）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cs_review_recipients_id_seq'::regclass) |  |  |
| send_id | bigint |  |  |  | cs_review_sends |  |
| role | text |  |  |  |  |  |
| staff_id | bigint |  | 是 |  | staff |  |
| dept_key | text |  | 是 |  |  | 抄送的是哪个部门的负责人 |
| name | text |  |  |  |  | 发送那一刻的姓名（快照）；部门没有负责人时写「没有负责人」 |
| read_at | timestamp with time zone |  | 是 |  |  | 这位员工在「差评公示」里打开过这次发送涉及的差评 |

### cs_review_send_items

一次发送涉及哪几条差评；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| send_id | bigint | PK |  |  | cs_review_sends |  |
| review_id | bigint | PK |  |  | cs_reviews |  |

### cs_review_sends

差评的一次发送：登记（submit）、转发（forward）、评查更新与批量闭环（review）；每次都强制抄送涉及部门的负责人（KF8）；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cs_review_sends_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| client_key | uuid |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| note | text |  |  | ''::text |  | 转发备注（登记、评查更新为空） |
| due_at | timestamp with time zone |  | 是 |  |  | 转发时选的反馈时限：到点还没回复的标红（KF9）；不限为空 |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### cs_reviews

大客户部登记的各部门差评（KF1–KF24 + 2026-12-26 三步闭环）：未闭环可由管理端修改登记与审核内容并一步闭环；已闭环后仅允许管理端修改对客回复与责任人，不删

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cs_reviews_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| client_key | uuid |  |  |  |  |  |
| occurred_on | date |  |  |  |  | 差评发生的日期（顾客反馈的那一天，不是登记时间） |
| dept_key | text |  |  |  |  | 关于哪个部门：组织架构的部门键（内置的或 x + 9 个小写字母的自建部门） |
| dept_name | text |  |  |  |  | 登记时的部门名（快照：部门以后改名不影响旧差评） |
| content | text |  |  |  |  |  |
| summary | text |  |  | ''::text |  | 客服部的总结：原因、影响与初步改进方向 |
| status | text |  |  | 'pending'::text |  | pending 待评查 → checking 已核实 → rectifying 整改中 / closed 已闭环；rectifying → closed；closed 是终态 |
| note | text |  |  | ''::text |  | 对客回复（兼容旧评查结论，非待部门回复/待评查必填；已闭环后大客户部可修改） |
| owner_name | text |  |  | ''::text |  | 责任人展示名（多选员工按顿号拼接或手填，最多 200 字） |
| version | integer |  |  | 1 |  | 每次评查更新加 1：页面带着看到的版本改，别人先改过就拒绝 |
| synthetic | boolean |  |  | false |  | 演示数据（seed-cs-reviews-demo 写的） |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| owner_staff_ids | bigint[] |  |  | '{}'::bigint[] |  | 实时评查多选的责任人员工编号列表（迁移 968，默认空数组） |

### cup_label_prints

水吧下单自动出杯贴（678）：杯贴的每一次打印（first 第一次 / manual 人点的补打），只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cup_label_prints_id_seq'::regclass) |  |  |
| ticket_id | bigint |  |  |  | cup_label_tickets |  |
| job_id | bigint |  |  |  | device_jobs |  |
| reason | text |  |  |  |  |  |
| created_by | bigint |  | 是 |  | staff | 人点的补打记是谁；系统自己排的第一次为空 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### cup_label_settings

水吧下单自动出杯贴（678）：这家店的杯贴打到哪台标签机（device_id 为空 = 不自动出）；改了只影响之后登记、还没交给打印机的杯贴。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | stores |  |
| device_id | bigint |  | 是 |  | devices |  |
| version | integer |  |  | 0 |  | 每存一次加 1：存的时候带页面看到的版本，对不上的拒绝（别人先存了，或之前没收到结果的那次后到） |
| op_key | uuid |  | 是 |  |  | 最近一次保存的操作编号：同一编号原样重提按存好了算，内容不同拒绝 |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### cup_label_station_printers

水吧下单自动出杯贴按档口分机（1201）：门店为各个水吧/果吧档口单独绑定的标签打印机；未单独绑定的档口走 cup_label_settings.device_id 默认机。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | stores |  |
| station_id | bigint | PK |  |  | kitchen_stations | 水吧或果吧出品档口（kitchen_stations.id） |
| device_id | bigint |  |  |  | devices | 该档口对应的标签打印机（devices.id，kind = label_printer） |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### cup_label_tickets

水吧下单自动出杯贴（678、1201）：要打的杯贴任务；未分档口或走默认机的 station_id 为空（整单一张），按档口单独配标签机的按档口各拆一张。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('cup_label_tickets_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| order_no | text |  |  |  |  | 出品单号（kitchen_items.order_no） |
| kitchen_item_ids | bigint[] |  |  |  |  | 登记时这一单里水吧的饮品（出品单 id，加料不算）：打的时候按这几行现读，退了的不打 |
| business_date | date |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  |  |  |  |
| dismissed_by | bigint |  | 是 |  | staff |  |
| dismissed_at | timestamp with time zone |  | 是 |  |  | 有人点了「不用打了」（已经手写或用 F7 打过了），只能记一次 |
| dismissed_key | uuid |  | 是 |  |  | 「不用打了」的操作编号：同一个编号原样重提照样成功，用在别的杯贴拒绝 |
| station_id | bigint |  | 是 |  | kitchen_stations | 按档口单独配了杯贴标签机时记对应档口（kitchen_stations.id）；空表示走门店默认杯贴标签机（cup_label_settings.device_id） |

### current_locations

当前位置：每人一行（当前所在空间）；离店、下牌后清空位置，行留着作为这个人的写入锁 （建表：035_locations）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('current_locations_id_seq'::regclass) |  |  |
| visit_id | bigint |  | 是 |  |  |  |
| technician_id | bigint |  | 是 |  |  |  |
| state | text |  |  | 'none'::text |  | 还没有事件 / 在某处 / 离开了某处（位置不明）/ 离店 |
| floor_id | bigint |  | 是 |  |  |  |
| zone_id | bigint |  | 是 |  |  |  |
| space_id | bigint |  | 是 |  |  |  |
| since | timestamp with time zone |  | 是 |  |  | 进入这里的时刻与当前轨迹段 |
| track_id | bigint |  | 是 |  | location_tracks |  |
| last_at | timestamp with time zone |  | 是 |  |  | 最近一条生效事件 |
| last_event_id | bigint |  | 是 |  | location_events |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### custom_field_defs

8.0.21 自定义字段（docs/FINANCE_V8021.md 第 1 节，CW-J / CW10 / CW12）：会员、供应商、物料、合同四类，每类启用的最多 10 个。 · custom_field_defs：定义。编号 key（f1…f99，按建的先后取）建了就不改；名称在启用的里面不重名； （建表：141_custom_fields）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| entity | text |  |  |  |  |  |
| key | text |  |  |  |  |  |
| label | text |  |  |  |  |  |
| type | text |  |  |  |  |  |
| options | jsonb |  |  | '[]'::jsonb |  | 选项类的可选值（其余为空数组） |
| in_list | boolean |  |  | false |  | 列表里显示这一列 |
| active | boolean |  |  | true |  |  |
| sort | integer |  |  | 0 |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### custom_field_values

8.0.21 自定义字段（docs/FINANCE_V8021.md 第 1 节，CW-J / CW10 / CW12）：会员、供应商、物料、合同四类，每类启用的最多 10 个。 · custom_field_defs：定义。编号 key（f1…f99，按建的先后取）建了就不改；名称在启用的里面不重名； （建表：141_custom_fields）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| field_id | bigint | PK |  |  | custom_field_defs |  |
| entity_id | bigint | PK |  |  |  | 会员、供应商、物料、合同的编号（不用外键：四类分在四张表；对象停用、作废也留着值） |
| value | text |  |  |  |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### customer_binding_events

客户部仅扩展服务、维护、归属试算与目标；不改原生财务数据。 （建表：162_customer_workbench）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('customer_binding_events_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| from_staff_id | bigint |  | 是 |  | staff |  |
| to_staff_id | bigint |  |  |  | staff |  |
| request_id | bigint |  |  |  | customer_binding_requests |  |
| version | integer |  |  |  |  |  |
| effective_at | timestamp with time zone |  |  | clock_timestamp() |  |  |
| approved_by | bigint |  |  |  | staff |  |

### customer_binding_requests

客户部仅扩展服务、维护、归属试算与目标；不改原生财务数据。 （建表：162_customer_workbench）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('customer_binding_requests_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| from_staff_id | bigint |  | 是 |  | staff |  |
| to_staff_id | bigint |  |  |  | staff |  |
| expected_version | integer |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| status | text |  |  | 'pending'::text |  |  |
| version | integer |  |  | 1 |  |  |
| requested_by | bigint |  |  |  | staff |  |
| requested_at | timestamp with time zone |  |  | clock_timestamp() |  |  |
| reviewed_by | bigint |  | 是 |  | staff |  |
| reviewed_at | timestamp with time zone |  | 是 |  |  |  |
| review_reason | text |  |  | ''::text |  |  |

### customer_bindings

客户部仅扩展服务、维护、归属试算与目标；不改原生财务数据。 （建表：162_customer_workbench）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| member_id | bigint | PK |  |  | members |  |
| maintainer_staff_id | bigint |  | 是 |  | staff |  |
| version | integer |  |  | 0 |  |  |
| updated_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### customer_credit_events

客户部仅扩展服务、维护、归属试算与目标；不改原生财务数据。 （建表：162_customer_workbench）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('customer_credit_events_id_seq'::regclass) |  |  |
| credit_id | bigint |  |  |  | customer_recharge_credits |  |
| version | integer |  |  |  |  |  |
| action | text |  |  |  |  |  |
| snapshot | jsonb |  |  |  |  |  |
| actor_id | bigint |  |  |  | staff |  |
| reason | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### customer_month_targets

客户部仅扩展服务、维护、归属试算与目标；不改原生财务数据。 （建表：162_customer_workbench）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('customer_month_targets_id_seq'::regclass) |  |  |
| month | date |  |  |  |  |  |
| staff_id | bigint |  | 是 |  | staff |  |
| group_name | text |  |  | ''::text |  |  |
| target_cents | bigint |  |  |  |  | 单位：分 |
| version | integer |  |  | 1 |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### customer_recharge_credits

客户部仅扩展服务、维护、归属试算与目标；不改原生财务数据。 （建表：162_customer_workbench）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('customer_recharge_credits_id_seq'::regclass) |  |  |
| recharge_id | bigint |  |  |  | recharges |  |
| member_id | bigint |  |  |  | members |  |
| occurred_at | timestamp with time zone |  |  |  |  |  |
| seller_staff_id | bigint |  | 是 |  | staff |  |
| first_kind | text |  |  |  |  |  |
| owner_department | text |  |  |  |  |  |
| status | text |  |  | 'pending'::text |  |  |
| version | integer |  |  | 1 |  |  |
| reason | text |  |  |  |  |  |
| maintainer_at_event | bigint |  | 是 |  | staff |  |
| claimed_by | bigint |  |  |  | staff |  |
| claimed_at | timestamp with time zone |  |  | clock_timestamp() |  |  |
| reviewed_by | bigint |  | 是 |  | staff |  |
| reviewed_at | timestamp with time zone |  | 是 |  |  |  |
| review_reason | text |  |  | ''::text |  |  |
| canonical_member_id | bigint |  |  |  | members |  |

### customer_service_notes

客户部仅扩展服务、维护、归属试算与目标；不改原生财务数据。 （建表：162_customer_workbench）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('customer_service_notes_id_seq'::regclass) |  |  |
| member_id | bigint |  | 是 |  | members |  |
| visit_id | bigint |  | 是 |  | visits |  |
| staff_id | bigint |  |  |  | staff |  |
| kind | text |  |  |  |  |  |
| occurred_at | timestamp with time zone |  |  |  |  |  |
| outcome | text |  |  |  |  |  |
| content | text |  |  |  |  |  |
| feedback | text |  |  | ''::text |  |  |
| next_contact_on | date |  | 是 |  |  |  |
| maintainer_at_event | bigint |  | 是 |  | staff |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### customer_target_versions

客户部仅扩展服务、维护、归属试算与目标；不改原生财务数据。 （建表：162_customer_workbench）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('customer_target_versions_id_seq'::regclass) |  |  |
| target_id | bigint |  |  |  | customer_month_targets |  |
| version | integer |  |  |  |  |  |
| snapshot | jsonb |  |  |  |  |  |
| actor_id | bigint |  |  |  | staff |  |
| reason | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### daily_settlements

日结确认 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| business_date | date | PK |  |  |  |  |
| closed_by | bigint |  |  |  | staff |  |
| closed_at | timestamp with time zone |  |  | now() |  |  |
| note | text |  |  | ''::text |  |  |
| snapshot | jsonb |  |  |  |  |  |
| revision | integer |  |  | 1 |  |  |
| store_id | bigint | PK |  | yuzu_store() | stores |  |

### departments

档案：部门、供应商、物料 （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('departments_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| active | boolean |  |  | true |  |  |
| sort_order | integer |  |  | 0 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| head_id | bigint |  | 是 |  | staff |  |
| org_key | text |  | 是 |  | org_departments | 对应组织架构里的哪个部门（org_departments.key）：名称、顺序跟着它；为空的是不在组织架构里的（系统自带的旧部门、员工食堂这类单独的小仓） |

### dept_inbound_lines

部门入库登记的明细：数量（千分之一）、自己买的金额（分）、库管签字时的实收

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('dept_inbound_lines_id_seq'::regclass) |  |  |
| inbound_id | bigint |  |  |  | dept_inbounds |  |
| line_no | integer |  |  |  |  |  |
| material_id | bigint |  | 是 |  | materials |  |
| po_line_id | bigint |  | 是 |  | purchase_order_lines |  |
| item_name | text |  |  | ''::text |  | 系统里搜不到时部门写的名称；补上物料以后留着，看得到当时写的是什么 |
| item_unit | text |  |  | ''::text |  |  |
| qty_milli | bigint |  |  |  |  |  |
| amount_cents | bigint |  | 是 |  |  |  |
| received_milli | bigint |  | 是 |  |  |  |
| linked_by | bigint |  | 是 |  | staff |  |
| linked_at | timestamp with time zone |  | 是 |  |  |  |

### dept_inbound_photos

部门入库登记的照片：东西、送货单、小票。签字后挂到收货单的附件上

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| inbound_id | bigint | PK |  |  | dept_inbounds |  |
| image_id | bigint | PK |  |  | erp_images |  |
| sort_no | integer |  |  |  |  |  |

### dept_inbounds

部门入库登记：供应商直接送到部门的、部门自己买的，库管签字后才开收货单进部门小仓

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('dept_inbounds_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| inbound_no | text |  |  |  |  |  |
| kind | text |  |  |  |  | direct 供应商直接送到部门；self 部门自己买的（不产生应付，钱走报销） |
| department_id | bigint |  |  |  | departments |  |
| warehouse_id | bigint |  |  |  | warehouses |  |
| supplier_id | bigint |  | 是 |  | suppliers |  |
| purchase_order_id | bigint |  | 是 |  | purchase_orders |  |
| shop | text |  |  | ''::text |  |  |
| got_on | date |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'submitted'::text |  | submitted 等库管签字；received 已入部门小仓；rejected 库管退回；cancelled 部门撤回 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| handled_by | bigint |  | 是 |  | staff |  |
| handled_at | timestamp with time zone |  | 是 |  |  |  |
| handle_note | text |  |  | ''::text |  |  |

### dept_minimum_runs

部门最低数量每天算一次：一个小仓一天一行（门店日期），先占住再算，出错的当天重试

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| run_date | date | PK |  |  |  |  |
| warehouse_id | bigint | PK |  |  | warehouses |  |
| status | text |  |  | 'running'::text |  |  |
| notified | integer |  |  | 0 |  |  |
| request_id | bigint |  | 是 |  | purchase_requests | 自动开的申购单；只提醒、没有要补的为空 |
| error | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |

### dept_minimums

部门最低数量（docs/DEPT_ASSETS.md 第 7.2 节）：部门小仓现有的加在路上的低于 low 就补到 fill；不要了整行删掉，改动记审计

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| warehouse_id | bigint | PK |  |  | warehouses |  |
| material_id | bigint | PK |  |  | materials |  |
| low_milli | bigint |  |  |  |  | 低于多少（库存单位的千分之一） |
| fill_milli | bigint |  |  |  |  | 补到多少（库存单位的千分之一），要比 low 多 |
| mode | text |  |  | 'notify'::text |  | notify 只提醒；auto 自动开申购单（照样留货、超量照样要总经办批） |
| version | integer |  |  | 1 |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### dept_return_lines

部门退库申请的明细：申请数量与库管实收数量

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('dept_return_lines_id_seq'::regclass) |  |  |
| return_id | bigint |  |  |  | dept_returns |  |
| line_no | integer |  |  |  |  |  |
| material_id | bigint |  |  |  | materials |  |
| qty_milli | bigint |  |  |  |  | 部门申请退的数量（库存单位，千分之一） |
| received_milli | bigint |  | 是 |  |  | 库管实收的数量（库存单位，千分之一）；没处理时为空，没收到的记 0 |
| note | text |  |  | ''::text |  |  |

### dept_returns

部门退库申请：部门提、库管收到实物填实收后开领料退回单（部门小仓出、总仓进）；没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('dept_returns_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| return_no | text |  |  |  |  | 编号：TK + 日期 + 序号 |
| department_id | bigint |  |  |  | departments |  |
| warehouse_id | bigint |  |  |  | warehouses |  |
| issue_doc_id | bigint |  | 是 |  | inv_docs | 从哪张领料单上点的退库（只作说明，不按那张单核对数量）；从结存里直接退的为空 |
| reason | text |  |  |  |  |  |
| status | text |  |  | 'submitted'::text |  | submitted 待库管收货 / received 库管已收 / rejected 库管退回申请 / cancelled 部门撤回 |
| next_step | text |  | 是 |  |  | 库管收下以后：keep 留在总仓 / supplier 准备退供应商（退供应商仍按原收货单另开） |
| handle_note | text |  |  | ''::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| handled_by | bigint |  | 是 |  | staff |  |
| handled_at | timestamp with time zone |  | 是 |  |  |  |

### design_asset_versions

Design 素材库（店主 2026-11-24，docs/BOARDS.md 第 4、9 节）：字体、图片、视频按用途设「当前使用」的一份，一键切换、可切回。 · design_assets：一份素材（种类、名字、标签、说明——字体写授权说明）；归档以后不再出现在选择里，被用途用着的不能归档。 （建表：265_design_assets）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('design_asset_versions_id_seq'::regclass) |  |  |
| asset_id | bigint |  |  |  | design_assets |  |
| version_no | integer |  |  |  |  |  |
| sha256 | text |  |  |  |  |  |
| mime | text |  |  |  |  |  |
| size_bytes | integer |  |  |  |  |  |
| data | bytea |  | 是 |  |  | QM14 S6：素材原文件字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本） |
| width | integer |  | 是 |  |  |  |
| height | integer |  | 是 |  |  |  |
| font_family | text |  | 是 |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| storage | text |  |  | 'db'::text |  | QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 design），开关关着也按此列兼容读 |
| object_id | bigint |  | 是 |  | blob_objects | QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空） |

### design_assets

Design 素材库（店主 2026-11-24，docs/BOARDS.md 第 4、9 节）：字体、图片、视频按用途设「当前使用」的一份，一键切换、可切回。 · design_assets：一份素材（种类、名字、标签、说明——字体写授权说明）；归档以后不再出现在选择里，被用途用着的不能归档。 （建表：265_design_assets）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('design_assets_id_seq'::regclass) |  |  |
| kind | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| tags | text[] |  |  | '{}'::text[] |  |  |
| note | text |  |  | ''::text |  |  |
| archived_at | timestamp with time zone |  | 是 |  |  |  |
| archived_by | bigint |  | 是 |  | staff |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### design_assign_fences

切换的「确认作废」（Codex 审查）：结果不确定的一笔，查回没有、员工确认不要了，就登记这个操作编号； 之后原请求晚到也不会换（切换在同一把用途锁里先查这张表）。只追加 （建表：265_design_assets）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| op_key | uuid | PK |  |  |  |  |
| slot | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### design_slot_assignments

Design 素材库（店主 2026-11-24，docs/BOARDS.md 第 4、9 节）：字体、图片、视频按用途设「当前使用」的一份，一键切换、可切回。 · design_assets：一份素材（种类、名字、标签、说明——字体写授权说明）；归档以后不再出现在选择里，被用途用着的不能归档。 （建表：265_design_assets）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('design_slot_assignments_id_seq'::regclass) |  |  |
| slot | text |  |  |  |  |  |
| version_id | bigint |  | 是 |  | design_asset_versions |  |
| op_key | uuid |  |  |  |  |  |
| reason | text |  |  | ''::text |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### desk_conflict_daily

防并发冲突统计（1089）：按店按天累加的次数，看提前拦下多少、到提交才被退回多少。只有次数，可以清空

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | stores |  |
| day | date | PK |  |  |  | 发生在哪天（门店时区的自然日） |
| place | text | PK |  |  |  | 哪一类地方：pay 收款、bill 账单、repeat 重复点同样的、guest 同一位客人、room 房间、tag 发手牌、table 桌台台位、tech 技师、booking 预约、wait 排队等房、complaint 客诉、member 会员充值 |
| outcome | text | PK |  |  |  | 结果：asked 动手前问了一句、taken 选了我来接手、dodged 自动排房或自动分牌换开了、late 到提交才被退回 |
| n | integer |  |  |  |  | 次数 |

### device_events

038 硬件连接（v0.7.21，飞书需求 RQ-001，docs/HARDWARE.md）： ① 设备登记：打印机、标签机、读卡器、扫码、终端、打印服务器，每台一行（编号、型号、区域、接法、IP 与端口、挂在哪台终端或打印服务器下） ② 打印任务：测试页、测试标签（按台排队； （建表：038_devices）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('device_events_id_seq'::regclass) |  |  |
| device_id | bigint |  | 是 |  | devices |  |
| type | text |  |  |  |  |  |
| data | jsonb |  |  | '{}'::jsonb |  |  |
| event_key | uuid |  | 是 |  |  | 终端上报的读卡、扫码事件带编号，重发不会记两次 |
| staff_id | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### device_jobs

038 硬件连接（v0.7.21，飞书需求 RQ-001，docs/HARDWARE.md）： ① 设备登记：打印机、标签机、读卡器、扫码、终端、打印服务器，每台一行（编号、型号、区域、接法、IP 与端口、挂在哪台终端或打印服务器下） ② 打印任务：测试页、测试标签（按台排队； （建表：038_devices）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('device_jobs_id_seq'::regclass) |  |  |
| device_id | bigint |  |  |  | devices |  |
| kind | text |  |  |  |  |  |
| status | text |  |  | 'queued'::text |  |  |
| attempts | integer |  |  | 0 |  |  |
| error_code | text |  | 是 |  |  |  |
| error_message | text |  | 是 |  |  |  |
| client_key | uuid |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| started_at | timestamp with time zone |  | 是 |  |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |
| doc_ref | text |  | 是 |  |  |  |
| doc_label | text |  | 是 |  |  |  |
| payload | bytea |  | 是 |  |  |  |
| first_waited_at | timestamp with time zone |  | 是 |  |  |  |
| wait_code | text |  | 是 |  |  |  |
| canceled_by | bigint |  | 是 |  | staff |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### devices

038 硬件连接（v0.7.21，飞书需求 RQ-001，docs/HARDWARE.md）： ① 设备登记：打印机、标签机、读卡器、扫码、终端、打印服务器，每台一行（编号、型号、区域、接法、IP 与端口、挂在哪台终端或打印服务器下） ② 打印任务：测试页、测试标签（按台排队； （建表：038_devices）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('devices_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| brand | text |  |  | ''::text |  |  |
| model | text |  |  | ''::text |  |  |
| area | text |  |  |  |  |  |
| connection | text |  |  |  |  |  |
| host | text |  | 是 |  |  | 网口直连、经打印服务器：IP（或主机名）与端口；现场填，没填时状态「还没配好」 |
| port | integer |  | 是 |  |  |  |
| host_device_id | bigint |  | 是 |  | devices | 挂在哪台终端（读卡、扫码）或打印服务器（USB 打印机）下；桥里这台设备的键（同一台终端下唯一） |
| bridge_key | text |  | 是 |  |  |  |
| options | jsonb |  |  | '{}'::jsonb |  | 纸宽、标签语言与尺寸、网卡 MAC（mac，AA-BB-CC-DD-EE-FF）、登记资料（registry）、删除标记（archived） |
| enabled | boolean |  |  | true |  |  |
| status | text |  |  | 'unknown'::text |  | 状态：心跳（网口）与终端上报（桥）维护；原因码见 src/shared/devices.ts |
| status_code | text |  | 是 |  |  |  |
| last_seen_at | timestamp with time zone |  | 是 |  |  |  |
| status_changed_at | timestamp with time zone |  | 是 |  |  |  |
| catalog_key | text |  | 是 |  |  | 采购清单的哪一行（按清单导入的） |
| note | text |  |  | ''::text |  |  |
| client_key | uuid |  | 是 |  |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### dining_room_types

8.2.4 包房房型（小房、中房、大房……，可加）：按房型收低消（另有中消档）或只收房费；桌台挂房型后低消取房型的（桌台自己设了低消的优先）。金额单位：分

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('dining_room_types_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| name | text |  |  |  |  | 房型名称（同一家店不重名） |
| charge_mode | text |  |  | 'min_spend'::text |  | min_spend 按低消收（不够的结账时补足或返台）/ room_fee 只收房费（不设低消，结账时记一行房费） |
| min_spend | bigint |  |  | 0 |  | 低消（分，0 为不设） |
| mid_spend | bigint |  |  | 0 |  | 中消（分，0 为不设）：开台时刻落在中消时段、或人数不超过中消人数的，低消按中消算 |
| mid_start_minute | integer |  | 是 |  |  | 中消时段开始（一天里的第几分钟，含）；空为不按时段 |
| mid_end_minute | integer |  | 是 |  |  | 中消时段结束（一天里的第几分钟，不含；比开始早的是跨零点） |
| mid_max_guests | integer |  | 是 |  |  | 人数不超过这个数用中消；空为不按人数 |
| room_fee | bigint |  |  | 0 |  | 房费（分）：只收房费的房型结账时记一行「房费」 |
| sort_order | integer |  |  | 0 |  | 排序 |
| active | boolean |  |  | true |  | 启用；不用了停用，不删（挂着的桌台照旧按它算） |
| created_by | bigint |  |  |  | staff | 新建的员工 |
| created_at | timestamp with time zone |  |  | now() |  | 新建时间 |
| updated_at | timestamp with time zone |  |  | now() |  | 最近修改时间 |

### dining_tables

桌台 （建表：023_dining_tables）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('dining_tables_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| area | text |  |  | ''::text |  |  |
| seats | integer |  |  | 4 |  |  |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| state | text |  |  | 'available'::text |  |  |
| maintenance_reason | text |  | 是 |  |  |  |
| maintenance_until | timestamp with time zone |  | 是 |  |  |  |
| state_since | timestamp with time zone |  | 是 |  |  |  |
| min_spend | bigint |  |  | 0 |  |  |
| service_fee_bp | integer |  | 是 |  |  | 服务费比例（万分之几，最多 30%）；空为跟门店默认（餐饮规则 serviceFeeBp，8.2.4），0 为这张桌不收 |
| room_type_id | bigint |  | 是 |  | dining_room_types | 8.2.4：包房的房型（空为不是包房）；低消、中消、房费按房型算，桌台自己设了低消的优先 |
| deleted_at | timestamp with time zone |  | 是 |  |  | 从后台删除的时刻（店主 2026-12-13，导入《桌台列表》以新表为准）：删了的一定停用，「餐饮 → 桌台」不列；历史单据照旧。改回在用时触发器清掉（导入或新建同一个桌号时恢复） |
| deleted_by | bigint |  | 是 |  | staff | 谁删的（与 deleted_at 同有同无） |

### dining_zones

菜单配置第 2 批：桌台分区（名称、排序、停用、自助开关）；桌台的 area 存分区名，改名时一起改；开了自助的分区开台就是自助桌；不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('dining_zones_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  |  |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  | 停用的分区里的桌不能开台、不能换台过去（已经开着的照旧到结束） |
| buffet | boolean |  |  | false |  | 自助餐开关（MC10）：开着的分区开台就是自助桌（开台时定、之后不变） |
| updated_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### dish_addons

② 加料 （建表：189_dishes）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| item_id | bigint | PK |  |  | service_items |  |
| addon_item_id | bigint | PK |  |  | service_items | 加的料：另外一个价目项目（自己的价格、沽清、出品档口） |
| sort_no | integer |  |  | 0 |  |  |

### dish_combo_items

③ 套餐 一道菜有「含哪几样」就是套餐；价格是套餐这个价目项目自己的价格，子项不另算钱 （建表：189_dishes）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| combo_item_id | bigint | PK |  |  | service_items |  |
| item_id | bigint | PK |  |  | service_items |  |
| quantity | integer |  |  |  |  | 每份套餐含几份 |
| sort_no | integer |  |  | 0 |  |  |
| swappable | boolean |  |  | false |  | ① 可换菜 |

### dish_combo_swaps

保存套餐内容时整批换（删套餐子项时跟着删） （建表：197_combo_parts_v8117）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| combo_item_id | bigint | PK |  |  | dish_combo_items |  |
| item_id | bigint | PK |  |  | dish_combo_items |  |
| to_item_id | bigint | PK |  |  | service_items | 换成的那一样（另外的菜品） |
| price_diff | bigint |  |  | 0 |  | 每份套餐补多少差价（分；0 = 同价，最多 ¥999） |
| sort_no | integer |  |  | 0 |  |  |

### dish_limits

S5 餐饮第一步（ROADMAP 第 10 节）：出品档口、菜品的出品档口、估清、厨房出品单（KDS）。 · 出品档口（kitchen_stations）：热菜、凉菜、主食、水吧……菜品挂在哪个档口，下单后就到哪个档口的厨房屏； （建表：022_dining）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| item_id | bigint | PK |  |  | service_items |  |
| business_date | date |  |  |  |  |  |
| remaining | integer |  |  |  |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  |  |  | staff |  |

### dish_method_groups

① 做法分组、加价、必选 保存一道菜时与做法一起整批换（先删做法、再删分组，再按新的写） （建表：196_dishes_v8117）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| item_id | bigint | PK |  |  | service_items |  |
| name | text | PK |  |  |  | 辣度、冰量、甜度……最多 6 个字，前后不带空格 |
| required | boolean |  |  | false |  | 必选：点单时这一组不选一个不能下单 |
| sort_no | integer |  |  | 0 |  |  |

### dish_methods

① 做法 保存一道菜时整批换（先删后建） （建表：189_dishes）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| item_id | bigint | PK |  |  | dish_method_groups, service_items |  |
| name | text | PK |  |  |  | 少冰、去冰、微辣、免葱……最多 8 个字，前后不带空格 |
| sort_no | integer |  |  | 0 |  |  |
| group_name | text |  | 是 |  | dish_method_groups |  |
| price | bigint |  |  | 0 |  |  |

### dish_ops

⑥ 菜品管理的操作编号（只追加） 新增、编辑、上下架、改价、导入各带一个操作编号：同一个编号、同样的内容重提返回第一次的结果（result），内容不同拒绝。 菜品维护不是收款，不进门店的「结果待确认」（没有「确认作废」），所以不占 idempotency_keys / op_fences 的类型 （建表：189_dishes）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| client_key | uuid | PK |  |  |  |  |
| op_type | text |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| item_id | bigint |  | 是 |  | service_items | 哪道菜（导入是整批，为空） |
| result | jsonb |  |  | '{}'::jsonb |  | 第一次的结果（导入：新建、修改、没变各几道） |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### dish_price_changes

⑤ 改价记录（只追加） 以前的订单照下单时的价：明细上本来就留着当时的单价（bill_lines.unit_price），改价不碰明细 （建表：189_dishes）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('dish_price_changes_id_seq'::regclass) |  |  |
| item_id | bigint |  |  |  | service_items |  |
| item_name | text |  |  |  |  | 当时的菜名（以后改了名，记录里还是当时的） |
| tier | text |  |  |  |  | 规格 = 价目里的档 |
| old_price | bigint |  | 是 |  |  | 改前、改后（分）。改前为空 = 原来没有这一档（新建菜品的定价也记一条）；改后为空 = 去掉了这一档 |
| new_price | bigint |  | 是 |  |  |  |
| reason | text |  |  |  |  |  |
| source | text |  |  |  |  | 从哪里改的：菜品管理、菜品导入、后台价目（单个项目）、后台价目表导入 |
| staff_id | bigint |  | 是 |  | staff | 命令行导入价目表时没有经办人 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  | 是 |  | stores |  |
| base_price | bigint |  | 是 |  |  |  |

### dish_print_stations

菜品的同时出单档口（店主 2026-12-14，TS1–TS9）：主档口以外，下单时这几个档口也出单（只出纸，不进厨房屏）；全公司一套，每道菜最多 3 个。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| item_id | bigint | PK |  |  | service_items |  |
| station_id | bigint | PK |  |  | kitchen_stations |  |
| task | text |  |  | ''::text |  | 这个档口做什么（「饼」「酱料」），印在厨房单这道菜的名字后面；空为不写 |
| sort_no | integer |  |  | 0 |  | 菜品编辑里的先后（从 0 起） |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### dish_sheet_uploads

菜品 SKU 表每次上传（或退回上一份）留一份（店主 2026-12-14，SM7、docs/DISH_SKU_MATRIX.md 第 3 节）：上传前后的整张表（每行 SKU 编码、菜名、分类、出餐时间、出餐位置、档口、售价；售价单位分），退回时照上传前那一张重新生效

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('dish_sheet_uploads_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| kind | text |  |  | 'upload'::text |  | upload 上传菜品表 / rollback 退回上一份（退回也留一份，能看到谁退的） |
| file_name | text |  |  | ''::text |  |  |
| before_rows | jsonb |  |  |  |  | 生效以前的整张表（同导出的样子，售价单位分） |
| after_rows | jsonb |  |  |  |  | 这一次生效的整张表（售价单位分） |
| summary | text |  |  | ''::text |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| rolled_back_at | timestamp with time zone |  | 是 |  |  | 被「退回上一份」退掉的时刻；空 = 没退 |
| rolled_back_by | bigint |  | 是 |  | staff |  |

### dish_station_windows

8.1.39（餐饮 B，docs/V8139_DINING_B.md）：菜品的售卖时段（分时段自动沽清，R3）与按时段切换出品档口（《门店系统需求梳理》）。 （建表：315_dish_windows）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| item_id | bigint | PK |  |  | service_items |  |
| start_minute | integer | PK |  |  |  |  |
| end_minute | integer |  |  |  |  |  |
| station_id | bigint |  |  |  | kitchen_stations |  |

### doc_counters

单号计数（按单据类型 + 营业日） （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| doc_type | text | PK |  |  |  |  |
| business_date | date | PK |  |  |  |  |
| last_no | integer |  |  |  |  |  |

### einvoice_followups

通联开票超时单号补查。原申请换号后仍按旧号核对，迟到开票提醒财务，确认冲红后撤下提醒。

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| order_no | text | PK |  |  |  | 交给通联时的商户订单号（cusorderid），旧单只查不交 |
| request_id | bigint |  |  |  | invoice_requests |  |
| abandoned_at | timestamp with time zone |  |  |  |  |  |
| next_check_at | timestamp with time zone |  | 是 |  |  | 下次补查时间，也用于领取后暂缓再次领取；空为已结束 |
| checked_at | timestamp with time zone |  | 是 |  |  |  |
| detected_at | timestamp with time zone |  | 是 |  |  | 第一次查到已开票的时刻 |
| reversed_at | timestamp with time zone |  | 是 |  |  | 查到旧单已冲红的时刻 |

### einvoice_qr_codes

打在结账小票上的通联开票码（TL28）：一张结账单、一个金额一个码；客人微信扫码、在通联页面填抬头开票，发票进微信卡包。每分钟任务按 next_check_at 去通联查，开好的记进开票申请（requested_via = allinpay_qr）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| checkout_id | bigint |  |  |  | checkouts |  |
| amount_cents | bigint |  |  |  |  | 码上的开票金额（分）：打印那一刻这张结账单能开的（现金类实收减退款，CW13） |
| order_no | text |  |  |  |  | 向通联要码时的单号（cusorderid，YZQ + 17 位，全商户唯一） |
| provider_ref | text |  | 是 |  |  | 通联回的发票申请单号（applyid），查状态、冲红用 |
| qr_url | text |  | 是 |  |  | 通联回的开票链接（打成二维码） |
| state | text |  |  | 'creating'::text |  | creating 正在向通联要 / open 打得出去、客人还没开 / issued 客人开好了 / reversed 已冲红 / failed 没要到（不打码）/ expired 满 31 天不再查 |
| provider_status | text |  | 是 |  |  | 通联最近一次回的状态（scan 客人还没扫、ISSUE_ACCEPTED、ISSUED、ISSUE_FAILED、REVERSED……） |
| invoice_request_id | bigint |  | 是 |  | invoice_requests | 开好以后记进的开票申请（重复开票、还没记进去的是空） |
| invoice_no | text |  | 是 |  |  | 客人开出来的发票号码 |
| issued_cents | bigint |  | 是 |  |  | 客人开出来的发票金额（分，通联详情里的价税合计） |
| duplicate | boolean |  |  | false |  | 重复开票：客人开好时这张结账单已经有申请中 / 已开的发票，没记进开票申请，等财务冲红其中一张（TL32） |
| next_check_at | timestamp with time zone |  | 是 |  |  | 每分钟任务下次去通联查这个码的时刻；不用再查的是空 |
| checked_at | timestamp with time zone |  | 是 |  |  |  |
| last_error | text |  | 是 |  |  | 最近一次没要到码、没查成的原因 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### emenu_categories

⑤ 分类与版面 （建表：121_emenu）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('emenu_categories_id_seq'::regclass) |  |  |
| name | text |  |  |  |  | 最多 16 个字（与价目表的分类一样长：「从价目表生成初稿」直接用价目表的分类名）；顶栏放得下的大约 6 个字 |
| name_en | text |  |  | ''::text |  |  |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  | 分类自己的信息与它的各页共用一个版本号：保存各页、改名、改时段都加一 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| menu_id | bigint |  |  |  | emenu_menus | 属于哪一份菜单（迁移 897；升级时原有的分类都挂在「现在的菜单」上） |

### emenu_dish_specs

规格：一道菜的每个规格对应价目表里的一个项目（各自的价格、估清）；一个项目只能在一道菜里。修改菜品时整批换 （建表：121_emenu）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| dish_id | bigint | PK |  |  | emenu_dishes |  |
| item_id | bigint | PK |  |  | service_items |  |
| label | text |  |  | ''::text |  | 规格名：大份、小份……只有一个规格的留空 |
| sort_no | integer |  |  | 0 |  |  |
| label_en | text |  |  | ''::text |  |  |

### emenu_dishes

④ 菜品图文与规格 （建表：121_emenu）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('emenu_dishes_id_seq'::regclass) |  |  |
| name | text |  |  |  |  | 展示名（平板上显示的菜名；账单上记的仍是价目项目的名称） |
| name_en | text |  |  | ''::text |  |  |
| tagline | text |  |  | ''::text |  | 名称后面的小字：（煎档）、(2只)、(姜茸焗，水煮鱼，酸菜鱼) |
| description | text |  |  | ''::text |  |  |
| attrs | text[] |  |  | '{}'::text[] |  | 属性行（文字陈列版面用）：产地：法国 / 年份：NV，最多 3 行 |
| unit | text |  |  | '份'::text |  | 价格后面的单位：¥42/份 |
| image_id | bigint |  | 是 |  | emenu_images |  |
| detail_image_id | bigint |  | 是 |  | emenu_images |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| tagline_en | text |  |  | ''::text |  |  |
| description_en | text |  |  | ''::text |  |  |
| attrs_en | text[] |  |  | '{}'::text[] |  |  |
| unit_en | text |  |  | ''::text |  |  |
| deleted_at | timestamp with time zone |  | 是 |  |  | 后台「菜品图文」删掉这道菜的时间（店主 2026-12-11）：删了的菜同时停用、从版面上撤下，不再出现在菜品列表里；行不删（账单、点单还引用它）。没删为空 |
| deleted_by | bigint |  | 是 |  | staff | 删掉这道菜的经办人（staff.id）；没删为空 |

### emenu_images

③ 图片 （建表：121_emenu）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('emenu_images_id_seq'::regclass) |  |  |
| sha256 | text |  |  |  |  | 内容摘要：同一张图只存一份 |
| mime | text |  |  |  |  |  |
| data | bytea |  | 是 |  |  | QM14 S6：电子菜单/菜品图片字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本） |
| size_bytes | integer |  |  |  |  | 图片字节数（单张上限 10 MB，迁移 1092 放宽以保留原图清晰度；历史旧图不动） |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| storage | text |  |  | 'db'::text |  | QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 media），开关关着也按此列兼容读 |
| object_id | bigint |  | 是 |  | blob_objects | QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空） |

### emenu_menus

电子菜单的菜单（店主 2026-12-14 MU1，docs/EMENU_MENUS.md 第 6 节）：用在哪几个出餐位置、哪几个出餐时间的一套分类与页；按店分，停用不删

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('emenu_menus_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 哪家店的菜单（出餐位置是这家店的分区）；分类跟着菜单走 |
| name | text |  |  |  |  |  |
| name_en | text |  |  | ''::text |  |  |
| zone_ids | bigint[] |  |  | '{}'::bigint[] |  | 用在哪几个出餐位置：分区编号（按店的 dining_zones，不建外键；删了的分区读时跳过） |
| rooms | boolean |  |  | false |  | 用在「其他包房」（房态点单、叫「其他包房」的分区的桌） |
| all_zones | boolean |  |  | false |  | 位置全勾：以后新建的分区也算（升级时建的「现在的菜单」） |
| periods | text[] |  |  |  |  | 用在哪几个出餐时间：breakfast 早 / lunch 中 / dinner 晚 / supper 宵夜（餐饮设置的四个餐段），至少一个 |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  | 是 |  | staff | 谁建的；空 = 升级时系统建的 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### emenu_orders

⑥ 点餐单（只追加） （建表：121_emenu）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('emenu_orders_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  | 这次下单的操作编号，也是这次挂账的编号（bill_lines.post_key、idempotency_keys.key） |
| visit_id | bigint |  | 是 |  | visits | 填了手牌的单：这位客人的来访。收费区的桌整单记在他的手牌账单上；自助桌只有另收费的酒水记在他的手牌账单上（同时有 table_session_id） |
| tag_code | text |  |  |  |  |  |
| table_name | text |  |  | ''::text |  | 送到哪张桌（桌台名称；没建桌台时是输入的桌号；没填为空） |
| guests | integer |  |  |  |  |  |
| avoid | text[] |  |  | '{}'::text[] |  | 整单备注的三部分，与拼好的一句（写在每道菜的口味备注上） |
| serve | text |  |  | ''::text |  |  |
| custom_note | text |  |  | ''::text |  |  |
| note | text |  |  | ''::text |  |  |
| order_no | text |  | 是 |  |  | 厨房出品单号；自助桌带手牌的单是自助菜品那一张的（只点了酒水的为空），酒水那一张见 drinks_order_no |
| total | bigint |  |  |  |  |  |
| line_count | integer |  |  |  |  |  |
| quantity | integer |  |  |  |  |  |
| waiter_id | bigint |  |  |  | staff | 输点单密码确认的服务员（账单明细的经办人也是他）、这台平板登录的账号 |
| device_staff_id | bigint |  |  |  | staff |  |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| table_session_id | bigint |  | 是 |  | table_sessions | 自助桌的单：这张桌的这次开台，自助菜品记在它的账单上、折成 0。没填手牌的（断网补单、旧平板）只有它，整单都在这张账单上；收费区的单为空 |
| placed_at | timestamp with time zone |  | 是 |  |  | 平板上点「下单」的那一刻（平板的时钟）；比门店系统收到早得多的是断网存在平板上、网通后补发的单。老的单为空 |
| drinks_total | bigint |  | 是 |  |  | 自助桌带手牌的单：另收费的酒水合计（分），记在客人手牌账单上，已含在 total 里；没点酒水的为 0，别的单为空 |
| drinks_order_no | text |  | 是 |  |  | 自助桌带手牌的单：酒水那张厨房出品单号；没点酒水的与别的单为空 |

### emenu_page_dishes

121 点餐系统 · 平板电子菜单（8.0.10，docs/EMENU.md）。 ① 岗位「点餐平板」（tablet）：只能打开平板点餐页； ② 点单密码（staff_order_pins）：服务员在平板上确认下单用的 6 位数字，系统生成； （建表：121_emenu）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| page_id | bigint | PK |  |  | emenu_pages |  |
| slot_no | integer | PK |  |  |  |  |
| dish_id | bigint |  |  |  | emenu_dishes |  |

### emenu_pages

分类的各页：版面与竖排小标题。保存一个分类时整批换（先删后建），所以页的编号会变，页面按「第几页」记位置 （建表：121_emenu）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('emenu_pages_id_seq'::regclass) |  |  |
| category_id | bigint |  |  |  | emenu_categories |  |
| sort_no | integer |  |  |  |  |  |
| layout | text |  |  |  |  | 这一页的版式：设计稿的 11 种（cover、list_image……）、工作台新建的自定义版式 grid_几道_几张_排法_后缀，或基于 11 种复制/上传的衍生版式 var_基础版式_u编号（2026-12-22 统一入口，名字与改过的样子在工作台版面里） |
| title | text |  |  | ''::text |  |  |
| title_en | text |  |  | ''::text |  |  |
| crops | jsonb |  |  | '{}'::jsonb |  | 这一页各个图片位置的裁切（店主 2026-12-11，后台「分类与版面」点图片裁切）：{"位置键": {"x": 焦点左右 0–100, "y": 焦点上下 0–100, "zoom": 放大 1–4}}；有的位置平板按它画（比工作台里这个位置的裁切优先），空对象照旧用工作台的 |

### entry_claims

v0.7.28 ①（主线）：给小程序第三期的入口（设计见 docs/SCHEDULE_FINISH.md 第 2 节、docs/MP_PHASE3.md 第 2–4 节） · entry_claims：小程序线调主线入口时带的 claimKey 的去重记录（同一个 claimKey 只生效一次，再调用返回第一次的结果）… （建表：051_mp_entries）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| claim_key | text | PK |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| ref_id | bigint |  |  |  |  |  |
| ref_key | uuid |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### erp_drafts

草稿：不是单据，能改能删；只有本人看得到 （建表：130_request_drafts_imports）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('erp_drafts_id_seq'::regclass) |  |  |
| key | uuid |  |  |  |  | 草稿编号：页面生成，继续填写、刷新都用它 |
| kind | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| ref_id | bigint |  | 是 |  |  | 修改已有单据的草稿：那张单据（需求单的 id）；新提的为空 |
| payload | jsonb |  |  |  |  | 页面上填到哪算哪（不按提交的规则核对，只限长度与行数） |
| image_ids | bigint[] |  |  | '{}'::bigint[] |  | 草稿里用到的图片（看图片的权限按它核对） |
| title | text |  |  | ''::text |  | 草稿箱里显示的摘要：前几行的名称、行数 |
| line_count | integer |  |  | 0 |  |  |
| rev | integer |  |  | 1 |  | 版本号：别处存过以后这边再存对不上、拒绝；最后一次保存的编号：没收到回复再发一次的同一次保存只算一次 |
| last_save_id | uuid |  |  |  |  |  |
| closed_at | timestamp with time zone |  | 是 |  |  | 关闭（提交成需求单、手动删除、单据已结束）：先留着挡住迟到的保存请求，第二天由自动任务清掉 |
| closed_reason | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| petty_source | jsonb |  | 是 |  |  | 从零采转来时的原始材料，仅本人草稿可见 |

### erp_files

文件（PDF）：存在数据库里，随备份、异地副本与数据指纹走；同一用途下同一份文件（内容摘要相同）只存一份；只追加 supplier_contract：签约供应商的合同（08）；receipt：收货单的附件（11，迁移 084） （建表：083_suppliers_contracts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('erp_files_id_seq'::regclass) |  |  |
| scope | text |  |  |  |  |  |
| sha256 | text |  |  |  |  |  |
| mime | text |  |  |  |  |  |
| size_bytes | integer |  |  |  |  |  |
| data | bytea |  | 是 |  |  | QM14 S6：PDF 文件字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本） |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| storage | text |  |  | 'db'::text |  | QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 erp），开关关着也按此列兼容读 |
| object_id | bigint |  | 是 |  | blob_objects | QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空） |

### erp_images

图片 （建表：027_requisitions）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('erp_images_id_seq'::regclass) |  |  |
| sha256 | text |  |  |  |  | 内容摘要：同一张图只存一份 |
| mime | text |  |  |  |  |  |
| data | bytea |  |  |  |  |  |
| size_bytes | integer |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| scope | text |  |  | 'general'::text |  |  |

### erp_imports

供应商与期初未付批量导入（#16） （建表：030_supplier_settlement）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('erp_imports_id_seq'::regclass) |  |  |
| kind | text |  |  |  |  |  |
| file_name | text |  |  |  |  |  |
| file_sha256 | text |  |  |  |  |  |
| row_count | integer |  |  |  |  |  |
| total_cents | bigint |  |  | 0 |  | 单位：分 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| repeat_no | integer |  |  | 0 |  | 同一个文件第几次重写：第一次写是 0；物料「全部覆盖」（materials_replace）页面多确认一次可以再写同一个文件，记 1、2……（店主 2026-12-11）；别的导入只写一次、都是 0 |
| result | jsonb |  | 是 |  |  | 物料导入（8.3.14 FR-04；8.3.60 加全部覆盖）的结果：方式、建了几样、更新与改编码几样、停用的物料、跳过（编码已存在）与失败的行号和原因、提醒；商城 SKU 批量导入（8.3.60）的结果：建了哪些 SKU、是否提交审核、跳过与失败的行、提醒；别的导入为空 |

### expense_budgets

8.0.3 费用预算（docs/BUDGET_INVOICES.md 第 2 节，默认 BI01–BI06 待确认）： · 部门 × 费用科目 × 起始月的额度：从那个月起生效、之后每月沿用，直到下一次修改；额度为空 = 从那个月起不控制； · 报销单记下登记（或退回后再提交）时的超预算核对； （建表：086_expense_budgets）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('expense_budgets_id_seq'::regclass) |  |  |
| department_id | bigint |  |  |  | departments |  |
| category | text |  |  |  |  |  |
| from_month | date |  |  |  |  | 从哪个月起（当月 1 号） |
| amount_cents | bigint |  | 是 |  |  | 额度（分）；为空 = 从这个月起不控制 |
| version | integer |  |  | 1 |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### expense_claim_lines

飞书需求 RQ-005「采购与费用闭环」第一步（v0.7.7，见 docs/EXPENSES.md）： ① 费用报销（BX）：按采购单或按次；发票类型、税点、费用科目、用途、部门、经办人、购买与到货数量；超门槛要负责人确认。 ② 备用金：打款（BY）按部门、经办人留名；退回（TH）/ 补付（BF）记在对应的打款上； （建表：026_expenses）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('expense_claim_lines_id_seq'::regclass) |  |  |
| claim_id | bigint |  |  |  | expense_claims |  |
| line_no | integer |  |  |  |  |  |
| name | text |  |  |  |  |  |
| category | text |  |  |  |  | 费用科目：办公费 / 固定资产 / 低值易耗 |
| unit | text |  |  |  |  |  |
| bought_milli | bigint |  |  |  |  | 购买数量与到货数量（千分之一单位）；不一致时必须写差异原因 |
| received_milli | bigint |  |  |  |  |  |
| diff_reason | text |  |  | ''::text |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| po_line_id | bigint |  | 是 |  | purchase_order_lines | 按采购单报销：对应的采购单行与物料 |
| material_id | bigint |  | 是 |  | materials |  |

### expense_claim_petty_uses

报销单报的是哪几笔申用（报销单登记时一起写，之后不改；报销单撤回、冲销后这条关联不再有效） （建表：182_petty_pool）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| claim_id | bigint | PK |  |  | expense_claims |  |
| use_id | bigint | PK |  |  | petty_uses |  |

### expense_claims

费用报销（BX） （建表：026_expenses）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('expense_claims_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| expense_date | date |  |  |  |  |  |
| department_id | bigint |  |  |  | departments |  |
| handler_id | bigint |  |  |  | staff |  |
| purpose | text |  |  |  |  | 用途（固定选项，记下登记时的文字） |
| pay_source | text |  |  |  |  | 钱从哪来：petty = 备用金（必须指明出自哪一笔打款），company = 公司直付 |
| advance_id | bigint |  | 是 |  | petty_advances |  |
| invoice_type | text |  |  |  |  | 发票：类型（固定选项的键与登记时的名称）、税点（万分之一，1300 = 13%）、发票号 |
| invoice_label | text |  |  |  |  |  |
| tax_rate_bp | integer |  |  |  |  |  |
| invoice_no | text |  |  | ''::text |  |  |
| purchase_order_id | bigint |  | 是 |  | purchase_orders | 按采购单报销（只能是现付供应商的采购单） |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| note | text |  |  | ''::text |  |  |
| needs_approval | boolean |  |  |  |  | 登记时是否超过确认门槛（超过的要负责人确认） |
| status | text |  |  |  |  |  |
| client_key | uuid |  | 是 |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| confirmed_by | bigint |  | 是 |  | staff |  |
| confirmed_at | timestamp with time zone |  | 是 |  |  |  |
| returned_reason | text |  | 是 |  |  | 退回或撤回的原因 |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| channel | text |  | 是 |  |  |  |
| channel_label | text |  | 是 |  |  |  |
| channel_note | text |  |  | ''::text |  |  |
| over_budget | boolean |  |  | false |  |  |
| budget_check | jsonb |  | 是 |  |  |  |
| invoice_id | bigint |  | 是 |  | supplier_invoices | 报销单关联台账的发票（8.0.3 起登记的、有号码的专票普票）；一张发票同时只挂一张有效报销单 |

### floorplan_activations

在用历史：启用、换下、换回，每次一行（只追加）；启用、换回时记下当时与空间台账的比对（底图档案里看「当时的台账比对」） （建表：036_floorplan_finish）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('floorplan_activations_id_seq'::regclass) |  |  |
| batch_id | bigint |  |  |  | floorplan_batches |  |
| kind | text |  |  |  |  |  |
| at | timestamp with time zone |  |  |  |  |  |
| staff_id | bigint |  | 是 |  | staff |  |
| reason | text |  |  | ''::text |  |  |
| ledger_diff | jsonb |  | 是 |  |  |  |

### floorplan_batches

v0.7.15 · 飞书需求 RQ-004 第二段（docs/FLOORPLAN.md）：底图转换——转换批次、每层底图（简化 SVG）、房间轮廓。 上传的图纸本身不进数据库（只记文件名、大小、摘要）；转换结果只追加，启用、换下只改批次的状态。只加表。 （建表：033_floorplans）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('floorplan_batches_id_seq'::regclass) |  |  |
| file_name | text |  |  |  |  |  |
| file_sha256 | text |  |  |  |  |  |
| file_bytes | bigint |  |  |  |  |  |
| file_format | text |  |  |  |  |  |
| converter | text |  |  |  |  | 转换程序的版本（同一份图纸、同一版程序只转换一次） |
| status | text |  |  | 'converting'::text |  |  |
| error | text |  | 是 |  |  |  |
| report | jsonb |  | 是 |  |  | 转换报告：图元与图层统计、图层分类、提示、参数 |
| read_ms | integer |  | 是 |  |  |  |
| convert_ms | integer |  | 是 |  |  |  |
| note | text |  |  | ''::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |
| activated_by | bigint |  | 是 |  | staff |  |
| activated_at | timestamp with time zone |  | 是 |  |  |  |
| retired_by | bigint |  | 是 |  | staff |  |
| retired_at | timestamp with time zone |  | 是 |  |  |  |
| source_kind | text |  | 是 |  |  | 入库登记：图纸来源、版本或说明、收图日期；PDF 的比例（1:N）；是否保存了原图纸；换下的原因 |
| source_note | text |  |  | ''::text |  |  |
| received_on | date |  | 是 |  |  |  |
| pdf_scale | integer |  | 是 |  |  |  |
| original_saved | boolean |  |  | false |  |  |
| retire_reason | text |  | 是 |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### floorplan_floors

每层底图：本地坐标 10 毫米一单位，原点在图框左上角，y 向下；frame 是图框的图纸坐标 [x0, y0, x1, y1] （建表：033_floorplans）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('floorplan_floors_id_seq'::regclass) |  |  |
| batch_id | bigint |  |  |  | floorplan_batches |  |
| floor_code | text |  |  |  |  |  |
| title | text |  |  | ''::text |  |  |
| width | integer |  |  |  |  |  |
| height | integer |  |  |  |  |  |
| frame | jsonb |  |  |  |  |  |
| svg | text |  |  |  |  |  |
| svg_bytes | integer |  |  |  |  |  |
| path_count | integer |  |  |  |  |  |

### floorplan_originals

保存的原图纸（上传时勾了才有），与批次分表；只追加 （建表：036_floorplan_finish）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| batch_id | bigint | PK |  |  | floorplan_batches |  |
| content | bytea |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### floorplan_room_outlines

④ 例外房间补画的轮廓 按批次存（转换结果本身不改），本地坐标与 floorplan_rooms 同一套；重画时旧的作废、留历史 （建表：036_floorplan_finish）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('floorplan_room_outlines_id_seq'::regclass) |  |  |
| batch_id | bigint |  |  |  | floorplan_batches, floorplan_rooms |  |
| floor_code | text |  |  |  | floorplan_rooms |  |
| code | text |  |  |  | floorplan_rooms |  |
| polygon | jsonb |  |  |  |  |  |
| area_centi_m2 | integer |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |

### floorplan_rooms

房间轮廓：每个编码一行；没配上轮廓的（例外）只有文字位置 （建表：033_floorplans）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('floorplan_rooms_id_seq'::regclass) |  |  |
| batch_id | bigint |  |  |  | floorplan_batches, floorplan_floors |  |
| floor_code | text |  |  |  | floorplan_floors |  |
| code | text |  |  |  |  |  |
| label | text |  |  | ''::text |  |  |
| status | text |  |  |  |  |  |
| merged_with | text[] |  |  | '{}'::text[] |  |  |
| close_mm | integer |  | 是 |  |  |  |
| polygon | jsonb |  | 是 |  |  |  |
| label_x | integer |  |  |  |  |  |
| label_y | integer |  |  |  |  |  |
| area_centi_m2 | integer |  | 是 |  |  |  |

### floors

楼层 （建表：032_spaces）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('floors_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  | 版本号：每次修改加 1；页面提交读到的版本号，对不上就拒绝（迟到的旧请求、别人同时修改都不会悄悄覆盖新的修改） |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### gift_card_batches

8.1.40（docs/V8140.md 第 5 节）：礼品卡先出卡、后绑手机号（《门店系统需求梳理与优化方案》「礼品卡批量生成」）。 不另建一套卡：礼品卡就是匿名卡会员（不要手机号，会员号就是卡号，迁移前就有），一批一次生成； 送出去以后在会员资料里「转实名」填手机号（转实名、改手机号的规矩照旧）。 （建表：321_gift_cards）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gift_card_batches_id_seq'::regclass) |  |  |
| batch_no | text |  |  |  |  |  |
| label | text |  |  |  |  |  |
| quantity | integer |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gift_receipts

8.0.1 采购组整改 09（CG09，docs/PURCHASING_V801.md）：赠品入库台账——记赠品名称、数量（与单位）、哪家供应商、随哪张收货单。 只记台账，不进库存结存、不记成本（要不要进库存以后再定，CG09）。登记以后只能作废（写原因，一次），不能改、不能删。 （建表：085_gift_receipts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gift_receipts_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| received_on | date |  |  |  |  |  |
| material_id | bigint |  | 是 |  | materials | 赠品名称可以从物料里选（选了记物料），也可以直接写 |
| name | text |  |  |  |  |  |
| qty_milli | bigint |  |  |  |  |  |
| unit | text |  |  |  |  |  |
| supplier_id | bigint |  | 是 |  | suppliers |  |
| receipt_doc_id | bigint |  | 是 |  | inv_docs |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'valid'::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| void_reason | text |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |

### group_booking_returns

收银台改版 CX25：团队负责人先离场以后又回来了，在原预订下按普通客人另发的那张牌（不进团的同行组、不是主手牌、不能挂主）；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| visit_id | bigint | PK |  |  | visits | 另发的那张牌的来访 |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| group_booking_id | bigint |  |  |  | group_bookings | 原来的团队预订 |
| master_visit_id | bigint |  |  |  | visits | 负责人原来的主手牌来访（已离场） |
| created_by | bigint |  |  |  | staff | 发牌的员工 |
| created_at | timestamp with time zone |  |  | now() |  | 发牌时刻 |

### group_bookings

团队预订（8.3.38 I09）：管家部录入 / 导入，或发卡台现场新建；发卡台「团队」页签按它分批发牌、续发，发了几张按来访现数（撤销的不算）。买单方式与主手牌付哪些在建预订时从套餐抄一份，之后改套餐不影响

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('group_bookings_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| booking_no | text |  |  |  |  | 预订号：TD + 营业日 + 当日流水号 |
| business_date | date |  |  |  |  | 哪个营业日来（只在这一天能发牌） |
| team_name | text |  |  |  |  | 团队名称 |
| leader_name | text |  |  |  |  | 负责人 |
| leader_phone | text |  |  | ''::text |  | 负责人电话（可空） |
| expected_count | integer |  |  |  |  | 预订人数（发牌不能超过；现场多来人先调人数，留原因） |
| package_id | bigint |  | 是 |  | group_packages | 选的管家套餐（可空） |
| ticket_type_id | bigint |  | 是 |  | ticket_types | 团队客人默认的票种（从套餐抄来，可改；空 = 默认票种） |
| pay_mode | text |  |  | 'all_master'::text |  | all_master 全部挂主手牌 / partial_self 部分挂主、其余自付 |
| master_cover_rules | jsonb |  |  | '{}'::jsonb |  | 部分自付时主手牌付哪些：{ coverTicket, includedItemIds, includedCategories, selfPayItemIds } |
| special_requirements | text |  |  | ''::text |  | 特殊要求 |
| source | text |  |  | 'butler'::text |  | butler 管家部录入或导入 / walkin 发卡台现场新建 |
| status | text |  |  | 'reserved'::text |  | reserved 预订着 / in_progress 发过牌 / completed 结束接待（不再续发）/ cancelled 取消（没发过牌才能取消） |
| visit_group_id | bigint |  | 是 |  | visit_groups | 这个团的同行组（发第一批时建，续发并进这一组） |
| butler_id | bigint |  | 是 |  | staff | 对接的管家（可空） |
| client_key | uuid |  |  |  |  | 新建的操作编号（同一编号重提返回同一张预订） |
| request_hash | text |  |  |  |  | 新建时原请求的摘要（SHA-256；导入的一批共用整批的摘要）：同一编号重提时内容不同的拒绝 |
| created_by | bigint |  |  |  | staff | 建的人 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  |  |  | staff | 最后改的人 |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| closed_by | bigint |  | 是 |  | staff | 结束接待或取消的人 |
| closed_at | timestamp with time zone |  | 是 |  |  | 结束接待或取消的时刻 |
| close_reason | text |  | 是 |  |  | 取消的原因（结束接待可不写） |
| close_key | uuid |  | 是 |  |  | 结束接待 / 取消的操作编号（1206-02）：同一编号原样重提返回这张预订；一个编号只用在一张预订上。升级前办的、没带编号的为空 |
| deal_price_cents | bigint |  | 是 |  |  | 每人成交价（店主 2026-12-11）；单位：分。建预订时照套餐优惠价抄（没设的抄清单合计），管家能改；没选清单套餐的为空 |
| min_count | integer |  | 是 |  |  | 保底人数（店主 2026-12-11）：实到少于它按它算；空 = 不设，按实到人数 |
| extras | jsonb |  |  | '[]'::jsonb |  | 附加优惠（店主 2026-12-11，包房、PS5 之类）：一行一句话的字符串数组，写进确认单，结账由收银员照确认单手动处理 |

### group_buy_coupons

③ 团购券：完整券码，同一平台同一券码只能有一笔有效登记 （建表：014_checkout）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('group_buy_coupons_id_seq'::regclass) |  |  |
| platform | text |  |  |  |  |  |
| code | text |  |  |  |  | 规范化后的完整券码（去掉空格与连字符、字母大写） |
| deal_name | text |  |  | ''::text |  |  |
| amount | bigint |  |  |  |  | 抵扣金额：这张券在本次结账中抵扣的金额 |
| status | text |  |  | 'active'::text |  |  |
| checkout_id | bigint |  |  |  | checkouts |  |
| business_date | date |  |  |  |  |  |
| registered_by | bigint |  |  |  | staff |  |
| registered_at | timestamp with time zone |  |  |  |  |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| void_reason | text |  | 是 |  |  |  |
| verification_id | bigint |  | 是 |  | platform_verifications | 团购券记录记下用的是哪一次验券 |
| bound_line_ids | bigint[] |  | 是 |  |  | 8.3.34：这张券抵的明细（bill_lines.id，门票是结账时挂上的那一行）；空的是通用代金券。整单优惠的分摊不再算到这部分上 |

### group_packages

管家套餐（8.3.38 I09）：管家部预先配好的团队套餐，新建团队预订时选一个带出门票与买单方式；改套餐不影响已建的预订（预订建时抄一份）。金额单位分

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('group_packages_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| code | text |  |  |  |  | 套餐编号（本店唯一，导入预订时按它找套餐） |
| name | text |  |  |  |  | 套餐名称 |
| ticket_type_id | bigint |  | 是 |  | ticket_types | 团队客人默认的票种（空 = 发牌时用默认票种） |
| default_pay_mode | text |  |  | 'all_master'::text |  | 默认买单方式：all_master 全部挂主手牌 / partial_self 部分挂主、其余自付 |
| cover_ticket | boolean |  |  | true |  | 部分自付时：门票由主手牌付 |
| included_item_ids | bigint[] |  |  | '{}'::bigint[] |  | 部分自付时：由主手牌付的项目（service_items.id） |
| included_categories | text[] |  |  | '{}'::text[] |  | 部分自付时：由主手牌付的项目分类（service_items.category） |
| self_pay_item_ids | bigint[] |  |  | '{}'::bigint[] |  | 部分自付时：就算在上面两项里也要自付的项目（service_items.id，优先） |
| per_person_price_cents | bigint |  | 是 |  |  | 每人参考价（只给管家报价参考，结账照账单算）；单位：分 |
| note | text |  |  | ''::text |  | 备注 |
| active | boolean |  |  | true |  | 停用的不再能选（已建的预订照旧） |
| created_by | bigint |  |  |  | staff | 建的人 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  |  |  | staff | 最后改的人 |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| lines | jsonb |  | 是 |  |  | 套餐清单（1206-10）：门票种类 × 数量、具体项目（带档位）× 数量，每人一份，名字与单价（分）是存的时候价目表上的；空 = 旧套餐，照旧按 cover_ticket、included_*、self_pay_item_ids |
| deal_price_cents | bigint |  | 是 |  |  | 每人优惠价（店主 2026-12-11）；单位：分。空 = 没设优惠价，按清单合计（门市价）；只有清单套餐能设，不高于清单合计 |

### guest_blacklist

2. 黑名单 跟着会员走，全公司一份（不按店分）。认会员的记 member_id；只知道手机号的记 phone（这个号码以后办了会员照样拦）。 （建表：187_frontdesk_risk）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('guest_blacklist_id_seq'::regclass) |  |  |
| member_id | bigint |  | 是 |  | members |  |
| phone | text |  | 是 |  |  |  |
| name | text |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| lifted_by | bigint |  | 是 |  | staff |  |
| lifted_at | timestamp with time zone |  | 是 |  |  |  |
| lift_reason | text |  | 是 |  |  |  |

### guest_massage_devices

免登录 6 位设备码配对设备（对客按摩双 APK 与包房钟控面板，店主 2026-12-23 / 2026-12-28）：每只 APK 一行，凭设备钥匙认出绑在哪个位置；解绑只改状态，历史留着。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('guest_massage_devices_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| mode | text |  |  |  |  | 哪只 APK：room 包房按摩 / lounge 休息按摩 / panel 包房钟控（领号时设备报的） |
| key_hash | text |  |  |  |  | 设备钥匙的 sha256（十六进制）；钥匙只在那只 APK 的 Cookie 里 |
| status | text |  |  | 'pending'::text |  | pending 待绑（电视上显示终端号）/ bound 已绑 / ended 已解绑或已重新领号 |
| pair_code | text |  | 是 |  |  | 终端号：电视上显示、管理员在后台输入的 6 位号（待绑时才有，过期后电视自动换新号）；不是凭证 |
| pair_expires_at | timestamp with time zone |  | 是 |  |  |  |
| space_id | bigint |  | 是 |  | spaces | 绑在哪个位置（房间 / 休息大厅床位）；下单挂在这个位置在用的 room_terminals 那一行上 |
| bind_key | uuid |  | 是 |  |  | 后台绑定的操作编号：回复没收到时原样重提认出是同一次 |
| bound_by | bigint |  | 是 |  | staff |  |
| bound_at | timestamp with time zone |  | 是 |  |  |  |
| first_ip | text |  |  | ''::text |  | 领号时的来源地址（门店出口，给后台核对用，不当身份） |
| last_ip | text |  |  | ''::text |  | 最近一次来取数据的来源地址（每分钟最多记一次） |
| user_agent | text |  |  | ''::text |  |  |
| last_seen_at | timestamp with time zone |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| ended_by | bigint |  | 是 |  | staff |  |
| ended_at | timestamp with time zone |  | 是 |  |  |  |
| end_reason | text |  |  | ''::text |  | 为什么不用了：后台解绑、位置解绑、换了一台、重新领号 |

### guest_massage_orders

对客按摩双 APK（包房按摩 / 休息按摩）下单记录（2026-12-19，方式 C）：员工刷固定权限卡解锁后由客人刷手牌下单；休息按摩直连挂账派钟，包房按摩 0.5 秒实时推送至康美「项目安排」一键带入排房出单

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('guest_massage_orders_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| mode | text |  |  |  |  | APK 模式：room（包房按摩）/ lounge（休息按摩） |
| fulfillment | text |  |  |  |  | 履约方式：arrange_queue（推康美项目安排排房出单）/ dispatched（直连挂账派钟） |
| status | text |  |  | 'pending'::text |  | 状态：pending（待康美排房）/ dispatched（已直连派钟）/ arranged（康美已排房出单）/ cancelled（已取消） |
| terminal_id | bigint |  |  |  | room_terminals |  |
| source_space_id | bigint |  |  |  | spaces |  |
| visit_id | bigint |  |  |  | visits |  |
| tag_id | bigint |  |  |  | hand_tags |  |
| technician_id | bigint |  |  |  | technicians |  |
| item_id | bigint |  |  |  | service_items |  |
| item_category | text |  |  | ''::text |  |  |
| duration_minutes | integer |  | 是 |  |  |  |
| amount_cents | integer |  |  |  |  | 下单时核对的参考标价（分，按技师等级取专业价 / 资深价） |
| unlocked_by | bigint |  |  |  | staff | 刷固定权限卡二次确认解锁的员工编号 |
| unlock_card_id | bigint |  |  |  | massage_unlock_cards |  |
| session_id | bigint |  | 是 |  | technician_sessions |  |
| arranged_space_id | bigint |  | 是 |  | spaces |  |
| arranged_by | bigint |  | 是 |  | staff |  |
| arranged_at | timestamp with time zone |  | 是 |  |  |  |
| acked_by | bigint |  | 是 |  | staff |  |
| acked_at | timestamp with time zone |  | 是 |  |  |  |
| cancel_reason | text |  |  | ''::text |  |  |
| cancelled_by | bigint |  | 是 |  | staff |  |
| cancelled_at | timestamp with time zone |  | 是 |  |  |  |
| client_key | uuid |  |  |  |  | 操作编号（幂等键）：原样重提返回同一单，休息按摩同时作为挂账明细 post_key |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| order_kind | text |  |  | 'new'::text |  | 单据类型（2026-12-20）：new 首次整项目下单 / extend 二次确认加钟 |
| extend_mode | text |  | 是 |  |  | 加钟方式（2026-12-20）：single 加单钟 / double 加双钟（仅 order_kind = extend 时非空） |
| scheduled_at | timestamp with time zone |  | 是 |  |  | 提前预约时刻（2026-12-20）：预约在钟或下一班次技师时的预计/约定开始时间 |
| target_session_id | bigint |  | 是 |  | technician_sessions | 加钟关联的原钟单编号（technician_sessions.id，仅 order_kind = extend 时非空） |
| queued | boolean |  |  | false |  | 休息按摩直连下单时技师正在忙，排该技师的下一钟（迁移 1072 自 seat_orders.queued 接管） |

### guest_massage_unlocks

对客按摩下单的一次性短时解锁凭证（2026-12-19）：员工刷固定权限卡后生成，库里只存 SHA-256 摘要，消费一次或过期即作废

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('guest_massage_unlocks_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| terminal_id | bigint |  |  |  | room_terminals |  |
| card_id | bigint |  |  |  | massage_unlock_cards |  |
| staff_id | bigint |  |  |  | staff |  |
| token_hash | text |  |  |  |  | 一次性解锁令牌的 SHA-256 十六进制摘要（64 位） |
| expires_at | timestamp with time zone |  |  |  |  |  |
| used_at | timestamp with time zone |  | 是 |  |  |  |
| revoked_at | timestamp with time zone |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### guest_preferences

客人偏好（8.2.3）：忌口、按摩力度等（字段在后台「客人与提醒」）。会员的记在会员上、跟着会员走；散客的记在这次来访上。一格一行，清空就删掉这一行（改动记审计）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('guest_preferences_id_seq'::regclass) |  |  |
| member_id | bigint |  | 是 |  | members | 会员（会员的偏好）；散客为空 |
| visit_id | bigint |  | 是 |  | visits | 来访（散客的偏好）；会员为空 |
| field_key | text |  |  |  |  | 字段编号（后台字段的 key，改名不丢值） |
| value | text |  |  |  |  | 填的内容（最多 60 字） |
| updated_by | bigint |  |  |  | staff | 最后改的人 |
| updated_at | timestamp with time zone |  |  | now() |  | 最后改的时间 |

### guide_markers

设施图标：按楼层、存图纸坐标（毫米，换了底图也能对上位置）；自动识别的可以挪、藏，手工的可以加 （建表：036_floorplan_finish）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('guide_markers_id_seq'::regclass) |  |  |
| floor_code | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| x_mm | integer |  |  |  |  |  |
| y_mm | integer |  |  |  |  |  |
| label | text |  |  | ''::text |  |  |
| label_en | text |  |  | ''::text |  |  |
| source | text |  |  |  |  |  |
| hidden | boolean |  |  | false |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  | 是 |  |  | 后台补加的操作编号（自动识别的没有）：同一次补加重提不会多出一个 |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### hall_zones

福田店整改批次 4（2026-11-26《福田店餐饮与房态中心整改需求文档》，docs/FUTIAN_1126.md）： · 休息大厅分区（FT-15）：后台自定义分区（A 区、第一排……），床位（休息大厅一类的空间）归到分区里；开单选床位时按分区列； （建表：471_hall_wormhole）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('hall_zones_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  |  |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### hand_tag_generate_ops

手牌管理审查修正（Codex 审查 PR #189，docs/FRONTDESK_TAGS_V8127.md 第 3 节）：按规则批量添加带操作编号。 生成提交了、回复丢了或超时时，页面按原编号查回、原样重提（返回第一次的结果，不会再建一批）或确认作废。 （建表：261_hand_tag_generate_ops）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('hand_tag_generate_ops_id_seq'::regclass) |  |  |
| op_key | uuid |  |  |  |  |  |
| store_id | bigint |  |  | 1 | stores |  |
| request_hash | text |  |  |  |  |  |
| codes | text[] |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### hand_tags

手牌池 （建表：004_frontdesk）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('hand_tags_id_seq'::regclass) |  |  |
| code | text |  |  |  |  | 牌号：0–2 位大写字母前缀 + 1–5 位数字，例如 A023、1088 |
| zone | text |  |  |  |  | 分区：男宾 / 女宾 / 儿童。接待时宾客分区必须与手牌一致（防发错男女牌） |
| locked | boolean |  |  | false |  |  |
| lock_reason | text |  | 是 |  |  |  |
| locked_by | bigint |  | 是 |  | staff |  |
| locked_at | timestamp with time zone |  | 是 |  |  |  |
| active | boolean |  |  | true |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| kind | text |  |  | 'normal'::text |  |  |
| vip_level | smallint |  | 是 |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| card_uid | text |  | 是 |  |  | 1. 手牌芯片号 读卡器读到的卡号（NFC 的 UID，或 IC / ID 卡的十进制卡号）：去掉分隔符、转大写后存，4–32 位数字或大写字母 |
| service_status | text |  |  | 'normal'::text |  |  |
| service_note | text |  | 是 |  |  |  |
| service_by | bigint |  | 是 |  | staff |  |
| service_at | timestamp with time zone |  | 是 |  |  |  |
| deleted_at | timestamp with time zone |  | 是 |  |  |  |
| deleted_by | bigint |  | 是 |  | staff |  |
| lock_kind | text |  | 是 |  |  | 8.2.27 锁定的原因类别：lost 挂失（客人弄丢）、unreturned 未交回（结了账没还牌）；手动锁的为空。解锁时清掉 |
| lock_visit_id | bigint |  | 是 |  | visits | 8.2.27 挂失 / 未交回的是哪一次来访（找当时的客人）；解锁时清掉 |
| cabinet_tier | text |  | 是 |  |  | 柜子类型（8.3.36 I10，店主 2026-12-04 扩为三种）：upper 上柜 / lower 下柜 / full 通柜；空 = 未单独指定（发卡台与手牌池按前台规则提示：VIP 柜默认为通柜，普通柜按牌号末位单双号提示，或不提示）。只做提示，发牌不按它自动分 |
| placeholder_of | bigint |  | 是 |  | hand_tags | 1205-11：团队成员先离场收回手牌时，离场那一次来访换到的「离场占位牌」指向原来的实体手牌（停用、已删除、没有芯片号，发不出去）；实体手牌为空 |

### idempotency_keys

幂等键：重复点击 / 超时重试只会得到同一张单 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| key | uuid | PK |  |  |  |  |
| op_type | text |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| ref_id | bigint |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### integration_calls

8.0.21 开票申请（docs/FINANCE_V8021.md 第 3 节，CW-B / CW2 / CW13–CW15）与对外调用记录（docs/INTEGRATIONS_V8021.md 第 1 节）。 · invoice_requests：给客人开票（销项）的申请。来源是结账单、会员充值、协议单位回款； （建表：143_invoice_requests）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| kind | text |  |  |  |  |  |
| provider | text |  |  |  |  |  |
| action | text |  |  |  |  |  |
| mode | text |  |  |  |  |  |
| ref_type | text |  | 是 |  |  |  |
| ref_id | bigint |  | 是 |  |  |  |
| request_summary | jsonb |  |  | '{}'::jsonb |  |  |
| ok | boolean |  |  |  |  |  |
| result_summary | jsonb |  |  | '{}'::jsonb |  |  |
| error | text |  | 是 |  |  |  |
| duration_ms | integer |  |  |  |  |  |
| staff_id | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### inv_doc_attachments

8.0.1 采购组整改 11（CG11，docs/PURCHASING_V801.md）：收货单的附件（货物、送货单、小票的照片与 PDF）。 （建表：084_receipt_attachments）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('inv_doc_attachments_id_seq'::regclass) |  |  |
| doc_id | bigint |  |  |  | inv_docs |  |
| image_id | bigint |  | 是 |  | erp_images |  |
| file_id | bigint |  | 是 |  | erp_files |  |
| name | text |  |  | ''::text |  |  |
| uploaded_by | bigint |  |  |  | staff |  |
| uploaded_at | timestamp with time zone |  |  | now() |  |  |

### inv_doc_lines

浴族 yuzu · 库存与采购（增量迁移，不改动会员与储值数据） 约定： · 数量一律为整数「千分之一库存单位」(*_milli，bigint)，金额一律为整数「分」，不使用浮点数； · 单据行保存当时的单位与换算快照，物料包装变更不会改写历史； （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('inv_doc_lines_id_seq'::regclass) |  |  |
| doc_id | bigint |  |  |  | inv_docs |  |
| line_no | integer |  |  |  |  |  |
| material_id | bigint |  |  |  | materials |  |
| qty_milli | bigint |  |  |  |  | 本行生效数量（库存单位，千分之一）：收货 = 合格实收；领用/退回/耗用/报损/退货 = 数量；盘点 = 调整数（可负）；期初 = 期初数 |
| inventory_unit | text |  |  |  |  |  |
| purchase_unit | text |  |  |  |  |  |
| factor_milli | bigint |  |  |  |  |  |
| entered_qty_milli | bigint |  | 是 |  |  | 员工录入时使用的数量与单位，例如「8 箱」，用于原样展示 |
| entered_unit | text |  | 是 |  |  |  |
| delivered_milli | bigint |  | 是 |  |  | 收货 |
| rejected_milli | bigint |  | 是 |  |  |  |
| reject_reason | text |  |  | ''::text |  |  |
| price_cents | bigint |  | 是 |  |  | 每采购单位；单位：分 |
| amount_cents | bigint |  | 是 |  |  | 单位：分 |
| po_line_id | bigint |  | 是 |  | purchase_order_lines |  |
| book_milli | bigint |  | 是 |  |  | 盘点 |
| counted_milli | bigint |  | 是 |  |  |  |
| book_move_id | bigint |  | 是 |  |  | 记录账面数时该物料最后一条流水 |
| diff_reason | text |  | 是 |  |  |  |
| source_line_id | bigint |  | 是 |  | inv_doc_lines | 退回 / 退货对应原单行 |
| note | text |  |  | ''::text |  |  |
| diff_note | text |  |  | ''::text |  | v0.7.30（主线）盘点差异审批（清单 #2，docs/APPROVALS.md 第 6 节，A8 待确认）： 盘点行的「大差异」（差异超过账面的 2%，账面是 0 的有差异就算；或差异金额超过 ¥500，「库存规则」里可改）提交时要写原因： 原因类别照旧记在 diff_reason（提交时就记下，确认时可以改），说明记在新加的 diff_note（至少 2 个字，接口里核对）。 |
| batch_no | text |  | 是 |  |  |  |
| produced_on | date |  | 是 |  |  |  |
| expires_on | date |  | 是 |  |  |  |
| redeliver_milli | bigint |  |  | 0 |  | 收货拒收里供应商要补发的数量（待补，库存单位千分；不超过拒收数，8.1.51） |
| hold_milli | bigint |  |  | 0 |  | 收货里待判 / 待检、暂不入库的数量（库存单位千分；8.2.6）；验完以后合格的再做一张收货单 |
| measure | text |  | 是 |  |  | 收货的计量方式：count 按台 / 件数（整数）、weight 按重量（可有小数）、custom 自定义单位（2026-12-13）；别的单据与旧行为空 |
| shelf | text |  |  | ''::text |  | 收货行的货架位置（2026-12-07 库存入库优化）：说明这一行入库的东西放在哪的一段文字，最多 40 个字；别的单据、导入的库管入库与旧行为空 |
| measure_unit | text |  | 是 |  |  | 收货时点数用的单位（2026-12-13）：自定义单位的名称，或按重量收、库存单位不是重量单位时的重量单位（kg、斤等），最多 8 个字；按库存单位点的与旧行为空 |
| measure_factor_milli | bigint |  | 是 |  |  | 1 个 measure_unit 折合多少库存单位（千分之一库存单位，例：1 包 = 20 条 → 20000）；没有 measure_unit 的为空 |
| paper_price_cents | bigint |  | 是 |  |  | 送货单上的实际价（分 / 采购单位），只在和采购单价不一样时填；入账按 price_cents，采购确认后另开差价单 |
| paper_price_by | bigint |  | 是 |  | staff | 送货单上的价是谁填的：草稿由别人提交时，填价的人照样不能自己确认 |

### inv_docs

库存单据（期初、收货、领用、领用退回、直接耗用、报损、盘点、退供应商） （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('inv_docs_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| doc_type | text |  |  |  |  |  |
| status | text |  |  |  |  |  |
| doc_date | date |  |  |  |  |  |
| supplier_id | bigint |  | 是 |  | suppliers |  |
| purchase_order_id | bigint |  | 是 |  | purchase_orders |  |
| department_id | bigint |  | 是 |  | departments |  |
| handler | text |  |  | ''::text |  |  |
| source_doc_id | bigint |  | 是 |  | inv_docs | 退回、退货、冲销对应的原单 |
| note | text |  |  | ''::text |  |  |
| amount_cents | bigint |  |  | 0 |  | 收货货款 / 退货扣款；单位：分 |
| no_po | boolean |  |  | false |  | 直接收货：缺少采购依据 |
| client_key | uuid |  | 是 |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| submitted_by | bigint |  | 是 |  | staff |  |
| submitted_at | timestamp with time zone |  | 是 |  |  |  |
| confirmed_by | bigint |  | 是 |  | staff |  |
| confirmed_at | timestamp with time zone |  | 是 |  |  |  |
| returned_reason | text |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| price_basis | text |  |  | ''::text |  |  |
| settlement | text |  | 是 |  |  |  |
| warehouse_id | bigint |  | 是 |  | warehouses |  |
| urgent | boolean |  |  | false |  |  |
| urgent_cap_cents | bigint |  | 是 |  |  | 单位：分 |
| co_acceptor_id | bigint |  | 是 |  | staff |  |
| dept_signed_by | bigint |  | 是 |  | staff |  |
| dept_signed_at | timestamp with time zone |  | 是 |  |  |  |
| dept_sign_note | text |  | 是 |  |  |  |
| supplier_answer_by | bigint |  | 是 |  | staff |  |
| supplier_answer_at | timestamp with time zone |  | 是 |  |  |  |
| supplier_answer_date | date |  | 是 |  |  |  |
| supplier_answer_note | text |  | 是 |  |  |  |
| return_applied_cents | bigint |  | 是 |  |  | 单位：分 |
| urgent_approved_at | timestamp with time zone |  | 是 |  |  | 急采：按金额分级审批（审批中心），批了以后仓库到部门验收 |
| use_purpose | text |  | 是 |  |  |  |
| use_handler_id | bigint |  | 是 |  | staff |  |
| direct | boolean |  |  | false |  |  |
| import_id | bigint |  | 是 |  | receipt_imports |  |
| needs_contract | boolean |  |  | false |  |  |
| ledger_import_id | bigint |  | 是 |  | ledger_imports |  |
| count_locations | text[] |  |  | '{}'::text[] |  | 盘点单这次盘的库位（2026-12-09 需求 8）：物料档案的库位文字，空字符串 = 没填库位的物料；空数组 = 全部库位；别的单据为空数组 |
| arrived_on | date |  | 是 |  |  | 到货日期（8.3.12 FR-06，收货单选填）：与入库日期 doc_date 分开记；旧单为空 |
| receipt_group | uuid |  | 是 |  |  | 同一次验收一起生成的几张收货单（2026-12-12：几张采购单一起验收、逐行选仓，按采购单 × 仓拆单）记同一个值（那次的操作编号）；以前的单据与只生成一张的为空 |
| gf_delivery_id | bigint |  | 是 |  | gf_petty_deliveries | 业财法负责人自购验收指派。仅供小仓现付收货，不能单独冲销或另补采购单 |
| dept_return_id | bigint |  | 是 |  | dept_returns | 由哪张部门退库申请开出的领料退回单（没有原领料单，数量按库管实收） |
| old_stock_id | bigint |  | 是 |  | old_stock_imports | 旧货入库生成的初始库存单（只进总仓，已有库存的物料也能加）、旧货出库生成的部门领料单；库管确认即生效，领料单不用部门签收 |
| material_merge_id | bigint |  | 是 |  | material_merges | 把旧货入库新建的物料并到已有物料时生成的调出、调入单（同一个仓一出一进） |
| price_fix_of | bigint |  | 是 |  | inv_docs | 入库差价单：补的是哪张收货单的价。涨了是收货单、降了是退货单，数量都是 0，只动货款和成本 |
| dept_inbound_id | bigint |  | 是 |  | dept_inbounds | 由哪张部门入库登记开出的收货单；自己买的没有供应商，按现付，不记应付 |

### inv_issue_sources

部门领料单的来源（8.2.32 R1）：stock_check 需求单从总仓原有库存发、arrival_reissue 采购到货后补发、manual 库管手工开；一张领料单一行，只追加。没有这一行的老领料单按 manual 看

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| inv_doc_id | bigint | PK |  |  | inv_docs |  |
| source_type | text |  |  |  |  |  |
| request_id | bigint |  | 是 |  | purchase_requests |  |
| request_line_id | bigint |  | 是 |  | purchase_request_lines | 来源需求行（核库领用一张单可能对应几行，为空；逐行的在 request_line_issues） |
| receipt_doc_id | bigint |  | 是 |  | inv_docs | 来源收货单（只有到货补发有）：从收货单进来的记那一张，别的入口记这一行采购单最后一张生效的收货单 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### invoice_requests

8.0.21 开票申请（docs/FINANCE_V8021.md 第 3 节，CW-B / CW2 / CW13–CW15）与对外调用记录（docs/INTEGRATIONS_V8021.md 第 1 节）。 · invoice_requests：给客人开票（销项）的申请。来源是结账单、会员充值、协议单位回款； （建表：143_invoice_requests）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| request_no | text |  |  |  |  |  |
| source_type | text |  |  |  |  |  |
| source_id | bigint |  |  |  |  |  |
| source_no | text |  |  |  |  | 来源的单号（结账单号、充值单号、回款单号），页面上显示用 |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| title_type | text |  |  |  |  |  |
| title | text |  |  |  |  |  |
| tax_no | text |  |  | ''::text |  |  |
| email | text |  |  | ''::text |  |  |
| phone | text |  |  | ''::text |  |  |
| invoice_kind | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'requested'::text |  |  |
| invoice_no | text |  | 是 |  |  | 开出以后 |
| invoice_date | date |  | 是 |  |  |  |
| file_id | bigint |  | 是 |  | erp_files |  |
| issued_via | text |  | 是 |  |  | manual 手工开好登记；mock / 服务商名：交给服务商开的 |
| provider_ref | text |  | 是 |  |  |  |
| reject_reason | text |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| version | integer |  |  | 1 |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| requested_by | bigint |  |  |  | staff |  |
| requested_at | timestamp with time zone |  |  | now() |  |  |
| handled_by | bigint |  | 是 |  | staff |  |
| handled_at | timestamp with time zone |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| entity_id | bigint |  |  | yuzu_entity() | legal_entities |  |
| requested_via | text |  |  | 'staff'::text |  | 谁申请的：staff 前台、财务在系统里申请 / qr 客人扫柚子自己的开票码申请（8.3.35 I20）/ allinpay_qr 客人扫结账小票上的通联开票码、在通联页面自己开的（TL28，requested_by 记系统账号） |
| provider_order_no | text |  | 是 |  |  | 交给通联开时的单号（cusorderid，YZI + 日期 + 序号 + 随机尾巴，全商户唯一）；开失败重交换一个新号。客人扫通联码开的是那个码的单号（YZQ 开头） |
| provider_request | jsonb |  | 是 |  |  | 交给通联开的那一次的开票内容（金额（分）、商品行、抬头、票种、备注；不含单号），真交出去时记下；查不到原样重交时照这份交，不按后来改过的设置重算。等交的是空 |
| provider_status | text |  | 是 |  |  | 通联最近一次回的状态：ISSUE_ACCEPTED 已受理、ISSUED 已开、REVERSE_ACCEPTED 冲红已受理、REVERSED 已冲红、ISSUE_FAILED / REVERSE_FAILED 失败、none 通联没有这张；queued 等交（结账不满 15 秒）、submitted 交了还不知道通联收没收到 |
| provider_error | text |  | 是 |  |  | 通联开票失败、冲红失败的原因（通联回的，最多 200 字），财务据此改了重交、驳回或手工开 |
| provider_next_check_at | timestamp with time zone |  | 是 |  |  | 每分钟任务下次去通联查这张的时刻（交了没结果、等开好、等冲红好）；不用再查的是空 |
| reverse_reason | text |  | 是 |  |  | 冲红原因：财务作废通联开的发票时写，交通联冲红；通联回已冲红才记「已作废」（void_reason 抄这一句） |
| reverse_requested_by | bigint |  | 是 |  | staff | 谁申请的冲红 |
| reverse_requested_at | timestamp with time zone |  | 是 |  |  | 什么时候申请的冲红；有值、状态还是已开的就是「冲红中」 |

### item_recipe_lines

8.0.20 用料与配方、销售与出品扣库存（docs/ERP_V8020.md 第 2 节，JX-A / JX-B）。 · item_recipes / item_recipe_lines：价目项目的用料（零售品就是只有一行的配方），带版本——改用料 = 旧的停用、写一份新的。 （建表：128_stock_usage）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| recipe_id | bigint |  |  |  | item_recipes |  |
| material_id | bigint |  |  |  | materials |  |
| qty_milli | bigint |  |  |  |  | 一份用多少（库存单位的千分之一）；损耗率是万分比 |
| loss_bp | integer |  |  | 0 |  |  |

### item_recipes

8.0.20 用料与配方、销售与出品扣库存（docs/ERP_V8020.md 第 2 节，JX-A / JX-B）。 · item_recipes / item_recipe_lines：价目项目的用料（零售品就是只有一行的配方），带版本——改用料 = 旧的停用、写一份新的。 （建表：128_stock_usage）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| item_id | bigint |  |  |  | service_items |  |
| version | integer |  |  |  |  |  |
| status | text |  |  | 'active'::text |  |  |
| warehouse_id | bigint |  | 是 |  | warehouses | 从哪个仓扣；空 = 按规则里的默认仓 |
| note | text |  |  | ''::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| retired_by | bigint |  | 是 |  | staff |  |
| retired_at | timestamp with time zone |  | 是 |  |  |  |

### item_room_groups

唯一按摩及助浴项目分类主表（店主 2026-12-31 统一收口，MC1–MC5，docs/MASSAGE_CATEGORY_UNIFICATION.md）：全公司一份，下游（房间矩阵、对客双 APK、各店按分钟提成、券适用分类、前台点单 Tab 与快捷键、按摩礼遇、商品库归类）一律按 id 关联，改名零断链

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('item_room_groups_id_seq'::regclass) |  |  |
| name | text |  |  |  |  | 系统内统一显示的项目分类名称（1–20 个字，去首尾空格，不重名）；改名同事务同步刷新 service_items.category / catalog_category_name 只读镜像列 |
| sort_order | integer |  |  | 0 |  | 在「项目与房间」表里的先后，小的在前 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| venue_scope | text |  |  | 'room'::text |  | 三档场所属性：room 房厅可排房（进项目与房间矩阵）、pool_bath 泡池助浴（仅浴区，泡池工作台与 technician.pool 权限放行，不进房间）、bath_care 浴区护理（仅浴区，不进房间也不进泡池台） |
| guest_display_name | text |  | 是 |  |  | 选填对客展示名（1–20 个字，如系统叫「中医」对客显示「中式理疗」）；空则对客端直接显示 name |
| gift_eligible | boolean |  |  | true |  | 是否计入按摩礼遇（满额减裸票）与过夜消费门槛，默认 true |
| hotkey | text |  | 是 |  |  | 收银台与房态选项目的数字快捷键（1–9，非空唯一） |
| product_category_code | text |  |  | 'AM-99'::text |  | 对应的商品库康美类目编码（如 AM-01–AM-10 / AM-99），用于新建项目自动归档，不影响已有 SKU 编码 |

### kangmei_commission_rule_versions

康美部员工出单提成规则版本（店主 2026-12-19）：按门店只追加保存多场景规则（指定项目/分类、价格区间、出单项目数阶梯与组合模式）；rules 内金额字段单位为整数分、比例为单位万分比（rateBp）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('kangmei_commission_rule_versions_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 规则所属门店（stores.id） |
| rules | jsonb |  |  |  |  | 结构化规则 JSON（mode、baseKind、volumeCalc、itemRules、categoryRules、priceTiers、volumeTiers 等；金额单位分、比例单位万分比） |
| effective_at | timestamp with time zone |  |  | now() |  | 生效时刻（应用时钟）：结账单按结账时刻取当时生效版本，改规则不影响已结账历史 |
| note | text |  |  | ''::text |  | 本次规则修改说明（最多 100 字） |
| client_key | uuid |  | 是 |  |  | 发布规则的操作编号（幂等键）：断网或响应丢失后原样重提可查回原版本，不重复生成版本 |
| request_hash | text |  |  | ''::text |  | 原请求内容 SHA-256 摘要：同一操作编号重提时核对内容一致 |
| created_by | bigint |  | 是 |  | staff | 发布该版本的员工（staff.id） |
| created_at | timestamp with time zone |  |  | now() |  |  |

### kitchen_area_printers

餐厅第 2 批：传菜方案「区域」：桌台区域在这家店的打印机（area 为空串是「其他」），一单全部的菜合成一张；不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | stores |  |
| area | text | PK |  |  |  |  |
| device_id | bigint |  |  |  | devices |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### kitchen_item_copies

出品单下单时记下的同时出单档口（店主 2026-12-14，TS7）：这一份菜还要在哪几个档口出单、写这边做什么；只追加，退菜看出品单的状态。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('kitchen_item_copies_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| kitchen_item_id | bigint |  |  |  | kitchen_items |  |
| station_id | bigint |  |  |  | kitchen_stations |  |
| task | text |  |  | ''::text |  | 下单那一刻菜品上写的这个档口做什么（之后改菜的设置不影响已下的单） |
| created_at | timestamp with time zone |  |  | now() |  |  |

### kitchen_item_parts

② 子项出品 （建表：197_combo_parts_v8117）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('kitchen_item_parts_id_seq'::regclass) |  |  |
| kitchen_item_id | bigint |  |  |  | kitchen_items | 套餐那一张出品单（主档口看整份套餐） |
| item_id | bigint |  |  |  | service_items |  |
| name | text |  |  |  |  | 下单当时的菜名（换过的是换成的那一样）；换过的记原来是哪一样 |
| swapped_from | text |  | 是 |  |  |  |
| per_combo | integer |  |  |  |  | 每份套餐几份；这一张出品单一共几份（套餐的份数 × 每份几份） |
| quantity | integer |  |  |  |  |  |
| station_id | bigint |  |  |  | kitchen_stations | 在哪个档口做；split：与套餐的档口不一样，在那个档口的厨房屏上单独出一张子项单 |
| split | boolean |  |  |  |  |  |
| limit_taken | boolean |  |  | false |  | 下单时扣过这一样的沽清（退菜时按原份数加回） |
| status | text |  |  | 'queued'::text |  |  |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  |  |  |  |
| started_by | bigint |  | 是 |  | staff |  |
| started_at | timestamp with time zone |  | 是 |  |  |  |
| done_by | bigint |  | 是 |  | staff |  |
| done_at | timestamp with time zone |  | 是 |  |  |  |
| cancelled_by | bigint |  | 是 |  | staff |  |
| cancelled_at | timestamp with time zone |  | 是 |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| hold | boolean |  |  | false |  | 包房套餐拆分等叫（店主 2026-12-12，RS4）：这一道先不做，等服务员点「起菜」；只在单独出、待做的子项单上有（整套等叫在 kitchen_items.hold） |

### kitchen_items

S5 餐饮第一步（ROADMAP 第 10 节）：出品档口、菜品的出品档口、估清、厨房出品单（KDS）。 · 出品档口（kitchen_stations）：热菜、凉菜、主食、水吧……菜品挂在哪个档口，下单后就到哪个档口的厨房屏； （建表：022_dining）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('kitchen_items_id_seq'::regclass) |  |  |
| order_no | text |  |  |  |  | 同一次下单（同一操作编号）的出品单号，厨房按单显示 |
| bill_line_id | bigint |  |  |  | bill_lines |  |
| visit_id | bigint |  | 是 |  | visits |  |
| item_id | bigint |  | 是 |  | service_items | 菜品；手工下的临时项目（8.2.4，选了档口的手动金额）为空，菜名看账单明细 bill_lines.name |
| station_id | bigint |  |  |  | kitchen_stations |  |
| quantity | integer |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'queued'::text |  |  |
| rush_count | integer |  |  | 0 |  |  |
| rushed_at | timestamp with time zone |  | 是 |  |  |  |
| business_date | date |  |  |  |  |  |
| limit_taken | boolean |  |  | false |  | 下单时扣过估清（退菜时按原份数加回）；补录纸质单与不限量的菜为 false |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  |  |  |  |
| started_by | bigint |  | 是 |  | staff |  |
| started_at | timestamp with time zone |  | 是 |  |  |  |
| done_by | bigint |  | 是 |  | staff |  |
| done_at | timestamp with time zone |  | 是 |  |  |  |
| served_by | bigint |  | 是 |  | staff |  |
| served_at | timestamp with time zone |  | 是 |  |  |  |
| cancelled_by | bigint |  | 是 |  | staff |  |
| cancelled_at | timestamp with time zone |  | 是 |  |  |  |
| cancel_reason | text |  | 是 |  |  |  |
| table_session_id | bigint |  | 是 |  | table_sessions |  |
| deliver_to | text |  |  | ''::text |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| order_note | text |  |  | ''::text |  |  |
| deliver_room | text |  |  | ''::text |  |  |
| parts | jsonb |  |  | '[]'::jsonb |  | 出品单上的套餐内容 下单当时套餐含哪几样（[{ "name": "柠檬茶", "quantity": 1 }]，每份套餐的份数）；不是套餐的为空数组。 记快照：以后改了套餐的内容，已经下的单还是当时的 |
| hold | boolean |  |  | false |  | 8.2.30 等叫：先不做，等服务员点「起菜」（只在待做时有） |
| urgent | boolean |  |  | false |  | 8.2.30 加急：厨房屏、出品单上标出来 |
| takeaway | boolean |  |  | false |  | 8.2.30 打包：厨房屏、出品单上标出来 |
| served_qty | integer |  |  | 0 |  | 8.2.30 分次上菜：出餐以后已经先上了几份；上齐了状态改成已上菜 |
| buffet_session_id | bigint |  | 是 |  | table_sessions | 自助桌上另收费的酒水（账记在 visit_id 那位客人手牌上）：是哪次自助开台点的，送到那次开台现在的桌。自助菜品看 table_session_id，别的出品单为空 |

### kitchen_pass_printers

餐厅第 2 批：传菜方案「传菜口」：总档口（没有上级的档口）在这家店的传菜口打印机，出一样的总单；不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | stores |  |
| station_id | bigint | PK |  |  | kitchen_stations |  |
| device_id | bigint |  |  |  | devices |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### kitchen_pass_settings

餐厅第 2 批：这家店的传菜方案（none 不出传菜单 / pass 传菜口 / area 区域）；没有这一行的按不出；切换只影响之后下的单；不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | stores |  |
| mode | text |  |  |  |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| version | integer |  |  | 0 |  | 每存一次加 1：存的时候带页面看到的版本，对不上的拒绝（别人先存了，或之前没收到结果的那次后到） |
| op_key | uuid |  | 是 |  |  | 最近一次保存的操作编号：同一编号原样重提按存好了算，内容不同拒绝 |

### kitchen_rushes

菜品 SKU 表第 2 批 2c：每一次催菜（带操作编号，同一个编号原样重提返回原来的结果、不多打催单小单）；只追加；不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('kitchen_rushes_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| kitchen_item_id | bigint |  |  |  | kitchen_items |  |
| client_key | uuid |  |  |  |  | 催菜的操作编号：同一个编号原样重提返回原来的结果，用在别的出品单上拒绝 |
| slips | integer |  | 是 |  |  | 这次补打了几张催单小单（厨房屏关着、餐厅的菜）；厨房屏开着或水吧果吧的为空 |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### kitchen_station_printers

餐厅第 1 批：档口在这家店的出单打印机（小票机，本店的设备）；没有这一行的不出纸单，照旧看屏；不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | stores |  |
| station_id | bigint | PK |  |  | kitchen_stations |  |
| device_id | bigint |  |  |  | devices |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### kitchen_stations

S5 餐饮第一步（ROADMAP 第 10 节）：出品档口、菜品的出品档口、估清、厨房出品单（KDS）。 · 出品档口（kitchen_stations）：热菜、凉菜、主食、水吧……菜品挂在哪个档口，下单后就到哪个档口的厨房屏； （建表：022_dining）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('kitchen_stations_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| outlet | text |  | 是 |  |  | 属于哪一处：restaurant 餐厅 / water 水吧 / fruit 果吧（菜品 SKU 表 SM1）；空 = 照名字推断（带「水吧」「果吧」的算那一处，别的算餐厅） |
| parent_id | bigint |  | 是 |  | kitchen_stations |  |

### kitchen_ticket_prints

餐厅第 1 批：厨房单的每一次打印（第一次 / 缺纸回补 / 上次没打完自动重打 / 人点的补打），只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('kitchen_ticket_prints_id_seq'::regclass) |  |  |
| ticket_id | bigint |  |  |  | kitchen_tickets |  |
| job_id | bigint |  |  |  | device_jobs |  |
| reason | text |  |  |  |  |  |
| created_by | bigint |  | 是 |  | staff | 人点的补打记是谁；系统自己排的（第一次、缺纸回补、自动重打）为空 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### kitchen_tickets

餐厅第 1、2 批：要打的厨房单（独立档口一单一张、总单、分档口一道菜一张、传菜口总单、区域整单、退菜加急起菜的小单），下单（或退菜、加急、起菜）的事务里登记、派发任务交给打印机；不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('kitchen_tickets_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| order_no | text |  |  |  |  | 出品单号（kitchen_items.order_no），打的时候按它与档口现读出品单 |
| station_id | bigint |  | 是 |  | kitchen_stations |  |
| business_date | date |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  |  |  |  |
| dismissed_by | bigint |  | 是 |  | staff |  |
| dismissed_at | timestamp with time zone |  | 是 |  |  | 有人点了「不用打了」（厨房已照屏做了），只能记一次 |
| dismissed_key | uuid |  | 是 |  |  | 「不用打了」的操作编号：同一个编号原样重提照样成功，用在别的厨房单拒绝 |
| kind | text |  |  | 'station'::text |  |  |
| route | text |  |  | 'station'::text |  |  |
| station_ids | bigint[] |  | 是 |  |  |  |
| item_id | bigint |  | 是 |  | service_items |  |
| kitchen_item_id | bigint |  | 是 |  | kitchen_items |  |
| area | text |  | 是 |  |  |  |
| ref_ticket_id | bigint |  | 是 |  | kitchen_tickets |  |
| change_kind | text |  | 是 |  |  |  |
| change_lines | jsonb |  | 是 |  |  |  |
| change_note | text |  | 是 |  |  |  |
| device_id | bigint |  | 是 |  | devices | 小单（kind = change）打到哪台：登记时原单实际交出去过的打印机（ZB17）；别的厨房单为空，按路线现查本店配的 |

### kitchen_waste

8.4.5 厨房损耗：剩菜（含自助餐收档剩下的）、变质、做坏掉了、客人退回、过期；只追加，当天记错的作废一次（扣的料一起冲回）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('kitchen_waste_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| client_key | uuid |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| item_id | bigint |  | 是 |  | service_items |  |
| material_id | bigint |  | 是 |  | materials |  |
| tray_id | bigint |  | 是 |  | buffet_trays |  |
| prep_batch_id | bigint |  | 是 |  | prep_batches |  |
| name | text |  |  |  |  | 记的那一刻的名字（菜名、物料名、托盘名、备菜名） |
| qty_milli | bigint |  |  |  |  | 数量的千分之一：菜品、托盘、备菜按份，原料按库存单位 |
| unit | text |  |  |  |  | 记的那一刻的单位（份、斤、瓶……） |
| warehouse_id | bigint |  | 是 |  | warehouses |  |
| staff_id | bigint |  |  |  | staff |  |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| void_reason | text |  | 是 |  |  |  |

### ledger_entries

余额流水：唯一的记账来源，每笔余额变化一行 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ledger_entries_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| entry_type | text |  |  |  |  |  |
| recharge_id | bigint |  | 是 |  | recharges |  |
| consumption_id | bigint |  | 是 |  | consumptions |  |
| reversal_id | bigint |  | 是 |  | reversals |  |
| doc_no | text |  |  |  |  |  |
| principal_delta | bigint |  |  |  |  |  |
| bonus_delta | bigint |  |  |  |  |  |
| principal_after | bigint |  |  |  |  |  |
| bonus_after | bigint |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| operator_id | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| expiry_id | bigint |  | 是 |  | bonus_expiries | 余额流水：新增「赠金过期」（只减赠金）；过期由系统处理，没有经办员工 |
| opening_id | bigint |  | 是 |  | opening_balances | 余额流水：「期初导入」只增不减，「期初作废」只减不增；都指向期初明细 |
| member_refund_id | bigint |  | 是 |  | member_refunds |  |
| member_merge_id | bigint |  | 是 |  | member_merges |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### ledger_imports

8.1.20 出入库台账（docs/ERP_V8120.md，PENDING_DECISIONS「8.1.20」LD1–LD10）： 「库管入库」页右上角的「导入出入库台账 / 导出台账 / 下载模板」，模板换成门店的《仓库出入库记录》格式（一种物料一行，按月记入库、出库）。 物料档案加「库位」； （建表：200_ledger_imports）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ledger_imports_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  |  |
| file_sha256 | text |  |  |  |  |  |
| file_name | text |  |  |  |  |  |
| row_count | integer |  |  |  |  |  |
| receipt_count | integer |  |  |  |  |  |
| issue_count | integer |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### legal_entities

8.0.22 多门店：公司主体、门店、员工挂门店、门店设置、会话的当前门店（docs/MULTISTORE_V8022.md 第 1–4 节，MD-A / MD-C）。 只有一家店时与现在完全一样：现有数据都归「本店」（编号 1）与「本公司」（编号 1）；本店不设门店上下文。 （建表：153_stores）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('legal_entities_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| tax_no | text |  |  | ''::text |  |  |
| address_phone | text |  |  | ''::text |  |  |
| bank_name | text |  |  | ''::text |  |  |
| bank_account | text |  |  | ''::text |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### linen_doc_lines

8.0.20 布草洗涤（docs/ERP_V8020.md 第 4 节，JX-E / JX6 / JX11）：布草品类、送洗 / 收回 / 新增 / 报废四种单据。 （建表：138_linen）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| doc_id | bigint |  |  |  | linen_docs |  |
| item_id | bigint |  |  |  | linen_items |  |
| qty | integer |  |  |  |  | 新增、送洗、报废：数量；收回：完好收回的件数 |
| damaged_qty | integer |  |  | 0 |  |  |
| lost_qty | integer |  |  | 0 |  |  |
| price_cents | integer |  |  | 0 |  | 单位：分 |
| amount_cents | bigint |  |  | 0 |  | 单位：分 |

### linen_docs

8.0.20 布草洗涤（docs/ERP_V8020.md 第 4 节，JX-E / JX6 / JX11）：布草品类、送洗 / 收回 / 新增 / 报废四种单据。 （建表：138_linen）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| doc_no | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| supplier_id | bigint |  | 是 |  | suppliers | 洗涤厂（供应商档案）：送洗、收回必填 |
| doc_date | date |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| amount_cents | bigint |  |  | 0 |  | 单位：分 |
| status | text |  |  | 'confirmed'::text |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  | 原请求的摘要：同一个操作编号、内容不同的拒绝 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |

### linen_items

8.0.20 布草洗涤（docs/ERP_V8020.md 第 4 节，JX-E / JX6 / JX11）：布草品类、送洗 / 收回 / 新增 / 报废四种单据。 （建表：138_linen）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| name | text |  |  |  |  |  |
| total_qty | integer |  |  | 0 |  |  |
| at_laundry_qty | integer |  |  | 0 |  |  |
| wash_price_cents | integer |  |  | 0 |  | 单位：分 |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### location_events

位置事件（只追加）：谁、在哪、怎么知道的、什么时候 （建表：035_locations）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('location_events_id_seq'::regclass) |  |  |
| visit_id | bigint |  | 是 |  |  | 谁：在店客人（来访）或技师 |
| technician_id | bigint |  | 是 |  |  |  |
| tag_code | text |  | 是 |  |  | 当时的手牌号（客人换牌后，旧事件里仍是当时那张） |
| kind | text |  |  |  |  | 在某处 / 离开某处、去向不明（退房、没设休息区时下钟）/ 离店（客人结账、撤销来访；技师下牌） |
| floor_id | bigint |  | 是 |  |  |  |
| zone_id | bigint |  | 是 |  |  |  |
| space_id | bigint |  | 是 |  |  |  |
| source | text |  |  |  |  | 怎么知道的：刷卡、定位上报（第二级预留）、发牌、消费、开房、换房、退房、上钟、换服务的房间、下钟、技师上牌 / 下牌、结账、撤销来访 |
| ref_type | text |  | 是 |  |  | 哪条业务单据：来访、账单明细、入住单、钟单、结账单 |
| ref_id | bigint |  | 是 |  |  |  |
| reader_id | bigint |  | 是 |  |  |  |
| at | timestamp with time zone |  |  |  |  | 发生时刻（刷卡时刻、业务时刻）与写入时刻 |
| recorded_at | timestamp with time zone |  |  | now() |  |  |
| applied | boolean |  |  |  |  | 生效：比这个人最近一次位置还早的（迟到的刷卡）只记事件、不改当前位置与轨迹 |
| op_key | uuid |  | 是 |  |  | 上报的操作编号与内容摘要：同一个编号原样重发返回原结果、不重复记（业务动作推导的为空） |
| op_hash | text |  | 是 |  |  |  |
| x_mm | integer |  | 是 |  |  | 第二级精确定位预留（UWB、蓝牙信标）：底图坐标（毫米）、精度（毫米）、设备编号；第一级为空 |
| y_mm | integer |  | 是 |  |  |  |
| accuracy_mm | integer |  | 是 |  |  |  |
| device_id | text |  | 是 |  |  |  |
| staff_id | bigint |  | 是 |  |  | 经办人：业务动作的操作员、模拟刷卡的人或设备桥的账号 |

### location_readers

刷卡点：读卡器装在哪（区域或空间，二选一） （建表：035_locations）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('location_readers_id_seq'::regclass) |  |  |
| code | text |  |  |  |  | 编号：读卡器上贴的号或设备序列号（大写字母、数字、横线） |
| name | text |  |  |  |  |  |
| zone_id | bigint |  | 是 |  | zones |  |
| space_id | bigint |  | 是 |  | spaces |  |
| note | text |  |  | ''::text |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  | 版本号：每次修改加 1；页面提交读到的版本号，对不上就拒绝 |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### location_tracks

轨迹段：同一个地方连续的事件并成一段（进入—离开）；每人最多一段没结束 （建表：035_locations）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('location_tracks_id_seq'::regclass) |  |  |
| visit_id | bigint |  | 是 |  |  |  |
| technician_id | bigint |  | 是 |  |  |  |
| floor_id | bigint |  |  |  |  |  |
| zone_id | bigint |  | 是 |  |  |  |
| space_id | bigint |  | 是 |  |  |  |
| entered_at | timestamp with time zone |  |  |  |  | 进入：这一段的第一条事件 |
| first_event_id | bigint |  |  |  | location_events |  |
| last_at | timestamp with time zone |  |  |  |  | 这一段最近的一条事件与事件数（第二级来了事件更密，段还是按进入—离开） |
| last_event_id | bigint |  |  |  | location_events |  |
| event_count | integer |  |  | 1 |  |  |
| left_at | timestamp with time zone |  | 是 |  |  | 离开：换到别处、离开、离店的那一条事件；还在这里为空 |
| end_event_id | bigint |  | 是 |  | location_events |  |

### locker_sync_states

衣柜锁与泰格 V4.0 后台的双向同步与对账状态（店主 2026-12-27，docs/LOCKERS_V8149.md 第 9 节）：每张衣柜手牌最多一行，单柜按 desired_seq 串行收敛，防开牌/离场异步乱序并支持定时对账重试；没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| tag_id | bigint | PK |  |  | hand_tags | 关联手牌编号（hand_tags.id），一牌一柜主键 |
| store_id | bigint |  |  |  | stores | 门店编号（显式写入，不设默认值，防多门店跨店同步） |
| tag_code | text |  |  |  |  | 手牌/衣柜号快照（如 A8060、9058） |
| desired_mode | text |  | 是 |  |  | 柚子期望下发给泰格的衣柜模式：in 进场解锁（手牌可开柜）、free 空闲关锁（手牌不可开柜）、consumption 消费禁开（手牌暂不可开柜） |
| desired_seq | bigint |  |  | 0 |  | 单柜目标状态递增版本号：用于防异步乱序覆盖，仅当回写时版本仍一致才标 synced |
| desired_source | text |  | 是 |  |  | 最近一次触发同步或清洁状态的业务来源（checkin / swap_in / swap_out / checkout / team_leave / pay_by_leave / cancel / manual / cleaned / dirty） |
| desired_reason | text |  | 是 |  |  | 最近一次同步说明或人工操作原因 |
| desired_at | timestamp with time zone |  | 是 |  |  | 最近一次产生目标模式的时刻 |
| applied_mode | text |  | 是 |  |  | 最近一次确认泰格已生效的衣柜模式（in / free / consumption） |
| sync_status | text |  |  | 'idle'::text |  | 下发同步状态：idle 未下发 / pending 待下发 / synced 已同步 / failed 下发失败 / uncertain 结果待确认 |
| last_attempt_at | timestamp with time zone |  | 是 |  |  | 最近一次尝试调用柜锁桥的时刻 |
| synced_at | timestamp with time zone |  | 是 |  |  | 最近一次确认同步成功的时刻 |
| last_error | text |  | 是 |  |  | 最近一次失败或待确认的错误说明 |
| retry_count | integer |  |  | 0 |  | 当前目标版本连续重试次数（用于指数退避） |
| next_retry_at | timestamp with time zone |  | 是 |  |  | 下次后台补偿重试的最早时刻 |
| remote_mode | text |  | 是 |  |  | 泰格后台最近回报的锁具运行模式：free 空闲 / in 进场 / consumption 消费 / out 离场 |
| remote_run_status | text |  | 是 |  |  | 泰格后台最近回报的硬件运行状态：ok 正常 / comm_fault 通讯故障 / lock_fault 锁具异常 |
| remote_sell_status | text |  | 是 |  |  | 泰格后台最近回报的柜售卖状态：unsold 未售卖 / sold 已售卖 / forbidden 禁用 |
| remote_hand_status | text |  | 是 |  |  | 泰格后台最近回报的手牌状态：absent 无手牌 / present 有手牌 |
| remote_card_uid | text |  | 是 |  |  | 泰格后台最近回报的该柜绑定手牌芯片号（转大写，用于与 hand_tags.card_uid 对账） |
| remote_reported_at | timestamp with time zone |  | 是 |  |  | 最近一次收到泰格主动推送或主动拉取状态的时刻 |
| updated_at | timestamp with time zone |  |  | now() |  | 本行最近更新时间 |

### marketing_cost_params

8.0.4 会员体系整改（docs/MEMBERSHIP_V804.md）： · 第 9.1 节 买一赠一券：券模板加种类 bogo——买的项目 buy_item_id，赠的项目沿用 exchange_item_id； 可选的赠品出库设置（物料、每份出库数量、出哪个仓）； （建表：089_coupon_campaigns）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| benefit_id | bigint | PK |  |  | benefits |  |
| unit_cost | bigint |  |  |  |  | 服务类权益每登记一次按多少钱测算（分） |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### massage_unlock_cards

对客按摩下单的员工固定权限卡（2026-12-19）：按门店绑定固定 IC 卡芯片号，仅用于包房按摩 / 休息按摩 APK 下单前员工二次确认解锁，与 CQ4 收银台快捷授权独立；与手牌、技师工牌、权限卡芯片互斥

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('massage_unlock_cards_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| staff_id | bigint |  |  |  | staff |  |
| card_uid | text |  |  |  |  | 权限卡芯片号（大写字母与数字 4–32 位），同一门店在用卡片唯一 |
| label | text |  |  | ''::text |  | 卡片备注名称（如「康美解锁卡1号」，最多 40 字） |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| revoked_by | bigint |  | 是 |  | staff |  |
| revoked_at | timestamp with time zone |  | 是 |  |  |  |

### master_hand_tags

前厅万能卡手牌分类（2026-12-21）：按门店维护，权限可开启全部锁柜（衣物柜、VIP 柜、手机柜等），与普通客人手牌 hand_tags 隔离、不参与发牌计费；芯片号与手牌、技师工牌、权限卡全局互斥，支持软删除

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('master_hand_tags_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| code | text |  |  |  |  | 万能卡编号（大写字母、数字、下划线或短横线，1–16 位，如 M01），同门店未删除唯一 |
| name | text |  |  | ''::text |  | 万能卡名称或用途备注（最多 40 字，如「值班经理万能卡」） |
| card_uid | text |  | 是 |  |  | 录入的 IC/NFC 芯片号（大写字母与数字 4–32 位），同门店未删除唯一，与客人手牌等全局互斥 |
| holder_staff_id | bigint |  | 是 |  | staff | 当前保管人（员工编号，可空） |
| active | boolean |  |  | true |  | 是否启用（停用后拒绝刷卡开锁并记入独立日志） |
| deleted_at | timestamp with time zone |  | 是 |  |  |  |
| deleted_by | bigint |  | 是 |  | staff |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### master_tag_logs

万能卡手牌独立操作使用日志（2026-12-21，只追加）：单独记录万能卡刷开全部锁柜、远程开柜、发卡器写卡同步与卡片维护操作，支持硬件柜锁桥与前台刷卡实时入库与长轮询推送

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('master_tag_logs_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| master_tag_id | bigint |  |  |  | master_hand_tags |  |
| master_code | text |  |  | ''::text |  | 操作时万能卡编号快照 |
| master_name | text |  |  | ''::text |  | 操作时万能卡名称快照 |
| card_uid | text |  | 是 |  |  | 涉及的芯片号快照 |
| event_type | text |  |  |  |  | 事件类型：locker_swipe_open（刷开锁柜）/ locker_remote_open（远程开柜）/ card_sync（写卡同步）/ card_created（新增）/ card_updated（修改）/ card_uid_changed（芯片号变更）/ card_deleted（删除） |
| locker_kind | text |  | 是 |  |  | 锁柜类型：clothes（衣物柜/VIP柜）/ phone（手机柜）/ other（其他柜） |
| locker_code | text |  | 是 |  |  | 开启的锁柜号（如 A001、P003） |
| locker_zone | text |  | 是 |  |  | 衣物柜分区快照（male / female / child） |
| locker_tag_id | bigint |  | 是 |  | hand_tags |  |
| visit_id | bigint |  | 是 |  | visits |  |
| visit_no | text |  | 是 |  |  |  |
| source | text |  |  | 'web'::text |  | 来源：bridge（柜锁桥实时上报）/ reader（前台刷卡器）/ web（后台或前台页面）/ mock（模拟硬件） |
| result | text |  |  | 'ok'::text |  | 结果：ok（成功）/ failed（失败或被拒）/ uncertain（结果待确认） |
| reason | text |  |  | ''::text |  | 操作原因或说明（最多 200 字） |
| operator_id | bigint |  | 是 |  | staff |  |
| holder_name | text |  |  | ''::text |  | 操作时万能卡保管人姓名快照 |
| event_key | uuid |  | 是 |  |  | 幂等事件编号（柜锁桥实时回调与前台开锁防重复记录） |
| happened_at | timestamp with time zone |  |  | now() |  | 实际刷卡或操作发生时间 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| business_date | date |  |  |  |  | 所属营业日 |
| detail | jsonb |  |  | '{}'::jsonb |  |  |

### material_categories

物品小类与管法（docs/DEPT_ASSETS.md 第 2.1 节）：编码四位，前两位是大类；停用的不再给新物料选，已归类的照旧认得。不能删

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('material_categories_id_seq'::regclass) |  |  |
| code | text |  |  |  |  | 小类编码，四位数字，前两位是大类编码；新 SKU 的编码 = 它 + 四位流水号，共 8 位（1144 之前是六位流水、共 10 位） |
| major_name | text |  |  |  |  | 大类名称；同一个大类编码下的各行一样 |
| name | text |  |  |  |  |  |
| definition | text |  |  | ''::text |  | 具体释义，门店导入自己的分类表时带进来 |
| contents | text |  |  | ''::text |  | 包含内容，选小类时显示 |
| manage_mode | text |  |  |  |  | 怎么管：consume 消耗（填耗用）/ durable 耐用（只报损）/ goods 商品（卖出自动扣）/ linen 布草（走布草洗涤） |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### material_images

物料的商品图（8.1.50 采购商城）：每样物料最多 6 张，sort_no=1 是封面；图片本身在 erp_images。物料主档里整组换（删了重写），改动记审计 material_images

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| material_id | bigint | PK |  |  | materials |  |
| sort_no | integer | PK |  |  |  | 第几张（1–6），1 是封面 |
| image_id | bigint |  |  |  | erp_images | 图片（erp_images，scope=general） |

### material_import_reverts

哪次「全部覆盖」被退回了（店主 2026-12-27，docs/ERP_V11.md 第 4.8 节）：谁、几点、退了什么；一次导入只能退一次，只追加。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('material_import_reverts_id_seq'::regclass) |  |  |
| import_id | bigint |  |  |  | material_import_snapshots |  |
| result | jsonb |  |  |  |  | 退回的结果：恢复启用、改回原样、停用了几样，没退的是哪几样、为什么 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### material_import_snapshots

物料「全部覆盖」导入留的底（店主 2026-12-27，docs/ERP_V11.md 第 4.8 节）：退回时照它改回去；只追加。里面的参考价单位分、数量千分之一

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| import_id | bigint | PK |  |  | erp_imports |  |
| before_rows | jsonb |  |  |  |  | 按表更新、真有变化的物料，改之前的资料（每样一个对象，带物料编号 id；参考价 refPriceCents 单位分） |
| after_rows | jsonb |  |  |  |  | 同上，这次导入改完的样子，和 before_rows 一一对应；退回时和现在的资料比，后来又改过的不动 |
| deactivated_ids | bigint[] |  |  | '{}'::bigint[] |  | 表里没有、这次停用的物料编号 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### material_merges

旧货入库新建的物料并到已有物料的记录（只追加）：一样只能并一次，并完停用

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('material_merges_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| client_key | uuid |  |  |  |  |  |
| from_id | bigint |  |  |  | materials |  |
| into_id | bigint |  |  |  | materials |  |
| moved_milli | bigint |  |  |  |  | 一共转过去多少（总仓加各部门小仓，库存单位，千分之一） |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### material_places

某个仓的某样东西放在哪些位置：只作标注，换位置直接改，不开单、不动结存

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| warehouse_id | bigint | PK |  |  | warehouse_places, warehouses |  |
| material_id | bigint | PK |  |  | materials |  |
| place_id | bigint | PK |  |  | warehouse_places |  |
| par_milli | bigint |  | 是 |  |  | 应放数量（库存单位的千分之一），只作参考，不随领用增减；空 = 没填 |
| receive_here | boolean |  |  | false |  | 来货先放这里：一样东西在一个仓最多标一处 |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### material_price_changes

成本卡系统第二批（2026-12-06）原料价格浮动流水：物料折算单价每变一次一条（initial 起点 / ref_price 改参考价 / avg_cost 入库改了平均成本）；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('material_price_changes_id_seq'::regclass) |  |  |
| material_id | bigint |  |  |  | materials |  |
| kind | text |  |  |  |  |  |
| old_cost_e4 | bigint |  | 是 |  |  | 变之前的折算单价：每库存单位 1/10000 分；之前还没有成本为空 |
| new_cost_e4 | bigint |  | 是 |  |  | 变之后的折算单价：每库存单位 1/10000 分；变成没有成本为空 |
| old_ref_cents | bigint |  | 是 |  |  | 变之前的参考价（分，每采购单位） |
| new_ref_cents | bigint |  | 是 |  |  | 变之后的参考价（分，每采购单位） |
| changed_by | bigint |  | 是 |  | staff |  |
| op_key | uuid |  | 是 |  |  |  |
| changed_at | timestamp with time zone |  |  | now() |  |  |

### materials

浴族 yuzu · 库存与采购（增量迁移，不改动会员与储值数据） 约定： · 数量一律为整数「千分之一库存单位」(*_milli，bigint)，金额一律为整数「分」，不使用浮点数； · 单据行保存当时的单位与换算快照，物料包装变更不会改写历史； （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('materials_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| category | text |  |  | ''::text |  |  |
| specification | text |  |  | ''::text |  |  |
| inventory_unit | text |  |  |  |  |  |
| decimals | smallint |  |  | 0 |  | 库存单位允许的小数位：0 = 只能整数（双、瓶、桶），最多 3 位（kg 等） |
| purchase_unit | text |  |  |  |  |  |
| purchase_factor_milli | bigint |  |  |  |  | 1 个采购单位 = 多少库存单位（千分之一精度），例如 1 箱 = 100 双 → 100000 |
| ref_price_cents | bigint |  | 是 |  |  | 参考价，按采购单位；单位：分 |
| default_supplier_id | bigint |  | 是 |  | suppliers |  |
| low_stock_milli | bigint |  | 是 |  |  | 人工设定的低库存提醒阈值 |
| tracked | boolean |  |  | true |  | false = 候选物料，不产生库存流水 |
| active | boolean |  |  | true |  |  |
| stock_milli | bigint |  |  | 0 |  |  |
| last_move_id | bigint |  | 是 |  |  | 盘点时据此判断账面是否又有变动 |
| note | text |  |  | ''::text |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| cover_days | integer |  | 是 |  |  | 按可用天数提醒（#22） |
| counter_use | boolean |  |  | false |  |  |
| weighed | boolean |  |  | false |  |  |
| expiry_tracked | boolean |  |  | false |  |  |
| shelf_life_days | integer |  | 是 |  |  |  |
| avg_cost_e4 | bigint |  |  | 0 |  |  |
| cost_estimated | boolean |  |  | true |  |  |
| replenish_mode | text |  |  | 'auto'::text |  |  |
| replenish_rev | integer |  |  | 0 |  | 补货方式的版本号：每改一次加一。页面改补货方式时带上看到的版本号，对不上拒绝—— 没等到回音的旧请求晚到时，只要这之后补货方式被改过（哪怕改走又改回原来的值）就不会生效。 |
| location | text |  |  | ''::text |  |  |
| barcode | text |  | 是 |  |  | 对外条形码（8.3.12 FR-05）：商城等外部渠道用，4–32 位字母、数字或横线；与内部编码 code 指同一样物料，不能重复，不填为空 |
| import_id | bigint |  | 是 |  | erp_imports | 批量导入建的物料记着是哪一次导入（8.3.14 FR-04）；手工建的为空 |
| low_stock_remind_at | text |  | 是 |  |  | 低库存提醒时间（8.3.16 FR-09）：HH:MM = 每天这个时间提醒，空 = 实时 |
| expiry_remind_days | integer |  | 是 |  |  | 保质期提前几天提醒（8.3.16 FR-10）：空 = 按全店默认（门店规则的临期天数） |
| old_stock_id | bigint |  | 是 |  | old_stock_imports | 由哪次旧货入库建的；正常建档的为空。有值而且小类、参考价、默认供应商没填齐的，就是「待补资料」 |
| old_stock_key | text |  | 是 |  |  | 旧货入库时库管写的名称与规格（去掉空格括号、统一大小写）：改名、合并以后，同一份表再录一次照样认得出 |
| merged_into_id | bigint |  | 是 |  | materials | 并到了哪一样物料；并过的停用、结存为零，不能再启用或收发 |
| category_id | bigint |  | 是 |  | material_categories | 归到哪个小类（material_categories）；空 = 还没归类。归类后文字分类 category 写成「大类/小类」 |
| manage_mode | text |  | 是 |  |  | 这一样单独改的管法，空 = 照小类的；都没有按消耗。读的时候用 manageModeSql，不自己拼 |
| former_codes | text[] |  |  | '{}'::text[] |  | 换过的旧编码：按旧编码照样搜得到、导入也认得，不再发给别的物料 |
| request_free_days | integer |  | 是 |  |  | 这一样申购多少天的用量以内不用审批；空 = 照采购规则里的免审批天数 |
| brand | text |  |  | ''::text |  | 品牌（选填）；名称、规格一样，品牌不同的是两样 |
| issue_unit | text |  |  | ''::text |  | 领用单位：部门领用时习惯说的单位，如「升」；空 = 按库存单位领 |
| issue_factor_milli | bigint |  |  | 1000 |  | 领用换算：1 个领用单位合多少库存单位，单位千分之一；领用单位空着时是 1000（即 1） |

### meal_entries

8.2.8 餐厅入口刷手牌登记进餐：同一来访同一营业日同一餐段一条（那一行餐费作废了的可以重新登记）；含餐的那一行餐费自动折成 0，裸票照价收；只追加。金额单位分

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('meal_entries_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| visit_id | bigint |  |  |  | visits |  |
| business_date | date |  |  |  |  |  |
| period | text |  |  |  |  | 餐段：breakfast 早餐 / lunch 午餐 / dinner 晚餐 / supper 夜宵（时间与价钱在餐饮规则里） |
| kind | text |  |  |  |  | included 含餐抵扣（餐费折成 0）/ paid 裸票照价收 / ticket 随门票结（1206-07：那一行折成 0，结账时按定出来的票含不含另收「随票餐费」） |
| price | bigint |  |  |  |  | 这一餐段的餐费（分，记在那一行明细上的原价） |
| line_id | bigint |  |  |  | bill_lines | 记在手牌上的那一行餐费明细 |
| client_key | uuid |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  |  |  |  |

### member_card_deposits

会员卡押金台账（只追加） 收：建档选实体卡、给没有押金的会员发卡时；退：退卡（卡丢了没卡可退的也在这里退）。挂失不退，补卡沿用原来的押金。 「其他」方式收的要写明收的是什么；退的写原因；非现金退的登记退款单号（服务端核对） （建表：192_member_cards_v8115）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_card_deposits_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| member_id | bigint |  |  |  | members |  |
| card_id | bigint |  | 是 |  | member_cards | 收：发的那张卡；退：退回的那张卡（卡丢了没卡可退的为空） |
| kind | text |  |  |  |  |  |
| method | text |  |  |  |  |  |
| amount | integer |  |  |  |  |  |
| ref | text |  |  | ''::text |  |  |
| reason | text |  | 是 |  |  |  |
| shift_id | bigint |  | 是 |  | shifts |  |
| business_date | date |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  | 操作编号：收的记建档 / 发卡那一次的编号，退的记退卡那一次的编号 |
| request_hash | text |  |  |  |  |  |

### member_card_returns

退卡记录 一次退卡一行：退回哪张卡（卡丢了没卡可退的为空）、退了多少押金（没押金的为 0，这时没有押金台账的行） （建表：192_member_cards_v8115）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_card_returns_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| card_id | bigint |  | 是 |  | member_cards |  |
| deposit_id | bigint |  | 是 |  | member_card_deposits |  |
| amount | integer |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |

### member_cards

v0.7.28 ⑦（主线）：会员实体卡——发卡、刷卡找会员、挂失、补卡（设计见 docs/SCHEDULE_FINISH.md 第 8 节，N8 待确认）。 · member_cards：一张实体卡一行。卡号是读卡器读到的号（或手输），规整成大写数字字母； （建表：057_member_cards）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_cards_id_seq'::regclass) |  |  |
| card_no | text |  |  |  |  |  |
| member_id | bigint |  |  |  | members |  |
| status | text |  |  | 'active'::text |  |  |
| issued_by | bigint |  |  |  | staff |  |
| issued_at | timestamp with time zone |  |  | now() |  |  |
| replaces_id | bigint |  | 是 |  | member_cards | 补卡：换下的那一张（挂失的、损坏的） |
| note | text |  |  | ''::text |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| ended_by | bigint |  | 是 |  | staff | 挂失、换下：谁、什么时候、为什么 |
| ended_at | timestamp with time zone |  | 是 |  |  |  |
| end_reason | text |  | 是 |  |  |  |

### member_grade_events

状态变化记录：每一次档阶或会籍变化一条，只追加。to_* 与 cycle_* 是变化之后的状态；会员当前状态 = 最后一条的结果（自检核对） （建表：040_membership_v2）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_grade_events_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| kind | text |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| from_grade | smallint |  |  |  |  |  |
| from_tier | smallint |  | 是 |  |  |  |
| to_grade | smallint |  |  |  |  |  |
| to_tier | smallint |  | 是 |  |  |  |
| cycle_start | date |  | 是 |  |  |  |
| cycle_end | date |  | 是 |  |  |  |
| grace_until | date |  | 是 |  |  |  |
| cycle_spend | bigint |  |  | 0 |  | 当时的周期净储值消费（分）；上线定档、期初导入、充值升档另记当时的累计充值 |
| rolling_recharge | bigint |  | 是 |  |  |  |
| recharge_id | bigint |  | 是 |  | recharges |  |
| consumption_id | bigint |  | 是 |  | consumptions |  |
| staff_id | bigint |  | 是 |  | staff | 经办人；空 = 系统自动 |
| reason | text |  |  | ''::text |  |  |
| client_key | uuid |  | 是 |  |  | 手动调整的操作编号（没收到结果再提交返回原来那条） |
| created_at | timestamp with time zone |  |  | now() |  |  |
| member_refund_id | bigint |  | 是 |  | member_refunds |  |
| member_merge_id | bigint |  | 是 |  | member_merges |  |

### member_history_imports

v0.7.28 ⑩（主线）：旧 EBC 逐笔流水只读导入（N12，设计见 docs/SCHEDULE_FINISH.md 第 11 节）。 · 旧系统（EBC）导出的会员逐笔流水（充值、消费、赠送、退款、调整……）按模板导入两张只读表，会员详情「旧系统流水」里看； （建表：060_member_history）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_history_imports_id_seq'::regclass) |  |  |
| import_no | text |  |  |  |  |  |
| client_key | uuid |  | 是 |  |  | 页面上的「确认导入」带操作编号：同一编号重提返回第一次的结果 |
| source | text |  |  |  |  |  |
| file_name | text |  |  | ''::text |  |  |
| file_sha256 | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| total_rows | integer |  |  |  |  | 文件里的数据行、导入的行、认不出会员没导入的行、涉及几位会员 |
| imported_rows | integer |  |  |  |  |  |
| skipped_rows | integer |  |  |  |  |  |
| member_count | integer |  |  |  |  |  |
| first_at | timestamp with time zone |  | 是 |  |  |  |
| last_at | timestamp with time zone |  | 是 |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| status | text |  |  | 'active'::text |  |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| void_reason | text |  | 是 |  |  |  |

### member_history_rows

v0.7.28 ⑩（主线）：旧 EBC 逐笔流水只读导入（N12，设计见 docs/SCHEDULE_FINISH.md 第 11 节）。 · 旧系统（EBC）导出的会员逐笔流水（充值、消费、赠送、退款、调整……）按模板导入两张只读表，会员详情「旧系统流水」里看； （建表：060_member_history）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_history_rows_id_seq'::regclass) |  |  |
| import_id | bigint |  |  |  | member_history_imports |  |
| line_no | integer |  |  |  |  | 文件里的行号（含表头，从 1 开始） |
| member_id | bigint |  |  |  | members |  |
| matched_by | text |  |  |  |  | 怎么认出的会员：旧卡号（期初导入记下的）或手机号 |
| occurred_at | timestamp with time zone |  |  |  |  |  |
| type_label | text |  |  |  |  | 类型：原文（旧系统写的）与归类（充值、消费、赠送、退款、调整、其他，只用于显示） |
| kind | text |  |  |  |  |  |
| amount | bigint |  |  |  |  | 金额（分，按旧系统的正负）；赠金、余额、赠金余额没有时为空 |
| bonus | bigint |  | 是 |  |  |  |
| balance | bigint |  | 是 |  |  |  |
| bonus_balance | bigint |  | 是 |  |  |  |
| doc_no | text |  |  | ''::text |  |  |
| store | text |  |  | ''::text |  |  |
| operator | text |  |  | ''::text |  |  |
| note | text |  |  | ''::text |  |  |
| raw | jsonb |  |  |  |  | 原始内容（表头 → 单元格） |

### member_merges

④ 合并（表要先建：余额流水、赠金批次引用它） 一位会员只能被并走一次；并了不能撤销。余额与赠金批次在同一事务里转过去，目标会员取两位里高的状态（grade_event_id） （建表：047_membership_finish）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_merges_id_seq'::regclass) |  |  |
| merge_no | text |  |  |  |  |  |
| source_id | bigint |  |  |  | members |  |
| target_id | bigint |  |  |  | members |  |
| principal | bigint |  |  |  |  |  |
| bonus | bigint |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### member_notices

8.0.4 会员体系整改（docs/MEMBERSHIP_V804.md）： · 第 9.1 节 买一赠一券：券模板加种类 bogo——买的项目 buy_item_id，赠的项目沿用 exchange_item_id； 可选的赠品出库设置（物料、每份出库数量、出哪个仓）； （建表：089_coupon_campaigns）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_notices_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| kind | text |  |  |  |  | 到账（您收到 N 张券）、快到期（您的券 N 天后到期） |
| title | text |  |  |  |  |  |
| body | text |  |  |  |  |  |
| campaign_id | bigint |  | 是 |  | coupon_campaigns |  |
| issue_id | bigint |  | 是 |  | coupon_issues |  |
| show_from | date |  |  |  |  | 哪几天弹（营业日，含两头） |
| show_until | date |  |  |  |  |  |
| dedupe_key | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| read_at | timestamp with time zone |  | 是 |  |  | 会员在会员端看过（只记一次） |

### member_phone_changes

047 会员体系收尾（v0.7.26；店主 2026-11-04：这次 PR 把会员体系都做完；设计 docs/MEMBERSHIP_FINISH.md，默认做法 PENDING_DECISIONS M50、M69–M81）。 （建表：047_membership_finish）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_phone_changes_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| old_phone | text |  | 是 |  |  |  |
| new_phone | text |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| approved_by | bigint |  | 是 |  | staff | 当场授权的人；经办人自己有「改会员手机号」权限时为空 |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### member_pin_events

收银台改版 CX63、CX65：会员消费密码的设、改、取消记录，只追加；取消（会员管理页，要改资料权限）必写原因。client_key 是操作编号（重提返回原结果），request_hash 不含密码

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_pin_events_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| kind | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| reason | text |  |  | ''::text |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### member_pin_failures

收银台改版 CX61：一位会员一个营业日输错消费密码几次（计数，不是流水）；满 5 次这一营业日不能再用储值，换营业日自然解开；改密码、取消密码时清掉。主键第一列兼作外键索引

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| member_id | bigint | PK |  |  | members |  |
| business_date | date | PK |  |  |  |  |
| failures | smallint |  |  | 0 |  |  |
| last_failed_at | timestamp with time zone |  |  | now() |  |  |

### member_refund_lines

每一行：退的是哪一笔的本金（充值 / 期初余额 / 合并转入）、按什么方式退、退款单号（扫码、银行卡）或怎么退的（其他） （建表：047_membership_finish）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_refund_lines_id_seq'::regclass) |  |  |
| refund_id | bigint |  |  |  | member_refunds |  |
| source | text |  |  |  |  |  |
| recharge_id | bigint |  | 是 |  | recharges |  |
| opening_id | bigint |  | 是 |  | opening_balances |  |
| member_merge_id | bigint |  | 是 |  | member_merges |  |
| method | text |  |  |  |  |  |
| amount | bigint |  |  |  |  |  |
| ref | text |  |  | ''::text |  |  |
| route | text |  |  | 'manual'::text |  | 2. 2d 线上充值的原路退回（docs/MP_RECHARGE.md 第 9 节，MP21）：退储值的每一行记「怎么退」。 manual 员工退：现金从钱箱退；扫码、银行卡在商户后台原路退回后登记退款单号（v0.7.26 的做法）； mp_auto 门店系统原路退回：来源是线上充值的那一行，由小程序线按行调微信支付的退款接口，退款单号空着。 |
| wallet_lot_id | bigint |  | 是 |  | wallet_lots | 来源是「更早的余额」（carry）时，退的是哪一批储值；别的来源为空 |

### member_refunds

② 储值退回 退储值单：退的本金、扣回的赠金、经办人、当场授权的人、记到的班次（退现金时是所选钱箱当班的班次，否则是经办人的班次） （建表：047_membership_finish）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_refunds_id_seq'::regclass) |  |  |
| refund_no | text |  |  |  |  |  |
| member_id | bigint |  |  |  | members |  |
| principal | bigint |  |  |  |  |  |
| bonus | bigint |  |  | 0 |  |  |
| reason | text |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| approved_by | bigint |  |  |  | staff |  |
| shift_id | bigint |  | 是 |  | shifts |  |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| mode | text |  | 是 |  |  | 按每笔充值退的退法：latest 退最近一笔 / all 全部结清；空 = 启用以前按比例扣回赠金的老办法 |
| reason_kind | text |  | 是 |  |  | 原因归谁：customer 客人 / store 门店；空 = 老办法 |
| reason_name | text |  | 是 |  |  | 选的退款原因（退款设置里的选项）；空 = 老办法 |
| converted | bigint |  |  | 0 |  | 转收入的本金（分）：这几批退完以后剩下、不退给客人的，含扣回的折扣 |
| clawback | bigint |  |  | 0 |  | 转收入里扣回的已享受折扣（分） |

### member_status_events

④ 停用 / 启用、换手机号（合并的表在上面） （建表：047_membership_finish）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_status_events_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| from_status | text |  |  |  |  |  |
| to_status | text |  |  |  |  |  |
| member_merge_id | bigint |  | 是 |  | member_merges | 合并时停用来源会员也记一条（member_merge_id 指向合并单） |
| reason | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  |  |

### member_tag_links

会员挂了哪些标签（编辑会员时整组替换；挂、摘留在会员的审计里） （建表：088_member_tags_vip）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| member_id | bigint | PK |  |  | members |  |
| tag_id | bigint | PK |  |  | member_tags |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### member_tags

8.0.4 会员体系整改（docs/MEMBERSHIP_V804.md）： · 第 5 节 会员标签：自定义字段全部转成标签（字段名做分组，填过的值做标签，单选的可选值都建好）； 原来的 custom_fields 原样留在会员档案里不删（只读、不再显示），一个值也不会丢； （建表：088_member_tags_vip）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_tags_id_seq'::regclass) |  |  |
| group_name | text |  |  | ''::text |  | 分组（转来的标签是原来的字段名，例如「了解渠道」；手工建的可以不分组） |
| name | text |  |  |  |  | 手工建的最多 16 个字（页面与接口限制）；转来的是原来字段里填的值，文字字段最多 100 个字 |
| source | text |  |  | 'manual'::text |  |  |
| field_key | text |  | 是 |  |  | 转来的标签记着原来的字段编号（f1、f2……） |
| active | boolean |  |  | true |  |  |
| sort_order | integer |  |  | 0 |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### member_trials

④ 临时身份：邀请体验、赠送会籍 只享权益（本月可享的服务类、结账会员折扣、VIP 柜按体验档级），不发每月券与事件礼，不进升档、升阶、保级； 到期由每天的到期处理结束，自己的档级升到体验档级或更高时转正，店主 / 店总可以撤销（写原因） （建表：042_member_discounts_trials）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('member_trials_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| kind | text |  |  |  |  |  |
| grade | smallint |  |  |  |  |  |
| tier | smallint |  |  | 0 |  | 体验的阶位：初阶 |
| starts_on | date |  |  |  |  |  |
| ends_on | date |  |  |  |  |  |
| inviter_id | bigint |  |  |  | members |  |
| benefit_use_id | bigint |  | 是 |  | benefit_uses | 赠送会籍：那次 QY-042 的使用登记（撤销时一并作废，次数腾出来） |
| business_date | date |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  | 页面的操作编号（没收到结果再提交返回原来那条；结果待确认时可以确认作废） |
| request_hash | text |  |  |  |  | 原请求的摘要（邀请人、类型、手机号、姓名、渠道）：同一编号重提按它核对，不看受邀人档案此刻的手机号（之后改了手机号，原样重提仍返回原来那条） |
| status | text |  |  | 'active'::text |  |  |
| ended_on | date |  | 是 |  |  |  |
| ended_by | bigint |  | 是 |  | staff |  |
| end_reason | text |  | 是 |  |  |  |

### members

浴族 yuzu 初始结构 约定：金额一律为整数「分」(bigint)；已入账的单据与流水只追加，不修改、不删除， 纠错通过新增撤销/冲正记录完成。 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('members_id_seq'::regclass) |  |  |
| member_no | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| phone | text |  | 是 |  |  |  |
| gender | text |  | 是 |  |  |  |
| birthday | date |  | 是 |  |  |  |
| note | text |  |  | ''::text |  |  |
| principal_balance | bigint |  |  | 0 |  |  |
| bonus_balance | bigint |  |  | 0 |  |  |
| status | text |  |  | 'active'::text |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| custom_fields | jsonb |  |  | '{}'::jsonb |  |  |
| channel | text |  | 是 |  |  |  |
| grade | smallint |  |  | 0 |  |  |
| tier | smallint |  | 是 |  |  |  |
| cycle_start | date |  | 是 |  |  |  |
| cycle_end | date |  | 是 |  |  |  |
| grace_until | date |  | 是 |  |  |  |
| grade_version | integer |  |  | 0 |  |  |
| merged_into_id | bigint |  | 是 |  | members | 被并走的会员：停用，记下并到了谁（不能指向自己；被并走的不能再被当作目标，由应用核对） |
| card_type | text |  |  | 'ecard'::text |  |  |
| referrer_member_id | bigint |  | 是 |  | members |  |
| preferred_items | text[] |  |  | '{}'::text[] |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  |  |
| gift_batch_id | bigint |  | 是 |  | gift_card_batches |  |
| pay_pin_hash | text |  | 是 |  |  | 收银台改版 CX61：消费密码（6 位数字）的 scrypt 摘要，与登录密码同一套；储值付款、储值押金要输。空 = 没设（储值付款不用输） |
| pay_pin_set_at | timestamp with time zone |  | 是 |  |  | 收银台改版 CX63：消费密码什么时候设（改）的；与 pay_pin_hash 同时有、同时空。验密码时记下它，入账时对不上（刚改过）要重输 |
| wallet_lots_at | timestamp with time zone |  | 是 |  |  | 储值什么时候按每笔充值分好批（docs/WALLET_LOTS.md）；空 = 还没分，扣款照总额 |

### membership_job_runs

每天的自动任务：一个营业日一条，处理了多少人、各是什么结果、有没有出错（同一天多跑几次累加） （建表：040_membership_v2）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('membership_job_runs_id_seq'::regclass) |  |  |
| job | text |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| started_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |
| processed | integer |  |  | 0 |  |  |
| retained | integer |  |  | 0 |  |  |
| grace | integer |  |  | 0 |  |  |
| downgraded | integer |  |  | 0 |  |  |
| error | text |  | 是 |  |  |  |
| coupons | integer |  |  | 0 |  |  |
| catalog_stamp | bigint |  | 是 |  |  |  |

### netcafe_admin_ops

网吧机位绑定、游戏维护的操作回执。只追加，重试时返回原来编号。无金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | netcafe_games, netcafe_machines, stores |  |
| client_key | uuid | PK |  |  |  |  |
| request_hash | text |  |  |  |  | 操作类型、员工编号和原请求的摘要，不存封面或凭据原文 |
| machine_id | bigint |  | 是 |  | netcafe_machines | 绑定操作对应的本店电脑，和游戏编号有且只有一个 |
| game_id | bigint |  | 是 |  | netcafe_games | 游戏维护对应的本店游戏，和电脑编号有且只有一个 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### netcafe_game_launches

网吧游戏启动记录，只追加。仅记本店电脑、游戏、每次启动的操作编号和时刻，不关联客人或手牌。无金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('netcafe_game_launches_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | netcafe_games, netcafe_machines, stores |  |
| machine_id | bigint |  |  |  | netcafe_machines |  |
| game_id | bigint |  |  |  | netcafe_games |  |
| launch_key | uuid |  |  |  |  | 同一次启动重报仍用原编号，同店只计一次 |
| launched_at | timestamp with time zone |  |  | now() |  |  |

### netcafe_games

门店维护的网吧游戏库。新增默认停用，停用后保留历史启动统计。无金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('netcafe_games_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  |  |
| category | text |  |  |  |  |  |
| cover | text |  |  | ''::text |  | 压缩后的封面缩略图，只接受经校验的 JPEG、PNG 或 WebP |
| executable | text |  |  |  |  | 游戏盘上登记的程序。外壳还须核实允许的目录和程序，客机页面只能按游戏编号申请启动 |
| launch_args | text[] |  |  | '{}'::text[] |  | 登记的参数按项存放，不拼接成命令执行 |
| sort_order | integer |  |  | 0 |  |  |
| recommended | boolean |  |  | false |  |  |
| version | integer |  |  | 1 |  |  |
| active | boolean |  |  | false |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### netcafe_machines

网吧电脑。同店一个网卡地址一行，每个台位至多绑定一台电脑。无金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('netcafe_machines_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| mac | text |  |  |  |  | 主网卡地址，十二位大写十六进制，无分隔符。仅用于识别设备，不授予权限 |
| hostname | text |  |  |  |  | 无盘分配的机器名，统一大写。与台号同名也须管理员确认绑定 |
| space_id | bigint |  | 是 |  | spaces | 绑定的本店台位，解绑后为空。使用单仍以原台位为准 |
| bound_by | bigint |  | 是 |  | staff |  |
| bound_at | timestamp with time zone |  | 是 |  |  |  |
| shell_version | text |  |  | ''::text |  |  |
| last_ip | text |  |  | ''::text |  |  |
| last_seen_at | timestamp with time zone |  | 是 |  |  |  |
| last_state | text |  |  | 'locked'::text |  | 外壳最后上报的状态，只用于看板提醒，不能决定是否开台或计费 |
| device_key_hash | text |  | 是 |  |  | 每台电脑各不相同的凭据摘要，单凭场地钥匙和网卡地址不能接管已登记的电脑 |
| boot_key_hash | text |  | 是 |  |  | 本次启动的随机凭据摘要。只用来识别同时报到的不同外壳，不保存原文 |
| installed_games | bigint[] |  | 是 |  |  | 外壳最近核实过的本店游戏编号，空数组表示一个都没装，NULL 表示尚未上报 |
| binding_version | integer |  |  | 1 |  | 只在绑定或解绑时递增，报到不改变版本 |
| conflict_at | timestamp with time zone |  | 是 |  |  | 最近一次检测到报到冲突的门店服务端时刻 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### netcafe_power_events

仅联测。每次开台唤醒或员工确认的电源计划逐机模拟回执，不代表真机执行成功

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('netcafe_power_events_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | netcafe_machines, stores |  |
| machine_id | bigint |  |  |  | netcafe_machines |  |
| binding_version | integer |  |  |  |  |  |
| code | text |  |  |  |  |  |
| direction | text |  |  |  |  |  |
| usage_id | bigint |  | 是 |  | space_usages |  |
| staff_id | bigint |  |  |  | staff |  |
| client_key | uuid |  |  |  |  |  |
| eligible | boolean |  |  |  |  | 当时符合电源联动条件。否时记下跳过原因 |
| reason | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### netcafe_request_ops

网吧申请、员工办理与电源演练回执。按店、编号和内容摘要重放，不向真实电源设备发指令

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | netcafe_requests, stores |  |
| client_key | uuid | PK |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| request_id | bigint |  | 是 |  | netcafe_requests |  |
| staff_id | bigint |  | 是 |  | staff |  |
| result | jsonb |  |  |  |  | 申请编号与处理状态，或电源演练逐机结果。无金额或凭据 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### netcafe_requests

隔离联测的机位点餐请求、服务与换机申请。状态按版本推进，办理与操作回执同事务

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('netcafe_requests_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | netcafe_machines, netcafe_machines, stores |  |
| machine_id | bigint |  |  |  | netcafe_machines |  |
| binding_version | integer |  |  |  |  |  |
| space_id | bigint |  |  |  | spaces |  |
| visit_id | bigint |  |  |  | visits |  |
| usage_id | bigint |  |  |  | space_usages | 原计费使用单。换机不改开台原始资料 |
| kind | text |  |  |  |  |  |
| status | text |  |  | 'waiting'::text |  |  |
| version | integer |  |  | 1 |  |  |
| details | jsonb |  |  |  |  | 服务类别或换机价目，点餐仅发出到场请求，不含卡片原始读数和设备凭据 |
| target_id | bigint |  | 是 |  | netcafe_machines |  |
| target_version | integer |  | 是 |  |  |  |
| target_space_id | bigint |  | 是 |  | spaces |  |
| locked_at | timestamp with time zone |  | 是 |  |  | 换机原电脑在收到指定交接编号并锁屏以后的确认时间。没有回执禁止放行目标电脑 |
| staff_id | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### old_stock_imports

旧货入库、旧货出库（临时入口）：库管每次确认一行，只追加；只记数量，不记货款。是入是出看它生成的单据

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('old_stock_imports_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| client_key | uuid |  |  |  |  |  |
| file_name | text |  |  | ''::text |  | 从表格导入时的文件名；逐样录入的为空 |
| row_count | integer |  |  |  |  | 这次录了几行 |
| new_count | integer |  |  |  |  | 其中系统里没有、自动新建的几样；旧货出库不新建，是 0 |
| doc_count | integer |  |  |  |  | 生成了几张单：入库一天一张，出库一天一个部门一张，每张最多 100 行 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### op_fences

浴族 yuzu · G2 第 3 轮：作废登记绑定业务类型（增量迁移，只新增一张表） 「确认作废」改为写入 op_fences（操作编号 + 声明的业务类型 + 经办人），不再占用 idempotency_keys 的编号： · 原请求写入操作编号前，按编号取事务级咨询锁，再检查有没有「同一业务类型」的作废登记，有则整笔回滚； 作废登记同样先取这把锁，二者不会交错，原请求一旦写下编号，作废就只能查回结果； （建表：006_op_fences）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| key | uuid | PK |  |  |  |  |
| op_type | text | PK |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### opening_balances

Batch 2.4d：旧系统（EBC）会员余额期初导入（店主 2026-10-27 #5 #6 #7） · 旧会员只做导入：按手机号匹配已有会员，没有的新建档案；本金、赠金分开迁入，金额与旧系统一致； · 每一批导入记下来源（例如 EBC）、文件名与文件摘要、经办人；每一行记下原始内容、旧卡号与是否新建会员； （建表：013_opening_balances）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('opening_balances_id_seq'::regclass) |  |  |
| import_id | bigint |  |  |  | opening_imports |  |
| member_id | bigint |  |  |  | members |  |
| doc_no | text |  |  |  |  |  |
| line_no | integer |  |  |  |  | 来源文件里的行号（含表头，从 1 开始）与原始内容 |
| source_row | jsonb |  |  |  |  |  |
| legacy_no | text |  |  | ''::text |  |  |
| principal | bigint |  |  |  |  |  |
| bonus | bigint |  |  |  |  |  |
| bonus_expires_at | timestamp with time zone |  | 是 |  |  |  |
| legacy_recharged | bigint |  |  | 0 |  | 旧系统的累计充值（用于 VIP 柜等级，口径待确认）；不计入充值实收 |
| member_created | boolean |  |  |  |  |  |
| status | text |  |  | 'active'::text |  |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| void_reason | text |  | 是 |  |  |  |
| void_business_date | date |  | 是 |  |  | 作废记入的营业日（日结按它汇总期初作废） |

### opening_imports

Batch 2.4d：旧系统（EBC）会员余额期初导入（店主 2026-10-27 #5 #6 #7） · 旧会员只做导入：按手机号匹配已有会员，没有的新建档案；本金、赠金分开迁入，金额与旧系统一致； · 每一批导入记下来源（例如 EBC）、文件名与文件摘要、经办人；每一行记下原始内容、旧卡号与是否新建会员； （建表：013_opening_balances）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('opening_imports_id_seq'::regclass) |  |  |
| import_no | text |  |  |  |  |  |
| client_key | uuid |  |  |  |  | 页面或命令行的操作编号：同一编号重提返回同一批，不会重复导入 |
| source | text |  |  |  |  |  |
| file_name | text |  |  | ''::text |  |  |
| file_sha256 | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| row_count | integer |  |  |  |  |  |
| created_count | integer |  |  |  |  |  |
| principal_total | bigint |  |  |  |  |  |
| bonus_total | bigint |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| imported_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### opening_payables

应付：期初未付、付款、付款分配、应付流水 （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('opening_payables_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| as_of_date | date |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  |  |  |  |
| client_key | uuid |  | 是 |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| confirmed_by | bigint |  | 是 |  | staff |  |
| confirmed_at | timestamp with time zone |  | 是 |  |  |  |
| returned_reason | text |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| import_id | bigint |  | 是 |  | erp_imports |  |

### org_departments

8.2.0 P04（回测 5-2，docs/YUZU_REQ_V820.md 第 5 节，RT9–RT12）：岗位职权数据重建。 （建表：201_position_catalog）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| key | text | PK |  |  |  |  |
| name | text |  |  |  |  |  |
| sort | integer |  |  |  |  |  |
| parent_key | text |  | 是 |  | org_departments |  |
| head_staff_id | bigint |  | 是 |  | staff |  |
| version | integer |  |  | 1 |  |  |
| id | bigint |  |  | identity |  | 数字编号（迁移 772，自动生成）：新建部门的操作编号记在 idempotency_keys，ref_id 是这个编号；部门之间仍按 key 引用 |

### ota_channels

8.0.21 OTA 渠道订单（docs/INTEGRATIONS_V8021.md 第 4 节，CW-I / CW9）：先做渠道后台导出的订单表导入成客房预约，直连是以后的事； 房量房价不自动推给渠道。 （建表：150_ota）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ota_channels_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| commission_bp | integer |  |  | 0 |  |  |
| room_map | jsonb |  |  | '{}'::jsonb |  | 渠道房型名 → 本店房型 id |
| column_map | jsonb |  |  | '{}'::jsonb |  | 导入用的列对照（字段 → 表头）；空的按同义词认 |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### ota_imports

8.0.21 OTA 渠道订单（docs/INTEGRATIONS_V8021.md 第 4 节，CW-I / CW9）：先做渠道后台导出的订单表导入成客房预约，直连是以后的事； 房量房价不自动推给渠道。 （建表：150_ota）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ota_imports_id_seq'::regclass) |  |  |
| channel_id | bigint |  |  |  | ota_channels |  |
| file_name | text |  |  |  |  |  |
| file_hash | text |  |  |  |  |  |
| rows | integer |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### ota_order_bookings

8.0.21 OTA 渠道订单（docs/INTEGRATIONS_V8021.md 第 4 节，CW-I / CW9）：先做渠道后台导出的订单表导入成客房预约，直连是以后的事； 房量房价不自动推给渠道。 （建表：150_ota）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| order_id | bigint | PK |  |  | ota_orders |  |
| booking_id | bigint | PK |  |  | bookings |  |

### ota_orders

8.0.21 OTA 渠道订单（docs/INTEGRATIONS_V8021.md 第 4 节，CW-I / CW9）：先做渠道后台导出的订单表导入成客房预约，直连是以后的事； 房量房价不自动推给渠道。 （建表：150_ota）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ota_orders_id_seq'::regclass) |  |  |
| channel_id | bigint |  |  |  | ota_channels |  |
| order_no | text |  |  |  |  |  |
| guest_name | text |  |  | ''::text |  |  |
| guest_phone | text |  |  | ''::text |  |  |
| channel_room | text |  |  | ''::text |  |  |
| room_type_id | bigint |  | 是 |  | room_types |  |
| checkin_date | date |  |  |  |  |  |
| checkout_date | date |  |  |  |  |  |
| rooms | integer |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| pay_mode | text |  |  |  |  |  |
| channel_status | text |  |  |  |  | 渠道那边的状态（这次导入时） |
| status | text |  |  | 'new'::text |  | 本店这边：new 刚导入、booked 建好预约、cancelled 取消了、failed 房型对照不上（补对照后重试）、skipped 入住日已经过了 |
| fail_reason | text |  | 是 |  |  |  |
| overbooked | boolean |  |  | false |  | 房量不够照样建了（超订提醒） |
| notice | text |  | 是 |  |  | 已经到店、渠道又改了或取消了：只提醒，不动预约 |
| raw | jsonb |  |  | '{}'::jsonb |  |  |
| last_import_id | bigint |  | 是 |  | ota_imports |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### patrol_checkin_repeats

8.0.9 巡场（Codex 审查 94f53d5）：同一个人 2 分钟内重复扫同一个码只记一次（XC5）；被当成「刚打过卡」的那一笔也记下 操作编号与它指向的那条打卡，回复丢了原样重提返回第一次的结果。之前不记：原来那条在重提之前被后台作废的话， 重提会再记一条新的有效打卡，等于撤销了作废。只追加，不能改、不能删。 （建表：112_patrol_repeats）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| client_key | uuid | PK |  |  |  |  |
| checkin_id | bigint |  |  |  | patrol_checkins | 当时算作「刚打过卡」的那一条（之后被作废也照样指着它） |
| employee_id | bigint |  |  |  | canteen_employees |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### patrol_checkins

巡场打卡：只追加，只能作废一次 （建表：111_patrol）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('patrol_checkins_id_seq'::regclass) |  |  |
| point_id | bigint |  |  |  | patrol_points |  |
| point_name | text |  |  |  |  | 当时的场所名称与员工的工号、姓名、部门（快照：之后改名单、改名称不改历史） |
| employee_id | bigint |  |  |  | canteen_employees |  |
| emp_no | text |  |  |  |  |  |
| employee_name | text |  |  |  |  |  |
| department_name | text |  |  | ''::text |  |  |
| business_date | date |  |  |  |  | 营业日（XC4）：按扫到的时间与营业日切换时间 |
| scanned_at | timestamp with time zone |  |  |  |  | 扫到的时间：断网补交时是手机记下的时间（按服务器时间差修正过，XC7） |
| recorded_at | timestamp with time zone |  |  | now() |  |  |
| via | text |  |  |  |  | 怎么扫的：工作台里扫码 / 用手机相机、微信直接扫开的 / 拍照识别 |
| client_key | uuid |  |  |  |  |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| round_start | timestamp with time zone |  | 是 |  |  |  |
| round_minutes | integer |  | 是 |  |  |  |

### patrol_points

场所：一个场所一个码（印在二维码里：员工入口地址 + #patrol=码） （建表：111_patrol）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('patrol_points_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| area | text |  |  | ''::text |  |  |
| token | text |  |  |  |  | 场所码：12 位大写字母与 2–7（base32），随机；换码时换成新的，旧码马上认不出（XC8） |
| active | boolean |  |  | true |  |  |
| sort_order | integer |  |  | 0 |  |  |
| version | integer |  |  | 1 |  |  |
| client_key | uuid |  |  |  |  | 新建时的操作编号（「结果待确认」查回、确认作废用）与原请求摘要 |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| token_changed_at | timestamp with time zone |  | 是 |  |  |  |

### pay_refunds

8.0.21 支付直连（docs/INTEGRATIONS_V8021.md 第 2 节，CW-G / CW7）：B 扫 C，收银员扫客人的付款码，到账自动记收款。 8.0.21 只有接口与模拟实现（CW22），正式实现等商户号联调；手选「微信 / 支付宝」、手输金额的做法照旧留着。 （建表：148_pay_terminal）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('pay_refunds_id_seq'::regclass) |  |  |
| tx_id | bigint |  |  |  | pay_transactions |  |
| out_refund_no | text |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| reason | text |  |  |  |  |  |
| status | text |  |  | 'pending'::text |  |  |
| provider_refund_no | text |  | 是 |  |  |  |
| fail_reason | text |  | 是 |  |  |  |
| offline_note | text |  | 是 |  |  |  |
| refund_id | bigint |  | 是 |  | refunds | 退款单（v0.7.20）上的原路退回；没入账的整笔退回为空 |
| client_key | uuid |  | 是 |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| done_at | timestamp with time zone |  | 是 |  |  |  |
| offline_method | text |  | 是 |  |  | 线下已退时实际怎么退的：cash / wechat / alipay / bank_card / other（CX56）；8.4 以前的线下已退为空 |
| offline_shift_id | bigint |  | 是 |  | shifts | 线下已退用现金退时从哪个钱箱的班次拿的钱（交班应有现金扣掉 amount_cents，单位分） |

### pay_transactions

8.0.21 支付直连（docs/INTEGRATIONS_V8021.md 第 2 节，CW-G / CW7）：B 扫 C，收银员扫客人的付款码，到账自动记收款。 8.0.21 只有接口与模拟实现（CW22），正式实现等商户号联调；手选「微信 / 支付宝」、手输金额的做法照旧留着。 （建表：148_pay_terminal）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('pay_transactions_id_seq'::regclass) |  |  |
| out_trade_no | text |  |  |  |  |  |
| provider | text |  |  |  |  | 收款方式：wechat 微信、alipay 支付宝（扫付款码，TL1）；bank_card 银行卡（推到通联 POS 刷卡，TL2） |
| adapter | text |  |  |  |  |  |
| purpose | text |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| status | text |  |  | 'paying'::text |  |  |
| provider_trade_no | text |  | 是 |  |  |  |
| paid_at | timestamp with time zone |  | 是 |  |  |  |
| fail_reason | text |  | 是 |  |  |  |
| refund_cents | bigint |  |  | 0 |  | 单位：分 |
| consumed_kind | text |  | 是 |  |  | 这笔扫码收款被什么用掉：checkout 结账（consumed_id 是结账单）、recharge 充值（充值单）、team_leave 团员结账离场（离场第一张牌的来访）、away_lock 锁牌外出收预付（这次外出第一张牌的来访）；后两种的钱记在 tag_deposits.pay_tx_id 指向它的预付上 |
| consumed_id | bigint |  | 是 |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| shift_id | bigint |  | 是 |  | shifts |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| visit_ids | bigint[] |  | 是 |  |  | 扫码时为哪几张手牌（来访 id）收的（CX54）：入账时结账要含其中一张，否则要值班经理授权；空 = 不限（8.4.44 以前的、充值的） |
| table_session_ids | bigint[] |  | 是 |  |  | 扫码时为哪几桌（开台 id）收的（CX54）：入账时桌台结账要含其中一桌，否则要值班经理授权；空 = 不限 |
| pos_desk_no | text |  | 是 |  |  | POS 刷卡推到了哪台 POS（通联云MIS 的款台号，docs/ALLINPAY.md 第 7 节）；只有 bank_card 有，记下以后不能改 |
| pos_detail | jsonb |  | 是 |  |  | POS 刷成以后回来的凭证信息：卡号后四位、凭证号、批次号、终端号、云MIS 流水号、发卡行（不存完整卡号）；只在到账那一下写 |

### pay_tx_events

用掉、解开的记录（只追加） （建表：148_pay_terminal）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('pay_tx_events_id_seq'::regclass) |  |  |
| tx_id | bigint |  |  |  | pay_transactions |  |
| action | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| target_id | bigint |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### payment_allocations

付款核销到具体货款：某张收货单，或期初未付 （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('payment_allocations_id_seq'::regclass) |  |  |
| payment_id | bigint |  |  |  | payments |  |
| receipt_doc_id | bigint |  | 是 |  | inv_docs |  |
| opening_payable_id | bigint |  | 是 |  | opening_payables |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |

### payment_batch_items

8.0.21 供应商收款账户与批量付款文件（docs/FINANCE_V8021.md 第 5 节，CW-D / CW4 / CW18 / CW19）。 · suppliers 加收款账户：户名、开户行、账号（批量付款文件要用完整账号；页面列表里打码，维护照旧「维护物料、供应商、部门档案」）。 （建表：145_payment_batches）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| batch_id | bigint |  |  |  | payment_batches |  |
| line_no | integer |  |  |  |  |  |
| payment_request_id | bigint |  |  |  | payment_requests |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| payee_name | text |  |  |  |  |  |
| payee_bank | text |  |  |  |  |  |
| payee_account | text |  |  |  |  |  |
| purpose | text |  |  |  |  |  |
| status | text |  |  | 'pending'::text |  |  |
| active | boolean |  |  | true |  | 还在一个没结束的批次里（pending 且批次没作废、没结束）：同一张申请同时只能有一行 active |
| pay_client_key | uuid |  |  |  |  | 记已付时调「按申请登记付款」用的操作编号（生成时就定下） |
| payment_kind | text |  | 是 |  |  | 记已付以后：供应商往来的付款（payments）或合同付款（contract_payouts） |
| payment_id | bigint |  | 是 |  |  |  |
| paid_on | date |  | 是 |  |  |  |
| bank_ref | text |  |  | ''::text |  |  |
| fail_reason | text |  | 是 |  |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  | 是 |  |  |  |

### payment_batches

8.0.21 供应商收款账户与批量付款文件（docs/FINANCE_V8021.md 第 5 节，CW-D / CW4 / CW18 / CW19）。 · suppliers 加收款账户：户名、开户行、账号（批量付款文件要用完整账号；页面列表里打码，维护照旧「维护物料、供应商、部门档案」）。 （建表：145_payment_batches）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| batch_no | text |  |  |  |  |  |
| account_id | bigint |  |  |  | bank_accounts |  |
| template | text |  |  |  |  |  |
| status | text |  |  | 'draft'::text |  |  |
| total_cents | bigint |  |  |  |  | 单位：分 |
| item_count | integer |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| version | integer |  |  | 1 |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| exported_by | bigint |  | 是 |  | staff |  |
| exported_at | timestamp with time zone |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| entity_id | bigint |  |  | yuzu_entity() | legal_entities |  |

### payment_request_targets

没挂合同的申请选的收货单、期初未付与各自金额（退回后改了再提交时整组换掉） （建表：080_payment_requests）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('payment_request_targets_id_seq'::regclass) |  |  |
| request_id | bigint |  |  |  | payment_requests |  |
| receipt_doc_id | bigint |  | 是 |  | inv_docs |  |
| opening_payable_id | bigint |  | 是 |  | opening_payables |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |

### payment_requests

付款申请 （建表：080_payment_requests）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('payment_requests_id_seq'::regclass) |  |  |
| request_no | text |  |  |  |  |  |
| supplier_id | bigint |  | 是 |  | suppliers | 收款方：按应付付款（pay_mode = 'ap'）的要有供应商档案；服务、租赁、其他合同可以没有，收款方写合同的相对方 |
| payee | text |  |  |  |  |  |
| contract_id | bigint |  | 是 |  | contracts | 合同的哪一段（没挂合同的为空，选的收货单 / 期初未付在 payment_request_targets） |
| stage | text |  | 是 |  |  |  |
| pay_mode | text |  |  |  |  | ap：付款登记（进供应商往来，核销到收货单 / 期初未付或记预付款）；direct：在申请上登记合同付款（不进供应商往来） |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| early | boolean |  |  | false |  | 提前付款（P6）：这一段还没到条件、或申请金额超过可付金额，单据类型「提前付款」、要写原因 |
| early_reason | text |  |  | ''::text |  |  |
| expected_date | date |  |  |  |  |  |
| purpose | text |  |  |  |  |  |
| department_id | bigint |  | 是 |  | departments | 审批规则按部门匹配：合同的部门（没挂合同的为空） |
| status | text |  |  | 'submitted'::text |  | submitted 审批中 / returned 已退回（含撤回，可以改了再提交）/ approved 待付款 / paid 已付 / ended 付了一部分、结束 / voided 已作废 |
| returned_reason | text |  | 是 |  |  |  |
| submitted_by | bigint |  |  |  | staff |  |
| submitted_at | timestamp with time zone |  |  | now() |  |  |
| approved_at | timestamp with time zone |  | 是 |  |  |  |
| closed_reason | text |  | 是 |  |  | 结束、作废 |
| closed_by | bigint |  | 是 |  | staff |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| version | integer |  |  | 1 |  | 改内容、改状态的乐观锁 |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| entity_id | bigint |  |  | yuzu_entity() | legal_entities |  |

### payments

浴族 yuzu · 库存与采购（增量迁移，不改动会员与储值数据） 约定： · 数量一律为整数「千分之一库存单位」(*_milli，bigint)，金额一律为整数「分」，不使用浮点数； · 单据行保存当时的单位与换算快照，物料包装变更不会改写历史； （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('payments_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| pay_date | date |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| method | text |  |  |  |  |  |
| evidence | text |  |  | ''::text |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  |  |  |  |
| client_key | uuid |  | 是 |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| confirmed_by | bigint |  | 是 |  | staff |  |
| confirmed_at | timestamp with time zone |  | 是 |  |  |  |
| returned_reason | text |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| payment_request_id | bigint |  | 是 |  | payment_requests | 付款登记挂申请（按申请登记的付款不再走付款的审批，P7） |
| entity_id | bigint |  |  | yuzu_entity() | legal_entities |  |

### petty_accounts

v0.7.29 ERP 采购五项③（主线）：部门备用金台账（E3，设计见 docs/ERP_PURCHASING.md 第 4 节）。 · 每个部门一行：保管人、定额（可空）、备注；改设置带版本号，两人同时改后保存的被拒； · 余额、在手、待补付、台账都按已有的打款、报销、退回补付算，不另记余额（这张表只放设置）。 （建表：071_petty_accounts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| department_id | bigint | PK |  |  | departments |  |
| custodian_id | bigint |  | 是 |  | staff |  |
| limit_cents | bigint |  | 是 |  |  | 单位：分 |
| note | text |  |  | ''::text |  |  |
| version | integer |  |  | 1 |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### petty_advances

备用金打款（BY） （建表：026_expenses）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('petty_advances_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| department_id | bigint |  |  |  | departments |  |
| handler_id | bigint |  |  |  | staff | 经办人：拿这笔钱去采购的人（个人经手的金额按它查） |
| advance_date | date |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| method | text |  |  |  |  |  |
| evidence | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'active'::text |  |  |
| client_key | uuid |  | 是 |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |

### petty_merge_log

2. 并的记录（只追加） （建表：340_petty_merge）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| department_id | bigint | PK |  |  | departments |  |
| advance_id | bigint |  | 是 |  | petty_advances | 迁移给这个部门登记的「并入打款」；没有的为空（这个部门的零采报销改成了公司直付） |
| pool_total_cents | bigint |  |  | 0 |  | 零采备用金的总额（只记在归属部门那一行）与原来的设置；单位：分 |
| pool_settings | jsonb |  | 是 |  |  |  |
| confirmed_cents | bigint |  |  | 0 |  | 这个部门已确认的零采报销合计（并入打款里包含它）；单位：分 |
| petty_claim_ids | bigint[] |  |  | '{}'::bigint[] |  | 改成「备用金」的、改成「公司直付」的零采报销单 |
| company_claim_ids | bigint[] |  |  | '{}'::bigint[] |  |  |
| uses | integer |  |  | 0 |  | 记到这个部门的申用笔数、并之前的定额（回滚改回去） |
| limit_before_cents | bigint |  | 是 |  |  | 单位：分 |
| had_account | boolean |  |  | false |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### petty_settlements

退回（TH，经办人退给公司）/ 补付（BF，公司补给经办人） （建表：026_expenses）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('petty_settlements_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| advance_id | bigint |  |  |  | petty_advances |  |
| kind | text |  |  |  |  |  |
| settle_date | date |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| method | text |  |  |  |  |  |
| evidence | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'active'::text |  |  |
| client_key | uuid |  | 是 |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |

### petty_uses

8.1.9 零采备用金（docs/ERP_V819.md 第 2 节，PENDING_DECISIONS「8.1.9」BJ1–BJ8）。 （建表：182_petty_pool）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('petty_uses_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| use_date | date |  |  |  |  |  |
| applicant_id | bigint |  |  |  | staff |  |
| purpose | text |  |  |  |  | 用途说明、采购内容 |
| content | text |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| note | text |  |  | ''::text |  |  |
| claim_state | text |  |  | 'open'::text |  | 报销：open 还没提交，submitted 供应链已提交、等财务登记报销单 |
| backfill | text |  | 是 |  |  | 补单：pending 未补单，done 已补单（要有采购单）；提交报销时必填，之后可以改 |
| purchase_order_id | bigint |  | 是 |  | purchase_orders |  |
| submit_note | text |  |  | ''::text |  |  |
| submitted_by | bigint |  | 是 |  | staff |  |
| submitted_at | timestamp with time zone |  | 是 |  |  |  |
| status | text |  |  | 'active'::text |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| client_key | uuid |  |  |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| version | integer |  |  | 1 |  |  |
| department_id | bigint |  |  |  | departments | 申用记在哪个部门的备用金上（下面按数据补上，之后不能为空） |

### pickup_calls

水吧功能变更需求（2026-12-17）：吧台待取餐页每叫一次号一行（带操作编号，同一个编号原样重提返回原来的结果、不多记）；叫了几次 = 这张取餐号的行数；只追加；不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('pickup_calls_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| pickup_ticket_id | bigint |  |  |  | pickup_tickets | 叫的是哪一张取餐号（pickup_tickets.id） |
| client_key | uuid |  |  |  |  | 叫号的操作编号：同一个编号原样重提返回原来的结果，用在别的取餐号上拒绝 |
| staff_id | bigint |  |  |  | staff | 谁叫的号 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### pickup_tickets

8.2.19 水吧取餐号：有水吧饮品的点单一张（当天从 1 起的取餐号 + 小票二维码里查进度的随机编号）；进度看这一单的出品单状态；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('pickup_tickets_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| order_no | text |  |  |  |  | 出品单号（kitchen_items.order_no） |
| visit_id | bigint |  |  |  | visits |  |
| business_date | date |  |  |  |  |  |
| pickup_no | integer |  |  |  |  | 当天的取餐号（按门店、营业日从 1 起） |
| token | uuid |  |  |  |  | 小票二维码里的查进度编号（不带登录，只能看这一单的取餐号与进度） |
| created_at | timestamp with time zone |  |  |  |  |  |

### platform_recon_issues

8.0.21 平台验券（docs/INTEGRATIONS_V8021.md 第 3 节，CW-H / CW8）：美团、抖音各一个适配器，验券即核销。 8.0.21 只有接口与模拟实现（CW22），正式实现等平台应用联调；平台不通时照旧手输（不验券）、补录照旧。 （建表：149_platform_verify）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('platform_recon_issues_id_seq'::regclass) |  |  |
| run_id | bigint |  |  |  | platform_recon_runs |  |
| platform | text |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| code | text |  |  |  |  |  |
| deal_name | text |  |  | ''::text |  |  |
| platform_cents | bigint |  | 是 |  |  | 单位：分 |
| system_cents | bigint |  | 是 |  |  | 单位：分 |
| system_ref | text |  |  | ''::text |  |  |
| resolved_by | bigint |  | 是 |  | staff |  |
| resolved_at | timestamp with time zone |  | 是 |  |  |  |
| resolve_note | text |  | 是 |  |  |  |

### platform_recon_runs

每天对账 （建表：149_platform_verify）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('platform_recon_runs_id_seq'::regclass) |  |  |
| platform | text |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| adapter | text |  |  |  |  |  |
| ok | boolean |  |  |  |  |  |
| error | text |  | 是 |  |  |  |
| platform_lines | integer |  |  | 0 |  |  |
| system_lines | integer |  |  | 0 |  |  |
| issues | integer |  |  | 0 |  |  |
| staff_id | bigint |  | 是 |  | staff | 自动（每天）还是有人点了「重新对账」 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### platform_redemptions

v0.7.28 ⑤（主线）：第三方平台核销补录（设计见 docs/SCHEDULE_FINISH.md 第 6 节，N6 待确认）。 · platform_redemptions：已在平台 App（美团、大众点评、抖音等）核销、没有经过前台结账的券，补登记一笔：券码、项目、面值、 平台应结给门店的金额、核销时刻； （建表：055_platform_redemptions）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('platform_redemptions_id_seq'::regclass) |  |  |
| redemption_no | text |  |  |  |  |  |
| platform | text |  |  |  |  |  |
| code | text |  |  |  |  |  |
| deal_name | text |  |  | ''::text |  |  |
| face_value | bigint |  |  |  |  | 面值（顾客在平台付的）与平台应结给门店的（扣佣金后；不知道时按面值） |
| settle_amount | bigint |  |  |  |  |  |
| guests | integer |  |  | 1 |  |  |
| redeemed_at | timestamp with time zone |  |  |  |  | 在平台 App 核销的时刻与它所在的营业日 |
| business_date | date |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'active'::text |  |  |
| registered_by | bigint |  |  |  | staff |  |
| registered_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |

### platform_settlements

v0.7.28 ⑤（主线）：第三方平台核销补录（设计见 docs/SCHEDULE_FINISH.md 第 6 节，N6 待确认）。 · platform_redemptions：已在平台 App（美团、大众点评、抖音等）核销、没有经过前台结账的券，补登记一笔：券码、项目、面值、 平台应结给门店的金额、核销时刻； （建表：055_platform_redemptions）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('platform_settlements_id_seq'::regclass) |  |  |
| settlement_no | text |  |  |  |  |  |
| platform | text |  |  |  |  |  |
| period_from | date |  |  |  |  |  |
| period_to | date |  |  |  |  |  |
| amount | bigint |  |  |  |  |  |
| received_on | date |  |  |  |  |  |
| ref | text |  |  | ''::text |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'active'::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |

### platform_verifications

8.0.21 平台验券（docs/INTEGRATIONS_V8021.md 第 3 节，CW-H / CW8）：美团、抖音各一个适配器，验券即核销。 8.0.21 只有接口与模拟实现（CW22），正式实现等平台应用联调；平台不通时照旧手输（不验券）、补录照旧。 （建表：149_platform_verify）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('platform_verifications_id_seq'::regclass) |  |  |
| platform | text |  |  |  |  |  |
| code | text |  |  |  |  |  |
| deal_name | text |  |  | ''::text |  |  |
| face_cents | bigint |  |  |  |  | 面值（这几份合计，结账抵扣的就是它）与平台应结给门店的；单位：分 |
| settle_cents | bigint |  |  |  |  | 单位：分 |
| quantity | integer |  |  | 1 |  |  |
| adapter | text |  |  |  |  |  |
| status | text |  |  | 'verifying'::text |  |  |
| verify_no | text |  | 是 |  |  |  |
| fail_reason | text |  | 是 |  |  |  |
| group_buy_coupon_id | bigint |  | 是 |  | group_buy_coupons |  |
| redemption_id | bigint |  | 是 |  | platform_redemptions |  |
| business_date | date |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| verified_at | timestamp with time zone |  | 是 |  |  |  |
| cancel_reason | text |  | 是 |  |  |  |
| cancelled_by | bigint |  | 是 |  | staff |  |
| cancelled_at | timestamp with time zone |  | 是 |  |  |  |

### po_line_reject_followups

采购单行拒收的后续处理（8.2.32 R2）：reissue_requested 要求供应商补发（这部分重新算未到）、closed_as_rejected 按实收关闭（采购单关闭）；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('po_line_reject_followups_id_seq'::regclass) |  |  |
| po_id | bigint |  |  |  | purchase_orders |  |
| po_line_id | bigint |  |  |  | purchase_order_lines |  |
| kind | text |  |  |  |  |  |
| qty_milli | bigint |  |  |  |  | 这一次处理的拒收数量（库存单位，千分之一）：那一刻还没处理的拒收数量 |
| receipt_doc_id | bigint |  |  |  | inv_docs | 关联的收货单（这部分拒收里最近的一张）；summary 里写全部关联收货单号与原因 |
| summary | text |  |  |  |  |  |
| supplier_message | text |  |  | ''::text |  | 要求补发时给供应商的系统留言（采购单的供应商协同区、订单确认 / 发货预告链接里显示）；按实收关闭为空 |
| note | text |  |  | ''::text |  |  |
| client_key | uuid |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### po_match_releases

三单放行（只追加）：放行时的采购单金额、已收货（减退货）、已开票；三个金额都没变才算放行有效 （建表：081_three_way_match）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('po_match_releases_id_seq'::regclass) |  |  |
| purchase_order_id | bigint |  |  |  | purchase_orders |  |
| po_total_cents | bigint |  |  |  |  | 单位：分 |
| received_cents | bigint |  |  |  |  | 单位：分 |
| invoiced_cents | bigint |  |  |  |  | 单位：分 |
| reason | text |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### po_supplier_confirmations

订单确认：一张采购单只认第一次确认（确认以后不再发确认链接；到货日有变的，供应商在发货预告里写预计到货日） （建表：147_supplier_links）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('po_supplier_confirmations_id_seq'::regclass) |  |  |
| purchase_order_id | bigint |  |  |  | purchase_orders |  |
| link_id | bigint |  |  |  | supplier_links |  |
| reply_id | bigint |  |  |  | supplier_link_replies |  |
| promised_date | date |  |  |  |  |  |
| reply_name | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| po_revision | integer |  |  |  |  |  |

### position_catalog

8.2.0 P04（回测 5-2，docs/YUZU_REQ_V820.md 第 5 节，RT9–RT12）：岗位职权数据重建。 （建表：201_position_catalog）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| key | text | PK |  |  |  |  |
| department | text |  |  |  | org_departments |  |
| title | text |  |  |  |  |  |
| level | text |  |  |  |  |  |
| sort | integer |  |  |  |  |  |
| all_permissions | boolean |  |  | false |  | 总裁：固定拥有全部权限，没有建议权限这一说 |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |

### position_config_log

8.2.0 P04（回测 5-2，docs/YUZU_REQ_V820.md 第 5 节，RT9–RT12）：岗位职权数据重建。 （建表：201_position_catalog）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('position_config_log_id_seq'::regclass) |  |  |
| at | timestamp with time zone |  |  | now() |  |  |
| staff_id | bigint |  | 是 |  | staff |  |
| action | text |  |  |  |  |  |
| position_key | text |  | 是 |  | position_catalog |  |
| detail | jsonb |  |  | '{}'::jsonb |  |  |

### position_suggestions

8.2.0 P04（回测 5-2，docs/YUZU_REQ_V820.md 第 5 节，RT9–RT12）：岗位职权数据重建。 （建表：201_position_catalog）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| position_key | text | PK |  |  | position_catalog |  |
| permission | text | PK |  |  |  |  |

### prep_batches

8.4.5 备菜的一批：做好的时间与当时能放多久；用完 / 倒掉只记一次，其余不能改、不能删

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('prep_batches_id_seq'::regclass) |  |  |
| prep_item_id | bigint |  |  |  | prep_items |  |
| client_key | uuid |  |  |  |  |  |
| shelf_minutes | integer |  |  |  |  | 做的那一刻这样备菜能放多少分钟（后台以后改了不影响这一批） |
| made_by | bigint |  |  |  | staff |  |
| made_at | timestamp with time zone |  |  | now() |  |  |
| closed_kind | text |  | 是 |  |  | used 用完了 / discarded 倒掉了（同时记一条损耗）；还在用为空 |
| closed_by | bigint |  | 是 |  | staff |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| close_key | uuid |  | 是 |  |  | 「用完 / 倒掉」那一次的操作编号：重发只记一次 |

### prep_items

8.4.5 备菜清单：切好的水果、开封的奶、调好的酱这类做好以后只能放一段时间的；停用不删

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('prep_items_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  |  |
| shelf_minutes | integer |  |  |  |  | 做好以后能放多少分钟（5 分钟到 7 天） |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### price_item_code_counters

ERP 供应链优化需求 11：价目表项目编码每个板块用到第几号（全系统一份，取号时锁这一行）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| sheet | text | PK |  |  |  |  |
| last_no | integer |  |  | 0 |  |  |

### price_item_codes

ERP 供应链优化需求 11：价目表项目编码登记——门店的一项（名称键，同 price_catalog_links.entry_key）对上的编码；改名时新名称也登记到同一个编码

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('price_item_codes_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| entry_key | text |  |  |  |  | 名称键 priceNameKey：表\|板块或餐段\|分类\|名称（去空格、小写） |
| sheet | text |  |  |  |  |  |
| item_code | text |  |  |  |  | 项目编码：板块前缀 + 顺序号（YL0001），生成后不变 |
| source | text |  |  |  |  | 怎么登记的：backfill 存量补号 / import 导入 / add 单条新增 / rename 改名带过来 / reassign 同一份里撞号另取 |
| created_by | bigint |  | 是 |  | staff | 经办人；存量补号（应用启动时）为空 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### purchase_order_line_images

飞书需求 RQ-005「采购与费用闭环」第二步（v0.7.8，见 docs/REQUISITIONS.md）： ① 部门采购需求单（XQ）：新职责「部门申购」，员工档案加所属部门；采购审核后转采购单，下单 / 到货 / 退货由采购单与收货单算出。 （建表：027_requisitions）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| po_line_id | bigint | PK |  |  | purchase_order_lines |  |
| sort_no | integer | PK |  |  |  |  |
| image_id | bigint |  |  |  | erp_images |  |

### purchase_order_line_requests

采购单的一行可以合并几行需求（几个部门要同一种物料）；一行需求最多对应一行有效的采购单行 （撤回的采购单不算；转采购单时锁需求单再核对，自检兜底） （建表：027_requisitions）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| po_line_id | bigint | PK |  |  | purchase_order_lines |  |
| request_line_id | bigint | PK |  |  | purchase_request_lines |  |

### purchase_order_lines

浴族 yuzu · 库存与采购（增量迁移，不改动会员与储值数据） 约定： · 数量一律为整数「千分之一库存单位」(*_milli，bigint)，金额一律为整数「分」，不使用浮点数； · 单据行保存当时的单位与换算快照，物料包装变更不会改写历史； （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('purchase_order_lines_id_seq'::regclass) |  |  |
| po_id | bigint |  |  |  | purchase_orders |  |
| line_no | integer |  |  |  |  |  |
| material_id | bigint |  |  |  | materials |  |
| purchase_qty_milli | bigint |  |  |  |  |  |
| purchase_unit | text |  |  |  |  |  |
| inventory_unit | text |  |  |  |  |  |
| factor_milli | bigint |  |  |  |  |  |
| base_qty_milli | bigint |  |  |  |  |  |
| price_cents | bigint |  |  |  |  | 每采购单位；单位：分 |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| note | text |  |  | ''::text |  |  |
| spec | text |  |  | ''::text |  | 采购单的行：规格、图片、来自哪几行需求 |
| stopped_milli | bigint |  |  | 0 |  | 部门终止、不再要的数量（库存单位，千分之一）：等于这一行已确认的终止记录之和；还要到的 = 订购 − 已终止 − 已收 |

### purchase_order_revisions

采购单每次关键内容变更都保留上一版本 （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('purchase_order_revisions_id_seq'::regclass) |  |  |
| po_id | bigint |  |  |  | purchase_orders |  |
| revision | integer |  |  |  |  |  |
| snapshot | jsonb |  |  |  |  |  |
| changed_by | bigint |  |  |  | staff |  |
| changed_at | timestamp with time zone |  |  | now() |  |  |

### purchase_order_self_receipts

自购采购单的票据凭证（发票或收据照片，8.2.13）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| po_id | bigint | PK |  |  | purchase_orders |  |
| sort_no | integer | PK |  |  |  |  |
| image_id | bigint |  |  |  | erp_images |  |

### purchase_orders

采购单 （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('purchase_orders_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| supplier_id | bigint |  | 是 |  | suppliers |  |
| status | text |  |  |  |  |  |
| order_date | date |  |  |  |  |  |
| expected_date | date |  | 是 |  |  |  |
| note | text |  |  | ''::text |  |  |
| total_cents | bigint |  |  | 0 |  | 单位：分 |
| revision | integer |  |  | 1 |  |  |
| backfill | boolean |  |  | false |  | 先收货后补单：补单关联已有收货，不会再次入库或形成应付 |
| client_key | uuid |  | 是 |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| submitted_by | bigint |  | 是 |  | staff |  |
| submitted_at | timestamp with time zone |  | 是 |  |  |  |
| approved_by | bigint |  | 是 |  | staff |  |
| approved_at | timestamp with time zone |  | 是 |  |  |  |
| returned_reason | text |  | 是 |  |  |  |
| closed_by | bigint |  | 是 |  | staff |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| close_reason | text |  | 是 |  |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| price_basis | text |  |  | ''::text |  | 价格口径随单据留存（例如「含税到货价」）：比价只比较同一口径 |
| backfill_receipt_id | bigint |  | 是 |  | inv_docs | 先收货后补单：补单采购单指向原收货单；确认后只关联，不再入库或形成应付 |
| channel | text |  | 是 |  |  |  |
| channel_label | text |  | 是 |  |  |  |
| channel_note | text |  |  | ''::text |  |  |
| sourcing_event_id | bigint |  | 是 |  | sourcing_events |  |
| contract_id | bigint |  | 是 |  | contracts |  |
| contract_note | text |  |  | ''::text |  |  |
| contract_added_by | bigint |  | 是 |  | staff |  |
| contract_added_at | timestamp with time zone |  | 是 |  |  |  |
| purchase_method | text |  |  | 'supplier'::text |  | supplier 供应商采购（原来的做法）；self 自购：经办人自己买，没有供应商（8.2.13） |
| self_reason | text |  | 是 |  |  | 自购原因：no_supplier 无供应商可供、urgent 应急、petty 零星采购、other 其他（要写说明） |
| self_reason_note | text |  |  | ''::text |  |  |
| self_channel | text |  |  | ''::text |  | 自购的购买渠道 / 商家名称（自由文字，不是供应商档案） |
| self_handler_id | bigint |  | 是 |  | staff |  |
| self_pay_method | text |  | 是 |  |  | 自购付款方式：employee_advance 员工垫付后报销、petty 备用金、company_transfer 对公转账、other 其他 |
| self_bought_on | date |  | 是 |  |  |  |
| close_kind | text |  | 是 |  |  | 关闭原因类别（8.2.32 R2）：out_of_stock 缺货、rejected 拒收不合格-按实收结束、demand_cancelled 需求取消、other 其他；以前关的单为空 |

### purchase_request_imports

集采导入（06）：一次导入一条；同一份文件（按内容摘要）只能导入一次 （建表：082_purchasing_flow）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('purchase_request_imports_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  |  |
| file_sha256 | text |  |  |  |  |  |
| file_name | text |  |  | ''::text |  |  |
| row_count | integer |  |  |  |  |  |
| request_count | integer |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| kind | text |  |  | 'bulk'::text |  |  |
| skipped_count | integer |  |  | 0 |  |  |

### purchase_request_line_images

飞书需求 RQ-005「采购与费用闭环」第二步（v0.7.8，见 docs/REQUISITIONS.md）： ① 部门采购需求单（XQ）：新职责「部门申购」，员工档案加所属部门；采购审核后转采购单，下单 / 到货 / 退货由采购单与收货单算出。 （建表：027_requisitions）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| request_line_id | bigint | PK |  |  | purchase_request_lines |  |
| sort_no | integer | PK |  |  |  |  |
| image_id | bigint |  |  |  | erp_images |  |

### purchase_request_lines

飞书需求 RQ-005「采购与费用闭环」第二步（v0.7.8，见 docs/REQUISITIONS.md）： ① 部门采购需求单（XQ）：新职责「部门申购」，员工档案加所属部门；采购审核后转采购单，下单 / 到货 / 退货由采购单与收货单算出。 （建表：027_requisitions）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('purchase_request_lines_id_seq'::regclass) |  |  |
| request_id | bigint |  |  |  | purchase_requests |  |
| line_no | integer |  |  |  |  |  |
| material_id | bigint |  | 是 |  | materials | 已有物料就选物料；新产品写名称（必须有参考链接和图片） |
| name | text |  |  |  |  |  |
| purpose | text |  |  |  |  |  |
| qty_milli | bigint |  |  |  |  |  |
| unit | text |  |  |  |  |  |
| link | text |  |  | ''::text |  |  |
| details | text |  |  | ''::text |  |  |
| ref_price_cents | bigint |  | 是 |  |  | 单位：分 |
| note | text |  |  | ''::text |  |  |
| applicant | text |  |  | ''::text |  |  |
| channel | text |  | 是 |  |  |  |
| supplier_id | bigint |  | 是 |  | suppliers |  |
| mall_sku_code | text |  |  | ''::text |  |  |
| price_version | text |  |  | ''::text |  |  |
| brand_model | text |  |  | ''::text |  |  |
| expected_category | text |  |  | ''::text |  |  |
| reason_text | text |  |  | ''::text |  |  |
| freight_cents | bigint |  | 是 |  |  | 单位：分 |
| tax_rate_bp | integer |  | 是 |  |  |  |
| custom_kind | text |  | 是 |  |  | 商城自主申请：standard 非定制（现成品）/ custom 定制；选品的行为空（8.1.51） |
| custom_spec | jsonb |  | 是 |  |  | 定制的结构化要求：size 尺寸规格、craft 材质工艺、scene 使用场景、sample 是否打样、budgetCents 预算（8.1.51） |
| supplier_info | text |  |  | ''::text |  | 申请人写的供应商信息（2026-12-09 需求 5）：档案里没有的供应商名称、联系人、电话，选填，最多 100 个字；档案里有的选 supplier_id |
| petty_unit_cents | bigint |  | 是 |  |  | 商城备用金申请时的未税单价（分）。空值使用原含税参考价 |

### purchase_request_progress_marks

进度变动记号（Codex 审查）：采购单改版时解开了与需求行的关联（purchase_order_line_requests 删行；询价的关联只追加，不会删）， 需求单本身不变，跟着关联算的「进度最后变动时刻」会往回走，增量同步（updatedSince）就漏了这张单。删关联时记一笔，只追加。 （建表：270_mall_integration）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('purchase_request_progress_marks_id_seq'::regclass) |  |  |
| request_id | bigint |  |  |  | purchase_requests |  |
| at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### purchase_request_versions

商城需求单每次提交的完整版本快照（8.2.6）：V1、V2……只读可查

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| request_id | bigint | PK |  |  | purchase_requests |  |
| version_no | integer | PK |  |  |  |  |
| snapshot | jsonb |  |  |  |  |  |
| mode | text |  |  |  |  | submit 第一次提交；fix 只补必补项；rewrite 重新填写；baseline 升级前已提交的单第一次补资料时补记的原版本 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### purchase_requests

部门采购需求单 （建表：027_requisitions）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('purchase_requests_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| department_id | bigint |  |  |  | departments |  |
| requester_id | bigint |  |  |  | staff |  |
| need_by | date |  | 是 |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  |  |  | submitted 待审核；returned 退回待修改；approved 已通过（可以转采购单）；rejected 不采购；cancelled 已撤回 |
| client_key | uuid |  | 是 |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| reviewed_by | bigint |  | 是 |  | staff |  |
| reviewed_at | timestamp with time zone |  | 是 |  |  |  |
| reason | text |  | 是 |  |  | 退回、不采购、撤回的原因 |
| priority | text |  |  | 'normal'::text |  |  |
| submitted_at | timestamp with time zone |  |  | now() |  |  |
| approvable_on | date |  | 是 |  |  |  |
| source | text |  |  | 'form'::text |  |  |
| import_id | bigint |  | 是 |  | purchase_request_imports |  |
| dept_confirm | text |  |  | 'none'::text |  |  |
| dept_head_id | bigint |  | 是 |  | staff |  |
| dept_confirmed_by | bigint |  | 是 |  | staff |  |
| dept_confirmed_at | timestamp with time zone |  | 是 |  |  |  |
| stock_check | text |  |  | 'none'::text |  |  |
| stock_check_since | timestamp with time zone |  | 是 |  |  |  |
| stock_checked_by | bigint |  | 是 |  | staff |  |
| stock_checked_at | timestamp with time zone |  | 是 |  |  |  |
| external_no | text |  | 是 |  |  |  |
| contact_name | text |  |  | ''::text |  |  |
| store_id | bigint |  | 是 |  | stores |  |
| entity_id | bigint |  | 是 |  | legal_entities |  |
| budget_project | text |  |  | ''::text |  |  |
| delivery_address | text |  |  | ''::text |  |  |
| payment_intent | text |  | 是 |  |  |  |
| reorder_of | bigint |  | 是 |  | purchase_requests | 按原单再提（迁移 776）：这张单是从哪张不采购 / 撤回的原单再提的；直接提的为空 |
| petty_day | date |  | 是 |  |  | 部门备用金申请自然日（门店时区）。退回重提不变 |
| petty_buyer_dept | bigint |  | 是 |  | departments | 提交时经办人所在部门，按提交时身份核算采购部门日限 |
| petty_source | jsonb |  | 是 |  |  | 从零采转来的原始材料，受采购需求权限约束 |
| review_route | text |  |  | 'standard'::text |  | 提交时定的路：standard 照旧（主管确认、核库、采购审核）；auto 常规物资、没超免审批天数，不用审批；gmo 超过免审批天数，由总经办在审批中心批 |
| route_note | text |  |  | ''::text |  | 为什么走这条路，页面照着显示 |
| over_reason | text |  |  | ''::text |  | 超过免审批天数时提单人写的原因 |

### queued_clocks

排队的钟（8.3.57 FL3，房2）：做完前一个接着做的项目。排进去时已挂账（line_id，一条还没派技师的明细），前一个下钟时派钟（session_id）；不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('queued_clocks_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| visit_id | bigint |  |  |  | visits | 哪位客人（来访） |
| line_id | bigint |  |  |  | bill_lines | 排进去时挂的明细（项目、档次、钟数、金额都看它；作废了这一条排队也就取消了） |
| space_id | bigint |  | 是 |  | spaces | 排进去时客人所在的房间（只给看；派钟时按客人当时登记的房间） |
| after_session_id | bigint |  | 是 |  | technician_sessions | 排在哪一张钟单后面（同一位技师接着做时，派给这张钟单最后转到的那位技师；派钟的时机是这位客人手上没有还没结束的钟、前面也没有排着的） |
| mode | text |  |  |  |  | same 同一位技师接着做（前一个钟的技师）/ rotation 到时候按当时的轮钟派 |
| technician_id | bigint |  | 是 |  | technicians | 同一位技师接着做时，排进去那一刻是哪位（前一个钟换了技师的，派给最后做完的那位） |
| call_type | text |  |  |  |  | 派钟时的上钟方式 |
| status | text |  |  | 'queued'::text |  | queued 排着 / dispatched 已派（session_id）/ released 不再排着（按轮钟的交给钟房派钟；或客人已离店，明细照账单）/ cancelled 取消了（明细作废） |
| session_id | bigint |  | 是 |  | technician_sessions | 派出去的钟单 |
| hold_reason | text |  | 是 |  |  | 到点了没派成的原因（技师不在、没有空闲的轮钟技师……），下次再试 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| ended_at | timestamp with time zone |  | 是 |  |  | 派出去或取消的时刻 |
| ended_by | bigint |  | 是 |  | staff |  |

### receipt_imports

8.1.9 库管入库（docs/ERP_V819.md 第 3 节，PENDING_DECISIONS「8.1.9」KR1–KR6）。 收货单加一个标记 direct：与按采购单收货一样（确认入库、成本、挂账供应商记应付、冲销、退供应商、补采购单），只是不选采购单。 （建表：183_direct_receipts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('receipt_imports_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  |  |
| file_sha256 | text |  |  |  |  |  |
| file_name | text |  |  |  |  |  |
| row_count | integer |  |  |  |  |  |
| doc_count | integer |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### receipt_photo_uploads

收货验收照片的上传记录（8.3.13 FR-07）：谁经库存的拍照接口传过哪张图；随收货单交照片时只认自己传过的

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| image_id | bigint | PK |  |  | erp_images |  |
| staff_id | bigint | PK |  |  | staff |  |
| uploaded_at | timestamp with time zone |  |  | now() |  |  |

### receipt_price_diffs

入库价格差：库管核对送货单，和采购单不一样的一行一条，采购确认后才改应付和成本

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('receipt_price_diffs_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| doc_id | bigint |  |  |  | inv_docs |  |
| line_id | bigint |  |  |  | inv_doc_lines |  |
| material_id | bigint |  |  |  | materials |  |
| po_price_cents | bigint |  |  |  |  |  |
| actual_price_cents | bigint |  |  |  |  |  |
| status | text |  |  | 'pending'::text |  | pending 等采购确认；accepted 按实际价；rejected 按采购价；cancelled 库管撤回或原单冲销；voided 差价单冲销了 |
| note | text |  |  | ''::text |  |  |
| raised_by | bigint |  |  |  | staff |  |
| raised_at | timestamp with time zone |  |  | now() |  |  |
| handled_by | bigint |  | 是 |  | staff |  |
| handled_at | timestamp with time zone |  | 是 |  |  |  |
| handle_note | text |  |  | ''::text |  |  |
| delta_cents | bigint |  | 是 |  |  | 确认时的差额（分）：按收下、没退的数量算，涨为正、降为负 |
| adjust_doc_id | bigint |  | 是 |  | inv_docs |  |

### recharge_plans

充值套餐与消费项目 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('recharge_plans_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| pay_amount | bigint |  |  |  |  |  |
| bonus_amount | bigint |  |  | 0 |  |  |
| note | text |  |  | ''::text |  |  |
| active | boolean |  |  | true |  |  |
| sort_order | integer |  |  | 0 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| bonus_valid_days | integer |  | 是 |  |  |  |

### recharges

充值单：收款确认后才会生成 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('recharges_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| member_id | bigint |  |  |  | members |  |
| plan_id | bigint |  | 是 |  | recharge_plans |  |
| plan_name | text |  | 是 |  |  |  |
| paid_amount | bigint |  |  |  |  | 实收金额，等额计入本金 |
| bonus_amount | bigint |  |  |  |  | 赠金 |
| payment_method | text |  |  |  |  |  |
| payment_ref | text |  |  | ''::text |  |  |
| note | text |  |  | ''::text |  |  |
| business_date | date |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| over_limit_approved_by | bigint |  | 是 |  | staff |  |
| bonus_expires_at | timestamp with time zone |  | 是 |  |  | 充值时确定的赠金到期时间（到期那个营业日开始时作废）；没有赠金或不设有效期时为空 |
| shift_id | bigint |  | 是 |  | shifts | 充值单只追加：班次在入账时写入 |
| channel | text |  |  | 'counter'::text |  | ③ 线上收款入口（小程序第二期） 充值单的渠道：前台 counter、小程序 mp。小程序的不进任何班次，按微信交易单号（收款备注）去重 |
| pay_tx_id | bigint |  | 是 |  | pay_transactions |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### recon_links

8.0.7 供应链收尾 2.6（docs/ERP_V807.md）：供应商在线对账确认。 对账登记（月结或按批次）以后可以生成「对账确认链接」（有效 N 天，V10，默认 14 天）发给供应商； 供应商打开（不用登录）看这一期的对账单（生成链接时的快照），点「确认无误」或「有异议」（写原因、留姓名），只能回一次。 （建表：100_recon_links）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('recon_links_id_seq'::regclass) |  |  |
| reconciliation_id | bigint |  |  |  | supplier_reconciliations |  |
| token_hash | text |  |  |  |  |  |
| snapshot | jsonb |  |  |  |  |  |
| expires_at | timestamp with time zone |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| reply | text |  | 是 |  |  | 供应商的回复 |
| reply_name | text |  | 是 |  |  |  |
| reply_note | text |  |  | ''::text |  |  |
| replied_at | timestamp with time zone |  | 是 |  |  |  |
| reply_ip | text |  | 是 |  |  |  |

### refund_items

退的项目：结账单部门营业额快照里的一项（同名项目合并成一行），只追加 （建表：037_refunds_coupons）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| refund_id | bigint | PK |  |  | refunds |  |
| checkout_id | bigint |  |  |  | checkout_items |  |
| category | text | PK |  |  | checkout_items |  |
| name | text | PK |  |  | checkout_items |  |
| quantity | integer |  |  |  |  | 退的份数，可以是 0（只退钱、不退份数） |
| amount | bigint |  |  |  |  |  |

### refund_payments

退款方式：只退原单收过的现金类方式；扫码、银行卡登记商户后台的退款单号，「其他」写明怎么退的 （建表：037_refunds_coupons）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('refund_payments_id_seq'::regclass) |  |  |
| refund_id | bigint |  |  |  | refunds |  |
| method | text |  |  |  |  |  |
| amount | bigint |  |  |  |  |  |
| ref | text |  |  | ''::text |  |  |
| via_terminal | boolean |  |  | false |  | 退款单的一行是原路退回的 |

### refunds

① 退款单 （建表：037_refunds_coupons）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('refunds_id_seq'::regclass) |  |  |
| refund_no | text |  |  |  |  |  |
| checkout_id | bigint |  |  |  | checkouts |  |
| client_key | uuid |  |  |  |  |  |
| amount | bigint |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  |  |  |  |
| shift_id | bigint |  | 是 |  | shifts | 记到哪个班次：退现金时是所选钱箱当班的班次，否则是经办人当班的班次；没有开班（规则关闭时）为空 |
| status | text |  |  | 'completed'::text |  |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| void_reason | text |  | 是 |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### replenish_runs

8.0.20 自动补货（docs/ERP_V8020.md 第 3 节，JX-D / JX5 / JX10）：每天过了设定的时间，把「补货建议」里有供应商的行 按供应商各建一张采购单草稿（不提交）。这张表一天一行：当天跑没跑过、建了哪几张草稿、有几样缺供应商。 草稿算在途，第二天不会重复建议； （建表：129_replenish_runs）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| run_date | date | PK |  |  |  |  |
| status | text |  |  | 'running'::text |  |  |
| po_ids | bigint[] |  |  | '{}'::bigint[] |  |  |
| line_count | integer |  |  | 0 |  |  |
| skipped_no_supplier | integer |  |  | 0 |  | 建议里没有供应商（物料没设默认供应商、也没收过货）的行数：要人先选供应商 |
| error | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |

### request_fix_items

退回补资料的「本次必补」（8.2.6）：退回时逐项标出要补什么，补齐重提时记下补的内容；多轮退回各自一轮

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('request_fix_items_id_seq'::regclass) |  |  |
| request_id | bigint |  |  |  | purchase_requests |  |
| round | integer |  |  |  |  |  |
| request_line_id | bigint |  | 是 |  | purchase_request_lines |  |
| line_label | text |  |  | ''::text |  | 退回时那一行的名称（行删了也看得到是哪一行） |
| field_key | text |  |  |  |  | 要补的项（src/shared/mall-fix.ts 的 MALL_FIX_FIELDS） |
| original_value | text |  |  | ''::text |  | 退回时原来填的（补资料页灰字回显） |
| requirement | text |  |  |  |  |  |
| supplied_value | text |  | 是 |  |  |  |
| returned_by | bigint |  |  |  | staff |  |
| returned_at | timestamp with time zone |  |  | now() |  |  |
| resolved_at | timestamp with time zone |  | 是 |  |  |  |

### request_hold_events

留货的变动记录，只追加。需求行、需求单的编号有意不建外键：减别人的留货时手里只有物料的锁，外键会反过来去锁别人的需求单

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('request_hold_events_id_seq'::regclass) |  |  |
| request_line_id | bigint |  |  |  |  |  |
| request_id | bigint |  |  |  |  |  |
| material_id | bigint |  |  |  | materials |  |
| kind | text |  |  |  |  | take 提交时留；refill 有货了补上；issue 发走；free 撤回、退回、终止、改单放出来；shrink 总仓不够了从后提交的减；move_out / move_in 库管调给别人；release 没来领、库管放掉；requeue 重新排队 |
| delta_milli | bigint |  |  |  |  |  |
| held_after_milli | bigint |  |  |  |  |  |
| reason | text |  |  | ''::text |  |  |
| actor_id | bigint |  | 是 |  | staff | 谁操作的；系统自动调的为空 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### request_holds

申购在总仓留的货（docs/DEPT_ASSETS.md 第 7 节）：一行申购一条；只在锁住那样物料的事务里改。同一物料各行的 held_milli 合计不超过总仓结存

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| request_line_id | bigint | PK |  |  | purchase_request_lines |  |
| request_id | bigint |  |  |  | purchase_requests |  |
| material_id | bigint |  |  |  | materials |  |
| queue_no | bigint |  |  | nextval('request_hold_queue_seq'::regclass) |  | 排队的先后：锁住物料以后才取号，先提交的号小。补货从小往大补，减留货从大往小减 |
| need_milli | bigint |  |  | 0 |  | 这一行还差多少没发（库存单位的千分之一）= 申请 − 已发 − 已终止；单子撤回、退回、不采购后为 0 |
| held_milli | bigint |  |  | 0 |  | 现在给它留着多少（库存单位的千分之一） |
| pack_milli | bigint |  |  | 1 |  | 按整包装留：申请的是采购单位（箱）时 = 1 箱折合多少库存单位的千分之一；按库存单位申请的是 1 |
| paused | text |  | 是 |  |  | 不再自动留：released 备好没来领、库管放掉了；buy 库管核库时定了转采购，等它自己的货到。空 = 正常排队 |
| held_since | timestamp with time zone |  | 是 |  |  | 从什么时候起留着货；几天没领提醒按它算 |
| reminded_at | timestamp with time zone |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### request_line_issues

物料发配记录（8.2.6）：需求行每一次给到部门的数量与领料单；stock 核库时领用，arrival 到货后补发

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('request_line_issues_id_seq'::regclass) |  |  |
| request_line_id | bigint |  |  |  | purchase_request_lines |  |
| request_id | bigint |  |  |  | purchase_requests |  |
| department_id | bigint |  |  |  | departments |  |
| inv_doc_id | bigint |  |  |  | inv_docs | 开的部门领料单（作废了的这一条不算已发配） |
| qty_milli | bigint |  |  |  |  | 这一次发配的数量（需求行的单位，千分之一） |
| kind | text |  |  |  |  | stock 核库时从库存发；arrival 采购到货后在物料发配记录里补发 |
| note | text |  |  | ''::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### request_line_stock

8.1.10 核库转领用（docs/ERP_V8110.md 第 2 节，PENDING_DECISIONS CK8–CK17） · 需求单的核库状态：none 不用核 / 还没到（等部门主管确认）；pending 待核库；confirming 待部门确认替代； done 核完； （建表：185_stock_check）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| request_line_id | bigint | PK |  |  | purchase_request_lines |  |
| request_id | bigint |  |  |  | purchase_requests |  |
| decision | text |  |  |  |  | issue 领用（可以只领一部分，剩下的转采购）；substitute 提议替代品（等部门确认）；purchase 转采购 |
| issued_qty_milli | bigint |  |  | 0 |  | 领用了多少（需求单这一行的单位，千分之一）：整行领用时等于申请数量；替代同意以后也记整行 |
| substitute_material_id | bigint |  | 是 |  | materials | 替代：库管提议的物料与数量（库存单位，千分之一） |
| substitute_qty_milli | bigint |  | 是 |  |  |  |
| substitute_state | text |  | 是 |  |  | 替代的答复：pending 等部门；accepted 同意（开了领料单）；declined 不用、照原来买；expired 超时没回；failed 同意时总仓不够了 |
| inv_doc_id | bigint |  | 是 |  | inv_docs | 开的部门领料单（领用的、替代同意了的） |
| decided_by | bigint |  |  |  | staff |  |
| decided_at | timestamp with time zone |  |  | now() |  |  |
| answered_by | bigint |  | 是 |  | staff |  |
| answered_at | timestamp with time zone |  | 是 |  |  |  |

### request_line_stops

需求行的终止申请：部门申请、主管或采购确认；没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('request_line_stops_id_seq'::regclass) |  |  |
| request_id | bigint |  |  |  | purchase_requests |  |
| request_line_id | bigint |  |  |  | purchase_request_lines |  |
| po_line_id | bigint |  | 是 |  | purchase_order_lines |  |
| stage | text |  | 是 |  |  | 确认终止时这一行走到哪：unordered 还没下单 / ordered 已下单、没到货；没确认的为空 |
| status | text |  |  | 'pending'::text |  | pending 等确认 / approved 已终止 / declined 没同意 / withdrawn 申请人撤回 |
| reason | text |  |  |  |  |  |
| qty_milli | bigint |  | 是 |  |  | 需求行少要了多少（需求行的单位，千分之一）；没确认的为空 |
| base_milli | bigint |  | 是 |  |  | 采购单行少到多少（库存单位，千分之一），同时加在 purchase_order_lines.stopped_milli 上；没下单的为空，采购单已关闭或订的只够别的部门用的为 0 |
| requested_by | bigint |  |  |  | staff |  |
| requested_at | timestamp with time zone |  |  | now() |  |  |
| decided_by | bigint |  | 是 |  | staff |  |
| decided_at | timestamp with time zone |  | 是 |  |  |  |
| decide_note | text |  |  | ''::text |  |  |

### request_terminations

终止申购（8.2.6）：提单人申请、部门负责人或供应链 BP 确认；确认后需求单定为已撤回（显示「已终止」）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| request_id | bigint | PK |  |  | purchase_requests |  |
| reason | text |  |  |  |  |  |
| status | text |  |  |  |  |  |
| requested_by | bigint |  |  |  | staff |  |
| requested_at | timestamp with time zone |  |  | now() |  |  |
| decided_by | bigint |  | 是 |  | staff |  |
| decided_at | timestamp with time zone |  | 是 |  |  |  |
| decide_note | text |  |  | ''::text |  |  |

### reversals

撤销单：对原消费整单撤销，一张消费单最多一张撤销单 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('reversals_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| consumption_id | bigint |  |  |  | consumptions |  |
| member_id | bigint |  |  |  | members |  |
| principal_amount | bigint |  |  |  |  |  |
| bonus_amount | bigint |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### room_audits

夜审记录（只追加）：可以重复做，每次记一行 （建表：024_rooms）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_audits_id_seq'::regclass) |  |  |
| business_date | date |  |  |  |  |  |
| nights | integer |  |  |  |  |  |
| amount | integer |  |  |  |  |  |
| run_by | bigint |  |  |  | staff |  |
| run_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### room_categories

① 房型 （建表：190_room_center）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_categories_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  |  |
| source | text |  |  |  |  | 房型种类：service 技师服务房 / party 开房计时房 / hotel 客房 / hall 休息大厅 / wormhole 虫洞（690 起） |
| business_types | text[] |  |  | '{}'::text[] |  | 管空间台账里的哪几种业态（spaces.business_type）；同一种业态同时只在一个在用的房型里（代码在锁里核对） |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| hotel_room_type_id | bigint |  | 是 |  | room_types | 客房这一类的房型挂的客房房型（room_types）：「新房费计价」打开以前，这个房型下的客房按它收、建房时挂它（692 起，第 2 批 2e） |
| order_outlets | text[] |  | 是 |  |  | 房态点单开关（迁移 774、1033、1198）：这个房型开放哪几样点单（restaurant 餐饮、water 水吧、fruit 果吧）；空为默认（足浴房、客房、轰趴房和棋牌、电竞等娱乐房开餐饮、水吧、果吧，其余房型默认关闭） |
| code_prefix | text |  | 是 |  |  | 房间编号开头字母（1–4 个大写字母）：后台「批量建房间」默认的编码前缀；空 = 按业态的默认（大厅类 BED，其余 R） |
| fee_ref | text |  |  | ''::text |  | 收费参考（房型台账导入，原文，如「399/2H起开」；只展示，不参与计费） |
| fee_note | text |  |  | ''::text |  | 费用备注（房型台账导入，保留换行）；价格表的「备注」也写在这里 |
| area | text |  |  | ''::text |  | 区域（房型台账导入，如 SPA） |
| crm_module | text |  |  | ''::text |  | 板块（房型台账「CRM模块」那一列，后台房型里也能改）：康美养生 / 休闲娱乐 照写的分；空着或别的（旧默认 房态中心）按「按部门划分」的业态分 |
| other_note | text |  |  | ''::text |  | 其他备注（房型台账导入） |
| group_name | text |  |  | ''::text |  | 大类（如 按摩房；按摩中式房、按摩泰式房都写 按摩房）：房态页上同一个大类的房型合成一个页签；空着 = 自己就是一个大类 |
| deleted_at | timestamp with time zone |  | 是 |  |  | 从台账删除的时刻（店主 2026-12-12）：删了的一定停用、不再恢复，后台不列，名字可以给新房型用 |
| deleted_by | bigint |  | 是 |  | staff | 谁删的（与 deleted_at 同有同无） |
| group_id | bigint |  | 是 |  | room_groups | 归哪个房间类型（room_groups，价格表的组）；空 = 还没归组的旧房型 |
| capacity | smallint |  | 是 |  |  | 几人（价格表「人数」）；空 = 没写 |

### room_category_fee_plans

房型收费方案（店主 2026-12-15 第 2 批，docs/ROOM_BILLING_1215.md 第 3.2 节）：每个房型一行；第 3 批「新房费计价」打开以后按它收房费

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| category_id | bigint | PK |  |  | room_categories |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| mode | text |  | 是 |  |  | 旧的收费方式 none / hourly / package / hotel（第 2 批）；空 = 只由价格表设过（旧计费不读这一行） |
| hour_price | integer |  | 是 |  |  | 按小时：每小时价（分） |
| min_hours | smallint |  |  | 0 |  | 按小时：起开几小时（0 = 不设） |
| grace_minutes | smallint |  |  | 10 |  | 按小时：每个整点后几分钟内不加收；过夜加钟点：钟点超出几分钟内不转过夜 |
| auto_package | boolean |  |  | false |  | 按小时：累计满套餐价自动改按套餐收（FJ9） |
| night_price | integer |  | 是 |  |  | 过夜加钟点：过夜价（分） |
| packages | jsonb |  |  | '[]'::jsonb |  | 套餐几档 [{"hours": 时长, "price": 分}]：按小时的满额转套餐、只卖套餐的档、客房的钟点套餐 |
| open_ask | text |  |  | 'ask'::text |  | 开房时默认怎么问：ask 每次问 / start 直接开始计费 / defer 默认暂不计费 |
| free_for_service | boolean |  |  | true |  | 为做按摩开的房不计费（FJ4，默认开） |
| corkage | boolean |  |  | false |  | 能挂开瓶费（FJ26） |
| capacity_block | boolean |  |  | false |  | 开房计时房超人数拦住（FJ34，默认只提醒） |
| version | integer |  |  | 1 |  | 版本号：保存时带看到的版本，别人先改过就拒绝 |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| price_mode | text |  | 是 |  |  | 价格表的收法（5a RoomPricePlan）：massage 按摩后计时 / hourly 按小时 / package 只卖套餐 / hotel 客房 / person 按人按小时 / free 不收；空 = 没设。5e 接计费前只存不收 |
| free_minutes | smallint |  | 是 |  |  | 按摩后计时：最后一位技师下钟后免费几分钟（默认 30） |
| start_price | integer |  | 是 |  |  | 起开价（分）：按小时起开、客房钟点价、按人按小时每人起开 |
| start_hours | smallint |  | 是 |  |  | 起开管几小时：按小时起开、客房钟点、按人按小时 |
| plan_hour_price | integer |  | 是 |  |  | 之后每小时（分）：按摩后计时、按小时、客房超时、按人按小时（每人） |
| cap_price | integer |  | 是 |  |  | 按小时：封顶价（分） |
| cap_hours | smallint |  | 是 |  |  | 按小时：封顶管几小时 |
| overnight_price | integer |  | 是 |  |  | 过夜价（分）：按摩后计时 0 点后封顶、客房过夜、按小时写纯数字的过夜价 |
| tiers | jsonb |  |  | '[]'::jsonb |  | 只卖套餐的几档 [{"hours": 时长, "price": 分}]，按小时数从少到多 |
| plan_grace_minutes | smallint |  | 是 |  |  | 整点后几分钟不加收（客房是钟点超时宽限）；空 = 默认（10，客房 15） |
| revenue_item | text |  |  | ''::text |  | 房费记哪项营业额（JG21）；空 = 记在房间类型（组名）下 |

### room_clean_tasks

待清房指排清扫（房态优化需求 7）：哪间待清的房交给哪位服务员打扫；一键均匀分（auto）或主管手动指定（manual，覆盖原来的）；清洁完成时记已完成。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_clean_tasks_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| client_key | uuid |  |  |  |  | 分配时的操作编号：一键分配一个编号分几间（每间一行），手动指定一个编号一间；同一编号原样重提返回原来那几行 |
| space_id | bigint |  |  |  | spaces |  |
| dirty_since | timestamp with time zone |  |  |  |  | 打扫：这间房从什么时候起待清；查房：从什么时候起待查（清洁完成的那一刻）。分配时看到的那一次 |
| assignee_id | bigint |  |  |  | staff |  |
| mode | text |  |  |  |  |  |
| status | text |  |  | 'assigned'::text |  | assigned 在做 / done 清洁完成 / replaced 被手动指定给了别人（新的一行接着做）/ dropped 房间不再待清（标维修等）没打扫就结束 |
| assigned_by | bigint |  |  |  | staff |  |
| assigned_at | timestamp with time zone |  |  | now() |  |  |
| ended_by | bigint |  | 是 |  | staff | 清洁完成：点「清洁完成」的人；replaced：改派的主管；dropped：让房间不再待清的人 |
| ended_at | timestamp with time zone |  | 是 |  |  |  |
| kind | text |  |  | 'clean'::text |  | clean 打扫待清的房（派给清房员，清洁完成时完成）/ inspect 查待查的房（派给查房员，查房完成时完成） |

### room_credit_marks

房里一单的提成人、扩钟人（房态优化需求 3）：只追加；改的时候追加一行、replaces_id 指向被改的那一行，最新的一行是现在的。只是标记，不改计费、不参与提成计算。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_credit_marks_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| client_key | uuid |  |  |  |  |  |
| registration_id | bigint |  |  |  | room_registrations |  |
| session_id | bigint |  | 是 |  | technician_sessions | 扩钟人记在哪一钟（钟单）上；提成人记在整张登记单上时为空 |
| kind | text |  |  |  |  | commission 提成人 / extend 扩钟人 |
| person_no | text |  |  |  |  | 工号（员工名单的工号、系统账号的登录名或技师工号，当时的快照）；清掉时是空字符串 |
| person_name | text |  |  |  |  | 姓名（当时的快照）；清掉时是空字符串 |
| note | text |  |  | ''::text |  | 改的原因（更正时必填，第一次填选填） |
| replaces_id | bigint |  | 是 |  | room_credit_marks | 这一行改的是哪一行（第一次填为空）；一行只能被改一次，再改接着改最新的 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### room_deposits

押金台账（只追加） 每种收款方式的余额 = 收 − 退，不能为负（服务端保证，自检核对）；退房、撤销入住之后为 0。 收、退都记经办人当班的班次（现金押金计入交班应有现金）。「其他」收的押金要写明收的是什么；退的写原因 （建表：024_rooms）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_deposits_id_seq'::regclass) |  |  |
| stay_id | bigint |  |  |  | room_stays |  |
| kind | text |  |  |  |  |  |
| method | text |  |  |  |  |  |
| amount | integer |  |  |  |  |  |
| ref | text |  |  | ''::text |  |  |
| reason | text |  | 是 |  |  |  |
| shift_id | bigint |  | 是 |  | shifts |  |
| business_date | date |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### room_fee_charges

福田店整改后续（店主 2026-11-26 定：房费只在收银台收，docs/FUTIAN_1126.md）：房间按时间计费的房费在客人收银台结账时按时间算、挂到账单上， 这里记哪一张登记单的房费记在了哪一行明细上（一张登记单只收一次；那一行被作废了——反结账、退菜——下次结账再算）。只追加。 （建表：472_room_fee_charges）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_fee_charges_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| registration_id | bigint |  |  |  | room_registrations |  |
| bill_line_id | bigint |  |  |  | bill_lines |  |
| amount | integer |  |  |  |  |  |
| starts_at | timestamp with time zone |  |  |  |  | 计费的时间段与分钟数（显示与对账用的快照） |
| ends_at | timestamp with time zone |  |  |  |  |  |
| charged_minutes | integer |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| run_id | bigint |  | 是 |  | room_fee_runs | 哪一张房间计费单收的（第 3 批 3b：开始计费时的起开费、房间结束时余下的或差额）；按登记单收的旧房费为空 |

### room_fee_runs

房间计费单（店主 2026-12-15 第 3 批，docs/ROOM_BILLING_1215.md 第 4.2 节）：门店开关「新房费计价」打开以后点「开始计费」建一张，按开始那一刻房型收费方案的快照算房费；一间房同时只有一张在计费的

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_fee_runs_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| space_id | bigint |  |  |  | spaces | 现在在哪间房（换房带过去，segments 里有每一段） |
| visit_id | bigint |  |  |  | visits | 房费挂给谁：开始计费时先登记的那位 |
| status | text |  |  | 'running'::text |  | running 计费中 / ended 房间结束 / revoked 撤销（开始计费 15 分钟内，超过要值班经理及以上） |
| started_at | timestamp with time zone |  |  |  |  |  |
| started_by | bigint |  |  |  | staff |  |
| segments | jsonb |  |  |  |  | [{"at", "spaceId", "room", "categoryId", "plan"}]：开始计费、每次换房那一刻的房间与收费方案快照（价格整数分） |
| choice | jsonb |  | 是 |  |  | 开房时选的：{"kind": "package", "hours": 6} 只卖套餐的档、{"kind": "clock", "hours": 3} 客房钟点、{"kind": "night"} 过夜；按小时的为空 |
| ended_at | timestamp with time zone |  | 是 |  |  | 结束或撤销的时刻 |
| ended_by | bigint |  | 是 |  | staff |  |
| revoke_reason | text |  | 是 |  |  | 撤销的原因（撤销时必填） |
| version | integer |  |  | 1 |  | 版本号：每改一次加一 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### room_groups

房间类型（价格表的组头，店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 3 节）：一组房型共用的板块、派不派技师、业态、房态页签、商品类目；删 = 停用 + 删除标记

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_groups_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  | 房间类型名（按摩房、足浴包房、客房、娱乐区……），同店在用的不重名 |
| department | text |  |  | ''::text |  | 板块：kangmei 康美养生 / leisure 休闲娱乐；空 = 照业态分 |
| dispatch_technician | boolean |  |  | false |  | 开房派不派技师（按摩类房派） |
| business_type | text |  |  | ''::text |  | 业态（spaces.business_type 的写法，JG16）：这一组的房一样，组头设一次；空 = 没设 |
| board_tab | text |  |  | ''::text |  | 房态上放在哪个页签；空 = 一个房间类型一个页签（用组名），几组写同一个名字就放进同一个页签 |
| product_category_code | text |  |  | ''::text |  | 商品类目编码（JG27，如 FX-01、YL-02）：组里的房型在商品库都归这一类；空 = 照第 6.3 节的默认 |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  | 版本号：保存时带看到的版本，别人先改过就拒绝 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| deleted_at | timestamp with time zone |  | 是 |  |  | 删除标记（照迁移 987）：后台看不到，历史照旧 |
| deleted_by | bigint |  | 是 |  | staff |  |

### room_housekeeping_events

8.0.8 前台整改 · 客房与派对房（docs/FRONTDESK_V808.md 第 3、4、6 节）： ① 预约到店入住（A04）：入住单记预约编号，一张预约只能有一张没撤销的入住单（部分唯一索引兜底）。 ② 房态记录（B04）：每次改房态记一条（手动改、撤回、入住退房换房撤销时自动改），只追加； （建表：108_rooms_v808）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_housekeeping_events_id_seq'::regclass) |  |  |
| room_id | bigint |  |  |  | rooms |  |
| from_state | text |  |  |  |  |  |
| to_state | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| source | text |  |  |  |  | manual 手动改 / revert 撤回上一次手动修改 / auto 入住、退房、换房、撤销入住时自动改 |
| reverts_id | bigint |  | 是 |  | room_housekeeping_events |  |
| ref | text |  |  | ''::text |  | 自动改的那张入住单号 |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### room_inspector_saves

每一次「设查房员」（只追加）：操作编号、原请求摘要、设成了哪几位；同一编号原样重提返回、内容不同拒绝。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_inspector_saves_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| business_date | date |  |  |  |  | 设的是哪个营业日的查房员 |
| client_key | uuid |  |  |  |  | 这次保存的操作编号（同一编号原样重提返回这一次的结果） |
| request_hash | text |  |  |  |  | 原请求（设成哪几位、打开时看到的名单）的 SHA-256，同一编号内容不同的拒绝 |
| staff_ids | bigint[] |  |  |  |  | 这次设成的查房员（员工编号，空 = 全撤掉） |
| saved_by | bigint |  |  |  | staff | 谁保存的 |
| saved_at | timestamp with time zone |  |  | now() |  |  |
| duty | text |  |  | 'inspect'::text |  | 这一次设的是哪一套：clean 清房员 / inspect 查房员 |

### room_inspectors

当天的查房员（店主 2026-12-14）：主管从当天在班的康美部员工里点的几位，待清的技师房、床位只派给他们（手动指派、一键按床位均分）；撤掉的记撤的人和时刻、不删。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_inspectors_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| business_date | date |  |  |  |  | 哪个营业日的查房员（按门店的营业日切换时刻算，过了切换时刻要重新设） |
| staff_id | bigint |  |  |  | staff | 查房员（设的时候是康美部的员工） |
| added_by | bigint |  |  |  | staff | 谁设的（有「客房打扫、维修」权限的主管） |
| added_at | timestamp with time zone |  |  | now() |  |  |
| removed_by | bigint |  | 是 |  | staff | 谁撤的；还在用的为空 |
| removed_at | timestamp with time zone |  | 是 |  |  | 什么时候撤的；还在用的为空。同一天撤了再设是新的一行 |
| duty | text |  |  | 'inspect'::text |  | clean 清房员（派待清的房去打扫）/ inspect 查房员（派待查的房去查）；684 以来设的都是查房员 |

### room_moves

换房记录（只追加）：账单跟着入住单走 （建表：024_rooms）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_moves_id_seq'::regclass) |  |  |
| stay_id | bigint |  |  |  | room_stays |  |
| from_room_id | bigint |  |  |  | rooms |  |
| to_room_id | bigint |  |  |  | rooms |  |
| reason | text |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### room_order_lines

8.2.0 P07（回测 3-1，docs/YUZU_REQ_V820.md 第 8 节，RT15 起）：房态中心「在用」的房间直接点水吧、果吧。 下单照旧是挂账（来访 → 账单 → 沽清 → 出品单，frontdesk/bills.ts 的 postChargesTx），出品单上写送到哪间房； （建表：202_room_orders）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| room_order_id | bigint | PK |  |  | room_orders |  |
| bill_line_id | bigint | PK |  |  | bill_lines |  |

### room_orders

8.2.0 P07（回测 3-1，docs/YUZU_REQ_V820.md 第 8 节，RT15 起）：房态中心「在用」的房间直接点水吧、果吧。 下单照旧是挂账（来访 → 账单 → 沽清 → 出品单，frontdesk/bills.ts 的 postChargesTx），出品单上写送到哪间房； （建表：202_room_orders）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_orders_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| op_key | uuid |  |  |  |  |  |
| space_id | bigint |  | 是 |  | spaces | 房态中心的空间（技师房、派对房等），或客房的房间；二选一 |
| room_id | bigint |  | 是 |  | rooms |  |
| room_code | text |  |  |  |  |  |
| visit_id | bigint |  |  |  | visits |  |
| outlet | text |  |  |  |  |  |
| order_no | text |  | 是 |  |  |  |
| note | text |  |  | ''::text |  |  |
| total_cents | integer |  |  |  |  | 单位：分 |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### room_price_changes

价格表的改动记录（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 3 节）：每行记谁、什么时候、哪几格、旧 → 新，能改回去；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_price_changes_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| group_id | bigint |  | 是 |  | room_groups |  |
| category_id | bigint |  | 是 |  | room_categories |  |
| action | text |  |  |  |  | create 新建 / edit 改一行 / batch 一起改 / import 导入 / revert 改回去 / delete 删 |
| fields | text[] |  |  | '{}'::text[] |  | 改了哪几格（价格表的列名） |
| before | jsonb |  | 是 |  |  | 改前这几格的值（金额是分）；新建为空 |
| after | jsonb |  |  |  |  | 改后这几格的值（金额是分） |
| note | text |  |  | ''::text |  | 一句话说明（一起改、导入《文件名》、改回第几条） |
| reverted_change_id | bigint |  | 是 |  | room_price_changes | 改回去的是哪一条改动记录 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### room_registrations

③ 登记单 （建表：190_room_center）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_registrations_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| space_id | bigint |  |  |  | spaces | 现在在哪间房（换房时改；从哪间换到哪间记在房间事件里） |
| visit_id | bigint |  |  |  | visits |  |
| session_id | bigint |  | 是 |  | technician_sessions | 登记时建的钟单；这位客人之后在这次登记里做的钟（续钟、转钟、再点一项）都是编号不小于它的钟单 |
| seller_no | text |  |  |  |  | 出单员：工号与姓名（登记时的快照） |
| seller_name | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'open'::text |  |  |
| opened_at | timestamp with time zone |  |  |  |  |  |
| opened_by | bigint |  |  |  | staff |  |
| open_key | uuid |  |  |  |  | 登记这一笔挂账的操作编号（同一编号只登记一次） |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| closed_by | bigint |  | 是 |  | staff |  |
| close_kind | text |  | 是 |  |  | 怎么结束的：房态中心退房 / 客人结账离店 / 撤销来访 |
| unpaid_cents | integer |  | 是 |  |  | 退房时这位客人手牌账单上还没结的金额（退房前预览看到的；结账离店的为 0）；单位：分 |
| overnight | boolean |  |  | false |  |  |
| kind | text |  |  | 'normal'::text |  | 种类：normal 普通 / bracket 括单 / backfill 补单 / rest 休息大厅床位休息 / room 只开房（不做项目，5e-2b） |
| pending_item_id | bigint |  | 是 |  | service_items | 候排（迁移 775）：先开房、暂不排技师时客人要做的项目；补排技师后照样留着（钟单记在 session_id） |
| pending_tier | text |  | 是 |  |  |  |
| pending_quantity | integer |  | 是 |  |  |  |
| vip | boolean |  |  | false |  | VIP 队列（房态优化需求 6）：开单时勾了「加入 VIP 队列」；候排补排技师时排在普通单前面 |
| vip_level | smallint |  |  | 0 |  | VIP 等级：开单时客人的会员等级（L0–L6 记 0–6，散客 0）；同是 VIP 的先比等级（后台能关）再比登记先后 |
| priority_protected_at | timestamp with time zone |  | 是 |  |  | 开房候排普通客人等满 20 分钟后由员工手动加入「优先保护」的时刻；不修改原 opened_at，仅本次项目安排生效，不改变会员身份 |
| priority_protected_by | bigint |  | 是 |  | staff | 手动将该条候排登记纳入「优先保护」的经办员工 |

### room_reminders

客人提醒（房态优化需求 2，叫醒等）：哪间房、哪张手牌、几点提醒什么；到点推给前台、钟房与服务员（notified_at），处理了记已完成、不要了记取消。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_reminders_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| client_key | uuid |  |  |  |  | 设提醒时的操作编号（同一编号原样重提返回这一行） |
| space_id | bigint |  |  |  | spaces |  |
| visit_id | bigint |  |  |  | visits |  |
| tag_code | text |  |  |  |  | 设提醒时客人的手牌号（快照） |
| remind_at | timestamp with time zone |  |  |  |  | 几点提醒（门店时区按分钟设） |
| content | text |  |  |  |  | 提醒什么（叫醒服务、备注） |
| status | text |  |  | 'scheduled'::text |  | scheduled 还没到点 / notified 到点已推送、还没人处理（记录里写「待处理」）/ done 已完成 / cancelled 取消了 |
| notified_at | timestamp with time zone |  | 是 |  |  | 到点推送的时刻（每分钟的任务记，同一条只推一次） |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| ended_by | bigint |  | 是 |  | staff |  |
| ended_at | timestamp with time zone |  | 是 |  |  |  |
| end_note | text |  |  | ''::text |  | 处理或取消时写的说明（选填） |

### room_service_calls

包房终端的呼叫服务（前台、水吧、保洁、服务台）：待响应 → 已响应 → 已完成，终端可以取消。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_service_calls_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| terminal_id | bigint |  |  |  | room_terminals |  |
| space_id | bigint |  |  |  | spaces |  |
| target | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'pending'::text |  |  |
| client_key | uuid |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| acked_by | bigint |  | 是 |  | staff |  |
| acked_at | timestamp with time zone |  | 是 |  |  |  |
| closed_by | bigint |  | 是 |  | staff |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |

### room_set_meals

包房套餐（店主 2026-12-12，docs/DINING_ROOM_SETS.md 第 4 节）：哪道套餐（价目项目）是包房套餐、适合几个人；不再是包房套餐时删掉这一行（改动记在审计里）。没有金额列：套餐的价照旧在价目里

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| item_id | bigint | PK |  |  | service_items |  |
| min_guests | integer |  |  |  |  | 适合的最少人数（1–99，只是标注：点单时人数不在范围里只提示） |
| max_guests | integer |  |  |  |  | 适合的最多人数（1–99，不小于最少人数） |
| updated_by | bigint |  |  |  | staff | 最近一次设人数范围的经办人 |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### room_stay_charges

房费：每一晚 / 每一段 / 超时半天对应一条账单明细（只追加） （建表：024_rooms）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_stay_charges_id_seq'::regclass) |  |  |
| stay_id | bigint |  |  |  | room_stays |  |
| kind | text |  |  |  |  |  |
| night_date | date |  | 是 |  |  | 全天房：哪一晚（营业日）；超时半天：退房的营业日 |
| block_no | integer |  | 是 |  |  | 钟点房：第几段 |
| line_id | bigint |  |  |  | bill_lines |  |
| amount | integer |  |  |  |  |  |
| source | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### room_stays

入住单 （建表：024_rooms）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_stays_id_seq'::regclass) |  |  |
| stay_no | text |  |  |  |  |  |
| room_id | bigint |  |  |  | rooms | 现在住的房间（换房时改）；房型与房价按入住时记下，之后改房型的价格不影响 |
| room_type_id | bigint |  |  |  | room_types |  |
| kind | text |  |  |  |  |  |
| rate | integer |  |  |  |  |  |
| block_minutes | integer |  | 是 |  |  |  |
| bill_id | bigint |  |  |  | bills | 在店的洗浴客人（来访）与房费挂的手牌账单（来访的账单） |
| visit_id | bigint |  |  |  | visits |  |
| guest_label | text |  |  | ''::text |  |  |
| guests | integer |  |  |  |  |  |
| expected_checkout_date | date |  | 是 |  |  | 预计离店的营业日（全天房只做提醒，房费按夜审与退房时间算） |
| status | text |  |  | 'open'::text |  | 在住 → 已退房（房费留在手牌账单上，随手牌结账）/ 已撤销 |
| business_date | date |  |  |  |  |  |
| checked_in_at | timestamp with time zone |  |  |  |  |  |
| checked_in_by | bigint |  |  |  | staff |  |
| open_key | uuid |  |  |  |  | 入住的操作编号（结果待确认时据此查回） |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| closed_by | bigint |  | 是 |  | staff |  |
| close_reason | text |  | 是 |  |  |  |
| booking_id | bigint |  | 是 |  | bookings |  |
| list_rate | integer |  | 是 |  |  |  |
| member_grade | smallint |  | 是 |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| price | jsonb |  | 是 |  |  | 入住那一刻价格表那一行的收法快照（{plan, department, categoryId, stay: clock\|night}，金额单位分）：「新房费计价」打开以后入住的客房才有，钟点照它算；没有的照客房房型的价与会员价（5e-3c） |

### room_tag_checks

技师到房核对手牌（迁移 775）：每次核对一行，填错的是异常，前台处理后标已处理

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_tag_checks_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| session_id | bigint |  |  |  | technician_sessions |  |
| space_id | bigint |  | 是 |  | spaces |  |
| visit_id | bigint |  |  |  | visits |  |
| expected_tag | text |  |  |  |  |  |
| entered_tag | text |  |  |  |  |  |
| ok | boolean |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| at | timestamp with time zone |  |  | now() |  |  |
| handled_at | timestamp with time zone |  | 是 |  |  |  |
| handled_by | bigint |  | 是 |  | staff |  |
| handled_note | text |  | 是 |  |  |  |

### room_terminal_requests

包房终端提交给钟房的申请（换技师、换项目、换房、退钟、加项目，BT1）：钟房在房态里办好后标已处理，或驳回。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_terminal_requests_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| terminal_id | bigint |  |  |  | room_terminals |  |
| space_id | bigint |  |  |  | spaces |  |
| session_id | bigint |  |  |  | technician_sessions |  |
| kind | text |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| detail | text |  |  | ''::text |  |  |
| status | text |  |  | 'pending'::text |  |  |
| client_key | uuid |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| handled_by | bigint |  | 是 |  | staff |  |
| handled_at | timestamp with time zone |  | 是 |  |  |  |
| handle_note | text |  |  | ''::text |  |  |

### room_terminals

包房技师终端：哪台设备（或旧做法的哪个账号）绑哪一间技师房；解绑只把 active 改成 false（历史留着）。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_terminals_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| staff_id | bigint |  |  |  | staff | 用哪个终端号（岗位 room_terminal 的账号）绑的；旧做法（device_hash 为空）时就是那间房专用的账号 |
| space_id | bigint |  |  |  | spaces |  |
| note | text |  |  | ''::text |  |  |
| active | boolean |  |  | true |  |  |
| last_seen_at | timestamp with time zone |  | 是 |  |  | 终端最近一次取数据的时刻（每 15 秒最多记一次）：后台看在不在线 |
| created_by | bigint |  |  |  | staff | 谁绑的：设备上绑的是登录的终端号，旧做法是后台操作的店长 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| ended_by | bigint |  | 是 |  | staff |  |
| ended_at | timestamp with time zone |  | 是 |  |  |  |
| device_hash | text |  | 是 |  |  | 设备钥匙的 sha256（十六进制）：设备在房间里用终端号登录、选房型房号绑定时生成，钥匙只在那台设备上；空 = 旧做法，按账号认（一个账号一间） |

### room_type_imports

房型台账导入记录（2026-12-07）：方式 replace 更替所有房型 / overlay 覆盖房型，房型与房间的新建、更新、未变、停用条数，没确认的新房型；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_type_imports_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| mode | text |  |  |  |  |  |
| file_name | text |  |  |  |  |  |
| file_sha256 | text |  |  |  |  |  |
| type_count | integer |  |  |  |  |  |
| created_types | integer |  |  | 0 |  |  |
| updated_types | integer |  |  | 0 |  |  |
| unchanged_types | integer |  |  | 0 |  |  |
| removed_types | integer |  |  | 0 |  | 「只用导入的房型」去掉的房型数：987 起是删掉（从台账拿掉），之前是停用 |
| created_rooms | integer |  |  | 0 |  |  |
| updated_rooms | integer |  |  | 0 |  |  |
| removed_rooms | integer |  |  | 0 |  | 「只用导入的房型」去掉的房间数：987 起是删掉（从台账拿掉），之前是停用 |
| skipped_types | text[] |  |  | '{}'::text[] |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### room_type_member_prices

8.0.20 会员联动房价（docs/ERP_V8020.md 第 6 节，JX-G / JX8）。 · room_type_member_prices：房型按档级的会员价（某一档起；高档没单独设的用比它低的最近一档）。全天房是每晚、钟点房是每段。 （建表：139_room_member_prices）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| room_type_id | bigint | PK |  |  | room_types |  |
| grade | smallint | PK |  |  |  |  |
| price | integer |  |  |  |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### room_types

房型 （建表：024_rooms）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_types_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| price | integer |  |  |  |  | 分：全天房每晚、钟点房每段（房费是账单明细，单价要大于 0） |
| block_minutes | integer |  | 是 |  |  | 钟点房每段分钟；全天房为空 |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### room_waits

排队等房（1206-05）：没有能做这个项目的空房时客人排队，房间空出来时按排队先后留给项目对得上的那位；只记排队与留房，不挂账、不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('room_waits_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| client_key | uuid |  |  |  |  | 排进去时的操作编号（同一编号原样重提返回这一行） |
| visit_id | bigint |  |  |  | visits | 哪位客人（来访）；一位客人同时只排一个 |
| item_id | bigint |  |  |  | service_items | 要做的项目（按它的可用房型、可用房间找房） |
| tier | text |  | 是 |  |  | 选了的档次（双价项目的专业价 / 资深价；安排时带上，可改） |
| status | text |  |  | 'waiting'::text |  | waiting 排着 / held 有房间留给他了（held_space_id）/ done 已安排进房 / cancelled 前台取消 / left 客人已结账离店 |
| held_space_id | bigint |  | 是 |  | spaces | 留给他的房间（房间空出来时按排队先后留；别的客人不能登记进这间房，直到安排、取消或房间又不空了——那时放回排队、这一列清空）；安排、取消、离店以后留着当记录 |
| held_at | timestamp with time zone |  | 是 |  |  | 什么时候留的房 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| ended_at | timestamp with time zone |  | 是 |  |  | 安排进房、取消或客人离店的时刻 |
| ended_by | bigint |  | 是 |  | staff |  |
| target_category_id | bigint |  | 是 |  | room_categories | 排队等房指定的目标房型（room_categories.id）；空 = 兼容升级前按项目可用房间自动匹配；指定房型时若该房型未满拦截排队，留房优先匹配该房型 |
| vip | boolean |  |  | false |  | 排队等房时是否加入 VIP 优先服务队列（与手动优先保护客人同等优先，遵循 2:1 实际插队规则） |
| priority_protected_at | timestamp with time zone |  | 是 |  |  | 普通客人等满 20 分钟后由员工手动加入「优先保护」的时刻；不修改原 created_at，保留原登记时间参与优先队列排序 |
| priority_protected_by | bigint |  | 是 |  | staff | 手动将该条排队等房纳入「优先保护」的经办员工 |

### rooms

房间 （建表：024_rooms）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('rooms_id_seq'::regclass) |  |  |
| room_no | text |  |  |  |  |  |
| floor | text |  |  | ''::text |  |  |
| room_type_id | bigint |  |  |  | room_types |  |
| housekeeping | text |  |  | 'clean'::text |  | 打扫状态：已打扫（没人住时就是空闲）、待打扫、维修（要写原因）；在住看有没有未退房的入住单 |
| maintenance_note | text |  | 是 |  |  |  |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| space_id | bigint |  | 是 |  | spaces | 客房房间挂接空间（RQ-003 剩余项）：一个空间最多挂一间房 |
| store_id | bigint |  |  | yuzu_store() | stores |  |

### schema_migrations

已执行的迁移（src/server/migrate.ts 记录；迁移只增不改）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| version | text | PK |  |  |  |  |
| applied_at | timestamp with time zone |  |  | now() |  |  |

### service_item_prices

Batch 2.3：消费项目多档价格与属性（店主 2026-10-27 #8） · 同一项目可设「标准 / 专业 / 优选」多档价格，某一档不提供时不设； · 项目属性：时长、仅限某一性别（如私汤木桶浴仅女宾）、力道、精油、热疗、「超人气」——不影响计价； （建表：009_price_tiers）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| item_id | bigint | PK |  |  | service_items |  |
| tier | text | PK |  |  |  |  |
| price | bigint |  |  |  |  |  |

### service_item_spec_history

项目按价目表改时长、分类以前是什么样（店主 2026-12-26，docs/PRICE_CATALOG.md 第 19 节）：改之前挂的单，技师提成照旧按这里的算；只追加，没改过的项目没有行。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('service_item_spec_history_id_seq'::regclass) |  |  |
| item_id | bigint |  |  |  | service_items |  |
| category | text |  |  |  |  | 改之前的分类（提成的板块按它认） |
| duration_minutes | integer |  | 是 |  |  | 改之前的时长（分钟），没设过的为空 |
| until_at | timestamp with time zone |  |  | clock_timestamp() |  | 用到什么时候为止：这个时刻以前挂的单（bill_lines.posted_at）按这一行算 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| room_group_id | bigint |  | 是 |  |  | 变更前的唯一项目分类（item_room_groups.id，只追加历史快照，有意不挂外键以免删除已清空的空分类时触发 ON DELETE SET NULL 改写只追加历史记录） |

### service_item_store_prices

8.0.22 价目按店覆盖（docs/MULTISTORE_V8022.md 第 10 节，MD4）：价目表全公司一套；第二家店可以对某个项目的某一档单独定价。 挂账、菜单取价时先看当前门店有没有单独的价，没有用全公司的；本店不用这张表（与以往完全一样）。 （建表：157_store_prices）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  |  | stores |  |
| item_id | bigint | PK |  |  | service_items |  |
| tier | text | PK |  |  |  |  |
| price | bigint |  |  |  |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### service_items

浴族 yuzu 初始结构 约定：金额一律为整数「分」(bigint)；已入账的单据与流水只追加，不修改、不删除， 纠错通过新增撤销/冲正记录完成。 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('service_items_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| category | text |  |  | ''::text |  |  |
| price | bigint |  |  |  |  |  |
| active | boolean |  |  | true |  |  |
| sort_order | integer |  |  | 0 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| duration_minutes | integer |  | 是 |  |  |  |
| gender | text |  | 是 |  |  |  |
| strength | text |  | 是 |  |  |  |
| essential_oil | boolean |  |  | false |  |  |
| heat_therapy | boolean |  |  | false |  |  |
| popular | boolean |  |  | false |  |  |
| note | text |  |  | ''::text |  |  |
| technician_required | boolean |  |  | false |  |  |
| station_id | bigint |  | 是 |  | kitchen_stations |  |
| zone_id | bigint |  | 是 |  | zones | 价目项目在哪个区消费（后台配；没配的项目不推导） |
| dining_outlet | text |  | 是 |  |  |  |
| dining_group | text |  |  | ''::text |  |  |
| dish_image_id | bigint |  | 是 |  | emenu_images | ④ 菜品自己的图片 菜品表、点单时的选项弹窗用；空着的带出电子菜单里那道菜的图（电子菜单的图仍在后台「电子菜单」里维护） |
| dish_sort | integer |  | 是 |  |  |  |
| dish_deleted_at | timestamp with time zone |  | 是 |  |  |  |
| dish_deleted_by | bigint |  | 是 |  | staff |  |
| catalog_key | text |  | 是 |  |  |  |
| catalog_managed | boolean |  |  | false |  |  |
| catalog_category_code | text |  | 是 |  |  |  |
| catalog_category_name | text |  | 是 |  |  |  |
| catalog_group | text |  | 是 |  |  |  |
| catalog_sort | integer |  | 是 |  |  |  |
| catalog_code | text |  | 是 |  |  |  |
| price_mode | text |  |  | 'fixed'::text |  |  |
| sale_windows | jsonb |  | 是 |  |  |  |
| no_service_fee | boolean |  |  | false |  | 不收服务费（FJ26、FJ45，迁移 702）：勾上的项目（开瓶费、赔偿费）照价挂账，手牌结账、团员结账、桌台结账算服务费时不进基数；按结账时的勾选算 |
| dish_purged_at | timestamp with time zone |  | 是 |  |  | 已清理的时刻（店主 2026-12-16 LS17，升级 763 一次清掉当时「已删除的菜」）：哪里都不列、不能恢复、不能再上架；以前的账单、报表照旧 |
| room_category_ids | bigint[] |  |  | '{}'::bigint[] |  | 可用房型（1206-05，room_categories.id）：整类房都能做；与 room_space_ids 都空 = 不限房 |
| room_space_ids | bigint[] |  |  | '{}'::bigint[] |  | 可用房间（1206-05，spaces.id）：单独勾的房间、床位；与 room_category_ids 都空 = 不限房 |
| dish_name_en | text |  |  | ''::text |  | 菜品的英文名（价目表零点菜品落库时写）：菜品管理里显示，生成电子菜单初稿时带到电子菜单；空 = 没有英文 |
| dish_unit | text |  |  | ''::text |  | 菜品的单位（份、位……，价目表零点菜品落库时写）：生成电子菜单初稿时带过去；空 = 没写 |
| sale_periods | text[] |  | 是 |  |  | 按餐段卖（菜单配置 MC8）：空 = 照旧看 sale_windows（没设的全天）；{all} = 全天；其余为卖的几个餐段（早 breakfast、午 lunch、晚 dinner、夜宵 supper），两个餐段中间的空档不卖 |
| dish_menu_name | text |  |  | ''::text |  | 平板上显示的菜名（菜品理顺 LS10）：空 = 用菜名；升级时电子菜单里的菜名与菜名不一样的写在这里（平板不变）。账单、出品单照旧记菜名 |
| dish_tagline | text |  |  | ''::text |  | 平板上菜名后面的小字（卖点）：（煎档）、(2只)；最多 40 个字 |
| dish_tagline_en | text |  |  | ''::text |  | 小字的英文；空着时平板英文模式显示中文 |
| dish_intro | text |  |  | ''::text |  | 平板上的介绍；最多 200 个字 |
| dish_intro_en | text |  |  | ''::text |  | 介绍的英文；最多 400 个字符 |
| dish_attrs | text[] |  |  | '{}'::text[] |  | 平板上的属性行（口味标签）：产地：法国 / 年份：NV，最多 3 行 |
| dish_attrs_en | text[] |  |  | '{}'::text[] |  | 属性行的英文（一行一条，最多 3 条） |
| dish_unit_en | text |  |  | ''::text |  | 单位的英文（份 → portion）；空 = 用内置的常见单位英文 |
| dish_detail_image_id | bigint |  | 是 |  | emenu_images | 平板上点开一道菜看的详情大图（菜品理顺 LS3）；空 = 用列表那张图 |
| water_gift | boolean |  |  | true |  | 参与水吧赠送（WG5，迁移 945）：水吧出品口的收费菜品勾上的，门票客人每 2 小时免一杯时算它；默认 true，别的出品口的菜不看它 |
| clock_kind | text |  | 是 |  |  | 钟型（12.08）：single 单钟、double 双钟（正式表时长后的括号）；空 = 没标 |
| prep_minutes | integer |  | 是 |  |  | 泡池派钟后的准备分钟（12.08）：空 = 按区域、门店默认（钟房规则） |
| massage_room_types | text[] |  | 是 |  |  | 价目表生效时同步的康美项目适用房型（业态列表）。空值按价目板块匹配，房间或房型白名单另外核对 |
| room_group_id | bigint |  | 是 |  | item_room_groups | 这个项目归哪个按摩项目分类（item_room_groups.id）；空 = 按项目原来的分类排房（升级前一样）。只对要技师的项目有用 |
| catalog_stop_at | timestamp with time zone |  | 是 |  |  | 价目表里没有这个技师项目了、等着自动停用：从什么时候起等（有人在做、在排队、有预约，或次卡、兑换券没用完时先不停，每分钟再看一次）；空 = 不用停 |
| catalog_category_kept | boolean |  |  | false |  | 价目表新建的项目，分类照同板块的老项目、不跟板块名走（店主 2026-12-26） |
| dish_spec | text |  |  | ''::text |  | 饮品或菜品的基础规格/容量（如 550ml、330ml/瓶；最多 24 个字，前后不带空格）；空 = 未填 |

### session_amendments

改已做完的安排（8.3.57 FL4，房5）：只追加。改技师、项目、钟数：原钟单的明细作废、另挂一笔、另建一张照原来时间的已下钟钟单（new_session_id）；改为不收费只作废明细；恢复收费照作废前的明细再挂一笔、记回原钟单。金额单位分

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('session_amendments_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| visit_id | bigint |  |  |  | visits |  |
| session_id | bigint |  |  |  | technician_sessions | 改的是哪一张已下钟的钟单 |
| new_session_id | bigint |  | 是 |  | technician_sessions | 改完的那一张（改技师、改项目、改钟数另建的已下钟钟单）；改为不收费、恢复收费为空（记在原钟单上） |
| kind | text |  |  |  |  | technician 改技师 / item 改项目 / clocks 改钟数 / free 改为不收费 / restore 恢复收费 |
| amount_before | integer |  |  |  |  | 改之前这张钟单在手牌上的金额；单位：分 |
| amount_after | integer |  |  |  |  | 改之后的金额（改为不收费为 0）；单位：分 |
| detail | jsonb |  |  | '{}'::jsonb |  | 改之前、改之后的技师、项目、钟数（当时的快照） |
| reason | text |  |  |  |  |  |
| op_key | uuid |  |  |  |  | 操作编号（挂账一类 bill_post） |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### sessions

浴族 yuzu 初始结构 约定：金额一律为整数「分」(bigint)；已入账的单据与流水只追加，不修改、不删除， 纠错通过新增撤销/冲正记录完成。 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| token_hash | text | PK |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| last_seen_at | timestamp with time zone |  |  | now() |  |  |
| expires_at | timestamp with time zone |  |  |  |  |  |
| ip | text |  | 是 |  |  |  |
| user_agent | text |  | 是 |  |  |  |
| store_id | bigint |  | 是 |  | stores | 会话的当前门店（空 = 按员工挂的第一家，没挂的是本店） |

### settings

经营设置（键值） （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| key | text | PK |  |  |  |  |
| value | jsonb |  |  |  |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |

### shift_blind_counts

8.2.30 交班盲点：看到应有现金之前提交的实点（实点现金：分；实点港元：港仙），只追加，交班时实点要与它一致

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| shift_id | bigint | PK |  |  | shifts |  |
| counted_cash | bigint |  |  |  |  | 提交的实点现金（分，bigint，与 shifts.counted_cash 一致） |
| counted_hkd | integer |  | 是 |  |  | 提交的实点港元（港仙）；本班次当时没收过港元为空 |
| counted_by | bigint |  |  |  | staff |  |
| counted_at | timestamp with time zone |  |  |  |  |  |

### shift_members

v0.7.28 ⑨（主线）：按钱箱交班（N11，设计见 docs/SCHEDULE_FINISH.md 第 10 节）。 · 交班方式是经营规则（settings 表的 shift_mode：person 按人交班，默认、就是现在的做法； （建表：059_shift_drawers）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('shift_members_id_seq'::regclass) |  |  |
| shift_id | bigint |  |  |  | shifts |  |
| staff_id | bigint |  |  |  | staff |  |
| joined_at | timestamp with time zone |  |  |  |  |  |
| left_at | timestamp with time zone |  | 是 |  |  |  |
| left_by | bigint |  | 是 |  | staff | 谁让他离开的：本人离开钱箱，或交班的人（交班时所有人一起离开） |

### shifts

Batch 3 · S3.4：交班（店主 2026-10-27 #11：店员交班时需要做交班表或日结） · 当班员工开班时登记备用金；交班时系统按本班次（开班到交班）本人经办、仍有效的结账与充值汇总各收款方式， 算出应有现金 = 备用金 + 现金收款，员工实点现金后交班，差额（长款 / 短款）与汇总快照一起留存； （建表：015_shifts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('shifts_id_seq'::regclass) |  |  |
| shift_no | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| status | text |  |  | 'open'::text |  |  |
| business_date | date |  |  |  |  |  |
| started_at | timestamp with time zone |  |  |  |  |  |
| opening_cash | bigint |  |  |  |  | 备用金（开班时抽屉里的现金，分） |
| ended_at | timestamp with time zone |  | 是 |  |  |  |
| expected_cash | bigint |  | 是 |  |  | 交班时系统算出的应有现金、员工实点的现金 |
| counted_cash | bigint |  | 是 |  |  |  |
| summary | jsonb |  | 是 |  |  | 交班时的汇总快照（各收款方式、单据数、反结账提醒等） |
| note | text |  |  | ''::text |  |  |
| handed_to | bigint |  | 是 |  | staff | 接班人（可不填） |
| closed_by | bigint |  | 是 |  | staff |  |
| legacy_window | boolean |  |  | false |  | 已有班次（含升级时仍未交班的）记为 true，之后开的班次默认 false；只加列、不改已有行（交班记录的保护触发器不受影响） |
| legacy_refund | boolean |  |  | false |  | ⑥ 反结账退款的交班口径（店主 2.5：现金退款扣减反结账人班次的应有现金，原单仍算在收款时的班次）只用于升级之后开的班次。 升级时已有的班次（含仍未交班的）里做的反结账仍按原口径：反结账人的班次只列提醒、不扣现金，原单也不计入收款时的班次。 同一张单在两个班次里按同一口径计算：升级前已交班的快照、升级时仍未交班的班次与之后开的班次合起来对得上。 |
| drawer | text |  | 是 |  |  |  |
| drawer_name | text |  | 是 |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| expected_hkd | integer |  | 是 |  |  | 8.2.30：交班时应有港元（港仙）；本班次没收过港元为空 |
| counted_hkd | integer |  | 是 |  |  | 8.2.30：交班时实点港元（港仙）；本班次没收过港元为空 |

### sms_outbox

8.0.4 会员体系整改（docs/MEMBERSHIP_V804.md）： · 第 9.1 节 买一赠一券：券模板加种类 bogo——买的项目 buy_item_id，赠的项目沿用 exchange_item_id； 可选的赠品出库设置（物料、每份出库数量、出哪个仓）； （建表：089_coupon_campaigns）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('sms_outbox_id_seq'::regclass) |  |  |
| member_id | bigint |  | 是 |  | members |  |
| phone | text |  |  |  |  |  |
| purpose | text |  |  |  |  |  |
| params | jsonb |  |  |  |  | 短信模板的变量（阿里云模板参数）与按变量拼好的全文（页面显示、导出手动发用） |
| content | text |  |  |  |  |  |
| campaign_id | bigint |  | 是 |  | coupon_campaigns |  |
| status | text |  |  | 'pending'::text |  |  |
| attempts | integer |  |  | 0 |  |  |
| last_error | text |  | 是 |  |  |  |
| provider | text |  | 是 |  |  |  |
| provider_ref | text |  | 是 |  |  |  |
| dedupe_key | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| sent_at | timestamp with time zone |  | 是 |  |  |  |
| claimed_until | timestamp with time zone |  | 是 |  |  | 8.0.4 短信待发箱的认领租约（Codex 自动审查 8603568，docs/MEMBERSHIP_V804.md 第 14 节）： 原来认领只在一个短事务里锁住、次数加一，事务提交以后这几条还是「待发」，前一批还没发完、下一分钟的一批（同一进程里也会叠在一起） 又能认领到同一条，一条短信会发两次。认领时写一个租约（到什么时候为止由这一批在发），租约内别的批次不认领； 发完（成功、失败）清掉； |

### sourcing_events

v0.7.29 ERP 采购五项⑤（主线）：询价比价与定标（E5–E8，设计见 docs/ERP_PURCHASING.md 第 6 节）。 · 询价单：标题、要货日期、物料与数量（采购单位，建好不改），状态 询价中 → 已定标（可撤销定标回到询价中）/ 已撤销； （建表：072_sourcing）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('sourcing_events_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| title | text |  |  |  |  |  |
| status | text |  |  | 'open'::text |  |  |
| need_by | date |  | 是 |  |  |  |
| note | text |  |  | ''::text |  |  |
| awarded_quote_id | bigint |  | 是 |  | sourcing_quotes |  |
| award_reason | text |  | 是 |  |  |  |
| single_source | boolean |  |  | false |  |  |
| awarded_by | bigint |  | 是 |  | staff |  |
| awarded_at | timestamp with time zone |  | 是 |  |  |  |
| cancel_reason | text |  | 是 |  |  |  |
| client_key | uuid |  |  |  |  | 页面带操作编号：同一编号、同样的内容重提返回原询价单，内容不同拒绝（只用自己的列，不动共用的幂等表） |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| is_synthetic | boolean |  |  | false |  |  |

### sourcing_line_requests

v0.7.30（主线）：询价接上需求单与补货建议（v0.7.29 的已知问题，见 docs/HANDOFF_V0729.md 第 6 节）。 · 从需求单发起询价时，询价单的每一行记下来自哪几行需求（同一物料的几行需求可以并成询价单的一行）； （建表：074_sourcing_requests）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| sourcing_line_id | bigint | PK |  |  | sourcing_lines |  |
| request_line_id | bigint | PK |  |  | purchase_request_lines |  |

### sourcing_lines

v0.7.29 ERP 采购五项⑤（主线）：询价比价与定标（E5–E8，设计见 docs/ERP_PURCHASING.md 第 6 节）。 · 询价单：标题、要货日期、物料与数量（采购单位，建好不改），状态 询价中 → 已定标（可撤销定标回到询价中）/ 已撤销； （建表：072_sourcing）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('sourcing_lines_id_seq'::regclass) |  |  |
| event_id | bigint |  |  |  | sourcing_events |  |
| line_no | integer |  |  |  |  |  |
| material_id | bigint |  |  |  | materials |  |
| purchase_qty_milli | bigint |  |  |  |  |  |
| purchase_unit | text |  |  |  |  |  |
| factor_milli | bigint |  |  |  |  |  |
| base_qty_milli | bigint |  |  |  |  |  |
| spec | text |  |  | ''::text |  |  |

### sourcing_quote_lines

v0.7.29 ERP 采购五项⑤（主线）：询价比价与定标（E5–E8，设计见 docs/ERP_PURCHASING.md 第 6 节）。 · 询价单：标题、要货日期、物料与数量（采购单位，建好不改），状态 询价中 → 已定标（可撤销定标回到询价中）/ 已撤销； （建表：072_sourcing）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| quote_id | bigint | PK |  |  | sourcing_quotes |  |
| sourcing_line_id | bigint | PK |  |  | sourcing_lines |  |
| price_cents | bigint |  |  |  |  | 单位：分 |
| amount_cents | bigint |  |  |  |  | 单位：分 |

### sourcing_quotes

v0.7.29 ERP 采购五项⑤（主线）：询价比价与定标（E5–E8，设计见 docs/ERP_PURCHASING.md 第 6 节）。 · 询价单：标题、要货日期、物料与数量（采购单位，建好不改），状态 询价中 → 已定标（可撤销定标回到询价中）/ 已撤销； （建表：072_sourcing）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('sourcing_quotes_id_seq'::regclass) |  |  |
| event_id | bigint |  |  |  | sourcing_events |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| status | text |  |  | 'active'::text |  |  |
| goods_cents | bigint |  |  |  |  | 单位：分 |
| freight_cents | bigint |  |  | 0 |  | 单位：分 |
| pay_terms | text |  |  |  |  |  |
| credit_days | integer |  |  | 0 |  |  |
| delivery_days | integer |  | 是 |  |  |  |
| valid_until | date |  | 是 |  |  |  |
| note | text |  |  | ''::text |  |  |
| withdraw_reason | text |  | 是 |  |  |  |
| withdrawn_by | bigint |  | 是 |  | staff |  |
| withdrawn_at | timestamp with time zone |  | 是 |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| via_link_id | bigint |  | 是 |  | supplier_links | 报价从哪来：员工登记的为空；供应商在链接里报的记链接 |
| image_ids | bigint[] |  |  | '{}'::bigint[] |  | 报价截图（erp_images，scope = quote；只给看得到单价的人看）；供应商在链接里报的不用附，为空 |

### space_aliases

别名：品牌名、编码图原始标注、旧名；只追加，停用一次 （建表：032_spaces）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('space_aliases_id_seq'::regclass) |  |  |
| space_id | bigint |  |  |  | spaces |  |
| alias | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| retired_by | bigint |  | 是 |  | staff |  |
| retired_at | timestamp with time zone |  | 是 |  |  |  |

### space_imports

导入记录（同一个文件只能写入一次） （建表：032_spaces）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('space_imports_id_seq'::regclass) |  |  |
| kind | text |  |  |  |  |  |
| file_name | text |  |  |  |  |  |
| file_sha256 | text |  |  |  |  |  |
| row_count | integer |  |  |  |  |  |
| created_count | integer |  |  |  |  |  |
| skipped_count | integer |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### space_room_events

④ 房间事件（只追加） （建表：190_room_center）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('space_room_events_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| space_id | bigint |  |  |  | spaces |  |
| kind | text |  |  |  |  |  |
| registration_id | bigint |  | 是 |  | room_registrations |  |
| detail | jsonb |  |  | '{}'::jsonb |  | 手牌号、项目、技师、金额、原因、换到哪间……（显示用的快照） |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### space_room_states

② 房态行 （建表：190_room_center）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| space_id | bigint | PK |  |  | spaces |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| cleaned_at | timestamp with time zone |  |  |  |  | 最近一次「清洁完成」的时刻；这以后用过（钟单做完、使用单结束、退房、手动标）就是待清 |
| dirty_at | timestamp with time zone |  | 是 |  |  | 手动标成待清、换房换出去的时刻与说明 |
| dirty_note | text |  |  | ''::text |  |  |
| maintenance | boolean |  |  | false |  |  |
| maintenance_reason | text |  | 是 |  |  |  |
| maintenance_until | timestamp with time zone |  | 是 |  |  | 预计完成时间 |
| maintenance_at | timestamp with time zone |  | 是 |  |  |  |
| maintenance_by | bigint |  | 是 |  | staff |  |
| merged_into | bigint |  | 是 |  | spaces | 并房：并到哪一间（主房）；主房自己这一项为空 |
| version | integer |  |  | 0 |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| inspect_at | timestamp with time zone |  | 是 |  |  | 清洁完成、等查房的那一刻（店主 2026-12-14，待清 → 待查 → 空闲）；有值且房间没再用过的是「待查」，查房完成清掉；规则关了的清洁完成不记 |
| auto_dirty_from | timestamp with time zone |  | 是 |  |  | 下钟后自动转待清（CRM 房态 P02 需求 2）：按哪一次下钟起算的（房里客人最后一个下钟的时刻）；没在倒计时为空 |
| auto_dirty_at | timestamp with time zone |  | 是 |  |  | 下钟后自动转待清：到这个时刻自动按退房收尾、转待清（起算时刻 + 当时后台设的分钟数）；没在倒计时为空 |
| blocked_at | timestamp with time zone |  | 是 |  |  | 占用的时刻（店主 2026-12-18）：有值的房间是「占用」，不参与自动派房，不能登记、开单、派钟、计费；取消占用清空 |
| blocked_reason | text |  | 是 |  |  | 占用的原因（2–100 字，必填）；没占用为空 |
| blocked_by | bigint |  | 是 |  | staff | 谁设的占用（员工）；没占用为空 |

### space_usage_charges

v0.7.28 ②（主线）：派对房等「开单即占用」的计费（设计见 docs/SCHEDULE_FINISH.md 第 3 节，N2、N3）。 计费规则在设置 usage_rules.pricing 里（按业态：房费项目、起步时长、计费单位、开台费项目），没设的业态照旧不收费。 （建表：052_usage_charges）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| usage_id | bigint |  |  |  | space_usages |  |
| kind | text |  |  |  |  | 房费 fee / 开台费 open_fee / 加钟 extra（8.2.20：基础价含起步时长、起步以后按加钟价另记） |
| line_id | bigint | PK |  |  | bill_lines |  |
| minutes | integer |  |  |  |  | 实际用了多久、按多久计费（开台费这两项记 0） |
| charged_minutes | integer |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| guest_id | bigint |  | 是 |  | space_usage_guests | 按人按小时（5e-3b-2，JG44）：这条房费是哪张手牌的哪一段（space_usage_guests）；带门票的记在他自己的手牌账单上，没门票的挂付费人。别的使用单为空（一张使用单一种一条） |

### space_usage_guests

使用单里每张手牌的一段：从登记起算、移出停；一张使用单同时只有一位付费人（主手牌）。① 按人按小时的（电竞房、拼豆房，5e-3b）：房费按人一段一行，有门票的挂自己的手牌，没门票的挂付费人；② 棋牌房、轰趴房登记的客人，不挂房费（派对房、娱乐室同样）：第一次加人才写，房费只挂付费人，没加过人的没有行、挂开单那位。金额在明细上，这里不存金额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('space_usage_guests_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 所属门店 |
| usage_id | bigint |  |  |  | space_usages |  |
| visit_id | bigint |  |  |  | visits |  |
| payer | boolean |  |  | false |  | 房费挂在这位的手牌账单上（默认开单的那位，能改）；一张使用单同时只有一位 |
| joined_at | timestamp with time zone |  |  |  |  |  |
| joined_by | bigint |  |  |  | staff |  |
| left_at | timestamp with time zone |  | 是 |  |  |  |
| left_by | bigint |  | 是 |  | staff |  |
| left_kind | text |  | 是 |  |  | 这一段怎么停的：leave 移出 / end 结束使用 / checkout 结账自动移出 / cancel 撤单；没停为空 |

### space_usages

① 使用单 （建表：036_floorplan_finish）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('space_usages_id_seq'::regclass) |  |  |
| usage_no | text |  |  |  |  |  |
| space_id | bigint |  |  |  | spaces |  |
| visit_id | bigint |  |  |  | visits | 使用人：在店客人（手牌账单上记费用） |
| bill_id | bigint |  |  |  | bills |  |
| guests | integer |  |  | 1 |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'open'::text |  |  |
| business_date | date |  |  |  |  |  |
| opened_at | timestamp with time zone |  |  |  |  |  |
| opened_by | bigint |  |  |  | staff |  |
| open_key | uuid |  |  |  |  |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| closed_by | bigint |  | 是 |  | staff |  |
| close_kind | text |  | 是 |  |  | 怎么结束的：手动结束 / 使用人结账 / 撤销来访 / 开错了撤单 |
| close_reason | text |  | 是 |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| price | jsonb |  | 是 |  |  | 开单那一刻价格表那一行的收法快照（{plan, department, categoryId}，金额单位分）：「新房费计价」打开以后开的轰趴房才有，结束时照它算；没有的照价目表或业态计费（5e-3a） |
| price_tier_hours | smallint |  | 是 |  |  | 开单选的套餐档（小时）：带 price 的才有；超了自动升档，只升不降（FJ10） |

### spaces

空间（房间）：编码图的编码做主键（D6 方案 A），缺号不补 编码最多 8 位（与客房房号的长度一致：客房挂接后房号就是编码） （建表：032_spaces）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('spaces_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| floor_id | bigint |  |  |  | floors |  |
| zone_id | bigint |  | 是 |  | zones |  |
| business_type | text |  |  |  |  |  |
| capacity | integer |  | 是 |  |  |  |
| area_centi_m2 | integer |  | 是 |  |  | 面积 × 100（㎡，两位小数） |
| display_name | text |  |  |  |  |  |
| name_en | text |  |  | ''::text |  |  |
| sellable | boolean |  |  | true |  |  |
| verify_status | text |  |  | 'confirmed'::text |  | 核对状态：已核对 / 推断（图上没直接写，按就近标签或品牌图推断）/ 待现场核对 |
| verified_by | bigint |  | 是 |  | staff |  |
| verified_at | timestamp with time zone |  | 是 |  |  |  |
| verify_note | text |  | 是 |  |  |  |
| source_label | text |  |  | ''::text |  | 编码图原始标注（如「足浴 C301 2人间」） |
| note | text |  |  | ''::text |  |  |
| active | boolean |  |  | true |  |  |
| import_id | bigint |  | 是 |  | space_imports |  |
| version | integer |  |  | 1 |  | 版本号：编辑、核对、设区域各加 1（别名、客房挂接不改这一行） |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| hall_zone_id | bigint |  | 是 |  | hall_zones |  |
| bed_no | text |  | 是 |  |  | 床位号（迁移 773，休息大厅自定义编号）：2～10 位大写字母或数字，全店唯一、不与空间编码重复；空为用空间编码 |
| order_outlets | text[] |  | 是 |  |  | 房态点单开关的单间覆盖（迁移 774）：空为跟房型 |
| room_category_id | bigint |  | 是 |  | room_categories | 直接指定的房态中心房型（房型台账导入按房号写）；空 = 照旧按业态归房型 |
| room_kind | text |  |  | ''::text |  | 几人房（房型台账「房间备注」里的类型，如 单人间、双人间）；空 = 没写 |
| deleted_at | timestamp with time zone |  | 是 |  |  | 从台账删除的时刻（店主 2026-12-12）：删了的一定停用，台账、房态房型、停用列表都不列；历史单据照旧。改回在用时触发器清掉（导入写到同一个房号时恢复） |
| deleted_by | bigint |  | 是 |  | staff | 谁删的（与 deleted_at 同有同无） |

### staff

员工与登录 （建表：001_init）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('staff_id_seq'::regclass) |  |  |
| username | text |  |  |  |  |  |
| display_name | text |  |  |  |  |  |
| role | text |  |  |  |  |  |
| password_hash | text |  |  |  |  |  |
| must_change_password | boolean |  |  | false |  |  |
| active | boolean |  |  | true |  |  |
| last_login_at | timestamp with time zone |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| duties | text[] |  |  | '{}'::text[] |  |  |
| department_id | bigint |  | 是 |  | departments |  |
| system | boolean |  |  | false |  | 系统账号：只做系统入账的经办人（线上充值记「小程序」），不能登录（停用、密码不可用），不出现在员工、排班、交班里。 第一次线上入账时才建（system.mp），新装的库、测试库里的员工不受影响 |
| position | text |  | 是 |  |  |  |
| permission_adjust | jsonb |  |  | '{}'::jsonb |  |  |
| needs_position | boolean |  |  | false |  |  |
| position_chosen_at | timestamp with time zone |  | 是 |  |  |  |
| auth_card_uid | text |  | 是 |  |  | 当场授权的权限卡芯片号（8.3.29 I17）：写法同 hand_tags.card_uid（大写字母与数字 4–32 位）；空 = 没绑。全库唯一，不能同时是手牌或技师工牌 |
| auth_pin_hash | text |  | 是 |  |  | 当场授权的 6 位授权密码（8.3.29 I17）：整个密码的 scrypt 摘要（与登录密码同一套），系统生成、只显示一次；空 = 没有。点选授权人后输它，输错与登录共用限次 |
| auth_pin_updated_at | timestamp with time zone |  | 是 |  |  | 授权密码什么时候生成的；与 auth_pin_hash 同时有、同时空 |
| auth_quick_version | integer |  |  | 0 |  | 授权密码、权限卡的版本号：每次生成、收回、绑、解绑与「作废还没回音的那一次」都加 1；请求带上读到的版本号，对不上就拒绝（晚到的旧请求不会覆盖后来的改动） |

### staff_order_pins

② 点单密码 6 位数字一共只有一百万种，库泄露后怎么加密都能很快试出来，防护在线上（要先登录平板账号、输错限次、每次确认记审计）。 库里不存明文：pin_hash 是整个密码的 scrypt 摘要（与登录密码同一套）；slot 是密码的前三位，用来按密码找到人， 系统生成时保证不重复（唯一约束兜底）。 （建表：121_emenu）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| slot | text |  |  |  |  |  |
| pin_hash | text |  |  |  |  |  |
| set_by | bigint |  |  |  | staff |  |
| set_at | timestamp with time zone |  |  | now() |  |  |

### staff_profiles

OA-01（店主 2026-11-22《企业 OA 审批 + 考勤打卡系统需求文档》，docs/OA.md 第 4 节，OA1–OA5）：组织架构与员工档案。 部门沿用 8.1.18 的 15 个部门（org_departments，OA1：不增删），补「上级部门」与「指定主管」； （建表：210_oa_org）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| emp_no | text |  | 是 |  |  |  |
| phone | text |  | 是 |  |  |  |
| hire_date | date |  | 是 |  |  |  |
| leave_date | date |  | 是 |  |  |  |
| status | text |  |  | 'active'::text |  |  |
| version | integer |  |  | 1 |  | 乐观并发：后台改档案带着页面看到的版本，别人先改过就不能覆盖 |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| job_title_id | bigint |  | 是 |  | oa_job_titles | 职位（oa_job_titles，8.3.64） |
| grade | text |  | 是 |  |  | 职级（8.3.64，自由填写，如 P3、主管级） |

### staff_stores

员工挂哪几家店；店主不用挂（所有门店都能进）；没挂任何门店的员工按本店算（以往直接建的账号照常能用） （建表：153_stores）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| store_id | bigint | PK |  |  | stores |  |
| last_used_at | timestamp with time zone |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### stock_alerts

库存预警记录（8.3.16 FR-09）：总仓结存低于物料的低库存下限时记一条，回到下限以上自动解除；数量为千分之一库存单位

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('stock_alerts_id_seq'::regclass) |  |  |
| material_id | bigint |  |  |  | materials |  |
| raised_at | timestamp with time zone |  |  | now() |  |  |
| stock_milli | bigint |  |  |  |  | 记预警时的总仓结存（千分之一库存单位） |
| threshold_milli | bigint |  |  |  |  | 记预警时的低库存下限（千分之一库存单位） |
| notify_at | timestamp with time zone |  |  |  |  | 该提醒的时间：实时的等于记录时间，按每天固定时间的是之后第一个那个时间 |
| resolved_at | timestamp with time zone |  | 是 |  |  | 回到下限以上（或不再需要预警）自动解除的时间；没解除为空 |
| resolved_stock_milli | bigint |  | 是 |  |  | 解除时的总仓结存（千分之一库存单位） |

### stock_count_assets

一次盘点里每件设备、每条虚拟资产的结果；提交以后只有「库管查得怎样」会变

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('stock_count_assets_id_seq'::regclass) |  |  |
| count_id | bigint |  |  |  | stock_counts |  |
| asset_id | bigint |  | 是 |  | asset_cards |  |
| virtual_asset_id | bigint |  | 是 |  | virtual_assets |  |
| state | text |  |  |  |  | 设备：here 在 / missing 找不到 / broken 坏了；虚拟资产：here 在用 / unused 不用了；left 这次没盘到 |
| place_id | bigint |  | 是 |  | warehouse_places | 盘的时候在哪个位置看到（或该在哪个位置）；空 = 没标位置 |
| note | text |  |  | ''::text |  |  |
| checked_by | bigint |  | 是 |  | staff |  |
| checked_at | timestamp with time zone |  | 是 |  |  |  |
| resolution | text |  | 是 |  |  | 找不到的设备库管查的结果：found 找到了 / lost 确认丢了；空 = 还在查 |
| resolve_note | text |  |  | ''::text |  |  |
| resolved_by | bigint |  | 是 |  | staff |  |
| resolved_at | timestamp with time zone |  | 是 |  |  |  |

### stock_count_entries

一次盘点里，某一处某样东西点出来多少；提交前可以改，提交后的结果在 stock_count_results

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('stock_count_entries_id_seq'::regclass) |  |  |
| count_id | bigint |  |  |  | stock_counts |  |
| place_id | bigint |  | 是 |  | warehouse_places |  |
| material_id | bigint |  |  |  | materials |  |
| counted_milli | bigint |  |  |  |  | 这一处实际有多少（库存单位，千分之一） |
| how | text |  |  |  |  | fill 填的数 / match 有人看着应有数点了「其余都对」 |
| book_milli | bigint |  |  |  |  | 点数那一刻整个小仓的账面数 |
| book_move_id | bigint |  | 是 |  | stock_moves | 点数那一刻的最后一条库存流水；和现在的不一样就是盘的途中有过收发，要重数 |
| counted_by | bigint |  |  |  | staff |  |
| counted_at | timestamp with time zone |  |  | now() |  |  |

### stock_count_reminders

到时候提醒部门主管盘点：一个小仓、一期只提醒一次

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| warehouse_id | bigint | PK |  |  | warehouses |  |
| kind | text | PK |  |  |  |  |
| period | date | PK |  |  |  | 哪一期：存货是那个月 1 号，设备和虚拟资产是那一期开始的那个月 1 号 |
| sent_at | timestamp with time zone |  |  | now() |  |  |

### stock_count_results

盘点提交那一刻每样东西的结果（只追加）：盘过都对的也留一行，每月盘点进度按它算

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('stock_count_results_id_seq'::regclass) |  |  |
| count_id | bigint |  |  |  | stock_counts |  |
| material_id | bigint |  |  |  | materials |  |
| outcome | text |  |  |  |  | same 对得上 / diff 有差异（生成盘点单）/ opening 账上没有、补进来（生成初始库存单）/ left 这次没盘到 |
| book_milli | bigint |  |  |  |  |  |
| counted_milli | bigint |  | 是 |  |  | 各处加起来的实际数（库存单位，千分之一）；没盘到的为空 |
| doc_id | bigint |  | 是 |  | inv_docs |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### stock_count_spots

一次盘点里的一处：谁领了、谁点的盘完；还没人进去过的位置没有行，不算盘过

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('stock_count_spots_id_seq'::regclass) |  |  |
| count_id | bigint |  |  |  | stock_counts |  |
| place_id | bigint |  | 是 |  | warehouse_places | 哪个位置；空 = 没标位置的那些东西 |
| claimed_by | bigint |  | 是 |  | staff |  |
| claimed_at | timestamp with time zone |  | 是 |  |  |  |
| done_by | bigint |  | 是 |  | staff |  |
| done_at | timestamp with time zone |  | 是 |  |  | 有人在这一处点了「盘完」的时间；空 = 没盘完 |
| version | integer |  |  | 1 |  | 领、存、盘完都加一：别的设备改过以后旧页面提交会被拒绝 |
| virtual_spot | boolean |  |  | false |  | 「软件、会员、账号」那一处；它没有位置 |

### stock_counts

部门小仓的一次盘点（docs/DEPT_ASSETS.md 第 5 节）：一个仓同时只有一次没提交的；没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('stock_counts_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| count_no | text |  |  |  |  | 编号：PC + 日期 + 序号 |
| warehouse_id | bigint |  |  |  | warehouses |  |
| status | text |  |  | 'open'::text |  | open 正在盘 / submitted 已提交 / cancelled 不盘了 |
| started_by | bigint |  |  |  | staff |  |
| started_at | timestamp with time zone |  |  | now() |  |  |
| submitted_by | bigint |  | 是 |  | staff |  |
| submitted_at | timestamp with time zone |  | 是 |  |  |  |
| submitted_on | date |  | 是 |  |  | 提交那天（门店日期），也是生成的单据的日期；每月盘点进度按它算在哪个月 |
| cancelled_by | bigint |  | 是 |  | staff |  |
| cancelled_at | timestamp with time zone |  | 是 |  |  |  |
| cancel_reason | text |  |  | ''::text |  |  |
| with_assets | boolean |  |  | false |  | 这次一起盘设备（asset_cards）和虚拟资产（virtual_assets） |

### stock_moves

库存流水：唯一的数量来源 （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('stock_moves_id_seq'::regclass) |  |  |
| material_id | bigint |  |  |  | materials |  |
| move_type | text |  |  |  |  |  |
| doc_id | bigint |  |  |  | inv_docs |  |
| doc_line_id | bigint |  |  |  | inv_doc_lines |  |
| qty_delta_milli | bigint |  |  |  |  |  |
| qty_after_milli | bigint |  |  |  |  |  |
| doc_date | date |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| warehouse_id | bigint |  |  |  | warehouses | 流水按仓：原有流水都在总仓 |
| unit_cost_e4 | bigint |  | 是 |  |  |  |
| cost_cents | bigint |  | 是 |  |  | 单位：分 |

### stock_transfer_lines

8.0.22 多店多仓与门店间调拨（docs/MULTISTORE_V8022.md 第 8 节，MD-B）。 · 仓库加门店：现有的总仓与部门小仓都归本店；第二家店有自己的主仓（kind = store_main，结存记在 warehouse_stock）； （建表：155_warehouses_transfers）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('stock_transfer_lines_id_seq'::regclass) |  |  |
| transfer_id | bigint |  |  |  | stock_transfers |  |
| material_id | bigint |  |  |  | materials |  |
| qty_milli | bigint |  |  |  |  |  |
| received_milli | bigint |  | 是 |  |  |  |
| variance_reason | text |  | 是 |  |  |  |

### stock_transfers

8.0.22 多店多仓与门店间调拨（docs/MULTISTORE_V8022.md 第 8 节，MD-B）。 · 仓库加门店：现有的总仓与部门小仓都归本店；第二家店有自己的主仓（kind = store_main，结存记在 warehouse_stock）； （建表：155_warehouses_transfers）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('stock_transfers_id_seq'::regclass) |  |  |
| transfer_no | text |  |  |  |  |  |
| from_warehouse_id | bigint |  |  |  | warehouses |  |
| to_warehouse_id | bigint |  |  |  | warehouses |  |
| status | text |  |  | 'in_transit'::text |  |  |
| note | text |  |  | ''::text |  |  |
| out_doc_id | bigint |  |  |  | inv_docs |  |
| in_doc_id | bigint |  | 是 |  | inv_docs |  |
| sent_by | bigint |  |  |  | staff |  |
| sent_at | timestamp with time zone |  |  | now() |  |  |
| received_by | bigint |  | 是 |  | staff |  |
| received_at | timestamp with time zone |  | 是 |  |  |  |
| cancelled_by | bigint |  | 是 |  | staff |  |
| cancelled_at | timestamp with time zone |  | 是 |  |  |  |
| cancel_reason | text |  | 是 |  |  |  |
| version | integer |  |  | 1 |  |  |

### stock_usage_batches

8.0.20 用料与配方、销售与出品扣库存（docs/ERP_V8020.md 第 2 节，JX-A / JX-B）。 · item_recipes / item_recipe_lines：价目项目的用料（零售品就是只有一行的配方），带版本——改用料 = 旧的停用、写一份新的。 （建表：128_stock_usage）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| kind | text |  |  |  |  |  |
| warehouse_id | bigint |  |  |  |  |  |
| client_key | uuid |  |  | gen_random_uuid() |  |  |
| status | text |  |  | 'posting'::text |  |  |
| inv_doc_id | bigint |  | 是 |  | inv_docs |  |
| doc_date | date |  |  |  |  |  |
| line_count | integer |  |  | 0 |  |  |
| error | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |

### stock_usage_events

8.0.20 用料与配方、销售与出品扣库存（docs/ERP_V8020.md 第 2 节，JX-A / JX-B）。 · item_recipes / item_recipe_lines：价目项目的用料（零售品就是只有一行的配方），带版本——改用料 = 旧的停用、写一份新的。 （建表：128_stock_usage）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | identity always |  |  |
| kind | text |  |  |  |  |  |
| sign | smallint |  |  |  |  |  |
| checkout_id | bigint |  | 是 |  | checkouts |  |
| kitchen_item_id | bigint |  | 是 |  | kitchen_items |  |
| bill_line_id | bigint |  | 是 |  |  |  |
| reverses_id | bigint |  | 是 |  | stock_usage_events |  |
| item_id | bigint |  | 是 |  |  |  |
| item_name | text |  |  |  |  |  |
| quantity | integer |  |  |  |  |  |
| recipe_id | bigint |  | 是 |  | item_recipes |  |
| material_id | bigint |  |  |  |  |  |
| warehouse_id | bigint |  |  |  |  |  |
| qty_milli | bigint |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| state | text |  |  | 'pending'::text |  | 处理状态（只有这几列会改）：pending 还没入账；batched 进了某一批；netted 与冲回轧平了、不用出库 |
| batch_id | bigint |  | 是 |  | stock_usage_batches |  |
| blocked_at | timestamp with time zone |  | 是 |  |  | 库存不够、这一轮没扣成的时间（待扣料里看） |
| reversed_at | timestamp with time zone |  | 是 |  |  | 被冲回的时间（只在 sign = 1 的行上） |
| created_at | timestamp with time zone |  |  | now() |  |  |
| kitchen_part_id | bigint |  | 是 |  | kitchen_item_parts | ③ 子项扣料 |
| waste_id | bigint |  | 是 |  | kitchen_waste | 8.4.5 厨房损耗（kind = waste）记的是哪一条 |

### store_settings

门店单独的设置（按店的那几项，docs/MULTISTORE_V8022.md 第 4 节）：本店照旧用 settings （建表：153_stores）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  |  | stores |  |
| key | text | PK |  |  |  |  |
| value | jsonb |  |  |  |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |

### stores

8.0.22 多门店：公司主体、门店、员工挂门店、门店设置、会话的当前门店（docs/MULTISTORE_V8022.md 第 1–4 节，MD-A / MD-C）。 只有一家店时与现在完全一样：现有数据都归「本店」（编号 1）与「本公司」（编号 1）；本店不设门店上下文。 （建表：153_stores）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('stores_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| entity_id | bigint |  |  |  | legal_entities |  |
| address | text |  |  | ''::text |  |  |
| phone | text |  |  | ''::text |  |  |
| active | boolean |  |  | true |  |  |
| sort_order | integer |  |  | 0 |  |  |
| version | integer |  |  | 1 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### studio_assets

④ 素材（只追加） （建表：164_studio）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | text | PK |  |  |  |  |
| mime | text |  |  |  |  |  |
| data | bytea |  | 是 |  |  | QM14 S6：工作台素材字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本） |
| size_bytes | integer |  |  |  |  |  |
| width | integer |  | 是 |  |  |  |
| height | integer |  | 是 |  |  |  |
| name | text |  |  | ''::text |  |  |
| uploaded_by | bigint |  |  |  | staff |  |
| uploaded_at | timestamp with time zone |  |  | now() |  |  |
| storage | text |  |  | 'db'::text |  | QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 media），开关关着也按此列兼容读 |
| object_id | bigint |  | 是 |  | blob_objects | QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空） |

### studio_comments

166（8.1.2，迁移号在 docs/ROADMAP.md 第 7 节登记）：UI 工作台的定时发布与批注（docs/WORKBENCH_V811.md 第 11、13 节，GZ27、GZ28）。 ① 定时发布：发布时可以定一个以后的时间生效（effective_at；空 = 发布时就生效）。 （建表：166_studio_schedule_comments）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('studio_comments_id_seq'::regclass) |  |  |
| surface | text |  |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| screen | text |  |  |  |  | 哪一屏（改组件时是「@组件编号」）、画布上的位置（设计稿的像素），挂在哪一块上（可以不挂） |
| node_id | text |  | 是 |  |  |  |
| x | double precision |  |  |  |  |  |
| y | double precision |  |  |  |  |  |
| parent_id | bigint |  | 是 |  | studio_comments | 回复挂在第一条下面（只套一层） |
| body | text |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| resolved_at | timestamp with time zone |  | 是 |  |  |  |
| resolved_by | bigint |  | 是 |  | staff |  |

### studio_designs

② 草稿 （建表：164_studio）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('studio_designs_id_seq'::regclass) |  |  |
| surface | text |  |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| doc | jsonb |  |  |  |  |  |
| rev | integer |  |  | 1 |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### studio_preview_codes

⑤ 预览码 （建表：164_studio）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| code | text | PK |  |  |  |  |
| surface | text |  |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| doc | jsonb |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| expires_at | timestamp with time zone |  |  |  |  |  |

### studio_version_cancels

166（8.1.2，迁移号在 docs/ROADMAP.md 第 7 节登记）：UI 工作台的定时发布与批注（docs/WORKBENCH_V811.md 第 11、13 节，GZ27、GZ28）。 ① 定时发布：发布时可以定一个以后的时间生效（effective_at；空 = 发布时就生效）。 （建表：166_studio_schedule_comments）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| version_id | bigint | PK |  |  | studio_versions |  |
| cancelled_by | bigint |  |  |  | staff |  |
| cancelled_at | timestamp with time zone |  |  | now() |  |  |
| reason | text |  |  | ''::text |  |  |

### studio_versions

③ 已发布的版本（只追加） （建表：164_studio）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('studio_versions_id_seq'::regclass) |  |  |
| surface | text |  |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| version | integer |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| rollback_of | integer |  | 是 |  |  | 回滚时是照哪一版重发的 |
| doc | jsonb |  |  |  |  |  |
| doc_hash | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| screens_changed | text[] |  |  | '{}'::text[] |  | 改了哪几屏（theme、start、menu……） |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| published_by | bigint |  |  |  | staff |  |
| published_at | timestamp with time zone |  |  | now() |  |  |
| effective_at | timestamp with time zone |  | 是 |  |  |  |

### supplier_contract_files

签约供应商的合同 PDF：可以传多份；撤下保留记录（只能补上撤下的人与时间一次，别的不能改、不能删） （建表：083_suppliers_contracts）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('supplier_contract_files_id_seq'::regclass) |  |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| file_id | bigint |  |  |  | erp_files |  |
| name | text |  |  |  |  |  |
| uploaded_by | bigint |  |  |  | staff |  |
| uploaded_at | timestamp with time zone |  |  | now() |  |  |
| removed_by | bigint |  | 是 |  | staff |  |
| removed_at | timestamp with time zone |  | 是 |  |  |  |

### supplier_invoice_attachments

8.0.3 进项发票台账（docs/BUDGET_INVOICES.md 第 3 节，默认 BI07–BI12 待确认）：在 v0.7.32 的发票登记（supplier_invoices）上扩。 （建表：087_input_invoices）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('supplier_invoice_attachments_id_seq'::regclass) |  |  |
| invoice_id | bigint |  |  |  | supplier_invoices |  |
| image_id | bigint |  | 是 |  | erp_images |  |
| file_id | bigint |  | 是 |  | erp_files |  |
| name | text |  |  | ''::text |  |  |
| uploaded_by | bigint |  |  |  | staff |  |
| uploaded_at | timestamp with time zone |  |  | now() |  |  |

### supplier_invoice_lines

发票分到采购单的金额（只追加；发票作废以后这些行不再算） （建表：081_three_way_match）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('supplier_invoice_lines_id_seq'::regclass) |  |  |
| invoice_id | bigint |  |  |  | supplier_invoices |  |
| purchase_order_id | bigint |  |  |  | purchase_orders |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |

### supplier_invoices

v0.7.32（主线）付款流 第二部分（docs/PAYMENTS.md 第 4 节，默认 P8 待确认）：三单匹配。 · 发票登记：供应商开来的发票（发票号码、开票日、价税合计、税额、税率），分到哪几张采购单、各分多少（合计等于价税合计）； 同一供应商同一发票号码只能有一张没作废的；登错了作废（写原因）。 （建表：081_three_way_match）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('supplier_invoices_id_seq'::regclass) |  |  |
| invoice_no | text |  |  |  |  |  |
| supplier_id | bigint |  | 是 |  | suppliers |  |
| invoice_date | date |  |  |  |  |  |
| total_cents | bigint |  |  |  |  | 价税合计、税额（整数分）、税率（万分比） |
| tax_cents | bigint |  |  |  |  | 单位：分 |
| tax_rate_bp | integer |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'valid'::text |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| issuer_name | text |  |  | ''::text |  |  |
| kind | text |  |  | 'vat_special'::text |  |  |
| kind_label | text |  |  | '增值税专用发票'::text |  |  |
| source | text |  |  | 'three_way'::text |  |  |
| cert_status | text |  |  | 'pending'::text |  |  |
| cert_period | text |  | 是 |  |  |  |
| cert_by | bigint |  | 是 |  | staff |  |
| cert_at | timestamp with time zone |  | 是 |  |  |  |
| cert_note | text |  |  | ''::text |  |  |
| cert_version | integer |  |  | 1 |  |  |
| entry_method | text |  |  | 'manual'::text |  |  |
| entity_id | bigint |  |  | yuzu_entity() | legal_entities |  |

### supplier_licenses

8.0.7 供应链收尾 2.1（docs/ERP_V807.md）：供应商准入状态与证照；文件库（erp_files）加两种用途。 · 准入状态：待准入 / 已准入 / 暂停。已有的供应商都是「已准入」（升级后行为不变）；页面上新建的是「待准入」 （接口新建时写明，种子、导入等其他写入照旧按已准入）。 （建表：097_supplier_admission）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('supplier_licenses_id_seq'::regclass) |  |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| kind | text |  |  |  |  |  |
| name | text |  |  | ''::text |  | 「其他」要写名称；另外三种可以不写 |
| license_no | text |  |  |  |  |  |
| valid_until | date |  | 是 |  |  | 有效期至：空 = 长期 |
| image_id | bigint |  | 是 |  | erp_images |  |
| file_id | bigint |  | 是 |  | erp_files |  |
| added_by | bigint |  |  |  | staff |  |
| added_at | timestamp with time zone |  |  | now() |  |  |
| removed_by | bigint |  | 是 |  | staff |  |
| removed_at | timestamp with time zone |  | 是 |  |  |  |
| remove_reason | text |  | 是 |  |  |  |

### supplier_link_replies

供应商每回复一次记一行：报价、订单确认、发货预告各自的内容；client_key 是供应商页面生成的，没收到结果再点一次照样只记一次 （建表：147_supplier_links）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('supplier_link_replies_id_seq'::regclass) |  |  |
| link_id | bigint |  |  |  | supplier_links |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| reply_name | text |  |  |  |  |  |
| content | jsonb |  |  |  |  |  |
| quote_id | bigint |  | 是 |  | sourcing_quotes |  |
| ip | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### supplier_links

8.0.21 供应商门户（docs/FINANCE_V8021.md 第 7 节，CW-F / CW6）：在对账确认链接（迁移 100）的做法上扩成三种—— 报价（开着的询价单）、订单确认（已确认的采购单）、发货预告（供应商已确认的采购单）。 （建表：147_supplier_links）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('supplier_links_id_seq'::regclass) |  |  |
| kind | text |  |  |  |  |  |
| sourcing_event_id | bigint |  | 是 |  | sourcing_events |  |
| purchase_order_id | bigint |  | 是 |  | purchase_orders |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| token_hash | text |  |  |  |  |  |
| snapshot | jsonb |  |  |  |  |  |
| expires_at | timestamp with time zone |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |

### supplier_reconciliation_docs

按批次登记包含的收货单与登记时的货款 （建表：031_stock_cycles）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| reconciliation_id | bigint | PK |  |  | supplier_reconciliations |  |
| doc_id | bigint | PK |  |  | inv_docs |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |

### supplier_reconciliations

对账登记（#23）：只追加，撤销只能一次 （建表：031_stock_cycles）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('supplier_reconciliations_id_seq'::regclass) |  |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| kind | text |  |  |  |  |  |
| period_month | date |  | 是 |  |  | 月结：对的是哪个月（那个月的 1 号） |
| begin_cents | bigint |  | 是 |  |  | 登记时的数字。月结：那个月对账单的期初余额、期初未付登记、收货、退货扣款、付款、供应商退款、期末余额； 按批次：只有合计（各张收货单的货款在明细表）；单位：分 |
| opening_cents | bigint |  | 是 |  |  | 单位：分 |
| received_cents | bigint |  | 是 |  |  | 单位：分 |
| return_credit_cents | bigint |  | 是 |  |  | 单位：分 |
| paid_cents | bigint |  | 是 |  |  | 单位：分 |
| refunded_cents | bigint |  | 是 |  |  | 单位：分 |
| end_cents | bigint |  | 是 |  |  | 单位：分 |
| total_cents | bigint |  |  |  |  | 单位：分 |
| note | text |  |  | ''::text |  |  |
| client_key | uuid |  | 是 |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |

### supplier_refunds

供应商退款（#25、#20） （建表：030_supplier_settlement）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('supplier_refunds_id_seq'::regclass) |  |  |
| doc_no | text |  |  |  |  |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| refund_date | date |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| method | text |  |  |  |  |  |
| evidence | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| credit_payment_id | bigint |  | 是 |  | payments | 退的是哪一笔：预付款，或退货单（挂账的退货余额；现付供应商的退货） |
| credit_return_id | bigint |  | 是 |  | inv_docs |  |
| posts_ap | boolean |  |  |  |  | 挂账的记应付流水「供应商退款」；现付供应商的退货不记应付 |
| status | text |  |  |  |  |  |
| client_key | uuid |  | 是 |  |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |

### suppliers

浴族 yuzu · 库存与采购（增量迁移，不改动会员与储值数据） 约定： · 数量一律为整数「千分之一库存单位」(*_milli，bigint)，金额一律为整数「分」，不使用浮点数； · 单据行保存当时的单位与换算快照，物料包装变更不会改写历史； （建表：002_inventory）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('suppliers_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| contact | text |  |  | ''::text |  |  |
| phone | text |  |  | ''::text |  |  |
| note | text |  |  | ''::text |  |  |
| active | boolean |  |  | true |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| settlement | text |  |  | 'credit'::text |  | 供应商的结算方式；收货与退货记下确认时的结算方式 credit = 挂账（月结 / 按批次结算，收货记应付）；cash = 现付（下单时付清，收货不记应付，货款走费用报销） |
| import_id | bigint |  | 是 |  | erp_imports |  |
| reconcile_cycle | text |  |  | 'monthly'::text |  |  |
| reconcile_since | date |  | 是 |  |  |  |
| default_channel | text |  | 是 |  |  |  |
| contracted | boolean |  |  | false |  |  |
| admission | text |  |  | 'approved'::text |  |  |
| admission_note | text |  |  | ''::text |  |  |
| admission_by | bigint |  | 是 |  | staff |  |
| admission_at | timestamp with time zone |  | 是 |  |  |  |
| bank_payee | text |  |  | ''::text |  |  |
| bank_name | text |  |  | ''::text |  |  |
| bank_account | text |  |  | ''::text |  |  |
| bank_changed_by | bigint |  | 是 |  | staff |  |
| bank_changed_at | timestamp with time zone |  | 是 |  |  |  |
| bank_verified_by | bigint |  | 是 |  | staff |  |
| bank_verified_at | timestamp with time zone |  | 是 |  |  |  |
| entity_type | text |  |  | ''::text |  | 主体类型（供应商入库模版）：domestic = 境内企业，individual = 个体工商户，overseas = 境外企业，person = 个人，other = 其他；空 = 没填（升级前建的） |
| credit_code | text |  |  | ''::text |  | 统一社会信用代码（18 位，大写）：填了的同一个代码只能有一家（导入按它认已有的供应商）；空 = 没填（境外企业可以不填，个人不填） |
| categories | text |  |  | ''::text |  | 供货品类（供应商入库模版）：多个用顿号分隔，按 ERP 物资品类写；最多 100 个字 |
| stores | text |  |  | ''::text |  | 适用门店（供应商入库模版）：多个用顿号分隔，如 宝安店；最多 100 个字 |
| supply_mode | text |  |  | ''::text |  | 供货方式：stock = 现货，custom = 定制，both = 现货及定制，service = 服务，other = 其他；空 = 没填 |
| main_goods | text |  |  | ''::text |  | 主供商品或服务（如 布草、定制工服）；最多 100 个字 |
| email | text |  |  | ''::text |  | 联系邮箱（业务邮箱） |
| address | text |  |  | ''::text |  | 所在地及地址（国家或地区、省市、地址）；最多 100 个字 |
| buyer | text |  |  | ''::text |  | 我方采购负责人（对接采购或供应链 BP 的名字，文字）；最多 20 个字 |
| attachment_url | text |  |  | ''::text |  | 资质附件链接（营业执照、准入资质等内部可访问的链接，http / https）；登记证照照旧在 supplier_licenses |
| pay_terms | text |  |  | ''::text |  | 结算方式（合同上的说法）：prepay = 预付，cod = 货到付款，monthly = 月结，other = 其他；空 = 没填。记账照旧看 settlement（挂账 / 现付） |
| payment_days | integer |  | 是 |  |  | 账期（天，合同约定，0–365）；空 = 没有账期或没填 |
| currency | text |  |  | 'CNY'::text |  | 结算币种（三位大写币种代码，如 CNY、USD）；金额照旧都按人民币分记，这一列只是登记 |
| invoice_types | text |  |  | ''::text |  | 可开票类型（如 增值税专用发票、普通发票）；最多 40 个字 |
| settlement_note | text |  |  | ''::text |  | 结算资料的备注（账期起算点等）；最多 200 个字 |

### table_events

桌台动作记录（只追加） （建表：188_dining_tables_v8115）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('table_events_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| table_id | bigint |  |  |  | dining_tables |  |
| kind | text |  |  |  |  |  |
| session_id | bigint |  | 是 |  | table_sessions | 并台、拆台：这张桌上的开台、另一张桌与它的开台；这张桌是主台（main）还是附台（sub）。一次并台两张桌各记一条 |
| other_table_id | bigint |  | 是 |  | dining_tables |  |
| other_session_id | bigint |  | 是 |  | table_sessions |  |
| role | text |  | 是 |  |  |  |
| reason | text |  |  | ''::text |  | 维修的原因与预计恢复时间 |
| expected_back_at | timestamp with time zone |  | 是 |  |  |  |
| op_key | uuid |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| business_date | date |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### table_session_moves

转台记录（只追加）：账单跟着开台走，不跟着桌台走 （建表：023_dining_tables）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('table_session_moves_id_seq'::regclass) |  |  |
| session_id | bigint |  |  |  | table_sessions |  |
| from_table_id | bigint |  |  |  | dining_tables |  |
| to_table_id | bigint |  |  |  | dining_tables |  |
| reason | text |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### table_session_returns

8.2.4 返台（只追加）：包房低消没够时，转挂账的单或已结账（还没清台）的单回到桌台继续点、补到低消。金额单位：分

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('table_session_returns_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| session_id | bigint |  |  |  | table_sessions | 返台的开台 |
| table_id | bigint |  |  |  | dining_tables | 回到的桌台 |
| kind | text |  |  |  |  | parked 从转挂账回来 / settled 从已结账回来（同一事务里反结账那张结账单） |
| checkout_id | bigint |  | 是 |  | checkouts | 从已结账回来时反结账的结账单 |
| min_spend | bigint |  |  |  |  | 返台时这桌的低消（按房型、中消算好的） |
| subtotal | bigint |  |  |  |  | 返台时的菜钱（不算服务费、低消补足） |
| reason | text |  |  |  |  | 返台原因 |
| client_key | uuid |  |  |  |  | 操作编号：同一编号重提返回第一次的结果 |
| created_by | bigint |  |  |  | staff | 经办人 |
| created_at | timestamp with time zone |  |  |  |  | 返台时间 |

### table_sessions

开台：一桌一张账单 （建表：023_dining_tables）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('table_sessions_id_seq'::regclass) |  |  |
| session_no | text |  |  |  |  |  |
| bill_id | bigint |  |  |  | bills |  |
| table_id | bigint |  |  |  | dining_tables |  |
| guests | integer |  |  |  |  | 用餐人数（报表的结账客人按人数计） |
| guest_label | text |  |  | ''::text |  |  |
| member_id | bigint |  | 是 |  | members | 登记了会员的桌可以用这位会员的储值结账 |
| status | text |  |  | 'open'::text |  |  |
| business_date | date |  |  |  |  |  |
| opened_at | timestamp with time zone |  |  |  |  |  |
| opened_by | bigint |  |  |  | staff |  |
| open_key | uuid |  |  |  |  | 同一次开台的操作编号（结果待确认时据此查回） |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| closed_by | bigint |  | 是 |  | staff |  |
| close_reason | text |  | 是 |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| merged_into | bigint |  | 是 |  | table_sessions | 并台：附台的开台指向主台的开台 |
| parked_at | timestamp with time zone |  | 是 |  |  |  |
| parked_by | bigint |  | 是 |  | staff |  |
| park_reason | text |  | 是 |  |  |  |
| shared | boolean |  |  | false |  |  |
| kind | text |  |  | 'regular'::text |  | 收费台 regular / 自助桌 buffet / 手牌开台 tag：开台时定、之后不变。自助桌的菜同一笔里自动折成 0，清台时结束、不进收银；手牌开台（平板）的菜记在 visit_id 那张手牌上，桌台账单不记菜，清台时撤台 |
| park_kind | text |  |  | 'park'::text |  | 转挂账的是哪一种：park 转挂账（散台，低消没结清、之后跟进）/ close 包房结单（用完餐、包房待清台、账单到收银台结）；没转挂账的为 park |
| visit_id | bigint |  | 是 |  | visits | 手牌开台（kind = tag）：这张桌记菜的那位客人的来访。自助桌（buffet）：第一张带手牌的单是谁点的，只用来带出手牌，账看每一单；收银先开、还没点过的为空。收费台为空 |

### tag_deposits

手牌押金（8.2.1）：客人外出留牌、去别的区域时收的押金；金额单位分。押金是负债，不算营业额；收、退都记经办人当班的班次（现金计入交班应有现金）。会员储值扣的记一张储值消费单，退的时候按原单撤销、退回原卡。只能从押着改成已退

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('tag_deposits_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| deposit_no | text |  |  |  |  | 押金单号（YJ…） |
| visit_id | bigint |  |  |  | visits | 押在哪一次来访（手牌）上；换牌后跟着来访走 |
| method | text |  |  |  |  | 收的方式：cash 现金 / wechat 微信 / alipay 支付宝 / bank_card 银行卡 / wallet 会员储值 / on_account 挂账（只有团员结账离场自付的能挂，CX100，还没进钱箱） |
| amount | bigint |  |  |  |  | 押金金额（分） |
| member_id | bigint |  | 是 |  | members | 从哪位会员的储值扣的；不是储值的为空 |
| consumption_id | bigint |  | 是 |  | consumptions | 储值扣押金的那张消费单 |
| reason | text |  |  |  |  | 为什么收押金（外出留牌、去别的区域等） |
| ref | text |  |  | ''::text |  | 收款备注（例如微信单号后几位） |
| client_key | uuid |  |  |  |  | 收押金的操作编号 |
| shift_id | bigint |  | 是 |  | shifts | 收押金时经办人当班的班次 |
| business_date | date |  |  |  |  | 收押金的营业日 |
| staff_id | bigint |  |  |  | staff | 收押金的人 |
| created_at | timestamp with time zone |  |  | now() |  | 收押金的时间 |
| status | text |  |  | 'held'::text |  | held 押着 / refunded 已退 |
| refund_kind | text |  | 是 |  |  | 怎么退的：manual 一键退押金 / checkout 结账时退（抵扣）/ cancel 撤销来访时退 |
| refund_shift_id | bigint |  | 是 |  | shifts | 退押金时经办人当班的班次 |
| refund_business_date | date |  | 是 |  |  | 退押金的营业日 |
| refunded_by | bigint |  | 是 |  | staff | 退押金的人 |
| refunded_at | timestamp with time zone |  | 是 |  |  | 退押金的时间 |
| refund_reversal_id | bigint |  | 是 |  | reversals | 储值扣的押金退回原卡的那张撤销单；团员结账离场时刷会员卡付的（carried）最后转到结账单、没有退回卡里的为空，那张消费单由结账单的收款行指着（CX103） |
| checkout_id | bigint |  | 是 |  | checkouts | 结账时退的：那张结账单 |
| round_off | bigint |  |  | 0 |  | CX95：团员结账时自动抹掉的零头（分），记在那次收的第一笔预付上；结账时算进全团的自动抹零。没有为 0 |
| refund_ref | text |  |  | ''::text |  | DL3（店主 2026-12-16）：手工登记的微信、支付宝、银行卡收的，原路退回时登记的退款参考号（POS 退款小票的参考号或商户后台的退款单号）；结账时多出的部分或单独退的整笔。现金、储值、扫码自动退的为空串 |
| kind | text |  |  | 'deposit'::text |  | 8.3.28 I05：deposit 押金 / current_bill_prepay 预付当前消费（防逃单，按此刻应收收）/ group_master_prepay 团队主牌先离场的预付（I09）；结账时都照押金抵扣 |
| payer_note | text |  |  | ''::text |  | 8.3.28 I05：谁付的（例如「由 A8075 代付当前消费」），打在预付确认单上；不填为空串 |
| pay_tx_id | bigint |  | 是 |  | pay_transactions | 这笔预付用的是哪笔扫码的钱：收银台改版 CX12 结账时替留下的手牌先付（paid_in_checkout_id 是那张结账单），或 CX89 团员结账离场、AW3 锁牌外出时自己扫码付的（paid_in_checkout_id 空）；多出的、单独退的原路退回付款人（CX13）。空 = 不是扫码的钱 |
| paid_in_checkout_id | bigint |  | 是 |  | checkouts | 收银台改版 CX12：在哪张结账单里和离场的手牌一起收的（买单不离场）；空 = 单独收的 |
| carried | boolean |  |  | false |  | CX100：照原方式转记——团员结账离场时用会员卡、挂账付的，团队最后一起结账时照原来的方式转到结账单（不退回原卡、不改收现金；会员卡的不再动储值账，1141）；现金类与普通的储值预付为 false |
| ar_account_id | bigint |  | 是 |  | ar_accounts | CX100：团员结账离场时挂账的，挂到哪个协议单位（押着时占着它的额度，最后结账时才记成应收）；别的方式为空 |
| fx_currency | text |  | 是 |  |  | CX100：团员结账离场时收的是外币现金的币种（只有 HKD）；空 = 人民币 |
| fx_tendered | integer |  | 是 |  |  | CX100：客人实给的港元（港仙），全部进钱箱；一笔港元付几张牌的只记在第一段预付上 |
| fx_rate_ppm | integer |  | 是 |  |  | CX100：收款时的汇率快照：每 1 港元折多少人民币（百万分之一，920000 = 0.92） |
| fx_worth | integer |  | 是 |  |  | CX100：实给的港元折成人民币（分，向下取整）= 这一笔收款 + 找零；付几张牌的是整笔的 |
| fx_change | integer |  | 是 |  |  | CX100：从钱箱找给客人的人民币（分） |

### team_leave_discounts

CX104：会员团员结账离场时打的会员折扣（一次来访一行，只追加）；团队最后一起结账、反结账重结都照它记成那几行的自动折扣（bill_line_discounts.rule = team_member），这几行不再打第二次。金额单位：分

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| visit_id | bigint | PK |  |  | visits | 哪位团员（一次来访只离场一次） |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| member_id | bigint |  |  |  | members | 按哪位会员打的（他本人） |
| benefit_id | bigint |  |  |  | benefits | 按哪项折扣权益 |
| benefit_version | integer |  |  |  |  | 离场那一刻这项权益的版本 |
| rate | smallint |  |  |  |  | 付几成（百分比，90 = 九折）；以后权益改了也照它 |
| base_cents | bigint |  |  |  |  | 折到的那几行他自己付的合计（分，折前） |
| amount_cents | bigint |  |  |  |  | 省了多少（分）= base_cents ×（100 − rate）÷ 100，四舍五入到分 |
| lines | jsonb |  |  |  |  | 他自己付的全部明细：[{line_id 明细编号, amount 自己付了多少（分）, hit 这次折到了没有}]；没折到的也记，最后一起结账时一样不再打会员折扣 |
| cover_ticket | boolean |  |  | false |  | 门票（含并进门票的畅玩券）有没有他自己付的部分；门票结账时才挂上账单，记不了明细编号 |
| ticket_cents | bigint |  |  | 0 |  | 门票他自己付了多少（分，折前） |
| ticket_hit | boolean |  |  | false |  | 门票这次折到了没有 |
| ref | text |  |  |  |  | 折扣的说明（权益、档阶、几折、打哪些），小票与折扣原因用 |
| client_key | uuid |  |  |  |  | 离场的操作编号（几张一起离场的是同一个，不加唯一） |
| business_date | date |  |  |  |  | 离场那天的营业日 |
| created_by | bigint |  |  |  | staff | 办离场的人 |
| created_at | timestamp with time zone |  |  | now() |  | 记下的时刻 |

### team_overage_alerts

收银台改版 CX24：负责人先离场以后，团里挂主的合计第一次超过定金 + 预授权的那一刻（每个团只记一次，记的时候通知值班经理一次；只预警，不拦挂主）；金额单位：分

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| group_id | bigint | PK |  |  | visit_groups | 这个团的同行组（一个团一条） |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| exposure_cents | bigint |  |  |  |  | 那一刻团里挂主的合计（分） |
| cover_cents | bigint |  |  |  |  | 那一刻押着的定金（团队主牌预付）+ 有效的预授权（分） |
| created_at | timestamp with time zone |  |  | now() |  | 第一次超过的时刻（通知值班经理的时刻） |

### team_preauths

收银台改版 CX23：团队负责人（主手牌）先离场时登记的银行卡预授权（定金为主、预授权为辅）。只记在案，钱在团队最后一起结账时按刷卡记；登记 → 完成（做单，填完成参考号）或撤销，不能删、登记内容不能改；金额单位：分

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('team_preauths_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| preauth_no | text |  |  |  |  | 预授权登记号：YSQ + 营业日 + 当日流水号 |
| group_id | bigint |  |  |  | visit_groups | 这个团的同行组 |
| group_booking_id | bigint |  |  |  | group_bookings | 团队预订 |
| master_visit_id | bigint |  |  |  | visits | 登记时的主手牌来访（负责人） |
| amount_cents | bigint |  |  |  |  | 预授权金额（分） |
| pos_ref | text |  |  |  |  | 登记时 POS 小票上的参考号（4–32 位字母或数字） |
| expires_at | timestamp with time zone |  |  |  |  | 预授权有效期到哪一刻（银行释放的时间）；到期前一天进收银台提醒 |
| guarantor | text |  |  |  |  | 担保人（持卡人或对接人；担保手续线下办，这里只记名字） |
| note | text |  |  | ''::text |  | 备注（可空） |
| status | text |  |  | 'registered'::text |  | registered 已登记 / completed 已完成（做单）/ voided 已撤销 |
| business_date | date |  |  |  |  | 登记的营业日（日报按它列「预授权登记」） |
| client_key | uuid |  |  |  |  | 登记的操作编号（同一编号重提返回同一条） |
| registered_by | bigint |  |  |  | staff | 登记的员工 |
| registered_at | timestamp with time zone |  |  |  |  | 登记时刻 |
| completed_ref | text |  | 是 |  |  | 做单（预授权完成）时 POS 小票上的参考号：完成时必填 |
| completed_amount_cents | bigint |  | 是 |  |  | 做单的金额（分，不超过预授权金额） |
| completed_by | bigint |  | 是 |  | staff | 做单的员工 |
| completed_at | timestamp with time zone |  | 是 |  |  | 做单时刻 |
| completed_business_date | date |  | 是 |  |  | 做单的营业日（日报按它列「预授权完成」） |
| voided_by | bigint |  | 是 |  | staff | 撤销的员工 |
| voided_at | timestamp with time zone |  | 是 |  |  | 撤销时刻 |
| voided_business_date | date |  | 是 |  |  | 撤销的营业日（日报按它列「预授权撤销」） |
| void_reason | text |  | 是 |  |  | 撤销的原因（2–100 字） |

### tech_mobile_devices

技师手机端（docs/TECH_MOBILE.md）：WCP 员工账号与手机设备的一人一机绑定；解绑只记 revoked_at 不删，同一时刻一账号一机、一机一账号

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('tech_mobile_devices_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff | 绑定的 WCP 员工账号 |
| device_key | text |  |  |  |  | 设备持久唯一标识（小程序本机生成并持久保存，8–128 字符） |
| device_model | text |  |  | ''::text |  | 设备型号（如 iPhone 15 / Xiaomi 14） |
| device_os | text |  |  | ''::text |  | 设备系统版本（如 iOS 18.2 / Android 14） |
| bound_at | timestamp with time zone |  |  | now() |  | 首次绑定时刻 |
| last_seen_at | timestamp with time zone |  |  | now() |  | 最近一次校验通过的活跃时刻 |
| revoked_at | timestamp with time zone |  | 是 |  |  | 解绑或换机作废时刻；为空表示当前生效绑定 |
| revoke_reason | text |  | 是 |  |  | 解绑原因：admin 管理员强解 / rebind_approved 换机审批通过 / staff_inactive 员工停用离职 |
| revoked_by | bigint |  | 是 |  | staff | 执行解绑或批准换机的经办人 |

### tech_mobile_disputes

技师手机端（docs/TECH_MOBILE.md）：技师提交的提成异议申诉；技师端只读提成明细，异议交由保健部或前台在后台复核处理

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('tech_mobile_disputes_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 所属门店 |
| staff_id | bigint |  |  |  | staff | 提交申诉的 WCP 员工账号 |
| technician_id | bigint |  |  |  | technicians | 对应的技师档案 |
| bill_line_id | bigint |  | 是 |  | bill_lines | 关联的消费明细行（可选） |
| summary | text |  |  | ''::text |  | 关联单据与提成摘要（提交时留底，最多 120 字） |
| note | text |  |  |  |  | 技师填写的异议说明（钟型、时长、加项等，1–300 字） |
| status | text |  |  | 'open'::text |  | 处理状态：open 待复核 / resolved 已复核处理 / rejected 已驳回 |
| client_key | uuid |  |  |  |  | 幂等操作编号 |
| resolved_by | bigint |  | 是 |  | staff | 后台复核人 |
| resolved_at | timestamp with time zone |  | 是 |  |  | 后台复核时刻 |
| resolve_note | text |  |  | ''::text |  | 后台复核结论与说明，最多 300 字 |
| created_at | timestamp with time zone |  |  | now() |  | 提交申诉时刻 |

### tech_mobile_events

技师手机端（docs/TECH_MOBILE.md）：钟房、系统端与技师手机端之间的预约推送、接钟确认回执、收派钟、申诉与换机流水（只追加）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('tech_mobile_events_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 所属门店 |
| technician_id | bigint |  |  |  | technicians | 对应技师 |
| booking_id | bigint |  | 是 |  | bookings | 关联的预约单（如有） |
| kind | text |  |  |  |  | 事件类型：booking_pushed / booking_confirmed / booking_declined / dispatch / dispute_created / dispute_resolved / device_bound / device_rebind_requested / device_rebind_decided |
| source_side | text |  |  |  |  | 发起端：clockroom 钟房 / system 系统端 / mobile 技师手机端 / admin 管理后台 |
| target_side | text |  |  |  |  | 接收端：clockroom 钟房 / system 系统端 / mobile 技师手机端 / admin 管理后台 |
| ref_no | text |  |  | ''::text |  | 关联业务单号（预约单号、钟单号等） |
| summary | text |  |  |  |  | 事件说明摘要，1–300 字 |
| actor_id | bigint |  | 是 |  | staff | 经办员工账号（系统自动事件可为空） |
| created_at | timestamp with time zone |  |  | now() |  | 事件发生时刻 |

### tech_mobile_rebind_requests

技师手机端（docs/TECH_MOBILE.md）：员工在汤崎 OA 小程序发起的换机审批单；批准后自动解绑旧机并绑定新机（或释放名额）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('tech_mobile_rebind_requests_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 所属门店 |
| staff_id | bigint |  |  |  | staff | 发起换机的 WCP 员工账号 |
| old_device_id | bigint |  | 是 |  | tech_mobile_devices | 发起时该账号原绑定的生效设备记录 |
| new_device_key | text |  |  | ''::text |  | 待绑定新设备的持久标识（在新手机提交时自动携带，在旧手机提前申请时可为空） |
| new_device_model | text |  |  | ''::text |  | 新设备型号 |
| new_device_os | text |  |  | ''::text |  | 新设备系统版本 |
| reason | text |  |  |  |  | 员工填写的换机原因，1–200 字 |
| status | text |  |  | 'pending'::text |  | 审批状态：pending 待审批 / approved 已批准 / rejected 已驳回 / withdrawn 员工已撤回 |
| client_key | uuid |  |  |  |  | 幂等操作编号：同一点击重发不重复建单 |
| decided_by | bigint |  | 是 |  | staff | 审批人或撤回人 |
| decided_at | timestamp with time zone |  | 是 |  |  | 审批或撤回时刻 |
| decision_note | text |  |  | ''::text |  | 审批说明或驳回原因，最多 200 字 |
| created_at | timestamp with time zone |  |  | now() |  | 发起申请时刻 |

### technician_announcer

主播报终端：一家店一行。client_id 是那个浏览器自己记的编号；空 = 现在没有终端负责播报 （建表：191_technician_admin）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | stores |  |
| client_id | text |  | 是 |  |  |  |
| label | text |  |  | ''::text |  |  |
| claimed_by | bigint |  | 是 |  | staff |  |
| claimed_at | timestamp with time zone |  | 是 |  |  |  |
| seen_at | timestamp with time zone |  | 是 |  |  |  |

### technician_calls

叫号记录（只追加）：dispatch 派钟时自动叫、manual 手动叫号。text 是当时念的那一句（排位号、工号、花名、房间都按叫的那一刻） （建表：191_technician_admin）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_calls_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| technician_id | bigint |  |  |  | technicians |  |
| session_id | bigint |  | 是 |  | technician_sessions |  |
| kind | text |  |  |  |  |  |
| queue_position | integer |  | 是 |  |  |  |
| room | text |  |  | ''::text |  |  |
| text | text |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### technician_events

v0.7.1 S6 技师第二步（ROADMAP 第 10 节）：钟房看板、轮钟排队、上下钟计时、提成。 · 钟单（technician_sessions）：一位技师给一位客人的一段连续服务（含加钟）。钱仍只在账单明细里，钟单只记钟数、时长与状态； 明细挂账时写上钟单编号（随明细只追加、不可改）。 （建表：021_clockroom）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_events_id_seq'::regclass) |  |  |
| technician_id | bigint |  | 是 |  | technicians |  |
| session_id | bigint |  | 是 |  | technician_sessions |  |
| kind | text |  |  |  |  |  |
| detail | jsonb |  |  | '{}'::jsonb |  |  |
| business_date | date |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### technician_groups

8.1.15 技师（docs/TECHNICIANS_V8115.md；《浴族系统需求汇总》技师 1–3）：技师管理（名册、组别、班次、休假）与排位播报。 ① 名册补四样：花名、类型（足浴 / 按摩 / SPA……清单在 settings 的 technician_kinds）、入职日期、离职日期； （建表：191_technician_admin）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_groups_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  |  |
| leader_id | bigint |  | 是 |  | technicians | 组长是组里的一位技师（保存时核对）；没有组长为空 |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| note | text |  |  | ''::text |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### technician_leaves

休假单：pending 待审批 → approved 已批准 / rejected 已驳回；cancelled = 待审批时撤回，或批准以后销假。 client_key 是申请时的操作编号：同一个编号重提返回第一次建的那一张，不会建两张 （建表：191_technician_admin）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_leaves_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| technician_id | bigint |  |  |  | technicians |  |
| from_date | date |  |  |  |  |  |
| to_date | date |  |  |  |  |  |
| leave_type | text |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| status | text |  |  | 'pending'::text |  |  |
| client_key | uuid |  |  |  |  |  |
| applied_by | bigint |  |  |  | staff |  |
| applied_at | timestamp with time zone |  |  | now() |  |  |
| decided_by | bigint |  | 是 |  | staff |  |
| decided_at | timestamp with time zone |  | 是 |  |  |  |
| decision_note | text |  |  | ''::text |  |  |
| cancelled_by | bigint |  | 是 |  | staff |  |
| cancelled_at | timestamp with time zone |  | 是 |  |  |  |
| cancel_reason | text |  |  | ''::text |  |  |
| auto_return | boolean |  |  | true |  | 休完自动上牌（8.2.2，默认是）：休完后的第一个营业日自动上牌、排到队尾 |
| returned_at | timestamp with time zone |  | 是 |  |  | 自动上牌处理过的时刻（上了牌，或那天已经有人手动改过状态、按手动的算）；没处理为空 |

### technician_photos

技师榜单第一批（docs/TECH_RANKING.md，店主 2026-11-24《技师榜单模块需求说明》）：名册上挂一张技师照片。 · 照片按门店存、按内容去重（同一家店同一张图只存一份），只追加；换照片只改技师上挂的是哪一张，旧图留着（审计里能对上）。 （建表：250_technician_ranking）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_photos_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| sha256 | text |  |  |  |  |  |
| mime | text |  |  |  |  |  |
| data | bytea |  | 是 |  |  | QM14 S6：技师照片字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本） |
| size_bytes | integer |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| storage | text |  |  | 'db'::text |  | QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 media），开关关着也按此列兼容读 |
| object_id | bigint |  | 是 |  | blob_objects | QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空） |

### technician_schedule

排班表：一位技师一天一格。shift_id 有值 = 上这个班；is_rest = 排休；两样都没有 = 没排（清掉的格子留着这一行，不删） （建表：191_technician_admin）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| technician_id | bigint | PK |  |  | technicians |  |
| work_date | date | PK |  |  |  |  |
| shift_id | bigint |  | 是 |  | technician_shifts |  |
| is_rest | boolean |  |  | false |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### technician_schedule_changes

排班的改动（只追加）：plan 排班、adjust 临时调班、swap 两人对调；临时调班、对调必须写原因 （建表：191_technician_admin）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_schedule_changes_id_seq'::regclass) |  |  |
| technician_id | bigint |  |  |  | technicians |  |
| work_date | date |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| from_shift_id | bigint |  | 是 |  | technician_shifts |  |
| from_rest | boolean |  |  | false |  |  |
| to_shift_id | bigint |  | 是 |  | technician_shifts |  |
| to_rest | boolean |  |  | false |  |  |
| swap_with | bigint |  | 是 |  | technicians |  |
| reason | text |  |  | ''::text |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### technician_session_changes

换项目 / 换工种（8.2.2，只追加）：item 同一位技师换项目（钟单改项目、明细作废重挂），technician 换到原技师做不了的项目、换人做（原钟单收尾、原技师回原排位）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_session_changes_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| session_id | bigint |  |  |  | technician_sessions | 换之前的钟单 |
| new_session_id | bigint |  | 是 |  | technician_sessions | 换工种时新建的钟单（换给的技师）；同一位技师换项目为空 |
| kind | text |  |  |  |  | item 换项目（同一位技师）/ technician 换工种（换人） |
| from_item_id | bigint |  |  |  | service_items | 原来的项目 |
| to_item_id | bigint |  |  |  | service_items | 换成的项目 |
| reason | text |  |  |  |  | 原因（2–100 字） |
| created_by | bigint |  |  |  | staff | 经办人 |
| created_at | timestamp with time zone |  |  | now() |  | 换的时刻 |

### technician_session_duration_adjustments

技师漏起钟钟单后台补录时长记录（只追加，店主 2026-12-22 方案 B，迁移 1074）：同一钟单取最新一条补录分钟用于按分钟提成与反结账冲回

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_session_duration_adjustments_id_seq'::regclass) |  | 补录记录编号 |
| store_id | bigint |  |  | yuzu_store() | stores | 门店编号 |
| session_id | bigint |  |  |  | technician_sessions | 补录对应的钟单编号（须已下钟且原始实际分钟为 0） |
| original_minutes | integer |  |  |  |  | 补录时刻钟单原始实际分钟数（漏起钟结账场景为 0） |
| adjusted_minutes | integer |  |  |  |  | 审批补录后的有效服务分钟数（1–1440），按分钟提成与反结账冲回统一以此为准 |
| reason | text |  |  |  |  | 补录原因说明（2–100 字，必填留痕） |
| client_key | uuid |  |  |  |  | 操作编号（防重与结果待确认唯一键） |
| adjusted_by | bigint |  |  |  | staff | 审批补录经办人（需 technician.performance 权限） |
| created_at | timestamp with time zone |  |  | now() |  | 补录写入时刻 |

### technician_session_pauses

包房终端暂停计时：每一次暂停一行（只追加：恢复时补上恢复时刻与经办人）。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_session_pauses_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| session_id | bigint |  |  |  | technician_sessions |  |
| terminal_id | bigint |  | 是 |  | room_terminals |  |
| reason | text |  |  |  |  |  |
| paused_at | timestamp with time zone |  |  |  |  |  |
| paused_by | bigint |  |  |  | staff |  |
| pause_key | uuid |  |  |  |  |  |
| resumed_at | timestamp with time zone |  | 是 |  |  |  |
| resumed_by | bigint |  | 是 |  | staff |  |
| resume_key | uuid |  | 是 |  |  |  |
| resume_note | text |  |  | ''::text |  | 恢复说明：终端点恢复为空；钟房替终端恢复、下钟 / 退钟 / 结账时自动结束的写明 |

### technician_sessions

v0.7.1 S6 技师第二步（ROADMAP 第 10 节）：钟房看板、轮钟排队、上下钟计时、提成。 · 钟单（technician_sessions）：一位技师给一位客人的一段连续服务（含加钟）。钱仍只在账单明细里，钟单只记钟数、时长与状态； 明细挂账时写上钟单编号（随明细只追加、不可改）。 （建表：021_clockroom）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_sessions_id_seq'::regclass) |  |  |
| session_no | text |  |  |  |  |  |
| technician_id | bigint |  |  |  | technicians |  |
| visit_id | bigint |  |  |  | visits |  |
| item_id | bigint |  |  |  | service_items |  |
| call_type | text |  |  |  |  |  |
| clocks | integer |  |  |  |  | 钟数与计划时长（分钟），都含加钟 |
| minutes | integer |  |  |  |  |  |
| status | text |  |  | 'waiting'::text |  |  |
| business_date | date |  |  |  |  |  |
| queue_key_before | timestamp with time zone |  | 是 |  |  | 派钟前在轮钟队列里的位置：退钟、取消时按规则回到原位 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| started_by | bigint |  | 是 |  | staff |  |
| started_at | timestamp with time zone |  | 是 |  |  |  |
| ended_by | bigint |  | 是 |  | staff |  |
| ended_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| space_id | bigint |  | 是 |  | spaces |  |
| space_version | integer |  |  | 0 |  | 房间的版本号：每换一次房间加 1。换房间的请求带上页面看到的版本号，对不上就拒绝——中间有过任何修改（哪怕又换回原来那间）， 超时后迟到的旧请求都不会盖掉后来的修改 |
| transferred_from | bigint |  | 是 |  | technician_sessions |  |
| booking_id | bigint |  | 是 |  | bookings |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| room_neutral | boolean |  |  | false |  |  |
| mobile_dispatch_status | text |  | 是 |  |  | 技师手机端接钟状态：pending 待接单、accepted 已接单、expired 超时自动倒牌；空为未发手机端接钟弹窗 |
| mobile_accept_deadline | timestamp with time zone |  | 是 |  |  | 技师手机端接钟截止时刻（派单后 5 分钟）；到点未接单自动倒牌 |
| mobile_accepted_at | timestamp with time zone |  | 是 |  |  | 技师在汤崎 OA 手机端手动确认接钟的时刻 |
| mobile_accepted_by | bigint |  | 是 |  | staff | 在汤崎 OA 手机端确认接钟的员工编号 |
| mobile_start_deadline | timestamp with time zone |  | 是 |  |  | 技师手机端接单后需在对应包房终端起钟的截止时刻（接单后 10 分钟） |
| mobile_start_overdue_at | timestamp with time zone |  | 是 |  |  | 接单满 10 分钟仍未在包房终端起钟、系统自动标红技师并弹出钟房提醒的时刻 |
| mobile_expired_at | timestamp with time zone |  | 是 |  |  | 派单满 5 分钟未接单、系统自动倒牌的时刻 |
| tag_check | boolean |  |  | false |  | 要技师到房核对手牌（迁移 775）：核对通过（tag_checked_at）才能开始计时 |
| tag_checked_at | timestamp with time zone |  | 是 |  |  |  |
| prep_until | timestamp with time zone |  | 是 |  |  | 准备截止（12.08）：泡池派钟进「准备中」时记下（派钟时刻 + 准备分钟），确认到岗才上钟计时；空 = 不是准备期派的 |
| prep_overdue_at | timestamp with time zone |  | 是 |  |  | 过了准备截止还没到岗、每分钟的任务处理（提醒、标迟到或自动上钟）的时刻；只处理一次 |
| prep_late | boolean |  |  | false |  | 准备超时记了迟到（门店规则「提醒并标迟到」时，过截止才到岗或任务处理时记） |
| paused_at | timestamp with time zone |  | 是 |  |  | 包房终端暂停计时：正在暂停的这一次从什么时候起；没在暂停为空（下钟、退钟、结账时一并结束） |
| paused_seconds | integer |  |  | 0 |  | 已经结束的几次暂停一共多少秒：计划下钟时刻顺延这么久，按分钟的提成不算这段（BT2） |

### technician_shifts

班次：起止是当天的第几分钟（0–1439）；结束不晚于开始表示做到第二天 （建表：191_technician_admin）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_shifts_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  |  |
| start_minute | integer |  |  |  |  |  |
| end_minute | integer |  |  |  |  |  |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| oa_shift_id | bigint |  | 是 |  | oa_shifts | 镜像同步到 OA 考勤的班次编号（oa_shifts.id；技师排班自动镜像到 OA） |

### technician_status

v0.7.1 S6 技师第二步（ROADMAP 第 10 节）：钟房看板、轮钟排队、上下钟计时、提成。 · 钟单（technician_sessions）：一位技师给一位客人的一段连续服务（含加钟）。钱仍只在账单明细里，钟单只记钟数、时长与状态； 明细挂账时写上钟单编号（随明细只追加、不可改）。 （建表：021_clockroom）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| technician_id | bigint | PK |  |  | technicians |  |
| business_date | date |  |  |  |  | 状态只对这个营业日有效；换了营业日没有重新上牌的，按「未上牌」处理 |
| state | text |  |  |  |  |  |
| queue_key | timestamp with time zone |  |  |  |  |  |
| reject_streak | integer |  |  | 0 |  | 连续被退钟的次数（正常下钟后清零） |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| off_after_session | boolean |  |  | false |  | 下钟后自动下牌（技师 12.02）：整班下班时还在钟上、派了没上的，手上的钟都结束后自动下牌；只对 business_date 那一天有效 |
| overtime | boolean |  |  | false |  | 加班（技师 12.02）：整班下班时记加班、留在牌上；只对 business_date 那一天有效，过了营业日自动没了 |

### technician_targets

技师每月业绩任务（8.2.2）：按技师或按组设一个月的目标金额（分）与目标钟数；完成度按结账口径的技师业绩算。改目标是整月替换（审计里留改前改后）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technician_targets_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| month | date |  |  |  |  | 哪个月（当月 1 日） |
| technician_id | bigint |  | 是 |  | technicians | 按技师设的：技师；按组设的为空 |
| group_id | bigint |  | 是 |  | technician_groups | 按组设的：技师组；按技师设的为空 |
| amount_cents | bigint |  |  |  |  | 目标业绩金额（分） |
| clocks | integer |  | 是 |  |  | 目标钟数；不设为空 |
| updated_by | bigint |  |  |  | staff | 设目标的人 |
| updated_at | timestamp with time zone |  |  | now() |  | 设目标的时刻 |

### technicians

v0.7.0 S6 技师第一步（ROADMAP 第 10 节：先做技师名册和「挂技师项目时选技师」，钟房看板、轮钟排队、上下钟计时与提成在第二步） · 技师名册：工号、名字、性别、等级（对应价目表的「标准 / 专业 / 优选」价格档）、可做的项目分类；不删除，离职的停用； · 项目可标「需要技师」； （建表：020_technicians）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('technicians_id_seq'::regclass) |  |  |
| tech_no | text |  |  |  |  | 工号：1–6 位数字或字母，例如 08、A12；保存后不变 |
| name | text |  |  |  |  |  |
| gender | text |  |  |  |  |  |
| grade | text |  |  |  |  |  |
| skills | text[] |  |  | '{}'::text[] |  | 可做的项目分类（与项目的分类同名）；空为全部需要技师的项目 |
| active | boolean |  |  | true |  |  |
| sort_order | integer |  |  | 0 |  |  |
| note | text |  |  | ''::text |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| suspended_at | timestamp with time zone |  | 是 |  |  |  |
| suspended_reason | text |  | 是 |  |  |  |
| suspended_by | bigint |  | 是 |  | staff |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| nickname | text |  |  | ''::text |  |  |
| kind | text |  |  | ''::text |  |  |
| hired_on | date |  | 是 |  |  |  |
| left_on | date |  | 是 |  |  |  |
| group_id | bigint |  | 是 |  | technician_groups |  |
| photo_id | bigint |  | 是 |  | technician_photos |  |
| photo_version | integer |  |  | 0 |  |  |
| phone | text |  |  | ''::text |  | 手机号（8.2.2，11 位；没留为空）；页面上打码显示 |
| height_cm | smallint |  | 是 |  |  | 身高（厘米，8.2.2）；没填为空 |
| weight_kg | smallint |  | 是 |  |  | 体重（公斤，8.2.2）；没填为空 |
| star | smallint |  | 是 |  |  | 星级（1–10，8.2.2）：提成可以按星级定；与价格档（等级）分开，价格档照旧决定价格 |
| card_uid | text |  | 是 |  |  | 8.2.27 技师工牌芯片号（泡池区刷工牌认技师）：写法同 hand_tags.card_uid；同一门店里不重复 |
| intro | text |  |  | ''::text |  | 一句话简介（技师板块第 5 批，对客屏技师详情里显示；最多 40 字，默认空） |
| skill_tags | text[] |  |  | '{}'::text[] |  | 擅长标签（技师板块第 5 批，对客屏技师详情里显示；最多 6 个、每个最多 8 字，长度在服务端核对） |
| customer_visible | boolean |  |  | false |  | 对客展示（JF22）：本人同意后店长打开；没开、没照片的不上对客屏（技师榜单、座位屏），员工侧照常显示 |
| photo2_id | bigint |  | 是 |  | technician_photos | 第 2 张照片（工作照，技师板块第 5 批）；第 1 张（封面）仍是 photo_id；三张共用 photo_version |
| photo3_id | bigint |  | 是 |  | technician_photos | 第 3 张照片（生活照，技师板块第 5 批）；第 1 张（封面）仍是 photo_id；三张共用 photo_version |
| staff_id | bigint |  | 是 |  | staff | 绑定的员工账号（技师 12.02）：这位员工在 WCP 提的请假审批通过后，同步成技师已批准的休假单；员工端看自己的上钟。没绑为空 |
| listed | boolean |  |  | true |  | 挂牌（1205-10，8.3.91）：true 挂牌（默认，与升级前一样）；false 未挂牌——不能上牌、排班、派钟（服务端核对） |
| skill_item_ids | bigint[] |  |  | '{}'::bigint[] |  | 单独勾的能做的项目（1206-04，service_items.id）：只做某一类里的这几个；整类都做的记在 skills。skills 与这一列都空 = 全部需要技师的项目都能做 |
| extra_kinds | text[] |  |  | '{}'::text[] |  | 兼做工种（技师板块第 4 批，JF1）：主工种 kind 之外还会做的工种，可多个、不含主工种；钟房排位里这位技师在这几个工种的队里都出现（一条总队按 technician_status.queue_key 排），提成照主工种 |
| all_items | boolean |  |  | false |  | 显式全能开关（MC1，店主 2026-12-31）：true 表示全店在用需技师项目都能做（仍走等级价格档校验）；false 表示仅 skill_item_ids 中的单品可做（空数组 = 0 项可做） |

### ticket_types

① 票种（店主 #31 确认的票价；1 米以下儿童免票为 ❓3 的默认做法，待确认） （建表：014_checkout）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('ticket_types_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| price_12h | bigint |  |  |  |  | 12 小时档 / 24 小时档的价格（分）；免票两档都为 0 |
| price_24h | bigint |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| active | boolean |  |  | true |  |  |
| is_default | boolean |  |  | false |  | 接待时默认选中的票种（最多一个） |
| sort_order | integer |  |  | 0 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| meals_12h | smallint |  |  | 0 |  | 8.2.8：12 小时档含几餐（餐厅入口登记时抵扣，0 = 不含餐） |
| meals_24h | smallint |  |  | 0 |  | 8.2.8：24 小时档（在店满 12 小时以后）含几餐 |
| meal_periods | text[] |  |  | '{}'::text[] |  | 1205-00：含的那几餐限哪几个餐段（breakfast 早餐 / lunch 午餐 / dinner 晚餐 / supper 夜宵）；空 = 哪一段都算 |
| meal_prices | jsonb |  |  | '{}'::jsonb |  | 1205-00：票不含这一餐（或含的吃满了）时这张票吃这一餐的价，餐段 → 分（正整数）；没写的照餐饮规则里那一段的价，那一段不单独卖的不能吃 |
| window_start | smallint |  | 是 |  |  | 1205-00 时段票（夜间票）：从一天里的第几分钟起能入场、开票（门店时区）；空 = 不是时段票 |
| window_end | smallint |  | 是 |  |  | 1205-00 时段票：到一天里的第几分钟为止（不含，不晚于开始的跨过午夜）；门票第一段到入场以后第一次到这一刻为止，之后每 12 小时一段 |
| auto_pick | boolean |  |  | false |  | 1206-07：参与结账时按实际定票种（在勾了的在用票种里取应收最少的）；默认不参与，免票勾了也不参与 |
| hours | smallint |  | 是 |  |  | 店主 2026-12-07：时长 12 / 24 小时（只一个价、一个含几餐，照 ticketTiers 存进两档列：24 小时票两档一样，12 小时票的 24 小时档是两张的价与餐数）；2026-12-10 加 6 小时（一定含畅玩券、参与按实际定票种，两档一样）；空 = 升级前的两档票种或时段票 |

### vip_queue_state

康美养生 VIP 优先服务 2:1 实际插队名额状态（店主 2026-12-19 V1.0）：按门店与业务桶记录当前连续实际插队数（0–2），仅在优先客人排到更早登记普通客人前面时递增，安排普通客人或单队等候时清零

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | stores | 门店编号（按门店隔离） |
| scope | text | PK |  |  |  | 适用场景：room_await（安排项目开房候排等技师）/ room_wait（康美养生排队等房） |
| bucket_key | text | PK |  |  |  | 队列分桶键：候排为 default，排队等房按目标房型 cat:<categoryId> 或 any |
| cut_in_count | integer |  |  | 0 |  | 当前已连续占用的实际插队名额数（0、1、2；达到 2 时下一位须安排先登记的普通客人） |
| updated_at | timestamp with time zone |  |  | now() |  | 最近一次更新名额计数的时刻 |

### virtual_asset_events

虚拟资产的变动记录（只追加）：登记、修改、确认、退回、撤回、续费、停用

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('virtual_asset_events_id_seq'::regclass) |  |  |
| asset_id | bigint |  |  |  | virtual_assets |  |
| kind | text |  |  |  |  |  |
| detail | jsonb |  |  | '{}'::jsonb |  | 改了什么：{ 字段: { from, to } }；续费记新旧到期日 |
| cost_cents | bigint |  | 是 |  |  | 这一次花的钱（分）：登记、续费时有 |
| note | text |  |  | ''::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### virtual_assets

部门的虚拟资产（软件、会员、账号、域名）：部门员工登记、部门主管确认，不进库存；不存密码

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('virtual_assets_id_seq'::regclass) |  |  |
| asset_no | text |  |  |  |  | 编号：XN + 登记日期 + 序号 |
| department_id | bigint |  |  |  | departments |  |
| name | text |  |  |  |  |  |
| kind | text |  |  |  |  | software 软件 / membership 会员 / account 账号 / domain 域名 / other 其他 |
| platform | text |  |  | ''::text |  | 平台或供应商（在哪里买的） |
| account | text |  |  | ''::text |  | 登录名或账号（只记账号，不记密码） |
| keeper_id | bigint |  |  |  | staff | 保管人：到期前提醒他选续费或停用 |
| cost_cents | bigint |  |  |  |  | 最近一次购买或续费的费用（分）；每次续费的费用在变动记录里 |
| bought_on | date |  |  |  |  |  |
| expires_on | date |  | 是 |  |  | 到期日（门店时区的日子）；空为长期有效 |
| remind_days | integer |  |  | 15 |  | 到期前几天开始提醒 |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'pending'::text |  | pending 待主管确认 / returned 主管退回修改 / active 在用 / stopped 已停用 / cancelled 登记人撤回 |
| returned_reason | text |  |  | ''::text |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| confirmed_by | bigint |  | 是 |  | staff |  |
| confirmed_at | timestamp with time zone |  | 是 |  |  |  |
| stopped_by | bigint |  | 是 |  | staff |  |
| stopped_at | timestamp with time zone |  | 是 |  |  |  |
| stop_reason | text |  |  | ''::text |  |  |
| reminded_for | date |  | 是 |  |  | 已经按哪个到期日发过「快到期」提醒（续费改了到期日会再提醒） |
| expired_notified_for | date |  | 是 |  |  | 已经按哪个到期日发过「已到期」提醒 |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| planned_months | integer |  | 是 |  |  | 长期有效的打算用几个月：每月使用成本按这么久分摊；空 = 全算在购买那天。有到期日的不看它 |

### visit_bill_adjustments

整单调整（8.3.30 I17）：结账前的整单打折、整单减免（含抹零），记的时候经理当场授权；结账时记一笔「优惠」。金额单位分；只追加，只能从有效变成已撤销或已结账

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_bill_adjustments_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| visit_id | bigint |  |  |  | visits | 挂在哪张手牌上：这次一起结的几张里来访编号最小的那张（= visit_ids 的第一个） |
| visit_ids | bigint[] |  |  |  |  | 这次一起结的几张手牌（来访编号升序）；结账时要结的必须正好是这几张 |
| kind | text |  |  |  |  | bill_discount 整单打折（按折扣算出金额）/ bill_waiver 整单减免（直接减一个数，含抹零） |
| rate_bp | integer |  | 是 |  |  | 整单打折：收原价的万分之几（9000 = 九折）；减免为空 |
| base_cents | integer |  |  |  |  | 记的时候这几张手牌的应收（分，已扣单项打折）；之后账单变了页面提示撤销重做 |
| amount_cents | integer |  |  |  |  | 减掉多少（分）；结账时记一笔同样金额的「优惠」 |
| reason | text |  |  |  |  | 原因（打折的含折扣，例如「整单 9 折 · 老客」） |
| status | text |  |  | 'active'::text |  | active 有效 / revoked 已撤销 / applied 已结账（记进了结账单） |
| operator_id | bigint |  |  |  | staff | 记这一笔的人 |
| approved_by | bigint |  |  |  | staff | 当场授权的人 |
| grant_id | uuid |  |  |  | auth_grants | 当场授权的编号（记的时候核销，只能用一次） |
| client_key | uuid |  |  |  |  | 操作编号（同一编号只记一次） |
| business_date | date |  |  |  |  | 营业日 |
| created_at | timestamp with time zone |  |  | now() |  | 记的时间 |
| revoked_by | bigint |  | 是 |  | staff | 撤销的人（本人或有更正权限的人） |
| revoked_at | timestamp with time zone |  | 是 |  |  | 撤销的时间 |
| revoke_reason | text |  | 是 |  |  | 撤销的原因 |
| checkout_id | bigint |  | 是 |  | checkouts | 记进了哪张结账单 |

### visit_category_changes

发牌以后改客人类别的记录（8.2.3，只追加）：进这次来访的经办记录

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_category_changes_id_seq'::regclass) |  |  |
| visit_id | bigint |  |  |  | visits | 哪一次来访 |
| from_category | text |  |  |  |  | 原来的类别（空 = 默认类别） |
| to_category | text |  |  |  |  | 改成的类别 |
| operator_id | bigint |  |  |  | staff | 经办人 |
| created_at | timestamp with time zone |  |  | now() |  | 改的时间 |

### visit_group_buys

团购券收款前登记（8.3.34 I19）：收银台在账单上扫的团购券，抵哪位客人的门票或账单上的哪几项；结账时一起结、记成团购券记录。金额单位分；只追加，只能从登记变成已结账或撤掉（反结账时回到登记）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_group_buys_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| visit_id | bigint |  |  |  | visits | 登记在哪位客人（来访）的账单上 |
| platform | text |  |  |  |  | meituan 美团 / dianping 大众点评 / douyin 抖音 / other 其他 |
| code | text |  |  |  |  | 规范化后的完整券码（去掉空格与连字符、字母大写） |
| deal_name | text |  |  | ''::text |  | 团购项目（验券的是平台给的，手输的选填） |
| face_cents | bigint |  |  |  |  | 面值（验券的是平台给的面值合计，手输的是收银员填的）；结账时抵扣 = 面值与能抵的较小的那个，不让收银员改小；单位：分 |
| cover_ticket | boolean |  |  | false |  | 抵这位客人的门票 |
| line_ids | bigint[] |  | 是 |  |  | 抵这位客人账单上的哪几项（bill_lines.id）；可以和门票一起抵（套餐），都不写是通用代金券 |
| verification_id | bigint |  | 是 |  | platform_verifications | 接了平台的：先验券核销的那一次（结账时照旧核对、记上用掉） |
| status | text |  |  | 'active'::text |  | active 登记着 / used 已结账 / removed 撤掉 |
| checkout_id | bigint |  | 是 |  | checkouts | 已结账：结在哪张结账单 |
| group_buy_coupon_id | bigint |  | 是 |  | group_buy_coupons | 已结账：记成的那一条团购券记录 |
| client_key | uuid |  |  |  |  | 登记的操作编号（group_buy_hold） |
| business_date | date |  |  |  |  | 登记时的营业日 |
| created_by | bigint |  |  |  | staff | 登记的人 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| removed_by | bigint |  | 是 |  | staff | 撤掉的人 |
| removed_at | timestamp with time zone |  | 是 |  |  |  |
| remove_reason | text |  | 是 |  |  | 撤掉的原因 |
| leave_cents | bigint |  | 是 |  |  | CX100：团员结账离场时这张券抵了他自己付的多少（分）；团队最后一起结账照这个数抵，不多抵主手牌的。空 = 没在离场时用过，照面值算 |

### visit_group_events

同行组进出记录 （建表：004_frontdesk）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_group_events_id_seq'::regclass) |  |  |
| group_id | bigint |  |  |  | visit_groups |  |
| visit_id | bigint |  |  |  | visits |  |
| action | text |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### visit_groups

同行组（联牌） （建表：004_frontdesk）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_groups_id_seq'::regclass) |  |  |
| group_no | text |  |  |  |  |  |
| status | text |  |  | 'open'::text |  |  |
| business_date | date |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| group_booking_id | bigint |  | 是 |  | group_bookings | 8.3.38 I09：团队的同行组是按哪张团队预订建的（散客的为空） |
| master_visit_id | bigint |  | 是 |  | visits | 8.3.38 I09：团队的主手牌（第一批的第一位）；散客的为空 |
| pay_mode | text |  |  | 'independent'::text |  | 8.3.38 I09：independent 各自买单（散客的同行组）/ all_master 全部挂主手牌 / partial_self 部分挂主、其余自付（从预订抄来） |
| master_cover_rules | jsonb |  | 是 |  |  | 8.3.38 I09：部分自付时主手牌付哪些（从预订抄来） |

### visit_handlings

客人待处理的处理记录（店主 2026-12-27，docs/GUEST_PENDING.md）：一位客人处理一次记一行，各页的红标一起消；结账收齐了钱、未结离店自动消掉的也记一行。只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_handlings_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| visit_id | bigint |  |  |  | visits |  |
| auto | boolean |  |  | false |  | 是不是自动消掉的（结账收齐了钱）；人工点「已处理」的为 false |
| reasons | text[] |  |  |  |  | 当时为什么提醒，一样一句（满几小时第几张浴票、挂账多少、上报、未结离店多少），照处理那一刻写下，以后不跟着变 |
| note | text |  |  |  |  | 怎么处理的（2–200 字）；自动消掉的写「钱收齐了，自动消掉」 |
| overtime_hours | smallint |  | 是 |  |  | 这一次处理的是满几小时开始的那张浴票（24、48……）；没有浴票提醒的为空。同一张也记在 visit_overtime_dismissals |
| debt_cents | bigint |  | 是 |  |  | 处理那一刻的挂账（分）：不含门票，已减押着的押金、预付；没有挂账提醒的为空。之后要比它再多出一个门槛才重新提醒 |
| incident_ids | bigint[] |  |  | '{}'::bigint[] |  | 这一次一并写上处理结果的上报、未结离店、超时提醒（visit_incidents） |
| client_key | uuid |  | 是 |  |  | 操作编号（idempotency_keys 的 guest_handled）：同一次处理原样重提拿回这一行；自动消掉的为空 |
| business_date | date |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### visit_incident_events

待办的处理记录（只追加）：指派给谁、处理结果。一条待办只能写一次处理结果。 （建表：187_frontdesk_risk）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_incident_events_id_seq'::regclass) |  |  |
| incident_id | bigint |  |  |  | visit_incidents |  |
| action | text |  |  |  |  |  |
| assignee_id | bigint |  | 是 |  | staff |  |
| note | text |  |  | ''::text |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### visit_incidents

3. 来访异常 一行一件事，只追加：提醒、加收、上报、临时外出、返回、未结离店。上报、未结离店是「待办」，处理结果另记在 visit_incident_events。 （建表：187_frontdesk_risk）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_incidents_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| visit_id | bigint |  |  |  | visits |  |
| member_id | bigint |  | 是 |  | members | 当时这位客人是哪位会员（散客为空）：未结离店按它在下次发牌时拦下来授权 |
| kind | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| amount_cents | bigint |  | 是 |  |  | 加收的金额、未结离店的应收（分） |
| bill_line_id | bigint |  | 是 |  | bill_lines | 加收挂到账单上的那条明细（手动金额的明细，走原来的挂账） |
| approved_by | bigint |  | 是 |  | staff | 加收由别人当场授权时的授权人（值班经理及以上自己加收的为空） |
| assignee_id | bigint |  | 是 |  | staff | 上报、未结离店登记时指给的责任人（之后改派记在处理记录里） |
| op_key | uuid |  |  |  |  | 这一次操作的编号：一个编号一条，原样重提返回第一次的结果 |
| business_date | date |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| overtime_hours | smallint |  | 是 |  |  | 超时提醒记的是哪一张浴票（收银台改版 CX37：满 24、48、72……小时各一条）；12 是 8.1.17 三档时记的 |
| away_lock_id | bigint |  | 是 |  | visit_tag_locks | 外出逾期（8.3.28 I05，away_overdue）：哪一把不限时的外出锁 |
| away_hours | smallint |  | 是 |  |  | 外出逾期：满几小时的那一级（4 / 20 / 24） |

### visit_kids

1 米以下儿童（免票、不发手牌）的登记：一张牌上男童、女童人数的一次增减，只追加；现在几位＝这张牌所有行相加，跟着这张牌结账离店

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_kids_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 所属门店 |
| visit_id | bigint |  |  |  | visits | 带孩子的那位大人的来访（孩子记在这张牌上） |
| boys | smallint |  |  |  |  | 男童人数的增减（位，正数加、负数减） |
| girls | smallint |  |  |  |  | 女童人数的增减（位，正数加、负数减） |
| kind | text |  |  |  |  | checkin 接待发牌时登记 / add 在店里加 / mistake 敲错了改 / left 孩子先走了 |
| op_key | uuid |  |  |  |  | 这一次操作的编号：接待发牌的编号，或在店里改人数的编号 |
| business_date | date |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### visit_overtime_dismissals

收银台改版 CX37：值班经理「取消本次提醒」——这次来访这一张浴票（满 hours 小时开始的那张）的超时提醒不再标红，写原因、留经办人；只追加，下一张浴票开始时照旧提醒。没有金额列

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_overtime_dismissals_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| visit_id | bigint |  |  |  | visits |  |
| hours | smallint |  |  |  |  | 取消的是满几小时开始的那一张浴票的提醒（24、48……） |
| reason | text |  |  |  |  |  |
| incident_id | bigint |  | 是 |  | visit_incidents | 那一张浴票的超时提醒（异常待办，visit_incidents kind = overtime）；取消时一并写处理结果。每分钟的任务还没记到时为空 |
| client_key | uuid |  |  |  |  | 操作编号（idempotency_keys 的 overtime_dismiss）：同一次取消原样重提拿回这一行 |
| business_date | date |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### visit_remark_removals

8.1.44（docs/V8144_CASHIER.md 第 1、2 条）：前台备注——记经办人与时间，分「同组备注」与「单人备注」，可带一个标签（客诉、特殊关照……）。 收银台的「备注」板块与发卡台客人卡上的备注是同一份数据，不另建两套。 · visit_remarks：一条备注（只追加）。 （建表：350_visit_remarks）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_remark_removals_id_seq'::regclass) |  |  |
| remark_id | bigint |  |  |  | visit_remarks |  |
| reason | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### visit_remark_resolutions

客诉台账（8.2.3）：带「客诉」「特殊关照」等标签的前台备注标「已处理」（只追加，一条备注只能标一次）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_remark_resolutions_id_seq'::regclass) |  |  |
| remark_id | bigint |  |  |  | visit_remarks | 哪一条前台备注 |
| note | text |  |  |  |  | 处理结果 |
| created_by | bigint |  |  |  | staff | 标已处理的人 |
| created_at | timestamp with time zone |  |  | now() |  | 标已处理的时间 |

### visit_remarks

8.1.44（docs/V8144_CASHIER.md 第 1、2 条）：前台备注——记经办人与时间，分「同组备注」与「单人备注」，可带一个标签（客诉、特殊关照……）。 收银台的「备注」板块与发卡台客人卡上的备注是同一份数据，不另建两套。 · visit_remarks：一条备注（只追加）。 （建表：350_visit_remarks）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_remarks_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| visit_id | bigint |  |  |  | visits |  |
| scope | text |  |  |  |  |  |
| group_id | bigint |  | 是 |  | visit_groups | 同组备注：写的时候这位客人所在的同行组；单人备注为空 |
| tag | text |  |  | ''::text |  |  |
| note | text |  |  |  |  |  |
| op_key | uuid |  |  |  |  | 这一次操作的编号：一个编号一条，原样重提返回第一次的结果 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### visit_risk_alerts

高风险提示推送过的记录（8.2.3）：在店超过设定小时数、挂账超过设定金额时推给值班经理或店总（站内通知），每位客人每一样只推一次

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_risk_alerts_id_seq'::regclass) |  |  |
| visit_id | bigint |  |  |  | visits | 哪一次来访 |
| reason | text |  |  |  |  | stay 在店时间长 / amount 挂账金额大 |
| threshold | bigint |  |  |  |  | 推的时候的阈值：stay 是小时数，amount 是金额（分） |
| observed | bigint |  |  |  |  | 推的时候的实际值：stay 是在店分钟数，amount 是挂账金额（分） |
| notify_level | text |  |  |  |  | 推给谁：duty_manager 值班经理及以上 / store_manager 店总及店主 |
| recipients | integer |  |  |  |  | 推给了几个人 |
| created_at | timestamp with time zone |  |  | now() |  | 推的时间 |

### visit_signatures

电子签字留档（8.3.38 I09）：团队负责人确认预订（以后加预付确认）时在平板上手写的签名；只追加。签名只存笔画路径，页面画时自己套 SVG 外框

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_signatures_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| target_type | text |  |  |  |  | group_booking 团队预订 / group_checkin 团队某一批发牌 / prepay 预付确认（预留） |
| target_id | bigint |  |  |  |  | 签的是哪一条（按 target_type：group_bookings.id 等） |
| signer_role | text |  |  |  |  | team_leader 团队负责人 / payer 付款人 / guest 客人 |
| signer_name | text |  |  |  |  | 签字人 |
| signature_path | text |  |  |  |  | 签名的笔画（SVG path 的 d，只有 M、L、数字、空格、小数点） |
| width | integer |  |  |  |  | 签字板宽（像素） |
| height | integer |  |  |  |  | 签字板高（像素） |
| terms_snapshot | text |  |  |  |  | 签字时给客人看的确认内容（服务端按当时的预订生成） |
| client_key | uuid |  |  |  |  | 操作编号（同一编号重提返回同一条） |
| request_hash | text |  |  |  |  | 原请求的摘要（SHA-256）：同一编号重提时内容不同的拒绝 |
| operator_id | bigint |  |  |  | staff | 经办的员工 |
| signed_at | timestamp with time zone |  |  | now() |  | 签字时刻 |

### visit_tag_changes

换牌记录：账单跟着来访走，不跟着手牌走 （建表：004_frontdesk）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_tag_changes_id_seq'::regclass) |  |  |
| visit_id | bigint |  |  |  | visits |  |
| from_tag_id | bigint |  |  |  | hand_tags |  |
| to_tag_id | bigint |  |  |  | hand_tags |  |
| reason | text |  |  |  |  |  |
| old_tag_locked | boolean |  |  |  |  |  |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| vip_override_by | bigint |  | 是 |  | staff |  |

### visit_tag_locks

8.2.7 锁牌外出：在店客人外出时锁住他的手牌（最多 4 小时），锁之前先收预售（一张手牌押金，结账时抵扣）；锁着期间不能挂账

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_tag_locks_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| visit_id | bigint |  |  |  | visits |  |
| tag_id | bigint |  |  |  | hand_tags |  |
| locked_at | timestamp with time zone |  |  |  |  |  |
| lock_until | timestamp with time zone |  | 是 |  |  | 锁到几点（限时的不超过锁牌时刻 + 4 小时）；到点不自动解锁（CX34：变橙、通知值班经理一次）。空 = 不限时外出，只能人工解锁或结账时解锁 |
| reason | text |  |  |  |  |  |
| tag_deposit_id | bigint |  | 是 |  | tag_deposits | 锁牌前收的预售 / 预付当前消费（手牌押金），结账时照押金抵扣；空 = 当前消费为 ¥0、只锁牌不收钱（8.3.28 I05） |
| client_key | uuid |  |  |  |  |  |
| locked_by | bigint |  |  |  | staff |  |
| released_at | timestamp with time zone |  | 是 |  |  |  |
| released_by | bigint |  | 是 |  | staff |  |
| release_kind | text |  | 是 |  |  | return 客人回来解锁、expired 到时间自动解锁、checkout 结账时解锁；空 = 还锁着 |
| keep_at | text |  |  | ''::text |  | 收银台改版 CX35：手牌放在哪（例如「前台抽屉 3」），锁的时候填、打在保管条上、外出清单里显示；CX35 以前锁的为空串 |
| due_notified_at | timestamp with time zone |  | 是 |  |  | 收银台改版 CX34：限时外出到点（不自动解锁）通知值班经理的时刻；每把锁只通知一次。空 = 没到点、还没通知或不限时 |

### visit_ticket_adjustments

门票调整（8.3.31 I16）：在店门票的一键降档（每降一档一行），以及 8.3.32 起的门票打折 / 赠送 / 改价。金额单位分；只追加，只能从有效变成已撤销（或打折类结账时记成已结账）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_ticket_adjustments_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores | 门店 |
| visit_id | bigint |  |  |  | visits | 哪位客人（来访）的门票 |
| kind | text |  |  |  |  | downgrade_tier 降一档 / discount 打折 / comp 赠送 / override_price 改价 |
| from_segments | smallint |  | 是 |  |  | 降档：降之前按几档算（每 12 小时一档） |
| to_segments | smallint |  | 是 |  |  | 降档：降之后按几档算（= 降之前 − 1） |
| segments_delta | smallint |  | 是 |  |  | 降档：降完以后来访一共降了几档（-1、-2……）；撤销只能撤最近的那一档 |
| discount_mode | text |  | 是 |  |  | 打折类：rate 按折扣 / amount 减一个数 / fixed 改成一个价 / free 赠送 |
| rate_bp | integer |  | 是 |  |  | 打折类按折扣：收原价的万分之几 |
| list_amount_cents | bigint |  |  |  |  | 调整那一刻的门票原价（分；降档为降之前的价） |
| discount_amount_cents | bigint |  |  |  |  | 调整那一刻少收多少（分；降档为降之前、之后两档的差价） |
| reason | text |  |  |  |  | 原因 |
| status | text |  |  | 'active'::text |  | active 有效 / revoked 已撤销 / applied 已结账（打折类记成了那一行门票的单项折扣） |
| operator_id | bigint |  |  |  | staff | 经办人 |
| approved_by | bigint |  | 是 |  | staff | 当场授权的人（不用授权的为空） |
| grant_id | uuid |  | 是 |  | auth_grants | 当场授权的编号（只能用一次） |
| client_key | uuid |  |  |  |  | 操作编号（同一编号只记一次） |
| business_date | date |  |  |  |  | 营业日 |
| created_at | timestamp with time zone |  |  | now() |  | 记的时间 |
| revoked_by | bigint |  | 是 |  | staff | 撤销的人 |
| revoked_at | timestamp with time zone |  | 是 |  |  | 撤销的时间 |
| revoke_reason | text |  | 是 |  |  | 撤销的原因 |
| bill_line_discount_id | bigint |  | 是 |  | bill_line_discounts | 打折类结账时记成的那一条单项折扣 |
| tier | text |  | 是 |  |  | 打折类（8.3.32，2026-12-27 对齐 WCP 四层级）：staff / dept_lead / gmo / president（历史行保留 cashier / duty / lead / owner）；降档为空 |
| floor_pct | smallint |  | 是 |  |  | 打折类（8.3.32）：打折人当时那一档的下限（收原价的百分之几），超了要当场授权；降档为空 |

### visit_ticket_changes

Batch 3 · S3.1–S3.3：门票 12 小时跳档、结账收款、团购券、会员储值结账（增量迁移） · 店主 2026-10-27 #31：男女宾、普通柜与 VIP 柜统一一套门票，每 12 小时跳一档（12 小时档 / 24 小时档）； ❓3 儿童 1 米以下免票（做成可维护的票种）； （建表：014_checkout）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visit_ticket_changes_id_seq'::regclass) |  |  |
| visit_id | bigint |  |  |  | visits |  |
| from_type_id | bigint |  | 是 |  | ticket_types |  |
| to_type_id | bigint |  |  |  | ticket_types |  |
| price_12h | bigint |  |  |  |  | 改成的票种的 12 小时价（分） |
| price_24h | bigint |  |  |  |  | 改成的票种的 24 小时价（分） |
| operator_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| approved_by | bigint |  | 是 |  | staff |  |
| reason | text |  | 是 |  |  |  |

### visits

来访：一人一牌，一次来访一张账单 （建表：004_frontdesk）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('visits_id_seq'::regclass) |  |  |
| visit_no | text |  |  |  |  |  |
| bill_id | bigint |  |  |  | bills |  |
| tag_id | bigint |  |  |  | hand_tags |  |
| zone | text |  |  |  |  |  |
| member_id | bigint |  | 是 |  | members |  |
| guest_label | text |  |  | ''::text |  |  |
| group_id | bigint |  | 是 |  | visit_groups |  |
| status | text |  |  | 'open'::text |  |  |
| business_date | date |  |  |  |  |  |
| checked_in_at | timestamp with time zone |  |  |  |  |  |
| checked_in_by | bigint |  |  |  | staff |  |
| checkin_key | uuid |  |  |  |  | 同一次接待（含同行多人）共用一个操作编号；重复提交时据此查回同一批来访 |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| closed_by | bigint |  | 是 |  | staff |  |
| close_reason | text |  | 是 |  |  |  |
| vip_override_by | bigint |  | 是 |  | staff | 开牌时的 VIP 授权人；换牌的授权记在换牌记录上 |
| ticket_type_id | bigint |  | 是 |  | ticket_types |  |
| ticket_price_12h | bigint |  | 是 |  |  | 入场时锁定的门票 12 小时价（分）；没选票种为空 |
| ticket_price_24h | bigint |  | 是 |  |  | 入场时锁定的门票 24 小时价（分）；没选票种为空 |
| ticket_end_at | timestamp with time zone |  | 是 |  |  | ④ 门票计到的时间：反结账时写入第一次结账的时刻（多次反结账仍是第一次），之后结账按它计价 |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| away_since | timestamp with time zone |  | 是 |  |  |  |
| away_by | bigint |  | 是 |  | staff |  |
| risk_approved_by | bigint |  | 是 |  | staff |  |
| risk_approved_at | timestamp with time zone |  | 是 |  |  |  |
| risk_reason | text |  | 是 |  |  |  |
| guest_category | text |  |  | ''::text |  | 客人类别（8.2.3）：发牌时选的（普通、港客、外宾、儿童……，后台「客人与提醒」的清单）；空 = 默认类别（升级前的来访） |
| bill_locked_at | timestamp with time zone |  | 是 |  |  | 结账锁单（8.3.27 I04）：什么时候锁的；空 = 没锁。锁着不能挂账、转单、作废、打折、改票种，结账时自动解开 |
| bill_locked_by | bigint |  | 是 |  | staff | 结账锁单：谁锁的（员工） |
| bill_lock_reason | text |  | 是 |  |  | 结账锁单：锁的原因（可空，例如「客人已核对预打单」） |
| ticket_segments_delta | smallint |  |  | 0 |  | 门票降几档（8.3.31 I16）：0 不降，-1 降一档；门票按 max(1, 在店时长算出的档数 + 它) 计价 |
| group_booking_id | bigint |  | 是 |  | group_bookings | 8.3.38 I09：按哪张团队预订发的牌（只在发牌时写；这个团发了几张按它数，撤销的不算） |
| team_left_at | timestamp with time zone |  | 是 |  |  | 8.3.39 I09：团队成员先离场的时刻（门票计到这一刻；手牌照旧挂在团里，最后一起结账）；没先走的为空 |
| team_left_by | bigint |  | 是 |  | staff | 8.3.39 I09：办离场的员工 |
| member_attached_at | timestamp with time zone |  | 是 |  |  | 收银台改版 CX66：会员是什么时候挂到这张手牌上的（收银台、发卡台补挂）；空 = 接待时就记的或没有会员（按开牌时间算） |
| member_attached_by | bigint |  | 是 |  | staff | 收银台改版 CX66：谁挂的（挂的人 15 分钟内能自己撤下）；与 member_attached_at 同时有、同时空 |
| member_attach_via | text |  | 是 |  |  | 收银台改版 CX60、CX62：怎么挂的——card 刷会员卡、mp_code 扫小程序会员码、phone_grant 值班经理授权按手机号、new_member 当场办卡 |
| pay_by_visit_id | bigint |  | 是 |  | visits | 收银台改版 CX49（代付，A11）：这张手牌由哪张来访代付——只能和付钱的那张一起结（付钱的离场它跟着离场）；结账后自然失效。空 = 自己付 |

### wallet_lot_moves

储值批次的每一笔变动（只追加）：批的剩余本金、赠金、花掉的赠金 = 各笔变动之和。金额单位分

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('wallet_lot_moves_id_seq'::regclass) |  |  |
| lot_id | bigint |  |  |  | wallet_lots |  |
| kind | text |  |  |  |  | open 分批时接过来 / recharge 充值 / opening 期初 / opening_void 期初作废 / consume 消费 / reversal 撤销 / refill 撤销分批以前的消费 / expire 赠金到期 / refund 退款 / settle 退款结清转收入 / merge_out 合并转出 / merge_in 合并转入 |
| principal_delta | bigint |  |  |  |  | 本金增减（分） |
| bonus_delta | bigint |  |  |  |  | 赠金增减（分），与 bonus_lots.remaining 的变动一致 |
| bonus_used_delta | bigint |  |  | 0 |  | wallet_lots.bonus_used 的增减（分）：消费加、撤销减；撤销分批以前的消费不算 |
| consumption_id | bigint |  | 是 |  | consumptions |  |
| reversal_id | bigint |  | 是 |  | reversals |  |
| expiry_id | bigint |  | 是 |  | bonus_expiries |  |
| member_refund_id | bigint |  | 是 |  | member_refunds |  |
| member_merge_id | bigint |  | 是 |  | member_merges |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### wallet_lots

储值批次：每笔充值（期初、合并转入）单独记本金，先充的先花；赠金余额在 bonus_lots（wallet_lot_id 指过来）。金额单位分

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('wallet_lots_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | members |  |
| store_id | bigint |  |  | yuzu_store() | stores | 收款门店（合并搬来的保留原来的）：门店之间的储值结算按它算「谁收的钱」 |
| source | text |  |  |  |  | recharge 充值 / opening 期初导入 / merge 会员合并转入 / carry 分批前算不到哪一笔的（排最早） |
| recharge_id | bigint |  | 是 |  | recharges |  |
| opening_id | bigint |  | 是 |  | opening_balances |  |
| member_merge_id | bigint |  | 是 |  | member_merges |  |
| origin_lot_id | bigint |  | 是 |  | wallet_lots | 分批以后合并搬来的：来源会员的哪一批；分批前的合并转入为空 |
| principal | bigint |  |  |  |  | 这一批起始本金（分）：收的减去分批前已经退过的；carry 撤销旧消费补不下时会加 |
| principal_left | bigint |  |  |  |  | 这一批还剩的本金（分） |
| bonus_used | bigint |  |  | 0 |  | 分批以后花在这一批上的赠金（分），扣掉已撤销的；能退的 = 剩余本金 − 它 |
| occurred_at | timestamp with time zone |  |  |  |  | 排先后：充值、期初、合并的入账时间（合并搬来的保留原来的） |
| refunded_at | timestamp with time zone |  | 是 |  |  | 这一批退过款的时间；退过的，这一批上的消费不能再撤销 |
| hold_request_id | bigint |  | 是 |  | wallet_refund_requests | 正在审批的退款申请单锁住这一批：不能消费、不能撤销回来、不能合并；空 = 没锁 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### wallet_pay_proofs

亮会员码结账 LM1–LM6：储值付款的当场凭证——扫小程序会员码、刷实体会员卡，或值班经理核对手机后 4 位授权以后签发；认会员、收银员与门店，5 分钟内有效、只能用在一笔上，入账时与扣款同一个事务核销。不是账：扣了多少以钱包流水为准

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | uuid | PK |  |  |  | 凭证编号（页面生成的操作编号）：同一个编号、同样的内容重提拿回同一张 |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| member_id | bigint |  |  |  | members |  |
| via | text |  |  |  |  | 怎么证明客人在场：mp_code 扫小程序会员码（免消费密码）、card 刷实体会员卡、grant 值班经理核对手机后 4 位当场授权（后两种设了消费密码的照旧要输） |
| staff_id | bigint |  |  |  | staff | 签发给哪位收银员：只有本人能用它入账 |
| request_hash | text |  |  |  |  | 签发请求的摘要（不含会员码原文）：同一个编号换了内容的拒绝 |
| code_hash | text |  | 是 |  |  | mp_code：会员码的 SHA-256。同一个会员码只换一张凭证（一码一付），不存会员码原文 |
| card_no | text |  | 是 |  |  | card：刷的实体卡卡号；入账时再核对这张卡还在用 |
| grant_id | uuid |  | 是 |  | auth_grants | grant：核销的那次当场授权（用途 wallet_pay）；与 approver_id 同时有、同时空 |
| approver_id | bigint |  | 是 |  | staff | grant：授权的值班经理、店总或店主 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| expires_at | timestamp with time zone |  |  |  |  | 过了这个时刻不能再用（签发后 5 分钟） |
| used_at | timestamp with time zone |  | 是 |  |  | 入账时核销的时刻；空 = 还没用。与 used_op、used_ref、used_amount 同时有、同时空 |
| used_op | text |  | 是 |  |  | 用在哪种业务上：checkout 结账、table_checkout 桌台结账、tag_deposit 收预付、tag_away_lock 锁牌外出、team_leave 团员离场、consume 会员工作台消费 |
| used_ref | text |  | 是 |  |  | 那一笔业务的操作编号 |
| used_amount | bigint |  | 是 |  |  | 这张凭证一共扣了多少储值（分；同一笔业务里同一位会员的几笔加在一起） |

### wallet_refund_checks

当场授权的退储值，财务第二天的核对记录，只追加：ok 对得上（一张只能有一条）；issue 有出入（写备注），查清以后再记一条 ok

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('wallet_refund_checks_id_seq'::regclass) |  |  |
| refund_id | bigint |  |  |  | member_refunds |  |
| result | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| checked_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  |  |  |  |

### wallet_refund_request_events

退储值申请单的每一步：谁、什么时候、意见，只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('wallet_refund_request_events_id_seq'::regclass) |  |  |
| request_id | bigint |  |  |  | wallet_refund_requests |  |
| kind | text |  |  |  |  | submit 提交；review 财务核对；approve 店主批准；reject 驳回；withdraw 撤回；complete 办理完；pay 打款完 |
| actor_id | bigint |  |  |  | staff |  |
| note | text |  |  | ''::text |  |  |
| created_at | timestamp with time zone |  |  |  |  |  |

### wallet_refund_requests

退储值申请单（docs/WALLET_LOTS.md 第 6 节）：超过界限、不能原路退、开过发票要放行的走这里；办完才出退储值单（member_refunds）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('wallet_refund_requests_id_seq'::regclass) |  |  |
| request_no | text |  |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| member_id | bigint |  |  |  | members |  |
| mode | text |  |  |  |  | 退法：latest 退最近一笔；all 全部结清 |
| reason_name | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| amount | bigint |  |  |  |  | 退给客人的钱（分），服务端算的，批准以后不变 |
| plan | jsonb |  |  |  |  | 提交时算好的退款明细（每一笔充了多少、花了多少、退多少），核对和批准看的就是它 |
| policy | jsonb |  |  |  |  | 提交时的退款设置：办理时照它算，中间改设置不影响已提交的 |
| needs | jsonb |  |  |  |  | 为什么要审批：amount 累计超过界限；route 不能原路退；invoice 开过发票没红冲 |
| route | text |  |  |  |  | original 照原收款方式退；transfer 财务从公司账户转账，填流水号、传凭证才算退完 |
| payer_name | text |  |  | ''::text |  | 当时付款的人（转账退的才填） |
| payee_name | text |  |  | ''::text |  |  |
| payee_bank | text |  |  | ''::text |  |  |
| payee_account | text |  |  | ''::text |  |  |
| payee_reason | text |  |  | ''::text |  | 收款人和付款人不是同一个人时写的原因 |
| status | text |  |  | 'submitted'::text |  | submitted 待财务核对；reviewed 待店主批准；approved 待办理；awaiting_payment 待打款；done 已退完；rejected 已驳回；withdrawn 已撤回 |
| requested_by | bigint |  |  |  | staff |  |
| requested_at | timestamp with time zone |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| reviewed_by | bigint |  | 是 |  | staff |  |
| approved_by | bigint |  | 是 |  | staff |  |
| bank_ref | text |  |  | ''::text |  | 公司账户转账的银行流水号，一个流水号只能用在一张申请单上 |
| refund_id | bigint |  | 是 |  | member_refunds |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |

### warehouse_places

仓里的位置（docs/DEPT_ASSETS.md 第 2.2 节）：更衣区、部门库房这样的地方，只作标注，不分账。不用了停用，不删

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('warehouse_places_id_seq'::regclass) |  |  |
| warehouse_id | bigint |  |  |  | warehouses |  |
| name | text |  |  |  |  |  |
| sort_no | integer |  |  | 0 |  | 从小到大就是盘点路线 |
| note | text |  |  | ''::text |  |  |
| image_id | bigint |  | 是 |  | erp_images | 位置的照片（选填），新人照着找 |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### warehouse_stock

部门小仓的结存（总仓的结存仍记在 materials.stock_milli / last_move_id） （建表：029_warehouses）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| warehouse_id | bigint | PK |  |  | warehouses |  |
| material_id | bigint | PK |  |  | materials |  |
| stock_milli | bigint |  |  | 0 |  |  |
| last_move_id | bigint |  | 是 |  |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### warehouses

仓库：一个总仓（id = 1）+ 每个部门一个小仓 （建表：029_warehouses）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('warehouses_id_seq'::regclass) |  |  |
| kind | text |  |  |  |  |  |
| department_id | bigint |  | 是 |  | departments |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| store_id | bigint |  |  | 1 | stores |  |
| name | text |  | 是 |  |  |  |

### web_push_keys

这个实例的网页推送钥匙（VAPID，P-256）：第一次用到时生成，只有一行（换了钥匙，员工手机上原来的订阅就都收不到了）。 私钥只在服务端发推送时用：不进设置、不给页面、不写日志 （建表：120_canteen_push）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | smallint | PK |  | 1 |  |  |
| public_key | text |  |  |  |  |  |
| private_key | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### wecom_pushes

8.0.7 A4 企业微信每周一推（docs/ERP_V807.md 第 4 节，V19、V20）：推送记录。 · 每周一 9:00（门店时区）以后，开关打开、服务器 .env 配了 ERP_WECOM_WEBHOOK 时，每分钟的自动任务把本周应付、待审批、 快到期的（质保金、合同、证照、批次）、逾期应收推到企业微信群机器人；同一周只推一次：period_key（那一周的周一）的部分唯一索引兜底， 几个进程同时跑也只有一个认领到。 （建表：104_wecom_pushes）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('wecom_pushes_id_seq'::regclass) |  |  |
| kind | text |  |  |  |  | weekly 每周一推 / test 发一条试试 / daily_sensitive 每日敏感操作汇总（8.3.33） |
| period_key | date |  | 是 |  |  | weekly：那一周的周一（门店时区）；daily_sensitive：汇总的那个营业日；test 为空 |
| status | text |  |  |  |  |  |
| content | text |  |  | ''::text |  |  |
| error | text |  | 是 |  |  |  |
| attempts | integer |  |  | 1 |  |  |
| claimed_until | timestamp with time zone |  | 是 |  |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |

### wormhole_stays

福田店整改批次 4（2026-11-26《福田店餐饮与房态中心整改需求文档》，docs/FUTIAN_1126.md）： · 休息大厅分区（FT-15）：后台自定义分区（A 区、第一排……），床位（休息大厅一类的空间）归到分区里；开单选床位时按分区列； （建表：471_hall_wormhole）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('wormhole_stays_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| space_id | bigint |  |  |  | spaces |  |
| visit_id | bigint |  |  |  | visits |  |
| gender | text |  |  |  |  |  |
| bill_line_id | bigint |  | 是 |  | bill_lines | 费用那一行（挂在手牌账单上；不收费的为空） |
| fee_cents | integer |  |  | 0 |  | 单位：分 |
| status | text |  |  | 'open'::text |  |  |
| open_key | uuid |  |  |  |  |  |
| opened_at | timestamp with time zone |  |  |  |  |  |
| opened_by | bigint |  |  |  | staff |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |
| closed_by | bigint |  | 是 |  | staff |  |

### zones

区域 （建表：032_spaces）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('zones_id_seq'::regclass) |  |  |
| floor_id | bigint |  |  |  | floors |  |
| name | text |  |  |  |  |  |
| name_en | text |  |  | ''::text |  |  |
| note | text |  |  | ''::text |  |  |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| import_id | bigint |  | 是 |  | space_imports |  |
| version | integer |  |  | 1 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| guide_kind | text |  |  | 'public'::text |  | ② 对客导览 导览分类：动区（暖色）、静区（冷色）、公共（浅中性色）、后场（不显示）；颜色可单独指定 |
| guide_color | text |  | 是 |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |

## 业财法审批（gf_）

### gf_advance_events

C19 部门备用金与个人借款流水，含 C41 已验收自购冲抵。只追加，保留交接当时的部门余额

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_advance_events_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| entity_id | bigint |  |  |  | legal_entities |  |
| department_id | bigint |  |  |  | departments |  |
| doc_id | bigint |  | 是 |  | gf_docs | 业财法原申请，冲抵时为零采单。旧 ERP 设置开立或交接可无事项 |
| advance_id | bigint |  | 是 |  | petty_advances |  |
| kind | text |  |  |  |  |  |
| holder_id | bigint |  |  |  | staff |  |
| successor_id | bigint |  | 是 |  | staff |  |
| actor_id | bigint |  |  |  | staff |  |
| amount_cents | bigint |  |  |  |  | 单位：分。开立定额，交接时净余额，发放、还款、核销、冲抵为正金额，复核或撤销未发放为零 |
| evidence | text |  |  |  |  |  |
| biz_date | date |  |  |  |  | 发生日按门店系统当日，原申请日保留在事项中 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_alloc_rule_versions

460 业财法 P07：人力资源付款批次与费用分摊引擎（docs/APPROVAL_V4.md 第 11 节）。 · gf_docs 的事项类型加 hr_batch（HR 付款批次）； · gf_hr_batches：批次（批次号唯一、类型、期间、原批次、人数、总额、凭证、账户摘要）； （建表：460_gf_hr）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| rule_id | bigint | PK |  |  | gf_alloc_rules |  |
| version | integer | PK |  |  |  |  |
| splits | jsonb |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_alloc_rules

460 业财法 P07：人力资源付款批次与费用分摊引擎（docs/APPROVAL_V4.md 第 11 节）。 · gf_docs 的事项类型加 hr_batch（HR 付款批次）； · gf_hr_batches：批次（批次号唯一、类型、期间、原批次、人数、总额、凭证、账户摘要）； （建表：460_gf_hr）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_alloc_rules_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_alloc_runs

460 业财法 P07：人力资源付款批次与费用分摊引擎（docs/APPROVAL_V4.md 第 11 节）。 · gf_docs 的事项类型加 hr_batch（HR 付款批次）； · gf_hr_batches：批次（批次号唯一、类型、期间、原批次、人数、总额、凭证、账户摘要）； （建表：460_gf_hr）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_alloc_runs_id_seq'::regclass) |  |  |
| rule_id | bigint |  |  |  | gf_alloc_rule_versions |  |
| rule_version | integer |  |  |  | gf_alloc_rule_versions |  |
| source_doc_id | bigint |  | 是 |  | gf_docs |  |
| kind | text |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| lines | jsonb |  |  |  |  |  |
| reverses_run_id | bigint |  | 是 |  | gf_alloc_runs |  |
| reason | text |  |  | ''::text |  |  |
| client_key | uuid |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_cc

400 业财法审批流 P01：审批引擎与角色底座（店主 2026-11-26，设计见 docs/APPROVAL_V4.md）。 · gf_role_members：角色映射（财务审核人、财总、CFO、法务、CEO、董事长……），店主配置；可按经营主体（法人）限定，撤销只记时间不删； （建表：400_govflow_core）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_cc_id_seq'::regclass) |  |  |
| doc_id | bigint |  |  |  | gf_docs |  |
| staff_id | bigint |  |  |  | staff |  |
| role | text |  |  |  |  |  |
| urgent | boolean |  |  |  |  |  |
| reason | text |  |  | ''::text |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| notified_at | timestamp with time zone |  | 是 |  |  | 即时提醒的写入时就发；日报的发了日报再填 |
| read_at | timestamp with time zone |  | 是 |  |  |  |

### gf_contract_tasks

按特批冻结责任部门与合同期限。仅 required 计入后补清单，首次超期即锁，补正与 CFO 解锁分开

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval((pg_get_serial_sequence('gf_specials'::text, 'id'::text))::regclass) |  | 任务操作号。旧特批沿用原 id，三岗授权从同一序列独立取号，不生成双人特批 |
| legacy_id | bigint |  | 是 |  | gf_specials | 原双人特批 id，与任务操作号相同 |
| authorization_id | bigint |  | 是 |  | gf_payment_authorities | 原三岗付款授权的事项 id，OA 与微信共用一份 |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| entity_id | bigint |  |  |  | legal_entities |  |
| department_id | bigint |  |  |  | departments |  |
| owner_id | bigint |  |  |  | staff |  |
| approved_on | date |  |  |  |  |  |
| remind_on | date |  |  |  |  |  |
| due_on | date |  |  |  |  |  |
| required | boolean |  |  |  |  |  |
| reminded_at | timestamp with time zone |  | 是 |  |  |  |
| locked_at | timestamp with time zone |  | 是 |  |  |  |
| contract_doc_id | bigint |  | 是 |  | gf_docs |  |
| resolved_at | timestamp with time zone |  | 是 |  |  |  |
| resolved_by | bigint |  | 是 |  | staff |  |
| cancelled | boolean |  |  | false |  |  |
| resolution | text |  | 是 |  |  |  |
| unlocked_at | timestamp with time zone |  | 是 |  |  |  |
| unlocked_by | bigint |  | 是 |  | staff |  |
| unlock_reason | text |  | 是 |  |  |  |

### gf_contract_versions

430 业财法 P04：七类合同审批（docs/APPROVAL_V4.md 第 8 节）。 · gf_docs 的事项类型加 contract（合同；合同号、类型、金额口径、经济实质、明细都在 payload）； （建表：430_gf_contract）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_contract_versions_id_seq'::regclass) |  |  |
| doc_id | bigint |  |  |  | gf_docs |  |
| version | integer |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| approval_cents | bigint |  |  |  |  | 单位：分 |
| fields | text[] |  |  | '{}'::text[] |  |  |
| reason | text |  |  | ''::text |  |  |
| new_doc_id | bigint |  | 是 |  | gf_docs | 核心变更重新路由的新事项 |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_control_events

业财法内控异议、裁决、补正、复核与恢复。只追加，按事项最后一条判定，责任人取原单发起人或对应授权岗

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_control_events_id_seq'::regclass) |  |  |
| doc_id | bigint |  |  |  | gf_docs |  |
| flow_id | bigint |  |  |  | gf_flows |  |
| level | integer |  |  |  |  |  |
| action | text |  |  |  |  |  |
| state | text |  |  |  |  |  |
| actor_id | bigint |  |  |  | staff |  |
| reason | text |  |  |  |  |  |
| evidence | text |  |  |  |  | 凭据编号或书面依据，不存原件 |
| requirement | text |  |  | ''::text |  |  |
| due_on | date |  | 是 |  |  | 发起人补正截止日，门店自然日 |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### gf_dept_quotas

420 业财法 P03：零星采购与备用金额度（docs/APPROVAL_V4.md 第 7 节）。 · gf_settings：业财法的设置（哪个部门是采购部门）； · gf_dept_quotas：部门备用金额度（日 / 月），月度核定通过后从次月起生效，不自动升降；没有行的按默认日 1 万、月 5 万； （建表：420_gf_petty）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_dept_quotas_id_seq'::regclass) |  |  |
| department_id | bigint |  |  |  | departments |  |
| effective_month | date |  |  |  |  | 从哪个月起生效（每月 1 日） |
| daily_cents | bigint |  |  |  |  | 单位：分 |
| monthly_cents | bigint |  |  |  |  | 单位：分 |
| doc_id | bigint |  |  |  | gf_docs |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_docs

400 业财法审批流 P01：审批引擎与角色底座（店主 2026-11-26，设计见 docs/APPROVAL_V4.md）。 · gf_role_members：角色映射（财务审核人、财总、CFO、法务、CEO、董事长……），店主配置；可按经营主体（法人）限定，撤销只记时间不删； （建表：400_govflow_core）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_docs_id_seq'::regclass) |  |  |
| biz_no | text |  |  |  |  |  |
| doc_type | text |  |  |  |  |  |
| title | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| entity_id | bigint |  | 是 |  | legal_entities |  |
| department_id | bigint |  | 是 |  | departments |  |
| amount_cents | bigint |  | 是 |  |  | 审批口径的金额（不含税，分）；无金额的为空 |
| payload | jsonb |  |  | '{}'::jsonb |  |  |
| flags | text[] |  |  | '{}'::text[] |  |  |
| performer_id | bigint |  | 是 |  | staff |  |
| subject_staff_id | bigint |  | 是 |  | staff |  |
| related_doc_id | bigint |  | 是 |  | gf_docs |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| withdrawn_at | timestamp with time zone |  | 是 |  |  |  |
| withdrawn_by | bigint |  | 是 |  | staff |  |
| exec_started_at | timestamp with time zone |  | 是 |  |  |  |
| exec_started_by | bigint |  | 是 |  | staff |  |
| completed_at | timestamp with time zone |  | 是 |  |  |  |
| completed_by | bigint |  | 是 |  | staff |  |
| archived_at | timestamp with time zone |  | 是 |  |  |  |
| archived_by | bigint |  | 是 |  | staff |  |
| due_on | date |  | 是 |  |  | 执行 / 补登的期限（逾期按这个算） |
| backfill_open | boolean |  |  | false |  | 完成后还有没交的后补（发票、最终版……） |

### gf_erp_account_events

ERP 或 OA 变更账户的版本事件，不复制完整账号。供应商档案公司共用

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_erp_account_events_id_seq'::regclass) |  |  |
| supplier_id | bigint |  | 是 |  | suppliers |  |
| contract_id | bigint |  | 是 |  | contracts |  |
| change_doc_id | bigint |  | 是 |  | gf_docs |  |
| changed_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### gf_erp_account_reviews

跨系统换户后财务逐笔重核的 ERP 在途申请。绑定 OA 变更与 ERP 账户复核版本，只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| request_id | bigint | PK |  |  | payment_requests |  |
| event_id | bigint | PK |  |  | gf_erp_account_events |  |
| reviewed_by | bigint |  |  |  | staff |  |
| reviewed_at | timestamp with time zone |  |  | now() |  |  |
| bank_verified_at | timestamp with time zone | PK |  |  |  |  |

### gf_files

400 业财法审批流 P01：审批引擎与角色底座（店主 2026-11-26，设计见 docs/APPROVAL_V4.md）。 · gf_role_members：角色映射（财务审核人、财总、CFO、法务、CEO、董事长……），店主配置；可按经营主体（法人）限定，撤销只记时间不删； （建表：400_govflow_core）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_files_id_seq'::regclass) |  |  |
| owner_type | text |  |  |  |  |  |
| owner_id | bigint |  |  |  |  |  |
| purpose | text |  |  |  |  |  |
| file_name | text |  |  |  |  |  |
| mime | text |  |  |  |  |  |
| size_bytes | integer |  |  |  |  |  |
| sha256 | text |  |  |  |  |  |
| content | bytea |  | 是 |  |  | QM14 S6：证据原件字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本） |
| uploaded_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| storage | text |  |  | 'db'::text |  | QM14 S6：内容放在哪——db 在本表 content 列；external 在库外（object_id 指向 blob_objects，安全域 govflow），开关关着也按此列兼容读 |
| object_id | bigint |  | 是 |  | blob_objects | QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空） |

### gf_flow_actions

400 业财法审批流 P01：审批引擎与角色底座（店主 2026-11-26，设计见 docs/APPROVAL_V4.md）。 · gf_role_members：角色映射（财务审核人、财总、CFO、法务、CEO、董事长……），店主配置；可按经营主体（法人）限定，撤销只记时间不删； （建表：400_govflow_core）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_flow_actions_id_seq'::regclass) |  |  |
| flow_id | bigint |  |  |  | gf_flows |  |
| level | integer |  |  |  |  |  |
| action | text |  |  |  |  |  |
| seat | text |  |  |  |  | 坐的哪一席：角色、dept_head、performer |
| actor_id | bigint |  |  |  | staff |  |
| comment | text |  |  | ''::text |  |  |
| client_key | uuid |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| proxy_id | bigint |  | 是 |  | gf_role_proxies | 审批代理记录。空表示直接办理或旧记录 |
| request_hash | text |  | 是 |  |  | 审批原请求摘要，包含逐行结论。旧记录为空 |

### gf_flow_configs

610 业财法各类事项店主设的流程（8.2.15，docs/V8215_GF_CONFIG.md）：只追加，每次保存 / 清除一版，生效的是最新一版（enabled = false 为清除、用内置流程）；nodes 是引擎的节点、cc_roles 是知会角色，空 = 用内置的

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_flow_configs_id_seq'::regclass) |  |  |
| doc_type | text |  |  |  |  |  |
| version | integer |  |  |  |  |  |
| enabled | boolean |  |  |  |  |  |
| nodes | jsonb |  | 是 |  |  | 按顺序的审批节点（dept_head / performer / role 或签 / all 会签），1–6 级；空 = 审批链用内置的 |
| cc_roles | text[] |  | 是 |  |  | 通过后知会的角色；空 = 用内置的，空数组 = 不知会 |
| note | text |  |  | ''::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_flows

400 业财法审批流 P01：审批引擎与角色底座（店主 2026-11-26，设计见 docs/APPROVAL_V4.md）。 · gf_role_members：角色映射（财务审核人、财总、CFO、法务、CEO、董事长……），店主配置；可按经营主体（法人）限定，撤销只记时间不删； （建表：400_govflow_core）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_flows_id_seq'::regclass) |  |  |
| doc_id | bigint |  |  |  | gf_docs |  |
| round | integer |  |  |  |  |  |
| nodes | jsonb |  |  |  |  |  |
| notes | text[] |  |  | '{}'::text[] |  |  |
| current_level | integer |  |  | 1 |  |  |
| status | text |  |  | 'pending'::text |  |  |
| submitted_by | bigint |  |  |  | staff |  |
| submitted_at | timestamp with time zone |  |  | now() |  |  |
| level_started_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |
| finished_by | bigint |  | 是 |  | staff |  |
| seat_snapshot | jsonb |  | 是 |  |  | 提交时的审批人快照 {members: {角色: [staff_id]}, deptHeadId}（8.2.14，WB2）；空 = 旧单，实时取 |
| config_version | integer |  | 是 |  |  | 这一轮按「流程与阈值」里第几版流程排的（8.2.15）；空 = 内置流程 |

### gf_hr_batch_lines

460 业财法 P07：人力资源付款批次与费用分摊引擎（docs/APPROVAL_V4.md 第 11 节）。 · gf_docs 的事项类型加 hr_batch（HR 付款批次）； · gf_hr_batches：批次（批次号唯一、类型、期间、原批次、人数、总额、凭证、账户摘要）； （建表：460_gf_hr）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_hr_batch_lines_id_seq'::regclass) |  |  |
| batch_id | bigint |  |  |  | gf_hr_batches |  |
| staff_id | bigint |  |  |  | staff |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| account | text |  |  |  |  |  |
| cost_dept_id | bigint |  |  |  | departments |  |

### gf_hr_batches

460 业财法 P07：人力资源付款批次与费用分摊引擎（docs/APPROVAL_V4.md 第 11 节）。 · gf_docs 的事项类型加 hr_batch（HR 付款批次）； · gf_hr_batches：批次（批次号唯一、类型、期间、原批次、人数、总额、凭证、账户摘要）； （建表：460_gf_hr）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_hr_batches_id_seq'::regclass) |  |  |
| doc_id | bigint |  |  |  | gf_docs |  |
| batch_no | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| period | text |  |  |  |  |  |
| department_id | bigint |  |  |  | departments |  |
| original_batch_id | bigint |  | 是 |  | gf_hr_batches |  |
| headcount | integer |  |  |  |  |  |
| total_cents | bigint |  |  |  |  | 单位：分 |
| accounts_digest | text |  |  |  |  |  |
| evidence | jsonb |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_hr_checks

460 业财法 P07：人力资源付款批次与费用分摊引擎（docs/APPROVAL_V4.md 第 11 节）。 · gf_docs 的事项类型加 hr_batch（HR 付款批次）； · gf_hr_batches：批次（批次号唯一、类型、期间、原批次、人数、总额、凭证、账户摘要）； （建表：460_gf_hr）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_hr_checks_id_seq'::regclass) |  |  |
| batch_id | bigint |  |  |  | gf_hr_batches |  |
| ok | boolean |  |  |  |  |  |
| mismatches | text[] |  |  | '{}'::text[] |  |  |
| checked_by | bigint |  |  |  | staff |  |
| checked_at | timestamp with time zone |  |  | now() |  |  |

### gf_hr_payouts

460 业财法 P07：人力资源付款批次与费用分摊引擎（docs/APPROVAL_V4.md 第 11 节）。 · gf_docs 的事项类型加 hr_batch（HR 付款批次）； · gf_hr_batches：批次（批次号唯一、类型、期间、原批次、人数、总额、凭证、账户摘要）； （建表：460_gf_hr）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_hr_payouts_id_seq'::regclass) |  |  |
| batch_id | bigint |  |  |  | gf_hr_batches |  |
| bank_ref | text |  |  |  |  |  |
| paid_by | bigint |  |  |  | staff |  |
| paid_at | timestamp with time zone |  |  | now() |  |  |

### gf_license_loans

450 业财法 P06：报销、出差、商务招待、用印证照（docs/APPROVAL_V4.md 第 10 节）。 · gf_docs 的事项类型加 expense（报销）、travel（出差申请）、entertain（商务招待）、seal_use（用印证照）； （建表：450_gf_expense）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_license_loans_id_seq'::regclass) |  |  |
| license_id | bigint |  |  |  | gf_licenses |  |
| doc_id | bigint |  |  |  | gf_docs |  |
| borrower_id | bigint |  |  |  | staff |  |
| lent_by | bigint |  |  |  | staff |  |
| lent_at | timestamp with time zone |  |  | now() |  |  |
| due_on | date |  |  |  |  |  |
| returned_at | timestamp with time zone |  | 是 |  |  |  |
| returned_to | bigint |  | 是 |  | staff |  |

### gf_licenses

450 业财法 P06：报销、出差、商务招待、用印证照（docs/APPROVAL_V4.md 第 10 节）。 · gf_docs 的事项类型加 expense（报销）、travel（出差申请）、entertain（商务招待）、seal_use（用印证照）； （建表：450_gf_expense）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_licenses_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| entity_id | bigint |  | 是 |  | legal_entities |  |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_materials

410 业财法 P02：供应商与商品 SKU 两级库（docs/APPROVAL_V4.md 第 6 节）。 · gf_materials：集团物料（SKU 映射到它）； · gf_suppliers：一级供应商库，统一社会信用代码唯一；状态 待准入 / 审核中 / 已入库 / 停用 / 退出； （建表：410_gf_supply）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_materials_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| category | text |  |  |  |  |  |
| unit | text |  |  |  |  |  |
| core | boolean |  |  | false |  |  |
| active | boolean |  |  | true |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_overdue_reviews

420 业财法 P03：零星采购与备用金额度（docs/APPROVAL_V4.md 第 7 节）。 · gf_settings：业财法的设置（哪个部门是采购部门）； · gf_dept_quotas：部门备用金额度（日 / 月），月度核定通过后从次月起生效，不自动升降；没有行的按默认日 1 万、月 5 万； （建表：420_gf_petty）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_overdue_reviews_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| reviewed_by | bigint |  |  |  | staff |  |
| note | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_payment_authorities

紧急付款范围快照，主键为原 OA 事项，换户递增版本，禁止再用初版发新单

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| doc_id | bigint | PK |  |  | gf_docs |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| supplier_id | bigint |  | 是 |  | gf_suppliers |  |
| scope | jsonb |  |  |  |  | 含税授权上限（分）、主体、部门、用途、收款资料、供应商、合同 |
| revision | integer |  |  | 1 |  |  |
| target_account | text |  | 是 |  |  |  |
| target_name | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_payment_contracts

财务核对的合同主编号映射。OA 事项、ERP 合同各只能关联一次，按经营主体核对

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| doc_id | bigint | PK |  |  | gf_docs |  |
| contract_id | bigint |  |  |  | contracts |  |
| supplier_id | bigint |  |  |  | gf_suppliers |  |
| entity_id | bigint |  |  |  | legal_entities |  |
| linked_by | bigint |  |  |  | staff |  |
| linked_at | timestamp with time zone |  |  | now() |  |  |

### gf_payment_control_ops

付款控制操作回执，只追加。按操作编号、门店、经办人和原请求摘要查回

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| client_key | uuid | PK |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| actor_id | bigint |  |  |  | staff |  |
| request_hash | text |  |  |  |  |  |
| operation | text |  |  |  |  |  |
| reference_no | bigint |  |  |  |  | 原业务操作对象号，按操作类型分解为合同、付款申请或后补任务外键 |
| reason | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| contract_doc_id | bigint |  | 是 | CASE WHEN (operation = 'link'::text) THEN reference_no ELSE NULL::bigint END | gf_payment_contracts |  |
| request_id | bigint |  | 是 | CASE WHEN (operation = 'review'::text) THEN reference_no ELSE NULL::bigint END | payment_requests |  |
| task_id | bigint |  | 是 | CASE WHEN (operation = ANY (ARRAY['cancel'::text, 'attach'::text, 'unlock'::text])) THEN reference_no ELSE NULL::bigint END | gf_contract_tasks |  |

### gf_payment_events

紧急付款与分笔证据历史（只追加）。原申请、微信、出纳核验、重授权、实付、补证、退汇及对应操作号

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_payment_events_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| doc_id | bigint |  |  |  | gf_docs |  |
| flow_id | bigint |  | 是 |  | gf_flows |  |
| payout_id | bigint |  | 是 |  | gf_payouts |  |
| kind | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  |  |
| detail | jsonb |  |  |  |  | 金额均为整数分，按事件记录签名依据与经办快照，禁止原样下发收款账号 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_payout_tasks

微信紧急付款一笔实付一个补证任务，完成依据为同笔只追加补证事件

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| payout_id | bigint | PK |  |  | gf_payouts |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| due_on | date |  |  |  |  |  |
| reminded_at | timestamp with time zone |  | 是 |  |  |  |
| escalated_at | timestamp with time zone |  | 是 |  |  |  |
| closed_at | timestamp with time zone |  | 是 |  |  |  |

### gf_payouts

440 业财法 P05：付款与紧急特批（docs/APPROVAL_V4.md 第 9 节）。 · gf_docs 的事项类型加 payment（付款申请，含税金额；合同、付款节点、验收依据、发票、收款账户快照都在 payload）； （建表：440_gf_payment）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_payouts_id_seq'::regclass) |  |  |
| doc_id | bigint |  |  |  | gf_docs |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| payee_account | text |  |  |  |  |  |
| bank_ref | text |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| paid_by | bigint |  |  |  | staff |  |
| paid_at | timestamp with time zone |  |  | now() |  |  |

### gf_petty_aliases

同一经营主体内核定的供应商别名，跨门店累计。只追加，重名冲突交供应链核实。

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| entity_id | bigint | PK |  |  | legal_entities |  |
| name_key | text | PK |  |  |  |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_petty_deliveries

自购指定的收货人或使用人及原打款，改派保留前次记录

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_petty_deliveries_id_seq'::regclass) |  |  |
| doc_id | bigint |  |  |  | gf_docs |  |
| receiver_id | bigint |  |  |  | staff |  |
| capacity | text |  |  |  |  |  |
| advance_id | bigint |  |  |  | petty_advances |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| created_by | bigint |  |  |  | staff |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_petty_offsets

原备用金发票冲抵，金额和打款取原验收，不生成报销单

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| doc_id | bigint | PK |  |  | gf_docs, gf_petty_receipts |  |
| invoice_no | text |  |  |  |  |  |
| invoice_key | text |  |  |  |  |  |
| offset_date | date |  |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| created_by | bigint |  |  |  | staff |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_petty_receipts

自购验收关联的 ERP 小仓收货单与原打款，待票时保留占用

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| doc_id | bigint | PK |  |  | gf_docs, gf_petty_deliveries |  |
| delivery_id | bigint |  |  |  | gf_petty_deliveries |  |
| receipt_id | bigint |  |  |  | inv_docs |  |
| advance_id | bigint |  |  |  | gf_petty_deliveries, petty_advances |  |
| amount_cents | bigint |  |  |  |  | 验收实付金额（分） |
| store_id | bigint |  |  | yuzu_store() | gf_petty_deliveries, stores |  |
| created_by | bigint |  |  |  | gf_petty_deliveries, staff |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_quota_ledger

420 业财法 P03：零星采购与备用金额度（docs/APPROVAL_V4.md 第 7 节）。 · gf_settings：业财法的设置（哪个部门是采购部门）； · gf_dept_quotas：部门备用金额度（日 / 月），月度核定通过后从次月起生效，不自动升降；没有行的按默认日 1 万、月 5 万； （建表：420_gf_petty）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_quota_ledger_id_seq'::regclass) |  |  |
| department_id | bigint |  |  |  | departments |  |
| biz_date | date |  |  |  |  |  |
| kind | text |  |  |  |  | freeze 冻结、unfreeze 解冻（取消 / 驳回 / 验收时转出）、use 实际占用、reverse 冲正（追加负数，不删历史） |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| doc_id | bigint |  |  |  | gf_docs |  |
| note | text |  |  | ''::text |  |  |
| op_key | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| pool | text |  |  | 'normal'::text |  | 记在哪个池（业财法 V2.0 第 1 批）：normal 部门普通日 / 月额度；special 超额合并特批的一次性专项额度（只给本事项，不挤占普通额度）。金额列 amount_cents 单位：分 |

### gf_quota_specials

420 业财法 P03：零星采购与备用金额度（docs/APPROVAL_V4.md 第 7 节）。 · gf_settings：业财法的设置（哪个部门是采购部门）； · gf_dept_quotas：部门备用金额度（日 / 月），月度核定通过后从次月起生效，不自动升降；没有行的按默认日 1 万、月 5 万； （建表：420_gf_petty）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_quota_specials_id_seq'::regclass) |  |  |
| special_no | text |  |  |  |  |  |
| doc_id | bigint |  |  |  | gf_docs |  |
| over_daily | boolean |  |  |  |  |  |
| over_monthly | boolean |  |  |  |  |  |
| purchase_dept | boolean |  |  | false |  |  |
| over_cents | bigint |  |  |  |  | 单位：分 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_quota_weeks

部门每周额度快照，金额单位分。站内信通过 gf_quota_week 关联

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_quota_weeks_id_seq'::regclass) |  |  |
| department_id | bigint |  |  |  | departments |  |
| week_start | date |  |  |  |  |  |
| captured_on | date |  |  |  |  |  |
| snapshot | jsonb |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_role_members

400 业财法审批流 P01：审批引擎与角色底座（店主 2026-11-26，设计见 docs/APPROVAL_V4.md）。 · gf_role_members：角色映射（财务审核人、财总、CFO、法务、CEO、董事长……），店主配置；可按经营主体（法人）限定，撤销只记时间不删； （建表：400_govflow_core）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_role_members_id_seq'::regclass) |  |  |
| role | text |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| entity_id | bigint |  | 是 |  | legal_entities | 空 = 所有经营主体 |
| note | text |  |  | ''::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| revoked_by | bigint |  | 是 |  | staff |  |
| revoked_at | timestamp with time zone |  | 是 |  |  |  |
| replaces_id | bigint |  | 是 |  | gf_role_members | 修改映射时新的一条指回被替换的旧一条（8.2.14） |
| revoke_reason | text |  |  | ''::text |  | 撤销或被修改替换的原因（8.2.14） |
| department_id | bigint |  | 是 |  | departments | 授权只管哪个费用承担部门的单（业财法 V2.0 第 1 批）；空 = 所有部门 |
| position | text |  | 是 |  |  | 授权要求的岗位（staff.position，业财法 V2.0 第 1 批）：这个人现在不在这个岗位时授权无效；空 = 不看岗位 |
| valid_from | date |  | 是 |  |  | 授权从哪天起有效（门店日期，含当天）；空 = 立即 |
| valid_until | date |  | 是 |  |  | 授权到哪天止（门店日期，含当天）；空 = 不到期。到期以后在途单里这一席也不能再审 |

### gf_role_proxies

业财法限期审批代理。范围继承原授权，不转授角色或执行权限，撤销留痕

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_role_proxies_id_seq'::regclass) |  |  |
| member_id | bigint |  |  |  | gf_role_members |  |
| agent_id | bigint |  |  |  | staff |  |
| valid_from | date |  |  |  |  |  |
| valid_until | date |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  |  |
| revoked_at | timestamp with time zone |  | 是 |  |  |  |
| revoked_by | bigint |  | 是 |  | staff |  |
| revoke_reason | text |  | 是 |  |  |  |
| revoke_key | uuid |  | 是 |  |  |  |

### gf_settings

420 业财法 P03：零星采购与备用金额度（docs/APPROVAL_V4.md 第 7 节）。 · gf_settings：业财法的设置（哪个部门是采购部门）； · gf_dept_quotas：部门备用金额度（日 / 月），月度核定通过后从次月起生效，不自动升降；没有行的按默认日 1 万、月 5 万； （建表：420_gf_petty）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| key | text | PK |  |  |  |  |
| value | jsonb |  |  |  |  |  |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### gf_sku_prices

410 业财法 P02：供应商与商品 SKU 两级库（docs/APPROVAL_V4.md 第 6 节）。 · gf_materials：集团物料（SKU 映射到它）； · gf_suppliers：一级供应商库，统一社会信用代码唯一；状态 待准入 / 审核中 / 已入库 / 停用 / 退出； （建表：410_gf_supply）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_sku_prices_id_seq'::regclass) |  |  |
| sku_id | bigint |  |  |  | gf_skus |  |
| version | integer |  |  |  |  |  |
| price_cents | bigint |  |  |  |  | 单位：分 |
| tax_rate_bp | integer |  |  |  |  |  |
| doc_id | bigint |  |  |  | gf_docs |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_skus

410 业财法 P02：供应商与商品 SKU 两级库（docs/APPROVAL_V4.md 第 6 节）。 · gf_materials：集团物料（SKU 映射到它）； · gf_suppliers：一级供应商库，统一社会信用代码唯一；状态 待准入 / 审核中 / 已入库 / 停用 / 退出； （建表：410_gf_supply）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_skus_id_seq'::regclass) |  |  |
| sku_code | text |  |  |  |  |  |
| supplier_id | bigint |  |  |  | gf_suppliers |  |
| material_id | bigint |  |  |  | gf_materials |  |
| name | text |  |  |  |  |  |
| spec | text |  |  | ''::text |  |  |
| unit | text |  |  |  |  |  |
| price_cents | bigint |  |  |  |  | 提报价 / 现行协议价（不含税，分）与税率（万分比） |
| price_version | integer |  |  | 0 |  |  |
| tax_rate_bp | integer |  |  | 0 |  |  |
| entity_ids | bigint[] |  |  | '{}'::bigint[] |  |  |
| formats | text[] |  |  | '{}'::text[] |  |  |
| status | text |  |  | 'reviewing'::text |  |  |
| doc_id | bigint |  | 是 |  | gf_docs |  |
| pending_change_doc_id | bigint |  | 是 |  | gf_docs |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### gf_specials

400 业财法审批流 P01：审批引擎与角色底座（店主 2026-11-26，设计见 docs/APPROVAL_V4.md）。 · gf_role_members：角色映射（财务审核人、财总、CFO、法务、CEO、董事长……），店主配置；可按经营主体（法人）限定，撤销只记时间不删； （建表：400_govflow_core）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_specials_id_seq'::regclass) |  |  |
| special_no | text |  |  |  |  |  |
| doc_id | bigint |  | 是 |  | gf_docs |  |
| title | text |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| reason | text |  |  |  |  |  |
| confirmer_ids | bigint[] |  |  |  |  |  |
| confirmed_at | timestamp with time zone |  |  |  |  |  |
| due_on | date |  |  |  |  |  |
| registered_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| client_key | uuid |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| backfilled_at | timestamp with time zone |  | 是 |  |  |  |
| backfilled_by | bigint |  | 是 |  | staff |  |
| backfill_note | text |  |  | ''::text |  |  |
| payee_account | text |  | 是 |  |  |  |

### gf_supplier_versions

410 业财法 P02：供应商与商品 SKU 两级库（docs/APPROVAL_V4.md 第 6 节）。 · gf_materials：集团物料（SKU 映射到它）； · gf_suppliers：一级供应商库，统一社会信用代码唯一；状态 待准入 / 审核中 / 已入库 / 停用 / 退出； （建表：410_gf_supply）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_supplier_versions_id_seq'::regclass) |  |  |
| supplier_id | bigint |  |  |  | gf_suppliers |  |
| version | integer |  |  |  |  |  |
| snapshot | jsonb |  |  |  |  |  |
| doc_id | bigint |  | 是 |  | gf_docs |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### gf_suppliers

410 业财法 P02：供应商与商品 SKU 两级库（docs/APPROVAL_V4.md 第 6 节）。 · gf_materials：集团物料（SKU 映射到它）； · gf_suppliers：一级供应商库，统一社会信用代码唯一；状态 待准入 / 审核中 / 已入库 / 停用 / 退出； （建表：410_gf_supply）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_suppliers_id_seq'::regclass) |  |  |
| supplier_no | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| credit_code | text |  |  |  |  |  |
| categories | text[] |  |  | '{general}'::text[] |  |  |
| contact | text |  |  | ''::text |  |  |
| phone | text |  |  | ''::text |  |  |
| address | text |  |  | ''::text |  |  |
| bank_name | text |  |  | ''::text |  |  |
| bank_account | text |  |  | ''::text |  |  |
| account_name | text |  |  | ''::text |  |  |
| qualifications | jsonb |  |  | '[]'::jsonb |  |  |
| note | text |  |  | ''::text |  |  |
| status | text |  |  | 'pending'::text |  |  |
| legacy | boolean |  |  | false |  |  |
| version | integer |  |  | 1 |  |  |
| admission_doc_id | bigint |  | 是 |  | gf_docs |  |
| pending_change_doc_id | bigint |  | 是 |  | gf_docs |  |
| client_key | uuid |  | 是 |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### gf_travel_budgets

450 业财法 P06：报销、出差、商务招待、用印证照（docs/APPROVAL_V4.md 第 10 节）。 · gf_docs 的事项类型加 expense（报销）、travel（出差申请）、entertain（商务招待）、seal_use（用印证照）； （建表：450_gf_expense）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| department_id | bigint | PK |  |  | departments |  |
| month | date | PK |  |  |  |  |
| budget_cents | bigint |  |  |  |  | 单位：分 |
| updated_by | bigint |  |  |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### gf_travel_ledger

450 业财法 P06：报销、出差、商务招待、用印证照（docs/APPROVAL_V4.md 第 10 节）。 · gf_docs 的事项类型加 expense（报销）、travel（出差申请）、entertain（商务招待）、seal_use（用印证照）； （建表：450_gf_expense）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('gf_travel_ledger_id_seq'::regclass) |  |  |
| department_id | bigint |  |  |  | departments |  |
| month | date |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| amount_cents | bigint |  |  |  |  | 单位：分 |
| doc_id | bigint |  |  |  | gf_docs |  |
| op_key | text |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

## 办公 OA（oa_）

### oa_announcement_reads

员工办公 v1.1 第 5 批（docs/OA_MOBILE.md 第 5 节）： · oa_announcements：公司 / 部门公告（置顶、全员或指定部门、正文、附件、发布 / 撤回与乐观锁版本号）； · oa_announcement_reads：员工已读记录（每人每条公告一行）； （建表：294_oa_announcements_and_kb_search）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| announcement_id | bigint | PK |  |  | oa_announcements |  |
| staff_id | bigint | PK |  |  | staff |  |
| read_at | timestamp with time zone |  |  | now() |  |  |

### oa_announcements

员工办公 v1.1 第 5 批（docs/OA_MOBILE.md 第 5 节）： · oa_announcements：公司 / 部门公告（置顶、全员或指定部门、正文、附件、发布 / 撤回与乐观锁版本号）； · oa_announcement_reads：员工已读记录（每人每条公告一行）； （建表：294_oa_announcements_and_kb_search）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_announcements_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| title | text |  |  |  |  |  |
| body | text |  |  |  |  |  |
| scope | text |  |  |  |  |  |
| target_depts | text[] |  |  | '{}'::text[] |  |  |
| pinned | boolean |  |  | false |  |  |
| status | text |  |  | 'published'::text |  |  |
| published_by | bigint |  |  |  | staff |  |
| published_at | timestamp with time zone |  |  | now() |  |  |
| recalled_by | bigint |  | 是 |  | staff |  |
| recalled_at | timestamp with time zone |  | 是 |  |  |  |
| recall_reason | text |  |  | ''::text |  |  |
| version | integer |  |  | 1 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### oa_approval_cc

OA-10 办公审批引擎（docs/OA.md 第 13 节；需求文档五（一））。另建，不动审批中心。 · oa_approval_templates：模板 = 元数据。 （建表：219_oa_approvals）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| approval_id | bigint | PK |  |  | oa_approvals |  |
| staff_id | bigint | PK |  |  | staff |  |
| read_at | timestamp with time zone |  | 是 |  |  |  |

### oa_approval_events

OA-10 办公审批引擎（docs/OA.md 第 13 节；需求文档五（一））。另建，不动审批中心。 · oa_approval_templates：模板 = 元数据。 （建表：219_oa_approvals）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_approval_events_id_seq'::regclass) |  |  |
| approval_id | bigint |  |  |  | oa_approvals |  |
| actor_id | bigint |  |  |  | staff |  |
| kind | text |  |  |  |  |  |
| step_id | bigint |  | 是 |  | oa_approval_steps |  |
| to_staff_id | bigint |  | 是 |  | staff |  |
| comment | text |  |  | ''::text |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### oa_approval_steps

OA-10 办公审批引擎（docs/OA.md 第 13 节；需求文档五（一））。另建，不动审批中心。 · oa_approval_templates：模板 = 元数据。 （建表：219_oa_approvals）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_approval_steps_id_seq'::regclass) |  |  |
| approval_id | bigint |  |  |  | oa_approvals |  |
| seq | integer |  |  |  |  |  |
| label | text |  |  |  |  |  |
| approver_id | bigint |  |  |  | staff |  |
| original_approver_id | bigint |  | 是 |  | staff |  |
| status | text |  |  |  |  |  |
| transferred_to | bigint |  | 是 |  | oa_approval_steps |  |
| comment | text |  |  | ''::text |  |  |
| acted_at | timestamp with time zone |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| reminded_at | timestamp with time zone |  | 是 |  |  | 超时提醒过的时间（8.3.64）：每一步只提醒一次 |

### oa_approval_templates

OA-10 办公审批引擎（docs/OA.md 第 13 节；需求文档五（一））。另建，不动审批中心。 · oa_approval_templates：模板 = 元数据。 （建表：219_oa_approvals）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_approval_templates_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| description | text |  |  | ''::text |  |  |
| fields | jsonb |  |  |  |  |  |
| levels | jsonb |  |  |  |  |  |
| conditions | jsonb |  |  | '{}'::jsonb |  |  |
| cc | jsonb |  |  | '[]'::jsonb |  |  |
| active | boolean |  |  | true |  |  |
| sort | integer |  |  | 0 |  |  |
| version | integer |  |  | 1 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| zone | text |  |  | 'general'::text |  | 功能区：workorder 工单 / repair 维修单 / admin 行政 / hr 人事 / finance 财务 / general 通用（8.3.64） |
| status | text |  |  | 'published'::text |  | draft 草稿（创建人、被指定编辑人、管理员看得到）/ published 已发布（全员可发起）/ disabled 停用 / deleted 已删除（不再显示，历史单据照旧）；active = (status = published) |
| builtin | boolean |  |  | false |  | 内置模板：表单字段与挂接点在代码里（请假扣余额等），后台只改审批人、抄送、说明、状态 |
| icon | text |  |  | ''::text |  |  |
| flow | jsonb |  | 是 |  |  | 自建模板的审批节点（1–10 个，可带条件）；内置模板为空、按 levels |
| scope | jsonb |  |  | '[]'::jsonb |  | 可见部门（部门键的数组），空 = 全员可见 |
| timeout_hours | integer |  |  | 24 |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| client_key | uuid |  | 是 |  |  |  |

### oa_approvals

OA-10 办公审批引擎（docs/OA.md 第 13 节；需求文档五（一））。另建，不动审批中心。 · oa_approval_templates：模板 = 元数据。 （建表：219_oa_approvals）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_approvals_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| template_id | bigint |  |  |  | oa_approval_templates |  |
| template_code | text |  |  |  |  |  |
| template_name | text |  |  |  |  |  |
| fields | jsonb |  |  |  |  |  |
| applicant_id | bigint |  |  |  | staff |  |
| title | text |  |  |  |  |  |
| form | jsonb |  |  |  |  |  |
| status | text |  |  | 'pending'::text |  |  |
| revision | integer |  |  | 1 |  |  |
| previous_id | bigint |  | 是 |  | oa_approvals |  |
| submitted_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |
| last_urged_at | timestamp with time zone |  | 是 |  |  |  |
| version | integer |  |  | 1 |  |  |
| template_version | integer |  | 是 |  |  | 发起时的模板版本（8.3.64）；之前的单为空 |
| archived_at | timestamp with time zone |  | 是 |  |  | 归档时间（8.3.64）：结束了的单由发起人或管全部审批单的人归档，归档后默认列表不再显示 |

### oa_attachments

OA-03 站内通知与附件（docs/OA.md 第 6 节）。只加新表，不改已有的表与数据。 · oa_notifications：每位员工的站内通知（哪一类、标题、内容、点开去哪一页、关联的单据）。只追加：已读只记时间； （建表：212_oa_notifications_attachments）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_attachments_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  | 操作编号：上传没收到结果时原样重提，返回原来那一个，不再存一份 |
| uploaded_by | bigint |  |  |  | staff |  |
| file_name | text |  |  |  |  |  |
| mime | text |  |  |  |  |  |
| size_bytes | integer |  |  |  |  |  |
| sha256 | text |  |  |  |  |  |
| data | bytea |  | 是 |  |  | QM14 S6：附件原文件字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本）；缩略图 thumb（≤ 200 KB）照旧留库 |
| thumb | bytea |  | 是 |  |  |  |
| ref_type | text |  | 是 |  |  |  |
| ref_id | bigint |  | 是 |  |  |  |
| bound_at | timestamp with time zone |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| storage | text |  |  | 'db'::text |  | QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 oa），开关关着也按此列兼容读 |
| object_id | bigint |  | 是 |  | blob_objects | QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空） |

### oa_attendance_covers

OA-13 考勤与审批联动（docs/OA.md 第 16 节；需求文档四（五）表 4-1、待确认第 7 条）。 · oa_attendance_covers：审批通过以后对考勤的覆盖（请假、出差），每张单每天一行。part = full 整天 / am 上午 / pm 下午； （建表：222_oa_attendance_link）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_attendance_covers_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| work_date | date |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| part | text |  |  |  |  |  |
| halves | integer |  |  | 0 |  |  |
| leave_type_id | bigint |  | 是 |  | oa_leave_types |  |
| approval_id | bigint |  | 是 |  | oa_approvals |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| tech_leave_id | bigint |  | 是 |  | technician_leaves | 技师管理/钟房休假审批同步写入的休假单编号（technician_leaves.id；与 approval_id 二选一） |

### oa_attendance_daily

OA-08 考勤结算（docs/OA.md 第 11 节；需求文档四（五））。 · oa_attendance_daily：每条排班（员工 + 业务日期 + 班次）结算成一条。下班窗口结束以后才结算； （建表：217_oa_attendance_daily）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_attendance_daily_id_seq'::regclass) |  |  |
| store_id | bigint |  |  |  | stores |  |
| staff_id | bigint |  |  |  | staff |  |
| business_date | date |  |  |  |  |  |
| shift_id | bigint |  |  |  | oa_shifts |  |
| status | text |  |  |  |  |  |
| late_minutes | integer |  |  | 0 |  |  |
| early_minutes | integer |  |  | 0 |  |  |
| missing_in | boolean |  |  | false |  |  |
| missing_out | boolean |  |  | false |  |  |
| in_punch_id | bigint |  | 是 |  | oa_punches |  |
| out_punch_id | bigint |  | 是 |  | oa_punches |  |
| outwork | boolean |  |  | false |  |  |
| outwork_counted | boolean |  |  | true |  |  |
| outwork_by | bigint |  | 是 |  | staff |  |
| outwork_at | timestamp with time zone |  | 是 |  |  |  |
| face_pending | boolean |  |  | false |  |  |
| notified | boolean |  |  | false |  |  |
| settled_at | timestamp with time zone |  |  | now() |  |  |
| cover | text |  | 是 |  |  |  |
| cover_approval_id | bigint |  | 是 |  | oa_approvals |  |

### oa_attendance_groups

OA-04 考勤组、班次、打卡点（docs/OA.md 第 7 节；需求文档四（一）、四（二））。 · oa_shifts：班次（上下班时间按「当天第几分钟」存，下班不晚于上班 = 跨天班）与打卡窗口的几个时长（默认值 OA9）； · oa_locations：打卡点（经纬度、有效半径）； （建表：213_oa_attendance_setup）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_attendance_groups_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  |  |
| gps_required | boolean |  |  | true |  |  |
| face_required | boolean |  |  | false |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### oa_face_challenges

人脸 2.0（8.3.85）：一次摄像头采集（enroll 动态录入要按提示转头、判活体；punch 刷脸打卡直接刷）与服务端判定结果；判定在事务外做，打卡、录入的事务里锁这一行、记上用在哪条打卡或哪份录入，只能用一次

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | uuid | PK |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| purpose | text |  |  | 'punch'::text |  |  |
| actions | text[] |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| expires_at | timestamp with time zone |  |  |  |  |  |
| analyzed_at | timestamp with time zone |  | 是 |  |  |  |
| face_result | text |  | 是 |  |  |  |
| face_score | real |  | 是 |  |  | 开头正脸与本人录入特征的最高余弦相似度（0–1） |
| face_liveness | text |  | 是 |  |  |  |
| detail | jsonb |  | 是 |  |  |  |
| photo_id | bigint |  | 是 |  | oa_attachments | 刷脸打卡留给人事核对的那一帧（开头正脸，存成附件；打卡时挂到打卡上）；动态录入挑出的正面、向左、向右三帧的附件编号记在 detail.photoIds，提交录入时挂到录入上，其余帧算完就丢 |
| used_at | timestamp with time zone |  | 是 |  |  |  |
| punch_id | bigint |  | 是 |  | oa_punches |  |
| enrollment_id | bigint |  | 是 |  | oa_face_enrollments |  |

### oa_face_consents

人脸 2.0（8.3.85）：员工对处理人脸信息的单独同意、不同意（改用定位 + 自拍人工核对）、撤回，只追加；version 与 text_sha256 记下当时看到的那一版文字

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_face_consents_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| kind | text |  |  |  |  |  |
| version | text |  |  |  |  |  |
| text_sha256 | text |  |  |  |  |  |
| channel | text |  |  |  |  |  |
| ip | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### oa_face_enrollments

OA-07 人脸录入与审核（docs/OA.md 第 10 节；需求文档四（四）第 3 条）。 · oa_face_enrollments：员工每提交一次一行（3 张照片挂在 oa_attachments 上，ref_type = 'oa_face'）。 （建表：216_oa_face）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_face_enrollments_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| status | text |  |  | 'pending'::text |  |  |
| submitted_at | timestamp with time zone |  |  | now() |  |  |
| reviewed_by | bigint |  | 是 |  | staff |  |
| reviewed_at | timestamp with time zone |  | 是 |  |  |  |
| review_note | text |  | 是 |  |  |  |
| v2 | boolean |  |  | false |  | 按人脸 2.0 的流程录的（有同意、录入时做了质量检查、算了特征）；旧的为 false，打卡只能记待人工核对 |
| quality | jsonb |  | 是 |  |  | 三张照片的质量（清晰度、亮度、角度、问题）与两两相似度，给人事审核时看 |
| consent_id | bigint |  | 是 |  | oa_face_consents |  |

### oa_face_features

人脸 2.0（8.3.85）：录入照片算出的人脸特征（128 维），AES-256-GCM 加密存（key_id 认密钥，密钥只在服务器 .env 的 FACE_DATA_KEY）；只在服务端比对用，任何接口都不返回

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_face_features_id_seq'::regclass) |  |  |
| enrollment_id | bigint |  |  |  | oa_face_enrollments |  |
| staff_id | bigint |  |  |  | staff |  |
| photo_no | smallint |  |  |  |  |  |
| model | text |  |  |  |  |  |
| key_id | text |  |  |  |  | 加密用的是哪把密钥（密钥的指纹，不是外键；同 oa_payroll_files.key_id） |
| iv | bytea |  |  |  |  |  |
| tag | bytea |  |  |  |  |  |
| ciphertext | bytea |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### oa_group_locations

OA-04 考勤组、班次、打卡点（docs/OA.md 第 7 节；需求文档四（一）、四（二））。 · oa_shifts：班次（上下班时间按「当天第几分钟」存，下班不晚于上班 = 跨天班）与打卡窗口的几个时长（默认值 OA9）； · oa_locations：打卡点（经纬度、有效半径）； （建表：213_oa_attendance_setup）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| group_id | bigint | PK |  |  | oa_attendance_groups |  |
| location_id | bigint | PK |  |  | oa_locations |  |

### oa_group_members

一位员工只在一个考勤组里（主键是员工） （建表：213_oa_attendance_setup）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| group_id | bigint |  |  |  | oa_attendance_groups |  |
| joined_at | timestamp with time zone |  |  | now() |  |  |

### oa_holiday_years

OA-13 考勤与审批联动（docs/OA.md 第 16 节；需求文档四（五）表 4-1、待确认第 7 条）。 · oa_attendance_covers：审批通过以后对考勤的覆盖（请假、出差），每张单每天一行。part = full 整天 / am 上午 / pm 下午； （建表：222_oa_attendance_link）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| year | integer | PK |  |  |  |  |
| version | integer |  |  | 1 |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### oa_holidays

OA-13 考勤与审批联动（docs/OA.md 第 16 节；需求文档四（五）表 4-1、待确认第 7 条）。 · oa_attendance_covers：审批通过以后对考勤的覆盖（请假、出差），每张单每天一行。part = full 整天 / am 上午 / pm 下午； （建表：222_oa_attendance_link）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| day | date | PK |  |  |  |  |
| kind | text |  |  |  |  |  |
| name | text |  |  |  |  |  |

### oa_im_conversations

OA-14 即时通讯：会话与消息（docs/OA.md 第 17 节；需求文档六（一）、九（二）第 6 条）。 · oa_im_conversations：kind = direct 单聊 / group 群聊。单聊的 direct_key = 两人编号小的在前（「3:8」），同两个人只有一个单聊； 群聊有群名与群主。 （建表：223_oa_im）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_im_conversations_id_seq'::regclass) |  |  |
| kind | text |  |  |  |  |  |
| name | text |  | 是 |  |  |  |
| direct_key | text |  | 是 |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| last_message_id | bigint |  | 是 |  | oa_im_messages |  |
| last_message_at | timestamp with time zone |  |  | now() |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| dept_key | text |  | 是 |  | org_departments |  |
| notice | text |  | 是 |  |  |  |
| notice_by | bigint |  | 是 |  | staff |  |
| notice_at | timestamp with time zone |  | 是 |  |  |  |
| dissolved_at | timestamp with time zone |  | 是 |  |  |  |

### oa_im_members

OA-14 即时通讯：会话与消息（docs/OA.md 第 17 节；需求文档六（一）、九（二）第 6 条）。 · oa_im_conversations：kind = direct 单聊 / group 群聊。单聊的 direct_key = 两人编号小的在前（「3:8」），同两个人只有一个单聊； 群聊有群名与群主。 （建表：223_oa_im）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| conversation_id | bigint | PK |  |  | oa_im_conversations |  |
| staff_id | bigint | PK |  |  | staff |  |
| role | text |  |  | 'member'::text |  |  |
| last_read_message_id | bigint |  |  | 0 |  |  |
| joined_at | timestamp with time zone |  |  | now() |  |  |
| left_at | timestamp with time zone |  | 是 |  |  |  |
| source | text |  |  | 'manual'::text |  |  |
| pinned | boolean |  |  | false |  | CH3：我把这个会话置顶（只对自己） |
| muted | boolean |  |  | false |  | CH3：我对这个会话免打扰（不算进未读总数、不发新消息提醒；被 @ 照旧提醒） |
| cleared_message_id | bigint |  |  | 0 |  | CH2：清空、删除聊天到哪一条：这条及以前的消息对我不再显示（0 = 没清过） |
| hidden_message_id | bigint |  | 是 |  |  | CH2：删除聊天时会话的最新一条；会话的最新一条超过它（来了新消息）才回到我的列表；空 = 没删 |

### oa_im_message_hides

CH4：只对自己隐藏的消息（删除一条消息只删自己看到的，别人不受影响）；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| message_id | bigint | PK |  |  | oa_im_messages |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### oa_im_messages

OA-14 即时通讯：会话与消息（docs/OA.md 第 17 节；需求文档六（一）、九（二）第 6 条）。 · oa_im_conversations：kind = direct 单聊 / group 群聊。单聊的 direct_key = 两人编号小的在前（「3:8」），同两个人只有一个单聊； 群聊有群名与群主。 （建表：223_oa_im）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_im_messages_id_seq'::regclass) |  |  |
| conversation_id | bigint |  |  |  | oa_im_conversations |  |
| sender_id | bigint |  |  |  | staff |  |
| kind | text |  |  |  |  |  |
| body | text |  |  | ''::text |  |  |
| attachment_id | bigint |  | 是 |  | oa_attachments |  |
| mentions | bigint[] |  |  | '{}'::bigint[] |  |  |
| mention_all | boolean |  |  | false |  |  |
| client_key | uuid |  | 是 |  |  |  |
| request_hash | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| revoked_at | timestamp with time zone |  | 是 |  |  |  |
| reply_to_id | bigint |  | 是 |  | oa_im_messages | CH5：引用回复的那一条（同一会话，服务端核对） |

### oa_job_titles

职位字典（8.3.64，需求文档第七章）：类别 manage 管理 / service 服务 / function 职能 / other 其他；上级职位（层级）、所属部门（部门键）； 已关联员工的不能删、只能停用。审批节点可以按职位指定审批人。与「岗位权限」（staff.position，管权限）分开

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_job_titles_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| category | text |  |  |  |  |  |
| parent_id | bigint |  | 是 |  | oa_job_titles |  |
| department | text |  | 是 |  |  |  |
| active | boolean |  |  | true |  |  |
| sort | integer |  |  | 0 |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### oa_leave_balances

OA-09 假期余额（docs/OA.md 第 12 节；需求文档四（五））。考勤月报按 oa_attendance_daily 现算，不另建表。 · oa_leave_types：假种（全公司一份）。 （建表：218_oa_leave）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| leave_type_id | bigint | PK |  |  | oa_leave_types |  |
| year | integer | PK |  |  |  |  |
| granted_halves | integer |  |  | 0 |  |  |
| used_halves | integer |  |  | 0 |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### oa_leave_entries

OA-09 假期余额（docs/OA.md 第 12 节；需求文档四（五））。考勤月报按 oa_attendance_daily 现算，不另建表。 · oa_leave_types：假种（全公司一份）。 （建表：218_oa_leave）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_leave_entries_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | oa_leave_balances, staff |  |
| leave_type_id | bigint |  |  |  | oa_leave_balances, oa_leave_types |  |
| year | integer |  |  |  | oa_leave_balances |  |
| kind | text |  |  |  |  |  |
| halves | integer |  |  |  |  |  |
| reason | text |  |  | ''::text |  |  |
| ref_type | text |  | 是 |  |  |  |
| ref_id | bigint |  | 是 |  |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### oa_leave_types

OA-09 假期余额（docs/OA.md 第 12 节；需求文档四（五））。考勤月报按 oa_attendance_daily 现算，不另建表。 · oa_leave_types：假种（全公司一份）。 （建表：218_oa_leave）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_leave_types_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| paid | boolean |  |  |  |  |  |
| proof_required | boolean |  |  | false |  |  |
| has_balance | boolean |  |  | false |  |  |
| annual_tiers | jsonb |  | 是 |  |  |  |
| active | boolean |  |  | true |  |  |
| sort | integer |  |  | 0 |  |  |
| version | integer |  |  | 1 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### oa_locations

OA-04 考勤组、班次、打卡点（docs/OA.md 第 7 节；需求文档四（一）、四（二））。 · oa_shifts：班次（上下班时间按「当天第几分钟」存，下班不晚于上班 = 跨天班）与打卡窗口的几个时长（默认值 OA9）； · oa_locations：打卡点（经纬度、有效半径）； （建表：213_oa_attendance_setup）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_locations_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  |  |
| address | text |  |  | ''::text |  |  |
| lat | numeric(9,6) |  |  |  |  | 经纬度（WGS-84，小数点后 6 位，约 0.1 米） |
| lng | numeric(9,6) |  |  |  |  |  |
| radius_m | integer |  |  | 300 |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### oa_notifications

OA-03 站内通知与附件（docs/OA.md 第 6 节）。只加新表，不改已有的表与数据。 · oa_notifications：每位员工的站内通知（哪一类、标题、内容、点开去哪一页、关联的单据）。只追加：已读只记时间； （建表：212_oa_notifications_attachments）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_notifications_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| kind | text |  |  |  |  |  |
| title | text |  |  |  |  |  |
| body | text |  |  | ''::text |  |  |
| link | text |  | 是 |  |  |  |
| ref_type | text |  | 是 |  |  |  |
| ref_id | bigint |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| refreshed_at | timestamp with time zone |  |  | now() |  |  |
| read_at | timestamp with time zone |  | 是 |  |  |  |

### oa_payroll_audit

OA-17 工资条模板与制表（docs/OA.md 第 20 节；需求文档七（一）、七（三））。 · oa_payslip_templates：工资条模板（字段：名称、类型 money 金额 / number 数字 / text 文字、哪一项是「实发」），HR 在后台维护；停用不删。 （建表：225_oa_payroll）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_payroll_audit_id_seq'::regclass) |  |  |
| staff_id | bigint |  | 是 |  | staff |  |
| action | text |  |  |  |  |  |
| batch_id | bigint |  | 是 |  | oa_payroll_batches |  |
| target_id | bigint |  | 是 |  | staff |  |
| file_id | bigint |  | 是 |  | oa_payroll_files |  |
| ip | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### oa_payroll_batches

OA-17 工资条模板与制表（docs/OA.md 第 20 节；需求文档七（一）、七（三））。 · oa_payslip_templates：工资条模板（字段：名称、类型 money 金额 / number 数字 / text 文字、哪一项是「实发」），HR 在后台维护；停用不删。 （建表：225_oa_payroll）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_payroll_batches_id_seq'::regclass) |  |  |
| month | text |  |  |  |  |  |
| title | text |  |  |  |  |  |
| template_id | bigint |  |  |  | oa_payslip_templates |  |
| fields | jsonb |  |  |  |  |  |
| status | text |  |  | 'draft'::text |  |  |
| store_ids | bigint[] |  | 是 |  |  | 门店范围：建表人能管的门店（排好序）；空 = 全部门店（总裁建的）。名单按它取，别的门店的 HR 看不到（Codex 安全审查 f6c14e7） |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| published_at | timestamp with time zone |  | 是 |  |  |  |
| published_by | bigint |  | 是 |  | staff |  |
| reminded_at | timestamp with time zone |  | 是 |  |  |  |

### oa_payroll_files

OA-17 工资条模板与制表（docs/OA.md 第 20 节；需求文档七（一）、七（三））。 · oa_payslip_templates：工资条模板（字段：名称、类型 money 金额 / number 数字 / text 文字、哪一项是「实发」），HR 在后台维护；停用不删。 （建表：225_oa_payroll）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_payroll_files_id_seq'::regclass) |  |  |
| batch_id | bigint |  |  |  | oa_payroll_batches |  |
| file_name | text |  |  |  |  |  |
| size | integer |  |  |  |  |  |
| sha256 | text |  |  |  |  |  |
| iv | bytea |  |  |  |  | AES-256-GCM：iv 12 字节、tag 16 字节；key_id = 密钥指纹（sha256 的前 16 位十六进制），换了密钥能认出来 |
| tag | bytea |  |  |  |  |  |
| ciphertext | bytea |  | 是 |  |  | QM14 S6：工资表原件 AES-256-GCM 密文字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本）；iv、tag、key_id 与密钥照旧不出库/服务器 |
| key_id | text |  |  |  |  |  |
| row_count | integer |  |  |  |  |  |
| uploaded_by | bigint |  |  |  | staff |  |
| uploaded_at | timestamp with time zone |  |  | now() |  |  |
| storage | text |  |  | 'db'::text |  | QM14 S6：密文放在哪——db 在本表 ciphertext 列；external 在库外（object_id 指向 blob_objects，安全域 payroll，按密文 SHA-256 寻址），开关关着也按此列兼容读 |
| object_id | bigint |  | 是 |  | blob_objects | QM14 S6：库外密文对象登记编号（storage = external 时必填，storage = db 时为空） |

### oa_payslip_templates

OA-17 工资条模板与制表（docs/OA.md 第 20 节；需求文档七（一）、七（三））。 · oa_payslip_templates：工资条模板（字段：名称、类型 money 金额 / number 数字 / text 文字、哪一项是「实发」），HR 在后台维护；停用不删。 （建表：225_oa_payroll）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_payslip_templates_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| fields | jsonb |  |  |  |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### oa_payslips

OA-17 工资条模板与制表（docs/OA.md 第 20 节；需求文档七（一）、七（三））。 · oa_payslip_templates：工资条模板（字段：名称、类型 money 金额 / number 数字 / text 文字、哪一项是「实发」），HR 在后台维护；停用不删。 （建表：225_oa_payroll）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_payslips_id_seq'::regclass) |  |  |
| batch_id | bigint |  |  |  | oa_payroll_batches |  |
| staff_id | bigint |  |  |  | staff |  |
| values | jsonb |  |  | '{}'::jsonb |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| signed_at | timestamp with time zone |  | 是 |  |  |  |
| viewed_at | timestamp with time zone |  | 是 |  |  |  |

### oa_punches

OA-06 打卡（docs/OA.md 第 9 节；需求文档四（四）、第十三节第 1、2 条）。 · oa_punches：打卡明细，只追加（不改不删）。 （建表：215_oa_punches）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_punches_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| staff_id | bigint |  |  |  | staff |  |
| punched_at | timestamp with time zone |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| business_date | date |  |  |  |  |  |
| shift_id | bigint |  | 是 |  | oa_shifts |  |
| late_minutes | integer |  |  | 0 |  |  |
| early_minutes | integer |  |  | 0 |  |  |
| group_id | bigint |  | 是 |  | oa_attendance_groups |  |
| lat | numeric(9,6) |  | 是 |  |  |  |
| lng | numeric(9,6) |  | 是 |  |  |  |
| accuracy_m | integer |  | 是 |  |  |  |
| location_id | bigint |  | 是 |  | oa_locations |  |
| distance_m | integer |  | 是 |  |  |  |
| location_ok | boolean |  |  |  |  |  |
| outwork | boolean |  |  | false |  |  |
| outwork_reason | text |  | 是 |  |  |  |
| shared_location | boolean |  |  | false |  |  |
| device_info | text |  |  | ''::text |  |  |
| ip | text |  |  | ''::text |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| face_result | text |  | 是 |  |  |  |
| makeup_approval_id | bigint |  | 是 |  | oa_approvals |  |
| face_score | real |  | 是 |  |  | 人脸 2.0：自拍（或活体开头正脸）与本人录入特征的最高余弦相似度（0–1）；没比对为空 |
| face_liveness | text |  | 是 |  |  | 人脸 2.0：动作活体 pass 通过 / fail 没通过 / none 没做（小程序旧版的单张自拍）；不要人脸的组为空 |
| face_detail | jsonb |  | 是 |  |  |  |

### oa_schedule_grants

员工办公 v1.1 第 2 批（docs/OA_MOBILE.md 第 3、5 节；需求文档 5.2）：排班授权。 · oa_schedule_grants：人事（hr.attendance）或部门经理把本范围的排班权限授给下属（主管 / 部长 / 指定员工）。 （建表：292_oa_schedule_grants）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_schedule_grants_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| grantor_staff_id | bigint |  |  |  | staff |  |
| grantee_staff_id | bigint |  |  |  | staff |  |
| permissions | text[] |  |  |  |  |  |
| scope_type | text |  |  |  |  |  |
| scope_group_id | bigint |  | 是 |  | oa_attendance_groups |  |
| scope_dept_key | text |  | 是 |  | org_departments |  |
| scope_staff_ids | bigint[] |  | 是 |  |  |  |
| scope_cap_depts | text[] |  | 是 |  |  |  |
| valid_from | date |  |  |  |  |  |
| valid_to | date |  |  |  |  |  |
| grantee_position | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| client_key | uuid |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| revoked_at | timestamp with time zone |  | 是 |  |  |  |
| revoked_by | bigint |  | 是 |  | staff |  |
| revoke_reason | text |  | 是 |  |  |  |

### oa_schedule_publishes

员工办公 v1.1 第 2 批（docs/OA_MOBILE.md 第 3、5 节；EO5）：排班「发布」才生效、才通知。 · oa_schedule_publishes：每次发布排班留一条记录（门店、考勤组、起止日期、涉及员工数与格子数、发布人、操作编号，只追加）。 （建表：291_oa_schedule_publish）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_schedule_publishes_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| group_id | bigint |  |  |  | oa_attendance_groups |  |
| from_date | date |  |  |  |  |  |
| to_date | date |  |  |  |  |  |
| staff_count | integer |  |  |  |  |  |
| cell_count | integer |  |  |  |  |  |
| published_by | bigint |  |  |  | staff |  |
| client_key | uuid |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### oa_schedules

OA-05 排班（docs/OA.md 第 8 节；需求文档四（三））。 · oa_schedules：某位员工某个业务日期上某个班次（业务日期 = 班次开始那天，跨天班的下班卡也记在这一天）。 同一人同一天可以有几个班次（连班），唯一键 员工 + 日期 + 班次；没排的日子按休息算（不存行）。 （建表：214_oa_schedules）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_schedules_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| staff_id | bigint |  |  |  | staff |  |
| work_date | date |  |  |  |  |  |
| shift_id | bigint |  |  |  | oa_shifts |  |
| consecutive | boolean |  |  | false |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| status | text |  |  | 'published'::text |  |  |
| pending_delete | boolean |  |  | false |  |  |
| draft_consecutive | boolean |  | 是 |  |  |  |
| published_at | timestamp with time zone |  | 是 |  |  |  |
| published_by | bigint |  | 是 |  | staff |  |
| publish_id | bigint |  | 是 |  | oa_schedule_publishes |  |

### oa_shifts

OA-04 考勤组、班次、打卡点（docs/OA.md 第 7 节；需求文档四（一）、四（二））。 · oa_shifts：班次（上下班时间按「当天第几分钟」存，下班不晚于上班 = 跨天班）与打卡窗口的几个时长（默认值 OA9）； · oa_locations：打卡点（经纬度、有效半径）； （建表：213_oa_attendance_setup）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_shifts_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| name | text |  |  |  |  |  |
| start_minute | integer |  |  |  |  |  |
| end_minute | integer |  |  |  |  |  |
| rest_start_minute | integer |  | 是 |  |  | 休息段（可不填）：两个都有或都没有 |
| rest_end_minute | integer |  | 是 |  |  |  |
| in_advance_minutes | integer |  |  | 120 |  | 打卡窗口（分钟）：上班卡可提前、迟到弹性、上班窗口在上班后再开多久、下班窗口在下班前多久开始、下班卡可延后 |
| late_grace_minutes | integer |  |  | 0 |  |  |
| in_after_minutes | integer |  |  | 60 |  |  |
| out_before_minutes | integer |  |  | 60 |  |  |
| out_delay_minutes | integer |  |  | 120 |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### oa_staff_avatars

CH1：员工自己换的头像（一人一张，图片是 OA 附件 ref_type = oa_avatar，在职员工都看得到）；恢复成姓名头像就删掉这一行（审计里有记录）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| attachment_id | bigint |  |  |  | oa_attachments |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### oa_staff_imports

OA-02 账号与批量开通（docs/OA.md 第 5 节）：后台「组织架构 → 批量开通」按表格一次建一批员工账号与员工档案。 · oa_staff_imports：一次开通一行——操作编号（同一编号只开一次）、文件名与摘要、开了哪些账号、经办人与时间。只追加； （建表：211_oa_staff_import）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_staff_imports_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  |  |
| file_name | text |  |  |  |  |  |
| file_sha256 | text |  |  |  |  |  |
| staff_ids | bigint[] |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### oa_staff_overwrite_rows

导入覆盖每个员工改前改后的字段（只追加）：回滚时把还等于「改后」的字段改回「改前」

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| overwrite_id | bigint | PK |  |  | oa_staff_overwrites |  |
| staff_id | bigint | PK |  |  | staff |  |
| row_no | integer |  |  |  |  |  |
| before | jsonb |  |  |  |  |  |
| after | jsonb |  |  |  |  |  |

### oa_staff_overwrites

员工信息导入覆盖的批次（8.3.64）：按手机号匹配已有员工、只覆盖表里非空的字段；result 记覆盖、跳过、失败的行；可整批回滚

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_staff_overwrites_id_seq'::regclass) |  |  |
| file_name | text |  |  |  |  |  |
| file_sha256 | text |  |  |  |  |  |
| row_count | integer |  |  |  |  |  |
| result | jsonb |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| rolled_back_at | timestamp with time zone |  | 是 |  |  |  |
| rolled_back_by | bigint |  | 是 |  | staff |  |
| client_key | uuid |  |  |  |  |  |

### oa_template_editors

审批模板的被指定编辑人（8.3.64）：创建人或管理员指定，只能编辑这一个模板；增删即时生效，变更记在 oa_template_versions

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| template_id | bigint | PK |  |  | oa_approval_templates |  |
| staff_id | bigint | PK |  |  | staff |  |
| granted_by | bigint |  |  |  | staff |  |
| granted_at | timestamp with time zone |  |  | now() |  |  |

### oa_template_favorites

员工自己置顶的「常用」审批单（8.3.64）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| template_id | bigint | PK |  |  | oa_approval_templates |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### oa_template_versions

审批模板的版本与操作日志（8.3.64，只追加）：每次新建、修改、发布、停用、启用、删除、改编辑人记一行，带当时的完整内容

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('oa_template_versions_id_seq'::regclass) |  |  |
| template_id | bigint |  |  |  | oa_approval_templates |  |
| version | integer |  |  |  |  |  |
| action | text |  |  |  |  |  |
| snapshot | jsonb |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| note | text |  |  | ''::text |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

## 小程序（mp_，小程序线）

### mp_banners

043 微信小程序第一期（小程序线，docs/MINIPROGRAM.md 第 12 节）： ① 小程序用的图片：门店、首页轮播、项目介绍（与采购单图片一样存在库里、随备份走，同一张图只存一份） ② 绑定记录：微信 openid ↔ 会员（只追加； （建表：043_miniprogram）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_banners_id_seq'::regclass) |  |  |
| title | text |  |  |  |  |  |
| image_id | bigint |  |  |  | mp_images |  |
| link | text |  |  | 'none'::text |  | 点了去哪：不跳转、价目表、楼层导览、门店信息 |
| starts_on | date |  | 是 |  |  | 显示的营业日（含首尾；空 = 不限） |
| ends_on | date |  | 是 |  |  |  |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| client_key | uuid |  | 是 |  |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### mp_bindings

043 微信小程序第一期（小程序线，docs/MINIPROGRAM.md 第 12 节）： ① 小程序用的图片：门店、首页轮播、项目介绍（与采购单图片一样存在库里、随备份走，同一张图只存一份） ② 绑定记录：微信 openid ↔ 会员（只追加； （建表：043_miniprogram）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_bindings_id_seq'::regclass) |  |  |
| openid | text |  | 是 |  |  | 小程序用户（网关用 wx.login 的 code 换来的 openid） |
| member_id | bigint |  |  |  | members |  |
| phone | text |  | 是 |  |  | 绑定时微信验证过的手机号（当时等于会员档案上的手机号） |
| mock | boolean |  |  | false |  | 模拟微信绑定的（只在 development 实例允许） |
| client_key | uuid |  |  |  |  | 网关带的操作编号：同一编号重提返回原来那次的结果 |
| bound_at | timestamp with time zone |  |  | now() |  |  |
| unbound_at | timestamp with time zone |  | 是 |  |  | 解绑：前台员工在会员详情里做，写原因、记经办人 |
| unbound_by | bigint |  | 是 |  | staff |  |
| unbind_reason | text |  | 是 |  |  |  |
| unbind_client_key | uuid |  | 是 |  |  |  |
| purged_at | timestamp with time zone |  | 是 |  |  | ③ 解绑满 3 年清除（MP16，docs/MP_PRIVACY.md：绑定期间保存，解绑后再保存 3 年，期满删除）： 绑定记录解绑满 3 年，去掉手机号与微信标识（openid），解绑原因换成固定的一句（原因是员工写的，可能写了手机号），记下清除时间； 同一条绑定下的线上充值单、领券记录、到期提醒的同意，去掉 openid（单子与记录照留：会员档案与储值是门店的账目，按账目的规定保存）； |

### mp_booking_ops

小程序第三期 3d：预约技师与派对房（小程序线，docs/MP_PHASE3.md 第 4 节；MP34–MP37；接主线 v0.7.28 的 bookings，迁移 053）。 ① mp_booking_ops：小程序的每一次预约、取消——操作编号、哪条绑定、哪位会员、哪张预约单。 （建表：063_mp_bookings）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_booking_ops_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  |  |
| action | text |  |  |  |  | create 小程序预约、cancel 小程序取消 |
| binding_id | bigint |  |  |  | mp_bindings |  |
| member_id | bigint |  |  |  |  |  |
| booking_id | bigint |  |  |  | bookings |  |
| request_hash | text |  |  |  |  | 这次请求的摘要（项目或房间、时段、技师、人数、备注；取消是哪一张）：同一个编号重提时核对内容一样，不一样的拒绝 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### mp_coupon_claims

小程序第二期 2c 线上领券（docs/MP_COUPONS.md；MP22、MP27）与 2d 原路退回（docs/MP_RECHARGE.md 第 9 节；MP21），小程序线。 （建表：048_mp_coupons_refunds）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_coupon_claims_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  |  |
| template_id | bigint |  |  |  | coupon_templates |  |
| member_id | bigint |  |  |  | members |  |
| binding_id | bigint |  |  |  | mp_bindings |  |
| openid | text |  | 是 |  |  |  |
| seq | integer |  |  |  |  | 这位会员这张券模板领的第几张（从 1 起） |
| issue_id | bigint |  |  |  | coupon_issues |  |
| coupon_id | bigint |  |  |  | coupons |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### mp_food_orders

小程序第三期 3c：扫码点餐（小程序线，docs/MP_PHASE3.md 第 3 节；MP32、MP33）。 ① mp_food_orders：小程序下的每一单——哪条绑定、哪位会员、挂在哪次来访（手牌）、出品单号、送到哪张桌、合计， 以及下单那一刻点了什么（名称、份数、金额、口味备注； （建表：062_mp_food）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_food_orders_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  |  |
| binding_id | bigint |  |  |  | mp_bindings |  |
| member_id | bigint |  |  |  |  |  |
| visit_id | bigint |  |  |  | visits |  |
| tag_code | text |  |  |  |  |  |
| order_no | text |  | 是 |  |  | 厨房出品单号（主线的出品单；没有进厨房的菜时为空，小程序只能点进厨房的菜，正常不会为空） |
| deliver_to | text |  |  | ''::text |  | 扫了桌码的：送到哪张桌（下单那一刻桌台的名字）；没扫的为空，服务员按手牌送 |
| total | bigint |  |  |  |  |  |
| lines | jsonb |  |  |  |  | [{ name, quantity, amount, note }] |
| created_at | timestamp with time zone |  |  | now() |  |  |

### mp_images

043 微信小程序第一期（小程序线，docs/MINIPROGRAM.md 第 12 节）： ① 小程序用的图片：门店、首页轮播、项目介绍（与采购单图片一样存在库里、随备份走，同一张图只存一份） ② 绑定记录：微信 openid ↔ 会员（只追加； （建表：043_miniprogram）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_images_id_seq'::regclass) |  |  |
| sha256 | text |  |  |  |  | 内容摘要：同一张图只存一份 |
| mime | text |  |  |  |  |  |
| data | bytea |  |  |  |  |  |
| size_bytes | integer |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### mp_invites

小程序第三期 3b：邀请好友（小程序线，docs/MP_PHASE3.md 第 2 节；MP30、MP31）。 ① mp_invites：邀请码——哪位会员（哪条绑定）发的、码、7 天内有效（MP30）、状态（待领取、已领取、已收回；过了有效期的按时间算过期）； （建表：061_mp_invites）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_invites_id_seq'::regclass) |  |  |
| code | text |  |  |  |  | 分享卡片带的邀请码（不含容易看错的 0、1、I、O） |
| client_key | uuid |  |  |  |  | 发起的操作编号：同一个编号重提返回同一个码 |
| inviter_member_id | bigint |  |  |  | members |  |
| inviter_binding_id | bigint |  |  |  | mp_bindings |  |
| label | text |  |  |  |  | 发起时好友能体验的档阶（显示用；领取时以主线那时的规则为准） |
| created_at | timestamp with time zone |  |  | now() |  |  |
| expires_at | timestamp with time zone |  |  |  |  |  |
| status | text |  |  | 'open'::text |  |  |
| claim_client_key | uuid |  | 是 |  |  | 好友领取：领取的操作编号、好友的会员、好友这个微信的绑定（这位会员已经绑了别的微信时为空）、主线的临时身份 |
| invitee_member_id | bigint |  | 是 |  | members |  |
| invitee_binding_id | bigint |  | 是 |  | mp_bindings |  |
| trial_id | bigint |  | 是 |  | member_trials |  |
| used_at | timestamp with time zone |  | 是 |  |  |  |
| revoked_at | timestamp with time zone |  | 是 |  |  |  |
| claim_openid_hash | text |  | 是 |  |  | 领取人身份摘要：SHA-256(mp_invite_claim:v1:claim_client_key:openid) 十六进制，用于无绑定领取时的跨用户防重与结果待确认恢复（不存原始 openid） |

### mp_item_intros

043 微信小程序第一期（小程序线，docs/MINIPROGRAM.md 第 12 节）： ① 小程序用的图片：门店、首页轮播、项目介绍（与采购单图片一样存在库里、随备份走，同一张图只存一份） ② 绑定记录：微信 openid ↔ 会员（只追加； （建表：043_miniprogram）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| item_id | bigint | PK |  |  | service_items |  |
| intro | text |  |  | ''::text |  |  |
| image_id | bigint |  | 是 |  | mp_images |  |
| version | integer |  |  | 1 |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### mp_op_fences

浴族 yuzu · 小程序线（docs/MINIPROGRAM.md 第 12 节）：「结果待确认」的作废登记（Codex 审查 PR #42 的两个 P1） 小程序绑定会员、后台新建首页轮播都带操作编号（client_key）。 （建表：044_miniprogram_fences）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| key | uuid | PK |  |  |  |  |
| op_type | text | PK |  |  |  |  |
| openid | text |  | 是 |  |  | 绑定：哪个微信作废的；新建轮播：哪位员工作废的 |
| staff_id | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### mp_recharge_events

046 微信小程序第二期 2a（小程序线，docs/MP_RECHARGE.md）：线上充值单 ① mp_recharge_orders：线上充值单，一单一行。单号、会员、微信、套餐、金额、预估建单后不能改； （建表：046_mp_recharge）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_recharge_events_id_seq'::regclass) |  |  |
| order_id | bigint |  | 是 |  | mp_recharge_orders | 找不到单子的到账通知（例如门店系统从备份恢复过）为空，后台单列给店主看 |
| kind | text |  |  |  |  |  |
| ok | boolean |  |  |  |  |  |
| code | text |  | 是 |  |  | 拒绝、出错、对不上的代码 |
| detail | jsonb |  |  | '{}'::jsonb |  |  |
| staff_id | bigint |  | 是 |  | staff | 店主处理时的经办人 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### mp_recharge_orders

046 微信小程序第二期 2a（小程序线，docs/MP_RECHARGE.md）：线上充值单 ① mp_recharge_orders：线上充值单，一单一行。单号、会员、微信、套餐、金额、预估建单后不能改； （建表：046_mp_recharge）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_recharge_orders_id_seq'::regclass) |  |  |
| order_no | text |  |  |  |  | 商户单号（微信支付的 out_trade_no）：MPR + 下单的营业日 + 10 位随机 |
| client_key | uuid |  |  |  |  | 小程序的操作编号：同一个编号重提返回这张单 |
| openid | text |  | 是 |  |  | 付款的微信（到账通知里的付款人要是它）与下单时的绑定记录 |
| binding_id | bigint |  |  |  | mp_bindings |  |
| member_id | bigint |  |  |  | members |  |
| plan_id | bigint |  | 是 |  | recharge_plans | 选的充值套餐与下单时的名称；自定义金额两样都空 |
| plan_name | text |  | 是 |  |  |  |
| amount | bigint |  |  |  |  | 实付（分） |
| est_bonus | bigint |  |  |  |  | 下单时的预估（以到账时为准）：赠金（分）与充完的档阶 |
| est_label | text |  |  | ''::text |  |  |
| business_date | date |  |  |  |  | 下单的营业日（每人每天的笔数按它算） |
| expires_at | timestamp with time zone |  |  |  |  | 微信支付的 time_expire（下单后 15 分钟） |
| mock | boolean |  |  | false |  | 模拟微信支付的单子（只在 development、test 实例） |
| status | text |  |  | 'pending'::text |  |  |
| prepay_id | text |  | 是 |  |  | 微信支付下单拿到的 prepay_id（拿到一次就不变；没拿到的继续支付时再下单） |
| transaction_id | text |  | 是 |  |  | 微信支付核实的付款：交易单号与付款时间 |
| paid_at | timestamp with time zone |  | 是 |  |  |  |
| recharge_id | bigint |  | 是 |  | recharges | 入账：钱包的充值单、实际入账的会员（来源会员合并了时是合并进去的那位） |
| credited_member_id | bigint |  | 是 |  | members |  |
| booked_at | timestamp with time zone |  | 是 |  |  |  |
| booked_label | text |  | 是 |  |  | 入账后的档阶（入账那一刻，给顾客看「充完是哪一档」） |
| flags | text[] |  |  | '{}'::text[] |  | 入账时标出来给店主看的（入账照常）：到账时已停用、记到合并进去的会员、关单之后才付的 |
| closed_at | timestamp with time zone |  | 是 |  |  | 关单：到期、顾客取消、微信那边关了、微信下单失败 |
| close_reason | text |  | 是 |  |  |  |
| hold_code | text |  | 是 |  |  | 已付款待处理：入账被拒（拒绝码与说明）或通知与单子对不上（MISMATCH） |
| hold_message | text |  | 是 |  |  |  |
| held_at | timestamp with time zone |  | 是 |  |  |  |
| resolution | text |  | 是 |  |  | 店主处理已付款待处理的：重新入账、按金额入账（不发套餐券）、已另行处理；写原因、记经办人 |
| resolution_note | text |  | 是 |  |  |  |
| resolved_by | bigint |  | 是 |  | staff |  |
| resolved_at | timestamp with time zone |  | 是 |  |  |  |
| resolve_client_key | uuid |  | 是 |  |  |  |
| queried_at | timestamp with time zone |  | 是 |  |  | 上次去微信查单的时刻（顾客等结果时同一张单 3 秒一次、每分钟补查时 1 分钟一次） |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### mp_recharge_recons

2b 对账：每天下前一天的微信支付交易账单，与线上充值单逐笔核对的结论（只追加：重新核对再记一条，不改旧的） （建表：046_mp_recharge）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_recharge_recons_id_seq'::regclass) |  |  |
| bill_date | date |  |  |  |  | 账单日（北京时间的自然日） |
| ok | boolean |  |  |  |  | 都对上了；没对上的写在 issues 里（标红给店主看） |
| wx_count | integer |  |  |  |  | 微信账单里这一天的成功交易：笔数、金额（分） |
| wx_amount | bigint |  |  |  |  |  |
| store_count | integer |  |  |  |  | 门店系统里这一天付款的单子（已入账、已付款待处理、已处理）：笔数、金额（分） |
| store_amount | bigint |  |  |  |  |  |
| issues | jsonb |  |  | '[]'::jsonb |  | 没对上的（种类、商户单号、交易单号、两边的金额、说明）与账单里的退款 |
| refunds | jsonb |  |  | '[]'::jsonb |  |  |
| source | text |  |  |  |  | auto 每天自动；manual 店主在后台点「重新核对」（记经办人） |
| staff_id | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### mp_refund_events

④ 原路退回单的记录（只追加） （建表：048_mp_coupons_refunds）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_refund_events_id_seq'::regclass) |  |  |
| order_id | bigint |  | 是 |  | mp_refund_orders | 找不到原路退回单的退款通知（例如商户平台上手动退的、配到了这个地址）为空 |
| kind | text |  |  |  |  |  |
| ok | boolean |  |  |  |  |  |
| code | text |  | 是 |  |  |  |
| detail | jsonb |  |  | '{}'::jsonb |  |  |
| staff_id | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### mp_refund_orders

③ 原路退回单（2d） （建表：048_mp_coupons_refunds）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_refund_orders_id_seq'::regclass) |  |  |
| line_id | bigint |  |  |  | member_refund_lines | 主线退储值单的那一行（route = mp_auto）：按行号唯一，重复取到也只建一张 |
| member_refund_id | bigint |  |  |  | member_refunds |  |
| member_id | bigint |  |  |  | members |  |
| recharge_id | bigint |  |  |  | recharges |  |
| recharge_order_id | bigint |  | 是 |  | mp_recharge_orders | 原来那笔线上充值单（按充值单找；找不到的记「没能退」给店主看） |
| out_trade_no | text |  | 是 |  |  |  |
| transaction_id | text |  |  |  |  | 原来那笔的微信支付交易单号 |
| out_refund_no | text |  |  |  |  | 商户退款单号：建单时定下；店主重试关闭了的退款时换一个新的（旧的记在记录里） |
| amount | bigint |  |  |  |  |  |
| total | bigint |  | 是 |  |  | 原订单金额（微信要求带上） |
| mock | boolean |  |  |  |  |  |
| status | text |  |  | 'new'::text |  | new 待申请、processing 微信处理中、success 已退到、abnormal 退款异常（顾客的卡注销等，要到商户平台处理）、 closed 退款关闭、failed 没能退（申请被拒、找不到原单）、handled 店主已另行处理 |
| wx_refund_id | text |  | 是 |  |  |  |
| received_account | text |  | 是 |  |  |  |
| succeeded_at | timestamp with time zone |  | 是 |  |  |  |
| fail_code | text |  | 是 |  |  |  |
| fail_message | text |  | 是 |  |  |  |
| attempts | integer |  |  | 0 |  | 申请失败（连不上、微信出错）重试的次数与下一次的时间 |
| next_try_at | timestamp with time zone |  | 是 |  |  |  |
| queried_at | timestamp with time zone |  | 是 |  |  |  |
| handled_note | text |  | 是 |  |  |  |
| handled_by | bigint |  | 是 |  | staff |  |
| handled_at | timestamp with time zone |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### mp_reminder_consents

小程序第三期 3a：到期提醒（订阅消息；小程序线，docs/MP_PHASE3.md 第 1 节；MP28、MP29）；解绑满 3 年清除（MP16，docs/MP_PRIVACY.md）。 （建表：050_mp_reminders_retention）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_reminder_consents_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  |  |
| openid | text |  | 是 |  |  |  |
| binding_id | bigint |  |  |  | mp_bindings |  |
| member_id | bigint |  |  |  | members |  |
| kind | text |  |  |  |  | coupon 券快到期、membership 会籍快到期、grace 进补充期当天、bonus 赠金快到期 |
| coupon_id | bigint |  | 是 |  | coupons | 提醒哪一张券（只有 coupon） |
| target_date | date |  |  |  |  | 到期的那一天：券的有效期到、会籍周期的最后一天（补充期也记这一天）、赠金作废的那一天 |
| template_id | text |  |  |  |  | 顾客同意的是哪个模板（微信按模板记次数） |
| due_date | date |  |  |  |  | 哪天发（营业日）：到期前几天（MP28），同意时已经过了就是当天 |
| seq | integer |  |  | 1 |  | 同一样东西的同一种提醒第几次同意（之前那条没发出、不用发了、模板换过的，再同意记下一次） |
| created_at | timestamp with time zone |  |  | now() |  |  |
| booking_id | bigint |  | 是 |  | bookings | 到期提醒加一种「预约到店」：提醒哪一张预约单（只有 booking）；到期的那一天记预约单的营业日，当天 10:00–20:00 发 |

### mp_reminder_messages

小程序第三期 3a：到期提醒（订阅消息；小程序线，docs/MP_PHASE3.md 第 1 节；MP28、MP29）；解绑满 3 年清除（MP16，docs/MP_PRIVACY.md）。 （建表：050_mp_reminders_retention）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_reminder_messages_id_seq'::regclass) |  |  |
| consent_id | bigint |  |  |  | mp_reminder_consents |  |
| status | text |  |  |  |  | queued 排队、leased 网关取走了、sent 发出、failed 没发出、unknown 结果不明、skipped 不发 |
| reason | text |  | 是 |  |  | 不发的原因、没发出的原因（顾客看不到，后台看） |
| page | text |  | 是 |  |  | 点开消息进的页面与模板的各个字段（{"thing1": {"value": "…"}}）；不发的没有 |
| data | jsonb |  | 是 |  |  |  |
| valid_until | date |  | 是 |  |  | 过了这一天（营业日）就不用发了：券的有效期到、会籍周期的最后一天、补充期的最后一天、赠金最后能用的一天 |
| lease_token | uuid |  | 是 |  |  | 网关这一次取走用的凭据与期限：过了期限没回报的记「结果不明」；同一批用同一个批次号（网关没收到回答时按批次号再要一次） |
| lease_batch | uuid |  | 是 |  |  |  |
| leased_until | timestamp with time zone |  | 是 |  |  |  |
| retry_after | timestamp with time zone |  | 是 |  |  | 要再试的：这个时间以后再给网关 |
| attempts | integer |  |  | 0 |  |  |
| errcode | integer |  | 是 |  |  | 微信回的错误码（没发出、要再试的） |
| created_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |

### mp_stores

043 微信小程序第一期（小程序线，docs/MINIPROGRAM.md 第 12 节）： ① 小程序用的图片：门店、首页轮播、项目介绍（与采购单图片一样存在库里、随备份走，同一张图只存一份） ② 绑定记录：微信 openid ↔ 会员（只追加； （建表：043_miniprogram）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_stores_id_seq'::regclass) |  |  |
| code | text |  |  |  |  |  |
| name | text |  |  |  |  |  |
| is_home | boolean |  |  | false |  | 本系统所在的门店（会员、余额、券只来自这一家，MP5） |
| hours | text |  |  | ''::text |  |  |
| address | text |  |  | ''::text |  |  |
| phone | text |  |  | ''::text |  |  |
| latitude | numeric(9,6) |  | 是 |  |  | 导航用的坐标（微信地图，GCJ-02） |
| longitude | numeric(9,6) |  | 是 |  |  |  |
| notice | text |  |  | ''::text |  |  |
| image_id | bigint |  | 是 |  | mp_images |  |
| sort_order | integer |  |  | 0 |  |  |
| visible | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| updated_by | bigint |  | 是 |  | staff |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### mp_support_messages

小程序在线客服消息明细（含文本、业务卡片与智能回答反馈）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_support_messages_id_seq'::regclass) |  | 客服消息编号 |
| session_id | bigint |  |  |  | mp_support_sessions | 所属客服会话编号 |
| client_key | uuid |  | 是 |  |  | 幂等操作编号，防止弱网重发产生重复消息 |
| sender_role | text |  |  |  |  | 发送方角色：member 顾客、bot 智能客服、staff 客服坐席、system 系统提示 |
| sender_staff_id | bigint |  | 是 |  | staff | 客服坐席员工编号（人工回复时填写） |
| sender_name | text |  |  | ''::text |  | 发送方展示名称 |
| content | text |  |  | ''::text |  | 消息正文 |
| card | jsonb |  | 是 |  |  | 内嵌业务卡片负载（账单、礼遇、核销指引、转人工建议等） |
| feedback | text |  | 是 |  |  | 顾客对智能客服回复的轻反馈：helpful 有帮助、unhelpful 没解决 |
| created_at | timestamp with time zone |  |  | now() |  | 发送时间 |

### mp_support_sessions

小程序在线客服会话（小程序线：智能初诊、排队转人工、人工接待与服务评价）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_support_sessions_id_seq'::regclass) |  | 客服会话编号 |
| openid | text |  |  |  |  | 微信用户标识（未绑定游客与已绑定会员均可发起咨询） |
| binding_id | bigint |  | 是 |  | mp_bindings | 发起或同步时的有效微信绑定记录（游客为空） |
| member_id | bigint |  | 是 |  | members | 关联的会员档案编号（游客为空） |
| mode | text |  |  | 'bot'::text |  | 会话阶段：bot 智能接待、queued 排队中、active 人工服务中、closed 已结束 |
| topic | text |  |  | 'other'::text |  | 咨询方向：bill 账单、booking 预约、perk 权益、feedback 建议、other 其他 |
| sync_profile | boolean |  |  | true |  | 转人工时是否同步会员档案摘要给客服专员 |
| assigned_staff_id | bigint |  | 是 |  | staff | 当前接待该会话的客服部专员账号 |
| queued_at | timestamp with time zone |  | 是 |  |  | 发起转人工排队的时间 |
| claimed_at | timestamp with time zone |  | 是 |  |  | 人工坐席首次接入会话的时间 |
| closed_at | timestamp with time zone |  | 是 |  |  | 会话结束时间 |
| member_unread_count | integer |  |  | 0 |  | 顾客端未读消息条数（用于「我的」页红点提醒） |
| staff_unread_count | integer |  |  | 0 |  | 坐席端未读消息条数 |
| last_message_at | timestamp with time zone |  |  | now() |  | 最近一条消息时间 |
| last_message_preview | text |  |  | ''::text |  | 最近一条消息摘要 |
| rating_score | smallint |  | 是 |  |  | 会话结束后的 1–5 星满意度评分 |
| rating_tags | jsonb |  |  | '[]'::jsonb |  | 满意度标签数组（jsonb） |
| rating_callback | boolean |  |  | false |  | 低分评价时顾客是否申请客服主管电话回访 |
| rated_at | timestamp with time zone |  | 是 |  |  | 提交满意度评价的时间 |
| created_at | timestamp with time zone |  |  | now() |  | 创建时间 |
| updated_at | timestamp with time zone |  |  | now() |  | 最后更新时间 |

### mp_support_tickets

小程序客服部留言单与低分回访工单

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mp_support_tickets_id_seq'::regclass) |  | 客服工单编号 |
| ticket_no | text |  |  |  |  | 面向顾客展示的服务工单号（如 CS-20261226-001） |
| client_key | uuid |  | 是 |  |  | 幂等操作编号，防止重复提交留言 |
| openid | text |  |  |  |  | 提交留言的微信用户标识 |
| binding_id | bigint |  | 是 |  | mp_bindings | 提交时的有效微信绑定记录（游客为空） |
| member_id | bigint |  | 是 |  | members | 关联的会员档案编号（游客为空） |
| session_id | bigint |  | 是 |  | mp_support_sessions | 关联的客服会话编号 |
| source | text |  |  |  |  | 来源：offline_message 非时段留言、callback_request 预约回电、low_rating 低分主管回访 |
| topic | text |  |  | 'other'::text |  | 咨询方向：bill 账单、booking 预约、perk 权益、feedback 建议、other 其他 |
| phone | text |  |  | ''::text |  | 顾客留下的联系电话 |
| content | text |  |  |  |  | 留言或回访内容 |
| status | text |  |  | 'open'::text |  | 处理状态：open 待处理、handling 跟进中、resolved 已回访完结 |
| handled_by | bigint |  | 是 |  | staff | 跟进处理的客服部同事账号 |
| handle_note | text |  |  | ''::text |  | 客服部处理与回访记录 |
| handled_at | timestamp with time zone |  | 是 |  |  | 完结处理时间 |
| created_at | timestamp with time zone |  |  | now() |  | 创建时间 |
| updated_at | timestamp with time zone |  |  | now() |  | 最后更新时间 |

## 员工小程序（staffmp_，员工小程序线）

### staffmp_bindings

员工小程序（docs/STAFF_MP.md）：微信 openid 与员工账号的绑定；解开只做标记不删，同一时刻一对一

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('staffmp_bindings_id_seq'::regclass) |  |  |
| staff_id | bigint |  |  |  | staff |  |
| openid | text |  |  |  |  |  |
| bound_at | timestamp with time zone |  |  | now() |  |  |
| last_login_at | timestamp with time zone |  | 是 |  |  |  |
| revoked_at | timestamp with time zone |  | 是 |  |  |  |
| revoked_by | bigint |  | 是 |  | staff |  |
| revoke_reason | text |  | 是 |  |  |  |

### staffmp_canteen_links

员工小程序（docs/STAFF_MP.md 第 5.4 节）：员工账号与柚子饭堂账号（canteen_employees）一对一对上；解开就删

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| staff_id | bigint | PK |  |  | staff |  |
| employee_id | bigint |  |  |  | canteen_employees |  |
| method | text |  |  |  |  |  |
| linked_at | timestamp with time zone |  |  | now() |  |  |
| linked_by | bigint |  |  |  | staff |  |

### staffmp_canteen_sessions

员工小程序（docs/ACCOUNT_UNIFY.md 第 4 节）：过渡期用柚子饭堂账号登录员工小程序发的饭堂身份会话（canteen_sessions 的标记，删了跟着删）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| token_hash | text | PK |  |  | canteen_sessions |  |
| employee_id | bigint |  |  |  | canteen_employees |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### staffmp_sessions

员工小程序（docs/STAFF_MP.md）：哪些会话（sessions）是员工小程序发的；会话删了跟着删，解绑、停用时按它清小程序的会话

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| token_hash | text | PK |  |  | sessions |  |
| staff_id | bigint |  |  |  | staff |  |
| binding_id | bigint |  | 是 |  | staffmp_bindings |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

## 员工食堂（canteen_）

### canteen_checkins

打卡：只追加；撤销只做标记（原因与经办人）。同一人同一天同一餐只能有一条没撤销的 （建表：090_canteen）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('canteen_checkins_id_seq'::regclass) |  |  |
| employee_id | bigint |  |  |  | canteen_employees |  |
| emp_no | text |  |  |  |  | 当时的工号、姓名、部门（快照：之后改名单不改历史） |
| employee_name | text |  |  |  |  |  |
| department_name | text |  |  | ''::text |  |  |
| meal_date | date |  |  |  |  |  |
| meal | text |  |  |  |  |  |
| method | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| scanned_at | timestamp with time zone |  |  |  |  | 扫到（或手动点下）的时间：断网补登时是手机记下的时间 |
| recorded_at | timestamp with time zone |  |  | now() |  |  |
| recorder_id | bigint |  | 是 |  | canteen_employees |  |
| recorder_name | text |  |  |  |  |  |
| client_key | uuid |  |  |  |  |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |
| voided_by_employee | bigint |  | 是 |  | canteen_employees | 撤销的人：负责人（员工端）或管理员（系统账号），二选一 |
| voided_by_staff | bigint |  | 是 |  | staff |  |
| terminal_id | bigint |  | 是 |  | canteen_terminals | 在饭堂门口终端上扫的（迁移 780）：哪台终端；与 recorder_id（负责人）二选一 |
| face_score | real |  | 是 |  |  | 刷脸核餐（迁移 840）：与这位员工录入的人脸的相似度（余弦，-1 到 1）；只有方式为 face 的有 |

### canteen_employees

员工名单：只由管理员在 yuzu 后台维护 （建表：090_canteen）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('canteen_employees_id_seq'::regclass) |  |  |
| emp_no | text |  |  |  |  | 工号：大写字母、数字与短横线，1–16 位（保存时转大写） |
| name | text |  |  |  |  |  |
| department_id | bigint |  | 是 |  | departments | 部门（普通员工可以不填；厨师、负责人必须是设置里的食堂部门，由服务端核对） |
| role | text |  |  | 'staff'::text |  |  |
| avatar | text |  |  |  |  |  |
| active | boolean |  |  | true |  |  |
| password_hash | text |  | 是 |  |  | 员工自己设的密码（开通之前为空；重新开通时清空） |
| activation_code | text |  | 是 |  |  | 开通码：打印在开通卡片上，员工用它设密码；用过、重新开通、停用时清掉 |
| activation_expires_at | timestamp with time zone |  | 是 |  |  |  |
| activation_key | uuid |  | 是 |  |  | 生成这张开通码的操作编号：同一编号重提返回同一张，不会换码 |
| activated_at | timestamp with time zone |  | 是 |  |  |  |
| code_epoch | integer |  |  | 1 |  | 码钥匙的版本：停用、重新开通时加一，旧手机上的码钥匙与登录随之失效 |
| failed_logins | integer |  |  | 0 |  |  |
| locked_until | timestamp with time zone |  | 是 |  |  |  |
| last_seen_at | timestamp with time zone |  | 是 |  |  |  |
| version | integer |  |  | 1 |  |  |
| is_synthetic | boolean |  |  | false |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| username | text |  | 是 |  |  |  |
| phone | text |  | 是 |  |  |  |
| source | text |  |  | 'admin'::text |  |  |

### canteen_face_fences

刷脸核餐的确认作废（迁移 840）：门口终端结果待确认的那笔刷脸按操作编号作废，作废后原请求不再写入；只追加

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| client_key | uuid | PK |  |  |  |  |
| terminal_id | bigint |  |  |  | canteen_terminals |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### canteen_feedback

跟柚子说：员工想让柚子做的事（心愿）和碎碎念；管理员在后台看、回一句话。内容发出后不能改、不能删 （建表：091_canteen_join）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('canteen_feedback_id_seq'::regclass) |  |  |
| employee_id | bigint |  |  |  | canteen_employees |  |
| employee_name | text |  |  |  |  | 当时的名字（快照：之后改名单不改历史） |
| kind | text |  |  |  |  |  |
| content | text |  |  |  |  |  |
| client_key | uuid |  |  |  |  | 操作编号：回复没收到时原样重发，返回同一条 |
| created_at | timestamp with time zone |  |  | now() |  |  |
| read_at | timestamp with time zone |  | 是 |  |  | 管理员看过（回信时也算看过） |
| read_by | bigint |  | 是 |  | staff |  |
| reply | text |  | 是 |  |  |  |
| replied_at | timestamp with time zone |  | 是 |  |  |  |
| replied_by | bigint |  | 是 |  | staff |  |
| read_by_employee | bigint |  | 是 |  | canteen_employees |  |
| replied_by_employee | bigint |  | 是 |  | canteen_employees |  |

### canteen_feedback_reply_ops

员工食堂：柚子信箱交给食堂负责人在手机上看、回信（店主 2026-11-10，docs/CANTEEN.md 第 18 节，K20）。 只改员工食堂自己的表： · canteen_feedback 加「哪位食堂负责人看过、回信」两列（引用 canteen_employees）。 （建表：096_canteen_mailbox_mobile）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| client_key | uuid | PK |  |  |  |  |
| feedback_id | bigint |  |  |  | canteen_feedback |  |
| employee_id | bigint |  |  |  | canteen_employees | 回信的负责人 |
| request_hash | text |  |  |  |  | 原请求摘要（那一条 + 回信的内容）：同一个编号换了内容拒绝 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### canteen_likes

点赞：谁给哪份菜单的哪道菜点了赞（主键去重；取消就删掉这一条） （建表：090_canteen）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| menu_id | bigint | PK |  |  | canteen_menus |  |
| dish_id | text | PK |  |  |  |  |
| employee_id | bigint | PK |  |  | canteen_employees |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### canteen_menus

某天某餐的菜单：厨师、负责人在手机上编辑、发布；带版本号，两个人同时改不会互相覆盖 （建表：090_canteen）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('canteen_menus_id_seq'::regclass) |  |  |
| menu_date | date |  |  |  |  |  |
| meal | text |  |  |  |  |  |
| dishes | jsonb |  |  | '[]'::jsonb |  | [{ id, name, emoji, tags }]，最多 30 道 |
| note | text |  |  | ''::text |  |  |
| published | boolean |  |  | false |  |  |
| published_at | timestamp with time zone |  | 是 |  |  |  |
| version | integer |  |  | 1 |  |  |
| last_client_key | uuid |  | 是 |  |  | 最后一次保存的操作编号：回复没收到时原样重提，返回同一个结果 |
| updated_by | bigint |  | 是 |  | canteen_employees | 最后保存的人（饭卡，canteen_employees.id）：员工小程序「厨房」里改菜单的同事；后台导入的为空（见 updated_by_staff），两者恰好有一个 |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_by_staff | bigint |  | 是 |  | staff | 最后一次由后台「导入一周菜单」写的经办人（staff.id，店主 2026-12-12）；手机上再保存时清空、记回 updated_by |

### canteen_push_prefs

员工自己关掉的餐次（柚子饭堂「我的 → 饭点提醒」）：没有这一行 = 后台开着的几顿都提醒 （建表：120_canteen_push）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| employee_id | bigint | PK |  |  | canteen_employees |  |
| muted_meals | text[] |  |  | '{}'::text[] |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### canteen_push_subscriptions

员工手机上的订阅：一台手机（一个浏览器、或桌面上的柚子饭堂）一条，推送地址唯一；同一台手机换人登录后再打开提醒，改到新的人名下。 停用以后不再发，记录留着：off 员工自己关掉、logout 退出登录、gone 推送服务说这个订阅没了（404 / 410） （建表：120_canteen_push）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('canteen_push_subscriptions_id_seq'::regclass) |  |  |
| employee_id | bigint |  |  |  | canteen_employees |  |
| endpoint | text |  |  |  |  |  |
| p256dh | text |  |  |  |  |  |
| auth | text |  |  |  |  |  |
| platform | text |  |  | 'other'::text |  |  |
| origin | text |  | 是 |  |  | 员工打开柚子饭堂的 https 地址（例如 https://staff.example.com）：发推送时告诉推送服务这是谁家的（VAPID 的联系方式） |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| last_success_at | timestamp with time zone |  | 是 |  |  |  |
| last_failure_at | timestamp with time zone |  | 是 |  |  |  |
| failures | integer |  |  | 0 |  |  |
| last_error | text |  | 是 |  |  |  |
| disabled_at | timestamp with time zone |  | 是 |  |  |  |
| disabled_reason | text |  | 是 |  |  |  |

### canteen_reminder_deliveries

每台手机的发送记录：同一次提醒同一台手机只发一次（先记一行再发；中断后接着发的跳过记过的，结果不明的也不重发） （建表：120_canteen_push）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| run_id | bigint | PK |  |  | canteen_reminder_runs |  |
| subscription_id | bigint | PK |  |  | canteen_push_subscriptions |  |
| employee_id | bigint |  |  |  | canteen_employees |  |
| status | text |  |  | 'sending'::text |  |  |
| error | text |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |

### canteen_reminder_runs

每天每顿的饭点提醒：先认领（同一天同一顿只有一行，几个进程同时跑也只有一个认领到），写租约，事务外发送，最后记结果。 进程在发送中断了的，租约过期以后、还在到点后 30 分钟之内，由下一分钟接着发没发过的手机 （建表：120_canteen_push）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('canteen_reminder_runs_id_seq'::regclass) |  |  |
| meal_date | date |  |  |  |  |  |
| meal | text |  |  |  |  |  |
| due_at | timestamp with time zone |  |  |  |  |  |
| title | text |  |  |  |  |  |
| line | text |  |  |  |  | 这一天轮到的那一句（{名字} 发的时候按人换）与 {菜单} 换成的菜 |
| menu_text | text |  |  | ''::text |  |  |
| open_page | text |  |  |  |  |  |
| status | text |  |  | 'sending'::text |  |  |
| lease_until | timestamp with time zone |  | 是 |  |  |  |
| started_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |
| sent | integer |  |  | 0 |  |  |
| failed | integer |  |  | 0 |  |  |
| skipped_checked_in | integer |  |  | 0 |  |  |

### canteen_sessions

员工端会话（只存令牌摘要；30 天，用着就顺延）。停用、重新开通时整批删掉 （建表：090_canteen）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| token_hash | text | PK |  |  |  |  |
| employee_id | bigint |  |  |  | canteen_employees |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| last_seen_at | timestamp with time zone |  |  | now() |  |  |
| expires_at | timestamp with time zone |  |  |  |  |  |
| ip | text |  | 是 |  |  |  |
| user_agent | text |  | 是 |  |  |  |

### canteen_terminals

饭堂门口的扫码终端（迁移 780）：设备钥匙登录、只能核餐；配对码、设备钥匙只存 sha256

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('canteen_terminals_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| key_hash | text |  | 是 |  |  |  |
| pair_code_hash | text |  | 是 |  |  |  |
| pair_expires_at | timestamp with time zone |  | 是 |  |  |  |
| create_key | uuid |  |  |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| paired_at | timestamp with time zone |  | 是 |  |  |  |
| last_seen_at | timestamp with time zone |  | 是 |  |  |  |
| revoked_at | timestamp with time zone |  | 是 |  |  |  |
| revoked_by | bigint |  | 是 |  | staff |  |

## 客户关系（concierge_）

### concierge_balance_evidence

8.0.12 管家部：只新增业务数据，不自动纳入旧站或原生会员，不写钱包。 （建表：135_concierge）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('concierge_balance_evidence_id_seq'::regclass) |  |  |
| balance_id | uuid |  |  |  | concierge_records |  |
| upload_id | uuid |  | 是 |  | concierge_uploads |  |
| receipt_id | uuid |  | 是 |  | concierge_records |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### concierge_members

8.0.12 管家部：只新增业务数据，不自动纳入旧站或原生会员，不写钱包。 （建表：135_concierge）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | uuid | PK |  |  |  |  |
| code | integer |  |  | identity always |  |  |
| native_member_id | bigint |  | 是 |  | members |  |
| data | jsonb |  |  |  |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| updated_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |
| updated_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### concierge_operations

8.0.12 管家部：只新增业务数据，不自动纳入旧站或原生会员，不写钱包。 （建表：135_concierge）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| actor_id | bigint | PK |  |  | staff |  |
| request_id | text | PK |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| response | jsonb |  | 是 |  |  |  |
| abandoned | boolean |  |  | false |  |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### concierge_praise

管家好评独立保存；旧消费凭证、钱包和135/136保持不动。 （建表：137_concierge_praise）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | uuid | PK |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| staff_name_snapshot | text |  |  |  |  |  |
| occurred_on | date |  |  |  |  |  |
| source | text |  |  |  |  |  |
| content | text |  |  |  |  |  |
| guest_name | text |  |  |  |  |  |
| member_id | uuid |  | 是 |  | concierge_members |  |
| status | text |  |  | 'active'::text |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  |  | ''::text |  |  |

### concierge_praise_evidence

管家好评独立保存；旧消费凭证、钱包和135/136保持不动。 （建表：137_concierge_praise）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| praise_id | uuid | PK |  |  | concierge_praise |  |
| upload_id | uuid | PK |  |  | concierge_uploads |  |
| position | smallint |  |  |  |  |  |

### concierge_records

8.0.12 管家部：只新增业务数据，不自动纳入旧站或原生会员，不写钱包。 （建表：135_concierge）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | uuid | PK |  |  |  |  |
| ordinal | bigint |  |  | identity always |  |  |
| kind | text |  |  |  |  |  |
| member_id | uuid |  | 是 |  | concierge_members |  |
| native_booking_id | bigint |  | 是 |  | bookings |  |
| native_checkout_id | bigint |  | 是 |  | checkouts |  |
| data | jsonb |  |  |  |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| updated_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |
| updated_at | timestamp with time zone |  |  | clock_timestamp() |  |  |
| native_space_id | bigint |  | 是 |  | spaces |  |
| native_table_id | bigint |  | 是 |  | dining_tables |  |
| native_room_id | bigint |  | 是 |  | rooms |  |

### concierge_revisions

8.0.12 管家部：只新增业务数据，不自动纳入旧站或原生会员，不写钱包。 （建表：135_concierge）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('concierge_revisions_id_seq'::regclass) |  |  |
| object_type | text |  |  |  |  |  |
| object_id | uuid |  |  |  |  |  |
| version | integer |  |  |  |  |  |
| snapshot | jsonb |  |  |  |  |  |
| actor_id | bigint |  |  |  | staff |  |
| reason | text |  |  | ''::text |  |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

### concierge_sync

同步版本号：管家部每次写入在模块锁里加一，页面每 3 秒只比这个数。 原来比的是全店 audit_logs 的最大编号：别的模块每记一条审计，所有开着管家部的页面都要重新取一遍整个工作区。 （建表：135_concierge）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| only_row | boolean | PK |  | true |  |  |
| revision | bigint |  |  | 0 |  |  |

### concierge_uploads

8.0.12 管家部：只新增业务数据，不自动纳入旧站或原生会员，不写钱包。 （建表：135_concierge）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | uuid | PK |  |  |  |  |
| member_id | uuid |  | 是 |  | concierge_members |  |
| image_id | bigint |  |  |  | erp_images |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | clock_timestamp() |  |  |

## 价目表（price_catalog_）

### price_catalog_changes

价目表录入 第三批 编辑与校验（docs/PRICE_CATALOG.md 第 5 节，PENDING_DECISIONS「价目表录入」PC9 起）： · 条目加版本号：页面改价、停用带着读到的版本，别人先改了就拒绝（不悄悄覆盖）； （建表：231_price_catalog_edits）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('price_catalog_changes_id_seq'::regclass) |  |  |
| set_id | bigint |  |  |  | price_catalog_sets |  |
| entry_id | bigint |  |  |  | price_catalog_entries |  |
| action | text |  |  |  |  |  |
| entry_name | text |  |  |  |  | 改后的名称（列表不用再连条目表） |
| before | jsonb |  | 是 |  |  | 改前与改后的整项（新增没有改前） |
| after | jsonb |  |  |  |  |  |
| price_changed | boolean |  |  | false |  | 价格（形态、两个价、比例、加钟 / 超时、封顶、分档价）有没有变：「只看改价」用 |
| reason | text |  |  | ''::text |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| op_key | uuid |  | 是 |  |  |  |

### price_catalog_entries

价目表录入 第一批（店主 2026-11-22《汤崎宝安全品类价目表录入系统需求说明》，docs/PRICE_CATALOG.md，PC1 起）： 把《汤崎宝安全品类价目表 1119》六张表录成一份「价目表数据集」。 （建表：230_price_catalog）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('price_catalog_entries_id_seq'::regclass) |  |  |
| set_id | bigint |  |  |  | price_catalog_sets |  |
| sheet | text |  |  |  |  | 六张表：门店价格、娱乐价格、房间价格、零点菜品价格、按摩及助浴价格（储值政策本次不录入） |
| kind | text |  |  |  |  |  |
| section | text |  |  | ''::text |  | 板块（康疗、SPA……）/ 餐段（2 楼零点、早餐、午餐、晚餐）/ 门店价格的「类型」 |
| category | text |  |  | ''::text |  | 菜品分类（中式零点、生滚粥……） |
| code | text |  |  | ''::text |  | 表格里的原始编号（按摩及助浴 1–76，编号 43 空缺） |
| name | text |  |  |  |  |  |
| price_mode | text |  |  |  |  |  |
| price_cents | bigint |  | 是 |  |  | 单位：分 |
| price2_cents | bigint |  | 是 |  |  | 单位：分 |
| rate_bp | integer |  | 是 |  |  |  |
| unit | text |  |  | ''::text |  | 计价单位（位、份、只、次、晚……） |
| duration_minutes | integer |  | 是 |  |  | 服务时长（按摩）、门票时长（12H / 24H）、基础价含的时长（娱乐、房间 2H 起开），一律分钟 |
| extra_price_cents | bigint |  | 是 |  |  | 加钟价（娱乐）/ 超时单价（房间），以及多少分钟算一次 |
| extra_minutes | integer |  | 是 |  |  |  |
| cap_cents | bigint |  | 是 |  |  | 封顶价（房间过夜封顶）；单位：分 |
| units_count | integer |  | 是 |  |  | 台位数（PS5 17 台……）/ 房型的总间数 |
| room_numbers | text[] |  |  | '{}'::text[] |  | 房号清单（S301、S302……） |
| window_start | integer |  | 是 |  |  | 供应 / 使用时段（餐票的早餐 7:30–10:00、夜间票 21:00–次日 11:00），时刻按 0–1439 分钟存，跨零点的结束小于开始 |
| window_end | integer |  | 是 |  |  |  |
| includes_meal | boolean |  | 是 |  |  | 是否含餐（门票） |
| venues | text[] |  |  | '{}'::text[] |  | 适用房型（房间 / 大堂 / 浴区，可以几种）与适用性别（助浴表「资深价」一列写的其实是性别） |
| gender | text |  | 是 |  |  |  |
| audience | text |  |  | ''::text |  |  |
| content | text |  |  | ''::text |  |  |
| highlight | text |  |  | ''::text |  |  |
| note | text |  |  | ''::text |  |  |
| variants | jsonb |  |  | '[]'::jsonb |  | 一项里还分几档、几种位价的（轰趴房按面积分档、客房大小房、餐饮包房的位价与低消、棋牌房 8H 价），结构见 src/shared/price-catalog.ts |
| orderable | boolean |  |  | true |  | 能不能下单：2 楼零点暂无售价的菜「待定价、不可下单」，补价后启用 |
| active | boolean |  |  | true |  |  |
| source_row | integer |  | 是 |  |  | 表格里第几行（报错、核对用）与排序 |
| sort_order | integer |  |  | 0 |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| version | integer |  |  | 1 |  |  |
| item_code | text |  | 是 |  |  | 项目编码（ERP 供应链优化需求 11）：同一项跨版本不变；门票、夜间票、餐票（不在价目表里管）为空 |
| print_stations | text |  |  | ''::text |  | 零点菜品表「同时出单档口」一格整理过的写法（「面点（饼）、凉菜」；「无」= 去掉；空 = 不改）：只由导入写，切换生效时写到对接的菜上（dish_print_stations）；从别的一份带过来的条目清空，不再写一遍 |
| name_en | text |  |  | ''::text |  | 零点菜品的英文名（品牌部的表一格里「中文 换行 英文」的英文那行）；只由导入写，空 = 没有英文 |
| category_en | text |  |  | ''::text |  | 零点菜品分类的英文（「中餐零点 换行 Chinese À La Carte」的英文那行）；空 = 没有英文 |
| image_id | bigint |  | 是 |  | emenu_images | 零点菜品的图（emenu_images，按内容存、只追加）：表格这一格里的图，在浏览器里压缩后逐张上传、按格子的图片编号对回；空 = 表里没有图 |
| deleted_at | timestamp with time zone |  | 是 |  |  | 删掉的时刻（菜品理顺 LS6、LS12，店主 2026-12-13）：删了的一定停用；列表、条数、导出、同步收银项目都不再有它，改价留痕照旧 |
| deleted_by | bigint |  | 是 |  | staff | 谁删的（与 deleted_at 同有同无） |
| room_area | text |  |  | ''::text |  | 房间价格新版式的「区域」（如 SPA、按摩区，最多 8 字）：切换生效时同一区域的房型归一个大类；别的表、原来版式的为空 |
| room_module | text |  |  | ''::text |  | 房间价格新版式的「CRM模块」（房态中心 / 康美养生 / 休闲娱乐，最多 12 字）：切换生效写进房型的板块；为空不改 |
| room_note | text |  |  | ''::text |  | 房间价格新版式的「房间备注」原文（「单人间：S301，S302（2间）」一行一种）：切换生效按它记每间几人间，导出照原样写回 |
| massage_room_types | text[] |  | 是 |  |  | 按摩及助浴价目表明确指定的适用房型（业态列表）。空值按板块匹配，草稿不影响现行安排 |
| room_group_id | bigint |  | 是 |  | item_room_groups | 按摩及助浴条目归属的唯一项目分类（item_room_groups.id，MC3）；section 列保留作导出与历史兼容镜像 |

### price_catalog_import_ops

价目表录入：导入草稿带操作编号（Codex 审查 PR #160 P1；docs/PRICE_CATALOG.md 第 3 节）。 导入已经提交、响应却丢了（断网、超时）时，页面原样重提：同一个编号直接返回第一次导入的那份草稿，不再删掉草稿重新导； （建表：232_price_catalog_import_ops）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| op_key | text | PK |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| set_id | bigint |  | 是 |  | price_catalog_sets | 导入出来的那份草稿；草稿被替换或放弃后为空 |
| file_sha256 | text |  |  |  |  | 文件内容的摘要：同一个编号换了文件的拒绝 |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### price_catalog_link_ops

价目表录入 第四批：对接收银项目（docs/PRICE_CATALOG.md 第 6 节，PC17、PC18）。 价目表的一项（同一张表、同一个板块 / 餐段、同一个分类里的名称，不分大小写、不管空格：priceNameKey）对上一个收银项目（service_items）。 （建表：237_price_catalog_links）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| op_key | uuid | PK |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| action | text |  |  |  |  |  |
| result | jsonb |  |  |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### price_catalog_links

价目表录入 第四批：对接收银项目（docs/PRICE_CATALOG.md 第 6 节，PC17、PC18）。 价目表的一项（同一张表、同一个板块 / 餐段、同一个分类里的名称，不分大小写、不管空格：priceNameKey）对上一个收银项目（service_items）。 （建表：237_price_catalog_links）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| store_id | bigint | PK |  | yuzu_store() | stores |  |
| entry_key | text | PK |  |  |  |  |
| item_id | bigint |  |  |  | service_items |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### price_catalog_set_ops

价目表录入：整体回滚带操作编号（Codex 审查 PR #160 P1；docs/PRICE_CATALOG.md 第 5 节）。 第一次回滚 B→A 已经提交、响应却丢了，之后别人又回滚 A→B：原样重提第一次的请求（生效的还是 B）不能再把它切回 A。 同一个编号直接返回现在的样子、什么都不改。只追加。 （建表：233_price_catalog_set_ops）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| op_key | text | PK |  |  |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| action | text |  |  |  |  |  |
| from_set_id | bigint |  | 是 |  |  | 换下来的那份与恢复生效的那份（之后被放弃的草稿不会是这两份：只有停用 / 生效的才参与回滚） |
| to_set_id | bigint |  | 是 |  |  |  |
| staff_id | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### price_catalog_sets

价目表录入 第一批（店主 2026-11-22《汤崎宝安全品类价目表录入系统需求说明》，docs/PRICE_CATALOG.md，PC1 起）： 把《汤崎宝安全品类价目表 1119》六张表录成一份「价目表数据集」。 （建表：230_price_catalog）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('price_catalog_sets_id_seq'::regclass) |  |  |
| store_id | bigint |  |  | yuzu_store() | stores |  |
| status | text |  |  |  |  |  |
| title | text |  |  |  |  |  |
| file_name | text |  | 是 |  |  | 导入的文件（手工维护的为空）：文件名与内容摘要，同一份文件导两次能认出来 |
| file_sha256 | text |  | 是 |  |  |  |
| notes | jsonb |  |  | '{}'::jsonb |  | 表里不录入、只记下来的内容（储值政策那一句等） |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| activated_by | bigint |  | 是 |  | staff |  |
| activated_at | timestamp with time zone |  | 是 |  |  |  |
| retired_at | timestamp with time zone |  | 是 |  |  |  |
| replace_dishes | boolean |  |  | false |  | 覆盖餐厅原有的菜：导入零点菜品时勾选；这份切换生效时，餐厅（不含酒水）里没对上这份零点菜品的菜一律下架，不删 |
| replace_rooms | boolean |  |  | false |  | 以新表为准导入了「房间价格」（整份或只导房间价格、方式是覆盖）：这份切换生效时，表里写到的房型大类里、表里没有的房间停用（客房、大厅类与有人用着的不停用），不删 |

## 商品库（product_）

### product_categories

商品库的类目（docs/PRODUCT_LIBRARY.md）：最多三级，全公司一套；一级的编码是 SKU 编码的前缀，内置的由程序按清单补齐

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('product_categories_id_seq'::regclass) |  |  |
| code | text |  |  |  |  | 类目编码：一级两位大写字母（AM），下一级加「-」与两位序号（AM-01、AM-01-02）；建了不改 |
| parent_id | bigint |  | 是 |  | product_categories |  |
| level | smallint |  |  |  |  |  |
| prefix | text |  |  |  |  | 所属一级类目的前缀（= 编码前两位） |
| name | text |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| sort_order | integer |  |  | 0 |  |  |
| active | boolean |  |  | true |  |  |
| builtin | boolean |  |  | false |  | 内置的类目（程序清单里的）：能改名、不能停用 |
| counter_key | text |  | 是 |  |  | 只有一级有：SKU 取号用 price_item_code_counters 的哪一行（价目表原有的五个板块沿用原来那一行） |
| last_child_no | integer |  |  | 0 |  | 下一级用到第几号（01–98 自动排，99 留给「其他」） |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| updated_by | bigint |  | 是 |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### product_sku_changes

商品库的改动记录（只追加）：建档 register、归类 file、换码 recode、价目表条目对上消费项目 link、档案删了 gone / 恢复 back、改备注 note；detail 写改前改后

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('product_sku_changes_id_seq'::regclass) |  |  |
| sku_id | bigint |  |  |  | product_skus |  |
| action | text |  |  |  |  |  |
| detail | jsonb |  |  | '{}'::jsonb |  |  |
| staff_id | bigint |  | 是 |  | staff | 经办人；程序自动做的（建档、跟着价目表换码）为空 |
| created_at | timestamp with time zone |  |  | now() |  |  |

### product_skus

商品库的商品档案（docs/PRODUCT_LIBRARY.md）：一样能卖、能记到账单上的东西一行，记它的 SKU 编码与类目；名称、价格、上下架仍在原来的档案里

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('product_skus_id_seq'::regclass) |  |  |
| source_kind | text |  |  |  |  | 档案在哪：service_item 消费项目 / ticket_type 票种 / meal_period 餐段 / price_entry 价目表条目 / recharge_plan 充值套餐 / count_card_type 次卡 / coupon_template 券 / group_package 管家套餐 / builtin 系统收费 |
| source_key | text |  |  |  |  | 来源里的编号：表的 id、餐段的英文名、价目表的项目编码、系统收费的键 |
| sku_code | text |  | 是 |  |  | SKU 编码：一级类目前缀 + 顺序号（AM0012），发出去不变、不重用；还没归类的为空（待建档） |
| code_origin | text |  | 是 |  |  | 编码是谁发的：price 价目表的项目编码（跟着价目表走）/ library 商品库取的号 |
| category_id | bigint |  | 是 |  | product_categories |  |
| category_locked | boolean |  |  | false |  | 人归过类：自动归类不再动它 |
| name | text |  |  |  |  | 名称快照（搜索与来源删掉以后还认得出是什么；每次同步跟着来源更新） |
| former_codes | text[] |  |  | '{}'::text[] |  | 换一级类目以前用过的编码：作废留档、不重用，搜得到 |
| note | text |  |  | ''::text |  |  |
| gone | boolean |  |  | false |  | 原来的档案已经删掉了：编码留着不重用 |
| version | integer |  |  | 1 |  |  |
| filed_by | bigint |  | 是 |  | staff | 最后归类的人；程序自动归的为空 |
| registered_at | timestamp with time zone |  |  | now() |  |  |
| coded_at | timestamp with time zone |  | 是 |  |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

## 员工培训（training_）

### training_blob_chunks

员工培训第一期（店主 2026-11-25，docs/TRAINING.md、PENDING_DECISIONS PC37）： · 文件夹：「培训资料」（公共）+ 现有 15 个部门各一个，后台可新建部门文件夹、改名、排序、停用（不动 org_departments）； （建表：280_training）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| sha256 | text | PK |  |  | training_blobs |  |
| seq | integer | PK |  |  |  |  |
| data | bytea |  |  |  |  |  |

### training_blobs

员工培训第一期（店主 2026-11-25，docs/TRAINING.md、PENDING_DECISIONS PC37）： · 文件夹：「培训资料」（公共）+ 现有 15 个部门各一个，后台可新建部门文件夹、改名、排序、停用（不动 org_departments）； （建表：280_training）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| sha256 | text | PK |  |  |  |  |
| size_bytes | bigint |  |  |  |  |  |
| chunk_count | integer |  |  |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| storage | text |  |  | 'db'::text |  | QM14：内容放在哪——db 照旧在 training_blob_chunks；external 在库外（object_id 指的对象），开关关着也照这一列读 |
| object_id | bigint |  | 是 |  | blob_objects | QM14：库外对象的登记（storage = external 时必填） |

### training_file_versions

员工培训第一期（店主 2026-11-25，docs/TRAINING.md、PENDING_DECISIONS PC37）： · 文件夹：「培训资料」（公共）+ 现有 15 个部门各一个，后台可新建部门文件夹、改名、排序、停用（不动 org_departments）； （建表：280_training）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('training_file_versions_id_seq'::regclass) |  |  |
| file_id | bigint |  |  |  | training_files |  |
| version_no | integer |  |  |  |  |  |
| file_name | text |  |  |  |  |  |
| mime | text |  |  |  |  |  |
| sha256 | text |  |  |  | training_blobs |  |
| size_bytes | bigint |  |  |  |  |  |
| note | text |  |  | ''::text |  |  |
| uploaded_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### training_files

员工培训第一期（店主 2026-11-25，docs/TRAINING.md、PENDING_DECISIONS PC37）： · 文件夹：「培训资料」（公共）+ 现有 15 个部门各一个，后台可新建部门文件夹、改名、排序、停用（不动 org_departments）； （建表：280_training）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('training_files_id_seq'::regclass) |  |  |
| folder_id | bigint |  |  |  | training_folders |  |
| title | text |  |  |  |  |  |
| description | text |  |  | ''::text |  |  |
| active | boolean |  |  | true |  |  |
| sort | integer |  |  | 100 |  |  |
| current_version_id | bigint |  | 是 |  | training_file_versions |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### training_folders

员工培训第一期（店主 2026-11-25，docs/TRAINING.md、PENDING_DECISIONS PC37）： · 文件夹：「培训资料」（公共）+ 现有 15 个部门各一个，后台可新建部门文件夹、改名、排序、停用（不动 org_departments）； （建表：280_training）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('training_folders_id_seq'::regclass) |  |  |
| name | text |  |  |  |  |  |
| kind | text |  |  |  |  |  |
| department_key | text |  | 是 |  | org_departments |  |
| sort | integer |  |  | 100 |  |  |
| active | boolean |  |  | true |  |  |
| version | integer |  |  | 1 |  |  |
| created_by | bigint |  | 是 |  | staff |  |
| client_key | uuid |  | 是 |  |  | 新建时页面带的操作编号：没收到结果原样重提返回原来那个文件夹，不报重名（Codex 审查 a3f5310） |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |

### training_upload_chunks

传到一半的块先放这里，完成时搬进 training_blob_chunks（同一个文件已经有了就不再搬） （建表：280_training）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| upload_id | bigint | PK |  |  | training_uploads |  |
| seq | integer | PK |  |  |  |  |
| data | bytea |  |  |  |  |  |

### training_uploads

分块上传：开始时登记要传的文件（名称、类型、大小、块数），一块块传完再「完成」：服务端按块算摘要（内网 HTTP 下浏览器没有 crypto.subtle）， 同样的内容已经有了就不再存一份，登记成文件或新版本。 操作编号：完成没收到结果时原样重提，返回第一次登记的那份（不再建一份） （建表：280_training）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('training_uploads_id_seq'::regclass) |  |  |
| client_key | uuid |  |  |  |  |  |
| size_bytes | bigint |  |  |  |  |  |
| chunk_count | integer |  |  |  |  |  |
| file_name | text |  |  |  |  |  |
| mime | text |  |  |  |  |  |
| request_hash | text |  |  |  |  |  |
| status | text |  |  | 'open'::text |  | cancelled = 管理员确认不传了（服务端作废登记，与「完成」互斥；之后同一个编号不能再传、不能再完成） |
| result_file_id | bigint |  | 是 |  | training_files |  |
| result_version_id | bigint |  | 是 |  | training_file_versions |  |
| created_by | bigint |  |  |  | staff |  |
| claim_token | uuid |  | 是 |  |  | 「完成」的认领：同一次上传只有认领到的那个请求去读块、算摘要；10 分钟没登记完（进程退出）可以重新认领（Codex 安全审查 f2dbf5a） |
| claimed_at | timestamp with time zone |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |

### training_views

员工培训第一期（店主 2026-11-25，docs/TRAINING.md、PENDING_DECISIONS PC37）： · 文件夹：「培训资料」（公共）+ 现有 15 个部门各一个，后台可新建部门文件夹、改名、排序、停用（不动 org_departments）； （建表：280_training）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| file_id | bigint | PK |  |  | training_files |  |
| staff_id | bigint | PK |  |  | staff |  |
| first_viewed_at | timestamp with time zone |  |  | now() |  |  |
| last_viewed_at | timestamp with time zone |  |  | now() |  |  |
| view_count | integer |  |  | 1 |  |  |
| last_version_id | bigint |  | 是 |  | training_file_versions |  |

## 采购商城（mall_）

### mall_request_quotes

商城需求的成交方案（8.1.51）：供应链 BP 记下的供应商、含税单价、运费、交期与报价截图；部门确认或 BP 记已在微信确认后为 selected，转采购单时带上

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mall_request_quotes_id_seq'::regclass) |  |  |
| request_id | bigint |  |  |  | purchase_requests |  |
| line_id | bigint |  |  |  | purchase_request_lines |  |
| client_key | uuid |  |  |  |  |  |
| supplier_id | bigint |  | 是 |  | suppliers |  |
| supplier_name | text |  |  |  |  |  |
| unit_price_cents | integer |  |  |  |  | 含税单价（分，每个需求单位）；部门看不到 |
| tax_rate_bp | integer |  |  |  |  |  |
| freight_cents | integer |  |  | 0 |  |  |
| lead_days | integer |  |  |  |  |  |
| valid_until | date |  | 是 |  |  |  |
| plan_note | text |  |  | ''::text |  | 给部门看的方案说明（规格、材质、样品情况等） |
| internal_note | text |  |  | ''::text |  | 只给采购看的备注（谈价过程等） |
| image_ids | bigint[] |  |  | '{}'::bigint[] |  | 报价截图、样品照片（erp_images；只给采购看） |
| recommended | boolean |  |  | false |  |  |
| status | text |  |  | 'proposed'::text |  |  |
| selected_mode | text |  | 是 |  |  | dept 部门在系统里确认；wechat BP 记已在微信上确认 |
| selected_by | bigint |  | 是 |  | staff |  |
| selected_at | timestamp with time zone |  | 是 |  |  |  |
| selected_note | text |  |  | ''::text |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |

### mall_request_sourcing

商城需求池接单（8.1.51）：哪位供应链 BP 在跟这张需求单；放回需求池时删掉这一行

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| request_id | bigint | PK |  |  | purchase_requests | 需求单（商城来源） |
| owner_id | bigint |  |  |  | staff | 接单跟进的供应链 BP |
| claimed_at | timestamp with time zone |  |  | now() |  | 接单时间 |

### mall_sku_changes

核心信息的改动（改价、改税率、起订量、运费、有效期、适用门店）：只追加；同一条 SKU 同时最多一张待审的 （建表：271_mall_skus）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mall_sku_changes_id_seq'::regclass) |  |  |
| sku_id | bigint |  |  |  | mall_skus |  |
| status | text |  |  | 'pending'::text |  |  |
| before | jsonb |  |  |  |  |  |
| after | jsonb |  |  |  |  |  |
| reason | text |  |  |  |  |  |
| requested_by | bigint |  |  |  | staff |  |
| requested_at | timestamp with time zone |  |  | now() |  |  |
| decided_by | bigint |  | 是 |  | staff |  |
| decided_at | timestamp with time zone |  | 是 |  |  |  |
| decision_note | text |  |  | ''::text |  |  |

### mall_skus

采购商城并进柚子（8.1.32，店主 2026-11-24，docs/MALL_V8132.md）：供应商 SKU——同一个物料可以挂几家供应商的报价， 部门在商城里比选、加清单、提需求单（提交仍是 270 的采购需求单）。 （建表：271_mall_skus）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('mall_skus_id_seq'::regclass) |  |  |
| material_id | bigint |  |  |  | materials |  |
| supplier_id | bigint |  |  |  | suppliers |  |
| sku_code | text |  |  |  |  |  |
| price_cents | bigint |  |  |  |  | 单位：分 |
| tax_rate_bp | integer |  |  |  |  |  |
| moq_milli | bigint |  |  |  |  |  |
| lead_days | integer |  |  |  |  |  |
| freight_cents | bigint |  |  | 0 |  | 单位：分 |
| valid_until | date |  |  |  |  |  |
| store_ids | bigint[] |  |  | '{}'::bigint[] |  | 适用门店（业态）：空数组 = 全部门店 |
| unit | text |  |  |  |  | 报价按的采购单位与换算（上架审核时照物料抄下来，Codex 审查）：物料的采购单位、换算之后改了，这条 SKU 暂停采购， 停用后重新上架审核（价格版本加一）——免得清单里「2 箱」的价格被当成「2 个」提交 |
| unit_factor_milli | bigint |  |  |  |  |  |
| price_version | integer |  |  | 1 |  |  |
| status | text |  |  | 'draft'::text |  |  |
| core_pending | boolean |  |  | false |  |  |
| note | text |  |  | ''::text |  |  |
| submitted_by | bigint |  | 是 |  | staff |  |
| submitted_at | timestamp with time zone |  | 是 |  |  |  |
| approved_by | bigint |  | 是 |  | staff |  |
| approved_at | timestamp with time zone |  | 是 |  |  |  |
| created_by | bigint |  |  |  | staff |  |
| created_at | timestamp with time zone |  |  | now() |  |  |
| updated_at | timestamp with time zone |  |  | now() |  |  |
| version | integer |  |  | 1 |  |  |

## 旧系统导入（legacy_）

### legacy_brand_requests

品牌新增寻款采购清单 （建表：028_legacy_ledger）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| import_id | bigint | PK |  |  | legacy_imports |  |
| row_no | integer | PK |  |  |  |  |
| seq | text |  |  | ''::text |  |  |
| ordered | boolean |  |  | false |  |  |
| received | boolean |  |  | false |  |  |
| returned | boolean |  |  | false |  |  |
| product | text |  |  | ''::text |  |  |
| purpose | text |  |  | ''::text |  |  |
| qty_text | text |  |  | ''::text |  |  |
| qty_milli | bigint |  | 是 |  |  |  |
| note | text |  |  | ''::text |  |  |
| details | text |  |  | ''::text |  |  |
| link_text | text |  |  | ''::text |  |  |
| link_url | text |  |  | ''::text |  |  |
| raw | jsonb |  |  |  |  |  |

### legacy_images

已下单物料的 WPS 单元格图（原图，随备份走） （建表：028_legacy_ledger）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('legacy_images_id_seq'::regclass) |  |  |
| import_id | bigint |  |  |  | legacy_imports |  |
| image_key | text |  |  |  |  |  |
| mime | text |  |  |  |  |  |
| data | bytea |  |  |  |  |  |
| size_bytes | integer |  |  |  |  |  |

### legacy_imports

8–10 月旧账只读对照（v0.7.10，飞书需求 RQ-005 收尾，见 docs/LEGACY_LEDGER.md） 四份原始 Excel（采购台账、采购物资明细表、已下单物料、品牌新增寻款采购清单）按原样导入只读表： 不进正式账，任何正式的报表、台账、平账、账目自检、check 都不读这些表。 （建表：028_legacy_ledger）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  | nextval('legacy_imports_id_seq'::regclass) |  |  |
| source | text |  |  |  |  |  |
| file_name | text |  |  |  |  |  |
| sha256 | text |  |  |  |  | 文件内容摘要：同一份文件重复导入返回原来那次 |
| file_bytes | integer |  |  |  |  |  |
| sheets | jsonb |  |  |  |  | 每张表：名称、表格里写出来的行数（含空行）、表头所在行、导入的行数 |
| file_totals | jsonb |  |  | '{}'::jsonb |  | 表里自带的合计行（付款台账的「合计」）：列名 → 分 |
| warnings | jsonb |  |  | '[]'::jsonb |  |  |
| status | text |  |  | 'active'::text |  |  |
| imported_by | bigint |  |  |  | staff |  |
| imported_at | timestamp with time zone |  |  | now() |  |  |
| voided_by | bigint |  | 是 |  | staff |  |
| voided_at | timestamp with time zone |  | 是 |  |  |  |
| void_reason | text |  | 是 |  |  |  |

### legacy_ledger_lines

采购台账第 1 张「费用报销明细表」 （建表：028_legacy_ledger）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| import_id | bigint | PK |  |  | legacy_imports |  |
| row_no | integer | PK |  |  |  |  |
| seq | text |  |  | ''::text |  |  |
| entry_date | date |  | 是 |  |  |  |
| date_text | text |  |  | ''::text |  |  |
| item | text |  |  | ''::text |  |  |
| qty_text | text |  |  | ''::text |  |  |
| amount_cents | bigint |  | 是 |  |  | 单位：分 |
| amount_formula | text |  | 是 |  |  |  |
| merchant | text |  |  | ''::text |  |  |
| purpose | text |  |  | ''::text |  |  |
| invoice | text |  |  | ''::text |  |  |
| note | text |  |  | ''::text |  |  |
| merged_into | integer |  | 是 |  |  | 金额格与上面第几行合并（金额算在那一行） |
| pre_header | boolean |  |  | false |  | 表头下面、序号 1 之前的行：单列，不计入合计 |
| raw | jsonb |  |  |  |  |  |

### legacy_material_lines

采购物资明细表（每月一张表） （建表：028_legacy_ledger）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| import_id | bigint | PK |  |  | legacy_imports |  |
| sheet | text | PK |  |  |  |  |
| row_no | integer | PK |  |  |  |  |
| seq | text |  |  | ''::text |  |  |
| buy_date | date |  | 是 |  |  |  |
| date_text | text |  |  | ''::text |  |  |
| item | text |  |  | ''::text |  |  |
| purpose | text |  |  | ''::text |  |  |
| amount_cents | bigint |  | 是 |  |  | 单位：分 |
| amount_formula | text |  | 是 |  |  |  |
| bought_text | text |  |  | ''::text |  |  |
| bought_milli | bigint |  | 是 |  |  |  |
| received_text | text |  |  | ''::text |  |  |
| received_milli | bigint |  | 是 |  |  |  |
| department | text |  |  | ''::text |  |  |
| invoice | text |  |  | ''::text |  |  |
| tax_text | text |  |  | ''::text |  |  |
| tax_rate_bp | integer |  | 是 |  |  |  |
| category | text |  |  | ''::text |  |  |
| merged_into | integer |  | 是 |  |  |  |
| raw | jsonb |  |  |  |  |  |

### legacy_ordered_lines

已下单物料 （建表：028_legacy_ledger）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| import_id | bigint | PK |  |  | legacy_imports |  |
| sheet | text | PK |  |  |  |  |
| row_no | integer | PK |  |  |  |  |
| order_date | date |  | 是 |  |  |  |
| date_text | text |  |  | ''::text |  |  |
| product | text |  |  | ''::text |  |  |
| image_id | bigint |  | 是 |  | legacy_images |  |
| image_shared | boolean |  |  | false |  |  |
| variant | text |  |  | ''::text |  |  |
| department | text |  |  | ''::text |  |  |
| orderer | text |  |  | ''::text |  |  |
| qty_text | text |  |  | ''::text |  |  |
| qty_milli | bigint |  | 是 |  |  |  |
| amount_cents | bigint |  | 是 |  |  | 单位：分 |
| amount_formula | text |  | 是 |  |  |  |
| note | text |  |  | ''::text |  |  |
| merged_into | integer |  | 是 |  |  |  |
| raw | jsonb |  |  |  |  |  |

### legacy_payment_days

采购台账第 2 张「付款台账」 （建表：028_legacy_ledger）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| import_id | bigint | PK |  |  | legacy_imports |  |
| row_no | integer | PK |  |  |  |  |
| pay_date | date |  | 是 |  |  |  |
| date_text | text |  |  | ''::text |  |  |
| advance_cents | bigint |  | 是 |  |  | 单位：分 |
| advance_formula | text |  | 是 |  |  |  |
| should_return_cents | bigint |  | 是 |  |  | 单位：分 |
| should_return_formula | text |  | 是 |  |  |  |
| returned_cents | bigint |  | 是 |  |  | 单位：分 |
| returned_formula | text |  | 是 |  |  |  |
| note | text |  |  | ''::text |  |  |
| raw | jsonb |  |  |  |  |  |

## 归档（archived_）

### archived_integration_calls

对外调用记录的归档：超过保留天数的，由归档任务从 integration_calls 挪来（只追加；建表：483_archive_tables）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  |  |  |  |
| kind | text |  |  |  |  |  |
| provider | text |  |  |  |  |  |
| action | text |  |  |  |  |  |
| mode | text |  |  |  |  |  |
| ref_type | text |  | 是 |  |  |  |
| ref_id | bigint |  | 是 |  |  |  |
| request_summary | jsonb |  |  |  |  |  |
| ok | boolean |  |  |  |  |  |
| result_summary | jsonb |  |  |  |  |  |
| error | text |  | 是 |  |  |  |
| duration_ms | integer |  |  |  |  |  |
| staff_id | bigint |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  |  |  |  |
| archived_at | timestamp with time zone |  |  | now() |  | 挪进归档的时刻 |

### archived_location_events

位置事件的归档：超过保留天数、已没有轨迹段与当前位置引用的事件，由归档任务从 location_events 挪来（只追加；建表：483_archive_tables）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  |  |  |  |
| visit_id | bigint |  | 是 |  |  | 谁：在店客人（来访）或技师 |
| technician_id | bigint |  | 是 |  |  |  |
| tag_code | text |  | 是 |  |  | 当时的手牌号（客人换牌后，旧事件里仍是当时那张） |
| kind | text |  |  |  |  | 在某处 / 离开某处、去向不明（退房、没设休息区时下钟）/ 离店（客人结账、撤销来访；技师下牌） |
| floor_id | bigint |  | 是 |  |  |  |
| zone_id | bigint |  | 是 |  |  |  |
| space_id | bigint |  | 是 |  |  |  |
| source | text |  |  |  |  | 怎么知道的：刷卡、定位上报（第二级预留）、发牌、消费、开房、换房、退房、上钟、换服务的房间、下钟、技师上牌 / 下牌、结账、撤销来访 |
| ref_type | text |  | 是 |  |  | 哪条业务单据：来访、账单明细、入住单、钟单、结账单 |
| ref_id | bigint |  | 是 |  |  |  |
| reader_id | bigint |  | 是 |  |  |  |
| at | timestamp with time zone |  |  |  |  | 发生时刻（刷卡时刻、业务时刻）与写入时刻 |
| recorded_at | timestamp with time zone |  |  |  |  |  |
| applied | boolean |  |  |  |  | 生效：比这个人最近一次位置还早的（迟到的刷卡）只记事件、不改当前位置与轨迹 |
| op_key | uuid |  | 是 |  |  | 上报的操作编号与内容摘要：同一个编号原样重发返回原结果、不重复记（业务动作推导的为空） |
| op_hash | text |  | 是 |  |  |  |
| x_mm | integer |  | 是 |  |  | 第二级精确定位预留（UWB、蓝牙信标）：底图坐标（毫米）、精度（毫米）、设备编号；第一级为空 |
| y_mm | integer |  | 是 |  |  |  |
| accuracy_mm | integer |  | 是 |  |  |  |
| device_id | text |  | 是 |  |  |  |
| staff_id | bigint |  | 是 |  |  | 经办人：业务动作的操作员、模拟刷卡的人或设备桥的账号 |
| archived_at | timestamp with time zone |  |  | now() |  | 挪进归档的时刻 |

### archived_location_tracks

位置轨迹段的归档：结束超过保留天数、不是谁的当前段的，由归档任务从 location_tracks 挪来（只追加；建表：483_archive_tables）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  |  |  |  |
| visit_id | bigint |  | 是 |  |  |  |
| technician_id | bigint |  | 是 |  |  |  |
| floor_id | bigint |  |  |  |  |  |
| zone_id | bigint |  | 是 |  |  |  |
| space_id | bigint |  | 是 |  |  |  |
| entered_at | timestamp with time zone |  |  |  |  | 进入：这一段的第一条事件 |
| first_event_id | bigint |  |  |  |  |  |
| last_at | timestamp with time zone |  |  |  |  | 这一段最近的一条事件与事件数（第二级来了事件更密，段还是按进入—离开） |
| last_event_id | bigint |  |  |  |  |  |
| event_count | integer |  |  |  |  |  |
| left_at | timestamp with time zone |  | 是 |  |  | 离开：换到别处、离开、离店的那一条事件；还在这里为空 |
| end_event_id | bigint |  | 是 |  |  |  |
| archived_at | timestamp with time zone |  |  | now() |  | 挪进归档的时刻 |

### archived_wecom_pushes

企业微信推送记录的归档：已发完或已失败、超过保留天数的，由归档任务从 wecom_pushes 挪来（只追加；建表：483_archive_tables）

| 列 | 类型 | 键 | 可空 | 默认 | 引用 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| id | bigint | PK |  |  |  |  |
| kind | text |  |  |  |  |  |
| period_key | date |  | 是 |  |  | weekly：那一周的周一（门店时区）；test 为空 |
| status | text |  |  |  |  |  |
| content | text |  |  |  |  |  |
| error | text |  | 是 |  |  |  |
| attempts | integer |  |  |  |  |  |
| claimed_until | timestamp with time zone |  | 是 |  |  |  |
| created_by | bigint |  | 是 |  |  |  |
| created_at | timestamp with time zone |  |  |  |  |  |
| finished_at | timestamp with time zone |  | 是 |  |  |  |
| archived_at | timestamp with time zone |  |  | now() |  | 挪进归档的时刻 |
