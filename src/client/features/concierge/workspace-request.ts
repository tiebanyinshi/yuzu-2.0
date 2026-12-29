type RequestKey = { fingerprint: string; requestId: string };

/**
 * 同一次编辑重试时沿用请求号。修改内容要等前一笔结果明确，才能派发新号。
 * 每个工作台独立持有这个表，只有发生内容冲突时才读本机待确认记录。
 */
export function createWorkspaceRequestIds(pending: (requestId: string) => boolean, newId: () => string) {
  const keys = new Map<string, RequestKey>();
  return (operationKey: string, action: string, payload: Record<string, unknown>): string | null => {
    const fingerprint = JSON.stringify({ action, payload });
    const previous = keys.get(operationKey);
    if (previous && previous.fingerprint !== fingerprint && pending(previous.requestId)) return null;
    const requestId = previous?.fingerprint === fingerprint ? previous.requestId : previous ? newId() : operationKey;
    keys.set(operationKey, { fingerprint, requestId });
    if (keys.size > 100) keys.delete(keys.keys().next().value!);
    return requestId;
  };
}
