'use client';

/**
 * 精读播放页（M1 核心页面）
 *
 * 结构（移动端自上而下）：卷首抬头卡（面包屑 + 深朱竖条衬线题名 + 韵数徽记 + 闯关，
 * 与首页卷首抬头卡同构）→ 粘滞块（播放器 + 页签条一体，<md 吸在壳层顶栏下沿，
 * 页签永不被播放器盖住；≥md 随文流）→ 页签内容（当前句/双语精读/听写/跟读/测验）。
 * 桌面端同为单列居中（max-w-6xl），不分栏。
 * 视觉：案头壳稿冷灰词汇（bg-surface 页底 + surface-container 卡族 + 深朱/竹青强调），
 * 与首页/藏经阁/导入向导同构。
 * 字幕未就绪时显示处理进度（任务轮询）；移动端顶栏 ⋮ 开合卷内工坊抽屉（MoreSheet，
 * 卷级操作单源 useMaterialActions，跟播开关状态也在页面层——切页签不丢）。
 */

import Link from 'next/link';
import { use, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { findCueIndex } from '@pinglc/core';
import { Player } from '@/features/player/Player';
import { CurrentSentenceTab } from '@/features/reading/CurrentSentenceTab';
import { BilingualTab } from '@/features/reading/BilingualTab';
import { MoreSheet } from '@/features/reading/MoreSheet';
import {
  isJobActive,
  MATERIAL_MORE_EVENT,
  useMaterialActions,
} from '@/features/reading/useMaterialActions';
import { DictationTab } from '@/features/practice/DictationTab';
import { ShadowingTab } from '@/features/practice/ShadowingTab';
import { QuizTab } from '@/features/practice/QuizTab';
import { usePlayer } from '@/features/player/store';
import { HOME_QUERY_KEY } from '@/features/home/query-keys';
import type { HomeData } from '@/features/home/types';
import { SOURCE_META } from '@/lib/material-meta';
import { fmtMs } from '@/lib/format';
import { api, type CueDTO, type JobDTO, type MaterialDetail, type ProgressDTO } from '@/lib/api';
import { LINK_HIT_24 } from '@/lib/ui-classes';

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
 * 「上次研习」徽记三态元数据（文案 + 色调早返回，替代嵌套三元）：
 * 从未研习 → 未开卷；整篇听过 → 已完卷（竹青）；其余 → 研读句位（深朱）
 * @param progress 学习进度（null = 从未研习）
 */
function studyMeta(progress: ProgressDTO | null): { value: string; tone: string } {
  if (!progress) return { value: '未开卷', tone: 'text-on-surface' };
  if (progress.listenedThrough) return { value: '已完卷', tone: 'text-shell-bamboo' };
  return { value: `第 ${progress.maxCueIndex + 1} 句`, tone: 'text-shell-seal' };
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
     跟随播放头（远距 seek 后展示句的修正/恢复，见邻域守卫）。订阅返回值
     不读——只为触发重渲染，播放头在渲染期直接取 store 现值 */
  usePlayer((s) =>
    s.activeCueIndex >= 0 || s.isPlaying ? -1 : Math.floor(s.currentTimeMs / 500)
  );
  // 粘滞显示句下标（当前句 tab 用，渲染期派生见下方 displayIdx）
  const [stickyIdx, setStickyIdx] = useState(-1);
  const [lastMaterialId, setLastMaterialId] = useState(materialId);
  /* 卷内工坊抽屉开合状态（监听在下方 detail 就绪后挂——骨架期误翻转会在
     详情到达瞬间凭空弹出抽屉） */
  const [moreOpen, setMoreOpen] = useState(false);
  /* 跟播开关状态上提页面层：原在 BilingualTab 局部，切页签重挂即丢；
     抽屉与桌面工具条共用同一份，换材随下方 lastMaterialId 分支复位 */
  const [follow, setFollow] = useState(true);

  /* 材料详情（含进度） */
  const detail = useQuery({
    queryKey: ['material', materialId],
    queryFn: () =>
      api<{ material: MaterialDetail; progress: ProgressDTO | null }>(`/api/materials/${materialId}`),
  });

  /* 顶栏 ⋮ 开合卷内工坊抽屉（壳层只广播 MATERIAL_MORE_EVENT 意图，常量单源）。
     仅详情就绪时响应；错误态（材料不存在）下 ⋮ 无动作是已知限制——该页本身
     已无任何可用卷操作 */
  const detailReady = detail.isSuccess;
  useEffect(() => {
    if (!detailReady) return;
    const onMore = () => setMoreOpen((v) => !v);
    window.addEventListener(MATERIAL_MORE_EVENT, onMore);
    return () => window.removeEventListener(MATERIAL_MORE_EVENT, onMore);
  }, [detailReady]);

  /* 所属卷名（抬头卡面包屑用）：与壳层 AppShell 同 key 同 staleTime——共用
     ['home'] 缓存 observer，零额外请求；缓存未到/失败时回落「材料集」占位 */
  const home = useQuery({
    queryKey: HOME_QUERY_KEY,
    queryFn: () => api<HomeData>('/api/home'),
    staleTime: 60_000,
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

  /* 字幕处理中：任务进度轮询（导入/重STT/重译）。queryKey 与 useMaterialActions
     一致（['jobs', materialId]）——同 key 共享缓存，两观察者互补启用（processing
     期间本查询轮询，就绪态由 hook 轮询） */
  const jobs = useQuery({
    queryKey: ['jobs', materialId],
    queryFn: () => api<{ jobs: JobDTO[] }>(`/api/jobs?materialId=${materialId}`),
    enabled: detail.data?.material.subtitleStatus === 'processing',
    // 只要材料还处于 processing 就持续轮询：任务入队有时延，首次轮询列表为空
    // 不能停（旧逻辑按「列表无活跃任务」停轮询，队还没排上就永久冻结在 0%）
    refetchInterval: () => (detail.data?.material.subtitleStatus === 'processing' ? 1500 : false),
  });
  /* 卷级动作单源（移动端抽屉与桌面工具条共用）：活跃任务/导入/整卷重译/重 STT。
     本页 jobs 查询只在 processing 轮询、就绪态由 hook 轮询（同 key 互补共享缓存）；
     任务「有 → 无」跃迁的刷新由 hook 单源负责，页面不再重复装一份 */
  const actions = useMaterialActions(materialId, detail.data?.material.subtitleStatus === 'processing');
  // 失败任务仍在列表中（failed 不过滤）：直接可见，立即刷新详情展示失败态。
  // 走 invalidateQueries 而非 detail.refetch（结果对象每渲染换新引用，挂进
  // deps 会让有失败史的材料每次渲染都重拉详情——失败任务行永不清理）
  useEffect(() => {
    if (jobs.data?.jobs.some((j) => j.status === 'failed')) {
      void qc.invalidateQueries({ queryKey: ['material', materialId] });
    }
  }, [jobs.data, qc, materialId]);

  if (detail.isLoading) {
    /* 骨架屏：与新页面同形状（抬头卡 + 播放器 + 页签轨 + 文案区），首帧
       即有结构，替代单行「装载中…」文案（本页纯 client，loading.tsx 只覆盖
       RSC 阶段，帮不上客户端 fetch） */
    return (
      <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
        <div className="mx-auto w-full max-w-6xl">
          {/* 抬头卡占位 */}
          <div className="mb-5 h-40 animate-pulse rounded-[8px] bg-surface-container md:h-44" />
          {/* 播放器占位（与音频衬面同量级高度） */}
          <div className="h-28 animate-pulse rounded-[8px] bg-surface-container md:h-36" />
          {/* 页签轨占位（5 个页签） */}
          <div className="mt-2 flex gap-1 rounded-[8px] bg-surface-container-low p-1">
            {Array.from({ length: 5 }, (_, i) => (
              <div key={i} className="h-9 flex-1 animate-pulse rounded-sm bg-surface-container" />
            ))}
          </div>
          {/* 内容区占位 */}
          <div className="mt-6 space-y-3">
            <div className="h-4 w-4/5 animate-pulse rounded-sm bg-surface-container" />
            <div className="h-4 w-3/5 animate-pulse rounded-sm bg-surface-container" />
            <div className="h-4 w-2/3 animate-pulse rounded-sm bg-surface-container" />
          </div>
        </div>
      </div>
    );
  }
  if (detail.isError || !detail.data) {
    return (
      <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
        <p role="alert" className="py-16 text-center text-body-sm text-destructive">材料不存在</p>
      </div>
    );
  }

  const { material, progress } = detail.data;
  const cues = cuesQuery.data?.cues ?? [];
  const activeJob = jobs.data?.jobs.find(isJobActive);

  /* 展示元单源：来源类型（未知类型回退音频，与首页行卡同口径）+ 所属卷名 + 上次研习三态 */
  const src = SOURCE_META[material.sourceType] ?? SOURCE_META.audio!;
  const collectionName =
    home.data?.collections.find((c) => c.id === material.collectionId)?.name ?? '材料集';
  const study = studyMeta(progress);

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
    setFollow(true); // 跟播开关随材料复位（状态上提后跨页签保持，跨材料不延续）
    setMoreOpen(false); // 抽屉不跨材料延续
  } else if (activeCueIndex >= 0 && activeCueIndex < cues.length && activeCueIndex !== stickyIdx) {
    setStickyIdx(activeCueIndex);
  }

  /* 当前句展示下标（当前句 tab 永不落空态）：激活句 → 粘滞上一句 → 落点句。
     间隙期订阅仅作暂停态间隙的重渲染触发器；播放头取当帧 store 精确值——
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
    /* 页面容器：与首页/藏经阁同款 bg-surface 冷灰页底；移动 px-5，桌面 px-10 */
    <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
      <div className="mx-auto w-full max-w-6xl">
        {/* ===== 卷首抬头卡：面包屑 + 深朱竖条衬线题名 + 韵数徽记 + 闯关（与首页同构） ===== */}
        <section className="mb-5 rounded-[8px] bg-surface-container-low p-4 shadow-sm md:p-6">
          {/* 面包屑：藏经阁（/library）→ 所属卷（/collection/[id]）→ 材料名 */}
          <nav
            aria-label="所在位置"
            className="mb-3 flex items-center gap-2 text-label-md text-on-surface-variant md:mb-4"
          >
            <Link
              href="/library"
              className="flex shrink-0 items-center gap-1 transition-colors hover:text-shell-seal"
            >
              <span className="material-symbols-outlined text-base">shelves</span>
              <span>藏经阁</span>
            </Link>
            <span aria-hidden className="text-outline/50">/</span>
            {/* 所属卷链接：命中区补足到 24px 高（LINK_HIT_24）；不可加 truncate——shrink-0 下它本就
                不触发截断，而 overflow:hidden 会把外扩的命中区裁掉 */}
            <Link
              href={`/collection/${material.collectionId}`}
              className={`shrink-0 text-title-sm tracking-wide text-on-surface transition-colors hover:text-shell-seal ${LINK_HIT_24}`}
            >
              {collectionName}
            </Link>
            <span aria-hidden className="text-outline/50">/</span>
            <span className="min-w-0 truncate text-title-sm tracking-wide text-on-surface">
              {material.title}
            </span>
          </nav>
          {/* 题名行：深朱竖条 + 衬线大标（两行截断防长题名顶飞布局）+ 闯关入口 */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <span aria-hidden className="inline-block h-7 w-2.5 shrink-0 rounded-sm bg-shell-seal md:h-8" />
              <h1
                className="line-clamp-2 font-serif text-headline-sm font-normal tracking-tight text-on-surface md:text-headline-md"
                title={material.title}
              >
                {material.title}
              </h1>
            </div>
            {/* 闯关（需求 17：听过一遍解锁）——解锁深朱实底 / 未解锁灰底压印 */}
            <Link
              href={`/material/${material.id}/challenge`}
              className={`flex shrink-0 items-center gap-1.5 rounded-sm px-3 py-1.5 text-label-md transition-colors ${
                progress?.listenedThrough
                  ? 'bg-shell-seal text-on-shell-seal shadow-sm hover:bg-primary'
                  : 'bg-surface-container text-on-surface-variant hover:bg-surface-container-high'
              }`}
            >
              <span aria-hidden className="material-symbols-outlined text-base">
                {progress?.listenedThrough ? 'military_tech' : 'lock'}
              </span>
              闯关
            </Link>
          </div>
          {/* 韵数徽记行：来源·时长 / 章回句数 / 去重词藏 / 上次研习 */}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-body-sm text-on-surface-variant">
            <MetaChip icon={src.icon} label="来源" value={`${src.label}${material.mediaDurationMs != null ? ` · ${fmtMs(material.mediaDurationMs)}` : ''}`} />
            <MetaChip icon="format_quote" label="章回句数" value={`${material.sentenceCount ?? '—'} 句`} />
            <MetaChip icon="translate" label="去重词藏" value={`${material.uniqueWordCount ?? '—'} 词`} tone="text-shell-bamboo" />
            <MetaChip icon="bookmarks" label="上次研习" value={study.value} tone={study.tone} />
          </div>
        </section>

        {/* ===== 粘滞块：<md 播放器 + 页签条同一容器吸在壳层移动顶栏（h-16）下沿——
            两件一体，页签永不被播放器盖住，视频高度可变也无需二段偏移；
            ≥md 随文流（与改前一致不吸顶） ===== */}
        <div className="sticky top-[calc(env(safe-area-inset-top)+4rem)] z-20 -mx-5 bg-surface px-5 pb-2 pt-1 shadow-shell md:static md:z-auto md:mx-0 md:bg-transparent md:p-0 md:shadow-none">
          {/* 播放器（吸顶由本块承担，Player 自身不定位） */}
          <Player
            material={material}
            cues={cues}
            initialPositionMs={initialPositionMs}
            /* 深链来源标记：?t= 定位只钳尾不贴尾回落（目标可以是末句） */
            deepLinkSeek={fromDeepLink}
          />

          {/* 页签条：压印槽 + 活动态白底染深朱（导入页签同款）；横向滚动容纳 5 个页签 */}
          {material.subtitleStatus === 'ready' && (
            <nav
              aria-label="研习模式"
              className="mt-2 flex gap-1 overflow-x-auto rounded-[8px] bg-surface-container-low p-1 text-label-md text-on-surface-variant"
            >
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
                  type="button"
                  onClick={() => setTab(key)}
                  aria-pressed={tab === key}
                  className={`shrink-0 whitespace-nowrap rounded-sm px-3 py-2 transition-colors ${
                    tab === key
                      ? 'bg-surface-container-lowest font-semibold text-shell-seal shadow-sm'
                      : 'hover:text-on-surface'
                  }`}
                >
                  {label}
                </button>
              ))}
            </nav>
          )}

          {/* 移动端任务进度线：字幕就绪且整卷任务在跑——整卷重译不翻 processing，
              页面级处理面板不出现，从任意页签/抽屉触发后靠这条线与双语精读进度条
              反馈；桌面走双语精读工具条下的进度条（md:hidden） */}
          {material.subtitleStatus === 'ready' && actions.runningJob && (
            <div className="mt-1 h-[3px] overflow-hidden rounded-full bg-surface-container-highest md:hidden">
              <div
                className="h-full rounded-full bg-primary transition-all duration-500"
                style={{ width: `${Math.max(3, actions.runningJob.progress * 100)}%` }}
              />
            </div>
          )}
        </div>

        {/* 卷级操作（整卷重译 / 重新 STT）提交失败就地提示：抽屉 / 确认弹窗此时已关，
            提示条留在页面层直到用户关闭或下一次提交（替代原生 alert） */}
        {actions.error && (
          <div
            role="alert"
            className="mt-3 flex items-start gap-2 rounded-sm border border-destructive/40 bg-destructive/5 p-3 text-body-sm text-destructive"
          >
            {/* 失败原因（api() 统一错误契约文案） */}
            <span className="min-w-0 flex-1">卷级操作失败：{actions.error}</span>
            {/* 关闭钮：收起提示条 */}
            <button
              type="button"
              aria-label="关闭提示"
              onClick={actions.dismissError}
              className="shrink-0 transition-colors hover:text-on-surface"
            >
              <span aria-hidden className="material-symbols-outlined text-base">close</span>
            </button>
          </div>
        )}

        {/* 移动端「更多」抽屉（顶栏 ⋮ 开合；条件挂载，关闭即卸载复位内部状态。
            fixed z-50 直接参与根层叠上下文，盖住粘滞块 z-20 / 顶栏底栏 z-30 /
            侍读悬浮球 z-40，无需 portal） */}
        {moreOpen && (
          <MoreSheet
            material={material}
            actions={actions}
            follow={follow}
            onFollowChange={setFollow}
            onClose={() => setMoreOpen(false)}
          />
        )}

        {/* 字幕未就绪：处理进度面板；就绪：页签内容 */}
        {material.subtitleStatus !== 'ready' ? (
          <ProcessingPanel
            status={material.subtitleStatus}
            job={activeJob ?? null}
            failedJob={jobs.data?.jobs.find((j) => j.status === 'failed') ?? null}
            onRetry={() => void detail.refetch()}
          />
        ) : (
          <div className="min-h-50dvh">
            {tab === 'current' && <CurrentSentenceTab cue={activeCue} index={displayIdx} materialId={materialId} />}
            {tab === 'bilingual' && (
              <BilingualTab cues={cues} material={material} follow={follow} onFollowChange={setFollow} actions={actions} />
            )}
            {tab === 'dictation' && <DictationTab cues={cues} />}
            {tab === 'shadowing' && <ShadowingTab cues={cues} />}
            {/* 测验页签保持挂载、仅切换显隐：作答与判分是组件局部状态，条件挂载会在切走时清空，
                且它不依赖播放器实例。key 绑材料 id：换材时重挂，上一份材料的作答 / 出题任务状态不带过去。
                其余页签照旧条件挂载（听写 / 跟读也有自持状态，切走即丢是现行为，未在本批改动） */}
            <div hidden={tab !== 'quiz'}>
              <QuizTab key={materialId} materialId={materialId} active={tab === 'quiz'} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 韵数徽记 chip（抬头卡用，首页「在卷材料/卷册总长」同款结构单源）：
 * 压印底 + 图标 + 标签 + 加粗值
 * @param props.icon 图标名（Material Symbols ligature）
 * @param props.label 标签文案（含冒号）
 * @param props.value 值文案
 * @param props.tone 值色调类（默认浓墨；竹青/深朱由调用处指定）
 */
function MetaChip({
  icon,
  label,
  value,
  tone = 'text-on-surface',
}: {
  icon: string;
  label: string;
  value: string;
  tone?: string;
}) {
  return (
    <span className="flex items-center gap-1.5 rounded-sm bg-surface-container px-2 py-1">
      <span aria-hidden className="material-symbols-outlined text-[18px] text-outline">
        {icon}
      </span>
      <span>
        {label}：<strong className={`text-title-sm ${tone}`}>{value}</strong>
      </span>
    </span>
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
      <div className="mt-6 rounded-[8px] border border-destructive/40 bg-destructive/5 p-6 text-center">
        <p className="font-serif text-lg text-on-surface">字幕处理失败</p>
        <p className="mt-2 break-all text-body-sm text-on-surface-variant">{failedJob?.error ?? '未知错误'}</p>
        {/* 重试 = 触发一次 jobs 轮询（惰性恢复会重挂未终态任务）；失败态则走重新 STT */}
        <button
          onClick={() => {
            onRetry();
          }}
          className="mt-4 rounded-sm bg-shell-seal px-4 py-2 text-label-md text-on-shell-seal shadow-sm transition-colors hover:bg-primary"
        >
          刷新状态
        </button>
      </div>
    );
  }
  return (
    <div className="mt-6 rounded-[8px] bg-surface-container-lowest p-6 shadow-sm">
      <div className="flex items-center justify-between text-label-md text-ochre">
        <span className="truncate">{job?.message ?? '字幕生成排队中…'}</span>
        <span className="tabular-nums">{Math.round((job?.progress ?? 0) * 100)}%</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-container-highest">
        <div
          className="h-full rounded-full bg-primary transition-all duration-500"
          style={{ width: `${Math.max(3, (job?.progress ?? 0) * 100)}%` }}
        />
      </div>
      <p className="mt-3 text-body-sm text-on-surface-variant">
        转写与翻译在本地引擎进行，长音频可能需要几分钟；可离开此页，任务会继续。
      </p>
    </div>
  );
}
