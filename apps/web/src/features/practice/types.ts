/**
 * 测练域共享的接口类型（仅 web 侧使用；将来移动端复用时再上移 @pinglc/core）
 */

import type { QuizQuestion } from '@/lib/quiz';

/** 错题形态（GET /api/materials/[id]/quiz/attempt 的 wrong 元素；材料页测验页签与演练场页共用） */
export interface WrongDTO {
  id: number;
  /**
   * 题型。接口原样回传库里的 question_type、不做校验，历史行可能不在 zod 契约的取值里——
   * 所以是 string 而不是 QuizQuestion['type']（显示走 quizTypeLabel，未知题型原样显示）
   */
  type: string;
  /**
   * 题目原文。合规数据即 zod 契约形态；脏行（库里的原始 JSON，没有校验）只有题面取值由 quizStem 容错，
   * 以下标方式读 options / answer / referenceAnswer 的答案区仍是严格形态
   */
  question: QuizQuestion;
  userAnswer: string | null;
  createdAt: string;
}
