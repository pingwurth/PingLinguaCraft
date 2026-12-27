/**
 * scripts/lib.sh 的 shell 级测试（同目录的 *.test.mjs）共用的部分
 *
 * 为什么存在：lib.sh 在测试里的路径原先在每个测试文件里各写一份（从本目录数三层上去），多一个测试
 * 文件就多一份，lib.sh 挪了位置就得改几处。收在这里，只此一处。
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** 被测的 scripts/lib.sh 的绝对路径 */
export const LIB = fileURLToPath(new URL('../../../scripts/lib.sh', import.meta.url));

/**
 * 起 bash source 真实的 lib.sh，执行一段 shell 片段，同步等它结束
 * @param {string} script   shell 片段（args 是它的 $1、$2…）
 * @param {...string} args  传给片段的位置参数
 * @returns {{ status: number, out: string, err: string, ms: number }} 返回码、去首尾空白的标准输出与
 *   标准错误、耗时毫秒
 * @throws {Error} bash 没起来，或 60 秒内没结束——这两种情况返回码是 null，不能当成「非 0」蒙混过去
 */
export function runLib(script, ...args) {
  const started = Date.now();
  const r = spawnSync('bash', ['-c', 'source "$1"; shift; ' + script, 'bash', LIB, ...args], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (r.status === null) {
    throw new Error(`bash 没起来，或 60 秒内没结束（${r.error ? r.error.message : '超时'}）：${script}`);
  }
  return {
    status: r.status,
    out: (r.stdout ?? '').trim(),
    err: (r.stderr ?? '').trim(),
    ms: Date.now() - started,
  };
}
