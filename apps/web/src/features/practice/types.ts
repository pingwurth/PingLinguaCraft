/**
 * 测练域共享的接口类型（仅 web 侧使用；将来移动端复用时再上移 @pinglc/core）
 */

/** 错题形态（GET /api/materials/[id]/quiz/attempt 的 wrong 元素；材料页测验页签与演练场页共用） */
export interface WrongDTO {
  id: number;
  /**
   * 题型。接口原样回传库里的 question_type、不做校验，历史行可能不在 zod 契约的取值里——
   * 所以是 string 而不是契约里的字面量联合（显示走 quizTypeLabel，未知题型原样显示）
   */
  type: string;
  /**
   * 题目原文：接口原样回传库里的 JSON、不做校验，所以是 unknown——合规数据即 lib/quiz 的 zod 契约形态，
   * 但脏行可能字段与题型对不上，甚至不是对象。取值一律走 lib/quiz-row 的容错函数（quizStem / quizAnswer /
   * quizExplanation / quizTypeLabel），不要直接读字段
   */
  question: unknown;
  userAnswer: string | null;
  createdAt: string;
}
