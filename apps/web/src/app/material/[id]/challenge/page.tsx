'use client';

/**
 * 闯关模式页（需求 17：全文听过一遍后解锁）
 *
 * 面板：解锁门（未听过一遍显示进度提示）+ 六玩法卡片（最好成绩）；
 * 进入玩法 = 全材料逐句挑战，完成成绩 POST 回写（同玩法取最高）。
 * 六玩法：grid 九宫格拼句 / dictation 单句听写 / shadow_score 跟读评分 /
 * shadowing 影子跟读 / recite 全文背诵 / scenario 情景实战。
 * 视觉：案头壳稿冷灰词汇，与首页同构（页头 = 面包屑 + 衬线题名；
 * 玩法 = 白卡瓦片；运行态走窄列）。
 */

import Link from 'next/link';
import { use, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type CueDTO } from '@/lib/api';
import { GridMode } from '@/features/challenge/GridMode';
import { DictationMode } from '@/features/challenge/DictationMode';
import { ShadowMode } from '@/features/challenge/ShadowMode';
import { ReciteMode } from '@/features/challenge/ReciteMode';
import { ScenarioMode } from '@/features/challenge/ScenarioMode';
import { ChallengeAudio } from '@/features/challenge/ChallengeAudio';

/** 玩法标识与文案 */
const MODES = [
  { key: 'grid', label: '九宫格 · 选词拼句', icon: 'grid_view', desc: '逐句打乱词块，按序复原' },
  { key: 'dictation', label: '单句听写', icon: 'hearing', desc: '听句默写全句，词级判分' },
  { key: 'shadow_score', label: '跟读评分', icon: 'record_voice_over', desc: '录音跟读，AI 打分' },
  { key: 'shadowing', label: '影子跟读', icon: 'graphic_eq', desc: '与原声同步朗读打分' },
  { key: 'recite', label: '全文背诵', icon: 'auto_stories', desc: '看提示背原句' },
  { key: 'scenario', label: '情景实战', icon: 'edit_square', desc: '以原文为范，AI 逐句指导仿写' },
] as const;

/** 关序中文数字（与 MODES 数组下标对应） */
const ORDINALS = ['一', '二', '三', '四', '五', '六'] as const;

type ModeKey = (typeof MODES)[number]['key'];
/** 「退出玩法」钮类串（压印次按钮；运行态两个分支共用） */
const EXIT_BTN_CLS =
  'mb-3 flex items-center gap-1 rounded-sm bg-surface-container px-3 py-1.5 text-label-md text-on-surface transition-colors hover:bg-surface-container-high';

/** 页面容器（与首页同款冷灰页底；移动 px-5，桌面 px-10） */
const PAGE_CLS = 'w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16';

/**
 * 闯关页
 * @param props.params 路由参数（材料 id）
 */
export default function ChallengePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const materialId = Number(id);
  const [activeMode, setActiveMode] = useState<ModeKey | null>(null);

  /* 闯关状态 */
  const state = useQuery({
    queryKey: ['challenge', materialId],
    queryFn: () =>
      api<{ unlocked: boolean; totalCues: number; scores: Record<string, number> }>(
        `/api/materials/${materialId}/challenge`
      ),
  });

  /* 句段（进玩法时装载一次） */
  const cuesQuery = useQuery({
    queryKey: ['cues', materialId],
    queryFn: () => api<{ cues: CueDTO[] }>(`/api/materials/${materialId}/cues`),
    enabled: !!activeMode,
  });

  const onFinished = () => {
    setActiveMode(null);
    void state.refetch();
  };

  /* —— 玩法运行中 —— */
  if (activeMode) {
    // 装载/失败/空句段分支：此前仅当 data 就绪才进玩法视图，装载期回落玩法
    // 面板（点击看似「没反应」），失败或空句段时无退出按钮可离开
    const cues = cuesQuery.data?.cues;
    if (cuesQuery.isLoading) {
      return (
        /* 句段装载中 */
        <div className={PAGE_CLS}>
          <div className="mx-auto w-full max-w-3xl">
            <p className="py-16 text-center text-body-sm text-on-surface-variant">句段装载中…</p>
          </div>
        </div>
      );
    }
    if (!cues || cues.length === 0) {
      return (
        /* 句段装载失败 / 无句段：必须能离开，否则用户被卡死在玩法分支 */
        <div className={PAGE_CLS}>
          <div className="mx-auto w-full max-w-3xl">
            {/* 退出按钮 */}
            <button type="button" onClick={onFinished} className={EXIT_BTN_CLS}>
              <span aria-hidden className="material-symbols-outlined text-base">arrow_back</span>
              退出玩法
            </button>
            {/* 失败原因 / 空句段提示 */}
            <p className="py-16 text-center text-body-sm text-destructive">
              {cuesQuery.isError ? `句段装载失败：${cuesQuery.error.message}` : '本材料暂无句段，无法闯关'}
            </p>
          </div>
        </div>
      );
    }
    return (
      /* 玩法运行容器（窄列） */
      <div className={PAGE_CLS}>
        <div className="mx-auto w-full max-w-3xl">
          {/* 播放通道：听写/跟读玩法的「听原句」依赖（本页不挂 Player） */}
          <ChallengeAudio materialId={materialId} />
          {/* 退出玩法 */}
          <button type="button" onClick={onFinished} className={EXIT_BTN_CLS}>
            <span aria-hidden className="material-symbols-outlined text-base">arrow_back</span>
            退出玩法
          </button>
          {/* 当前玩法 */}
          {activeMode === 'grid' && <GridMode cues={cues} materialId={materialId} onExit={onFinished} />}
          {activeMode === 'dictation' && <DictationMode cues={cues} materialId={materialId} onExit={onFinished} />}
          {(activeMode === 'shadow_score' || activeMode === 'shadowing') && (
            <ShadowMode cues={cues} materialId={materialId} mode={activeMode} onExit={onFinished} />
          )}
          {activeMode === 'recite' && <ReciteMode cues={cues} materialId={materialId} onExit={onFinished} />}
          {activeMode === 'scenario' && <ScenarioMode cues={cues} materialId={materialId} onExit={onFinished} />}
        </div>
      </div>
    );
  }

  /* —— 面板 —— */
  return (
    /* 面板容器（限宽列） */
    <div className={PAGE_CLS}>
      <div className="mx-auto w-full max-w-4xl">
        {/* 页头：面包屑（播放页 → 闯关模式）+ 题名 + 副标 */}
        <header className="mb-6 flex flex-col gap-1">
          {/* 面包屑：上级页「返回播放页」+ 本页名 */}
          <nav
            aria-label="所在位置"
            className="flex items-center gap-2 text-label-md text-on-surface-variant"
          >
            <Link
              href={`/material/${materialId}`}
              className="flex items-center gap-1 transition-colors hover:text-shell-seal"
            >
              <span aria-hidden className="material-symbols-outlined text-base">arrow_back</span>
              <span>返回播放页</span>
            </Link>
            <span aria-hidden className="text-outline/50">/</span>
            <span className="text-title-sm tracking-wide text-on-surface">闯关模式</span>
          </nav>
          {/* 页标题 */}
          <h1 className="font-serif text-headline-md font-normal tracking-tight text-on-surface md:text-headline-lg">
            闯关模式
          </h1>
          {/* 副标 */}
          <p className="text-label-sm text-outline">六关连渡，方得始终</p>
        </header>

        {state.isLoading ? (
          /* 状态装载中 */
          <p className="py-16 text-center text-body-sm text-on-surface-variant">装载中…</p>
        ) : state.isError ? (
          /* 状态装载失败（失败 ≠ 未解锁——落解锁门会把已解锁材料误报为未解锁） */
          <p className="py-16 text-center text-body-sm text-destructive">
            闯关状态装载失败：{state.error.message}
          </p>
        ) : !state.data?.unlocked ? (
          /* 未解锁：首页空态惯用语（提示听过一遍，需求 17 的门） */
          <section className="flex flex-col items-center justify-center rounded-[8px] border border-dashed border-outline-variant/60 bg-surface-container-lowest/50 px-6 py-16 text-center">
            {/* 未解锁图标 */}
            <span aria-hidden className="material-symbols-outlined mb-3 text-4xl text-outline">lock</span>
            {/* 标题 */}
            <p className="font-serif text-lg text-on-surface">尚未解锁</p>
            {/* 解锁条件说明 */}
            <p className="mt-1 max-w-sm text-body-sm text-on-surface-variant">
              完整听过一遍本材料（播放页正常播放即可，逐句自动记位）后解锁六玩法闯关。
            </p>
            {/* 去精听：主按钮 */}
            <Link
              href={`/material/${materialId}`}
              className="mt-4 flex items-center gap-1.5 rounded-sm bg-shell-seal px-4 py-2 text-title-sm text-on-shell-seal transition-colors hover:bg-primary"
            >
              <span aria-hidden className="material-symbols-outlined text-lg">headphones</span>
              去精听
            </Link>
          </section>
        ) : (
          /* 六玩法卡片（白卡瓦片） */
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {MODES.map((m, i) => (
              /* 单个玩法卡：整卡可点进入玩法 */
              <button
                key={m.key}
                type="button"
                onClick={() => setActiveMode(m.key)}
                className="flex flex-col rounded-[8px] bg-surface-container-lowest p-5 text-left shadow-sm transition-shadow hover:shadow-md"
              >
                {/* 头行：关序 + 玩法图标 + 最佳成绩角标 */}
                <div className="mb-2 flex items-center gap-2">
                  {/* 关序 */}
                  <span className="font-serif text-body-sm text-outline">第{ORDINALS[i]}关</span>
                  {/* 玩法图标 */}
                  <span aria-hidden className="material-symbols-outlined text-[26px] text-shell-seal">
                    {m.icon}
                  </span>
                  {/* 最好成绩角标（竹青 = 已通关成绩） */}
                  {state.data!.scores[m.key] != null && (
                    <span className="ml-auto rounded-sm bg-shell-bamboo/10 px-2 py-0.5 text-label-sm text-shell-bamboo">
                      最佳 {state.data!.scores[m.key]}
                    </span>
                  )}
                </div>
                {/* 玩法名 */}
                <p className="font-serif text-headline-sm leading-snug text-on-surface">{m.label}</p>
                {/* 玩法描述 */}
                <p className="mt-1 text-body-sm text-on-surface-variant">{m.desc}</p>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
