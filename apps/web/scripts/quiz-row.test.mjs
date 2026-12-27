/**
 * lib/quiz-row（错题行的容错取值）单测（node:test，零依赖；由 pnpm --filter @pinglc/web test 执行）
 *
 * 被测模块零运行时依赖，靠 Node 的类型擦除直接 import。类型擦除自 Node 22.18 起默认开启；
 * 更老的 22.x 上整组用例跳过（而不是把门禁搞红）——那时这些逻辑只能靠页面冒烟兜底。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

const typescriptSupported = process.features.typescript !== false && process.features.typescript !== undefined;
const skipReason = '需要 Node ≥ 22.18（默认开启类型擦除）才能直接 import .ts';

/** 三种题型的合规题目（照 zod 契约的形态手写；字段取值刻意互不相同，便于发现张冠李戴） */
const CHOICE = { type: 'choice', stem: 'choice stem', options: ['opt0', 'opt1', 'opt2', 'opt3'], answer: 2, explanation: 'choice explanation' };
const CLOZE = { type: 'cloze', sentence: 'cloze ___ sentence', answer: 'cloze answer', explanation: 'cloze explanation' };
const QA = { type: 'qa', question: 'qa question', referenceAnswer: 'qa reference' };

test('合规题目：题面 / 参考答案 / 解析 / 题型标签各取其字段', { skip: typescriptSupported ? false : skipReason }, async () => {
  const { quizAnswer, quizExplanation, quizStem, quizTypeLabel } = await import('../src/lib/quiz-row.ts');
  assert.equal(quizStem(CHOICE), 'choice stem');
  assert.equal(quizStem(CLOZE), 'cloze ___ sentence');
  assert.equal(quizStem(QA), 'qa question');
  assert.equal(quizAnswer(CHOICE), 'opt2');
  assert.equal(quizAnswer(CLOZE), 'cloze answer');
  assert.equal(quizAnswer(QA), 'qa reference');
  assert.equal(quizExplanation(CHOICE), 'choice explanation');
  assert.equal(quizExplanation(QA), '');
  assert.deepEqual([quizTypeLabel('choice'), quizTypeLabel('cloze'), quizTypeLabel('qa')], ['选择', '填空', '问答']);
  assert.equal(quizTypeLabel('listen'), 'listen', '未知题型原样返回');
  // 原型链上的键：拿普通对象查表会把函数查出来并被塞进 JSX
  for (const type of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    assert.equal(quizTypeLabel(type), type, `题型 ${type} 应原样返回字符串`);
  }
});

test('题目不是对象（null / 字符串 / 数字 / 数组）：一律空串，不抛错', { skip: typescriptSupported ? false : skipReason }, async () => {
  const { quizAnswer, quizExplanation, quizStem } = await import('../src/lib/quiz-row.ts');
  for (const q of [null, undefined, 'just a string', 42, [], true]) {
    for (const [name, pick] of [['quizStem', quizStem], ['quizAnswer', quizAnswer], ['quizExplanation', quizExplanation]]) {
      assert.equal(pick(q), '', `${name}(${String(q)}) 应为空串`);
    }
  }
});

test('题型与字段对不上：题面依次回落到另外两个字段', { skip: typescriptSupported ? false : skipReason }, async () => {
  const { quizStem } = await import('../src/lib/quiz-row.ts');
  assert.equal(quizStem({ type: 'choice', sentence: 'legacy' }), 'legacy', '选择题却只有 sentence');
  assert.equal(quizStem({ type: 'cloze', stem: 'cloze with stem only' }), 'cloze with stem only', '填空题却只有 stem');
  assert.equal(quizStem({ type: 'listen', stem: 'unknown type' }), 'unknown type', '题型不在契约内');
  assert.equal(quizStem({ type: 'choice', stem: '', sentence: 'fallback' }), 'fallback', '空串不算取到');
  assert.equal(quizStem({ type: 'choice', stem: 123, options: [] }), '', '题面字段不是字符串');
  assert.equal(quizStem({}), '');
});

test('题型是原型链上的键：题面 / 参考答案 / 解析都不受影响', { skip: typescriptSupported ? false : skipReason }, async () => {
  const { quizAnswer, quizExplanation, quizStem } = await import('../src/lib/quiz-row.ts');
  assert.equal(quizStem({ type: 'constructor', stem: 's' }), 's');
  assert.equal(quizAnswer({ type: 'constructor', options: ['a'], answer: 0, referenceAnswer: 'r' }), 'r');
  assert.equal(quizExplanation({ type: 'toString', explanation: 'e' }), 'e');
});

test('参考答案的脏行容错：选项不是数组 / 下标越界 / 值不是字符串 / 题型不认识', { skip: typescriptSupported ? false : skipReason }, async () => {
  const { quizAnswer } = await import('../src/lib/quiz-row.ts');
  assert.equal(quizAnswer({ type: 'choice', options: 'not an array', answer: 0 }), '');
  assert.equal(quizAnswer({ type: 'choice', options: ['only', 'two'], answer: 5 }), '');
  assert.equal(quizAnswer({ type: 'choice', options: [7, 8], answer: 0 }), '', '选项不是字符串');
  assert.equal(quizAnswer({ type: 'choice', options: ['x'], answer: 'not an index' }), '');
  assert.equal(quizAnswer({ type: 'choice' }), '', '选择题没有 options');
  assert.equal(quizAnswer({ type: 'cloze', answer: { word: 'x' } }), '', '填空答案不是字符串');
  assert.equal(quizAnswer({ type: 'qa', referenceAnswer: 0 }), '');
  assert.equal(quizAnswer({ type: 'listen', referenceAnswer: 'x' }), 'x', '未知题型按问答题的取法兜底');
});

test('解析：没有 / 不是字符串 / 空串都给空串', { skip: typescriptSupported ? false : skipReason }, async () => {
  const { quizExplanation } = await import('../src/lib/quiz-row.ts');
  assert.equal(quizExplanation({ explanation: 'why' }), 'why');
  for (const q of [{}, { explanation: 3 }, { explanation: '' }, { explanation: null }]) {
    assert.equal(quizExplanation(q), '', JSON.stringify(q));
  }
});
