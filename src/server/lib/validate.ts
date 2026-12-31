import { z } from 'zod';
import { ISO_DATE } from '@shared/business-date';
import { badRequest } from './errors';

/** 校验请求体，失败时返回第一条中文提示。 */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue?.path.join('.');
    throw badRequest(issue?.message ?? '提交的数据格式不正确', field ? { field } : undefined);
  }
  return result.data;
}

/** 收银台大团接口（最多 500 张手牌的核对、锁单、整单调整、外出、预付、授权等）的请求体上限（512 KB，避免被全局 64 KB 截断） */
export const LARGE_GROUP_BODY_LIMIT = 512 * 1024;
/** 合并结账接口（最多 500 张手牌 + 1500+ 笔押金抵扣 + 钟单确认 + 客房/使用单）的请求体上限（1 MB） */
export const CHECKOUT_BODY_LIMIT = 1024 * 1024;

export const idParam = z.object({ id: z.coerce.number().int().positive('编号不正确') });
/** 日期参数（YYYY-MM-DD）：缺了或格式不对都给中文提示（v0.7.10，测试服回归报告：原来缺日期时是校验库默认的英文） */
/** 是不是日历上真有的一天（2026-02-30、2026-13-45 这种格式对、日子不存在的拒收，8.3.12 FR-01：原来会到数据库才报错） */
const realDate = (v: string) => {
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
};
export const dateSchema = (label = '日期') => z.string(`请填写${label}（YYYY-MM-DD）`).regex(ISO_DATE, `${label}格式应为 YYYY-MM-DD`).refine(realDate, `${label}不是有效的日期`);
export const cents = (label: string) => z.number(`${label}必须是数字`).int(`${label}必须精确到分`).nonnegative(`${label}不能为负数`).max(1_000_000_000, `${label}过大`);
export const positiveCents = (label: string) => cents(label).positive(`${label}必须大于 0`);

/** 时限内不写原因时记的原因（店主 2026-12-04「按需求方」，PENDING_DECISIONS FL6，房12：换技师、换项目、取消派钟） */
export const NO_REASON = '未写原因';
/** 选填的原因：不写是空串（调用方记成 NO_REASON）；写了的至少 2 个字 */
export const optionalReason = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `原因最多 ${max} 字`)
    .refine((v) => v.length !== 1, '原因至少写 2 个字（时限内可以不写）')
    .default('');

/**
 * 受邀人手机号（体验邀请、小程序邀请都用）：去掉空格与横线后要 11 位。
 * 放在这里而不放在 member-trials.ts：mp-entries.ts 在模块顶层用它建校验，两者互相引用，
 * 按某些加载顺序（命令行迁移）会在 member-trials 还没初始化时就读它
 */
export const InviteePhone = z
  .string('请输入受邀人的手机号')
  .transform((s) => s.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^1\d{10}$/, '请输入 11 位手机号'));
