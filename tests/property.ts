// 属性测试的公共入口（docs/VERIFICATION.md 第 8 节）：不举例子，写「对所有输入都该成立的事」，由 fast-check 生成几百组输入去试。
// 种子固定：CI 上每次生成的输入一样，红了就是代码改坏了，不会时过时不过。想多试一些、换一批输入时在本机改环境变量：
//   FC_RUNS=5000 npx vitest run --config vitest.unit.config.ts tests/money-properties.test.ts     每条属性试 5000 组
//   FC_SEED=random …                                                                              换一批输入（打印出种子）
// 试出反例时 fast-check 会把它缩到最小并打印种子：把这组最小的输入写成一条普通的例子用例钉住，再修代码。
import fc from 'fast-check';

const seedEnv = process.env.FC_SEED;
export const SEED = seedEnv === 'random' ? Date.now() % 2_147_483_647 : Number(seedEnv ?? 20261205);
export const RUNS = Number(process.env.FC_RUNS ?? 300);
if (seedEnv === 'random') console.log(`属性测试这次的种子：FC_SEED=${SEED}`);

/** 同步属性：固定种子、固定组数 */
export function forAll<T extends [unknown, ...unknown[]]>(arbs: { [K in keyof T]: fc.Arbitrary<T[K]> }, predicate: (...args: T) => void, runs = RUNS): void {
  fc.assert(fc.property<T>(...arbs, predicate), { seed: SEED, numRuns: runs });
}

export { fc };
