/**
 * 卷级任务进度条（双语精读工具条下与「更多」抽屉共用的条状形态，单源防
 * 文案/百分比/宽度口径漂移）。粘滞块底缘的 3px 进度线是另一种形态（贴边
 * 细线，无文案），刻意不并入——两种语境硬合一处只会加分支。
 */

import type { JobDTO } from '@/lib/api';

/**
 * 任务进度条
 * @param props.job 任务（取 message/type 与 progress）
 * @param props.className 外层容器类（背景/内边距/显隐由调用处定）
 */
export function JobProgressBar({ job, className = '' }: { job: JobDTO; className?: string }) {
  return (
    <div className={className}>
      {/* 文案行：引擎/管线回传消息（缺省任务类型名）+ 加粗百分比 */}
      <div className="flex items-center justify-between text-label-md text-ochre">
        <span className="truncate">{job.message ?? job.type}</span>
        <span className="font-semibold tabular-nums">{Math.round(job.progress * 100)}%</span>
      </div>
      {/* 轨道 + 填充（下限 3% 防零进度时看不见条头） */}
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-container-highest">
        <div
          className="h-full rounded-full bg-primary transition-all duration-500"
          style={{ width: `${Math.max(3, job.progress * 100)}%` }}
        />
      </div>
    </div>
  );
}
