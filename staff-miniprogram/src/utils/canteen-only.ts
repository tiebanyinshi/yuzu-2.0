// 过渡期：用柚子饭堂的账号登录（docs/ACCOUNT_UNIFY.md 第 4 节）。门店系统在「我是谁」里给 canteenOnly 的就是「饭堂身份」：
// 只能用吃饭和巡场，首页、学习、我的几页上写一句为什么、怎么用全部功能；登进了对上的 WCP 账号的，登录后告诉他以后用哪个 WCP 账号。
// 纯函数，tests/canteen-only.test.ts 核对。

import type { StaffMpLoginReply, StaffMpMe } from '../../../src/shared/staffmp';

/** 是不是饭堂身份（只能用吃饭和巡场） */
export function isCanteenOnly(me: StaffMpMe | null): boolean {
  return !!me && !!me.canteenOnly;
}

/** 饭堂身份时页面上的那句提示；WCP 账号登录的为空 */
export function canteenOnlyNote(me: StaffMpMe | null): string {
  if (!me || !me.canteenOnly) return '';
  return me.canteenOnly.linked
    ? '你是用柚子饭堂的账号登录的，现在只能用吃饭和巡场。用 WCP 账号登录（或者把饭堂密码改成至少 8 位、有字母和数字），就能打卡、请假、看工资条。'
    : '你是用柚子饭堂的账号登录的，现在只能用吃饭和巡场。人事给你开好 WCP 账号以后，用 WCP 账号登录就能打卡、请假、看工资条。';
}

/** 登录以后要跟员工说的话（弹窗）；平常用 WCP 账号登录的为空 */
export function loginNotice(r: StaffMpLoginReply): { title: string; content: string } | null {
  const via = r.viaCanteen;
  if (via) {
    if (via.adopted) return { title: '以后用 WCP 账号登录', content: `你的 WCP 账号是「${via.username}」，密码就是刚才输的这个。柚子饭堂停用以后，请用 WCP 账号登录。` };
    if (r.me.mustChangePassword) {
      return {
        title: '先设一个新密码',
        content: `你的 WCP 账号是「${via.username}」。饭堂密码不够 WCP 的要求，先设一个至少 8 位、有字母和数字的新密码；「现在的密码」填刚才的饭堂密码。`,
      };
    }
    return { title: '以后用 WCP 账号登录', content: `你的 WCP 账号是「${via.username}」。以后请用它和 WCP 的密码登录，柚子饭堂停用以后饭堂密码就不能用了。` };
  }
  if (r.me.canteenOnly) return { title: '只能用吃饭和巡场', content: canteenOnlyNote(r.me) };
  return null;
}
