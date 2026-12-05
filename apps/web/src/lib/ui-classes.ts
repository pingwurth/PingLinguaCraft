/**
 * 冷灰输入件共通类串（案头壳稿设计系统）
 *
 * 输入框 / 文本域共用的配色 + focus 态链（几何 padding 由各使用处自带，
 * 避免与共通链冲突）。导入向导页起抽出单源，精读页（当前句笔记 / 双语
 * 工坊编辑 / 听写 / 测验）与首页卷内检索复用同一串——各页各写一份会随调色漂移。
 */

/** 输入件共通类串（与 Tailwind 类拼接使用：`${INPUT_CLS} w-full px-3 py-2`）。
 *  字号/行高刻意不含：与消费点的排版覆盖（text-base 等）同权重会打架，胜负
 *  取决于 Tailwind 生成顺序；字号由各处显式声明——常态 text-body-sm，
 *  手机主要打字面 text-base（iOS Safari 聚焦 <16px 会整页放大） */
export const INPUT_CLS =
  'rounded-sm bg-surface-container-low text-on-surface placeholder:text-outline focus:bg-surface-container focus:outline-none focus:ring-1 focus:ring-shell-seal';
