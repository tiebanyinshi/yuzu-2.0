// 券模板、发券规则与无记名券共用的选择项、输入和结果待确认提示。
import type { ReactNode } from 'react';
import type { CouponMeta, CouponTemplate } from '@shared/coupons';
import { Select } from '../../components/ui';

/** 没收到结果时的提示：记录留在本机，到页面上方处理 */
export const pendingToast = (label: string) => ({
  tone: 'info' as const,
  title: `${label}：没收到结果`,
  body: '可能已经办好，也可能没有。这笔记在页面上方「结果待确认」里（刷新、重新登录也在）：先查回；查不到就按原内容重新提交（同一操作编号，不会多出一条）或确认作废后再重新填写。',
});

/** 「L3 观澜」：会员体系 v2 的档级（v0.7.23；名称按会员规则） */
export function levelLabel(levels: CouponMeta['levels'] | undefined, level: number) {
  return levels?.find((l) => l.level === level)?.name ?? `L${level}`;
}
export const levelsText = (levels: CouponMeta['levels'] | undefined, picked: number[]) => (picked.length ? `限 ${picked.map((l) => levelLabel(levels, l)).join('、')}` : '不限档级');

/** 张数输入：只留数字 */
export const digits = (v: string) => v.replace(/[^0-9]/g, '');

/** 选一个（项目、票种、物料、仓、套餐、券模板）：没选是最上面空着的那一项 */
export function IdSelect({
  id,
  value,
  onChange,
  placeholder,
  disabled,
  testId,
  children,
}: {
  id: string;
  value: number | null;
  onChange: (id: number | null) => void;
  placeholder: string;
  disabled?: boolean;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Select id={id} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)} disabled={disabled} className="h-11" data-testid={testId}>
      <option value="">{placeholder}</option>
      {children}
    </Select>
  );
}

/** 券模板的选项：不能选的点不了，后面写为什么 */
export const templateOptions = (list: readonly CouponTemplate[], blocked: (t: CouponTemplate) => string | null) =>
  list.map((t) => {
    const why = blocked(t);
    return (
      <option key={t.id} value={t.id} disabled={!!why}>
        {t.name} · {t.summary}
        {why ? `（${why}）` : ''}
      </option>
    );
  });

export const EMPTY_BOX = 'mt-4 rounded-lg border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-ink-3';
