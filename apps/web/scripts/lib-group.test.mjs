/**
 * scripts/lib.sh 进程组函数（group_pids / group_alive / group_has_match / kill_group）的 shell 级测试
 * （node:test，零依赖；由 pnpm --filter @pinglc/web test 执行）
 *
 * 为什么值得测：「这一组停了没有」是 stop.sh（web / engine）、start.sh 的启动失败回收、dev-https.sh 共用的判断，
 * 僵尸（已退出、只等父进程回收）不算成员。/proc/<pid>/stat 的解析一旦回退，症状是「白等 10 秒，再报强杀后
 * 仍存活」——手工复现不了（要一个不回收子进程的父进程），所以在这里造得出来。
 * 做法：起 bash source 真实的 lib.sh 调函数，对照组是 ps；被查、被杀的只有本文件自己拉起的进程。
 * 只在 Linux 上跑：这些函数靠 procfs 逐个看成员，别的平台只信 kill -0、分不出僵尸。
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const LIB = fileURLToPath(new URL('../../../scripts/lib.sh', import.meta.url));
const LINUX_ONLY = process.platform === 'linux' ? false : '需要 Linux 的 procfs';
/** 毫秒。「不白等」指远小于 kill_group 等 TERM 的 10 秒 */
const QUICK_MS = 5_000;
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
 * 起 bash source 真实的 lib.sh，执行一段 shell 片段（args 是它的 $1、$2…）
 * @param {string} script   要执行的 shell 片段
 * @param {...string} args  传给片段的位置参数
 * @returns {{ status: number | null, out: string, err: string, ms: number }} 返回码（超时被杀为 null）、
 *   去首尾空白的标准输出与标准错误、耗时毫秒
 */
function lib(script, ...args) {
  const started = Date.now();
  const r = spawnSync('bash', ['-c', 'source "$1"; shift; ' + script, 'bash', LIB, ...args], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  return {
    status: r.status,
    out: (r.stdout ?? '').trim(),
    err: (r.stderr ?? '').trim(),
    ms: Date.now() - started,
  };
}

/**
 * 用 ps 取一个进程组里没被回收的成员 PID（与被测函数无关的对照组，升序）
 * @param {number} pgid 进程组号
 * @returns {number[]}
 */
function psMembers(pgid) {
  const r = spawnSync('ps', ['-eo', 'pid=,pgid=,stat='], { encoding: 'utf8' });
  return (r.stdout ?? '')
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(([pid, group, stat]) => pid && Number(group) === pgid && !stat.startsWith('Z'))
    .map(([pid]) => Number(pid))
    .sort((a, b) => a - b);
}

/**
 * 取一个进程在 ps 眼里的状态首字母（进程不在时为空串）
 * @param {number} pid 进程 PID
 * @returns {string}
 */
function psState(pid) {
  const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  return (r.stdout ?? '').trim().charAt(0);
}

/**
 * 读一个子进程标准输出的第一行（等它写出来）
 * @param {import('node:child_process').ChildProcess} child 已拉起的子进程（stdout 必须是管道）
 * @returns {Promise<number>} 第一行里的数字
 */
function firstNumber(child) {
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
async function until(ok, what) {
  for (let i = 0; i < 250; i += 1) {
    if (ok()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`5 秒内没等到：${what}`);
}

/**
 * 起一个独立的进程组当样本：组长是 bash，comm 故意改成带空格和括号的样子（考的是 /proc/<pid>/stat 的解析：
 * 截到最后一个 ") " 之后才是状态列），另有一个子进程 sleep。末尾的「:」不能省：bash -c 会把最后一条
 * 外部命令直接 exec 掉，组长就不再是 bash、comm 也白改了
 * @returns {Promise<{ pid: number }>} pid 是组长（= 进程组号）
 */
async function startGroup() {
  const child = spawn(
    'setsid',
    ['bash', '-c', 'exec 3>/proc/self/comm; printf "a (b) c" >&3; exec 3>&-; echo $$; sleep 30; :'],
    { stdio: ['ignore', 'pipe', 'ignore'] }
  );
  const pid = await firstNumber(child);
  await until(() => psMembers(pid).length >= 2, '组长拉起 sleep 子进程');
  return { pid };
}

/**
 * 按进程组号杀掉一个样本进程组（整组，连子进程；组已经不在就算了）
 * @param {number} pgid 进程组号
 */
function killGroup(pgid) {
  try {
    process.kill(-pgid, 'SIGKILL');
  } catch {
    // 组里已经没有成员：无事可做
  }
}

/**
 * 造一个「只剩僵尸的进程组」：返回那个僵尸（它自己就是组长）与不回收它的父进程
 * @returns {Promise<{ holder: import('node:child_process').ChildProcess, pid: number }>}
 */
async function startZombie() {
  const holder = spawn(process.execPath, ['-e', ZOMBIE_HOLDER], { stdio: ['ignore', 'pipe', 'ignore'] });
  const pid = await firstNumber(holder);
  await until(() => psState(pid) === 'Z', '子进程退出成僵尸');
  return { holder, pid };
}

test('group_alive：入参不是正整数（0、空串、负数、非数字）一律当「没有这一组」', () => {
  // 0 最危险：kill -0 -- -0 查的是调用方自己的进程组，恒真
  for (const value of ['0', '', '-1', 'abc', '1x']) {
    assert.notEqual(lib('group_alive "$1"', value).status, 0, `入参 [${value}]`);
  }
  assert.equal(lib('group_pids "$1" | wc -l', '0').out, '0', '入参 0 时 group_pids 不该列出任何成员');
});

test('还活着的进程组：成员列得出来、判「还在」、命令行像不像分得开；kill_group 确认退出', { skip: LINUX_ONLY }, async () => {
  const { pid } = await startGroup();
  try {
    assert.deepEqual(
      lib('group_pids "$1" | sort -n', String(pid)).out.split('\n').map(Number),
      psMembers(pid),
      '成员与 ps 一致（组长的 comm 带空格和括号）'
    );
    assert.ok(psMembers(pid).length >= 2, '样本里至少有组长和 sleep 两个成员');
    assert.equal(lib('group_alive "$1"', String(pid)).status, 0);
    assert.equal(lib('group_has_match "$1" sleep', String(pid)).status, 0, '子进程的命令行是 sleep');
    assert.notEqual(lib('group_has_match "$1" uvicorn', String(pid)).status, 0);
    const killed = lib('kill_group "$1"', String(pid));
    assert.equal(killed.status, 0, `确认整组退出才算成功（标准错误：${killed.err}）`);
    assert.ok(killed.ms < QUICK_MS, `TERM 之后就该返回，实际 ${killed.ms}ms`);
    assert.notEqual(lib('group_alive "$1"', String(pid)).status, 0, '整组都已不在');
  } finally {
    killGroup(pid);
  }
});

test('一组只剩僵尸：kill -0 仍算「在」，group_alive 判「已不在」，kill_group 不白等、不报没停掉', { skip: LINUX_ONLY }, async () => {
  const { holder, pid } = await startZombie();
  try {
    assert.equal(psState(pid), 'Z', '样本应当是僵尸（父进程堵着事件循环、没回收它）');
    assert.equal(spawnSync('bash', ['-c', 'kill -0 -- "-$1"', 'bash', String(pid)]).status, 0, '前提：只看 kill -0 会把它算成「还在」');
    assert.equal(lib('group_pids "$1"', String(pid)).out, '', '僵尸不算成员');
    assert.notEqual(lib('group_alive "$1"', String(pid)).status, 0);
    assert.notEqual(lib('group_has_match "$1" sleep', String(pid)).status, 0, '僵尸的命令行是空的');
    const killed = lib('kill_group "$1"', String(pid));
    assert.equal(killed.status, 0, `服务其实早就退了，不该报没停掉（标准错误：${killed.err}）`);
    assert.ok(killed.ms < QUICK_MS, `不该白等到强杀，实际 ${killed.ms}ms`);
  } finally {
    holder.kill('SIGKILL'); // 父进程一走，僵尸由 init 回收
  }
});
