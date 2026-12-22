/**
 * 「悬空 pending」读取时自愈（收藏解析 / 单词 AI 笔记共用判据）
 *
 * 两类管线都是起手把业务行标 pending、任务结束才改写终态。任务没跑完就丢了（web 进程被杀、
 * 早于「失败落 failed」兜底的历史数据）时，业务行会永久停在 pending——页面按 pending 轮询、
 * 操作键按 pending 禁用，死锁。判据：行是 pending，但 jobs 里没有「在途（queued / running）」
 * 且载荷指向它的任务 → 落 failed。不按时间阈值：任务正常跑多久没有上界，而在途与否是事实。
 * 自愈是附带能力：任何异常都吞掉（不能让主查询因它 500），没有悬空行时不发生任何写入。
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { favorites, jobs, words } from '@/lib/db/schema';

/**
 * 取某类在途任务载荷字段命中的 id 集合
 * @param jobType    任务类型（jobs.type）
 * @param payloadKey 载荷 JSON 里指向业务行 id 的键名（开发者常量，拼进 JSON path）
 * @param ids        待核对的业务行 id
 * @returns 仍有在途任务的 id
 */
function activeJobTargets(jobType: string, payloadKey: string, ids: number[]): Set<number> {
  const target = sql<number>`json_extract(${jobs.payloadJson}, ${sql.raw(`'$.${payloadKey}'`)})`;
  const rows = getDb()
    .select({ target })
    .from(jobs)
    .where(and(eq(jobs.type, jobType), inArray(jobs.status, ['queued', 'running']), inArray(target, ids)))
    .all();
  return new Set(rows.map((r) => r.target));
}

/**
 * 悬空 pending 收敛为 failed（两类共用流程：查 pending 行 → 剔除仍有在途任务的 → 批量落 failed）
 * @returns 是否存在需要自愈的行（内部已吞掉异常）
 */
function healStale(opts: {
  jobType: string;
  payloadKey: string;
  pendingIds: () => number[];
  markFailed: (stale: number[]) => void;
}): boolean {
  try {
    const ids = opts.pendingIds();
    if (ids.length === 0) return false;
    const active = activeJobTargets(opts.jobType, opts.payloadKey, ids);
    const stale = ids.filter((id) => !active.has(id));
    if (stale.length === 0) return false;
    opts.markFailed(stale);
    return true;
  } catch {
    /* 自愈尽力而为：失败不影响主查询 */
    return false;
  }
}

/** 收藏解析：悬空 pending 落 failed（解析文本快照不动，之后可手动重新生成） */
export function healStaleFavoriteAnalysis(): void {
  const db = getDb();
  healStale({
    jobType: 'ai_analysis',
    payloadKey: 'favoriteId',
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
    jobType: 'ai_note',
    payloadKey: 'wordId',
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
