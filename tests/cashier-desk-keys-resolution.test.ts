// 重点观察：收银快捷键组件与工具模块名折叠大小写后冲突；到期 2027-01-20；来源 PR #312
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('收银快捷键弹窗的导入在不区分大小写的文件系统上也只指向组件', () => {
  const directory = new URL('../src/client/features/frontline/', import.meta.url);
  const dialogs = readFileSync(new URL('CashierDeskDialogs.tsx', directory), 'utf8');
  const moduleName = /import\s+\{\s*CashierDeskKeys\s*\}\s+from\s+['"]\.\/([^'"]+)['"]/.exec(dialogs)?.[1];
  if (!moduleName) throw new Error('未找到快捷键弹窗的组件导入');

  const files = readdirSync(directory)
    .filter((name) => /\.tsx?$/i.test(name) && name.replace(/\.tsx?$/i, '').toLowerCase() === moduleName.toLowerCase())
    .sort();
  expect(files).toEqual([`${moduleName}.tsx`]);
});
