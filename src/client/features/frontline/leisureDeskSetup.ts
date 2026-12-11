/**
 * 前端线第三波：休闲娱乐新版的「按价目表一键建」（店主，settings.manage）。
 * 照旧版 features/leisure/LeisurePage.tsx 的 SetupDialog 调同样两个现成接口，只是不弹窗：右下就地问建在哪一层、确认建哪几种。
 *   GET /api/admin/leisure/plan  → 价目表「娱乐价格」里按时长收费的几种、楼层、建议的编码前缀
 *   POST /api/admin/leisure/setup { floorId, types: [{ name, prefix }] } → 建台位与计费（已有的编码跳过，重复点不会重复建）
 * 编码前缀用价目表给的默认（NB、ZQ……）；要改前缀的到旧版页面改（就地问一句只适合选，不适合一排输入框）。
 * 价目表「其他备注」写了设备号的（店主 2026-12-11）按设备号建；价目表切换生效时已经自动建过一遍，这里是补建、换楼层用。
 */
import { useRef } from 'react';
import { leisureCode, type LeisurePlan, type LeisureSetupResult } from '@shared/leisure';
import { durationText } from '@shared/usages';
import { formatYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import type { useAsk } from './deskKit';

type Tone = 'ok' | 'warn' | 'error';

export function useLeisureSetup(o: {
  kit: ReturnType<typeof useAsk>;
  enabled: boolean;
  /** 右下正有别的一问时返回 true（并自己提示） */
  blocked: () => boolean;
  say: (title: string, body: string | undefined, tone: Tone) => void;
  onDone: () => void;
}) {
  const busy = useRef(false);
  const run = async () => {
    if (!o.enabled || busy.current || o.blocked()) return;
    busy.current = true;
    try {
      let plan: LeisurePlan;
      try {
        plan = await api.get<LeisurePlan>('/api/admin/leisure/plan');
      } catch (e) {
        return o.say('价目表没取到', errorMessage(e), 'error');
      }
      if (!plan.catalogTitle) return o.say('还没有生效中的价目表', '先到「全品类价目表」导入「娱乐价格」并切换生效，再来一键建', 'warn');
      const ok = plan.rows.filter((r) => !r.problem);
      const bad = plan.rows.filter((r) => r.problem);
      if (!plan.rows.length) return o.say(`价目表「${plan.catalogTitle}」里没有按时长收费的娱乐`, '价格要写成 39/2h 那种，才能按时长建台位', 'warn');
      if (!ok.length) return o.say('价目表里的娱乐都建不了', bad.map((r) => `${r.name}：${r.problem}`).join('；'), 'warn');
      if (!plan.floors.length) return o.say('台账里还没有楼层', '先在空间台账里建楼层', 'warn');

      let floor = plan.floors[0]!;
      if (plan.floors.length > 1) {
        const v = await o.kit.askFor({
          title: '按价目表一键建 · 建在哪一层',
          prompt: `价目表「${plan.catalogTitle}」：${ok.map((r) => r.name).join('、')}。台位建在哪一层？回车选第一项`,
          options: plan.floors.slice(0, 9).map((f) => ({ label: f.code, sub: f.name, value: String(f.id) })),
          placeholder: '回车选第一项，或敲楼层',
        });
        if (v === null) return;
        const hit = plan.floors.find((f) => String(f.id) === v || f.code.toUpperCase() === v.trim().toUpperCase());
        if (!hit) return o.say(`没有「${v.trim()}」这一层`, '再点一次「按价目表一键建」，按数字选', 'warn');
        floor = hit;
      }

      const lines = ok.map(
        (r) =>
          `${r.name} ${r.units > 0 ? `${r.units} 台 ${r.codes.length ? `按设备号 ${r.codes[0]}…${r.codes.at(-1)}` : `${leisureCode(r.prefix, 1)}…${leisureCode(r.prefix, r.units)}`}` : '只设计费'}（${durationText(r.minMinutes)} ${formatYuan(r.basePrice)}，之后每 ${r.stepMinutes} 分钟加 ${formatYuan(r.extraPrice)}${r.extraGuessed ? '，加钟按基础价折算' : ''}；台账已有 ${r.existing} 台）`,
      );
      const v = await o.kit.askFor({
        title: `按价目表一键建 · ${floor.code} ${floor.name}`,
        prompt: [...lines, ...bad.map((r) => `${r.name} 建不了：${r.problem}`)].join('；') + '。已有的编码跳过，不会重复建',
        options: [
          { label: `建 ${ok.length} 种`, sub: '编码前缀用默认的；要改前缀到旧版页面', value: 'yes' },
          { label: '先不建', value: 'no' },
        ],
      });
      if (v !== 'yes') return;
      try {
        const r = await api.post<LeisureSetupResult>('/api/admin/leisure/setup', { floorId: floor.id, types: ok.map((x) => ({ name: x.name, prefix: x.prefix })) });
        o.onDone();
        o.say(
          `已设好 ${r.types.join('、')}：新建台位 ${r.created.length} 个`,
          r.skipped.length ? `跳过 ${r.skipped.length} 个（${r.skipped.map((s) => `${s.code} ${s.reason}`).join('；')}）` : '台位已经出现在上面的页签里',
          'ok',
        );
      } catch (e) {
        o.say('一键建没成', errorMessage(e), 'error');
      }
    } finally {
      busy.current = false;
    }
  };
  return { run };
}
