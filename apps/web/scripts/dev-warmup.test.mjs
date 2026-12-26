/**
 * dev-warmup.mjs 单测（node:test，零依赖；由 pnpm --filter @pinglc/web test 执行）
 *
 * toRoutes：URL 推导错了会预热到不存在的地址（404 也算成功），静默失效——这是脚本里
 * 分支最多的纯函数。warm：用桩 fetch 覆盖结果顺序与两个失败分支（没拿到响应 / 超出总时限）。
 * isWarmOk 决定退出码、splitBySideEffect 守「预热不产生业务副作用」——两者都是一行写错就静默失效的口径。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  SIDE_EFFECT_ROUTES,
  isWarmOk,
  listRouteFiles,
  splitBySideEffect,
  summarize,
  toRoutes,
  warm,
} from './dev-warmup.mjs';

test('根页面映射为 /', () => {
  assert.deepEqual(toRoutes(['page.tsx']), ['/']);
});

test('嵌套页面与路由处理器去掉文件名，保持入参顺序', () => {
  assert.deepEqual(toRoutes(['library/page.tsx', 'material/[id]/challenge/page.tsx', 'api/home/route.ts']), [
    '/library',
    '/material/0/challenge',
    '/api/home',
  ]);
});

test('各类动态段一律替换为占位 0', () => {
  assert.deepEqual(
    toRoutes(['api/collections/[id]/materials/route.ts', 'docs/[...slug]/page.tsx', 'shop/[[...slug]]/page.tsx']),
    ['/api/collections/0/materials', '/docs/0', '/shop/0']
  );
});

test('路由组目录不进入 URL', () => {
  assert.deepEqual(toRoutes(['(marketing)/about/page.tsx', '(group)/api/x/route.ts']), ['/about', '/api/x']);
});

test('非页面 / 路由处理器文件不产生条目', () => {
  assert.deepEqual(toRoutes(['layout.tsx', 'library/loading.tsx', 'api/x/handler.ts', 'page.tsx.bak']), []);
});

test('isWarmOk：2xx / 400/404/405 / 引擎不可达的 502 算成功，其余 5xx（含 503）/ 3xx / 1xx / 无响应算失败', () => {
  for (const ok of [200, 204, 400, 404, 405, 502]) assert.equal(isWarmOk(ok), true, `${ok} 应为成功`);
  for (const bad of [100, 302, 401, 500, 503, 504, null]) assert.equal(isWarmOk(bad), false, `${bad} 应为失败`);
});

test('summarize：个别 502 算上游不可达不算失败，整轮全是 502 则条条算失败（答话的不是 dev 服务）', () => {
  const r = (route, status) => ({ route, status });
  const mixed = summarize([r('/a', 200), r('/api/engine/x', 502), r('/api/jobs-post-only', 405), r('/b', 500)]);
  assert.deepEqual(mixed.failed, [r('/b', 500)]);
  assert.equal(mixed.expected, 1);
  assert.deepEqual(mixed.upstreamDown, [r('/api/engine/x', 502)]);

  const all502 = summarize([r('/a', 502), r('/b', 502)]);
  assert.deepEqual(all502.failed, [r('/a', 502), r('/b', 502)]);
  assert.deepEqual(all502.upstreamDown, []);
});

test('硬约束守门：源码里调用任务恢复 / 悬空自愈的处理器，必须全部落在不预热清单里', () => {
  // 扫真实源码而不是手抄夹具：新增一个调 recoverStaleJobs / healStale* 的处理器而忘了登记时，
  // 这里必须变红——否则预热会在每次启动 dev 时静默打回这些自愈入口
  const appDir = fileURLToPath(new URL('../src/app', import.meta.url));
  // 按族分别收集（根级 route.ts 也算）：某一族被改名 / 移位时另一族仍会命中，分族断言才能暴露这种漏检
  const handlersCalling = (callee) =>
    toRoutes(
      listRouteFiles(appDir).filter(
        (file) => /(^|\/)route\.ts$/.test(file) && new RegExp(`\\b${callee}\\w*\\(`).test(readFileSync(join(appDir, file), 'utf8'))
      )
    );
  const recoverRoutes = handlersCalling('recoverStaleJobs');
  const healRoutes = handlersCalling('healStale');
  assert.ok(recoverRoutes.length > 0, '源码里应能找到调用 recoverStaleJobs 的处理器（找不到说明探测器失效了）');
  assert.ok(healRoutes.length > 0, '源码里应能找到调用 healStale* 的处理器（找不到说明探测器失效了）');
  const sideEffectRoutes = [...new Set([...recoverRoutes, ...healRoutes])];
  const { targets, skipped } = splitBySideEffect(sideEffectRoutes);
  assert.deepEqual(targets, [], '这些处理器不能进预热清单');
  assert.deepEqual([...skipped].sort(), [...sideEffectRoutes].sort());
  // 反方向同样不许漂移：清单里留着一条已不再触发自愈的路由，它就永远不预热、首访一直慢，而且没有任何报错
  assert.deepEqual(
    [...SIDE_EFFECT_ROUTES].sort(),
    [...sideEffectRoutes].sort(),
    '不预热清单与源码不一致（新增 / 删除 / 改路径后要同步 SIDE_EFFECT_ROUTES）'
  );
});

test('splitBySideEffect：任务恢复 / 悬空自愈的触发点不进预热清单，组内保持顺序', () => {
  const { targets, skipped } = splitBySideEffect([
    '/favorites',
    '/api/favorites',
    '/api/home',
    '/api/jobs',
    '/api/jobs/0',
    '/api/word-books/0',
    '/api/word-books',
  ]);
  assert.deepEqual(skipped, ['/api/favorites', '/api/jobs', '/api/jobs/0', '/api/word-books/0']);
  assert.deepEqual(targets, ['/favorites', '/api/home', '/api/word-books']);
});

test('warm 按路由顺序返回各自的状态码，并发数下界为 1', async () => {
  const requested = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    requested.push(url);
    return { status: url.endsWith('/missing') ? 404 : 200 };
  };
  try {
    // 并发数传 0：不守护下界的话不会有任何 worker，「零失败」却是空结果
    const results = await warm('http://dev', ['/a', '/missing'], 1_000, 0);
    assert.deepEqual(results, [
      { route: '/a', status: 200 },
      { route: '/missing', status: 404 },
    ]);
    assert.deepEqual(requested, ['http://dev/a', 'http://dev/missing']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('warm：请求抛错与超出总时限都记为未响应，并带上原因', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('连接被重置');
  };
  try {
    const refused = await warm('http://dev', ['/a'], 1_000, 1);
    assert.deepEqual(refused, [{ route: '/a', status: null, error: '连接被重置' }]);

    const timedOut = await warm('http://dev', ['/a', '/b'], 0, 1);
    assert.deepEqual(
      timedOut.map((r) => r.status),
      [null, null]
    );
    assert.deepEqual(
      timedOut.map((r) => r.error),
      ['超出总时限', '超出总时限']
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('warm：读完就取消响应体（不读的 body 会占着连接）', async () => {
  const realFetch = globalThis.fetch;
  let cancelled = 0;
  globalThis.fetch = async () => ({ status: 200, body: { cancel: async () => void cancelled++ } });
  try {
    await warm('http://dev', ['/a', '/b'], 1_000, 2);
    assert.equal(cancelled, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});
