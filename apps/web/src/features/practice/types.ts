/**
 * 测练域共享的接口类型（仅 web 侧使用；将来移动端复用时再上移 @pinglc/core）
 */

import type { QuizQuestion } from '@/lib/quiz';

/** 错题形态（GET /api/materials/[id]/quiz/attempt 的 wrong 元素；材料页测验页签与演练场页共用） */
export interface WrongDTO {
  id: number;
  /** 题型，取 lib/quiz 的 zod 契约（同源，schema 改题型时这里跟着报错） */
  type: QuizQuestion['type'];
  /** 题目原文，同上取 zod 契约 */
  question: QuizQuestion;
  userAnswer: string | null;
  createdAt: string;
}
