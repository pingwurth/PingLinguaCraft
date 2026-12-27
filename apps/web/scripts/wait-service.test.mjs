/**
 * scripts/lib.sh 的 wait_service（等服务就绪：端口应答 / 超时 / 服务进程先退出）的 shell 级测试
 * （node:test，零依赖；由 pnpm --filter @pinglc/web test 执行）
 *
 * 为什么值得测：它是 start.sh（engine、web）与 dev-https.sh（上游）三处共用的就绪闸门，返回码 1 与 2
 * 分别决定「报超时」还是「报进程已退出」——分支写反了只会在生产里表现为「进程早就死了还干等 90 秒」。
 * 做法：一个确实会应答的 HTTP 端口、一个确实没人监听的端口、一个确实已退出和一个确实活着的 PID，
 * 起 bash source 真实的 lib.sh，断言返回码与耗时量级。
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const LIB = fileURLToPath(new URL('../../../scripts/lib.sh', import.meta.url));
/** wait_http 有 curl 用 curl，没有则回退 /dev/tcp 连通性探测（一连上就算就绪）——依赖「连上但不应答」的用例只在有 curl 时成立 */
const HAS_CURL = spawnSync('bash', ['-c', 'command -v curl >/dev/null 2>&1']).status === 0;
/** 毫秒；「立刻返回」指远小于给定的时限（时限给的 30 秒，等满的话不会低于它） */
const QUICK_MS = 10_000;

/**
 * 起 bash source 真实的 lib.sh 并调用 wait_service
 * （异步等它退出：应答服务跑在本进程里，同步等会把事件循环堵住、它就永远应答不了）
 * @param {string} url          探测 URL
 * @param {string} pidfile      PID 文件
 * @param {number} limitSeconds 最长等待秒数
 * @returns {Promise<{ status: number, elapsedMs: number }>} 返回码与耗时
 */
function waitService(url, pidfile, limitSeconds) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(
      'bash',
      ['-c', 'source "$1"; wait_service "$2" "$3" "$4"', 'bash', LIB, url, pidfile, String(limitSeconds)],
      { stdio: 'ignore' }
    );
    const watchdog = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('bash 60 秒内没有结束'));
    }, 60_000);
    // 起不来（如 bash 不在 PATH）时不会触发 exit：不接 error 的话要干等 60 秒，报出来的还是误导性的超时
    child.on('error', (err) => {
      clearTimeout(watchdog);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(watchdog);
      resolve({ status: code, elapsedMs: Date.now() - started });
    });
  });
}

/**
 * 取一个当前没人监听的端口：先自己监听拿到端口号，再关掉
 * @returns {Promise<number>}
 */
const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createTcpServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

test('wait_service：服务进程已退出 → 立刻以 2 返回，不等满时限；失效的 PID 文件顺手清掉', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pinglc-wait-service-'));
  try {
    const pidfile = join(dir, 'service.pid');
    // 让一个进程把自己的 PID 写进文件后立刻退出：文件指向的是一个确实已经不存在的进程
    spawnSync('sh', ['-c', 'echo $$ > "$1"', 'sh', pidfile]);
    const { status, elapsedMs } = await waitService(`http://127.0.0.1:${await freePort()}`, pidfile, 30);
    assert.equal(status, 2);
    assert.ok(elapsedMs < QUICK_MS, `应在数秒内返回，实际 ${elapsedMs}ms`);
    assert.equal(existsSync(pidfile), false, '进程已不在，PID 文件应被清掉');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wait_service：进程活着却一直不应答 → 等满时限后以 1 返回（不会误报成「已退出」）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pinglc-wait-service-'));
  const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
  try {
    const pidfile = join(dir, 'service.pid');
    writePid(pidfile, sleeper.pid);
    const { status, elapsedMs } = await waitService(`http://127.0.0.1:${await freePort()}`, pidfile, 2);
    assert.equal(status, 1);
    assert.ok(elapsedMs >= 1_900, `应等满时限，实际 ${elapsedMs}ms`);
    assert.equal(existsSync(pidfile), true, '进程还活着，PID 文件不能动');
  } finally {
    sleeper.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wait_service：端口应答 → 以 0 返回', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pinglc-wait-service-'));
  const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
  const server = createHttpServer((_req, res) => res.end('ok'));
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const pidfile = join(dir, 'service.pid');
    writePid(pidfile, sleeper.pid);
    const { status, elapsedMs } = await waitService(`http://127.0.0.1:${server.address().port}`, pidfile, 30);
    assert.equal(status, 0);
    assert.ok(elapsedMs < QUICK_MS, `应答后应立刻返回，实际 ${elapsedMs}ms`);
    assert.equal(readFileSync(pidfile, 'utf8').trim(), String(sleeper.pid), '就绪路径不动 PID 文件');
  } finally {
    server.close();
    sleeper.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'wait_service：连接被接受却一直不应答 → 仍按时限返回（时限是墙钟秒数，不是轮数）',
  { skip: HAS_CURL ? false : '需要 curl：没有 curl 时 wait_http 走 /dev/tcp 连通性探测，一连上就算就绪' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pinglc-wait-service-'));
    const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
    // 只接受连接、永不应答的 TCP 服务：curl 每次都要等满自己的 2 秒才放弃
    const server = createTcpServer();
    try {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const pidfile = join(dir, 'service.pid');
      writePid(pidfile, sleeper.pid);
      const { status, elapsedMs } = await waitService(`http://127.0.0.1:${server.address().port}`, pidfile, 2);
      assert.equal(status, 1);
      assert.ok(elapsedMs < 5_000, `时限 2 秒就该在几秒内返回，实际 ${elapsedMs}ms（按轮数计时会是 6 秒）`);
    } finally {
      server.close();
      sleeper.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

/**
 * 写 PID 文件（内容与 spawn_group 写入的一致：组长 PID）
 * @param {string} pidfile PID 文件路径
 * @param {number} pid     进程 PID
 */
function writePid(pidfile, pid) {
  spawnSync('sh', ['-c', 'echo "$2" > "$1"', 'sh', pidfile, String(pid)]);
}
