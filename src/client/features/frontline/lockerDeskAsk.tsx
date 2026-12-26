/**
 * 柜况新版「就地问一句」里写原因的那几问（锁定、解锁、报修、修好了、暂停、恢复、开柜、写卡、清卡、释放手机柜；需求方第 5 条 B：都写原因）。
 * 共用的 useAsk 有选项时敲一个数字就选那一项；写原因照 demo（原型 wkKey）改成：框里只有 1 位数字再回车才算选常用原因，
 * 别的字都当原因（「12 点的客人说打不开」不会被 1 选走）；空着回车提示一句，不默认选第 1 项（先用 ↑↓ 动过的选高亮的那一项）。
 * 选项自己记、自己画，见 deskOwnAsk.tsx。
 */
import { Kbd } from '../../components/ui';
import { AskPanel, type useAsk } from './deskKit';
import { OwnAskPanel, useOwnAsk } from './deskOwnAsk';
import { reasonEnter } from './lockerDeskModel';

type Kit = ReturnType<typeof useAsk>;
export interface ReasonSpec {
  title: string;
  /** 写在「写原因」前面的一句（例如「锁的原因：……」「柜里有客人」） */
  pre?: string;
  options: readonly string[];
}

export function useReasonAsk(kit: Kit, hint: (text: string) => void) {
  const { live, cur, askOwn, onKey } = useOwnAsk<{ options: readonly string[] }>(kit, (s, at) => {
    const r = reasonEnter(kit.text, at, s.options);
    if (r.kind === 'hint') hint(r.text);
    else kit.done(r.value);
  });

  /** 问原因：回车给原因（2–100 字），Esc 给 null */
  const askReason = (a: ReasonSpec) => {
    const n = a.options.length;
    return askOwn(
      { options: a.options },
      {
        title: a.title,
        prompt: `${a.pre ? `${a.pre} ` : ''}写原因：${n ? `输数字（${n === 1 ? '1' : `1–${n}`}）回车选常用的，或` : ''}在下面输入框打字回车`,
        placeholder: n ? '输数字回车选常用的，或打字写原因（2–100 字）回车' : '写原因（2–100 字）回车',
      },
    );
  };
  return { live, cur, askReason, onKey };
}

/** 问一句的那一块：写原因的自己画（光标一开始不落在选项上，数字要回车才算），别的照共用的 AskPanel */
export function LockerAskPanel({ kit, ra }: { kit: Kit; ra: ReturnType<typeof useReasonAsk> }) {
  if (!ra.live) return <AskPanel kit={kit} />;
  return (
    <OwnAskPanel
      kit={kit}
      mode="reason"
      tip={
        <>
          输数字再 <Kbd>Enter</Kbd> 选
        </>
      }
      options={ra.live.options.map((o) => ({ label: o, value: o }))}
      cur={ra.cur}
      option={(o) => <span className="font-semibold">{o.label}</span>}
    />
  );
}
