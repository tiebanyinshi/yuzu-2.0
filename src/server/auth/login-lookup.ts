// 登录认人（8.2.41，店主 2026-11-30「后面我们登陆，就是提示手机号，还有密码，不再是账号」；docs/V8241_ACCOUNTS.md 第 4 节）：
// 网页登录与汤崎 WCP 登录共用。输入的先按登录账号找（新开的账号登录账号就是手机号；总裁、微信审核用的老账号照旧能用原来的账号名），
// 找不到、又是 11 位手机号的，按员工档案里在职的手机号找（档案的手机号在职员工之间唯一，迁移 210 的部分唯一索引）。

import { PHONE_PATTERN } from '@shared/oa';
import { maskPhone } from '@shared/labels';
import type { Db } from '../db';

export interface LoginTarget {
  id: number;
  /** 这个账号的登录账号：输错限次按它记（用手机号或原来的账号名输错，算同一个账号的次数） */
  username: string;
}

export async function resolveLogin(db: Db, login: string): Promise<LoginTarget | null> {
  const [byName] = await db<{ id: number; username: string }[]>`SELECT id, username FROM staff WHERE username = ${login}`;
  if (byName) return { id: Number(byName.id), username: byName.username };
  if (!PHONE_PATTERN.test(login)) return null;
  const [byPhone] = await db<{ id: number; username: string }[]>`
    SELECT s.id, s.username FROM staff_profiles p JOIN staff s ON s.id = p.staff_id
    WHERE p.phone = ${login} AND p.status = 'active' AND NOT s.system
    ORDER BY s.active DESC, s.id LIMIT 1`;
  return byPhone ? { id: Number(byPhone.id), username: byPhone.username } : null;
}

/** 审计里记的登录名：手机号只记打码的（与员工档案的审计一样，看审计的人不一定能看全员手机号） */
export const loginForAudit = (login: string) => (PHONE_PATTERN.test(login) ? maskPhone(login) : login);
