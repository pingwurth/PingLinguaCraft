/**
 * scripts/lib.sh 的生产构建判据（web_build_stale）与构建函数（web_build）的 shell 级测试
 * （node:test，零依赖；由 pnpm --filter @pinglc/web test 执行）
 *
 * 为什么值得测：它是 start.sh prod / dev-https.sh 要不要跑 20~60 秒 next build 的唯一开关，判错的两个方向
 * 都有代价——判「陈旧」每次启动白跑一遍构建，判「新鲜」会对着半成品或被 dev 污染的 .next 起 next start。
 * 做法：临时目录里搭出最小仓库骨架，用固定时间戳摆好各文件的新旧，起 bash source 真实的 lib.sh 断言退出码；
 * web_build 用 PATH 上的 pnpm 桩代替真实构建（只记录参数、按环境变量给退出码）。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const LIB = fileURLToPath(new URL('../../../scripts/lib.sh', import.meta.url));
const T0 = new Date('2026-01-01T00:00:00Z');
const at = (seconds) => new Date(T0.getTime() + seconds * 1000);

/** web_build_stale 盯的全部输入（固定项各一 + 通配项各一）+ .next/BUILD_ID（相对仓库根） */
const INPUTS = [
  'apps/web/src/app/page.tsx',
  'apps/web/package.json',
  'apps/web/tsconfig.json',
  'apps/web/next.config.ts',
  'apps/web/postcss.config.mjs',
  'apps/web/.env.local',
  'packages/core/src/index.ts',
  'packages/core/package.json',
  'package.json',
  'pnpm-lock.yaml',
];

/**
 * 把文件的修改时间拨到基准时刻之后的第 N 秒
 * @param {string} file    绝对路径（不存在会报错）
 * @param {number} seconds 基准时刻之后的秒数
 */
const setMtime = (file, seconds) => utimesSync(file, at(seconds), at(seconds));

/**
 * 搭一个最小仓库骨架并模拟「一次构建成功」：输入文件 → BUILD_ID → 完成戳，时间依次靠后
 * @returns {string} 仓库根目录
 */
function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'pinglc-web-build-'));
  const dirs = new Set();
  for (const rel of [...INPUTS, 'apps/web/.next/BUILD_ID']) {
    for (let dir = dirname(rel); dir !== '.'; dir = dirname(dir)) dirs.add(join(root, dir));
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), 'x');
    setMtime(join(root, rel), 0);
  }
  // 目录自身的修改时间也会被 find 比较（目录项增减会更新它）：统一拨回基准时刻，让用例只由文件新旧说话
  for (const dir of dirs) setMtime(dir, 0);
  writeFileSync(join(root, 'apps/web/.next/BUILD_OK'), 'x');
  setMtime(join(root, 'apps/web/.next/BUILD_OK'), 20);
  return root;
}

/** 释放临时目录（用例收尾） */
const cleanup = (root) => rmSync(root, { recursive: true, force: true });

/**
 * 在 bash 里 source 真实的 lib.sh 并调用指定函数
 * @param {string} root   传给函数的仓库根
 * @param {string} fn     函数名（web_build_stale / web_build）
 * @param {object} [env]  追加的环境变量（给 pnpm 桩用）
 * @returns {number} 退出码
 */
function run(root, fn, env = {}) {
  const { status, error } = spawnSync('bash', ['-c', 'source "$1"; "$2" "$3"', 'bash', LIB, fn, root], {
    env: { ...process.env, ...env },
  });
  // bash 没起来或被信号杀掉时 status 是 null：放过去的话，「不重建」那几条断言会在什么都没跑的情况下通过
  assert.ok(status !== null && error === undefined, `bash 没能正常跑完 ${fn}：${error ?? '被信号终止'}`);
  return status;
}

/** web_build_stale 是否判「需要重做」（约定：退出码 0 = 需要） */
const stale = (root) => run(root, 'web_build_stale') === 0;

test('web_build_stale：构建成功且之后没动过 → 不重建', () => {
  const root = makeRepo();
  try {
    assert.equal(stale(root), false);
  } finally {
    cleanup(root);
  }
});

test('web_build_stale：跑过 dev 就重建——Turbopack dev 不清生产构建，而是就地改写其中的产物', () => {
  const root = makeRepo();
  try {
    // dev 启动后留下的标记目录（只有 dev 会建它，next build 开工时清掉）
    mkdirSync(join(root, 'apps/web/.next/static/development'), { recursive: true });
    assert.equal(stale(root), true);
  } finally {
    cleanup(root);
  }
});

test('web_build_stale：没有完成戳就重建——从没构建完，或是旧脚本 / 手工构建的产物', () => {
  const root = makeRepo();
  try {
    rmSync(join(root, 'apps/web/.next/BUILD_OK'));
    assert.equal(stale(root), true);
    // BUILD_ID 再新也不能代替完成戳：next build 在类型检查与静态生成之前就写它
    setMtime(join(root, 'apps/web/.next/BUILD_ID'), 600);
    assert.equal(stale(root), true);
  } finally {
    cleanup(root);
  }
});

test('web_build_stale：BUILD_ID 比完成戳新 → 重建（之后又有一次构建动了产物却没走到落戳：失败或被打断）', () => {
  const root = makeRepo();
  try {
    setMtime(join(root, 'apps/web/.next/BUILD_ID'), 40);
    assert.equal(stale(root), true);
  } finally {
    cleanup(root);
  }
});

test('web_build_stale：任一输入比完成戳新 → 重建（逐个输入都验一遍，防清单里漏盯某个）', () => {
  const root = makeRepo();
  try {
    for (const rel of INPUTS) {
      assert.equal(stale(root), false, `${rel} 早于完成戳时不应重建`);
      setMtime(join(root, rel), 30);
      assert.equal(stale(root), true, `${rel} 比完成戳新时必须重建`);
      setMtime(join(root, rel), 0);
    }
  } finally {
    cleanup(root);
  }
});

test('web_build_stale：BUILD_ID 或某个固定输入缺失 → 重建（少盯一个输入比多构建一次危险）', () => {
  const root = makeRepo();
  try {
    rmSync(join(root, 'apps/web/.next/BUILD_ID'));
    assert.equal(stale(root), true, 'BUILD_ID 没了');
    writeFileSync(join(root, 'apps/web/.next/BUILD_ID'), 'x');
    setMtime(join(root, 'apps/web/.next/BUILD_ID'), 10);

    rmSync(join(root, 'packages/core/package.json'));
    assert.equal(stale(root), true, '固定输入缺失不能被当成「没有更新的文件」');
    writeFileSync(join(root, 'packages/core/package.json'), 'x');
    setMtime(join(root, 'packages/core/package.json'), 0);
    assert.equal(stale(root), false, '输入补回来后恢复为不重建');
  } finally {
    cleanup(root);
  }
});

test('web_build_stale：public/ 不算构建输入——serwist 的 sw.js 落在那里，可能比完成戳晚', () => {
  const root = makeRepo();
  try {
    mkdirSync(join(root, 'apps/web/public'), { recursive: true });
    writeFileSync(join(root, 'apps/web/public/sw.js'), 'x');
    setMtime(join(root, 'apps/web/public/sw.js'), 30);
    assert.equal(stale(root), false, '当成输入就会每次启动都白跑构建');
  } finally {
    cleanup(root);
  }
});

test('web_build：构建成功才落完成戳；构建失败不落戳且返回非 0', () => {
  const root = makeRepo();
  try {
    // 抹掉完成戳与 BUILD_ID，从「没构建过」开始
    rmSync(join(root, 'apps/web/.next'), { recursive: true });
    const bin = join(root, 'bin');
    const callLog = join(root, 'pnpm.log');
    mkdirSync(bin);
    // 桩按 web_build 的调用形式解析参数：pnpm --dir <仓库根> --filter @pinglc/web build（仓库根是第 2 个参数）。
    // 像真实构建一样产出 BUILD_ID（失败的构建不产出）：完成戳必须落在它之后，这条顺序由结尾的断言守着
    writeFileSync(
      join(bin, 'pnpm'),
      '#!/bin/sh\nmkdir -p "$2/apps/web/.next"\necho "$@" >> "$FAKE_PNPM_LOG"\n[ "${FAKE_PNPM_EXIT:-0}" = 0 ] && echo x > "$2/apps/web/.next/BUILD_ID"\nexit "${FAKE_PNPM_EXIT:-0}"\n',
      { mode: 0o755 }
    );
    const stamp = join(root, 'apps/web/.next/BUILD_OK');
    const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_PNPM_LOG: callLog };
    const build = (exitCode) => run(root, 'web_build', { ...env, FAKE_PNPM_EXIT: exitCode });

    assert.equal(build('1'), 1, '构建失败必须原样返回非 0');
    assert.equal(existsSync(stamp), false, '失败的构建不能留下完成戳');

    assert.equal(build('0'), 0);
    assert.equal(existsSync(stamp), true, '构建成功后落完成戳');
    // 两次调用各记录一行（失败那次同样调用过），参数是 pnpm --dir <仓库根> --filter @pinglc/web build
    const expectedCall = `--dir ${root} --filter @pinglc/web build`;
    assert.deepEqual(
      readFileSync(callLog, 'utf8').trim().split('\n'),
      [expectedCall, expectedCall]
    );
    assert.equal(stale(root), false, '落戳之后必须被判为不需要重建（完成戳晚于 BUILD_ID）');
    setMtime(stamp, 0);
    assert.equal(stale(root), true, '完成戳早于 BUILD_ID（先落戳后构建）说明构建产物不是这次构建的');
  } finally {
    cleanup(root);
  }
});
