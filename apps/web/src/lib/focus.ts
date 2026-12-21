/**
 * 模态焦点陷阱共用工具（客户端）
 *
 * ConfirmDialog 卡片与 MobileSearch 全屏浮层两个焦点陷阱共用单源——
 * 此前两份手抄选择器已在 disable 语义上漂移：一份不排禁用钮会把焦点
 * 递给不可聚焦元素，另一份排了则陷阱少元素。
 */

/** 「可聚焦元素」选择器（排禁用态与不可聚焦形态：hidden 输入、tabindex=-1
 *  ——原生可聚焦元素带 -1 时仍会经标签分支入选，成为不可达的首尾锚点让
 *  Tab 逃出陷阱，故每个分支都排；非空但不可聚焦的集合会让首尾锚点
 *  focus() 落空、Tab 循环失效） */
export const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not([tabindex="-1"])',
  '[href]:not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex^="-"])',
].join(', ');

/**
 * 模态内 Tab 焦点陷阱（新弹窗直接调用，不再各抄一份环绕逻辑）：焦点在卡内可聚焦
 * 元素间环绕，不落到被遮罩挡住的背景上。卡内无可聚焦元素（如进行中按钮全禁用）时把
 * 焦点锚在卡片自身——卡片须带 tabIndex=-1 才可编程聚焦
 * @param card 弹窗卡元素（null 时不动）
 * @param e    键盘事件（仅处理 Tab 键；需要环绕或锚定时已 preventDefault）
 */
export function trapTabWithin(card: HTMLElement | null, e: KeyboardEvent): void {
  if (e.key !== 'Tab' || !card) return;
  const focusables = card.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (!first || !last) {
    e.preventDefault();
    card.focus();
    return;
  }
  const active = document.activeElement;
  /* 焦点在卡外（body / 被禁用钮）或卡身（点了正文等非交互区）：无条件拉回首 / 末元素 */
  if (active === card || !card.contains(active)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
    return;
  }
  if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  } else if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  }
}
