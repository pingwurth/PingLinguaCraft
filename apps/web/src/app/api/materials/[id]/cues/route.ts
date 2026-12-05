/**
 * 材料 cues API：GET 全量句段（播放页装载一次拉全）
 * POST 新增句段（工坊「下方插入」；index 事务性重排）
 */

import { NextResponse } from 'next/server';
import { asc, eq } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { cues } from '@/lib/db/schema';
import { parseIdParam, readJsonBody } from '@/lib/server/params';

export const runtime = 'nodejs';

/**
 * GET /api/materials/[id]/cues —— 全量句段（按 index 升序，走 uq 索引有序扫描）。
 * 只下发客户端消费的列：wordsJson（词级时间戳）与 translationProvider 不出网
 * ——shortcut: 全仓客户端零消费 cue.words；未来卡拉OK词级高亮需要时，
 * 加 ?fields=words 或单句接口，别回退成全量下发（1385 句材料 >1.3MB）
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const pid = parseIdParam(id);
  if (pid === null) return NextResponse.json({ error: '参数非法' }, { status: 400 });
  const db = getDb();
  const rows = db
    .select({
      id: cues.id,
      materialId: cues.materialId,
      index: cues.index,
      startMs: cues.startMs,
      endMs: cues.endMs,
      textEn: cues.textEn,
      textZh: cues.textZh,
      sttConfidence: cues.sttConfidence,
      isEdited: cues.isEdited,
      noteMd: cues.noteMd,
    })
    .from(cues)
    .where(eq(cues.materialId, pid))
    .orderBy(asc(cues.index))
    .all();
  return NextResponse.json({ cues: rows });
}

/**
 * POST /api/materials/[id]/cues —— 在指定 index 前插入空句段
 * Body: { afterIndex?: number, startMs?, endMs?, textEn?, textZh? }
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await readJsonBody<{
    afterIndex?: number;
    startMs?: number;
    endMs?: number;
    textEn?: string;
    textZh?: string;
  }>(request);
  if (body === null) return NextResponse.json({ error: '请求体非法' }, { status: 400 });
  const db = getDb();
  const materialId = parseIdParam(id);
  if (materialId === null) return NextResponse.json({ error: '参数非法' }, { status: 400 });
  const rows = db
    .select({ id: cues.id, index: cues.index, endMs: cues.endMs })
    .from(cues)
    .where(eq(cues.materialId, materialId))
    .orderBy(asc(cues.index))
    .all();
  const insertAt = Math.min(rows.length, (body.afterIndex ?? rows.length - 1) + 1);
  const now = new Date();

  const created = db.transaction((tx) => {
    // 后续句段 index 顺移
    for (let i = rows.length - 1; i >= insertAt; i--) {
      tx.update(cues)
        .set({ index: i + 1, updatedAt: now })
        .where(eq(cues.id, rows[i]!.id))
        .run();
    }
    const r = tx
      .insert(cues)
      .values({
        userId: 1,
        materialId,
        index: insertAt,
        startMs: body.startMs ?? rows[insertAt - 1]?.endMs ?? 0,
        endMs: body.endMs ?? (body.startMs ?? rows[insertAt - 1]?.endMs ?? 0) + 2000,
        textEn: body.textEn ?? '',
        textZh: body.textZh ?? null,
        isEdited: true,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: cues.id })
      .all();
    return r[0]!.id;
  });
  return NextResponse.json({ id: created }, { status: 201 });
}
