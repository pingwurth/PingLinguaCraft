/**
 * 生词 API：POST 添加（划词/点词收录，需求 14）
 */

import { NextResponse } from 'next/server';
import { isEnglishWord, normalizeWord } from '@pinglc/core';
import { and, eq } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { cues, wordBooks, words } from '@/lib/db/schema';
import { isOptPosInt, liveMaterial, readJsonBody } from '@/lib/server/params';

export const runtime = 'nodejs';

/**
 * POST /api/words —— Body: { word, bookId?, cueId?, materialId? }
 * 归一化查重（同本重复收录幂等返回已有 id）
 */
export async function POST(request: Request) {
  const body = await readJsonBody<{
    word?: string;
    bookId?: number;
    cueId?: number;
    materialId?: number;
  }>(request);
  if (body === null) return NextResponse.json({ error: '请求体非法' }, { status: 400 });
  const raw = body.word?.trim();
  if (!raw) return NextResponse.json({ error: '单词不能为空' }, { status: 400 });
  // 首尾框住标点先剥（划词常带 "(hello)" / "hello," 这类形态）；撇号剥离放 normalize
  // 之后——normalizeWord 只去首尾连字符，先剥撇号会让 "-'cause" 这类形态漏剥。
  // 引号内字母词与撇号开头词形（'cause）同归一为纯词形，避免同词分裂成两条 lemma
  const cleaned = raw.replace(/^[^\p{L}\p{N}'-]+|[^\p{L}\p{N}'-]+$/gu, '');
  // 内部空白放行时剥首尾连字符会留残尾空格（"hello -" → "hello "），末尾补 trim 防同词分裂
  const lemma = normalizeWord(cleaned)
    .replace(/^'+|'+$/g, '')
    .trim();
  // 形态校验（判据单源 core.isEnglishWord：含字母且恰一个词元）。拦纯数字 / 纯符号 /
  // 多词短语（此前能入本并进复习，下游按单词语义消费 lemma）；1980s / 3D / Mr. / café
  // 这类单个混合词形放行
  if (!lemma || !isEnglishWord(lemma)) return NextResponse.json({ error: '非有效英文单词' }, { status: 400 });
  // 语境 FK 防御：bookId / cueId / materialId 必须是正整数——脏值（如 true）此前直接进绑定，
  // better-sqlite3 把 true 绑成 1，会静默挂到错的句子上（判据单源 isOptPosInt，null 视同未提供）
  if (!isOptPosInt(body.bookId) || !isOptPosInt(body.cueId) || !isOptPosInt(body.materialId)) {
    return NextResponse.json({ error: 'bookId / cueId / materialId 须为正整数' }, { status: 400 });
  }

  const db = getDb();
  // 未指定本：落入第一本；无本则自动建「默认生词本」
  let bookId: number | undefined = body.bookId ?? undefined;
  if (!bookId) {
    const first = db
      .select({ id: wordBooks.id })
      .from(wordBooks)
      .where(eq(wordBooks.userId, 1))
      .orderBy(wordBooks.sortOrder, wordBooks.id)
      .all()[0];
    if (first) {
      bookId = first.id;
    } else {
      const now = new Date();
      const r = db
        .insert(wordBooks)
        .values({ userId: 1, name: '默认生词本', createdAt: now, updatedAt: now })
        .returning({ id: wordBooks.id })
        .all();
      bookId = r[0]!.id;
    }
  } else if (!db.select({ id: wordBooks.id }).from(wordBooks).where(eq(wordBooks.id, bookId)).get()) {
    // 指定的词本必须真实在册（FK 开启下脏 id 会让 insert 抛 SqliteError 变 500）
    return NextResponse.json({ error: '词本不存在' }, { status: 400 });
  }
  const finalBookId = bookId;

  // 收录语境存在性闸：cue / material 父行已被删（FK 开启）此前会 500。语境是可选元数据，
  // 父行不在就落空（不拦收录本身）
  let originCueId: number | null = body.cueId ?? null;
  if (originCueId !== null && !db.select({ id: cues.id }).from(cues).where(eq(cues.id, originCueId)).get()) {
    originCueId = null;
  }
  let originMaterialId: number | null = body.materialId ?? null;
  if (
    originMaterialId !== null &&
    // 出处材料按在册口径（软删行不再作语境，出处链接会指向 404）
    !liveMaterial(originMaterialId)
  ) {
    originMaterialId = null;
  }

  // 精确查重（lemma + book）
  const dup = db
    .select({ id: words.id })
    .from(words)
    .where(and(eq(words.wordBookId, finalBookId), eq(words.lemma, lemma)))
    .all()[0];
  if (dup) return NextResponse.json({ id: dup.id, duplicate: true });

  const now = new Date();
  const r = db
    .insert(words)
    .values({
      userId: 1,
      wordBookId: finalBookId,
      lemma,
      displayForm: raw,
      originCueId,
      originMaterialId,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: words.id })
    .all();
  return NextResponse.json({ id: r[0]!.id }, { status: 201 });
}
