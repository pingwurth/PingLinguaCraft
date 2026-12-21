/**
 * 卷级材料操作单源 hook（桌面双语精读工具条与移动端「更多」抽屉共用）
 *
 * 聚合：活跃任务查询、导入字幕、整卷重译、重新 STT、导出地址与警示文案。
 * 确认界面留给调用方（桌面工具条用共享 ConfirmDialog，抽屉用行内确认条），本模块只出
 * 动作与口径；卷级任务提交失败经 `error` 暴露，由页面层就地展示（不弹原生 alert）。
 *
 * - 活跃任务查询与页面层任务轮询同 key（['jobs', materialId]）共享缓存、互补
 *   启用：字幕 processing 期间页面层轮询，本观察者让位；其余时段（就绪态的
 *   整卷重译/重 STT）由本查询按需轮询。
 * - 任务「有 → 无」跃迁时失效句段与详情缓存：整卷重译不翻 processing，页面层
 *   「processing 才启用」的轮询覆盖不到重译完成后的刷新，此前列表要等缓存过期。
 * - 有活跃任务即 busy（接口无并发闸，入口据此置灰防重复建任务）。
 */

import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type JobDTO } from '@/lib/api';

/**
 * 任务活跃谓词（queued/running）：轮询间隔、按钮置灰、进度展示共用的单一判据
 * @param job 任务（至少含 status）
 */
export function isJobActive(job: Pick<JobDTO, 'status'>): boolean {
  return job.status === 'queued' || job.status === 'running';
}

/**
 * 字幕导出地址（format/mode 取值与 API 路由白名单一致）
 * @param materialId 材料 id
 * @param format 容器格式 srt / vtt
 * @param mode 文本模式 en / zh / bilingual
 */
export function subtitleExportUrl(
  materialId: number,
  format: 'srt' | 'vtt',
  mode: 'en' | 'zh' | 'bilingual'
): string {
  return `/api/materials/${materialId}/subtitles?format=${format}&mode=${mode}`;
}

/** 导入字幕警示（桌面确认弹窗与抽屉说明共用同一句） */
export const IMPORT_SUBTITLES_WARNING = '导入将整体替换现有字幕（含人工纠错）';
/** 整卷重新 STT 警示（桌面确认弹窗与抽屉确认条共用同一句） */
export const RESTT_WARNING = '整卷重新 STT 将替换全部原文与词级时间戳（译文丢弃）';
/** 整卷重译警示（桌面确认弹窗与抽屉确认条共用同一句） */
export const RETRANSLATE_WARNING = '整卷重译将清空全部现有译文并重新翻译';

/** hook 返回形态（调用方以 props 下发，避免各处重复组装） */
export type MaterialActions = ReturnType<typeof useMaterialActions>;

/** 顶栏 ⋮「更多操作」事件名（壳层派发 / 材料页监听——单源防两侧字符串漂移） */
export const MATERIAL_MORE_EVENT = 'pinglc:material-more';

/**
 * 卷级材料操作 hook
 * @param materialId 材料 id
 * @param processing 字幕是否处理中（processing 期间活跃任务轮询让位给页面层）
 */
export function useMaterialActions(materialId: number, processing: boolean) {
  const qc = useQueryClient();

  /* 活跃任务（就绪态的整卷重译/重 STT 进度）：processing 期间页面层同 key
     查询轮询，本观察者 enabled 关闭不发起请求，但共享缓存数据照常更新 */
  const activeJobs = useQuery({
    queryKey: ['jobs', materialId],
    queryFn: () => api<{ jobs: JobDTO[] }>(`/api/jobs?materialId=${materialId}`),
    enabled: !processing,
    refetchInterval: (q) => (q.state.data?.jobs.some(isJobActive) ? 1500 : false),
  });
  const runningJob = activeJobs.data?.jobs.find(isJobActive) ?? null;

  /** 句段与任务刷新（工坊编辑/导入/任务完成共用） */
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['cues', materialId] });
    void activeJobs.refetch();
  };

  /* 任务「有 → 无」跃迁 = 到终态：句段与详情一并失效。换材首跑不误触发
     （prevMaterialRef 判别），失败任务常驻列表也不受影响——只认「有 → 无」 */
  const hadActiveRef = useRef(false);
  const prevMaterialRef = useRef(materialId);
  useEffect(() => {
    const changed = prevMaterialRef.current !== materialId;
    prevMaterialRef.current = materialId;
    const has = runningJob !== null;
    if (!changed && hadActiveRef.current && !has && activeJobs.isSuccess) {
      void qc.invalidateQueries({ queryKey: ['cues', materialId] });
      void qc.invalidateQueries({ queryKey: ['material', materialId] });
    }
    hadActiveRef.current = has;
  }, [runningJob, activeJobs.isSuccess, qc, materialId]);

  /* 卷级任务 mutation（restt / retranslate）：提交失败不弹原生 alert——经下方 error
     交给页面层就地展示，用户看得到原因且不阻塞线程 */
  const materialAction = useMutation({
    mutationFn: (v: { action: 'restt' | 'retranslate'; force?: boolean }) =>
      api<{ jobId: string }>(`/api/materials/${materialId}/${v.action}`, {
        method: 'POST',
        body: JSON.stringify({ force: v.force }),
      }),
    onSuccess: refresh,
  });
  /* 最近一次卷级任务的提交失败文案（null = 无失败）；随下一次提交 / dismissError 清空 */
  const error = materialAction.isError ? materialAction.error.message : null;
  /* 换材即清卷级操作的失败态：同路由下换材不重挂组件，mutation 观察者的状态会
     跨材料沿用——A 材料的失败提示不能挂到 B 材料的页头（reset 引用稳定，可入依赖） */
  const resetAction = materialAction.reset;
  useEffect(() => {
    resetAction();
  }, [materialId, resetAction]);

  /* busy 含提交在途：点重译/重 STT 后到任务行落库、轮询带回 runningJob 之间
     有一拍网络窗口，不并入则快速双击可建两个管线任务（接口无并发闸） */
  const busy = processing || runningJob !== null || materialAction.isPending;

  /**
   * 导入字幕（整体替换；纯英文由服务端自动挂重译管线）
   * @param file 用户选择的 SRT / VTT 文件
   * @throws 请求失败时抛出（调用方就地提示）
   */
  const importSubtitles = async (file: File): Promise<void> => {
    const content = await file.text();
    await api(`/api/materials/${materialId}/subtitles`, {
      method: 'POST',
      body: JSON.stringify({ content, retranslate: true }),
    });
    // 失败态救回等场景会改材料本身：详情一并失效，页面自动切回页签
    refresh();
    void qc.invalidateQueries({ queryKey: ['material', materialId] });
  };

  /** 整卷重译（force 清空全部译文） */
  const startRetranslate = () => materialAction.mutate({ action: 'retranslate', force: true });

  /** 整卷重新 STT（重转写 → 重译 → 统计） */
  const startRestt = () => materialAction.mutate({ action: 'restt' });

  return {
    runningJob,
    busy,
    error,
    dismissError: materialAction.reset,
    refresh,
    importSubtitles,
    startRetranslate,
    startRestt,
  };
}
