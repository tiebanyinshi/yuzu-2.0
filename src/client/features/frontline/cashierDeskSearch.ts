// 收银台命令栏的输入框（从 CashierDeskPage.tsx 拆出来：页面不超过 1500 行，docs/GOVERNANCE.md）：
// 敲字（就地问一句、收款、「/」命令、项目、牌号各走各的）与输入框里的按键；全页按键在页面的 effect 里。
// 每次渲染拿此刻的状态现做一份（同 cashierDeskCommands）。
import type { ChangeEvent, Dispatch, KeyboardEvent as ReactKeyboardEvent, RefObject, SetStateAction } from 'react';
import { normalizeTagCode, type BoardTag, type VisitDetail } from '@shared/frontdesk';
import type { CheckoutDetail } from '@shared/checkout';
import type { ServiceItem } from '@shared/types';
import { composing } from '../../lib/keymap';
import type { useToast } from '../../components/Toast';
import type { useAskPick } from './cashierDeskCard';
import type { TagPick } from './cashierDeskPick';
import type { useCmdSearch } from './cashierDeskQuickbar';
import type { Ask, MidTab, PayStep, payMethodsOf } from './cashierDeskModel';
import { freshTag, goTable, tagOrTable, type DeskBoard } from './cashierDeskTables';

type Set<T> = Dispatch<SetStateAction<T>>;
type CmdSearch = ReturnType<typeof useCmdSearch>;

/** 输入框要的状态与动作（页面每次渲染现传，分三组）：就地问一句与收款 */
type AskPay = {
  ask: Ask | null;
  askPick: ReturnType<typeof useAskPick>;
  askDone: (value: string | null) => void;
  askEnter: () => void;
  setAskText: Set<string>;
  setAskCur: Set<number>;
  paying: boolean;
  payStep: PayStep | null;
  payMs: ReturnType<typeof payMethodsOf>;
  payIdx: number;
  setPayM: Set<number | null>;
  setPayText: Set<string>;
  payGo: () => void;
  payEsc: () => void;
};

/** 「/」命令与项目搜索 */
type CmdItem = {
  cmd: string;
  setCmd: Set<string>;
  cmdMatches: CmdSearch['cmdMatches'];
  setCmdCur: CmdSearch['setCmdCur'];
  cmdPick: CmdSearch['cmdPick'];
  runCmd: (id: string) => void;
  itemQ: string;
  setItemQ: Set<string>;
  setItemCur: Set<number>;
  itemPick: ServiceItem | undefined;
  itemMatches: readonly ServiceItem[];
  addItem: (i: ServiceItem) => Promise<unknown>;
};

/** 牌号：开牌、结账中加牌、速查 */
type TagNav = {
  q: string;
  setQ: Set<string>;
  /** 敲的牌号对上哪几张、选中哪张 */
  tagPick: TagPick;
  /** 手牌板：没取回来时是空的，不能据此说「没有牌号」（#537 P2）；没对上时当场再取一次（freshTag） */
  board: DeskBoard;
  histRows: readonly { tagCodes: readonly string[] }[];
  v: VisitDetail | null | undefined;
  open: boolean;
  result: CheckoutDetail | null;
  addScanned: (t: BoardTag) => void;
  openTag: (t: BoardTag) => void;
  setLookup: Set<string | null>;
  setRiskOnly: Set<boolean>;
  goTab: (k: MidTab) => void;
  toast: ReturnType<typeof useToast>;
  inputRef: RefObject<HTMLInputElement | null>;
  navigate: (to: string) => unknown;
};

export function deskSearchHandlers(a: AskPay, b: CmdItem, c: TagNav) {
  const { ask, askPick, askDone, askEnter, setAskText, setAskCur, paying, payStep, payMs, payIdx, setPayM, setPayText, payGo, payEsc } = a;
  const { cmd, setCmd, cmdMatches, setCmdCur, cmdPick, runCmd, itemQ, setItemQ, setItemCur, itemPick, itemMatches, addItem } = b;
  const { q, setQ, tagPick, board, histRows, v, open, result, addScanned, openTag, setLookup, setRiskOnly, goTab, toast, inputRef, navigate } = c;
  const { matches, primary, opening } = tagPick;
  const tags = board.data?.tags ?? [];
  /** 敲字：就地问一句、收款、「/」命令、项目、牌号，各走各的 */
  const onSearchChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (ask) {
      const t = e.target.value;
      askPick.current!.cancel();
      // 有选项时敲一个数字就是选那一项（等一下再选，见 askPick）；别的字是自己敲内容
      if (ask.options?.length && /^[1-9]$/.test(t) && ask.options[Number(t) - 1]) {
        const value = ask.options[Number(t) - 1]!.value;
        askPick.current!.schedule(() => askDone(value));
      }
      setAskText(t.slice(0, 200));
      return;
    }
    if (paying) {
      setPayText(e.target.value.replace(/[^0-9A-Za-z. ]/g, '').slice(0, 40)); // 放到 40 位：超过 32 位的交易号回车时明说不收，不悄悄截掉（前台体验 08）
      return;
    }
    if (e.target.value.startsWith('/')) {
      setCmd(e.target.value.slice(0, 12));
      setCmdCur(0);
      setQ('');
      return;
    }
    setCmd('');
    // 打开着手牌、敲的不带数字：当项目搜（照 demo）；带数字的照旧当牌号
    if (v && open && e.target.value.trim() && !/\d/.test(e.target.value)) {
      setItemQ(e.target.value.slice(0, 20));
      setItemCur(0);
      setQ('');
      return;
    }
    setItemQ('');
    setQ(normalizeTagCode(e.target.value));
    // 结账中删字、敲数字都不退出这一组（需求方 2026-12-01）：敲的牌号回车加进这次结账；退出只有 Esc 按两次
  };
  /** 对上了手牌：↓ 选过的直接用；只是末位对得上、敲的又是一张有客人的桌，按桌号走（cashierDeskTables.ts） */
  const byTag = (t: BoardTag, go: (t: BoardTag) => void) => (matches.indexOf(t) > 0 ? go(t) : void tagOrTable(q, t, { navigate, toast, asTag: () => go(t) }));
  /** 输入框里的按键 */
  const onSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (/^F\d+$/.test(e.key) || composing(e.nativeEvent)) return;
    // 按住回车不放的连发不算（SY1）：核对清单停够了也不会被按住的那一下结掉；读卡器、扫码枪的回车不是连发
    if (e.key === 'Enter' && e.nativeEvent.repeat) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (ask) {
      if (e.key === 'Enter') {
        if (!askPick.current!.flush()) askEnter();
      } else if (e.key === 'Escape') askDone(null);
      else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && ask.options?.length) setAskCur((c) => (c + (e.key === 'ArrowDown' ? 1 : ask.options!.length - 1)) % ask.options!.length);
      else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (paying) {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        payGo();
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !payStep) {
        e.preventDefault();
        e.stopPropagation();
        setPayM(payMs.step(payIdx, e.key === 'ArrowDown' ? 1 : -1));
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        payEsc();
      }
      return;
    }
    if (itemQ) {
      if (e.key === 'Enter') {
        if (itemPick) void addItem(itemPick);
        else toast({ tone: 'error', title: `没有叫「${itemQ}」的项目`, body: '换个名字或拼音首字母；要手动输金额的进补单台' });
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && itemMatches.length)
        setItemCur((c) => (Math.min(c, itemMatches.length - 1) + (e.key === 'ArrowDown' ? 1 : itemMatches.length - 1)) % itemMatches.length);
      else if (e.key === 'Escape') setItemQ('');
      else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (cmd) {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        inputRef.current?.blur();
        if (cmdPick) runCmd(cmdPick.id);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setCmdCur((c) => (cmdMatches.length ? (Math.min(c, cmdMatches.length - 1) + (e.key === 'ArrowDown' ? 1 : cmdMatches.length - 1)) % cmdMatches.length : 0));
      } else if (e.key === 'Escape') setCmd('');
      return;
    }
    if (e.key === 'Enter' && q) {
      e.preventDefault();
      e.stopPropagation();
      // 收银台刚打开、手牌板还没取回来：先别下结论（原来报「没有牌号」，取回来又要再按一次回车，#537 P2）；敲的字留着
      if (!board.data) return void toast({ tone: 'info', title: '手牌还在取', body: `取回来以后再按一次回车打开「${q}」` });
      if (!primary && matches.length) return void toast({ tone: 'info', title: '刚才选中的那张已经不在店了', body: '按 ↑ ↓ 选好再按一次' });
      if (v && open && !result) {
        if (primary) byTag(primary, addScanned);
        else if (tags.some((x) => x.code === q))
          void freshTag(board, q).then((f) => (f ? addScanned(f) : toast({ tone: 'error', title: `在店的手牌里没有「${q}」`, body: '这一组照旧在结账；放下这组按两次 Esc' })));
        else void goTable(q, { navigate, toast, none: { title: `在店的手牌里没有「${q}」`, body: '这一组照旧在结账；放下这组按两次 Esc' } });
        setQ('');
        return;
      }
      if (primary) byTag(primary, openTag);
      else if (tags.some((t) => t.code === q) || histRows.some((h) => h.tagCodes.includes(q))) {
        const code = q;
        setRiskOnly(false);
        setQ('');
        goTab('lines');
        inputRef.current?.blur();
        const mine = opening.take();
        void freshTag(board, code).then((f) => mine() && (f ? openTag(f) : setLookup(code)));
      } else void goTable(q, { navigate, toast, none: { title: `没有牌号「${q}」`, body: '在店的、空着的、今天结过账的手牌里都没有' } });
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !q && v && open) {
      // 结账中输入框空着：↑↓ 选明细（含门票），和焦点不在输入框时一样
      e.preventDefault();
      inputRef.current?.blur();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: e.key }));
    } else if (e.key === 'ArrowDown' && matches.length) {
      e.preventDefault();
      tagPick.move(1);
    } else if (e.key === 'ArrowUp' && matches.length) {
      e.preventDefault();
      tagPick.move(-1);
    } else if (e.key === 'Escape') {
      setQ('');
      inputRef.current?.blur();
    }
  };
  return { onSearchChange, onSearchKeyDown };
}
