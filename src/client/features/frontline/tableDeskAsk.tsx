/**
 * 前端线第三波：桌台新版「就地问一句」里原因、预计恢复时间、桌台备注这几问（共用的 deskKit 不改，在这一页自己包一层）。
 * 共用的 useAsk 有选项时光标默认落在第 1 项、空着回车就选它，敲一个数字就选那一项；这几问照 demo 改成：
 *   - 原因（转台、撤台、维修、退菜、赠送、转挂账，需求方第 6、7 条 A 必填）：数字键直接选，空着回车不提交、提示一句，不默认选第 1 项；
 *   - 预计恢复时间（第 7 条 A 必填）：数字留在框里，回车时只敲了一个 1–n 才算快捷项，其余照敲的时间解析（人手敲「18:30」不会被「1」选走）；
 *   - 桌台备注（选填）：数字键直接选，空着回车跳过。
 * 三种都是先用 ↑↓ 动过，空着回车才选高亮的那一项。选项自己记、自己画，见 deskOwnAsk.tsx。
 */
import { Kbd } from '../../components/ui';
import { AskPanel, type AskOpt, type useAsk } from './deskKit';
import { OwnAskPanel, useOwnAsk } from './deskOwnAsk';
import { strictEnter, type StrictMode } from './tableDeskModel';

type Kit = ReturnType<typeof useAsk>;
export interface StrictSpec {
  title: string;
  prompt: string;
  placeholder?: string;
  options: AskOpt[];
  mode: StrictMode;
  /** optional：空着回车用的值 */
  fallback?: string;
}
type Strict = { mode: StrictMode; options: AskOpt[]; fallback: string };

export function useStrictAsk(kit: Kit, hint: (text: string) => void) {
  const { live, cur, askOwn, onKey } = useOwnAsk<Strict>(kit, (s, at) => {
    const r = strictEnter(s.mode, kit.text, at, s.options, s.fallback);
    if (r.kind === 'pick') kit.done(r.value);
    else if (r.kind === 'text') kit.enter();
    else hint(r.text);
  });

  const askStrict = (a: StrictSpec) => askOwn({ mode: a.mode, options: a.options, fallback: a.fallback ?? '' }, { title: a.title, prompt: a.prompt, placeholder: a.placeholder });
  /** 敲一个数字就选上的那几项：预计恢复时间那一问、敲序号再回车的（confirmDigit，例如敲券码）没有（数字留在框里，回车才算） */
  const digitOptions = (): AskOpt[] | undefined => (live ? (live.mode === 'until' ? undefined : live.options) : kit.ask?.confirmDigit ? undefined : kit.ask?.options);
  /** 数字键选上（读卡器的头几个字等过 0.15 秒以后才到这里） */
  const pickDigit = (d: string) => {
    if (!live) return kit.onInput(d);
    const o = live.options[Number(d) - 1];
    if (o) kit.done(o.value);
  };
  return { strict: live, cur, askStrict, digitOptions, pickDigit, onKey };
}

/** 问一句的那一块：这几问自己画（光标一开始不落在选项上），别的照共用的 AskPanel */
export function TableAskPanel({ kit, sa }: { kit: Kit; sa: ReturnType<typeof useStrictAsk> }) {
  if (!sa.strict) return <AskPanel kit={kit} />;
  const { options, mode } = sa.strict;
  return (
    <OwnAskPanel
      kit={kit}
      mode={mode}
      tip={
        <>
          <Kbd>↑</Kbd> <Kbd>↓</Kbd> {mode === 'until' ? '或敲序号再回车' : '或数字键选'}
        </>
      }
      options={options}
      cur={sa.cur}
    />
  );
}
