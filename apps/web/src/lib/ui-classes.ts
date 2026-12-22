/**
 * 冷灰输入件与小按钮共通类串（案头壳稿设计系统，首页风格词汇的单源）
 *
 * 输入框 / 文本域 / 小按钮的配色 + 状态链（几何 padding 由各使用处自带，
 * 避免与共通链冲突）。导入向导页起抽出单源，各页复用同一串——各页各写一份会随调色漂移。
 */

/** 输入件共通类串（与 Tailwind 类拼接使用：`${INPUT_CLS} w-full px-3 py-2`）。
 *  字号/行高刻意不含：与消费点的排版覆盖（text-base 等）同权重会打架，胜负
 *  取决于 Tailwind 生成顺序；字号由各处显式声明——常态 text-body-sm，
 *  手机主要打字面 text-base（iOS Safari 聚焦 <16px 会整页放大） */
export const INPUT_CLS =
  'rounded-sm bg-surface-container-low text-on-surface placeholder:text-outline focus:bg-surface-container focus:outline-none focus:ring-1 focus:ring-shell-seal';

/** 文字链接命中区补足（WCAG 2.2 AA 2.5.8：触控目标 ≥ 24×24）：排版上不宜增高行高的文字链接本身
 *  高约 22px，用 ::before 上下各外扩 2px——视觉不变，命中区达标。元素自身不能是 overflow:hidden
 *  （否则外扩部分被裁掉）；::before 不改变 getBoundingClientRect，量命中区要把它算进去 */
export const LINK_HIT_24 = 'relative before:absolute before:inset-x-0 before:-top-0.5 before:-bottom-0.5';

/** 小号主按钮类串（深朱实底；一张卡内至多一个主操作——「生成」「保存」「我掌握了」） */
export const PRIMARY_BTN_SM =
  'flex items-center gap-1 rounded-sm bg-shell-seal px-2.5 py-1 text-label-md text-on-shell-seal shadow-sm transition-colors hover:bg-primary disabled:opacity-40';

/** 小号次按钮类串（压印底；卡内次要操作与「进行中」示忙态） */
export const SECONDARY_BTN_SM =
  'flex items-center gap-1 rounded-sm bg-surface-container px-2.5 py-1 text-label-md text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40';

/** 小号描边朱按钮类串（AI 类动作：去原声 / AI 点拨——悬停反白为深朱实底） */
export const OUTLINE_SEAL_BTN_SM =
  'flex items-center gap-1 rounded-sm border border-shell-seal/40 px-2.5 py-1 text-label-md text-shell-seal transition-colors hover:bg-shell-seal hover:text-on-shell-seal disabled:opacity-40';

/**
 * 词产物「生成 / 重新生成」键的类串（词藏深学卡与 AI 笔记、手册词源卡与辨析卡
 * 四处同构）：尚无产物 = 主按钮；已有产物或生成进行中 = 次按钮
 * @param hasData 已有产物
 * @param pending 生成进行中
 */
export function genBtnCls(hasData: boolean, pending: boolean): string {
  return pending || hasData ? SECONDARY_BTN_SM : PRIMARY_BTN_SM;
}
