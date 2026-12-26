/**
 * dev-warmup.mjs 的路由映射单测（node:test，零依赖；由 pnpm --filter @pinglc/web test 执行）
 *
 * 只测纯函数 toRoutes：URL 推导错了会预热到不存在的地址（404 也算「已响应」，静默失效），
 * 这是脚本里唯一有分支的逻辑。请求部分是对运行中服务的 I/O，不在此覆盖。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { toRoutes } from './dev-warmup.mjs';

test('根页面映射为 /', () => {
  assert.deepEqual(toRoutes(['page.tsx']), ['/']);
});

test('嵌套页面与 API 路由去掉文件名，保持入参顺序', () => {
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

test('非页面 / 路由文件不产生条目', () => {
  assert.deepEqual(toRoutes(['layout.tsx', 'library/loading.tsx', 'api/x/handler.ts', 'page.tsx.bak']), []);
});
