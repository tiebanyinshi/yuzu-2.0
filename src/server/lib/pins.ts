// 系统生成的 6 位数字密码：点单密码（8.0.10，modules/emenu/pins.ts）与当场授权的授权密码（8.3.29，auth/auth-quick.ts）共用。
// 不让人自己挑（撞上别人的就等于知道了别人的）；太好猜的不发。库里只存 scrypt 摘要，防护在线上（先登录、输错限次、记审计）。
import { randomInt } from 'node:crypto';

/** 几位（两种密码一样长） */
export const SIX_DIGIT_PIN_LENGTH = 6;

/** 太好猜的不发：六位一样（000000）、连着的（123456、654321、012345……） */
function trivial(pin: string): boolean {
  if (/^(\d)\1+$/.test(pin)) return true;
  const steps = [...pin].slice(1).map((c, i) => (Number(c) - Number(pin[i]) + 10) % 10);
  return steps.every((s) => s === 1) || steps.every((s) => s === 9);
}

export function randomPin(): string {
  for (;;) {
    const pin = String(randomInt(0, 10 ** SIX_DIGIT_PIN_LENGTH)).padStart(SIX_DIGIT_PIN_LENGTH, '0');
    if (!trivial(pin)) return pin;
  }
}
