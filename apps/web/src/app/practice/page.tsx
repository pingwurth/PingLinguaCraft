'use client';

/**
 * 演练场页（底部导航「演练闯关」入口）
 *
 * 可练习材料的快捷入口（字幕就绪即可听写/跟读/测验）+ 全局错题回顾；
 * 顶部挂 FSRS-6 智能复习入口（M4 已交付，跳 /review）。
 * 视觉：案头壳稿冷灰词汇，入口行卡与首页材料行卡同构（白卡 + 图标块 + 标题/元信息）。
 */

import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { errMsg } from '@/lib/format';
import { isLoadFailure } from '@/lib/queries';
import { quizTypeLabel } from '@/lib/quiz';

/** 材料行（演练入口用） */
interface PracticeMaterial {
  id: number;
  title: string;
  sourceType: string;
  sentenceCount: number | null;
  mediaDurationMs: number | null;
}

/** 全局错题形态 */
interface GlobalWrong {
  materialId: number;
  type: string;
  questionJson: string;
  userAnswer: string | null;
  createdAt: string;
}

/** 错题接口（GET /api/materials/[id]/quiz/attempt）返回的单条记录 */
interface WrongRecord {
  type: string;
  question: unknown;
  userAnswer: string | null;
  createdAt: string;
}

/**
 * 入口行卡（复习入口 / 可练习材料共用形态：图标块 + 标题 + 元信息 + 右侧箭头）
 * @param props.href     跳转地址
 * @param props.icon     图标名（Material Symbols ligature）
 * @param props.title    标题
 * @param props.meta     元信息（注脚色）
 */
function EntryRow({ href, icon, title, meta }: { href: string; icon: string; title: string; meta: string }) {
  return (
    /* 行卡：白卡 + 悬浮加深投影（整行皆链接） */
    <Link
      href={href}
      className="flex items-center gap-4 rounded-[8px] bg-surface-container-lowest p-4 shadow-sm transition-shadow hover:shadow-md md:p-5"
    >
      {/* 来源图标块（压印底 + 深朱图标） */}
      <span
        aria-hidden
        className="flex size-12 shrink-0 items-center justify-center rounded-sm bg-surface-container text-shell-seal"
      >
        <span className="material-symbols-outlined text-[26px]">{icon}</span>
      </span>
      {/* 标题 + 元信息 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-title-sm text-on-surface">{title}</span>
        <span className="mt-0.5 text-body-sm text-outline">{meta}</span>
      </div>
      {/* 进入箭头 */}
      <span aria-hidden className="material-symbols-outlined shrink-0 text-[22px] text-outline">
        chevron_right
      </span>
    </Link>
  );
}

/**
 * 演练场页组件
 */
export default function PracticePage() {
  const [showWrong, setShowWrong] = useState(false);

  /* 全部就绪材料（借材料集接口逐集拉取太繁；M2 简化：最近就绪材料 —— 复用 /api/jobs 不合适，
     这里直接用收藏接口？不 —— 引入轻量列表：借 collections + 首页分页接口逐集拉会多请求。
     实际实现：给演练页一个「最近材料」视图，直接遍历集合接口） */
  const recent = useQuery({
    queryKey: ['practice-materials'],
    queryFn: async () => {
      const cols = await api<{ collections: Array<{ id: number; name: string }> }>('/api/collections');
      // 各卷并行拉取：逐卷 await 会把装载时间随卷数线性累加（9 卷串行比并行慢 4 倍以上）。
      // Promise.all 保序，任一失败整体失败——与原串行写法同语义
      const focus = cols.collections.slice(0, 10);
      const lists = await Promise.all(
        focus.map((c) =>
          api<{ materials: PracticeMaterial[] }>(
            `/api/collections/${c.id}/materials?page=1&pageSize=50&status=ready`
          )
        )
      );
      return focus
        .flatMap((c, i) => lists[i]!.materials.map((m) => ({ ...m, collectionName: c.name })))
        .slice(0, 30);
    },
  });

  /* 全局错题（跨材料）—— 复用 quiz attempt 接口需要按材料查；M2 演练页取最近练习过的材料错题：
     简化为列出最近材料的错题入口（避免新增全局接口） */
  const recentWrong = useQuery({
    queryKey: ['practice-wrong'],
    queryFn: async () => {
      const mats = (recent.data ?? []).slice(0, 8);
      // 各材料并行拉取错题（同上：串行 8 次是线性放大装载时间）；保序拼接
      const wrongs = await Promise.all(
        mats.map((m) => api<{ wrong: WrongRecord[] }>(`/api/materials/${m.id}/quiz/attempt`))
      );
      return mats
        .flatMap((m, i) =>
          wrongs[i]!.wrong.slice(0, 3).map(
            (w): GlobalWrong => ({
              materialId: m.id,
              type: w.type,
              questionJson: JSON.stringify(w.question),
              userAnswer: w.userAnswer,
              createdAt: w.createdAt,
            })
          )
        )
        .slice(0, 10);
    },
    enabled: showWrong && !!recent.data,
    // 收起 / 展开会翻转 enabled：不留新鲜窗口的话每次再展开都把前 8 个材料的 attempt 重取一遍
    staleTime: 60_000,
  });

  /** 可练习材料：装载 / 失败 / 空 / 列表（早返回，不嵌套三元） */
  const renderRecent = () => {
    if (recent.isLoading) return (
      /* 装载中 */
      <p className="py-12 text-center text-body-sm text-on-surface-variant">装载中…</p>
    );
    // 判据是「没有数据」：到手后的后台重取失败也会置 isError，那时缓存还在、照常可练
    if (isLoadFailure(recent)) return (
      /* 装载失败（失败 ≠ 空） */
      <p className="py-12 text-center text-body-sm text-destructive">
        可练习材料装载失败：{errMsg(recent.error)}
      </p>
    );
    if ((recent.data ?? []).length === 0) return (
      /* 空态：首页空态惯用语 */
      <section className="flex flex-col items-center justify-center rounded-[8px] border border-dashed border-outline-variant/60 bg-surface-container-lowest/50 px-6 py-16 text-center">
        {/* 空态图标 */}
        <span aria-hidden className="material-symbols-outlined mb-3 text-4xl text-outline">
          sports_esports
        </span>
        {/* 空态标题 */}
        <p className="font-serif text-lg text-on-surface">暂无可练习的材料</p>
        {/* 空态引导 */}
        <p className="mt-1 max-w-sm text-body-sm text-on-surface-variant">
          导入音视频或文本（字幕就绪后即可演练）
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
    );
    return (
      /* 材料入口行卡列表 */
      <div className="flex flex-col gap-3">
        {(recent.data ?? []).map((m) => (
          <EntryRow
            key={m.id}
            href={`/material/${m.id}`}
            icon="menu_book"
            title={m.title}
            meta={`${m.collectionName} · ${m.sentenceCount ?? '—'} 句`}
          />
        ))}
      </div>
    );
  };

  /** 最近错题：装载 / 失败 / 空 / 列表（早返回，不嵌套三元） */
  const renderWrong = () => {
    // 错题查询依赖材料列表：列表失败 / 在途时它是禁用态（isLoading=false、data 为空），
    // 不拦就会落进下面的「没有错题记录」——把「装不出来」说成「没有」
    // 判据是「没有数据」而不是 isError：列表到手后的后台重取失败也会置 isError，那时缓存还在、照常可答
    if (isLoadFailure(recent)) return (
      /* 材料列表失败：说明错题不可用的原因 */
      <p className="p-3 text-center text-body-sm text-destructive">材料列表装载失败，错题暂不可用</p>
    );
    if (!recent.data || recentWrong.isLoading) return (
      /* 装载中（材料列表在途时错题查询尚未启用，同样走这里，不留一片空白） */
      <p className="p-3 text-center text-body-sm text-on-surface-variant">错题装载中…</p>
    );
    if (isLoadFailure(recentWrong)) return (
      /* 装载失败（同样只在没有缓存时接管） */
      <p className="p-3 text-center text-body-sm text-destructive">
        错题装载失败：{errMsg(recentWrong.error)}
      </p>
    );
    if ((recentWrong.data ?? []).length === 0) return (
      /* 空态 */
      <p className="rounded-sm border border-dashed border-outline-variant/60 p-4 text-center text-body-sm text-on-surface-variant">
        没有错题记录（先去测验标签页做一套题）
      </p>
    );
    return (
      /* 错题条目卡 */
      (recentWrong.data ?? []).map((w, i) => {
        // 渲染期 JSON.parse 逐条防护：单行脏数据（历史手工改动/截断）不再炸整页
        let q: { stem?: string; sentence?: string; question?: string } = {};
        try {
          q = JSON.parse(w.questionJson) as typeof q;
        } catch {
          q = {};
        }
        return (
          <Link
            key={i}
            href={`/material/${w.materialId}`}
            className="block rounded-[8px] bg-surface-container-lowest p-3 shadow-sm transition-shadow hover:shadow-md"
          >
            {/* 题干（题型标签 + 题面） */}
            <p className="line-clamp-2 text-body-sm text-on-surface">
              <span className="mr-1 text-outline">
                [{quizTypeLabel(w.type)}]
              </span>
              {q.stem ?? q.sentence ?? q.question}
            </p>
            {/* 你的作答（self-ok = 问答题自评「我掌握了」，非未掌握） */}
            {w.userAnswer && (
              <p className="mt-1 text-label-sm text-destructive">
                你的作答：{w.userAnswer === 'self-ok' ? '（自评已掌握）' : w.userAnswer}
              </p>
            )}
          </Link>
        );
      })
    );
  };

  return (
    /* 页面容器：与首页同款冷灰页底；内容窄列 */
    <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
      <div className="mx-auto w-full max-w-4xl">
        {/* 页头：小签 + 衬线大标 + 副标 */}
        <header className="mb-6 flex flex-col gap-1">
          {/* 卷首小签 */}
          <span className="self-start rounded-xl bg-surface-container-high px-2 py-0.5 text-label-sm uppercase tracking-widest text-on-surface-variant">
            演练闯关 · 听写跟读测验
          </span>
          {/* 页标题 */}
          <h1 className="font-serif text-headline-md font-normal tracking-tight text-on-surface md:text-headline-lg">
            演练场
          </h1>
          {/* 副标 */}
          <p className="text-body-sm text-on-surface-variant">听写 · 跟读 · 测验 —— 进入材料的练习标签页开始</p>
        </header>

        {/* 智能复习入口（M4：FSRS-6，需求 18） */}
        <div className="mb-6">
          <ReviewEntry />
        </div>

        {/* 可练习材料列表（三态分离：装载 / 失败 / 空 / 列表） */}
        {renderRecent()}

        {/* 全局错题入口（手风琴：点表头展开 / 收起） */}
        <section className="mt-8">
          {/* 手风琴表头 */}
          <button
            type="button"
            aria-expanded={showWrong}
            onClick={() => setShowWrong((v) => !v)}
            className="flex w-full items-center gap-3 rounded-[8px] bg-surface-container-lowest px-4 py-3 text-left shadow-sm transition-shadow hover:shadow-md"
          >
            {/* 表头图标 */}
            <span aria-hidden className="material-symbols-outlined text-lg text-shell-seal">
              history
            </span>
            {/* 表头标题 */}
            <span className="flex-1 text-title-sm text-on-surface">最近错题回顾</span>
            {/* 展开箭头（展开时翻转） */}
            <span
              aria-hidden
              className={`material-symbols-outlined text-lg text-outline transition-transform ${showWrong ? 'rotate-180' : ''}`}
            >
              expand_more
            </span>
          </button>
          {showWrong && (
            <div className="mt-2 flex flex-col gap-2">
              {renderWrong()}
            </div>
          )}
        </section>

        {/* 脚注 */}
        <p className="mt-8 text-label-sm text-outline">更多练习方式（跟读评分、闯关）随材料页陆续就位。</p>
      </div>
    </div>
  );
}

/**
 * 智能复习入口（到期/新词统计 + 进入复习）
 */
function ReviewEntry() {
  // statsOnly=1 短路：只取三个统计数字，不建队/不取干扰池（那是复习页的活）
  const stats = useQuery({
    queryKey: ['review-queue-stats'],
    queryFn: () =>
      api<{ stats: { totalWords: number; dueCount: number; newCount: number } }>('/api/review/queue?statsOnly=1'),
  });
  const s = stats.data?.stats;
  return (
    <EntryRow
      href="/review"
      icon="self_improvement"
      title="智能复习 · 记忆轮转"
      meta={s ? `${s.dueCount} 词到期 · ${s.newCount} 新词待记 · 词库 ${s.totalWords}` : 'FSRS-6 调度的多题型训练'}
    />
  );
}
