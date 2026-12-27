/**
 * scripts/lib.sh 的 shell 级测试（同目录的 *.test.mjs）共用的部分
 *
 * 为什么存在：lib.sh 在测试里的路径原先在每个测试文件里各写一份（从本目录数三层上去），多一个测试
 * 文件就多一份，lib.sh 挪了位置就得改几处。收在这里，只此一处。
 * 造样本进程的几个函数也在这里：测「进程 / 进程组还在不在」离不开「确实活着」「已经退出」「只剩僵尸」三种样本。
 * 导出一览：
 *   LIB（lib.sh 的路径）、runLib（起 bash source 它再执行一段片段）
 *   造样本 / 对照：freePort（没人监听的端口）、psState（ps 眼里的状态）、writePid（写 PID 文件）、
 *                 BAD_PIDS（非法的 PID / 进程组号样本）、firstNumber / until / startZombie（造一个僵尸）
 *   SKIP_OFF_LINUX（依赖 procfs 或 ps 报得出僵尸状态的用例在别的平台上的跳过理由）
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer as createTcpServer } from 'node:net';
import { fileURLToPath } from 'node:url';

/** 被测的 scripts/lib.sh 的绝对路径 */
export const LIB = fileURLToPath(new URL('../../../scripts/lib.sh', import.meta.url));

/** 依赖 procfs、或 ps 报得出僵尸状态的用例在别的平台上跳过：Linux 上是 false（不跳过） */
export const SKIP_OFF_LINUX = process.platform === 'linux' ? false : '需要 Linux：靠 procfs 或 ps 看进程状态';

/**
 * 往 PID 文件里写一个 PID（内容与 spawn_group 写入的一致：纯数字）
 * @param {string} pidfile PID 文件路径
 * @param {number} pid     进程 PID
 */
export const writePid = (pidfile, pid) => writeFileSync(pidfile, `${pid}\n`);

/**
 * 非法的 PID / 进程组号样本：lib.sh 里对入参做纯数字校验的函数——pid_running、group_alive、group_pids——
 * 对它们一律判「不在 / 没有这一组」。0 最危险：kill -0 0 查的是调用方自己的进程组，恒真；负数会被当成进程组号。
 * alive_pid 不在其列：它的入参是 PID 文件路径，读出内容、去掉空白之后才交给 pid_running（文件里写「 1」会被规整成 1）
 */
export const BAD_PIDS = ['0', '', '-1', 'abc', '1x', ' 1'];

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

/**
 * 取一个当前没人监听的端口：先自己监听拿到端口号，再关掉
 * @returns {Promise<number>}
 */
export const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createTcpServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/**
 * 取一个进程在 ps 眼里的状态首字母（进程不在时为空串）
 * @param {number} pid 进程 PID
 * @returns {string}
 */
export function psState(pid) {
  const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  return (r.stdout ?? '').trim().charAt(0);
}

/**
 * 读一个子进程标准输出的第一行（等它写出来）
 * @param {import('node:child_process').ChildProcess} child 已拉起的子进程（stdout 必须是管道）
 * @returns {Promise<number>} 第一行里的数字
 */
export function firstNumber(child) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const watchdog = setTimeout(() => reject(new Error('子进程 10 秒内没有写出 PID')), 10_000);
    child.once('error', (err) => {
      clearTimeout(watchdog);
      reject(err);
    });
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      if (buf.includes('\n')) {
        clearTimeout(watchdog);
        resolve(Number(buf.split('\n')[0]));
      }
    });
  });
}

/**
 * 轮询等一个条件成立（每 20ms 看一次，最多 5 秒）：拉起的子进程、僵尸都要一点时间才出现
 * @param {() => boolean} ok   条件
 * @param {string} what        等的是什么（超时报错时用）
 * @returns {Promise<void>}
 */
export async function until(ok, what) {
  for (let i = 0; i < 250; i += 1) {
    if (ok()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`5 秒内没等到：${what}`);
}

/**
 * 一个不回收子进程的父进程（另起的 node 进程）：detached 地拉一个马上退出的子进程（独立进程组），
 * 然后把事件循环堵住——libuv 要在事件循环里才回收子进程，堵住期间那个子进程就是僵尸，且是它那一组里唯一的成员。
 * 它的标准输出第一行是那个僵尸的 PID
 */
const ZOMBIE_HOLDER = `
const { spawn } = require('node:child_process');
const child = spawn('sleep', ['0.2'], { detached: true, stdio: 'ignore' });
child.unref();
process.stdout.write(String(child.pid) + '\\n');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
`;

/**
 * 造一个僵尸：它自己就是组长（独立进程组），父进程活着、不回收它。用完把父进程杀掉，僵尸由 init 回收。
 * 没造就先收掉那个父进程再报错
 * @returns {Promise<{ holder: import('node:child_process').ChildProcess, pid: number }>} 僵尸 PID 与它的父进程
 */
export async function startZombie() {
  const holder = spawn(process.execPath, ['-e', ZOMBIE_HOLDER], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const pid = await firstNumber(holder);
    await until(() => psState(pid) === 'Z', '子进程退出成僵尸');
    return { holder, pid };
  } catch (err) {
    holder.kill('SIGKILL');
    throw err;
  }
}
