import { netcafeArguments, netcafeExecutable, type GameSave, type BindSave } from '@shared/netcafe-games';
import type { LocalOp } from '../../lib/localOps';

export type Action = { path: 'bind'; body: BindSave } | { path: 'games'; body: GameSave };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const id = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

// 共用电脑的本机记录并非可信输入。先核对操作、编号和字段，再重建写入目标与确认文字。
export function restoreAction(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): Action | null {
  if (!op || op.method !== 'POST' || typeof op.key !== 'string' || !uuid.test(op.key) || !op.body || typeof op.body !== 'object' || Array.isArray(op.body)) return null;
  const body = op.body as Record<string, unknown>;
  if (body.clientKey !== op.key) return null;
  const only = (fields: string[]) => Object.keys(body).every((k) => fields.includes(k));
  if (op.url === '/api/admin/netcafe/bind' && only(['id', 'clientKey', 'bindingVersion', 'spaceId']) && id(body.id) && id(body.bindingVersion) && (body.spaceId === null || id(body.spaceId)))
    return { path: 'bind', body: op.body as BindSave };
  if (op.url !== '/api/admin/netcafe/games' || !only(['id', 'clientKey', 'version', 'name', 'category', 'cover', 'executable', 'launchArgs', 'sortOrder', 'active', 'recommended'])) return null;
  if (
    !(body.id === undefined ? body.version === 0 : id(body.id) && id(body.version)) ||
    !text(body.name, 100) ||
    !text(body.category, 40) ||
    typeof body.cover !== 'string' ||
    body.cover.length > 131072 ||
    (body.cover !== '' && !/^data:image\/(?:jpeg|png|webp);base64,[a-zA-Z0-9+/]+=*$/.test(body.cover)) ||
    !text(body.executable, 512) ||
    !netcafeExecutable(body.executable.replaceAll('\\', '/')) ||
    !Array.isArray(body.launchArgs) ||
    !body.launchArgs.every((v) => typeof v === 'string') ||
    !netcafeArguments(body.launchArgs) ||
    !(body.sortOrder === 0 || (id(body.sortOrder) && body.sortOrder <= 99999)) ||
    typeof body.active !== 'boolean' ||
    typeof body.recommended !== 'boolean'
  )
    return null;
  return { path: 'games', body: op.body as GameSave };
}
export function actionSummary(action: Action) {
  if (action.path === 'games') return (action.body.active ? '上架' : '停用') + '游戏「' + action.body.name + '」 · ' + action.body.executable;
  const { id, spaceId } = action.body;
  return spaceId === null ? '电脑编号 ' + id + ' 解绑' : '电脑编号 ' + id + ' 绑定台位编号 ' + spaceId;
}
