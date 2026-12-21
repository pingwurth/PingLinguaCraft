'use client';

/**
 * 材料集详情页（需求 19 分页；设计稿 _13/_11）
 *
 * - 页头：与首页同款卷首抬头卡单源 CollectionHeader（面包屑 / 卷名题记 / 四徽记 /
 *   修研总度缎带）；动作组三件——导入新材料到此集 / 编辑装帧（跳藏经阁
 *   /library?edit=<id> 深链，由藏经阁弹窗编辑模式承载全部装帧表单——单一表单
 *   实现，避免两处维护）/ 删除本卷
 * - 材料行卡：与首页同款单源 MaterialRow（标题、研习状态、研读进度、处理中内联任务
 *   轮询；就绪材料点击进入精读播放）；行尾给「移动到其他卷」
 * - 移动材料：弹窗选目标卷（PATCH /api/materials/[id] 的 collectionId 移动语义；
 *   媒体/波形/录音/研读进度随迁，处理中禁移；失败在弹窗内就地可见）
 * - 分页控件：共享 Pagination（首页分段药丸同款；卷内位次跨页连续）
 * - 删除本卷：页头删除入口（共享确认弹窗 ConfirmDialog 交代级联后果后
 *   物理删卷与卷内材料/媒体，成功后跳回藏经阁）
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, use, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Collection, type MaterialListItem } from '@/lib/api';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Pagination } from '@/components/Pagination';
import { MATERIAL_PAGE_DEFAULT } from '@/lib/limits';
import { trapTabWithin } from '@/lib/focus';
import { HOME_QUERY_KEY } from '@/features/home/query-keys';
import { CollectionHeader } from '@/features/home/CollectionHeader';
import { MaterialRow } from '@/features/home/MaterialRow';
import type { HomeCollection, HomeData } from '@/features/home/types';

/**
 * 页头抬头卡的回退数据：首页聚合已返回却不含本卷时（如聚合缓存窗口内刚建的卷），
 * 用卷详情拼一个过渡对象——进度 / 句数 / 研习时间未知记零，只作重取聚合前的占位
 * @param col 卷详情
 * @returns 抬头卡回退数据
 */
function fallbackCollection(col: Collection): HomeCollection {
  return {
    id: col.id,
    name: col.name,
    description: col.description,
    cover: col.cover,
    cefrLevel: col.cefrLevel,
    materialCount: col.materialCount,
    totalDurationMs: col.totalDurationMs,
    sentenceCount: 0,
    progressPct: 0,
    lastStudiedAt: null,
  };
}

/**
 * 材料集详情页
 * @param props.params 路由参数（集 id）
 */
export default function CollectionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const collectionId = Number(id);
  const [page, setPage] = useState(1);
  /* 移动材料弹窗：非空即弹窗打开（承载待移动材料） */
  const [moving, setMoving] = useState<MaterialListItem | null>(null);
  const router = useRouter();
  const qc = useQueryClient();

  /* 首页聚合（与导航壳共享缓存）：页头抬头卡取其中的卷聚合数据与续研书签 */
  const home = useQuery({
    queryKey: HOME_QUERY_KEY,
    queryFn: () => api<HomeData>('/api/home'),
    staleTime: 60_000,
  });

  /* 集详情 */
  const detail = useQuery({
    queryKey: ['collection', collectionId],
    queryFn: () => api<{ collection: Collection }>(`/api/collections/${collectionId}`),
  });

  /* 材料分页 */
  const list = useQuery({
    queryKey: ['materials', collectionId, page],
    queryFn: () =>
      api<{ materials: MaterialListItem[]; total: number; totalPages: number }>(
        `/api/collections/${collectionId}/materials?page=${page}&pageSize=${MATERIAL_PAGE_DEFAULT}`
      ),
    refetchInterval: (q) =>
      q.state.data?.materials.some((m) => m.subtitleStatus === 'processing') ? 2500 : false,
  });

  const materials = list.data?.materials ?? [];

  /* 移动材料（PATCH /api/materials/[id] 的 collectionId 移动语义）：
   * 成功后失效材料列表/卷详情/藏经阁/首页/卷列表缓存（materialCount 等随之刷新）；
   * 失败不关弹窗——移动失败必须可见（静默时用户以为已移走，切卷才发现材料还在） */
  const moveMaterial = useMutation({
    mutationFn: (v: { materialId: number; targetId: number }) =>
      api(`/api/materials/${v.materialId}`, {
        method: 'PATCH',
        body: JSON.stringify({ collectionId: v.targetId }),
      }),
    onSuccess: () => {
      setMoving(null);
      /* 本卷末页仅剩这一篇时回退一页，避免落在空页 */
      if (materials.length === 1 && page > 1) setPage((p) => p - 1);
      void qc.invalidateQueries({ queryKey: ['materials'] });
      void qc.invalidateQueries({ queryKey: ['collection'] });
      void qc.invalidateQueries({ queryKey: ['collections'] });
      void qc.invalidateQueries({ queryKey: HOME_QUERY_KEY });
      void qc.invalidateQueries({ queryKey: ['focus-materials'] });
    },
  });

  /** 打开移动弹窗（先清掉上一次移动残留的失败态） */
  const openMove = (m: MaterialListItem) => {
    moveMaterial.reset();
    setMoving(m);
  };

  /** 关闭移动弹窗（遮罩 / 取消 / Esc 共用路径；同样清掉失败态） */
  const closeMove = () => {
    moveMaterial.reset();
    setMoving(null);
  };

  /* 目标卷候选（弹窗打开才拉取，与导入页共用 ['collections'] 缓存） */
  const colsQuery = useQuery({
    queryKey: ['collections'],
    queryFn: () => api<{ collections: Collection[] }>('/api/collections'),
    enabled: moving !== null,
  });
  const moveTargets = (colsQuery.data?.collections ?? []).filter((c) => c.id !== collectionId);

  /* 删除本卷（物理删：级联清卷内材料/字幕与媒体目录；DELETE /api/collections/[id]） */
  const remove = useMutation({
    mutationFn: () => api(`/api/collections/${collectionId}`, { method: 'DELETE' }),
    onSuccess: () => {
      /* 卷已删：失效首页聚合并跳回藏经阁（停留本页会让详情查询 404） */
      void qc.invalidateQueries({ queryKey: HOME_QUERY_KEY });
      router.replace('/library');
    },
    // 删除失败必须可见（静默时用户以为已删，重进才知卷还在；确认弹窗保持打开可取消）
  });

  /* 删除确认弹窗开关（卷详情未载入前不允许开——级联后果文案需卷名与篇数） */
  const [confirmOpen, setConfirmOpen] = useState(false);
  const col = detail.data?.collection;

  /* 页头抬头卡数据与续研书签（书签不属本卷时不传，缎带显示未开卷注记）。
     抬头卡取首页聚合里的卷（带研读进度 / 句数 / 最近研习）。聚合未返回时不出
     抬头卡（否则已研读的卷会先显示「0% / 0 句 / 未开卷」，与真实篇数同框打架）；
     聚合已落定才定：含本卷用聚合值；成功却不含本卷（如聚合缓存窗口内刚建的卷）
     用卷详情拼过渡对象并立刻重取聚合；聚合失败同样拼过渡对象——页头三动作
     （导入 / 编辑 / 删除）不能因为统计拿不到而消失，统计缺失由失败提示交代 */
  const fromHome = home.data?.collections.find((c) => c.id === collectionId);
  const homeSettled = home.isSuccess || home.isError;
  const headerCol = useMemo(
    () => fromHome ?? (homeSettled && col ? fallbackCollection(col) : null),
    [fromHome, homeSettled, col],
  );
  const usingFallback = !fromHome && home.isSuccess && headerCol !== null;
  const refetchHome = home.refetch;
  useEffect(() => {
    if (usingFallback) void refetchHome();
  }, [usingFallback, refetchHome]);
  const resume = home.data?.resume?.collectionId === collectionId ? home.data.resume : null;

  /** 打开删除确认弹窗（级联后果与不可恢复在弹窗正文交代） */
  const confirmRemove = () => {
    setConfirmOpen(true);
  };

  /** 材料列表：装载 / 失败 / 空卷 / 行卡（早返回，不嵌套三元） */
  const renderList = () => {
    /* 卷详情已失败（卷不存在 / 装载出错）：不出材料列表——列表接口对不存在的卷回
       200 空集，落到「此卷尚空」会和上方的失败提示同屏，自相矛盾 */
    if (detail.isError) return null;
    if (list.isLoading) return (
      <p className="py-16 text-center text-body-sm text-on-surface-variant">装载中…</p>
    );
    if (list.isError) return (
      /* 查询失败 ≠ 此卷尚空：落到空态会误报空卷 */
      <p role="alert" className="py-16 text-center text-body-sm text-destructive">
        材料装载失败：{list.error.message}
      </p>
    );
    if (materials.length === 0) return (
      /* 空卷：虚线空态卡 + 导入入口 */
      <section className="flex flex-col items-center justify-center rounded-[8px] border border-dashed border-outline-variant/60 bg-surface-container-lowest/50 px-6 py-16 text-center">
        {/* 空态图标 */}
        <span aria-hidden className="material-symbols-outlined mb-3 text-4xl text-outline">import_contacts</span>
        {/* 空态标题 */}
        <p className="font-serif text-lg text-on-surface">此卷尚空</p>
        {/* 空态引导 */}
        <p className="mt-1 max-w-sm text-body-sm text-on-surface-variant">导入音视频、文本或链接，开始研习。</p>
        {/* 空态动作：导入新材料到此集 */}
        <Link
          href={`/import?collectionId=${collectionId}`}
          className="mt-5 flex items-center justify-center gap-1.5 rounded-sm bg-shell-seal px-4 py-2 text-title-sm text-on-shell-seal shadow-sm transition-colors hover:bg-primary"
        >
          <span aria-hidden className="material-symbols-outlined text-[18px]">add_box</span>
          导入新材料到此集
        </Link>
      </section>
    );
    return (
      <section className="flex flex-col gap-3">
        {materials.map((m, i) => (
          /* 单篇材料行卡（卷内位次跨页连续；行尾给移动到其他卷，处理中禁移） */
          <MaterialRow
            key={m.id}
            m={m}
            index={(page - 1) * MATERIAL_PAGE_DEFAULT + i}
            onMove={() => openMove(m)}
            moveDisabled={m.subtitleStatus === 'processing'}
            moving={moving?.id === m.id && moveMaterial.isPending}
          />
        ))}
      </section>
    );
  };

  return (
    /* 页面容器：与首页同款冷灰页底；内容限宽列 6xl */
    <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
      {/* 内容限宽列 */}
      <div className="mx-auto w-full max-w-6xl">
        {/* 卷详情装载失败（失败态与空卷分开呈现） */}
        {detail.isError && (
          <p role="alert" className="py-16 text-center text-body-sm text-destructive">
            材料集装载失败：{detail.error.message}
          </p>
        )}
        {/* 页头：卷首抬头卡（首页同款单源）+ 动作组 */}
        {headerCol && (
          <CollectionHeader
            collection={headerCol}
            resume={resume}
            /* 动作组：导入新材料到此集（主）/ 编辑装帧（次）/ 删除本卷（危险描边） */
            actions={
              <>
                {/* 导入新材料到此集（预选本卷） */}
                <Link
                  href={`/import?collectionId=${collectionId}`}
                  className="flex items-center justify-center gap-1.5 rounded-sm bg-shell-seal px-4 py-2.5 text-label-md text-on-shell-seal shadow-sm transition-colors hover:bg-primary"
                >
                  <span aria-hidden className="material-symbols-outlined text-[18px]">add_box</span>
                  导入新材料到此集
                </Link>
                {/* 编辑本卷：跳藏经阁深链自动打开编辑弹窗（表单在藏经阁页单处维护） */}
                <Link
                  href={`/library?edit=${collectionId}`}
                  className="flex items-center justify-center gap-1.5 rounded-sm bg-surface-container px-4 py-2.5 text-label-md text-on-surface transition-colors hover:bg-surface-container-high"
                >
                  <span aria-hidden className="material-symbols-outlined text-[18px]">checklist</span>
                  编辑装帧
                </Link>
                {/* 删除本卷：共享确认弹窗确认级联后果（卷详情未载入 / 删除进行中禁用） */}
                <button
                  type="button"
                  onClick={confirmRemove}
                  disabled={!detail.data || remove.isPending}
                  aria-label="删除本卷"
                  title="删除本卷"
                  className="flex items-center justify-center gap-1.5 rounded-sm border border-destructive/40 px-4 py-2.5 text-label-md text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-40"
                >
                  {/* 删除中换沙漏示忙（防误以为没点上重复点） */}
                  <span aria-hidden className="material-symbols-outlined text-[18px]">
                    {remove.isPending ? 'hourglass_empty' : 'delete_forever'}
                  </span>
                  删除本卷
                </button>
              </>
            }
          />
        )}
        {/* 首页聚合装载失败：抬头卡的研读统计为占位值（0），材料列表与三动作照常可用 */}
        {home.isError && (
          <p role="alert" className="mb-4 text-body-sm text-destructive">
            卷研读统计装载失败：{home.error.message}
          </p>
        )}
        {/* 页头数据未到（聚合或卷详情未返回且未失败）：装载占位 */}
        {!headerCol && !detail.isError && !homeSettled && (
          <p className="py-16 text-center text-body-sm text-on-surface-variant">装载中…</p>
        )}

        {/* 材料列表：装载 / 失败 / 空卷 三态分离；有数据为首页同款行卡 */}
        {renderList()}

        {/* 分页控件（共享分段药丸；单页自动隐藏） */}
        <Pagination
          page={page}
          totalPages={list.data?.totalPages ?? 1}
          onChange={setPage}
          label="卷内材料分页"
        />
      </div>

      {/* 移动材料弹窗：点遮罩/取消/Esc 关闭；逐卷点选即提交（进行中封路防重复提交） */}
      {moving && (
        <MoveDialog
          moving={moving}
          loading={colsQuery.isLoading}
          loadError={colsQuery.isError ? colsQuery.error.message : null}
          targets={moveTargets}
          pending={moveMaterial.isPending}
          moveError={moveMaterial.isError ? moveMaterial.error.message : null}
          onPick={(targetId) => moveMaterial.mutate({ materialId: moving.id, targetId })}
          onClose={closeMove}
        />
      )}

      {/* 删除确认弹窗（共享 ConfirmDialog，替代原生 confirm）：与藏经阁删除
          入口同一弹窗同一文案口径；成功后跳回藏经阁，失败保持打开可取消/重试 */}
      <ConfirmDialog
        open={confirmOpen && col !== undefined}
        title="删除材料集"
        icon="delete_forever"
        confirmLabel="确认删除"
        destructive
        pending={remove.isPending}
        error={remove.isError ? remove.error.message : null}
        onConfirm={() => remove.mutate()}
        onClose={() => {
          setConfirmOpen(false);
          remove.reset();
        }}
        body={
          <>
            {/* 删除对象 */}
            <p>
              将删除材料集
              <span className="mx-1 font-serif text-title-sm font-bold text-on-surface">
                「{col?.name ?? ''}」
              </span>
            </p>
            {/* 级联后果（卷内有材料才显示） */}
            {(col?.materialCount ?? 0) > 0 && (
              <p className="mt-2 rounded-sm bg-surface-container-low px-3 py-2">
                卷内 {col?.materialCount} 篇材料，字幕与媒体文件将一并永久删除，
                <span className="font-semibold text-destructive">不可恢复</span>。
              </p>
            )}
          </>
        }
      />
    </div>
  );
}

/** 移动材料弹窗属性 */
interface MoveDialogProps {
  /** 待移动材料（弹窗挂载期间非空） */
  moving: MaterialListItem;
  /** 目标卷清单装载中 */
  loading: boolean;
  /** 目标卷清单装载失败原因（null = 未失败） */
  loadError: string | null;
  /** 可选目标卷（已排除本卷） */
  targets: Collection[];
  /** 移动请求进行中（封死全部关闭路径，防请求未定弹窗先飞） */
  pending: boolean;
  /** 移动失败原因（null = 未失败；弹窗保持打开可重选目标或取消） */
  moveError: string | null;
  /** 点选目标卷（提交移动） */
  onPick: (targetId: number) => void;
  /** 关闭弹窗（遮罩 / 取消 / Esc 共用路径） */
  onClose: () => void;
}

/**
 * 移动材料弹窗（表单/选择类弹窗骨架：遮罩 + 白卡）：挂载即开、卸载即关；
 * 打开聚焦取消钮（键盘落点在安全侧），Esc 关闭，Tab 在卡内环绕，关闭还原焦点到触发钮
 * @param props 见 MoveDialogProps
 */
function MoveDialog({
  moving,
  loading,
  loadError,
  targets,
  pending,
  moveError,
  onPick,
  onClose,
}: MoveDialogProps) {
  /* 取消钮引用：打开时聚焦；卡片引用：Tab 焦点陷阱容器 */
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  /* 打开前的焦点元素：关闭时还原（触发钮已卸载则略过） */
  const openerRef = useRef<HTMLElement | null>(null);
  /* 最新值经 ref 入监听闭包（生命周期 effect 依赖为空，不受父层重渲染影响） */
  const pendingRef = useRef(pending);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    pendingRef.current = pending;
    onCloseRef.current = onClose;
  });

  /* 挂载：记下触发钮并聚焦取消钮，监听 Esc（移动进行中封路）与 Tab 焦点陷阱；卸载：还原焦点 */
  useEffect(() => {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pendingRef.current) onCloseRef.current();
      trapTabWithin(cardRef.current, e);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const target = openerRef.current;
      if (target?.isConnected) target.focus();
    };
  }, []);

  /** 目标卷清单：装载 / 失败 / 无其他卷 / 列表（早返回，不嵌套三元） */
  const renderTargets = () => {
    if (loading) return (
      <p className="py-6 text-center text-body-sm text-on-surface-variant">装载中…</p>
    );
    if (loadError) return (
      /* 装载失败 ≠ 空库：如实报错，否则用户被误导去藏经阁立卷 */
      <p role="alert" className="py-6 text-center text-body-sm text-destructive">
        目标卷列表装载失败：{loadError}
      </p>
    );
    if (targets.length === 0) return (
      <p className="py-6 text-center text-body-sm text-on-surface-variant">
        库中暂无其他卷，先去藏经阁立卷。
      </p>
    );
    return (
      targets.map((c) => (
        /* 单个目标卷行（点选即提交移动；进行中禁点） */
        <button
          key={c.id}
          type="button"
          disabled={pending}
          onClick={() => onPick(c.id)}
          className="flex items-center justify-between gap-2 rounded-sm bg-surface-container-low px-3 py-2 text-left text-body-sm text-on-surface transition-colors hover:bg-surface-container disabled:opacity-50"
        >
          {/* 卷名 */}
          <span className="truncate">{c.name}</span>
          {/* 篇数注 */}
          <span className="shrink-0 text-label-sm text-outline">{c.materialCount} 篇</span>
        </button>
      ))
    );
  };

  return (
    /* 遮罩层：浓墨半透（scrim token），点空白处关闭（进行中封路） */
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`移动材料「${moving.title}」`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget && !pending) onClose();
      }}
    >
      {/* 弹窗卡：白纸卡 + 8px 圆角 + 重投影；tabIndex=-1 使卡片可编程聚焦（焦点陷阱的落点） */}
      <div
        ref={cardRef}
        tabIndex={-1}
        className="w-full max-w-sm rounded-[8px] bg-surface-container-lowest p-5 shadow-lg outline-none"
      >
        {/* 头行：小印 + 标题 + 关闭钮 */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            {/* 小印（深朱底） */}
            <span className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-shell-seal text-on-shell-seal">
              <span aria-hidden className="material-symbols-outlined text-base">drive_file_move</span>
            </span>
            {/* 标题（材料名可长，单行截断） */}
            <h3 className="truncate text-title-sm text-on-surface">移动「{moving.title}」</h3>
          </div>
          {/* 关闭钮 */}
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            disabled={pending}
            className="p-1 text-on-surface-variant transition-colors hover:text-on-surface disabled:opacity-50"
          >
            <span aria-hidden className="material-symbols-outlined text-xl">close</span>
          </button>
        </div>

        {/* 说明 */}
        <p className="mt-3 text-body-sm leading-relaxed text-on-surface-variant">
          选择目标卷：媒体、跟读录音与研读进度随材料一并迁移；处理中的材料暂不可移动。
        </p>

        {/* 移动失败原因（弹窗保持打开，可重选目标或取消） */}
        {moveError && (
          <p
            role="alert"
            className="mt-2 rounded-sm border border-destructive/40 bg-destructive/5 p-3 text-body-sm text-destructive"
          >
            移动失败：{moveError}
          </p>
        )}

        {/* 目标卷清单：装载 / 失败 / 无其他卷 三态 */}
        <div className="mt-4 flex max-h-72 flex-col gap-1 overflow-y-auto">
          {renderTargets()}
        </div>

        {/* 底部：取消 */}
        <div className="mt-4 flex justify-end">
          <button
            ref={cancelRef}
            type="button"
            onClick={onClose}
            disabled={pending}
            className="flex items-center gap-1.5 rounded-sm bg-surface-container px-4 py-2.5 text-label-md text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
