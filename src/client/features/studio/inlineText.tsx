// 画布上直接改字的小窗（8.4.x 品牌部《电子菜单工作台需求汇总》第 2 条，docs/STUDIO_DEVICE.md）：
// 双击画布上的一段字（或刚从左边「插入 → 文字」加上的那段），在它下面（放不下时在上面）弹一个小窗，中文、英文两格，
// 打一个字画布上跟着变（与右边的文字框改的是同一份，撤销一步回到改之前）；Esc、⌘/Ctrl+Enter 或点别处收起。

import { useEffect, useRef } from 'react';
import type { StudioNode } from '@shared/studio';
import type { Box } from './model';

type TextNode = Extract<StudioNode, { type: 'text' }>;

/** 小窗多高（定位用的估计；放不下时翻到字的上面） */
const EDITOR_H = 168;

export function InlineTextEditor({
  node,
  box,
  scale,
  areaH,
  lang,
  onText,
  onDone,
}: {
  node: TextNode;
  /** 这段字在画布上的框（设计稿像素） */
  box: Box;
  scale: number;
  /** 画布有多高（屏幕像素） */
  areaH: number;
  lang: 'zh' | 'en';
  onText: (text: { zh: string; en: string }) => void;
  onDone: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const zhRef = useRef<HTMLTextAreaElement>(null);
  const enRef = useRef<HTMLTextAreaElement>(null);
  // 打开时把光标放进现在看的那种语言；示例字整段选中，直接打就换掉
  useEffect(() => {
    const el = lang === 'en' ? enRef.current : zhRef.current;
    el?.focus();
    el?.select();
    // 只在打开（换了一段字）时
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id]);
  const below = (box.y + box.h) * scale + 28;
  const top = below + EDITOR_H > areaH && box.y * scale - EDITOR_H - 8 > 0 ? box.y * scale - EDITOR_H - 8 : below;
  const keys = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      onDone();
    }
  };
  return (
    <div
      ref={ref}
      className="pointer-events-auto absolute z-20 w-72 rounded-lg border border-pine bg-white p-2 shadow-lg"
      style={{ left: Math.max(0, box.x * scale), top }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        if (!ref.current?.contains(e.relatedTarget as Node | null)) onDone();
      }}
      data-testid="studio-inline-text"
    >
      <textarea
        ref={zhRef}
        className="h-16 w-full resize-none rounded-md border border-line px-2 py-1 text-[13px] text-ink outline-none focus:border-pine"
        value={node.text.zh}
        maxLength={2000}
        placeholder="中文"
        onChange={(e) => onText({ ...node.text, zh: e.target.value })}
        onKeyDown={keys}
        data-testid="studio-inline-zh"
      />
      <textarea
        ref={enRef}
        className="mt-1 h-12 w-full resize-none rounded-md border border-line px-2 py-1 text-[13px] text-ink outline-none focus:border-pine"
        value={node.text.en}
        maxLength={2000}
        placeholder="English（切到 EN 时显示；不填就显示中文）"
        onChange={(e) => onText({ ...node.text, en: e.target.value })}
        onKeyDown={keys}
        data-testid="studio-inline-en"
      />
      <div className="mt-1 flex items-center justify-between text-[12px] text-ink-3">
        <span>改完按 Esc 或点别处；字的样子在右边改</span>
        <button type="button" className="rounded bg-pine px-2 py-0.5 text-white" onClick={onDone} data-testid="studio-inline-done">
          好了
        </button>
      </div>
    </div>
  );
}
