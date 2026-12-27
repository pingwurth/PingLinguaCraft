/**
 * scripts/lib.sh 里「这个进程还在不在」这条线的 shell 级测试
 * （pid_running / alive_pid / service_pid / wait_service；node:test，零依赖；由 pnpm --filter @pinglc/web test 执行）
 *
 * 为什么值得测：这套脚本处处靠 PID 文件判断服务在不在——等就绪、判「已在运行」、status、启动失败后的清理。
 * 服务退出之后、父进程回收之前的那一小段里它是个僵尸：kill -0 仍然成功，只看 kill -0 会把一个已经退出的服务
 * 当成还在——等就绪的把时限等满，PID 文件被当成线索留着，还报一条对不上事实的「命令行不匹配」。
 * 僵尸手工造不出来（要一个不回收子进程的父进程），所以在这里造（lib-test-helpers.mjs 的 startZombie）。
 * 做法：起 bash source 真实的 lib.sh 调函数，对照组是 ps；被查的只有本文件自己拉起的进程。
 * 僵尸相关的三条只在 Linux 上跑：pid_running 靠 ps 报出的 Z 判僵尸，别的平台 ps 报不出状态时它退回只看
 * kill -0（僵尸算还在），那不是回归，是设计如此。
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SKIP_OFF_LINUX, freePort, psState, runLib, startZombie, writePid } from './lib-test-helpers.mjs';

/** 毫秒。「立刻返回」指远小于给定的时限（时限给的 30 秒，等满的话不会低于它） */
const QUICK_MS = 5_000;

/**
 * 建一个放 PID 文件的临时目录（用例收尾时删掉）
 * @returns {string}
 */
const tmpDir = () => mkdtempSync(join(tmpdir(), 'pinglc-lib-pid-'));

test('pid_running / alive_pid：还活着的进程算在、输出它的 PID；已经不在的算不在、失效文件顺手清掉', () => {
  const dir = tmpDir();
  const sleeper = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    // 入参不是正整数一律当「不在」：0 最危险，kill -0 0 查的是调用方自己的进程组，恒真
    for (const value of ['0', '', '-1', 'abc', '1x']) {
      assert.equal(runLib('pid_running "$1"', value).status, 1, `入参 [${value}]`);
    }
    // 一个确实已经不存在的 PID：让它把自己的 PID 写出来后立刻退出，同步等到它被回收
    const dead = Number(spawnSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim());
    assert.equal(runLib('pid_running "$1"', String(sleeper.pid)).status, 0, '活着的进程 → 在');
    assert.equal(runLib('pid_running "$1"', String(dead)).status, 1, '已经不在的进程 → 不在');

    const pidfile = join(dir, 'a.pid');
    writePid(pidfile, sleeper.pid);
    assert.equal(runLib('alive_pid "$1"', pidfile).out, String(sleeper.pid), 'PID 文件指向活着的进程 → 输出它');
    assert.equal(existsSync(pidfile), true, '还活着，PID 文件不能动');
    writePid(pidfile, dead);
    assert.equal(runLib('alive_pid "$1"', pidfile).out, '', 'PID 文件指向已经不在的进程 → 不输出');
    assert.equal(existsSync(pidfile), false, '失效的 PID 文件顺手清掉');
  } finally {
    sleeper.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('alive_pid：PID 文件指向僵尸 → 不算在；keep=0 清掉文件，keep=1 留着', { skip: SKIP_OFF_LINUX }, async () => {
  const { holder, pid } = await startZombie();
  const dir = tmpDir();
  try {
    assert.equal(psState(pid), 'Z', '样本应当是僵尸');
    assert.equal(spawnSync('bash', ['-c', 'kill -0 "$1"', 'bash', String(pid)]).status, 0, '前提：只看 kill -0 会把它算成「还在」');
    const pidfile = join(dir, 'a.pid');
    writePid(pidfile, pid);
    const kept = runLib('alive_pid "$1" 1', pidfile);
    assert.equal(kept.out, '', '已经退出，不算在');
    assert.equal(existsSync(pidfile), true, 'keep=1 只判定、不删文件');
    const dropped = runLib('alive_pid "$1"', pidfile);
    assert.equal(dropped.out, '');
    assert.equal(existsSync(pidfile), false, '进程已经退出，PID 文件描述的是一个并不在跑的服务 → 清掉');
  } finally {
    holder.kill('SIGKILL'); // 父进程一走，僵尸由 init 回收
    rmSync(dir, { recursive: true, force: true });
  }
});

test('service_pid：PID 文件指向僵尸 → 输出空、不报「命令行不匹配」（它不是 PID 复用）', { skip: SKIP_OFF_LINUX }, async () => {
  const { holder, pid } = await startZombie();
  const dir = tmpDir();
  try {
    // 僵尸的命令行是空的，命令行校验不会命中：这里要的是「进程已经不在」先于「像不像本服务」下结论
    const pidfile = join(dir, 'a.pid');
    writePid(pidfile, pid);
    const dropped = runLib('service_pid "$1" "next-server" web', pidfile);
    assert.equal(dropped.out, '', '按「未运行」处理');
    assert.equal(dropped.err, '', `不该有告警（实际输出：${dropped.err}）`);
    assert.equal(existsSync(pidfile), false, '失效的 PID 文件顺手清掉');
    writePid(pidfile, pid);
    const kept = runLib('service_pid "$1" "next-server" web 1', pidfile);
    assert.equal(kept.out, '');
    assert.equal(kept.err, '', `keep=1 也不该有告警（实际输出：${kept.err}）`);
    assert.equal(existsSync(pidfile), true, 'keep=1 只判定、不删文件');
  } finally {
    holder.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wait_service：服务进程已退出、只差父进程回收 → 立刻以 2 返回，不等满时限；失效的 PID 文件顺手清掉', { skip: SKIP_OFF_LINUX }, async () => {
  const { holder, pid } = await startZombie();
  const dir = tmpDir();
  try {
    const pidfile = join(dir, 'service.pid');
    writePid(pidfile, pid);
    const url = `http://127.0.0.1:${await freePort()}`; // 没人监听的端口：只可能靠「进程已退出」这一条返回
    const r = runLib('wait_service "$1" "$2" 30', url, pidfile);
    assert.equal(r.status, 2, `应当报「服务进程已退出」（标准错误：${r.err}）`);
    assert.ok(r.ms < QUICK_MS, `应当在数秒内返回，实际 ${r.ms}ms`);
    assert.equal(existsSync(pidfile), false, '进程已不在，PID 文件应被清掉');
  } finally {
    holder.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});
