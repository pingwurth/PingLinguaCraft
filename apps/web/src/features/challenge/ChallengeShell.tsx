'use client';

/**
 * 闯关玩法公共外壳：进度条 + 逐句推进 + 完成结算（六玩法共用）
 *
 * 同文件收口六玩法共用的按钮类串（主 / 次 / 跳过 / 白卡动作钮）与逐词判分着色——
 * 六个玩法各写一份会随调色漂移。视觉为案头壳稿冷灰词汇，与首页同构。
 */

import { useState } from 'react';
import type { WordDiffStatus } from '@pinglc/core';
import type { CueDTO } from '@/lib/api';

/** 玩法主按钮类串（深朱实底：校验 / 下一句 / 交 AI 批阅） */
export const MODE_PRIMARY_BTN =
  'flex items-center justify-center gap-2 rounded-sm bg-shell-seal py-2.5 text-label-md text-on-shell-seal shadow-sm transition-colors hover:bg-primary disabled:opacity-40';

/** 玩法次按钮类串（压印底：重试本句 / 再背一次） */
export const MODE_SECONDARY_BTN =
  'flex items-center justify-center gap-2 rounded-sm bg-surface-container py-2.5 text-label-md text-on-surface transition-colors hover:bg-surface-container-high';

/** 玩法「跳过」钮类串（赭褐描边：保底得分类动作） */
export const MODE_SKIP_BTN =
  'flex items-center justify-center rounded-sm border border-ochre/50 px-4 py-2.5 text-label-md text-ochre transition-colors hover:bg-ochre/10';

/** 玩法大动作钮的几何与字阶（8px 圆角、加高；配色与投影由各按钮自给） */
export const MODE_CARD_BASE =
  'flex items-center justify-center gap-2 rounded-[8px] py-3.5 text-body-sm font-medium';

/** 玩法「听 / 看」动作钮类串（白卡：听本句 / 先听原句——整卡可点，悬停加深投影） */
export const MODE_CARD_BTN = `${MODE_CARD_BASE} bg-surface-container-lowest text-on-surface shadow-sm transition-shadow hover:shadow-md disabled:opacity-40`;

/**
 * 逐词判分着色（听写 / 背诵玩法共用；早返回不嵌套三元）
 * @param status 词级判分状态
 */
export function diffTone(status: WordDiffStatus): string {
  if (status === 'correct') return 'text-shell-bamboo';
  if (status === 'typo') return 'text-ochre';
  return 'text-destructive';
}

/**
 * 玩法外壳组件
 * @param props.cues      句段列表（总句数 = 总关数）
 * @param props.title     玩法名（运行态页面的主标题）
 * @param props.current   当前句下标
 * @param props.onExit    退出玩法回调（结算页「返回关卡」）
 * @param props.children  玩法体（当前句交互）
 * @param props.finished  本轮是否已通关（true 渲染结算卡）
 * @param props.finalScore 结算总成绩（null 显示占位）
 * @param props.onRestart 再来一轮回调
 */
export function ChallengeShell({
  cues,
  title,
  current,
  onExit,
  children,
  finished,
  finalScore,
  onRestart,
}: {
  cues: CueDTO[];
  title: string;
  current: number;
  onExit: () => void;
  children: React.ReactNode;
  finished: boolean;
  finalScore: number | null;
  onRestart: () => void;
}) {
  const total = cues.length;
  return (
    /* 玩法容器 */
    <div className="flex flex-col gap-4">
      {/* 头部：玩法名 + 进度 */}
      <div className="flex items-center gap-3">
        {/* 玩法名（运行态页面的主标题） */}
        <h1 className="font-serif text-headline-sm text-on-surface">{title}</h1>
        {/* 句进度计数 */}
        <span className="ml-auto text-label-md tabular-nums text-outline">
          {Math.min(current + 1, total)} / {total} 句
        </span>
      </div>
      {/* 进度条（最高阶容器槽 + 深朱填充） */}
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-container-highest">
        <div
          className="h-full bg-shell-seal transition-all duration-300"
          style={{ width: `${(Math.min(current, total) / Math.max(1, total)) * 100}%` }}
        />
      </div>

      {/* 玩法体 / 结算 */}
      {finished ? (
        /* 结算卡（白卡居中） */
        <div className="flex flex-col items-center rounded-[8px] bg-surface-container-lowest px-6 py-12 text-center shadow-sm">
          {/* 通关徽记（竹青 = 已完成） */}
          <span aria-hidden className="material-symbols-outlined mb-2 text-4xl text-shell-bamboo">
            military_tech
          </span>
          {/* 结算标题 */}
          <p className="font-serif text-headline-md text-on-surface">通关！</p>
          {/* 总成绩 */}
          <p className="mt-2 text-body-sm text-on-surface-variant">总成绩 {finalScore ?? '—'} 分</p>
          {/* 结算动作组 */}
          <div className="mt-5 flex gap-3">
            {/* 再来一轮：次按钮 */}
            <button type="button" onClick={onRestart} className={`${MODE_SECONDARY_BTN} px-5`}>
              <span aria-hidden className="material-symbols-outlined text-lg">restart_alt</span>
              再来一轮
            </button>
            {/* 返回关卡：主按钮 */}
            <button type="button" onClick={onExit} className={`${MODE_PRIMARY_BTN} px-5`}>
              <span aria-hidden className="material-symbols-outlined text-lg">check</span>
              返回关卡
            </button>
          </div>
        </div>
      ) : (
        children
      )}
    </div>
  );
}

/**
 * 句推进 Hook：玩法通用状态机（当前句 / 完成 / 成绩累计）
 *
 * current/finished 由 scores.length 派生而非独立 state：advance 从渲染闭包
 * 读 current 的旧实现里，双击或异步回调双推会让两次调用看到同一快照——
 * 跳句、重复计分或错误置 finished。派生 + 完成后拒追加，双推天然无害。
 * @param total 总句数
 * @returns 状态与推进函数
 */
export function useChallengeRun(total: number) {
  /** 逐句得分（0~100）；长度即已推进句数（唯一真值源） */
  const [scores, setScores] = useState<number[]>([]);

  const finished = scores.length >= total;
  /** 当前句下标：未完成时 = 已推进数；完成后收敛在末句（结算视图不索引 cues） */
  const current = Math.min(scores.length, Math.max(0, total - 1));

  /** 记录本句得分并推进；完成后拒绝追加（双推/重放的幂等护栏） */
  const advance = (score: number) => {
    setScores((prev) => (prev.length >= total ? prev : [...prev, score]));
  };

  /** 平均分（完成时结算用） */
  const average = () =>
    scores.length === 0 ? 0 : Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);

  const restart = () => setScores([]);

  return { current, finished, scores, advance, average, restart };
}
