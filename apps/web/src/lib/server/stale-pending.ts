/**
 * 「悬空 pending」读取时自愈（收藏解析 / 单词 AI 笔记共用判据）
 *
 * 两类管线都是起手把业务行标 pending、任务结束才改写终态。任务没跑完就丢了（web 进程被杀、
 * 早于「失败落 failed」兜底的历史数据）时，业务行会永久停在 pending——页面按 pending 轮询、
 * 操作键按 pending 禁用，死锁。
 *
 * 判据：行是 pending 时去看 jobs 里载荷指向它的未终态（queued / running）任务——
 * - 没有这样的任务行：确实悬空，直接落 failed；
 * - 有任务行、但不在本进程的在途表里：是进程被杀后残留的（jobs 行的 queued / running 只代表
 *   「没落终态」），续跑一次，落终态后下次读取再收敛——续跑可能成功，本次不动它。
 * 不按时间阈值：任务正常跑多久没有上界，而在途与否是事实。
 * 自愈是附带能力：任何异常都吞掉（不能让主查询因它 500）；没有 pending 行时不发生任何写入。
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { favorites, jobs, words } from '@/lib/db/schema';
import { isJobInflight, recoverStaleJobs } from '@/lib/jobs/pipeline';
import { ACTIVE_JOB_STATUSES, AI_ANALYSIS_JOB, AI_NOTE_JOB } from '@/lib/jobs/types';


/**
 * 取某类在途（queued / running）任务里载荷字段命中给定 id 的任务行
 * @param jobType    任务类型（jobs.type）
 * @param payloadKey 载荷 JSON 里指向业务行 id 的键名（作为普通参数绑定，不拼进 SQL 文本）
 * @param ids        待核对的业务行 id
 * @returns 命中的任务：target = 业务行 id，jobId = 任务 id
 */
function activeJobTargets(
  jobType: string,
  payloadKey: string,
  ids: number[]
): Array<{ target: number; jobId: string }> {
  const target = sql<number>`json_extract(${jobs.payloadJson}, '$.' || ${payloadKey})`;
  return getDb()
    .select({ target, jobId: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.type, jobType), inArray(jobs.status, [...ACTIVE_JOB_STATUSES]), inArray(target, ids)))
    .all();
}

/**
 * 悬空 pending 收敛为 failed（两类共用流程：查 pending 行 → 没有任务指向的落 failed →
 * 有任务行却没人在跑的续跑一次）。两种「悬空」成因不同、处置也不同：
 * - 任务行早已不存在（早于「失败落 failed」兜底的历史数据）：直接落 failed；
 * - 任务行停在 queued / running 但本进程没人在跑（web 进程被杀后没人续跑）：续跑一次，
 *   落终态后下次读取再收敛（本次不动它——续跑可能成功）。
 * 注意 recoverStaleJobs 是全量续跑（复活没人在跑的 queued/running 任务，不限本类型）：
 * 触发面也不止任务页——收藏 / 词本 / 设置页回查这些读路径都会顺带续跑 web 崩溃时
 * 遗留的大管线（导入 / STT 等）。这是有意的自愈兜底，往读路径上再挂本函数时要知情。
 * 正常读取（没有 pending 行，或任务确实在跑）只有两次小查询，不发生任何写入。
 */
function healStale(opts: {
  jobType: string;
  payloadKey: string;
  pendingIds: () => number[];
  markFailed: (stale: number[]) => void;
}): void {
  try {
    const ids = opts.pendingIds();
    if (ids.length === 0) return;
    const rows = activeJobTargets(opts.jobType, opts.payloadKey, ids);
    const withJob = new Set(rows.map((r) => r.target));
    const jobless = ids.filter((id) => !withJob.has(id));
    if (jobless.length > 0) opts.markFailed(jobless);
    if (rows.some((r) => !isJobInflight(r.jobId))) recoverStaleJobs();
  } catch (err) {
    // 自愈尽力而为：失败不影响主查询，但这是「pending 死锁」的唯一兜底，留痕才可排查
    console.error('悬空 pending 自愈失败：', err);
  }
}

/** 收藏解析：悬空 pending 落 failed（解析文本快照不动，之后可手动重新生成） */
export function healStaleFavoriteAnalysis(): void {
  const db = getDb();
  healStale({
    jobType: AI_ANALYSIS_JOB.type,
    payloadKey: AI_ANALYSIS_JOB.payloadKey,
    pendingIds: () =>
      db
        .select({ id: favorites.id })
        .from(favorites)
        .where(and(eq(favorites.userId, 1), eq(favorites.aiAnalysisStatus, 'pending')))
        .all()
        .map((r) => r.id),
    markFailed: (stale) => {
      db.update(favorites)
        .set({ aiAnalysisStatus: 'failed', updatedAt: new Date() })
        .where(inArray(favorites.id, stale))
        .run();
    },
  });
}

/** 单词 AI 笔记：悬空 pending 落 failed（已有笔记内容保留） */
export function healStaleAiNotes(): void {
  const db = getDb();
  healStale({
    jobType: AI_NOTE_JOB.type,
    payloadKey: AI_NOTE_JOB.payloadKey,
    pendingIds: () =>
      db
        .select({ id: words.id })
        .from(words)
        .where(and(eq(words.userId, 1), eq(words.aiNoteStatus, 'pending')))
        .all()
        .map((r) => r.id),
    markFailed: (stale) => {
      db.update(words)
        .set({ aiNoteStatus: 'failed', updatedAt: new Date() })
        .where(inArray(words.id, stale))
        .run();
    },
  });
}
