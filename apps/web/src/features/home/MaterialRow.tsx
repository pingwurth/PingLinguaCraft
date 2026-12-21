'use client';

/**
 * 卷内材料行卡单源（首页「案头今研」/ 材料集详情页共用）
 *
 * 研习状态口径（studyState / STATE_META）与行卡版式的唯一出处：
 * - 行卡 = 白卡 + 悬浮加深投影；研习中 / 已完卷左缘落色条（深朱 / 竹青）
 * - 左：序号签「卷内 · NN」+ 研习状态、题名（就绪可入精读）、来源与时长
 * - 中：韵数四格（章回句数 / 去重词藏 / 校订状态 / 研读进度；处理中内联任务进度）
 * - 右：状态动作（继续精读 / 开启首研 / 复读温习 / 查看失败原因 / 制备中占位）
 * - 行尾图标钮按需：首页给「移出本卷」，卷详情页给「移动到其他卷」
 * 两页各写一份会让研习状态判定与进度封顶口径漂移（同一材料两页显示两个进度）。
 */

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api, type JobDTO, type MaterialListItem } from '@/lib/api';
import { SOURCE_META, subtitleStatusMeta } from '@/lib/material-meta';
import { isJobActive } from '@/features/reading/useMaterialActions';
import { fmtMs, progressTone } from '@/lib/format';

/** 研习状态档位（材料粒度）：研习中（0<p<100）/ 已完卷（≥100）/ 待启卷（0） */
export type StudyState = 'studying' | 'done' | 'fresh';

/**
 * 材料 → 研习状态档位（已完卷以 listenedThrough 判定——服务端按位图逐句复核，
 * 与「已完卷」语义一致；四舍五入的 progressPct 在 199/200→100% 时会误判，
 * 仅作展示。研习中 = 进度 >0，否则待启卷）
 * @param m 材料条目（progress 为 null 即从未研习 → 待启卷）
 */
export function studyState(m: MaterialListItem): StudyState {
  const p = m.progress;
  if (!p) return 'fresh';
  if (p.listenedThrough) return 'done';
  return p.progressPct > 0 ? 'studying' : 'fresh';
}

/** 研习状态 → 卷内签文案/色调 + 主动作（样式/文案/图标单表收敛，禁嵌套三元） */
export const STATE_META: Record<
  StudyState,
  { label: string; tone: string; actionCls: string; actionLabel: string; actionIcon: string }
> = {
  studying: {
    label: '正在研习',
    tone: 'text-shell-seal',
    actionCls: 'bg-shell-seal text-on-shell-seal shadow-sm hover:bg-primary',
    actionLabel: '继续精读',
    actionIcon: 'menu_book',
  },
  done: {
    label: '已完卷',
    tone: 'text-shell-bamboo',
    actionCls: 'bg-surface-container text-on-surface hover:bg-surface-container-high',
    actionLabel: '复读温习',
    actionIcon: 'replay',
  },
  fresh: {
    label: '待启卷',
    tone: 'text-outline',
    actionCls: 'bg-primary-fixed/60 text-shell-seal hover:bg-shell-seal hover:text-on-shell-seal',
    actionLabel: '开启首研',
    actionIcon: 'menu_book',
  },
};

/** 行卡属性 */
interface MaterialRowProps {
  /** 材料条目（附位图口径 progress） */
  m: MaterialListItem;
  /** 卷内序号（0 起；展示为「卷内 · NN」，筛选不重排；分页时为跨页连续位次） */
  index: number;
  /** 移出本卷入口回调（提供才渲染移出钮；首页传入） */
  onRemove?: () => void;
  /** 该材料移出请求进行中（移出钮禁用防重复提交） */
  removing?: boolean;
  /** 移动到其他卷入口回调（提供才渲染移动钮；卷详情页传入） */
  onMove?: () => void;
  /** 该材料移动请求进行中（移动钮换沙漏并禁用） */
  moving?: boolean;
  /** 处理中禁移（进行中任务以绝对路径写产物，迁移会散落旧路径；服务端 409 同口径） */
  moveDisabled?: boolean;
}

/**
 * 卷内材料行卡组件
 * @param props 见 MaterialRowProps
 */
export function MaterialRow({
  m,
  index,
  onRemove,
  removing = false,
  onMove,
  moving = false,
  moveDisabled = false,
}: MaterialRowProps) {
  /* 处理中：轮询该材料的活跃任务拿进度文案（与集详情页同一模式） */
  const jobs = useQuery({
    queryKey: ['jobs', m.id],
    queryFn: () => api<{ jobs: JobDTO[] }>(`/api/jobs?materialId=${m.id}`),
    enabled: m.subtitleStatus === 'processing',
    refetchInterval: 2000,
  });
  const job = jobs.data?.jobs.find(isJobActive);
  /* 展示元单源：来源类型 + 校订状态 + 研习状态 */
  const src = SOURCE_META[m.sourceType] ?? SOURCE_META.audio!;
  const st = subtitleStatusMeta(m.subtitleStatus);
  const state = studyState(m);
  const ready = m.subtitleStatus === 'ready';
  /* 展示进度与档位判定同源：已完卷（listenedThrough，服务端逐句复核）恒显
   * 100——位图为空的存量行 pct 可能是 0，否则一行会同时出现「已完卷」与「未研读」；
   * 未完卷封顶 99——199/200 句四舍五入成 100% 会与「正在研习」同框打架 */
  const pct = m.progress?.listenedThrough ? 100 : Math.min(m.progress?.progressPct ?? 0, 99);

  return (
    /* 行卡：白纸卡 + 悬浮加深投影；研习中/已完卷左缘落色条（进行深朱 / 完卷竹青） */
    <article className="relative overflow-hidden rounded-[8px] bg-surface-container-lowest p-4 shadow-sm transition-shadow hover:shadow-md md:p-5">
      {/* 左缘状态色条（待启卷不落条） */}
      {state !== 'fresh' && (
        <span
          aria-hidden
          className={`absolute inset-y-0 left-0 w-1 ${
            state === 'studying' ? 'bg-shell-seal' : 'bg-shell-bamboo'
          }`}
        />
      )}
      <div className="grid grid-cols-1 items-center gap-4 xl:grid-cols-12">
        {/* 左：卷内序号签 + 题名（就绪可入精读）+ 来源/时长注 */}
        <div className="flex min-w-0 flex-col gap-1 xl:col-span-4">
          {/* 序号签：位次 + 研习状态（色调随状态） */}
          <span className={`flex items-center gap-1 text-label-sm ${STATE_META[state].tone}`}>
            <span aria-hidden className="material-symbols-outlined text-sm">
              bookmark
            </span>
            卷内 · {String(index + 1).padStart(2, '0')} {STATE_META[state].label}
          </span>
          {ready ? (
            /* 就绪：题名即精读入口 */
            <h3 className="truncate font-serif text-headline-sm leading-snug text-on-surface">
              <Link
                href={`/material/${m.id}`}
                className="transition-colors hover:text-shell-seal"
              >
                {m.title}
              </Link>
            </h3>
          ) : (
            /* 未就绪：题名纯文本（播放页承载进度 / 失败原因） */
            <h3 className="truncate font-serif text-headline-sm leading-snug text-on-surface">
              {m.title}
            </h3>
          )}
          {/* 来源与时长注 */}
          <p className="flex items-center gap-2 text-body-sm text-on-surface-variant">
            <span aria-hidden className="material-symbols-outlined text-base text-outline">
              {src.icon}
            </span>
            <span>
              {src.label}
              {m.mediaDurationMs != null && <> · {fmtMs(m.mediaDurationMs)}</>}
            </span>
          </p>
        </div>
        {/* 中：韵数四格（章回句数 / 去重词藏 / 校订状态 / 研读进度） */}
        <div className="grid grid-cols-3 items-center gap-3 rounded-sm bg-surface-container-low/70 px-4 py-2 sm:grid-cols-4 xl:col-span-5">
          {/* 格一：章回句数 */}
          <div className="flex flex-col">
            <span className="text-label-sm text-outline">章回句数</span>
            <p className="mt-0.5 text-title-sm text-on-surface">
              {m.sentenceCount ?? '—'}
              <span className="ml-1 text-body-sm text-outline">句</span>
            </p>
          </div>
          {/* 格二：去重词藏（竹青呼应词藏强调色） */}
          <div className="flex flex-col">
            <span className="text-label-sm text-outline">去重词藏</span>
            <p className="mt-0.5 text-title-sm text-shell-bamboo">
              {m.uniqueWordCount ?? '—'}
              <span className="ml-1 text-body-sm text-outline">词</span>
            </p>
          </div>
          {/* 格三：校订状态（单源映射：就绪竹青 / 解析中赭褐 / 失败破红 / 待处理弱化） */}
          <div className="flex flex-col">
            <span className="text-label-sm text-outline">校订状态</span>
            <span className={`mt-1 flex items-center gap-1 text-label-sm ${st.tone}`}>
              <span aria-hidden className="material-symbols-outlined text-[14px]">
                {st.icon}
              </span>
              {st.label}
            </span>
          </div>
          {/* 格四：研读进度——处理中给任务进度条；就绪给位图进度/句位；其余空槽弱化 */}
          <div className="col-span-3 flex flex-col sm:col-span-1">
            {m.subtitleStatus === 'processing' ? (
              /* 处理中：任务文案 + 百分比 + 进度条（下限 3% 防零进度看不见条头） */
              <>
                <span className="flex items-center justify-between text-label-sm text-ochre">
                  <span className="truncate">{job?.message ?? '排队中…'}</span>
                  {job && <span>{Math.round(job.progress * 100)}%</span>}
                </span>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-container-highest">
                  <div
                    className="h-full rounded-full bg-primary transition-all duration-500"
                    style={{ width: `${Math.max(3, (job?.progress ?? 0) * 100)}%` }}
                  />
                </div>
              </>
            ) : ready ? (
              /* 就绪：位图进度 / 句位 + 进度条 */
              <>
                <span className="flex items-center justify-between text-label-sm text-outline">
                  <span>{pct > 0 ? `进度 ${pct}%` : '未研读'}</span>
                  {pct > 0 && m.progress && (
                    <span className="font-semibold text-shell-seal">
                      第 {m.progress.maxCueIndex + 1} 句
                    </span>
                  )}
                </span>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-container-highest">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      pct > 0 ? progressTone(pct) : ''
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </>
            ) : (
              /* 待处理 / 失败：空槽弱化 */
              <>
                <span className="text-label-sm text-outline">—</span>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-container-highest">
                  <div className="h-full rounded-full bg-outline/20" style={{ width: '0%' }} />
                </div>
              </>
            )}
          </div>
        </div>
        {/* 右：状态动作（就绪三态 / 失败查因 / 制备中占位）+ 行尾可选图标钮 */}
        <div className="flex items-center justify-end gap-2 xl:col-span-3">
          {ready ? (
            /* 就绪：按研习状态给三态动作（研习中主按钮 / 待启卷浅朱印 / 已完卷温习；
               样式文案图标全查 STATE_META 单表） */
            <Link
              href={`/material/${m.id}`}
              className={`flex items-center gap-1.5 rounded-sm px-4 py-2 text-label-md transition-colors ${STATE_META[state].actionCls}`}
            >
              <span aria-hidden className="material-symbols-outlined text-base">
                {STATE_META[state].actionIcon}
              </span>
              {STATE_META[state].actionLabel}
            </Link>
          ) : m.subtitleStatus === 'failed' ? (
            /* 失败：破红描边按钮查失败原因（播放页承载） */
            <Link
              href={`/material/${m.id}`}
              className="flex items-center gap-1.5 rounded-sm border border-destructive/40 px-4 py-2 text-label-md text-destructive transition-colors hover:bg-destructive/10"
            >
              <span aria-hidden className="material-symbols-outlined text-base">
                report
              </span>
              查看失败原因
            </Link>
          ) : (
            /* 待处理/解析中占位（进度格已有任务条，此处仅弱化注记不设动作） */
            <span className="flex items-center gap-1.5 rounded-sm bg-surface-container px-4 py-2 text-label-md text-on-surface-variant">
              <span aria-hidden className="material-symbols-outlined text-base">
                hourglass_empty
              </span>
              字幕制备中
            </span>
          )}
          {/* 移动到其他卷（卷详情页）：处理中禁移并注明原因；移动中换沙漏禁点 */}
          {onMove && (
            <button
              type="button"
              aria-label={`将「${m.title}」移动到其他卷`}
              title={moveDisabled ? '字幕处理中，暂不能移动' : '移动到其他卷'}
              disabled={moveDisabled || moving}
              onClick={onMove}
              className="flex size-9 shrink-0 items-center justify-center rounded-sm text-outline transition-colors hover:bg-surface-container hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span aria-hidden className="material-symbols-outlined text-lg">
                {moving ? 'hourglass_empty' : 'drive_file_move'}
              </span>
            </button>
          )}
          {/* 移出本卷（首页）：软删除（库内数据保留，应用内暂无恢复入口）；confirm 后执行 */}
          {onRemove && (
            <button
              type="button"
              aria-label={`将「${m.title}」移出本卷`}
              title="移出本卷"
              disabled={removing}
              onClick={onRemove}
              className="flex size-9 shrink-0 items-center justify-center rounded-sm text-outline transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
            >
              <span aria-hidden className="material-symbols-outlined text-lg">
                {removing ? 'hourglass_empty' : 'folder_delete'}
              </span>
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
