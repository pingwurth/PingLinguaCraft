/**
 * 生词本 API：GET 列表（含词数）/ POST 创建（需求 14：自定义多个生词本）
 */

import { NextResponse } from 'next/server';
import { eq, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { wordBooks, words } from '@/lib/db/schema';
import { readJsonBody } from '@/lib/server/params';

export const runtime = 'nodejs';

/**
 * GET /api/word-books —— 生词本列表（每本含词数）
 * 词数与 /api/collections 的材料数同口径：leftJoin 后分组聚合。此前写成 sql 模板里的
 * 关联子查询，列名不带表限定被内层 words 捕获，词数恒为 0
 */
export async function GET() {
  const db = getDb();
  const rows = db
    .select({
      id: wordBooks.id,
      name: wordBooks.name,
      description: wordBooks.description,
      createdAt: wordBooks.createdAt,
      /* 本内词条数（无词为 0） */
      wordCount: sql<number>`count(${words.id})`,
    })
    .from(wordBooks)
    .leftJoin(words, eq(words.wordBookId, wordBooks.id))
    .where(eq(wordBooks.userId, 1))
    .groupBy(wordBooks.id)
    .orderBy(wordBooks.sortOrder, wordBooks.id)
    .all();
  return NextResponse.json({ books: rows });
}

/**
 * POST /api/word-books —— 创建生词本；Body: { name, description? }
 * 首本自动创建为默认（词藏页展示「我的生词本」）
 */
export async function POST(request: Request) {
  const body = await readJsonBody<{ name?: string; description?: string }>(request);
  if (body === null) return NextResponse.json({ error: '请求体非法' }, { status: 400 });
  const name = body.name?.trim();
  if (!name) return NextResponse.json({ error: '生词本名不能为空' }, { status: 400 });
  const db = getDb();
  const now = new Date();
  try {
    const r = db
      .insert(wordBooks)
      .values({ userId: 1, name, description: body.description?.trim() || null, createdAt: now, updatedAt: now })
      .returning({ id: wordBooks.id })
      .all();
    return NextResponse.json({ id: r[0]!.id }, { status: 201 });
  } catch (err) {
    if (String(err).includes('UNIQUE')) {
      return NextResponse.json({ error: '已存在同名生词本' }, { status: 409 });
    }
    throw err;
  }
}
