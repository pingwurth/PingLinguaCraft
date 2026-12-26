'use client';

/**
 * 句藏页（需求 13：句子收藏自定义分类、AI 解析查看/重新生成、笔记）
 *
 * 分类筛选 + 新建分类；收藏卡（出处 / 原句 / 译文 / 分类下拉 / 解析生成与展开）。
 * 视觉：案头壳稿冷灰词汇，与首页同构（分类药丸 = 首页分段药丸；收藏卡 = 白卡）。
 */

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MarkdownView } from '@/components/MarkdownView';
import { api } from '@/lib/api';
import { errMsg } from '@/lib/format';
import { CATEGORY_NAME_MAX } from '@/lib/limits';
import { isLoadFailure } from '@/lib/queries';
import { INPUT_CLS, SECONDARY_BTN_SM } from '@/lib/ui-classes';

/** 失败提示文案（页内各处同一拼法：<操作>失败：<原因>；原因统一走 errMsg 单源，非 Error 不把 undefined/null 拼进文案） */
const failText = (label: string, err: unknown) => `${label}失败：${errMsg(err)}`;

/** 分类形态 */
interface CategoryDTO {
  id: number;
  name: string;
}

/** 解析键文案（早返回拍平四态：进行中示忙 / 已有解析可重生成 / 上次失败可重试 / 尚无解析） */
function analyzeLabel(status: FavoriteDTO['aiAnalysisStatus']): string {
  if (status === 'pending') return '解析中…';
  if (status === 'ready') return '重新解析';
  if (status === 'failed') return '重新生成解析';
  return '生成解析';
}

/** 收藏形态 */
interface FavoriteDTO {
  id: number;
  /** 原句消亡（重 STT/重导入）后为 null——文本走快照，仅失去句内定位 */
  cueId: number | null;
  categoryId: number | null;
  aiAnalysisMd: string | null;
  aiAnalysisStatus: 'none' | 'pending' | 'ready' | 'failed';
  noteMd: string | null;
  textEn: string | null;
  textZh: string | null;
  materialId: number | null;
  materialTitle: string | null;
}

/**
 * 句藏页组件
 */
export default function FavoritesPage() {
  const [filterCat, setFilterCat] = useState<number | null>(null);
  const [newCat, setNewCat] = useState('');
  const [expanded, setExpanded] = useState<number | null>(null);
  /* 改分类 / 重新解析的失败（按收藏 id 就地显示；成功即清） */
  const [opError, setOpError] = useState<Record<number, string>>({});
  /** 记下某张卡某一步操作的失败信息（带操作名：改分类与重新解析共用一个槽位，
   *  只放服务端原文的话分不清是哪一步失败） */
  const noteOpError = (id: number, label: string, err: unknown) =>
    setOpError((prev) => ({ ...prev, [id]: failText(label, err) }));
  /** 清掉某张卡的操作失败信息（操作成功或再次发起时；不留空串键） */
  const clearOpError = (id: number) =>
    setOpError((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });

  /* 收藏 + 分类 */
  const list = useQuery({
    queryKey: ['favorites', filterCat],
    queryFn: () =>
      api<{ favorites: FavoriteDTO[]; categories: CategoryDTO[] }>(
        filterCat ? `/api/favorites?categoryId=${filterCat}` : '/api/favorites'
      ),
    refetchInterval: (q) =>
      q.state.data?.favorites.some((f) => f.aiAnalysisStatus === 'pending') ? 2500 : false,
  });

  /* 建分类 */
  const createCat = useMutation({
    mutationFn: () => api('/api/favorite-categories', { method: 'POST', body: JSON.stringify({ name: newCat }) }),
    onSuccess: () => {
      setNewCat('');
      void list.refetch();
    },
  });

  /* 重新生成解析 */
  const reanalyze = useMutation({
    mutationFn: (id: number) => api(`/api/favorites/${id}?action=reanalyze`, { method: 'POST' }),
    // 再次发起前排空上一次的失败提示（点了没反应却还弹着旧报错会误导）
    onMutate: (id) => clearOpError(id),
    onSuccess: (_r, id) => {
      clearOpError(id);
      void list.refetch();
    },
    // 失败原因要看得到：原句已消亡时服务端特意回 400 说明，静默的话用户只会觉得按钮没反应
    onError: (err, id) => noteOpError(id, '重新解析', err),
    // 失败也回取一次：请求是先落 pending 再建任务，响应丢失时服务端可能已在跑甚至已完成，
    // 不回取的话本页状态停在 ready、轮询不启动，用户会重复点击再建任务
    onSettled: () => void list.refetch(),
  });

  /* 改分类 */
  const changeCat = useMutation({
    mutationFn: (v: { id: number; categoryId: number | null }) =>
      api(`/api/favorites/${v.id}`, { method: 'PATCH', body: JSON.stringify({ categoryId: v.categoryId }) }),
    onMutate: (v) => clearOpError(v.id),
    onSuccess: (_r, v) => {
      clearOpError(v.id);
      void list.refetch();
    },
    // 受控下拉会把显示拉回原值——不提示的话连点 / 断网时用户以为已经改了
    onError: (err, v) => noteOpError(v.id, '改分类', err),
  });

  const cats = list.data?.categories ?? [];
  const favs = list.data?.favorites ?? [];

  /** 收藏列表：装载 / 失败 / 空 / 列表（早返回，不嵌套三元） */
  const renderList = () => {
    if (list.isLoading) return (
      /* 装载中 */
      <p className="py-16 text-center text-body-sm text-on-surface-variant">装载中…</p>
    );
    // 判据是「没有数据」：有解析在跑时本查询每 2.5s 轮询，偶发一次失败不能把已到手的藏句冲掉
    if (isLoadFailure(list)) return (
      /* 装载失败（失败 ≠ 尚无藏句） */
      <p className="py-16 text-center text-body-sm text-destructive">
        {failText('句藏装载', list.error)}
      </p>
    );
    if (favs.length === 0) return (
      /* 空态：首页空态惯用语 */
      <section className="flex flex-col items-center justify-center rounded-[8px] border border-dashed border-outline-variant/60 bg-surface-container-lowest/50 px-6 py-16 text-center">
        {/* 空态图标 */}
        <span aria-hidden className="material-symbols-outlined mb-3 text-4xl text-outline">
          bookmarks
        </span>
        {/* 空态标题 */}
        <p className="font-serif text-lg text-on-surface">尚无藏句</p>
        {/* 空态引导 */}
        <p className="mt-1 max-w-sm text-body-sm text-on-surface-variant">
          在播放页的「当前句」里点「AI 解析并收藏」
        </p>
      </section>
    );
    return (
      <div className="flex flex-col gap-3">
        {favs.map((f) => (
          /* 单条收藏卡（白卡） */
          <article key={f.id} className="rounded-[8px] bg-surface-container-lowest p-4 shadow-sm md:p-5">
            {/* 出处链接 chip（可跳播放页；无材料时不渲染） */}
            <SourceLink materialId={f.materialId} title={f.materialTitle} />
            {/* 原句（衬线） */}
            <p className="font-serif text-headline-sm leading-snug text-on-surface">{f.textEn}</p>
            {/* 译文 */}
            {f.textZh && <p className="mt-1 text-body-sm text-on-surface-variant">{f.textZh}</p>}
            {/* 上次解析失败：卡面留痕（不留的话解析键回落成「生成解析」，用户无从得知上次失败过） */}
            {f.aiAnalysisStatus === 'failed' && (
              <p className="mt-1 text-label-sm text-destructive">上次解析失败，可重新生成</p>
            )}
            {/* 元信息排：分类下拉 + 解析键 + 展开键 */}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {/* 分类下拉（选中即存） */}
              <select
                value={f.categoryId ?? ''}
                aria-label="收藏分类"
                onChange={(e) =>
                  changeCat.mutate({ id: f.id, categoryId: e.target.value ? Number(e.target.value) : null })
                }
                className={`${INPUT_CLS} px-2 py-1 text-base md:text-body-sm`}
              >
                <option value="">未分类</option>
                {cats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              {/* 生成 / 重新解析（解析进行中禁用示忙） */}
              <button
                type="button"
                disabled={f.aiAnalysisStatus === 'pending'}
                onClick={() => reanalyze.mutate(f.id)}
                className={SECONDARY_BTN_SM}
              >
                <span aria-hidden className="material-symbols-outlined text-sm">
                  {f.aiAnalysisStatus === 'pending' ? 'hourglass_top' : 'auto_awesome'}
                </span>
                {analyzeLabel(f.aiAnalysisStatus)}
              </button>
              {/* 展开 / 收起解析（有解析内容即可展开；重新解析进行中 / 失败后上一次的
                  解析内容仍在，展开钮照常保留——不能让已有内容打不开或面板关不掉） */}
              {(f.aiAnalysisStatus === 'ready' || !!f.aiAnalysisMd || expanded === f.id) && (
                <button
                  type="button"
                  aria-expanded={expanded === f.id}
                  onClick={() => setExpanded(expanded === f.id ? null : f.id)}
                  className={SECONDARY_BTN_SM}
                >
                  <span aria-hidden className="material-symbols-outlined text-sm">
                    {expanded === f.id ? 'expand_less' : 'expand_more'}
                  </span>
                  {expanded === f.id ? '收起解析' : '展开解析'}
                </button>
              )}
            </div>
            {/* 改分类 / 重新解析失败：按卡就地提示 */}
            {opError[f.id] && (
              <p role="alert" className="mt-2 text-body-sm text-destructive">
                {opError[f.id]}
              </p>
            )}
            {/* AI 解析内容（浅卡面板） */}
            {expanded === f.id && (
              <div className="mt-3 rounded-sm bg-surface-container-low p-3">
                <MarkdownView source={f.aiAnalysisMd} />
              </div>
            )}
          </article>
        ))}
      </div>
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
            句藏 · 收藏句汇
          </span>
          {/* 页标题 */}
          <h1 className="font-serif text-headline-md font-normal tracking-tight text-on-surface md:text-headline-lg">
            句藏
          </h1>
          {/* 副标 */}
          <p className="text-body-sm text-on-surface-variant">播放页「AI 解析并收藏」的句子汇聚于此</p>
        </header>

        {/* 分类筛选条（首页分段药丸）+ 新建分类 */}
        <div className="mb-5 flex flex-wrap items-center gap-3 rounded-[8px] bg-surface-container-lowest p-3 shadow-sm">
          {/* 分类药丸：全部 + 各分类（活动态白底染深朱） */}
          <div className="flex min-w-0 max-w-full items-center gap-1 overflow-x-auto rounded-[8px] bg-surface-container-low p-0.5 text-label-md text-on-surface-variant">
            <button
              type="button"
              aria-pressed={filterCat === null}
              onClick={() => setFilterCat(null)}
              className={`shrink-0 rounded-sm px-3 py-1 transition-colors ${
                filterCat === null
                  ? 'bg-surface-container-lowest font-semibold text-shell-seal shadow-sm'
                  : 'hover:text-on-surface'
              }`}
            >
              全部
            </button>
            {cats.map((c) => (
              /* 单个分类药丸 */
              <button
                key={c.id}
                type="button"
                aria-pressed={filterCat === c.id}
                onClick={() => setFilterCat(c.id)}
                className={`shrink-0 rounded-sm px-3 py-1 transition-colors ${
                  filterCat === c.id
                    ? 'bg-surface-container-lowest font-semibold text-shell-seal shadow-sm'
                    : 'hover:text-on-surface'
                }`}
              >
                {c.name}
              </button>
            ))}
          </div>
          {/* 新建分类表单（输入 + 新建钮） */}
          <form
            className="ml-auto flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (newCat.trim()) createCat.mutate();
            }}
          >
            {/* 新分类名输入 */}
            <input
              value={newCat}
              onChange={(e) => setNewCat(e.target.value)}
              placeholder="新分类"
              aria-label="新分类名"
              maxLength={CATEGORY_NAME_MAX}
              className={`${INPUT_CLS} w-32 px-3 py-1.5 text-base md:w-40 md:text-body-sm`}
            />
            {/* 新建钮（空名禁用；提交中示忙） */}
            <button type="submit" disabled={!newCat.trim() || createCat.isPending} className={SECONDARY_BTN_SM}>
              <span aria-hidden className="material-symbols-outlined text-sm">
                {createCat.isPending ? 'hourglass_top' : 'add'}
              </span>
              新建分类
            </button>
          </form>
          {/* 建分类失败就地提示（空名 / 重名 / 网络错误） */}
          {createCat.isError && (
            <p role="alert" className="w-full text-label-md text-destructive">
              {failText('分类创建', createCat.error)}
            </p>
          )}
        </div>

        {/* 收藏列表（三态分离：装载 / 失败 / 空 / 列表） */}
        {renderList()}
      </div>
    </div>
  );
}

/**
 * 出处链接（可跳播放页；无材料时纯文本不渲染）
 * @param props.materialId 材料 id（null = 原句出处已消亡）
 * @param props.title     材料标题
 */
function SourceLink({ materialId, title }: { materialId: number | null; title: string | null }) {
  if (!materialId) return null;
  return (
    /* 出处 chip：压印底 + 图标 + 材料名（整枚即链接） */
    <a
      href={`/material/${materialId}`}
      className="mb-2 flex w-fit items-center gap-1 rounded-sm bg-surface-container px-2 py-1 text-label-sm text-on-surface-variant transition-colors hover:text-shell-seal"
    >
      <span aria-hidden className="material-symbols-outlined text-sm">menu_book</span>
      {title ?? '出处'}
    </a>
  );
}
