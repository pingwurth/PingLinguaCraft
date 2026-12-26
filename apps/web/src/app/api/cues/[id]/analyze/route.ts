/**
 * 句子 AI 解析 + 收藏 API（需求 8：句子AI解析并添加收藏；需求 13：收藏可选分类）
 * POST /api/cues/[id]/analyze  Body: { categoryId? } → { favoriteId, jobId }
 */

import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { cues, favorites } from '@/lib/db/schema';
import { createJob, startPipeline } from '@/lib/jobs/pipeline';
import { AI_ANALYSIS_JOB } from '@/lib/jobs/types';
import { favoriteSnapshotOf, invalidCategoryId } from '@/lib/server/favorites';
import { cueNotFoundResponse, parseIdParam, readJsonBody } from '@/lib/server/params';

export const runtime = 'nodejs';

/**
 * POST —— 创建/复用收藏并发起 AI 解析任务
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await readJsonBody<{ categoryId?: number | null }>(request);
  if (body === null) return NextResponse.json({ error: '请求体非法' }, { status: 400 });
  // 归类可选字段与 favorites POST/PATCH 同源校验（形态 / 在册 / userId 收窄）——
  // 脏 id 此前直撞 FK 变 500，别家分类此前也可挂到本用户收藏上
  const catError = invalidCategoryId(body.categoryId);
  if (catError) return NextResponse.json({ error: catError }, { status: 400 });
  const cueId = parseIdParam(id);
  if (cueId === null) return NextResponse.json({ error: '参数非法' }, { status: 400 });
  const db = getDb();

  const cue = db.select().from(cues).where(eq(cues.id, cueId)).all()[0];
  if (!cue) return cueNotFoundResponse();

  // 幂等：同句已有收藏则复用（需求 13：可重新生成解析）
  let fav = db
    .select()
    .from(favorites)
    .where(and(eq(favorites.userId, 1), eq(favorites.cueId, cueId)))
    .all()[0];
  const now = new Date();
  if (!fav) {
    const r = db
      .insert(favorites)
      .values({
        userId: 1,
        cueId,
        // 快照（cue 消亡后收藏展示的唯一来源，两条收藏路径共用同一 helper）
        ...favoriteSnapshotOf(cue),
        categoryId: body.categoryId ?? null,
        aiAnalysisStatus: 'pending',
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: favorites.id })
      .all();
    fav = { id: r[0]!.id } as typeof fav;
  } else {
    db.update(favorites)
      .set({
        categoryId: body.categoryId ?? fav.categoryId,
        aiAnalysisStatus: 'pending',
        updatedAt: now,
      })
      .where(eq(favorites.id, fav.id))
      .run();
  }

  const jobId = createJob({ type: AI_ANALYSIS_JOB.type, cueId, payload: { [AI_ANALYSIS_JOB.payloadKey]: fav.id } });
  startPipeline(jobId);
  return NextResponse.json({ favoriteId: fav.id, jobId }, { status: 202 });
}
