// G3 复测 · 迁移 016 升级兼容：已在用交班（迁移到 015）的库升级后，
//   · 升级时仍未交班的班次：升级前的充值、结账没有记班次，按原来的时间窗口（开班之后本人经办）补算，升级后的收款按班次记入；
//   · 升级前已交班的班次保留交班时的快照；升级后开的班次只按班次汇总。

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDateOf } from '../src/shared/business-date';
import { buildApp } from '../src/server/app';
import { hashPassword } from '../src/server/auth/password';
import { loadConfig } from '../src/server/config';
import { createSql, type Sql } from '../src/server/db';
import type { Actor } from '../src/server/lib/context';
import { migrate } from '../src/server/migrate';
import { checkout } from '../src/server/modules/frontdesk/checkout';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { recharge } from '../src/server/modules/wallet';
import { api, login, migrationsFrom, PASSWORD, schemaBefore, skipPositionPrompt, TEST_DB } from './helpers';

const config = loadConfig({ databaseUrl: TEST_DB, env: 'test', logLevel: 'silent' });
const MIGRATIONS = new URL('../src/server/migrations/', import.meta.url);
const H = 3_600_000;
const OLD_SUMMARY = { note: '升级前交班的快照' };

let sql: Sql;
let app: FastifyInstance;
let openShiftId: number;
let closedShiftId: number;
let memberId: number;

beforeAll(async () => {
  sql = createSql(TEST_DB, { max: 10 });
  await schemaBefore(sql, '016_shift_boundary.sql');
  const hash = await hashPassword(PASSWORD);
  const [owner] = await sql<{ id: number }[]>`
    INSERT INTO staff (username, display_name, role, password_hash) VALUES ('owner', '老店主', 'owner', ${hash}) RETURNING id`;
  const [clerk] = await sql<{ id: number }[]>`
    INSERT INTO staff (username, display_name, role, password_hash) VALUES ('clerk', '老店员', 'clerk', ${hash}) RETURNING id`;
  const [member] = await sql<{ id: number }[]>`
    INSERT INTO members (member_no, name, phone, created_by) VALUES ('V0001', '升级前会员', '19900001111', ${owner!.id}) RETURNING id`;
  memberId = member!.id;
  await sql`INSERT INTO hand_tags (code, zone) VALUES ('A001', 'male')`;
  const now = Date.now();
  const today = businessDateOf(new Date(now), config.timezone, 6);
  // 015 时期：店员 2 小时前开班、仍未交班；另有一个已交班的旧班次
  const [s] = await sql<{ id: number }[]>`
    INSERT INTO shifts (shift_no, staff_id, business_date, started_at, opening_cash)
    VALUES ('BC-UP-OPEN', ${clerk!.id}, ${today}, ${new Date(now - 2 * H)}, 10000) RETURNING id`;
  openShiftId = s!.id;
  const [c] = await sql<{ id: number }[]>`
    INSERT INTO shifts (shift_no, staff_id, status, business_date, started_at, opening_cash, ended_at, expected_cash, counted_cash, summary, closed_by)
    VALUES ('BC-UP-OLD', ${owner!.id}, 'closed', ${today}, ${new Date(now - 6 * H)}, 0, ${new Date(now - 5 * H)}, 0, 0, ${sql.json(OLD_SUMMARY)}, ${owner!.id})
    RETURNING id`;
  closedShiftId = c!.id;

  // 用现版本的记账流程写入升级前的单据。现版本会写充值单、结账单的班次（016 才有），写入期间临时加这两列，迁移前删掉
  await sql`ALTER TABLE recharges ADD COLUMN shift_id bigint`;
  // 现版本记账看会员的储值分没分批、赠金批次属于哪一批、消费单记折扣省了多少（1127 才有）：写入期间临时加列，迁移前删掉
  await sql`ALTER TABLE members ADD COLUMN wallet_lots_at timestamptz`;
  await sql`ALTER TABLE bonus_lots ADD COLUMN wallet_lot_id bigint`;
  await sql`ALTER TABLE consumptions ADD COLUMN discount_saved bigint`;
  // 审计记请求编号（8.1.48，490 才有）：写入期间临时加这一列，迁移前删掉
  await sql`ALTER TABLE audit_logs ADD COLUMN request_id text`;
  await sql`ALTER TABLE checkouts ADD COLUMN shift_id bigint`;
  // 收款按当班成员找班次（059 才有）：写入期间临时建空表（升级前的单据不记班次），迁移前删掉
  await sql`CREATE TABLE shift_members (shift_id bigint, staff_id bigint, left_at timestamptz)`;
  // 现版本结账按来访的「门票计到的时间」计价（017 才有）；收款前必须先开班的规则（R1.2）在升级前不存在
  await sql`ALTER TABLE visits ADD COLUMN ticket_end_at timestamptz`;
  await sql`ALTER TABLE checkout_payments ADD COLUMN approved_by bigint`;
  // 现版本读结账单时列出会员折扣的会员（042 才有）：写入期间临时加列，迁移前删掉
  await sql`ALTER TABLE checkout_payments ADD COLUMN discount_member_id bigint`;
  // 现版本读结账单时带挂账的协议单位名称（收银台排查 8.3.72；101 才有）：写入期间临时加列、建最小的表，迁移前删掉
  await sql`ALTER TABLE checkout_payments ADD COLUMN ar_account_id bigint`;
  await sql`CREATE TABLE ar_accounts (id bigint, name text)`;
  await sql`INSERT INTO settings (key, value) VALUES ('require_open_shift', 'false'::jsonb)`;
  // 现版本结账时核对补录记录（018 才有）：写入期间临时建表，迁移前删掉
  await sql.unsafe(await readFile(new URL('018_backfill.sql', MIGRATIONS), 'utf8'));
  // 现版本读会员资料带渠道来源（019 才有）
  await sql`ALTER TABLE members ADD COLUMN channel text`;
  // 现版本结账时收尾钟房的钟单（021 才有）：写入期间临时建一张最小的表，迁移前删掉
  await sql`CREATE TABLE technician_sessions (id bigint, visit_id bigint, status text)`;
  // 现版本读结账单时兼容桌台账单（023 才有）：写入期间临时加列、建最小的表，迁移前删掉
  await sql`ALTER TABLE checkout_bills ADD COLUMN table_session_id bigint, ADD COLUMN guests smallint NOT NULL DEFAULT 1`;
  await sql`CREATE TABLE table_sessions (id bigint, table_id bigint, member_id bigint, guest_label text)`;
  await sql`CREATE TABLE dining_tables (id bigint, name text)`;
  // 现版本结账时核对客人还住着的客房（024 才有）：写入期间临时建最小的表，迁移前删掉
  await sql`CREATE TABLE room_stays (id bigint, stay_no text, room_id bigint, visit_id bigint, status text)`;
  await sql`CREATE TABLE rooms (id bigint, room_no text)`;
  // 现版本普通结账直接写快照。给旧库临时补足快照表、客房行关联及项目类型；迁移前全部移除，仍由 025 补记。
  await sql`ALTER TABLE bill_lines ADD COLUMN charge_kind text`;
  await sql`CREATE TABLE room_stay_charges (line_id bigint)`;
  await sql`CREATE TABLE checkout_items (checkout_id bigint, category text, name text, quantity int, amount bigint, discount bigint)`;
  // 需要分摊时才用数据库函数，旧库没有这个函数。
  await sql.unsafe('CREATE FUNCTION yuzu_snapshot_checkout_items(p_checkout bigint, p_current boolean) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$');
  // 现版本结账时一起结束派对房等开着的使用单（036 才有）：写入期间临时建最小的表，迁移前删掉
  await sql`CREATE TABLE space_usages (id bigint, usage_no text, visit_id bigint, status text, space_id bigint)`;
  // 现版本充值时按发券规则发券、读结账单时列出退款单（037 才有）：写入期间临时建最小的表，迁移前删掉
  await sql`CREATE TABLE coupon_rules (id bigint, kind text, level smallint, plan_id bigint, template_id bigint, quantity integer, active boolean)`;
  await sql`CREATE TABLE refunds (id bigint, refund_no text, checkout_id bigint, amount bigint, reason text, status text, business_date date, created_at timestamptz, operator_id bigint)`;
  await sql`CREATE TABLE refund_payments (id bigint, refund_id bigint, method text)`;
  // 现版本充值、消费时按会员体系 v2 算档阶（040 才有，首充 / 续充最低默认 5,000 元）：写入期间临时加会员的档阶列、状态变化表，
  // 最低充值设成不限，迁移前删掉
  await sql`ALTER TABLE members ADD COLUMN grade smallint NOT NULL DEFAULT 0, ADD COLUMN tier smallint, ADD COLUMN cycle_start date, ADD COLUMN cycle_end date, ADD COLUMN grace_until date, ADD COLUMN grade_version integer NOT NULL DEFAULT 0`;
  // 现版本按「这位会员与并进来的会员」算滚动累计充值，充值减去退回的本金（v0.7.26，047 才有）：写入期间临时加列、建空表，迁移前删掉
  await sql`ALTER TABLE members ADD COLUMN merged_into_id bigint`;
  // 现版本读会员资料带卡类型、推荐人、偏好项目（8.1.15，192 才有）：写入期间临时加列，迁移前删掉
  await sql`ALTER TABLE members ADD COLUMN card_type text NOT NULL DEFAULT 'ecard', ADD COLUMN referrer_member_id bigint, ADD COLUMN preferred_items text[] NOT NULL DEFAULT '{}'`;
  await sql`ALTER TABLE ledger_entries ADD COLUMN member_refund_id bigint, ADD COLUMN member_merge_id bigint`;
  await sql`CREATE TABLE member_refund_lines (id bigint, recharge_id bigint, amount bigint)`;
  // 读充值单时带渠道（前台 / 小程序，047 才有）
  await sql`ALTER TABLE recharges ADD COLUMN channel text NOT NULL DEFAULT 'counter'`;
  await sql`CREATE TABLE member_grade_events (id bigserial PRIMARY KEY, member_id bigint, kind text, business_date date, from_grade smallint, from_tier smallint, to_grade smallint, to_tier smallint, cycle_start date, cycle_end date, grace_until date, cycle_spend bigint, rolling_recharge bigint, recharge_id bigint, consumption_id bigint, staff_id bigint, reason text, client_key uuid)`;
  await sql`INSERT INTO settings (key, value) VALUES ('membership_rules', '{"firstRechargeMinCents": 0, "topUpMinCents": 0}'::jsonb)`;
  // 现版本首笔充值时按会员权益发首充礼（041 才有，042 加了折扣类的几列，047 加了同行几位，058 加了会员挑战、停车优惠的几列）：写入期间临时建空的权益表，迁移前删掉
  // 1004 加了包房房费折扣的房间类型（discount_room_groups）
  await sql`CREATE TABLE benefits (id bigint, code text, name text, category text, start_grade smallint, start_tier smallint, period text, quantity smallint, tier_quantities jsonb, template_id bigint, events text[], festival_dates date[], discount_target text, discount_room_groups text[], companion_count smallint, companion_counts jsonb, weekdays smallint[], month_days smallint[], visit_target smallint, stackable boolean, is_parking boolean, parking_hours smallint, parking_hours_by_tier jsonb, content text, conditions text, status text, version integer, sort_order integer)`;
  // 现版本结账时记浴票延迟（045 才有）：写入期间临时加结账单的两列，迁移前删掉
  await sql`ALTER TABLE checkout_bills ADD COLUMN ticket_extension_minutes smallint NOT NULL DEFAULT 0, ADD COLUMN ticket_extension_benefit_id bigint`;
  // 现版本结账时按用料记扣料事件（128 才有那张表）：写入期间把这个开关关上，迁移前删掉
  await sql`INSERT INTO settings (key, value) VALUES ('stock_usage_rules', '{"enabled": false}'::jsonb)`;
  // 现版本结账时按畅玩券规则认价目表的畅玩卷（2026-12-10，价目表分类那一列 240 才有）：写入期间把这个开关关上，迁移前删掉
  await sql`INSERT INTO settings (key, value) VALUES ('play_pass_rules', '{"enabled": false}'::jsonb)`;
  // 现版本结账时按价目表「房间价格」补收房费（店主 2026-12-11，默认开；登记单的开房时间、房费记录 470 以后才有）：写入期间把这个开关关上，迁移前删掉
  await sql`INSERT INTO settings (key, value) VALUES ('room_center_rules', '{"roomPrice": {"enabled": false, "graceMinutes": 10}}'::jsonb)`;
  // 现版本结账时按价目表「按摩及助浴」算按摩礼遇（店主 2026-12-13，默认开；手牌明细认价目表的那一列 240 才有）：写入期间在前台规则里把这个开关关上，迁移前去掉
  await sql`UPDATE settings SET value = value || '{"massageGift": {"enabled": false, "memberEvery": 160000, "guestEvery": 180000, "bare12hCode": null, "bare24hCode": null}}'::jsonb WHERE key = 'frontdesk_rules'`;
  // 现版本按门店找手牌、来访、班次与结账单（154 才有）：写入期间临时加列（都是本店），迁移前删掉
  for (const t of ['hand_tags', 'visits', 'shifts', 'checkouts']) await sql.unsafe(`ALTER TABLE ${t} ADD COLUMN store_id bigint NOT NULL DEFAULT 1`);
  // 现版本发牌时在来访上记风控放行的授权人、时间、原因（187 才有这三列），发完读回这次顺带标成到店的预约（预约表 053 才有）：
  // 写入期间临时加列、建空表，迁移前删掉
  await sql`ALTER TABLE visits ADD COLUMN risk_approved_by bigint, ADD COLUMN risk_approved_at timestamptz, ADD COLUMN risk_reason text`;
  // 现版本发牌时记客人类别（8.2.3，550 才有）：写入期间临时加列，迁移前删掉
  await sql`ALTER TABLE visits ADD COLUMN guest_category text`;
  // 现版本结账时解开结账锁单（8.3.27，800 才有这三列）：写入期间临时加列，迁移前删掉
  await sql`ALTER TABLE visits ADD COLUMN bill_locked_at timestamptz, ADD COLUMN bill_locked_by bigint, ADD COLUMN bill_lock_reason text`;
  // 现版本结账读单项折扣（8.2.1，530 才有）：写入期间临时建最小的空表，迁移前删掉
  // 结账时不管畅玩券规则开没开都读「随门票结」的自动折扣（2026-12-11）：多建 tier、rule 两列，
  // 连带按开台记录认娱乐项目：开台表上面已经建了，再加开台时间一列，另建计费明细与空间两张最小的空表（052、032 才有），迁移前删掉
  await sql`CREATE TABLE bill_line_discounts (id bigint, line_id bigint, bill_id bigint, list_amount bigint, final_amount bigint, rate smallint, reason text, staff_id bigint, approved_by bigint, status text, created_at timestamptz, revoked_at timestamptz, tier text, rule text)`;
  // 2026-12-27 收银台优惠权限统一池排除按摩达标免房费（room_fee_charges 518 才有）并读经办人/授权人岗位（staff.position 194 才有）：写入期间临时建表/加列，迁移前删掉
  await sql`CREATE TABLE room_fee_charges (bill_line_id bigint)`;
  await sql`ALTER TABLE staff ADD COLUMN position text`;
  // 5e-3b-2（迁移 1012）：按人按小时一段一条的按这一位登记的时刻算，多建 guest_id 一列
  await sql`CREATE TABLE space_usage_charges (line_id bigint, usage_id bigint, guest_id bigint)`;
  await sql`ALTER TABLE space_usages ADD COLUMN opened_at timestamptz`;
  // 房间价格表 5e-3a（迁移 1008）：结账核对使用单时看有没有价格表快照，多建一列
  await sql`ALTER TABLE space_usages ADD COLUMN price jsonb`;
  // 5e-3b（迁移 1009）：结账先看这几位在按人按小时使用单里的那一段，另建最小的空表
  await sql`CREATE TABLE space_usage_guests (id bigint, usage_id bigint, visit_id bigint, payer boolean, joined_at timestamptz, left_at timestamptz, left_by bigint, left_kind text)`;
  // 5e-3b-2（迁移 1012）：结账先看带门票的同伴（报房号），空间多建房号一列
  await sql`CREATE TABLE spaces (id bigint, business_type text, code text)`;
  // 转单过来的「随门票结」顺着转单记录找回最初那一行（2026-12-11，WQ21；转单记录 025 才有）：写入期间临时建最小的空表，迁移前删掉
  await sql`CREATE TABLE bill_line_moves (from_visit_id bigint, from_line_id bigint, to_visit_id bigint, to_line_id bigint)`;
  // 手牌押金（8.2.1，530 才有）：结账核对押金，写入期间临时建最小的空表，迁移前删掉
  // 现版本读结账单时还列出这张单结掉的押金 / 预付是哪一类、哪张手牌先付的（前台体验 06，2026-12-15；kind 802 才有）：最小的表多带 kind、checkout_id 两列
  await sql`CREATE TABLE tag_deposits (id bigint, deposit_no text, visit_id bigint, method text, amount bigint, member_id bigint, consumption_id bigint, status text, store_id bigint, business_date date, refund_business_date date, staff_id bigint, refunded_by bigint, pay_tx_id bigint, paid_in_checkout_id bigint, payer_note text, round_off bigint NOT NULL DEFAULT 0, carried boolean NOT NULL DEFAULT false, kind text, checkout_id bigint)`;
  // 补单（8.2.3，550 才有）：读明细时标出补单的出单员，写入期间临时建最小的空表，迁移前删掉
  await sql`CREATE TABLE bill_supplements (op_key uuid, visit_id bigint, issuer_id bigint, actual_at timestamptz, created_by bigint)`;
  // 锁牌外出（8.2.7，590 才有）：挂账核对牌锁没锁、结账时解锁，写入期间临时建最小的空表，迁移前删掉
  // 餐厅入口登记（8.2.8，600 才有）：前台自检核对餐费明细不进厨房，写入期间临时建最小的空表，迁移前删掉
  // 结账时按实际定票种（1206-07）还要读这位客人吃了哪几餐：多建 period、kind、created_at 三列（都是空表）
  await sql`CREATE TABLE meal_entries (id bigint, line_id bigint, visit_id bigint, period text, kind text, created_at timestamptz)`;
  // 票种含几餐（8.2.8，600 才有）：现版本读票种时带上，写入期间临时加列，迁移前删掉
  await sql`ALTER TABLE ticket_types ADD COLUMN meals_12h smallint NOT NULL DEFAULT 0, ADD COLUMN meals_24h smallint NOT NULL DEFAULT 0`;
  // 票种含哪几餐、每餐价、时段票（1205-00，852 才有）：现版本读票种时带上，写入期间临时加列（都是空 = 以前的做法），迁移前删掉
  await sql`ALTER TABLE ticket_types ADD COLUMN meal_periods text[] NOT NULL DEFAULT '{}', ADD COLUMN meal_prices jsonb NOT NULL DEFAULT '{}', ADD COLUMN window_start smallint, ADD COLUMN window_end smallint`;
  // 结账时按实际定票种（1206-07，867 才有）：现版本读票种带「参与按实际定票种」、结账单记定票明细，写入期间临时加列（都不参与），迁移前删掉
  await sql`ALTER TABLE ticket_types ADD COLUMN auto_pick boolean NOT NULL DEFAULT false`;
  await sql`ALTER TABLE checkout_bills ADD COLUMN ticket_detail jsonb`;
  // 票种的时长（店主 2026-12-07 拆成 12 / 24 小时两种票，869 才有）：现版本读票种带上，写入期间临时加列（都是空 = 两档），迁移前删掉
  await sql`ALTER TABLE ticket_types ADD COLUMN hours smallint`;
  // 结账多扫、自动原路退回（收银台改版 CX52，148 才有扫码收款的两张表）：现版本读结账单时列出多扫退回的，写入期间临时建最小的空表，迁移前删掉；
  // 结账前核对有没有没处理的收款（防并发 BK4）也读这张表，带上要读的列（空表 = 没有）
  await sql`CREATE TABLE pay_transactions (id bigint, provider text, consumed_kind text, consumed_id bigint, purpose text, status text, amount_cents bigint, refund_cents bigint, staff_id bigint, visit_ids bigint[], table_session_ids bigint[])`;
  await sql`CREATE TABLE pay_refunds (id bigint, tx_id bigint, amount_cents bigint, status text, refund_id bigint)`;
  // 代付存到服务端（收银台改版 CX49，941 才有）：结账核对代付的两张一起离场，写入期间临时加列（都没有代付），迁移前删掉；
  // 押金表上面临时建的那张也带上买单不离场结账时要读的列（CX12、CX13：935 的 pay_tx_id、paid_in_checkout_id，与付款人备注 payer_note，都空）
  // 与结账算团员已抹的零头要读的 round_off（CX95，682 才有，都是 0）、照原方式转记的标记 carried（CX100，1137 才有，都是 false）
  await sql`ALTER TABLE visits ADD COLUMN pay_by_visit_id bigint`;
  // 代付离场（店主 2026-12-16）：结账核对代付时看被代付的是不是已先离场（团员离场的列，8.3.39 才有）：写入期间临时加列（都没离场），迁移前删掉
  await sql`ALTER TABLE visits ADD COLUMN team_left_at timestamptz`;
  // 团队预订来的客人只补不退（同行组的团队预订，8.3.43 才有这一列）：写入期间临时加列（都不是），迁移前删掉
  await sql`ALTER TABLE visit_groups ADD COLUMN group_booking_id bigint`;
  // 现版本结账时取用整单打折、减免（8.3.30，806 才有）：写入期间临时建最小的空表，迁移前删掉
  await sql`CREATE TABLE visit_bill_adjustments (id bigint, visit_id bigint, visit_ids bigint[], kind text, rate_bp integer, base_cents integer, amount_cents integer, reason text, status text, operator_id bigint, approved_by bigint, grant_id uuid, checkout_id bigint, created_at timestamptz)`;
  // 现版本结账按门票降了几档计价（8.3.31，808 才有）：写入期间临时加列（都不降），迁移前删掉
  await sql`ALTER TABLE visits ADD COLUMN ticket_segments_delta smallint NOT NULL DEFAULT 0`;
  // 现版本结账读门票打折、赠送、改价（8.3.32，808 / 810 才有）：写入期间临时建最小的空表，迁移前删掉
  await sql`CREATE TABLE visit_ticket_adjustments (id bigint, visit_id bigint, kind text, discount_mode text, rate_bp integer, list_amount_cents bigint, discount_amount_cents bigint, reason text, tier text, floor_pct smallint, status text, operator_id bigint, approved_by bigint, grant_id uuid, client_key uuid, created_at timestamptz)`;
  // 现版本结账核对收款前登记的团购券（8.3.34，814 才有；CX100 起读团员离场时抵了多少 leave_cents，1137 才有）：写入期间临时建最小的空表，迁移前删掉
  await sql`CREATE TABLE visit_group_buys (id bigint, store_id bigint, visit_id bigint, platform text, code text, deal_name text, face_cents bigint, cover_ticket boolean, line_ids bigint[], verification_id bigint, status text, checkout_id bigint, group_buy_coupon_id bigint, client_key uuid, business_date date, created_by bigint, created_at timestamptz, leave_cents bigint)`;
  await sql`CREATE TABLE visit_tag_locks (id bigint, visit_id bigint, lock_until timestamptz, released_at timestamptz, released_by bigint, release_kind text, tag_deposit_id bigint)`;
  await sql`CREATE TABLE bookings (id bigint, booking_no text, status text, arrival_visit_id bigint, arrived_at timestamptz)`;
  // 现版本结账收齐了钱时看这几张手牌有没有没处理完的未结离店（店主 2026-12-27 GP5；异常表 187 才有）：写入期间临时建最小的空表（没有登记过），迁移前删掉
  await sql`CREATE TABLE visit_incidents (id bigint, visit_id bigint, kind text, note text, amount_cents bigint, created_by bigint, created_at timestamptz)`;
  // 现版本结账时一起结束这几位客人在房态中心的登记单（190 才有）：写入期间临时建空表，迁移前删掉
  await sql`CREATE TABLE room_registrations (id bigint, space_id bigint, visit_id bigint, status text)`;
  // 现版本读房态规则时从种类是虫洞的房型带上虫洞位的业态（第 2 批 2d；房型表 190 才有，种类虫洞 690 才有）：写入期间临时建最小的空表，迁移前删掉
  await sql`CREATE TABLE room_categories (store_id bigint, source text, business_types text[], active boolean, deleted_at timestamptz)`;
  // 现版本发牌时核对手牌柜是不是暂停使用 / 维修中（260 才有这两列）：写入期间临时加列（都是正常），迁移前删掉
  await sql`ALTER TABLE hand_tags ADD COLUMN service_status text NOT NULL DEFAULT 'normal', ADD COLUMN service_note text`;
  // 现版本客人离店时给用过的柜标「待打扫」（没接泰格桥也标，试营业前排查 2026-12-31；柜锁状态表 1167、手牌的删除时间 260 才有）：
  // 写入期间临时加列、建最小的空表，迁移前删掉
  await sql`ALTER TABLE hand_tags ADD COLUMN deleted_at timestamptz`;
  await sql`CREATE TABLE locker_sync_states (tag_id bigint PRIMARY KEY, store_id bigint, tag_code text, desired_mode text, desired_seq bigint, desired_source text, desired_reason text, desired_at timestamptz, applied_mode text, sync_status text, last_error text, retry_count integer, next_retry_at timestamptz, updated_at timestamptz)`;
  const deps = { sql, config };
  const as = (id: number, username: string): Actor => ({ id, username, displayName: username, role: username === 'owner' ? 'owner' : 'clerk', duties: [], mustChangePassword: false });
  const cash = (amount: number) => ({ idempotencyKey: randomUUID(), memberId, planId: null, paidAmount: amount, bonusAmount: 0, paymentMethod: 'cash' as const, paymentConfirmed: true as const });
  // 开班之后店员的现金充值 300（计入）；开班之前店员的充值 50、店主的充值 70（都不计入）
  await recharge(deps, cash(30000), { actor: as(clerk!.id, 'clerk') });
  await recharge(deps, cash(5000), { actor: as(clerk!.id, 'clerk'), at: new Date(now - 3 * H) });
  await recharge(deps, cash(7000), { actor: as(owner!.id, 'owner') });
  // 开班之后店员的现金结账 499（计入）
  const v = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode: 'A001', zone: 'male' }] }, { actor: as(clerk!.id, 'clerk'), at: new Date(now - H) });
  await checkout(deps, { clientKey: randomUUID(), visitIds: [v.visits[0]!.id], expectedTotal: 49900, payments: [{ method: 'cash', amount: 49900 }] }, { actor: as(clerk!.id, 'clerk') });
  await sql`ALTER TABLE recharges DROP COLUMN shift_id`;
  await sql`ALTER TABLE members DROP COLUMN wallet_lots_at`;
  await sql`ALTER TABLE bonus_lots DROP COLUMN wallet_lot_id`;
  await sql`ALTER TABLE consumptions DROP COLUMN discount_saved`;
  await sql`ALTER TABLE audit_logs DROP COLUMN request_id`;
  await sql`ALTER TABLE checkouts DROP COLUMN shift_id`;
  await sql`DROP TABLE shift_members`;
  await sql`ALTER TABLE visits DROP COLUMN ticket_end_at`;
  await sql`ALTER TABLE checkout_payments DROP COLUMN approved_by`;
  await sql`ALTER TABLE checkout_payments DROP COLUMN discount_member_id`;
  await sql`ALTER TABLE checkout_payments DROP COLUMN ar_account_id`;
  await sql`DROP TABLE ar_accounts`;
  await sql`DELETE FROM settings WHERE key = 'require_open_shift'`;
  await sql`DROP TABLE backfill_entries`;
  await sql`ALTER TABLE members DROP COLUMN channel`;
  await sql`DROP TABLE technician_sessions`;
  await sql`ALTER TABLE checkout_bills DROP COLUMN table_session_id, DROP COLUMN guests`;
  await sql`DROP TABLE table_sessions`;
  await sql`DROP TABLE dining_tables`;
  await sql`DROP TABLE room_stays`;
  await sql`DROP TABLE rooms`;
  await sql`DROP FUNCTION yuzu_snapshot_checkout_items(bigint, boolean)`;
  await sql`DROP TABLE checkout_items, room_stay_charges`;
  await sql`ALTER TABLE bill_lines DROP COLUMN charge_kind`;
  await sql`DROP TABLE space_usage_guests`;
  await sql`DROP TABLE space_usages`;
  await sql`DROP TABLE room_registrations`;
  await sql`DROP TABLE room_categories`;
  await sql`DROP TABLE coupon_rules`;
  await sql`DROP TABLE refunds`;
  await sql`DROP TABLE refund_payments`;
  await sql`ALTER TABLE members DROP COLUMN grade, DROP COLUMN tier, DROP COLUMN cycle_start, DROP COLUMN cycle_end, DROP COLUMN grace_until, DROP COLUMN grade_version`;
  await sql`DROP TABLE member_grade_events`;
  await sql`DELETE FROM settings WHERE key = 'membership_rules'`;
  await sql`DROP TABLE benefits`;
  await sql`DROP TABLE member_refund_lines`;
  await sql`ALTER TABLE members DROP COLUMN merged_into_id`;
  await sql`ALTER TABLE members DROP COLUMN card_type, DROP COLUMN referrer_member_id, DROP COLUMN preferred_items`;
  await sql`ALTER TABLE ledger_entries DROP COLUMN member_refund_id, DROP COLUMN member_merge_id`;
  await sql`ALTER TABLE recharges DROP COLUMN channel`;
  await sql`ALTER TABLE checkout_bills DROP COLUMN ticket_extension_minutes, DROP COLUMN ticket_extension_benefit_id`;
  await sql`DELETE FROM settings WHERE key = 'stock_usage_rules'`;
  await sql`DELETE FROM settings WHERE key = 'play_pass_rules'`;
  await sql`DELETE FROM settings WHERE key = 'room_center_rules'`;
  await sql`UPDATE settings SET value = value - 'massageGift' WHERE key = 'frontdesk_rules'`;
  for (const t of ['hand_tags', 'visits', 'shifts', 'checkouts']) await sql.unsafe(`ALTER TABLE ${t} DROP COLUMN store_id`);
  await sql`ALTER TABLE visits DROP COLUMN risk_approved_by, DROP COLUMN risk_approved_at, DROP COLUMN risk_reason`;
  await sql`ALTER TABLE visits DROP COLUMN guest_category`;
  await sql`ALTER TABLE visits DROP COLUMN bill_locked_at, DROP COLUMN bill_locked_by, DROP COLUMN bill_lock_reason`;
  await sql`DROP TABLE bill_line_discounts`;
  await sql`DROP TABLE room_fee_charges`;
  await sql`ALTER TABLE staff DROP COLUMN position`;
  await sql`DROP TABLE space_usage_charges, spaces, bill_line_moves`;
  await sql`DROP TABLE visit_tag_locks`;
  await sql`DROP TABLE visit_bill_adjustments`;
  await sql`ALTER TABLE visits DROP COLUMN ticket_segments_delta`;
  await sql`DROP TABLE visit_ticket_adjustments`;
  await sql`DROP TABLE visit_group_buys`;
  await sql`DROP TABLE meal_entries`;
  await sql`ALTER TABLE ticket_types DROP COLUMN meals_12h, DROP COLUMN meals_24h`;
  await sql`ALTER TABLE ticket_types DROP COLUMN meal_periods, DROP COLUMN meal_prices, DROP COLUMN window_start, DROP COLUMN window_end`;
  await sql`ALTER TABLE ticket_types DROP COLUMN auto_pick, DROP COLUMN hours`;
  await sql`ALTER TABLE checkout_bills DROP COLUMN ticket_detail`;
  await sql`ALTER TABLE visit_groups DROP COLUMN group_booking_id`;
  await sql`DROP TABLE tag_deposits`;
  await sql`DROP TABLE bill_supplements`;
  await sql`ALTER TABLE hand_tags DROP COLUMN service_status, DROP COLUMN service_note, DROP COLUMN deleted_at`;
  await sql`DROP TABLE locker_sync_states`;
  await sql`DROP TABLE bookings`;
  await sql`DROP TABLE visit_incidents`;
  await sql`DROP TABLE pay_refunds`;
  await sql`DROP TABLE pay_transactions`;
  await sql`ALTER TABLE visits DROP COLUMN pay_by_visit_id`;
  await sql`ALTER TABLE visits DROP COLUMN team_left_at`;

  expect(await migrate(sql)).toEqual(migrationsFrom('016_shift_boundary.sql'));

  await skipPositionPrompt(sql);
  // 升级后的收款这里按小额核对班次；会员体系 v2 的首充 / 续充最低（默认 5,000 元）设成不限
  await sql`INSERT INTO settings (key, value) VALUES ('membership_rules', '{"firstRechargeMinCents": 0, "topUpMinCents": 0}'::jsonb)`;
  // 交班盲点（CX72，迁移 930）默认开：这里核对的是升级前后的交班快照，与 setup 一样关上（交班盲点默认开由 tests/cashier-cx72-75.test.ts、手工登记的拦截由 tests/cashier-cx73-74.test.ts 验证）
  await sql`UPDATE settings SET value = value || '{"shiftBlind": false, "manualScanPayBlock": false}'::jsonb WHERE key = 'frontdesk_rules'`;
  app = await buildApp(sql, config);
}, 60_000);

afterAll(async () => {
  await app?.close();
  await sql?.end({ timeout: 5 });
});

describe('迁移 016 升级', () => {
  it('升级前的班次标为按时间窗口补算；升级前的单据没有记班次', async () => {
    const rows = await sql<{ shiftNo: string; legacyWindow: boolean }[]>`SELECT shift_no, legacy_window FROM shifts ORDER BY id`;
    expect(rows).toEqual([
      { shiftNo: 'BC-UP-OPEN', legacyWindow: true },
      { shiftNo: 'BC-UP-OLD', legacyWindow: true },
    ]);
    const [n] = await sql<{ n: number }[]>`
      SELECT (SELECT count(*) FROM recharges WHERE shift_id IS NOT NULL) + (SELECT count(*) FROM checkouts WHERE shift_id IS NOT NULL) AS n`;
    expect(n!.n).toBe(0);
  });

  it('升级时仍未交班的班次：升级前开班之后本人的单据按时间窗口补算，升级后的收款按班次记入，交班快照包含两者', async () => {
    const clerk = await login(app, 'clerk');
    const cur = (await api(app, clerk, 'GET', '/api/shifts/current')).body.shift;
    expect(cur.id).toBe(openShiftId);
    expect(cur.summary.recharges).toMatchObject({ count: 1, paid: 30000 });
    expect(cur.summary.checkouts).toEqual({ count: 1, total: 49900 });
    expect(cur.summary.cash.expected).toBe(10000 + 30000 + 49900);

    const after = await api(app, clerk, 'POST', '/api/recharges', {
      idempotencyKey: randomUUID(),
      memberId,
      planId: null,
      paidAmount: 20000,
      bonusAmount: 0,
      paymentMethod: 'cash',
      paymentConfirmed: true,
    });
    expect(after.status).toBe(200);
    const [r] = await sql<{ shiftId: number }[]>`SELECT shift_id FROM recharges WHERE id = ${after.body.recharge.id}`;
    expect(r!.shiftId).toBe(openShiftId);
    const closed = await api(app, clerk, 'POST', `/api/shifts/${openShiftId}/close`, { countedCash: 109900, expectedCash: 109900 });
    expect(closed.status).toBe(200);
    expect(closed.body.summary.recharges).toMatchObject({ count: 2, paid: 50000 });
    expect(closed.body.summary.checkouts).toEqual({ count: 1, total: 49900 });
  });

  it('升级前已交班的班次保留原快照；升级后开的班次只按班次汇总', async () => {
    const owner = await login(app, 'owner');
    expect((await api(app, owner, 'GET', `/api/shifts/${closedShiftId}`)).body.summary).toEqual(OLD_SUMMARY);
    const clerk = await login(app, 'clerk');
    const s = await api(app, clerk, 'POST', '/api/shifts', { openingCash: 0 });
    expect(s.status).toBe(200);
    expect(s.body.summary.recharges.count).toBe(0);
    const [row] = await sql<{ legacyWindow: boolean }[]>`SELECT legacy_window FROM shifts WHERE id = ${s.body.id}`;
    expect(row!.legacyWindow).toBe(false);
  });
});
