// 系统账号：小程序、自动任务记账时的经办人。第一次用到时建：不能登录（停用、没有能对上的密码），员工名单里不显示。

import type { Db, Tx } from '../db';
import type { Actor } from '../lib/context';
import { AppError } from '../lib/errors';

interface SystemAccount {
  username: string;
  name: string;
  /** 账号名被真的员工占了时，说明这个账号是做什么用的、怎么办 */
  taken: string;
}

/** 系统账号的编号（在调用方的事务里；没有就建） */
async function staffIdOf(db: Db, a: SystemAccount): Promise<number> {
  const find = async () => (await db<{ id: number; system: boolean }[]>`SELECT id, system FROM staff WHERE username = ${a.username}`)[0];
  const row = await find();
  if (row?.system) return row.id;
  if (!row) {
    const [made] = await db<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, password_hash, active, must_change_password, system)
      VALUES (${a.username}, ${a.name}, 'clerk', 'system:no-login', false, false, true)
      ON CONFLICT (username) DO NOTHING RETURNING id`;
    if (made) return made.id;
    // 同时有另一笔在建：它提交以后再读
    const again = await find();
    if (again?.system) return again.id;
  }
  throw new AppError(500, 'SYSTEM_ACCOUNT_TAKEN', `员工账号 ${a.username} 被占用了，${a.taken}`);
}

const actorOf = async (db: Db, a: SystemAccount, can: Pick<Actor, 'duties' | 'permissions'>): Promise<Actor> => ({
  id: await staffIdOf(db, a),
  username: a.username,
  displayName: a.name,
  role: 'clerk',
  mustChangePassword: false,
  ...can,
});

/** 「小程序」（v0.7.26 起）：线上收款入账、小程序领券（v0.7.27）、邀请好友与扫码点餐（v0.7.28）的经办人 */
const MP: SystemAccount = { username: 'system.mp', name: '小程序', taken: '小程序的入账与领券要用这个系统账号；请店主改掉那位员工的账号' };
export const systemStaffId = (tx: Tx) => staffIdOf(tx, MP);
/** 小程序线调主线入口时的经办人：没有岗位权限，只按入口自己的规则办 */
export const systemActor = (tx: Tx) => actorOf(tx, MP, { duties: [], permissions: [] });

/** 「赠品出库」（8.0.4）：买一赠一券核销后自动开直接耗用单的经办人 */
const GIFT: SystemAccount = { username: 'system.gift', name: '赠品出库', taken: '买一赠一的赠品出库要用这个系统账号；请店主改掉那位员工的账号' };
/** 只给自动开「直接耗用」单、冲销它用——带库存职责（总仓的耗用）与成本核算（各部门小仓的耗用），不带其他岗位权限 */
export const systemGiftActor = (db: Db) => actorOf(db, GIFT, { duties: ['stock', 'cost'] });

/** 「自动扣料」（8.0.20）：销售出库、配方耗用、自动补货草稿的经办人 */
export const SYSTEM_STOCK_USERNAME = 'system.stock';
const STOCK: SystemAccount = { username: SYSTEM_STOCK_USERNAME, name: '自动扣料', taken: '自动扣料要用这个系统账号；请店主改掉那位员工的账号名' };
/** 带库存职责（总仓的耗用）、成本核算（部门小仓的耗用）与采购（自动补货的采购单草稿），不带其他岗位权限 */
export const systemStockActor = (db: Db) => actorOf(db, STOCK, { duties: ['stock', 'cost', 'purchase'] });

/**
 * 「系统」（8.1.17）：每分钟的任务自己记的事——超时提醒（异常待办）、桌台到点自动恢复——的经办人，页面上写「系统」
 * （docs/FRONTDESK_V8117.md）
 */
const AUTO: SystemAccount = { username: 'system.auto', name: '系统', taken: '超时提醒、桌台自动恢复要用这个系统账号；请店主改掉那位员工的账号名' };
export const systemAutoStaffId = (db: Db) => staffIdOf(db, AUTO);
/** 没有岗位权限（走的写入路径自己不按权限判断，接口的权限由调用方——每分钟的任务——不经过） */
export const systemAutoActor = (db: Db) => actorOf(db, AUTO, { duties: [], permissions: [] });
