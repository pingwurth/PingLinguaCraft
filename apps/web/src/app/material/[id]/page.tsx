'use client';

/**
 * 精读播放页（M1 核心页面，设计稿 _1 移动 / ai_1 桌面）
 *
 * 结构（移动端自上而下）：sticky 播放器 → 句段标签条（当前句/双语精读，
 * M2 增听写/跟读/测验）→ 滚动内容区。桌面端播放器与内容左右分栏（md+）。
 * 字幕未就绪时显示处理进度（任务轮询）。
 */

import Link from 'next/link';
import { use, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { findCueIndex } from '@pinglc/core';
import { Player } from '@/features/player/Player';
import { CurrentSentenceTab } from '@/features/reading/CurrentSentenceTab';
import { BilingualTab } from '@/features/reading/BilingualTab';
import { DictationTab } from '@/features/practice/DictationTab';
import { ShadowingTab } from '@/features/practice/ShadowingTab';
import { QuizTab } from '@/features/practice/QuizTab';
import { usePlayer } from '@/features/player/store';
import { api, type CueDTO, type JobDTO, type MaterialDetail, type ProgressDTO } from '@/lib/api';

/** 标签页标识（需求 7：当前句/双语精读/听写/跟读/测验） */
type TabKey = 'current' | 'bilingual' | 'dictation' | 'shadowing' | 'quiz';

/**
 * 当前句展示下标（当前句 tab 永不落空态），优先级：播放中的激活句 →
 * 间隙期粘滞的上一激活句（精听不剧透下一句）→ 按播放头取落点句
 * @param active 激活句下标（-1=间隙）
 * @param sticky 最近一次激活句下标（-1=进页后从未激活）
 * @param cues   句段数组（按 startMs 升序）
 * @param posMs  播放头时间（毫秒；进页首帧时钟未 tick 时为续播/深链定位值）
 */
function displayCueIndex(active: number, sticky: number, cues: CueDTO[], posMs: number): number {
  if (active >= 0 && active < cues.length) return active;
  if (sticky >= 0 && sticky < cues.length) {
    // 粘滞句仅在其时间邻域（句内 + 其后紧邻间隙）内有效：暂停态远距离 seek
    // 落进别的间隙时不显示与播放头无关的旧句，回退到落点句
    const cue = cues[sticky]!;
    const nextStart = cues[sticky + 1]?.startMs ?? Number.POSITIVE_INFINITY;
    if (posMs >= cue.startMs && posMs < nextStart) return sticky;
  }
  // 落点解析：命中 cue 区间直接用；落在句间间隙取下一句；落在片尾取末句
  const hit = findCueIndex(cues, posMs);
  if (hit >= 0) return hit;
  const next = cues.findIndex((c) => c.startMs > posMs);
  return next === -1 ? cues.length - 1 : next;
}

/**
 * 播放页
 * @param props.params 路由参数（材料 id）
 * @param props.searchParams 查询参数（t：深链定位毫秒值，研习手册「去原声」等外部入口用）
 */
export default function MaterialPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = use(params);
  const sp = use(searchParams);
  const materialId = Number(id);
  /* 深链定位：?t= 毫秒（优先于续播位置——外部入口明确指定了落点；
     越界上界由 Player 的 clampSeekMs 统一夹取） */
  const rawDeepLinkMs = Number(Array.isArray(sp.t) ? sp.t[0] : sp.t) || 0;
  const [tab, setTab] = useState<TabKey>('current');
  // 激活句订阅（仅取 activeCueIndex，粒度最小化）
  const activeCueIndex = usePlayer((s) => s.activeCueIndex);
  /* 间隙期播放头订阅（0.5s 桶，仅暂停态）：激活句内或播放中都恒 -1——播放
     中落间隙的正确展示句在 activeCueIndex 跃迁那一帧已定，无需跟随，避免
     整页（含双语精读大列表）在间隙期 2Hz 重渲染；仅暂停态落间隙时以桶值
     跟随播放头（远距 seek 后展示句的修正/恢复，见邻域守卫） */
  const gapBucket = usePlayer((s) =>
    s.activeCueIndex >= 0 || s.isPlaying ? -1 : Math.floor(s.currentTimeMs / 500)
  );
  // 粘滞显示句下标（当前句 tab 用，渲染期派生见下方 displayIdx）
  const [stickyIdx, setStickyIdx] = useState(-1);
  const [lastMaterialId, setLastMaterialId] = useState(materialId);

  /* 材料详情（含进度） */
  const detail = useQuery({
    queryKey: ['material', materialId],
    queryFn: () =>
      api<{ material: MaterialDetail; progress: ProgressDTO | null }>(`/api/materials/${materialId}`),
  });

  /* 句段全量（与 detail 并行发——不设 enabled 门：未 ready 时接口返回空数组；
     去掉门才不会形成「详情→cues」串行瀑布）。
     staleTime：句段是低频变更数据，页面间往返直接命中缓存不重拉全量
     （1385 句材料不秒回）；变更走各 mutation 的 invalidate 刷新。
     仅有数据才长缓存：processing 期接口回空数组，若同样缓存 10 分钟新鲜，
     任务在离开页面期间完成（hasActiveJob 跃迁检测不触发、invalidate 不跑），
     回页在 staleTime 窗口内命中旧空缓存——ready 了却渲染不出字幕 */
  const qc = useQueryClient();
  const cuesQuery = useQuery({
    queryKey: ['cues', materialId],
    queryFn: () => api<{ cues: CueDTO[] }>(`/api/materials/${materialId}/cues`),
    staleTime:
      (qc.getQueryData<{ cues: CueDTO[] }>(['cues', materialId])?.cues.length ?? 0) > 0 ? 10 * 60_000 : 0,
  });

  /* 字幕处理中：任务进度轮询（导入/重STT/重译）。queryKey 与 BilingualTab
     一致（['jobs', materialId]）——切 tab 复用同一 observer，不重复请求 */
  const jobs = useQuery({
    queryKey: ['jobs', materialId],
    queryFn: () => api<{ jobs: JobDTO[] }>(`/api/jobs?materialId=${materialId}`),
    enabled: detail.data?.material.subtitleStatus === 'processing',
    // 只要材料还处于 processing 就持续轮询：任务入队有时延，首次轮询列表为空
    // 不能停（旧逻辑按「列表无活跃任务」停轮询，队还没排上就永久冻结在 0%）
    refetchInterval: () => (detail.data?.material.subtitleStatus === 'processing' ? 1500 : false),
  });
  // 活跃任务「有 → 无」跃迁 = 到终态：succeeded 不在 /api/jobs?materialId= 的
  // 过滤结果里（只回 queued/running/failed），成功路径只能靠跃迁检测触发详情
  // 刷新（旧逻辑等 succeeded 出现，永远等不到，页面冻结全靠窗口聚焦意外 refetch）
  const hasActiveJob = jobs.data?.jobs.some((j) => j.status === 'queued' || j.status === 'running') ?? false;
  const hadActiveJobRef = useRef(false);
  useEffect(() => {
    if (hadActiveJobRef.current && !hasActiveJob && jobs.isSuccess) {
      void detail.refetch();
      // cues 无 enabled 门后，processing 期间缓存的是空数组——任务到终态
      // 必须一并失效，字幕生成完才能自动出现
      void qc.invalidateQueries({ queryKey: ['cues', materialId] });
    }
    hadActiveJobRef.current = hasActiveJob;
  }, [hasActiveJob, jobs.isSuccess, detail, qc, materialId]);
  // 失败任务仍在列表中（failed 不过滤）：直接可见，立即刷新详情展示失败态
  useEffect(() => {
    if (jobs.data?.jobs.some((j) => j.status === 'failed')) {
      void detail.refetch();
    }
  }, [jobs.data, detail]);

  if (detail.isLoading) {
    /* 骨架屏：与最终页面同形状（标题行 + 播放器 + 标签条 + 文案区），首帧
       即有结构，替代单行「装载中…」文案（本页纯 client，loading.tsx 只覆盖
       RSC 阶段，帮不上客户端 fetch） */
    return (
      <div className="mx-auto w-full max-w-6xl px-3 pb-8 pt-3 md:px-8 md:pt-6">
        {/* 标题行占位 */}
        <div className="mb-3 h-6 w-2/5 animate-pulse rounded bg-muted" />
        {/* 播放器占位（与音频衬面同量级高度） */}
        <div className="h-28 animate-pulse rounded-md bg-muted md:h-36" />
        {/* 标签条占位（5 个标签） */}
        <div className="mt-3 flex gap-6">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="h-5 w-14 animate-pulse rounded bg-muted" />
          ))}
        </div>
        {/* 文案区占位 */}
        <div className="mt-6 space-y-3">
          <div className="h-4 w-4/5 animate-pulse rounded bg-muted" />
          <div className="h-4 w-3/5 animate-pulse rounded bg-muted" />
          <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
        </div>
      </div>
    );
  }
  if (detail.isError || !detail.data) {
    return <div className="p-10 text-center text-sm text-destructive">材料不存在</div>;
  }

  const { material, progress } = detail.data;
  const cues = cuesQuery.data?.cues ?? [];
  const activeJob = jobs.data?.jobs.find((j) => j.status === 'queued' || j.status === 'running');

  /* 定位值：深链优先，无深链回落续播位置（上界夹取在 Player 内统一处理，
   * 两条路径共用 clampSeekMs 助手，此处不再各自夹）。fromDeepLink 与取值
   * 同源——两处判据分开写会漂移（值来自深链而标记为续播时，贴尾回落会把
   * 深链目标句跳丢） */
  const fromDeepLink = rawDeepLinkMs > 0;
  const initialPositionMs = fromDeepLink ? rawDeepLinkMs : (progress?.lastPositionMs ?? 0);

  /* 粘滞句渲染期派生（官方「响应变化调整 state」模式）：用 effect 晚一帧，
     同路由换材首渲染会拿旧材句号索引新 cues（StreamPlayer 换材同步清的同一陷阱）。
     换材时 setStickyIdx(-1) 触发立即重渲染，本帧生效值用守卫兜住 */
  if (lastMaterialId !== materialId) {
    setLastMaterialId(materialId);
    setStickyIdx(-1);
  } else if (activeCueIndex >= 0 && activeCueIndex < cues.length && activeCueIndex !== stickyIdx) {
    setStickyIdx(activeCueIndex);
  }

  /* 当前句展示下标（当前句 tab 永不落空态）：激活句 → 粘滞上一句 → 落点句。
     gapBucket 仅作暂停态间隙的重渲染触发器；播放头取当帧 store 精确值——
     换材首帧（lastMaterialId 未同步）store 可能残留旧材料播放头，显式回落
     定位值，防闪一句无关句 */
  const displayIdx = displayCueIndex(
    activeCueIndex,
    lastMaterialId === materialId ? stickyIdx : -1,
    cues,
    (lastMaterialId === materialId ? usePlayer.getState().currentTimeMs : 0) || initialPositionMs
  );
  // 空数组仅剩防御（骨架期已被 detail.isLoading 门挡住）
  const activeCue = cues[displayIdx] ?? null;

  return (
    /* 播放页容器：移动单列 / 桌面左右分栏 */
    <div className="mx-auto w-full max-w-6xl px-3 pb-8 pt-3 md:px-8 md:pt-6">
      {/* 面包屑标题 + 闯关入口（需求 17：听过一遍解锁） */}
      <header className="mb-3 flex items-baseline gap-2">
        <h1 className="truncate font-serif text-lg md:text-xl">{material.title}</h1>
        <span className="ml-auto shrink-0 text-xs text-ochre">
          {material.sentenceCount ?? '—'} 句 · {material.uniqueWordCount ?? '—'} 词
        </span>
        <Link
          href={`/material/${material.id}/challenge`}
          className={`flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-xs ${
            progress?.listenedThrough ? 'bg-primary text-primary-foreground' : 'border border-ochre/40 text-ochre'
          }`}
        >
          <span className="material-symbols-outlined text-sm">
            {progress?.listenedThrough ? 'military_tech' : 'lock'}
          </span>
          闯关
        </Link>
      </header>

      {/* 播放器（sticky：移动端滚动时保持可见） */}
      <div className="sticky top-0 z-20 -mx-3 bg-background/95 px-3 pb-2 pt-1 backdrop-blur md:static md:mx-0 md:bg-transparent md:px-0 md:backdrop-blur-none">
        <Player
          material={material}
          cues={cues}
          initialPositionMs={initialPositionMs}
          /* 深链来源标记：?t= 定位只钳尾不贴尾回落（目标可以是末句） */
          deepLinkSeek={fromDeepLink}
        />
      </div>

      {/* 字幕未就绪：处理进度面板 */}
      {material.subtitleStatus !== 'ready' ? (
        <ProcessingPanel
          status={material.subtitleStatus}
          job={activeJob ?? null}
          failedJob={jobs.data?.jobs.find((j) => j.status === 'failed') ?? null}
          onRetry={() => void detail.refetch()}
        />
      ) : (
        <>
          {/* 标签条（sticky 于播放器下方；横向滚动容纳 5 个标签） */}
          <nav className="deckle sticky top-[calc(env(safe-area-inset-top)+3.4rem)] z-10 -mx-3 mb-2 flex overflow-x-auto border-b bg-background/95 px-3 backdrop-blur md:static md:mx-0 md:px-0">
            {(
              [
                ['current', '当前句'],
                ['bilingual', '双语精读'],
                ['dictation', '听写'],
                ['shadowing', '跟读'],
                ['quiz', '测验'],
              ] as Array<[TabKey, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setTab(key)}
                className={`relative shrink-0 px-4 py-2.5 text-sm transition-colors ${
                  tab === key ? 'font-medium text-primary' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
                {/* 活动下划线：朱砂 */}
                {tab === key && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary" />}
              </button>
            ))}
          </nav>

          {/* 标签内容 */}
          <div className="min-h-50dvh">
            {tab === 'current' && <CurrentSentenceTab cue={activeCue} index={displayIdx} materialId={materialId} />}
            {tab === 'bilingual' && <BilingualTab cues={cues} material={material} />}
            {tab === 'dictation' && <DictationTab cues={cues} />}
            {tab === 'shadowing' && <ShadowingTab cues={cues} />}
            {tab === 'quiz' && <QuizTab materialId={materialId} />}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * 字幕处理进度面板（导入/重STT/重译进行中或失败）
 */
function ProcessingPanel({
  status,
  job,
  failedJob,
  onRetry,
}: {
  status: string;
  job: JobDTO | null;
  failedJob: JobDTO | null;
  onRetry: () => void;
}) {
  if (status === 'failed' || failedJob) {
    return (
      <div className="deckle mt-6 rounded-md border border-destructive/40 bg-destructive/5 p-6 text-center">
        <p className="font-serif text-base">字幕处理失败</p>
        <p className="mt-2 break-all text-xs text-muted-foreground">{failedJob?.error ?? '未知错误'}</p>
        {/* 重试 = 触发一次 jobs 轮询（惰性恢复会重挂未终态任务）；失败态则走重新 STT */}
        <button
          onClick={() => {
            onRetry();
          }}
          className="mt-4 rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground"
        >
          刷新状态
        </button>
      </div>
    );
  }
  return (
    <div className="deckle mt-6 rounded-md border bg-card p-6">
      <div className="flex justify-between text-sm">
        <span>{job?.message ?? '字幕生成排队中…'}</span>
        <span className="tabular-nums">{Math.round((job?.progress ?? 0) * 100)}%</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-border">
        <div
          className="h-full bg-primary transition-all duration-500"
          style={{ width: `${Math.max(3, (job?.progress ?? 0) * 100)}%` }}
        />
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        转写与翻译在本地引擎进行，长音频可能需要几分钟；可离开此页，任务会继续。
      </p>
    </div>
  );
}
