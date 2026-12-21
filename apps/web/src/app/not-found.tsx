/**
 * 404 页（路由不存在）
 *
 * Next.js App Router 的 notFound() 与未匹配路由都落到这里。沿用首页空态惯用语
 * （冷灰页底 + 虚线卡 + 图标 + 衬线标题 + 引导 + 主按钮），与离线壳页同款；
 * 此前没有自定义 404，落到 Next 默认页（无页面容器、无品牌、无回首页入口）。
 */

import Link from 'next/link';

/**
 * 404 页组件（服务端组件，无交互状态）
 */
export default function NotFound() {
  return (
    /* 页面容器：与首页同款冷灰页底 */
    <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
      {/* 迷路提示卡（首页空态惯用语） */}
      <section className="mx-auto flex w-full max-w-xl flex-col items-center justify-center rounded-[8px] border border-dashed border-outline-variant/60 bg-surface-container-lowest/50 px-6 py-16 text-center">
        {/* 空态图标 */}
        <span aria-hidden className="material-symbols-outlined mb-3 text-4xl text-outline">
          explore_off
        </span>
        {/* 标题 */}
        <h1 className="font-serif text-lg text-on-surface">此处无此页</h1>
        {/* 说明文案 */}
        <p className="mt-1 max-w-sm text-body-sm text-on-surface-variant">
          链接可能已失效，或内容已被移除。
        </p>
        {/* 回首页：主按钮 */}
        <Link
          href="/"
          className="mt-5 flex items-center gap-1.5 rounded-sm bg-shell-seal px-4 py-2 text-title-sm text-on-shell-seal transition-colors hover:bg-primary"
        >
          <span aria-hidden className="material-symbols-outlined text-lg">home</span>
          回案头
        </Link>
      </section>
    </div>
  );
}
