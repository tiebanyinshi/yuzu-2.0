// 工作台的键盘焦点（店主 2026-12-19《工作台优化需求》第 6 条「复制之后粘贴无反应」，docs/EMENU_STUDIO_1219.md 第 6 节）。
// 快捷键（复制、粘贴、删除、方向键）在焦点落在输入框里时不接——那时按键是给输入框的。画布的操作层为了拖动会
// preventDefault，浏览器就不把焦点从输入框挪走：在右边改过一个数再点画布上的块，焦点还留在那个输入框里，
// 之后的 Ctrl / ⌘ + C、V、Delete、方向键全落空。所以点画布时自己把焦点放掉。

/** 焦点在能打字的地方（输入框、文本框、下拉、可编辑的块）：这时快捷键不接 */
export const isEditable = (el: Element | null): boolean =>
  !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable);

/** 点画布时把还留在输入框里的焦点放掉（输入框照常收到 blur，改到一半的数照它自己的规矩提交） */
export function releaseFocus(): void {
  const el = document.activeElement;
  if (el instanceof HTMLElement && isEditable(el)) el.blur();
}
