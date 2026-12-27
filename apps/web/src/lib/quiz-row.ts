/**
 * 测练域「错题行」的容错取值：题型标签、题面、参考答案、解析
 *
 * 为什么单独成模块：错题行（quiz_attempts.question_json）是库里的原始 JSON，接口原样回传、不做校验。
 * 历史 / 手工改动 / 损坏的行可能题型不在契约内、字段与题型对不上、字段不是字符串，甚至整个题目不是对象。
 * 渲染与判分接口一律经这里取值：只认字符串，取不到给空串——脏行最多显示得不完整，不会炸掉整页。
 * 零运行时依赖（只以类型方式引用 lib/quiz 的契约），所以能被 node:test 直接 import 来测。
 */

import type { QuizQuestion } from './quiz';

/**
 * 题型中文标签（测验错题面板与演练场错题条目共用的单一出处）。
 * 字面量经 satisfies 保住「契约里的每种题型都有登记」，再转成 Map 查表（原因见 quizTypeLabel）
 */
const QUIZ_TYPE_LABEL = new Map<string, string>(
  Object.entries({
    choice: '选择',
    cloze: '填空',
    qa: '问答',
  } satisfies Record<QuizQuestion['type'], string>)
);

/**
 * 题型 → 中文标签（未知题型原样返回，不嵌套三元）
 *
 * 用 Map 而不是普通对象：题型来自库里未校验的字符串，拿 'constructor' / 'toString' 这类键去查普通对象，
 * 会把原型链上的函数查出来并被塞进 JSX（渲染即抛错）；Map 查不到就是 undefined
 * @param type 题型（choice / cloze / qa）
 * @returns 题型标签；不认识的题型原样返回
 */
export function quizTypeLabel(type: string): string {
  return QUIZ_TYPE_LABEL.get(type) ?? type;
}

/**
 * 各题型的题面字段。键的类型写成 string：运行时题型可能不在契约内（见 quizStem），查不到就是 undefined；
 * satisfies 保住「契约里的每种题型都有登记」——schema 加题型而漏登记这里会报编译错。
 * 这里用普通对象无妨：查出来的值只当键去 row 上取字段（查到函数也取不到东西），不会被渲染
 */
const QUIZ_STEM_FIELD: Record<string, 'stem' | 'sentence' | 'question'> = {
  choice: 'stem',
  cloze: 'sentence',
  qa: 'question',
} satisfies Record<QuizQuestion['type'], 'stem' | 'sentence' | 'question'>;

/**
 * 题目对象的宽松形态：合规数据即 QuizQuestion；字段全可选、取值放宽到 unknown，是为容纳与契约不符的脏行
 */
type QuizRow = {
  type?: string;
  stem?: string;
  sentence?: string;
  question?: string;
  answer?: unknown;
  options?: unknown;
  referenceAnswer?: unknown;
  explanation?: unknown;
};

/**
 * 把题目当作宽松形态读取：不是对象（null / 字符串 / 数字……）时当作没有任何字段
 * @param q 题目（错题行的 question 字段，未校验）
 * @returns 题目对象自身的字段
 */
const asRow = (q: unknown): QuizRow => (typeof q === 'object' && q !== null ? (q as QuizRow) : {});

/**
 * 取非空字符串；其余类型（数字、对象、空串、undefined……）一律给空串
 * @param v 题目里的某个字段
 * @returns 该字段的字符串值，不是非空字符串则为空串
 */
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * 题面：按题型取对应字段（测验题干渲染与演练场错题条目共用的单一出处，不嵌套三元）
 *
 * 脏行可能题型与字段对不上，甚至题型不在契约内。所以按题型取不到时依次回落到另外两个字段，
 * 只认非空字符串，都没有给空串——既不出 undefined，也不把对象 / 数字塞进 JSX（那会炸掉整页）
 * @param q 题目；可以是任何值（损坏的行连对象都不是，按空题面处理）
 * @returns 题面
 */
export function quizStem(q: unknown): string {
  const row = asRow(q);
  const byType = QUIZ_STEM_FIELD[row.type ?? ''];
  return [byType ? row[byType] : undefined, row.stem, row.sentence, row.question].find((v) => text(v)) ?? '';
}

/**
 * 参考答案：选择题取正确选项，填空题取挖掉的词，问答题取参考答案
 * （判分接口回传的 reference 与错题面板的「正确答案」共用，不嵌套三元）
 *
 * 容错口径同 quizStem：题型不认识、选项不是数组、下标越界、值不是字符串，都给空串
 * @param q 题目（可以是任何值）
 * @returns 参考答案
 */
export function quizAnswer(q: unknown): string {
  const row = asRow(q);
  if (row.type === 'choice') {
    return text(Array.isArray(row.options) ? row.options[row.answer as number] : undefined);
  }
  return text(row.type === 'cloze' ? row.answer : row.referenceAnswer);
}

/**
 * 解析：没有、或不是非空字符串，都给空串（调用方按空串决定不渲染这一行）
 * @param q 题目（可以是任何值）
 * @returns 解析
 */
export function quizExplanation(q: unknown): string {
  return text(asRow(q).explanation);
}
