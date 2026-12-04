// 测试体检（scripts/test-health.mjs，docs/REVIEW.md 第 8 节）：重点观察的标记与到期、以版本号命名的用例、用时表该更新的文件。不要数据库。
import { describe, expect, it } from 'vitest';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as healthModule from '../scripts/test-health.mjs';

interface Report {
  integration: { files: number; seconds: number; slowest: { file: string; seconds: number }[] };
  e2e: { files: number; seconds: number };
  staleTimings: string[];
  unit: { files: number };
  untimed: string[];
  focus: { active: { file: string }[]; expired: { file: string; what: string; due: string; source: string }[] };
  versioned: { files: number; seconds: number; list: string[] };
}
const h = healthModule as {
  focusMarker: (text: string) => { what: string; due: string; source: string } | null;
  optInSpecs: (configText: string) => string[];
  healthReport: (input: {
    tests: string[];
    specs: string[];
    unit?: string[];
    optIn?: string[];
    timings: { vitest: Record<string, number>; e2e: Record<string, number> };
    markers?: Record<string, { what: string; due: string; source: string }>;
    today: string;
  }) => Report;
  describeHealth: (r: Report) => string;
};

describe('测试体检', () => {
  it('重点观察的标记：要拦什么、到期、来源；只认文件开头', () => {
    expect(h.focusMarker('// 重点观察：采购单改版丢关联；到期 2027-01-31；来源 PR #135\nimport x')).toEqual({ what: '采购单改版丢关联', due: '2027-01-31', source: 'PR #135' });
    expect(h.focusMarker('// 重点观察: 打卡重提; 到期 2026-12-31')).toEqual({ what: '打卡重提', due: '2026-12-31', source: '' });
    expect(h.focusMarker(`${'\n'.repeat(30)}// 重点观察：x；到期 2026-12-31`)).toBeNull();
    expect(h.focusMarker('// 普通用例')).toBeNull();
  });

  it('报告：到期的重点观察、版本号命名的用例、用时表该更新的与没记录的', () => {
    const r = h.healthReport({
      tests: ['tests/dishes.test.ts', 'tests/admin-v060.test.ts', 'tests/upgrade-r1.test.ts', 'tests/new.test.ts', 'tests/money.test.ts'],
      unit: ['tests/money.test.ts'],
      specs: ['e2e/flows.spec.ts', 'e2e/frontdesk-v8117.spec.ts'],
      timings: {
        vitest: { 'tests/dishes.test.ts': 10, 'tests/admin-v060.test.ts': 5, 'tests/upgrade-r1.test.ts': 60, 'tests/gone.test.ts': 3 },
        e2e: { '门店电脑|e2e/flows.spec.ts': 30, '手机|e2e/flows.spec.ts': 10, '门店电脑|e2e/frontdesk-v8117.spec.ts': 100 },
      },
      markers: {
        'tests/dishes.test.ts': { what: 'a', due: '2026-12-01', source: '' },
        'tests/new.test.ts': { what: 'b', due: '2027-03-01', source: '' },
      },
      today: '2026-12-02',
    });
    expect(r.integration.slowest[0]).toEqual({ file: 'tests/upgrade-r1.test.ts', seconds: 60 });
    expect(r.e2e.seconds).toBe(140);
    expect(r.versioned.list).toEqual(['tests/admin-v060.test.ts', 'tests/upgrade-r1.test.ts', 'e2e/frontdesk-v8117.spec.ts']);
    expect(r.versioned.seconds).toBe(165);
    expect(r.staleTimings).toEqual(['tests/gone.test.ts']);
    // 秒级用例不进集成分组、本来就没有用时，不算「没有用时记录」（8.3.40）
    expect(r.untimed).toEqual(['tests/new.test.ts']);
    expect(r.unit.files).toBe(1);
    expect(r.focus.expired.map((f) => f.file)).toEqual(['tests/dishes.test.ts']);
    expect(r.focus.active.map((f) => f.file)).toEqual(['tests/new.test.ts']);
    expect(h.describeHealth(r)).toContain('到期的重点观察 1 个');
  });

  it('要设开关才收的浏览器用例（演示数据 job、小程序端口）不算没有用时记录（测试瘦身）', () => {
    const config = [
      "const DEMO = 'demo-showcase.spec.ts';",
      "const MP = 'member-refund-online.spec.ts';",
      "const OTHER = 'other.spec.ts';",
      'const testIgnore = [...(process.env.A ? [] : [`**/${DEMO}`]), ...(process.env.B ? [] : [`**/${MP}`])];',
    ].join('\n');
    expect(h.optInSpecs(config)).toEqual(['e2e/demo-showcase.spec.ts', 'e2e/member-refund-online.spec.ts']);
    expect(h.optInSpecs('export default {}')).toEqual([]);
    const r = h.healthReport({
      tests: [],
      specs: ['e2e/flows.spec.ts', 'e2e/new.spec.ts', 'e2e/demo-showcase.spec.ts'],
      optIn: ['e2e/demo-showcase.spec.ts'],
      timings: { vitest: {}, e2e: { '门店电脑|e2e/flows.spec.ts': 30 } },
      today: '2026-12-04',
    });
    expect(r.untimed).toEqual(['e2e/new.spec.ts']);
  });
});
