// 浏览器验收的基线（整次运行跑一回）：先把「储值付款要当场凭证」（亮会员码结账 LM4，默认开）关上，跑完改回原来的值。
//
// 之前的用例按「选会员卡直接扣」编写，开着时每一笔储值都会先弹「请客人亮会员码」。和集成用例的 tests/store-fixture.ts 一个做法：
// 用例从「不要凭证」开始，开着时的页面行为由 e2e/wallet-proof.spec.ts 自己打开了验证，默认值由 tests/wallet-pay-proof.test.ts 核对。
// 演示数据的核对（E2E_DEMO_SHOWCASE）只读、跑完还要核对数据没变，playwright.config.ts 里不走这一步。
import { request, type FullConfig } from '@playwright/test';
import { DEMO_PASSWORD } from '../src/server/seed';
import type { FrontdeskRules } from '../src/shared/frontdesk';

export default async function globalSetup(config: FullConfig): Promise<() => Promise<void>> {
  const baseURL = config.projects[0]?.use.baseURL ?? 'http://localhost:8080';

  /** 用店主账号改这一项，返回改之前的值；每次另开一个登录，不和用例共用 */
  const setProof = async (walletProofRequired: boolean): Promise<boolean> => {
    const owner = await request.newContext({ baseURL });
    try {
      const ok = async (r: Awaited<ReturnType<typeof owner.get>>, what: string) => {
        if (!r.ok()) throw new Error(`浏览器验收的基线没设好：${what} → ${r.status()} ${await r.text()}（应用要开着，库里要有演示数据，见 docs/COMMANDS.md）`);
        return r;
      };
      await ok(await owner.post('/api/auth/login', { data: { username: 'linlan', password: DEMO_PASSWORD } }), '店主登录');
      const before = (await (await ok(await owner.get('/api/frontdesk/rules'), '读前台规则')).json()) as FrontdeskRules;
      if (before.walletProofRequired !== walletProofRequired) await ok(await owner.put('/api/frontdesk/rules', { data: { walletProofRequired } }), '改「储值付款要当场凭证」');
      return before.walletProofRequired;
    } finally {
      await owner.dispose();
    }
  };

  const before = await setProof(false);
  return async () => {
    if (before) await setProof(true);
  };
}
