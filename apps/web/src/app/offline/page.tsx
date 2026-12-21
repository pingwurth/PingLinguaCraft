'use client';

/**
 * 离线壳页（PWA 断网时的导航回退）
 *
 * 由 sw.ts 在每次 SW 安装期写入独立缓存 plc-offline-shell（不进预缓存——
 * 其 revision 机制会把「引用构建哈希资源的 HTML」锁死在旧版本，详见 sw.ts
 * 文件头）：断网打开 PWA 或点任何页面导航 → NavigationRoute 网络失败 →
 * 命中本页。无动态数据（可静态预渲染），首页空态惯用语一句话提示 + 重试。
 */

/**
 * 离线壳页组件
 */
export default function OfflinePage() {
  return (
    /* 页面容器：与首页同款冷灰页底 */
    <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
      {/* 离线提示卡（首页空态惯用语：虚线卡 + 图标 + 衬线标题 + 引导 + 主按钮） */}
      <section className="mx-auto flex w-full max-w-xl flex-col items-center justify-center rounded-[8px] border border-dashed border-outline-variant/60 bg-surface-container-lowest/50 px-6 py-16 text-center">
        {/* 离线图标 */}
        <span aria-hidden className="material-symbols-outlined mb-3 text-4xl text-outline">
          cloud_off
        </span>
        {/* 标题 */}
        <h1 className="font-serif text-lg text-on-surface">离线中</h1>
        {/* 说明文案 */}
        <p className="mt-1 max-w-sm text-body-sm text-on-surface-variant">
          媒体与数据都在局域网服务上，需要联网。请检查手机网络、确认电脑上的服务在运行，然后重试。
        </p>
        {/* 重试按钮（整页刷新，恢复在线后回到目标地址） */}
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-5 flex items-center gap-1.5 rounded-sm bg-shell-seal px-4 py-2 text-title-sm text-on-shell-seal transition-colors hover:bg-primary"
        >
          <span aria-hidden className="material-symbols-outlined text-lg">refresh</span>
          重试
        </button>
      </section>
    </div>
  );
}
