/**
 * 单句重 STT API：POST /api/cues/[id]/restt —— 管线任务（切片重听写替换原文）
 */

import { NextResponse } from 'next/server';
import { createJob, startPipeline } from '@/lib/jobs/pipeline';
import { cueNotFound, isNonNegInt, isOptPosInt, parseIdParam, readJsonBody } from '@/lib/server/params';

export const runtime = 'nodejs';

/**
 * POST —— 创建单句重 STT 任务并启动管线
 * Body: { sttProfileId?, extendMs? }
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const cueId = parseIdParam(id);
  if (cueId === null) return NextResponse.json({ error: '参数非法' }, { status: 400 });
  const body = await readJsonBody<{ sttProfileId?: number; extendMs?: number }>(request);
  if (body === null) return NextResponse.json({ error: '请求体非法' }, { status: 400 });
  // 载荷防御：档案 id / 扩展时长脏值此前直进任务载荷，下游 === 失配静默回默认或产出语义错误任务
  if (!isOptPosInt(body.sttProfileId) || (body.extendMs !== undefined && !isNonNegInt(body.extendMs))) {
    return NextResponse.json({ error: 'sttProfileId / extendMs 非法' }, { status: 400 });
  }
  // 建任务前确认句段存在（jobs.cue_id 外键：不存在的 id 此前撞外键抛 500，单源 cueNotFound）
  const notFound = cueNotFound(cueId);
  if (notFound) return notFound;
  const jobId = createJob({
    type: 'restt_cue',
    cueId,
    payload: { sttProfileId: body.sttProfileId, extendMs: body.extendMs },
  });
  startPipeline(jobId);
  return NextResponse.json({ jobId }, { status: 202 });
}
