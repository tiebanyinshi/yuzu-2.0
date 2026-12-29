import { skuProblems, type SkuBasics } from '@shared/material-rules';
import { fitsDecimals } from '@shared/quantity';

type MasterFields = Omit<SkuBasics, 'issueUnit' | 'issueFactorMilli'> & {
  code: string;
  categoryId?: number | null;
  decimals: number;
  issueUnit?: string;
  issueFactorMilli?: number;
};

// 按新建标准找历史资料缺项。保留旧档案原样，不用表单里的默认值填平空白，不依赖价格权限。
export function materialReview(m: MasterFields): string[] {
  const issues: string[] = [];
  if (!m.code.trim()) issues.push('没填 SKU 编码');
  if (!m.categoryId) issues.push('没选建档小类');
  issues.push(...skuProblems({ ...m, issueUnit: m.issueUnit ?? '', issueFactorMilli: m.issueFactorMilli ?? null }));
  if (m.purchaseFactorMilli && !fitsDecimals(m.purchaseFactorMilli, m.decimals)) issues.push('采购换算超出库存精度');
  if (m.issueFactorMilli && !fitsDecimals(m.issueFactorMilli, m.decimals)) issues.push('领用换算超出库存精度');
  return issues;
}
