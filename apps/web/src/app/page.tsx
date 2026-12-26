'use client';

/**
 * 首页 —— 案头今研（结构参照设计稿 首页/code.html：卷首抬头 + 卷内材料列表）
 *
 * 首页不再是藏经阁全库（移至 /library，由侧栏「藏经阁库」条目进入），而是聚焦
 * 「今研之卷」：优先落座续研书签所在卷（口径恒同卷），无书签再取最近研习
 * （lastStudiedAt 最大）卷，全库未开卷时回落库序首卷，给出一屏可续研的工作台——
 * - 卷首抬头卡：面包屑（藏经阁 / 卷名 + 私享藏本）+ 卷名 + 题记引文 +
 *   韵数徽记（在卷材料 / 卷册总长 / 经卷句藏 / 最近研习）+ 导入/入卷动作 +
 *   卷册修研总度缎带（进度 + 续研书签「第 N 句」即刻续研）；
 *   卡角以卷面印文（或卷名首字）作淡朱水印
 * - 检索与筛选工具栏：卷内标题轻检索 + 研习状态筛选（全部/研习中/已完卷/未开卷，
 *   客户端过滤，不另起请求）
 * - 卷内材料列表：逐篇韵数四格（章回句数 / 去重词藏 / 校订状态 / 研读进度）+
 *   状态动作（继续精读 / 开启首研 / 复读温习 / 查看失败原因）+ 移出本卷（软删）；
 *   处理中材料内联任务进度（轮询 /api/jobs）；研习中/已完卷卡片左缘落色条
 * - 底部研习小笺：语流听席 / 静思复习 / 研习手册快捷入口
 * 卷首抬头卡与行卡的实现是单源（features/home 的 CollectionHeader / MaterialRow，
 * 材料集详情页同款复用）；本页只负责今研卷选取、检索筛选与移出动作。
 * 入口约定：首页不入导航菜单，统一由左上角品牌区（Logo）进入。
 * 数据：GET /api/home（与壳层共享 ['home'] 查询缓存，零额外聚合请求）+
 * GET /api/collections/[id]/materials（每条材料附位图口径 progress，core 契约）。
 */

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type MaterialListItem } from '@/lib/api';
import { MATERIAL_PAGE_MAX } from '@/lib/limits';
import { errMsg } from '@/lib/format';
import { isLoadFailure } from '@/lib/queries';
import { INPUT_CLS, LINK_HIT_24 } from '@/lib/ui-classes';
import { CollectionHeader } from '@/features/home/CollectionHeader';
import { MaterialRow, studyState, type StudyState } from '@/features/home/MaterialRow';
import { HOME_QUERY_KEY } from '@/features/home/query-keys';
import type { HomeCollection, HomeData, HomeResumePoint } from '@/features/home/types';

/** 筛选档位：全部 + 三种研习状态 */
type StudyFilter = 'all' | StudyState;

/** 卷内材料列表页大小（顶格 API 上限：首页定位速览，超量走「入卷查阅」分页） */
const FOCUS_PAGE_SIZE = MATERIAL_PAGE_MAX;

/**
 * 首页组件：案头今研（聚焦最近研习的材料集）
 */
export default function HomePage() {
  const qc = useQueryClient();
  /* 卷内轻检索关键词 + 研习状态筛选档位（均客户端过滤） */
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StudyFilter>('all');

  /* 首页聚合（与壳层共享 ['home'] 缓存：卷列表/统计/续研书签一次到位） */
  const home = useQuery({ queryKey: HOME_QUERY_KEY, queryFn: () => api<HomeData>('/api/home') });
  const collections = useMemo(() => home.data?.collections ?? [], [home.data]);

  /* 今研之卷选取：优先落座续研书签所在卷（resume 的材料口径比 lastStudiedAt 窄：
   * 只取就绪材料且观测到任一句（maxCueIndex≥0）的最新行——按 lastStudiedAt
   * 选卷会出现「卷首说未开卷、同卡进度却 >0」的自相矛盾）；无书签再取
   * lastStudiedAt 最大卷，全库从未开卷时按库序回落首卷 */
  const resumePoint = home.data?.resume ?? null;
  const focus = useMemo(() => {
    if (collections.length === 0) return null;
    const resumeCol = resumePoint
      ? collections.find((c) => c.id === resumePoint.collectionId)
      : undefined;
    if (resumeCol) return resumeCol;
    let best: HomeCollection = collections[0]!;
    for (const c of collections) {
      if ((c.lastStudiedAt ?? 0) > (best.lastStudiedAt ?? 0)) best = c;
    }
    return best;
  }, [collections, resumePoint]);
  const focusId = focus?.id ?? null;

  /* 卷内材料（pageSize 顶格 100：首页定位速览；更多材料由「入卷查阅」分页承接），
     处理中存在时轮询刷新字幕状态 */
  const list = useQuery({
    queryKey: ['focus-materials', focusId],
    queryFn: () => {
      if (focusId === null) throw new Error('未选定今研之卷');
      return api<{ materials: MaterialListItem[]; total: number }>(
        `/api/collections/${focusId}/materials?page=1&pageSize=${FOCUS_PAGE_SIZE}`
      );
    },
    enabled: focusId !== null,
    refetchInterval: (q) =>
      q.state.data?.materials.some((m) => m.subtitleStatus === 'processing') ? 2500 : false,
  });
  const materials = useMemo(() => list.data?.materials ?? [], [list.data]);

  /* 续研书签（归属今研之卷时才在缎带展示；卷不符静默降级为「尚未开卷」注记） */
  const resume: HomeResumePoint | null =
    home.data?.resume && home.data.resume.collectionId === focusId ? home.data.resume : null;

  /* 移出本卷（软删除；DELETE /api/materials/[id]）：
   * 成功后失效首页聚合/今研卷列表/集详情（materialCount 等随之刷新）。
   * 确认走共享 ConfirmDialog（与删卷同款，含进行中封路与失败就地展示）；
   * 软删保留库内数据但应用内暂无恢复入口，文案不承诺可恢复 */
  const [removingTarget, setRemovingTarget] = useState<MaterialListItem | null>(null);
  const removeMaterial = useMutation({
    mutationFn: (id: number) => api(`/api/materials/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setRemovingTarget(null);
      void qc.invalidateQueries({ queryKey: HOME_QUERY_KEY });
      void qc.invalidateQueries({ queryKey: ['focus-materials'] });
      void qc.invalidateQueries({ queryKey: ['collection'] });
    },
  });

  /**
   * 打开移出确认弹窗
   * @param m 待移出材料
   */
  const confirmRemoveMaterial = (m: MaterialListItem) => {
    setRemovingTarget(m);
  };

  /* 筛选档位计数（基于全量卷内材料，与筛选结果无关，供药丸角标） */
  const counts = useMemo(() => {
    const c: Record<StudyFilter, number> = { all: materials.length, studying: 0, done: 0, fresh: 0 };
    for (const m of materials) c[studyState(m)] += 1;
    return c;
  }, [materials]);

  /* 卷内全量位次表（id → 序号）：行卡「卷内 · NN」取号 O(1)，不逐行 indexOf */
  const indexById = useMemo(() => {
    const map = new Map<number, number>();
    materials.forEach((m, i) => map.set(m.id, i));
    return map;
  }, [materials]);

  /* 卷内轻筛：标题关键词（大小写不敏感）+ 研习状态档位 */
  const filtered = useMemo(() => {
    const kw = query.trim().toLowerCase();
    return materials.filter((m) => {
      if (kw !== '' && !m.title.toLowerCase().includes(kw)) return false;
      return filter === 'all' || studyState(m) === filter;
    });
  }, [materials, query, filter]);

  return (
    /* 页面容器：与藏经阁同款 bg-surface 冷灰页底；移动 px-5，桌面 px-10 */
    <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
      {home.isLoading ? (
        /* 聚合数据装载中 */
        <p className="py-16 text-center text-body-sm text-on-surface-variant">装载中…</p>
      ) : isLoadFailure(home) ? (
        /* 查询失败且无缓存 ≠ 空库：落到空态会误导用户以为数据丢失；有缓存时后台重取偶发失败保留旧聚合 */
        <p className="py-16 text-center text-body-sm text-destructive">
          首页装载失败：{errMsg(home.error)}
        </p>
      ) : !focus ? (
        /* ===== 空库引导：书斋虚位以待（立卷在藏经阁，导入可直达） ===== */
        <section className="flex flex-col items-center justify-center rounded-[8px] border border-dashed border-outline-variant/60 bg-surface-container-lowest/50 px-6 py-16 text-center">
          <span className="material-symbols-outlined mb-3 text-4xl text-outline">local_library</span>
          <p className="font-serif text-lg text-on-surface">书斋虚位以待</p>
          <p className="mt-1 max-w-sm text-body-sm text-on-surface-variant">
            先到藏经阁立一卷，再导入音视频自动生成字幕，或导入文本自动生成音频——案头今研之卷会随研习自动落座于此。
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/library"
              className="flex items-center gap-1.5 rounded-sm bg-shell-seal px-4 py-2 text-title-sm text-on-shell-seal transition-colors hover:bg-primary"
            >
              <span className="material-symbols-outlined text-lg">create_new_folder</span>
              去藏经阁立卷
            </Link>
            <Link
              href="/import"
              className="flex items-center gap-1.5 rounded-sm bg-surface-container px-4 py-2 text-title-sm text-on-surface transition-colors hover:bg-surface-container-high"
            >
              <span className="material-symbols-outlined text-lg">library_add</span>
              直接导入材料
            </Link>
          </div>
        </section>
      ) : (
        <>
          {/* ===== ① 卷首抬头卡：面包屑 + 卷名/题记/韵数徽记 + 动作组 + 修研总度缎带 ===== */}
          <CollectionHeader
            collection={focus}
            resume={resume}
            /* 动作组：导入到本卷（主）/ 入卷查阅（次；编辑装帧与删除在详情页页头） */
            actions={
              <>
                <Link
                  href={`/import?collectionId=${focus.id}`}
                  className="flex items-center justify-center gap-1.5 rounded-sm bg-shell-seal px-4 py-2.5 text-label-md text-on-shell-seal shadow-sm transition-colors hover:bg-primary"
                >
                  <span className="material-symbols-outlined text-[18px]">add_box</span>
                  导入新材料到此集
                </Link>
                <Link
                  href={`/collection/${focus.id}`}
                  className="flex items-center justify-center gap-1.5 rounded-sm bg-surface-container px-4 py-2.5 text-label-md text-on-surface transition-colors hover:bg-surface-container-high"
                >
                  <span className="material-symbols-outlined text-[18px]">checklist</span>
                  入卷查阅 · 编辑装帧
                </Link>
              </>
            }
          />

          {/* ===== ② 检索与筛选工具栏：卷内标题检索 + 研习状态药丸 ===== */}
          <section className="mb-4 flex flex-col gap-3 rounded-[8px] bg-surface-container-lowest p-3 shadow-sm lg:flex-row lg:items-center lg:justify-between">
            {/* 卷内检索输入（客户端过滤，Enter 无表单语义） */}
            <div className="relative max-w-lg flex-1">
              <span
                aria-hidden
                className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-outline"
              >
                search
              </span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="检索卷内材料标题…"
                aria-label="卷内材料检索"
                className={`w-full py-2 pl-9 pr-3 text-body-sm ${INPUT_CLS}`}
              />
            </div>
            {/* 研习状态药丸：活动态白底染深朱（计数角标随全量材料实时变化） */}
            <div className="flex items-center gap-1 overflow-x-auto rounded-[8px] bg-surface-container-low p-0.5 text-label-md text-on-surface-variant">
              {(
                [
                  { key: 'all', label: `全部 (${counts.all})` },
                  { key: 'studying', label: `研习中 (${counts.studying})` },
                  { key: 'done', label: `已完卷 (${counts.done})` },
                  { key: 'fresh', label: `待启卷 (${counts.fresh})` },
                ] as Array<{ key: StudyFilter; label: string }>
              ).map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => setFilter(p.key)}
                  aria-pressed={filter === p.key}
                  className={`shrink-0 rounded-sm px-3 py-1 transition-colors ${
                    filter === p.key
                      ? 'bg-surface-container-lowest font-semibold text-shell-seal shadow-sm'
                      : 'hover:text-on-surface'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </section>

          {/* ===== ③ 卷内材料列表：空态三分（装载失败 / 此卷尚空 / 检索无果） ===== */}
          {list.isLoading ? (
            <p className="py-16 text-center text-body-sm text-on-surface-variant">
              卷内材料装载中…
            </p>
          ) : isLoadFailure(list) ? (
            <p className="py-16 text-center text-body-sm text-destructive">
              卷内材料装载失败：{errMsg(list.error)}
            </p>
          ) : materials.length === 0 ? (
            <section className="flex flex-col items-center justify-center rounded-[8px] border border-dashed border-outline-variant/60 bg-surface-container-lowest/50 px-6 py-16 text-center">
              <span className="material-symbols-outlined mb-3 text-4xl text-outline">
                import_contacts
              </span>
              <p className="font-serif text-lg text-on-surface">此卷尚空</p>
              <p className="mt-1 max-w-sm text-body-sm text-on-surface-variant">
                导入音视频自动生成双语字幕，或导入文本自动生成音频，开始研习。
              </p>
              <Link
                href={`/import?collectionId=${focus.id}`}
                className="mt-4 flex items-center gap-1.5 rounded-sm bg-shell-seal px-4 py-2 text-title-sm text-on-shell-seal transition-colors hover:bg-primary"
              >
                <span className="material-symbols-outlined text-lg">add_box</span>
                导入新材料到此集
              </Link>
            </section>
          ) : filtered.length === 0 ? (
            <p className="py-10 text-center text-body-sm text-outline">
              未检得相合的材料——换个关键词或筛选档位试试。
            </p>
          ) : (
            <section className="flex flex-col gap-3">
              {filtered.map((m) => (
                <MaterialRow
                  key={m.id}
                  m={m}
                  /* 序号按卷内全量位次（筛选只隐藏不重排，卷内 · NN 稳定） */
                  index={indexById.get(m.id) ?? 0}
                  removing={removeMaterial.isPending && removeMaterial.variables === m.id}
                  onRemove={() => confirmRemoveMaterial(m)}
                />
              ))}
            </section>
          )}

          {/* 超量注记：列表只取首页速览的页大小，超过时明示总量防与「在卷材料 N 篇」打架 */}
          {list.data != null && list.data.total > materials.length && (
            <p className="mt-3 text-center text-label-sm text-outline">
              仅显示前 {FOCUS_PAGE_SIZE} 篇 · 共 {list.data.total} 篇——「入卷查阅」看全部
            </p>
          )}

          {/* ===== 移出材料确认弹窗（共享 ConfirmDialog；软删文案不承诺恢复） ===== */}
          <ConfirmDialog
            open={removingTarget !== null}
            title="移出本卷"
            icon="folder_delete"
            destructive
            pending={removeMaterial.isPending}
            error={removeMaterial.isError ? removeMaterial.error.message : null}
            confirmLabel="确认移出"
            onConfirm={() => {
              if (removingTarget !== null) removeMaterial.mutate(removingTarget.id);
            }}
            onClose={() => {
              setRemovingTarget(null);
              removeMaterial.reset();
            }}
            body={
              removingTarget && (
                <>
                  将「<strong className="text-on-surface">{removingTarget.title}</strong>」移出本卷？
                  <span className="mt-1 block">软删除：媒体与研习进度保留在库中（应用内暂无恢复入口）。</span>
                </>
              )
            }
          />

          {/* ===== ④ 底部研习小笺：研习法门建议 + 三处快捷入口 ===== */}
          <section className="mt-10 flex flex-col items-start justify-between gap-4 rounded-[8px] bg-surface-container-low p-5 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <span aria-hidden className="material-symbols-outlined mt-0.5 text-2xl text-shell-seal">
                auto_stories
              </span>
              <div className="flex flex-col">
                <span className="font-serif text-headline-sm text-on-surface">研习小笺</span>
                <span className="mt-0.5 max-w-2xl text-body-sm text-on-surface-variant">
                  精读逐句研磨之余，不妨以语流听席整篇盲听磨耳，收盘后到静思复习过一遍今日生词；词根词源的深研法门备在研习手册。
                </span>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-4">
              <Link
                href="/stream"
                className={`flex items-center gap-1 text-title-sm text-shell-bamboo transition-colors hover:text-on-surface ${LINK_HIT_24}`}
              >
                <span>语流听席</span>
                <span aria-hidden className="material-symbols-outlined text-[18px]">
                  arrow_forward
                </span>
              </Link>
              <Link
                href="/review"
                className={`flex items-center gap-1 text-title-sm text-shell-bamboo transition-colors hover:text-on-surface ${LINK_HIT_24}`}
              >
                <span>静思复习</span>
                <span aria-hidden className="material-symbols-outlined text-[18px]">
                  arrow_forward
                </span>
              </Link>
              <Link
                href="/manual"
                className={`flex items-center gap-1 text-title-sm text-shell-bamboo transition-colors hover:text-on-surface ${LINK_HIT_24}`}
              >
                <span>研习手册</span>
                <span aria-hidden className="material-symbols-outlined text-[18px]">
                  arrow_forward
                </span>
              </Link>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
