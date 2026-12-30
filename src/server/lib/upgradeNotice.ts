import { lstat } from 'node:fs/promises';
import { UPGRADE_TTL_MS } from '@shared/resilience';

// 同一秒的心跳共用一次异步 stat。只认 update.sh 留的空文件，不跟随链接、不读取或返回内容。
export function readUpgradeNotice(file?: string) {
  let checkedAt = 0;
  let expires = Promise.resolve(0);
  return async () => {
    if (!file) return {};
    const now = Date.now();
    if (now < checkedAt || now - checkedAt >= 1000) {
      checkedAt = now;
      expires = lstat(file).then(
        (s) => (s.isFile() && s.size === 0 ? s.mtimeMs + UPGRADE_TTL_MS : 0),
        () => 0,
      );
    }
    const left = Math.floor((await expires) - Date.now());
    return left > 0 && left <= UPGRADE_TTL_MS ? { upgradeRemainingMs: left } : {};
  };
}
