'use client';

/**
 * 语流 页 —— 全部材料的连续研习流（底部导航「语流听席」入口）
 *
 * 队列 = 所有字幕就绪的材料，按「最近研习优先」排列（见 /api/stream/queue）；
 * 顺听模式：自动连播 + 字幕瀑布跟随 + 位图进度上报（听过计入闯关解锁）。
 * 三态分离：装载中 / 装载失败（带原因）/ 空态（无就绪材料时引导去导入）。
 * 视觉：案头壳稿冷灰词汇（bg-surface 页底 + 白卡 + 深朱/竹青强调），与首页同构。
 */

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { StreamPlayer } from '@/features/stream/StreamPlayer';
import { api, type StreamQueueItem } from '@/lib/api';
import { errMsg } from '@/lib/format';
import { isLoadFailure } from '@/lib/queries';

/** 页面容器（与首页同款冷灰页底；移动 px-5，桌面 px-10） */
const PAGE_CLS = 'w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16';

/**
 * 语流页组件
 */
export default function StreamPage() {
  /* 语流队列（进入页面拉取一次；连播期间的进度变化不重排队列——顺序稳定性优先，
     故关掉重连重取：队列按最近研习排序，而本页进度上报恰好刷新排序键） */
  const queueQuery = useQuery({
    queryKey: ['stream-queue'],
    queryFn: () => api<{ queue: StreamQueueItem[] }>('/api/stream/queue'),
    refetchOnReconnect: false,
  });

  if (queueQuery.isLoading) {
    return (
      /* 装载中 */
      <div className={PAGE_CLS}>
        <p className="py-16 text-center text-body-sm text-on-surface-variant">汇聚语流中…</p>
      </div>
    );
  }
  if (isLoadFailure(queueQuery)) {
    return (
      /* 装载失败（带原因；失败 ≠ 空队列）。有缓存数据时不接管：重聚焦偶发重取失败
         不把已汇聚的队列冲成整屏失败页 */
      <div className={PAGE_CLS}>
        <p className="py-16 text-center text-body-sm text-destructive">
          语流队列装载失败：{errMsg(queueQuery.error)}
        </p>
      </div>
    );
  }
  const queue = queueQuery.data?.queue ?? [];
  if (queue.length === 0) {
    return (
      /* 空态：没有就绪材料，引导导入（首页空态惯用语） */
      <div className={PAGE_CLS}>
        <section className="mx-auto flex w-full max-w-md flex-col items-center justify-center rounded-[8px] border border-dashed border-outline-variant/60 bg-surface-container-lowest/50 px-6 py-16 text-center">
          {/* 空态图标 */}
          <span aria-hidden className="material-symbols-outlined mb-3 text-4xl text-outline">
            graphic_eq
          </span>
          {/* 空态标题 */}
          <p className="font-serif text-lg text-on-surface">语流尚静，纳新入卷后方成溪河</p>
          {/* 空态引导 */}
          <p className="mt-1 max-w-sm text-body-sm text-on-surface-variant">
            导入音频/视频/文本并等待字幕就绪，即可在语流中连续研读全部材料。
          </p>
          {/* 去导入：主按钮 */}
          <Link
            href="/import"
            className="mt-4 flex items-center gap-1.5 rounded-sm bg-shell-seal px-4 py-2 text-title-sm text-on-shell-seal transition-colors hover:bg-primary"
          >
            <span aria-hidden className="material-symbols-outlined text-lg">add</span>
            去导入
          </Link>
        </section>
      </div>
    );
  }
  return (
    /* 有队列：语流播放器（页内边距由页面容器承担） */
    <div className={PAGE_CLS}>
      <StreamPlayer queue={queue} />
    </div>
  );
}
