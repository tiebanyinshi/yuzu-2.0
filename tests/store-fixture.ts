// 只准备所有 setup() 都要的初始行。每个文件从独立副本启动应用并登录，不复制登录态。
import type { Sql } from '../src/server/db';
import { createStaff } from '../src/server/modules/staff';

export const PASSWORD = 'test-pass-2026';

export async function seedStore(sql: Sql) {
  // 「收款前必须先开班」（R1.2）默认开启；之前的用例按开班可选的口径编写，这里关闭，
  // 开启时的行为由 tests/r1-funds.test.ts 单独验证（openShiftRequired(ctx) 重新开启）
  await sql`INSERT INTO settings (key, value) VALUES ('require_open_shift', 'false'::jsonb)`;
  // 确认收货至少几张验收照片（8.3.13 ERP V1.1 FR-07）默认 1；之前的用例收货不拍照，这里设成 0（免拍），
  // 要照片时的行为由 tests/erp-v8313.test.ts 单独验证（设回 1）
  await sql`INSERT INTO settings (key, value) VALUES ('receipt_photos_min', '0'::jsonb)`;
  // 会员体系 v2（v0.7.23）的首充 / 续充最低默认 5,000 元；之前的用例按小额充值编写，这里设成不限，
  // 最低充值的行为由 tests/membership.test.ts 单独验证（那里按需改回）
  await sql`INSERT INTO settings (key, value) VALUES ('membership_rules', ${sql.json({ firstRechargeMinCents: 0, topUpMinCents: 0 })})`;
  // 8.0.4 的充值当日储值消费比例默认 70%（HY01）：之前的用例常在同一天先充值再消费，这里设成不限，
  // 比例的行为由 tests/membership-v804.test.ts 单独验证（那里按需改回 70）
  await sql`INSERT INTO settings (key, value) VALUES ('recharge_spend_pct', 'null'::jsonb)`;
  // 8.1.15 的实体卡押金默认 20 元：之前的用例发卡不收押金（也不开班），这里设成不收，
  // 押金的行为由 tests/member-card-types.test.ts 单独验证（那里改回 20 元）
  await sql`INSERT INTO settings (key, value) VALUES ('member_form_rules', ${sql.json({ cardDeposit: 0 })})`;
  // 房态「待查」（店主 2026-12-14，docs/CRM_ROOM_FLOW.md 第 50 节）默认开：清洁完成以后先待查、查房完成才空闲。之前的用例按清洁完成即空闲编写，
  // 这里关上（只改这一项，规则里别的照默认），待查的行为由 tests/room-inspect.test.ts 打开了验证
  await sql`INSERT INTO settings (key, value) VALUES ('room_center_rules', ${sql.json({ inspectStep: false })})
    ON CONFLICT (key) DO UPDATE SET value = settings.value || EXCLUDED.value`;
  // 交班盲点（收银台改版 CX72，迁移 930）默认开：之前的用例按交班直接看应有现金的口径编写，这里关上，
  // 默认开由 tests/cashier-cx72-75.test.ts（那里去掉这一项再看默认）、迁移 930 由 tests/upgrade-shift-blind.test.ts 单独验证。
  // 扫码通道正常时不许手工登记微信 / 支付宝（CX74）默认开：用例里的扫码收款是模拟的、一直「正常」，之前的用例按手工登记微信的口径编写，
  // 这里一起关上，开着时的行为由 tests/cashier-cx73-74.test.ts 单独验证
  // 储值付款要当场凭证（亮会员码结账 LM4，店主 2026-12-30 定默认开）：之前的用例按「选会员卡直接扣」的口径编写，这里一起关上，
  // 默认开与开着时的行为由 tests/wallet-pay-proof.test.ts 单独验证（那里去掉这一项再看默认）
  await sql`UPDATE settings SET value = value || '{"shiftBlind": false, "manualScanPayBlock": false, "walletProofRequired": false}'::jsonb WHERE key = 'frontdesk_rules'`;
  const ownerId = await createStaff(sql, { username: 'owner', displayName: '测试店主', role: 'owner', password: PASSWORD, mustChangePassword: false });
  const clerkId = await createStaff(sql, { username: 'clerk', displayName: '测试店员', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  return { ownerId, clerkId };
}

export async function storeIds(sql: Sql) {
  const staff = await sql<{ username: string; id: number }[]>`SELECT username, id FROM staff WHERE username IN ('owner', 'clerk')`;
  const ownerId = staff.find((row) => row.username === 'owner')?.id;
  const clerkId = staff.find((row) => row.username === 'clerk')?.id;
  if (!ownerId || !clerkId || staff.length !== 2) throw new Error('测试模板没有准备好店主和店员');
  return { ownerId, clerkId };
}
