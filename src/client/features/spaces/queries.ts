// 空间台账（RQ-004 第一段，v0.7.14）：台账。台账改了以后客房后台（挂接用的空间列表）、房态房型与房态一起刷新。

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SpaceLedger } from '@shared/spaces';
import { api } from '../../lib/api';
import { invalidateDomain } from '../../lib/queryDomains';

export const spacesKey = ['admin', 'spaces'] as const;

export const useSpaceLedger = () => useQuery({ queryKey: spacesKey, queryFn: () => api.get<SpaceLedger>('/api/admin/spaces') });

/** 写入后：台账、客房后台、房态房型、房间价格表、台位计费与房态（房号、显示名）一起刷新；服务端回了台账的直接用上，不再取一遍 */
export function useInvalidateSpaces() {
  const qc = useQueryClient();
  return async (ledger?: SpaceLedger) => {
    if (ledger) qc.setQueryData(spacesKey, ledger);
    await invalidateDomain(qc, 'rooms', ledger ? { keep: spacesKey } : {});
  };
}
