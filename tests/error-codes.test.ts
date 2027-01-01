// 错误码登记（8.1.56）：页面里按错误码分辨的都登记在 src/shared/error-codes.ts；登记的服务端（或共享代码）确实会发。秒级，不要数据库。
import { expect } from 'vitest';
import { test } from './steps';
import { readTsSources } from './read-ts-sources';
import { CLIENT_ERROR_CODES } from '../src/shared/error-codes';

test('错误码登记', async ({ step }) => {
  await step('页面里写 code === / !== 的码都登记了', async () => {
    const used = new Set<string>();
    for (const { text: code } of await readTsSources(['src/client'])) for (const m of code.matchAll(/\bcode\s*[!=]==\s*'([A-Z][A-Z0-9_]+)'/g)) used.add(m[1]!);
    const missing = [...used].filter((c) => !(c in CLIENT_ERROR_CODES)).sort();
    expect(missing, '在 src/shared/error-codes.ts 登记这几个码').toEqual([]);
  });
  await step('登记的码服务端或共享代码里确实有', async () => {
    const all = (await readTsSources(['src/server', 'src/shared'])).map(({ text }) => text).join('\n');
    const dead = Object.keys(CLIENT_ERROR_CODES).filter((c) => !all.includes(`'${c}'`));
    expect(dead, '没人发的码从登记里删掉').toEqual([]);
  });
});
