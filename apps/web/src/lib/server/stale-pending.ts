/**
 * 「悬空 pending」读取时自愈（收藏解析 / 单词 AI 笔记共用判据）
 *
 * 两类管线都是起手把业务行标 pending、任务结束才改写终态。任务没跑完就丢了（web 进程被杀、
 * 早于「失败落 failed」兜底的历史数据）时，业务行会永久停在 pending——页面按 pending 轮询、
 * 操作键按 pending 禁用，死锁。判据：行是 pending，但 jobs 里没有「在途（queued / running）」
 * 且载荷指向它的任务 → 落 failed。不按时间阈值：任务正常跑多久没有上界，而在途与否是事实。
 * 自愈是附带能力：任何异常都吞掉（不能让主查询因它 500），没有悬空行时不发生任何写入。
 * web 进程被杀后任务行正是停在 queued / running（没人改写），所以自愈前先跑一次
 * recoverStaleJobs（与 GET /api/jobs 同口径）：残留任务重跑并落终态后，「在途」才如实。
 */


import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { favorites, jobs, words } from '@/lib/db/schema';
import { recoverStaleJobs } from '@/lib/jobs/pipeline';

/** 收藏解析任务的类型与载荷键（创建任务与读取时自愈共用，防两侧各写一份、拼错后静默失效） */
export const AI_ANALYSIS_JOB = { type: 'ai_analysis', payloadKey: 'favoriteId' } as const;
/** 单词 AI 笔记任务的类型与载荷键（同上） */
export const AI_NOTE_JOB = { type: 'ai_note', payloadKey: 'wordId' } as const;

/**
 * 取某类在途任务载荷字段命中的 id 集合
 * @param jobType    任务类型（jobs.type）
 * @param payloadKey 载荷 JSON 里指向业务行 id 的键名（作为普通参数绑定，不拼进 SQL 文本）
 * @param ids        待核对的业务行 id
 * @returns 仍有在途任务的 id
 */
function activeJobTargets(jobType: string, payloadKey: string, ids: number[]): Set<number> {
  const target = sql<number>`json_extract(${jobs.payloadJson}, '$.' || ${payloadKey})`;
  const rows = getDb()
    .select({ target })
    .from(jobs)
    .where(and(eq(jobs.type, jobType), inArray(jobs.status, ['queued', 'running']), inArray(target, ids)))
    .all();
  return new Set(rows.map((r) => r.target));
}

/**
 * 悬空 pending 收敛为 failed（两类共用流程：恢复残留任务 → 查 pending 行 → 剔除仍有在途任务的 → 批量落 failed）
 */
function healStale(opts: {
  jobType: string;
  payloadKey: string;
  pendingIds: () => number[];
  markFailed: (stale: number[]) => void;
}): void {
  try {
    recoverStaleJobs();
    const ids = opts.pendingIds();
    if (ids.length === 0) return;
    const active = activeJobTargets(opts.jobType, opts.payloadKey, ids);
    const stale = ids.filter((id) => !active.has(id));
    if (stale.length > 0) opts.markFailed(stale);
  } catch {
    /* 自愈尽力而为：失败不影响主查询 */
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
