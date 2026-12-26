/**
 * dev-warmup.mjs 单测（node:test，零依赖；由 pnpm --filter @pinglc/web test 执行）
 *
 * toRoutes：URL 推导错了会预热到不存在的地址，静默失效——这是脚本里分支最多的纯函数。
 * warm：用桩 fetch 覆盖结果顺序与两个失败分支（没拿到响应 / 超出总时限）。
 * isWarmOk 决定退出码；「处理器一律 OPTIONS 且仓库里没有处理器导出 OPTIONS」守「预热不执行
 * 任何处理函数」——都是一行写错就静默失效的口径。
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isWarmOk, listRouteFiles, toRoutes, warm } from './dev-warmup.mjs';

test('根页面映射为 /，用 GET', () => {
  assert.deepEqual(toRoutes(['page.tsx']), [{ route: '/', method: 'GET' }]);
});

test('嵌套页面与路由处理器去掉文件名，保持入参顺序', () => {
  assert.deepEqual(toRoutes(['library/page.tsx', 'material/[id]/challenge/page.tsx', 'api/home/route.ts']), [
    { route: '/library', method: 'GET' },
    { route: '/material/0/challenge', method: 'GET' },
    { route: '/api/home', method: 'OPTIONS' },
  ]);
});

test('各类动态段一律替换为占位 0', () => {
  assert.deepEqual(
    toRoutes(['api/collections/[id]/materials/route.ts', 'docs/[...slug]/page.tsx', 'shop/[[...slug]]/page.tsx']),
    [
      { route: '/api/collections/0/materials', method: 'OPTIONS' },
      { route: '/docs/0', method: 'GET' },
      { route: '/shop/0', method: 'GET' },
    ]
  );
});

test('路由组目录不进入 URL；不在 /api/ 下的处理器按文件名识别', () => {
  assert.deepEqual(toRoutes(['(marketing)/about/page.tsx', '(group)/api/x/route.ts', 'artifacts/[id]/route.ts']), [
    { route: '/about', method: 'GET' },
    { route: '/api/x', method: 'OPTIONS' },
    { route: '/artifacts/0', method: 'OPTIONS' },
  ]);
});

test('非页面 / 路由处理器文件不产生条目', () => {
  assert.deepEqual(toRoutes(['layout.tsx', 'library/loading.tsx', 'api/x/handler.ts', 'page.tsx.bak']), []);
});

test('私有目录 _folder 与并行路由目录 @slot 下的文件请求不到，不当成路由', () => {
  assert.deepEqual(
    toRoutes(['_components/page.tsx', 'api/_lib/route.ts', '(shop)/@modal/page.tsx', '(shop)/cart/page.tsx']),
    [{ route: '/cart', method: 'GET' }]
  );
});

test('isWarmOk：页面 2xx/3xx 算成功；处理器只认 204；其余状态码与无响应算失败', () => {
  for (const ok of [200, 204, 307, 308]) assert.equal(isWarmOk('GET', ok), true, `GET ${ok} 应为成功`);
  for (const bad of [100, 400, 401, 404, 405, 500, 502, 503, null]) {
    assert.equal(isWarmOk('GET', bad), false, `GET ${bad} 应为失败`);
  }
  assert.equal(isWarmOk('OPTIONS', 204), true);
  for (const bad of [200, 400, 401, 404, 405, 500, 502, null]) {
    assert.equal(isWarmOk('OPTIONS', bad), false, `OPTIONS ${bad} 应为失败`);
  }
});

test('硬约束守门：没有任何处理器导出 OPTIONS——否则预热请求会被派发给用户代码', () => {
  // 扫真实源码而不是手抄夹具：预热对处理器一律发 OPTIONS，靠的是「Next 只在路由导出了 OPTIONS 时才派发，
  // 否则自动应答 204」。新增一个导出 OPTIONS 的处理器时这里必须变红——包括 export { x as OPTIONS }
  // 这类改写形态，所以只要出现 OPTIONS 这个标识符就拦（宁可误伤一个同名的普通变量）。
  // 处理器也不许整段转出（export * from）：那样 OPTIONS 可以不出现在 route.ts 里就被带进来，这里就扫不到了
  const appDir = fileURLToPath(new URL('../src/app', import.meta.url));
  const handlers = listRouteFiles(appDir).filter((file) => /(^|\/)route\.ts$/.test(file));
  assert.ok(handlers.length > 0, '应能找到路由处理器（找不到说明探测器失效了）');
  const offenders = handlers.filter((file) =>
    /\bOPTIONS\b|^export\s*\*/m.test(readFileSync(join(appDir, file), 'utf8'))
  );
  assert.deepEqual(offenders, [], '这些处理器出现了 OPTIONS 或 export *：预热可能执行到用户代码，请改成直接导出各方法或换个名字');
});

test('命令行：--list 只列不发请求；缺参数与未知参数的退出码都是 2', async () => {
  const run = promisify(execFile);
  const script = fileURLToPath(new URL('./dev-warmup.mjs', import.meta.url));
  // --list：退出码 0，一行一条；条目与源码扫描结果一致（输出按「页面在前」排过序，所以按路由名排序后比较）
  const listed = (await run(process.execPath, [script, '--list'])).stdout.trim().split('\n');
  const targets = toRoutes(listRouteFiles(fileURLToPath(new URL('../src/app', import.meta.url))));
  assert.deepEqual([...listed].sort(), targets.map((target) => target.route).sort());
  // 页面在前、处理器在后：按「这条路由是页面还是处理器」判定，不写死页面有几个（增删页面不该让这条断言失效）
  const pages = new Set(targets.filter((target) => target.method === 'GET').map((target) => target.route));
  const handlerRoutes = new Set(targets.filter((target) => target.method === 'OPTIONS').map((target) => target.route));
  const lastPage = listed.findLastIndex((route) => pages.has(route));
  const firstHandler = listed.findIndex((route) => handlerRoutes.has(route));
  assert.ok(lastPage >= 0 && firstHandler > lastPage, '页面排在处理器之前');

  // 这两种误用都必须以 2 退出并说明原因：默默用错地址去预热、或把选项名当成 URL，都会「全部失败」却难查
  for (const [args, expected] of [
    [['--base'], '--base 需要一个 URL 参数'],
    [['--bogus'], '未知参数：--bogus'],
  ]) {
    await assert.rejects(run(process.execPath, [script, ...args]), (err) => {
      assert.equal(err.code, 2, `${args.join(' ')} 的退出码应为 2`);
      assert.ok(err.stderr.includes(expected), `stderr 应包含「${expected}」，实际：${err.stderr}`);
      return true;
    });
  }
});

test('warm 按目标顺序发出请求：页面 GET、处理器 OPTIONS，带超时信号、不跟随重定向，并发数下界为 1', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push([url, init.method, init.redirect]);
    // 没挂超时信号的话，单条请求挂住会让整轮预热永不结束（总时限只管还没发出的请求）
    assert.ok(init.signal instanceof AbortSignal, `请求 ${url} 必须带超时信号`);
    return { status: init.method === 'OPTIONS' ? 204 : 200 };
  };
  try {
    // 并发数传 0：不守护下界的话不会有任何 worker，「零失败」却是空结果
    const results = await warm(
      'http://dev',
      [
        { route: '/', method: 'GET' },
        { route: '/api/a', method: 'OPTIONS' },
      ],
      1_000,
      0
    );
    assert.deepEqual(results, [
      { route: '/', status: 200 },
      { route: '/api/a', status: 204 },
    ]);
    assert.deepEqual(calls, [
      ['http://dev/', 'GET', 'manual'],
      ['http://dev/api/a', 'OPTIONS', 'manual'],
    ]);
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
    const refused = await warm('http://dev', [{ route: '/a', method: 'GET' }], 1_000, 1);
    assert.deepEqual(refused, [{ route: '/a', status: null, error: '连接被重置' }]);

    const targets = [
      { route: '/a', method: 'GET' },
      { route: '/b', method: 'OPTIONS' },
    ];
    const timedOut = await warm('http://dev', targets, 0, 1);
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

test('warm：读完就取消响应体（不读的 body 会占着连接）；释放时抛错也不影响已拿到的状态码', async () => {
  const realFetch = globalThis.fetch;
  let cancelled = 0;
  // 三种 body：正常可取消 / 取消时同步抛错 / 没有 body（下一条路由没有响应体可释放）
  const bodies = [
    { cancel: async () => void cancelled++ },
    { cancel: () => { throw new Error('流已关闭'); } },
    undefined,
  ];
  let calls = 0;
  globalThis.fetch = async () => ({ status: calls === 1 ? 204 : 200, body: bodies[calls++] });
  try {
    const got = await warm(
      'http://dev',
      [
        { route: '/a', method: 'GET' },
        { route: '/b', method: 'OPTIONS' },
        { route: '/c', method: 'GET' },
      ],
      1_000,
      1
    );
    assert.equal(calls, 3);
    assert.equal(cancelled, 1, '响应体读完就该取消（不读的 body 会占着连接）');
    assert.deepEqual(got, [
      { route: '/a', status: 200 },
      { route: '/b', status: 204 },
      { route: '/c', status: 200 },
    ]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
