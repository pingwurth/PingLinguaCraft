/**
 * 单生词本 API：GET 词列表 / PATCH 更新 / DELETE 删除
 */

import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { wordBooks, words } from '@/lib/db/schema';
import { parseIdParam, readJsonBody } from '@/lib/server/params';
import { healStaleAiNotes } from '@/lib/server/stale-pending';

export const runtime = 'nodejs';

/**
 * GET /api/word-books/[id]?q= —— 词列表（q 可选模糊过滤）
 * 读取时自愈悬空的「AI 笔记生成中」（任务已丢、行仍 pending；判据见 stale-pending.ts）
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const pid = parseIdParam(id);
  if (pid === null) return NextResponse.json({ error: '参数非法' }, { status: 400 });
  const q = new URL(request.url).searchParams.get('q')?.toLowerCase() ?? '';
  const db = getDb();
  healStaleAiNotes();
  const rows = db
    .select()
    .from(words)
    .where(eq(words.wordBookId, pid))
    .all()
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .filter((w) => !q || w.lemma.includes(q) || w.displayForm.toLowerCase().includes(q));
  return NextResponse.json({ words: rows });
}

/**
 * PATCH —— 更新生词本名/描述
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const pid = parseIdParam(id);
  if (pid === null) return NextResponse.json({ error: '参数非法' }, { status: 400 });
  const body = await readJsonBody<{ name?: string; description?: string }>(request);
  if (body === null) return NextResponse.json({ error: '请求体非法' }, { status: 400 });
  const patch: Record<string, unknown> = { updatedAt: new Date() };
  if (body.name !== undefined) patch.name = body.name.trim();
  if (body.description !== undefined) patch.description = body.description;
  const db = getDb();
  db.update(wordBooks)
    .set(patch)
    .where(and(eq(wordBooks.id, pid), eq(wordBooks.userId, 1)))
    .run();
  return NextResponse.json({ ok: true });
}

/**
 * DELETE —— 删除生词本（级联清词；wordId 引用的 origin_cue 为 set null 不受影响）
 */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const pid = parseIdParam(id);
  if (pid === null) return NextResponse.json({ error: '参数非法' }, { status: 400 });
  const db = getDb();
  db.delete(wordBooks)
    .where(and(eq(wordBooks.id, pid), eq(wordBooks.userId, 1)))
    .run();
  return NextResponse.json({ ok: true });
}
