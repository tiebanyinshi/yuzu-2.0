// 康美部提成规则发布与总开关切换共用的本地操作队列（结果待确认保护与原样重提）

import type { KangmeiCommissionSettings, KangmeiRuleOpLookup } from '@shared/kangmei-sales';
import { api } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';

export const KANGMEI_RULES_URL = '/api/admin/kangmei/commission-rules';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidRuleSaveOp(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): boolean {
  if (op.method !== 'PUT' || op.url !== KANGMEI_RULES_URL || !UUID_RE.test(op.key)) return false;
  if (!op.body || typeof op.body !== 'object') return false;
  const b = op.body as Record<string, unknown>;
  if (b.clientKey !== op.key) return false;
  if (b.expectedVersionId !== undefined && b.expectedVersionId !== null && typeof b.expectedVersionId !== 'number') return false;
  if (!b.rules || typeof b.rules !== 'object') return false;
  return typeof b.note === 'string';
}

export const kangmeiRuleOps = createLocalOps('yuzu.kangmeiRulesOps.v1', { accept: isValidRuleSaveOp });

/** 先按操作编号查回服务端是否已落库；未落库时原样重提（携带同一个 clientKey 与 expectedVersionId） */
export async function recoverOrRetryKangmeiRuleOp(op: LocalOp): Promise<{ latest: KangmeiCommissionSettings; recovered: boolean; versionId: number | null }> {
  const lookup = await api.get<KangmeiRuleOpLookup>(`${KANGMEI_RULES_URL}/ops/${encodeURIComponent(op.key)}`);
  if (lookup.found) {
    kangmeiRuleOps.settle(op.key);
    const latest = await api.get<KangmeiCommissionSettings>(KANGMEI_RULES_URL);
    return { latest, recovered: true, versionId: lookup.version?.id ?? latest.current.id };
  }
  const latest = await kangmeiRuleOps.send<KangmeiCommissionSettings>(op);
  return { latest, recovered: false, versionId: latest.current.id };
}
