'use client';

/**
 * 导入向导页（需求 1/2/3；设计稿 _15 移动 / _14 桌面）
 *
 * 三种导入路径（tab 切换）：
 * - 本地文件：音视频（+可选字幕文件，有字幕免 STT）
 * - 链接：YouTube/Bilibili/TED/RSS（yt-dlp 下载，顺带抓官方英文字幕）
 * - 文本：粘贴英文文本 → 自动分句 → TTS 生成音频
 * 公共：选择目标材料集（或快速新建）；译文开关（默认开）+ 翻译档案临时选择
 * （三页签共用；关闭后可在工坊单句/整卷补译）
 * 工作流程指引弹窗：首访自动展示三场景流程图与在线 TTS/STT 服务推荐，
 * 页头帮助键可随时重看（localStorage 记忆已读）
 * 视觉：案头壳稿冷灰词汇（bg-surface 页底 + surface-container 卡族 + 深朱主按钮），
 * 与首页/藏经阁同构
 */

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Collection, type JobDTO, type ProviderDTO } from '@/lib/api';
import { FOCUSABLE_SELECTOR } from '@/lib/focus';
import { COLLECTION_NAME_MAX, SUBTITLE_MAX_BYTES, SUBTITLE_MAX_ERROR } from '@/lib/limits';
import { errMsg, progressTone } from '@/lib/format';
import { isLoadFailure } from '@/lib/queries';
import { INPUT_CLS, OUTLINE_SEAL_BTN_SM, SECONDARY_BTN_SM } from '@/lib/ui-classes';

/** 导入路径 tab */
type ImportKind = 'file' | 'link' | 'text';

/** 页签元数据（Record 按 ImportKind 穷尽声明：新增 kind 漏配即编译报错；
 *  显示名/图标单源，顶部导航与指引弹窗场景卡共用） */
const TAB_META: Record<ImportKind, { label: string; icon: string }> = {
  file: { label: '本地文件', icon: 'upload_file' },
  link: { label: '链接导入', icon: 'link' },
  text: { label: '文本转音频', icon: 'text_to_speech' },
};

/** 页签渲染顺序（导航条从左到右） */
const TAB_ORDER: ReadonlyArray<ImportKind> = ['file', 'link', 'text'];

/** 指引弹窗已读记忆键（localStorage：关闭过一次即不再自动弹出） */
const GUIDE_SEEN_KEY = 'pinglc.import.guideSeen';

/**
 * 工作流程场景数据：num 为场景序号中文数字（随数据走，不按数组下标取——
 * 增删场景不会出现「场景undefined」）；steps 首=手头素材、末=导入结果（中间为
 * 动作步骤）；hint 为站内/站外做法提示（不交叉引用其他场景序号，防乱序失效）；
 * tab 为对应导入路径页签（显示名从 TAB_META 单源取，弹窗内可一键跳转）
 */
const GUIDE_SCENARIOS: ReadonlyArray<{
  /** 场景序号中文数字（标题「场景X」用） */
  num: string;
  /** 场景图标（Material Symbols 名） */
  icon: string;
  /** 场景名（描述手头素材） */
  title: string;
  /** 流程步骤链（首=素材，末=结果） */
  steps: string[];
  /** 站内/站外做法提示 */
  hint: string;
  /** 对应导入路径 tab（显示名从 TAB_META 取） */
  tab: ImportKind;
}> = [
  {
    num: '一',
    icon: 'text_snippet',
    title: '只有文本',
    steps: ['文本', 'TTS 语音生成', 'STT 语音转写', '导入：音/视频 + 字幕'],
    hint: '「文本转音频」页签粘贴即自动合成并分句（免转写）；也可先在下方语音生成网站做出音频，再按「只有音/视频」场景转写。',
    tab: 'text',
  },
  {
    num: '二',
    icon: 'graphic_eq',
    title: '只有音/视频文件',
    steps: ['音/视频', 'STT 语音转写', '导入：音/视频 + 字幕'],
    hint: '上传后本站自动转写（本地 Whisper 或云端档案）；也可先用下方网站转写导出 SRT，随文件上传免转写。',
    tab: 'file',
  },
  {
    num: '三',
    icon: 'task_alt',
    title: '已有音/视频 + 配套字幕',
    steps: ['音/视频 + 字幕', '直接导入'],
    hint: '同时选择媒体与 .srt / .vtt 字幕文件，跳过转写直接入库。',
    tab: 'file',
  },
];

/** 在线语音生成（TTS）服务推荐：[站点名, 链接] */
const TTS_SITES: ReadonlyArray<readonly [string, string]> = [
  ['Read Aloud', 'https://app.readaloud.net/'],
  ['豆包', 'https://www.doubao.com/chat/'],
];

/** 在线语音转写（STT）服务推荐：[站点名, 链接]（一律公共产品入口，不带租户域名） */
const STT_SITES: ReadonlyArray<readonly [string, string]> = [
  ['阿里云听悟', 'https://tingwu.aliyun.com/home'],
  ['飞书妙记', 'https://www.feishu.cn/product/minutes'],
];

/**
 * 导入页（Suspense 包装 useSearchParams）
 */
export default function ImportPage() {
  return (
    <Suspense fallback={<div className="py-16 text-center text-body-sm text-on-surface-variant">装载中…</div>}>
      <ImportWizard />
    </Suspense>
  );
}

/**
 * 导入向导主体
 */
function ImportWizard() {
  const search = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const [kind, setKind] = useState<ImportKind>('file');
  const [collectionId, setCollectionId] = useState<number>(Number(search.get('collectionId')) || 0);
  const [newCollection, setNewCollection] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [wantVideo, setWantVideo] = useState(true);
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [subtitleFile, setSubtitleFile] = useState<File | null>(null);
  /* 译文开关与翻译档案临时选择（三页签共用，默认开——与页头文案、管线
     「缺省=开」同一口径；null=跟随默认档案，提交后即弃） */
  const [translateOn, setTranslateOn] = useState(true);
  const [translateProfileId, setTranslateProfileId] = useState<number | null>(null);
  const [result, setResult] = useState<{ materialId: number; jobId: string } | null>(null);
  /* 上一次导入失败的材料 id：从失败面板「返回修改重试」时记下，再次提交前先删掉这条
     失败行（失败材料没有句段 / 进度，删除无损失）——否则每重试一次卷里就多一条废行 */
  const failedIdRef = useRef<number | null>(null);
  /* 本页刚快速立的卷 id：卷列表重取落地前它还不在缓存里，判「链接指定的卷不存在」时要排除 */
  const freshCollectionIdRef = useRef<number | null>(null);
  /* 非提交失败的提示性错误（如清理上一条失败记录失败），与提交错误共用同一条失败条 */
  const [noticeError, setNoticeError] = useState<string | null>(null);

  /* 工作流程指引弹窗：首次进页自动展示（localStorage 记忆已读），页头帮助键可重看 */
  const [guideOpen, setGuideOpen] = useState(false);
  useEffect(() => {
    try {
      if (!localStorage.getItem(GUIDE_SEEN_KEY)) setGuideOpen(true);
    } catch {
      /* 无 localStorage（隐私模式等）：不记忆，每次进页都展示 */
      setGuideOpen(true);
    }
  }, []);
  /** 关闭指引弹窗并记忆已读（此后不再自动弹出，仅页头手动重看） */
  const closeGuide = () => {
    setGuideOpen(false);
    try {
      localStorage.setItem(GUIDE_SEEN_KEY, '1');
    } catch {
      /* 记忆失败不影响关闭 */
    }
  };
  /** 从指引弹窗跳到指定导入路径页签（顺带关闭并记忆已读） */
  const goGuide = (k: ImportKind) => {
    switchKind(k);
    closeGuide();
  };

  /* 材料集列表 */
  const collections = useQuery({
    queryKey: ['collections'],
    queryFn: () => api<{ collections: Collection[] }>('/api/collections'),
  });

  /* 深链 ?collectionId= 指向的卷不存在（已删 / 链接写错）：下拉回落到占位项、外观与「未选」
     无异而 state 仍是那个 id，不拦的话提交钮可点、必撞一次 404。卷列表数据到位后才判定
     （有缓存数据即可判，不要求无失败——后台重取偶发失败时旧数据仍可信） */
  const collectionMissing =
    collectionId > 0 &&
    collections.data !== undefined &&
    collectionId !== freshCollectionIdRef.current &&
    !(collections.data?.collections ?? []).some((c) => c.id === collectionId);

  /** 再次提交前清掉上一条失败材料（删除失败不阻断重新导入，只留一条提示） */
  const discardFailed = async () => {
    const id = failedIdRef.current;
    if (id === null) return;
    try {
      await api(`/api/materials/${id}`, { method: 'DELETE' });
    } catch (err: unknown) {
      // 软删接口对不存在的行也返回成功（无 404 语义），走到这里的只剩网络/服务故障——
      // 保住 id，下次提交继续重试清理（先清再删会让废行永久滞留）
      setNoticeError(`上一条失败记录清理失败：${errMsg(err)}`);
      return;
    }
    failedIdRef.current = null;
  };

  /* 翻译档案列表（译文区下拉单源；与设置页共用 ['providers'] 缓存键） */
  const providers = useQuery({
    queryKey: ['providers'],
    queryFn: () => api<{ providers: ProviderDTO[] }>('/api/providers'),
  });
  /* translate 能力档案（引擎翻译仅收云端 OpenAI 兼容档案；模型粒度=档案粒度） */
  const translateProfiles = useMemo(
    () => (providers.data?.providers ?? []).filter((p) => p.capability === 'translate'),
    [providers.data]
  );

  /* 任务进度（提交后轮询；完成跳转播放页） */
  const job = useQuery({
    queryKey: ['job', result?.jobId],
    queryFn: () => api<{ job: JobDTO }>(`/api/jobs/${result!.jobId}`),
    enabled: !!result,
    refetchInterval: (q) => {
      const st = q.state.data?.job.status;
      return st === 'succeeded' || st === 'failed' ? false : 1500;
    },
  });

  /* 提交成功后刷新列表 + 成功时跳转 */
  const onSubmitSuccess = (r: { materialId: number; jobId: string }) => {
    setResult(r);
    void qc.invalidateQueries({ queryKey: ['collections'] });
  };

  /* 提交后自动跳转到播放页（任务完成时）——effect 而非渲染期副作用：
   * 渲染期 router.push 在任何一次重渲染（轮询刷新/StrictMode 双渲染）都会
   * 重复执行，可能重复导航/路由闪烁 */
  useEffect(() => {
    if (result && job.data?.job.status === 'succeeded') {
      router.push(`/material/${result.materialId}`);
    }
  }, [result, job.data?.job.status, router]);

  /* 三种提交 */
  const upload = useMutation({
    mutationFn: async () => {
      await discardFailed();
      const fd = new FormData();
      fd.set('file', file!);
      if (subtitleFile) fd.set('subtitle', subtitleFile);
      fd.set('collectionId', String(collectionId));
      // 译文开关（'0'=关闭；档案 id 仅在选中具体档案时携带，缺省跟随默认）
      fd.set('translateEnabled', translateOn ? '1' : '0');
      if (translateProfileId !== null) fd.set('translateProfileId', String(translateProfileId));
      return fetch('/api/import/upload', { method: 'POST', body: fd }).then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error ?? '上传失败');
        return data as { materialId: number; jobId: string };
      });
    },
    onSuccess: onSubmitSuccess,
  });
  const link = useMutation({
    mutationFn: async () => {
      await discardFailed();
      return api<{ materialId: number; jobId: string }>('/api/import/link', {
        method: 'POST',
        body: JSON.stringify({
          url: linkUrl.trim(), // 与服务端 url.trim() 校验同口径：首尾空白不算非法链接
          collectionId,
          wantVideo,
          translateEnabled: translateOn,
          translateProfileId: translateProfileId ?? undefined,
        }),
      });
    },
    onSuccess: onSubmitSuccess,
  });
  const textImport = useMutation({
    mutationFn: async () => {
      await discardFailed();
      return api<{ materialId: number; jobId: string }>('/api/import/text', {
        method: 'POST',
        body: JSON.stringify({
          text,
          collectionId,
          translateEnabled: translateOn,
          translateProfileId: translateProfileId ?? undefined,
        }),
      });
    },
    onSuccess: onSubmitSuccess,
  });

  /* 失败面板「删除这条失败记录」：立刻删掉这条废行并回到表单（删除失败就地提示，留在面板） */
  const discardResult = useMutation({
    mutationFn: () => api(`/api/materials/${result!.materialId}`, { method: 'DELETE' }),
    onSuccess: () => {
      setResult(null);
      void qc.invalidateQueries({ queryKey: ['collections'] });
    },
  });

  /* 快速建卷 */
  const createCollection = useMutation({
    mutationFn: () => api<{ id: number }>('/api/collections', { method: 'POST', body: JSON.stringify({ name: newCollection }) }),
    onSuccess: (r) => {
      freshCollectionIdRef.current = r.id;
      setCollectionId(r.id);
      setNewCollection('');
      void collections.refetch();
    },
  });

  /* 快速立的卷一经列表确认在册就摘掉豁免：此后它被删除（如另一页签里）时
     collectionMissing 照常拦下，而不是放行整包上传后才撞 404 */
  useEffect(() => {
    const fresh = freshCollectionIdRef.current;
    if (fresh !== null && (collections.data?.collections ?? []).some((c) => c.id === fresh)) {
      freshCollectionIdRef.current = null;
    }
  }, [collections.data]);

  const pending = upload.isPending || link.isPending || textImport.isPending;

  /** 清提交残留错误（三路 + 建卷；不动在途提交——reset 会让 isPending 翻假解除禁用、
      不动提示性错误）：页签切换与同页签新提示共用 */
  const resetSubmitErrors = () => {
    if (pending || createCollection.isPending) return;
    upload.reset();
    link.reset();
    textImport.reset();
    createCollection.reset();
  };

  /** 切换导入路径页签：清掉上一路径残留的提交错误与提示——mutation.error 会一直挂到
      下一次 mutate 前，跨页签不清会把本页签的新提示（如字幕超限）顶成旧错误。
      在途提交时不 reset：reset 只清 observer 态不取消请求，isPending 立刻翻假会解除
      提交钮禁用，造成同一素材重复导入（判据复用上方 pending 单源） */
  const switchKind = (k: ImportKind) => {
    setKind(k);
    if (pending || createCollection.isPending) return;
    resetSubmitErrors();
    setNoticeError(null);
  };

  const submitError = upload.error ?? link.error ?? textImport.error ?? createCollection.error;
  /* 失败条文案（提交错误优先，空 message 兜「未知错误」防零反馈；无提交错误才轮到提示性错误） */
  const bannerError = submitError ? errMsg(submitError) : noticeError;

  /* 三路提交与表单校验按 kind 单源取用（不写嵌套三元，映射在 hook 期之外就地构造） */
  const submitMutation = { file: upload, link: link, text: textImport }[kind];
  const fieldReady: Record<ImportKind, () => boolean> = {
    file: () => !!file,
    link: () => /^https?:\/\//.test(linkUrl.trim()),
    text: () => text.trim().length > 10,
  };

  /* 卷列表在途时深链 id 无从校验：先按不可提交处理，免得抢在列表前发出必 404 的请求。
     装载失败（且缓存里也没有数据）同样不可提交，由下方失败条说明原因并给重试入口；
     缓存数据仍在时不拦——后台重取偶发失败不该灰掉提交钮 */
  const collectionUnverified = collectionId > 0 && (collections.isPending || isLoadFailure(collections));

  const canSubmit = collectionId > 0 && !collectionMissing && !collectionUnverified && !pending && fieldReady[kind]();

  /* 任务进度百分比（展示派生：0~1 → 0~100 整数，供进度条 tone 与宽度共用） */
  const jobPct = Math.round((job.data?.job.progress ?? 0) * 100);

  return (
    /* 页面容器：与首页/藏经阁同款 bg-surface 冷灰页底；移动 px-5，桌面 px-10 */
    <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
      {/* 向导窄列：max-w-2xl 居中（指引弹窗 fixed 定位不受嵌套影响） */}
      <div className="mx-auto w-full max-w-2xl">
        {/* 页头：小签 + 衬线大标（藏经阁页面级抬头形态）+ 工作流程指引重看入口 */}
        <header className="mb-6 flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            {/* 卷首小签：分类语「导入 · 三路入卷」 */}
            <span className="self-start rounded-xl bg-surface-container-high px-2 py-0.5 text-label-sm uppercase tracking-widest text-on-surface-variant">
              导入 · 三路入卷
            </span>
            {/* 衬线大标：移动 28px / 桌面 36px（max-w-2xl 窄列内不用 48px 门面档） */}
            <h2 className="font-serif text-headline-md font-normal tracking-tight text-on-surface md:text-headline-lg">
              纳新入卷
            </h2>
            <p className="text-body-sm text-on-surface-variant">导入后自动生成字幕与译文，即可开始精读</p>
          </div>
          {/* 帮助键：随时重看工作流程指引（次按钮词汇的方形图标钮） */}
          <button
            onClick={() => setGuideOpen(true)}
            aria-label="工作流程指引"
            className="flex size-9 shrink-0 items-center justify-center rounded-sm bg-surface-container text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
          >
            <span className="material-symbols-outlined text-[18px]">help</span>
          </button>
        </header>

        {/* 路径 tab（页签元数据 TAB_META 单源，与指引弹窗场景卡共用；顺序按 TAB_ORDER；
            形态同首页筛选药丸：压印槽 + 活动态白底染深朱） */}
        <nav className="mb-5 flex rounded-[8px] bg-surface-container-low p-1 text-label-md text-on-surface-variant">
          {TAB_ORDER.map((key) => (
            <button
              key={key}
              onClick={() => switchKind(key)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-sm px-2 py-2 transition-colors ${
                kind === key
                  ? 'bg-surface-container-lowest font-semibold text-shell-seal shadow-sm'
                  : 'hover:text-on-surface'
              }`}
            >
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]">{TAB_META[key].icon}</span>
              {TAB_META[key].label}
            </button>
          ))}
        </nav>

        {/* 目标材料集选择（三路共用） */}
        <section className="mb-5 rounded-[8px] bg-surface-container-lowest p-4 shadow-sm md:p-5">
          <label className="mb-2 block text-title-sm text-on-surface">归属材料集</label>
          <div className="flex gap-2">
            <select
              value={collectionId || ''}
              onChange={(e) => setCollectionId(Number(e.target.value))}
              className={`flex-1 cursor-pointer px-3 py-2.5 text-body-sm ${INPUT_CLS}`}
            >
              <option value="">选择材料集…</option>
              {(collections.data?.collections ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          {/* 卷列表真装载失败：说明原因 + 重试（失败且无缓存 ≠ 没有卷；有缓存时后台重取
              偶发失败不报错——下拉照常可选、提交钮照常可点，判据与 collectionUnverified 同源） */}
          {isLoadFailure(collections) && (
            <p role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-body-sm text-destructive">
              材料集列表装载失败：{errMsg(collections.error)}
              {/* 重试 */}
              <button type="button" className={SECONDARY_BTN_SM} onClick={() => void collections.refetch()}>
                重试
              </button>
            </p>
          )}
          {/* 所选卷已不在册（深链失效 / 已在别处删除）：就地失败条（提交钮同时禁用） */}
          {collectionMissing && (
            <p role="alert" className="mt-2 text-body-sm text-destructive">
              所选材料集已不存在，请重新选择
            </p>
          )}
          {/* 快速建卷 */}
          <div className="mt-2 flex gap-2">
            <input
              value={newCollection}
              onChange={(e) => setNewCollection(e.target.value)}
              placeholder="或输入新卷名快速立卷"
              maxLength={COLLECTION_NAME_MAX}
              className={`flex-1 px-3 py-2 text-body-sm ${INPUT_CLS}`}
            />
            <button
              onClick={() => newCollection.trim() && createCollection.mutate()}
              disabled={!newCollection.trim() || createCollection.isPending}
              className="shrink-0 rounded-sm bg-surface-container px-3 py-2 text-label-md text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40"
            >
              立卷
            </button>
          </div>
        </section>

        {/* 译文开关（三页签共用）：导入时自动生成中文译文，可临时改选翻译档案 */}
        <section className="mb-5 rounded-[8px] bg-surface-container-lowest p-4 shadow-sm md:p-5">
          <label className="mb-2 block text-title-sm text-on-surface">译文</label>
          {/* 开关行：勾选=导入时自动翻译（缺省行为）；关闭后可随时在工坊补译 */}
          <label className="flex items-center gap-2 text-body-sm text-on-surface">
            <input
              type="checkbox"
              checked={translateOn}
              onChange={(e) => setTranslateOn(e.target.checked)}
              className="size-4 accent-shell-seal"
            />
            导入时自动生成中文译文（关闭后可随时在工坊补译）
          </label>
          {/* 翻译档案下拉：仅开关开启时展示；已配置走选择，未配置给提示（导入不报错，管线按未配置档案跳过） */}
          {translateOn && (
            <div className="mt-2">
              {translateProfiles.length > 0 ? (
                <select
                  value={translateProfileId ?? ''}
                  onChange={(e) => setTranslateProfileId(e.target.value ? Number(e.target.value) : null)}
                  aria-label="翻译档案"
                  className={`w-full cursor-pointer px-3 py-2.5 text-body-sm ${INPUT_CLS}`}
                >
                  {/* 首项「跟随默认」：不传档案 id，服务端按 isDefault → 第一个档案解析 */}
                  <option value="">跟随默认档案</option>
                  {translateProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.model ? `（${p.model}）` : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-body-sm text-on-surface-variant">
                  未配置翻译档案（设置页可添加云端翻译端点）
                </p>
              )}
            </div>
          )}
        </section>

        {/* 各路径输入区：三区常驻 DOM 仅显隐切换（hidden）——条件卸载会把原生
            file input 的已选显示清空，切页签回来像被重置（受控输入无此问题） */}
        <section className={`${kind === 'file' ? '' : 'hidden'} mb-5 rounded-[8px] bg-surface-container-lowest p-4 shadow-sm md:p-5`}>
          <label className="mb-2 block text-title-sm text-on-surface">音视频文件</label>
          {/* 原生 file input：虚线框标记投放区，file: 伪元素按钮做成压印胶囊 */}
          <input
            type="file"
            accept="audio/*,video/*"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="w-full cursor-pointer rounded-sm border border-dashed border-outline-variant/60 bg-surface-container-low px-3 py-2 text-body-sm text-on-surface outline-none focus:ring-1 focus:ring-shell-seal file:mr-3 file:cursor-pointer file:rounded-sm file:border-0 file:bg-surface-container-highest file:px-2.5 file:py-1 file:text-label-md file:text-on-surface"
          />
          {file && (
            <p className="mt-2 text-body-sm text-on-surface-variant">
              {file.name} · {(file.size / 1024 / 1024).toFixed(1)} MB
            </p>
          )}
          <label className="mb-2 mt-4 block text-title-sm text-on-surface">
            字幕文件（可选）
          </label>
          <input
            type="file"
            accept=".srt,.vtt"
            onChange={(e) => {
              /* 选文件时就按服务端同一上限拦一次：否则要等整份媒体传完才收到 413 */
              const f = e.target.files?.[0] ?? null;
              if (f && f.size > SUBTITLE_MAX_BYTES) {
                e.target.value = '';
                setSubtitleFile(null);
                // 先清同页签残留的提交错误（含建卷）：bannerError 优先取提交错误，不清的话
                // 这条超限提示会被旧提交错误顶住、永远不可见（在途守卫在助手内）
                resetSubmitErrors();
                setNoticeError(SUBTITLE_MAX_ERROR);
                return;
              }
              setSubtitleFile(f);
              // 换成合法字幕后清掉上一次的超限提示（否则一直挂到离开页面）；只清这一句——
              // noticeError 还承接「上一条失败记录清理失败」等无关提示
              setNoticeError((prev) => (prev === SUBTITLE_MAX_ERROR ? null : prev));
            }}
            className="w-full cursor-pointer rounded-sm border border-dashed border-outline-variant/60 bg-surface-container-low px-3 py-2 text-body-sm text-on-surface outline-none focus:ring-1 focus:ring-shell-seal file:mr-3 file:cursor-pointer file:rounded-sm file:border-0 file:bg-surface-container-highest file:px-2.5 file:py-1 file:text-label-md file:text-on-surface"
          />
        </section>

        <section className={`${kind === 'link' ? '' : 'hidden'} mb-5 rounded-[8px] bg-surface-container-lowest p-4 shadow-sm md:p-5`}>
          <label className="mb-2 block text-title-sm text-on-surface">链接（YouTube / Bilibili / TED / RSS）</label>
          <input
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="https://…"
            className={`w-full px-3 py-2 text-body-sm ${INPUT_CLS}`}
          />
          <label className="mt-3 flex items-center gap-2 text-body-sm text-on-surface">
            <input type="checkbox" checked={wantVideo} onChange={(e) => setWantVideo(e.target.checked)} className="size-4 accent-shell-seal" />
            下载视频（取消则仅下载音频，更快）
          </label>
          <p className="mt-2 text-body-sm text-on-surface-variant">
            若站点提供英文字幕将直接采用（免转写）；否则本地 whisper 转写。
          </p>
        </section>

        <section className={`${kind === 'text' ? '' : 'hidden'} mb-5 rounded-[8px] bg-surface-container-lowest p-4 shadow-sm md:p-5`}>
          <label className="mb-2 block text-title-sm text-on-surface">英文文本（自动分句并合成英音音频）</label>
          {/* 衬线体：粘贴内容即文学文本 */}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="粘贴文章、演讲稿或任何英文文本…"
            className={`min-h-40 w-full p-3 font-serif leading-relaxed text-base ${INPUT_CLS}`}
          />
          <p className="mt-1 text-right text-label-sm text-outline">{text.trim().length} 字符</p>
        </section>

        {/* 错误提示 */}
        {/* 操作失败条（提交 / 立卷 / 清理失败记录） */}
        {bannerError && (
          <p role="alert" className="mb-4 rounded-sm border border-destructive/40 bg-destructive/5 p-3 text-body-sm text-destructive">
            {bannerError}
          </p>
        )}

        {/* 提交按钮 / 进度面板 */}
        {!result ? (
          <button
            onClick={() => {
              /* 新一次提交开始即清提示：上一轮残留的提示不该遮住本轮真实错误 */
              setNoticeError(null);
              submitMutation.mutate();
            }}
            disabled={!canSubmit}
            className="w-full rounded-sm bg-shell-seal py-3 text-title-sm text-on-shell-seal shadow-sm transition-colors hover:bg-primary disabled:opacity-40"
          >
            {pending ? '提交中…' : '开始导入'}
          </button>
        ) : (
          /* 提交后：任务进度（页面停留提示 + 完成自动跳转） */
          <div className="rounded-[8px] bg-surface-container-lowest p-5 shadow-sm">
            <p className="text-body-sm text-on-surface">
              {job.data?.job.status === 'failed'
                ? '导入失败'
                : job.data?.job.status === 'succeeded'
                  ? '完成，正在进入精读页…'
                  : (job.data?.job.message ?? '任务排队中…')}
            </p>
            {/* 进度条：container-highest 槽 + 按百分比换 tone（低段竹青 / 高段深朱） */}
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-container-highest">
              <div
                className={`h-full rounded-full transition-all duration-500 ${jobPct > 0 ? progressTone(jobPct) : ''}`}
                style={{ width: `${Math.max(3, jobPct)}%` }}
              />
            </div>
            {job.data?.job.status === 'failed' && (
              <>
                <p className="mt-2 break-all text-body-sm text-destructive">{job.data?.job.error}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {/* 返回表单修改后重试：记下这条失败材料，再次提交时先把它删掉（顺手清掉
                      上一次的删除失败提示——它属于上一轮动作，不该跟到新失败面板） */}
                  <button
                    onClick={() => {
                      discardResult.reset();
                      failedIdRef.current = result.materialId;
                      setResult(null);
                      void qc.invalidateQueries({ queryKey: ['collections'] });
                    }}
                    className="rounded-sm bg-surface-container px-4 py-2 text-label-md text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40"
                    disabled={discardResult.isPending}
                  >
                    返回修改重试
                  </button>
                  {/* 不打算重试：直接删掉这条失败记录（危险描边） */}
                  <button
                    onClick={() => discardResult.mutate()}
                    disabled={discardResult.isPending}
                    className="flex items-center gap-1.5 rounded-sm border border-destructive/40 px-4 py-2 text-label-md text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-40"
                  >
                    {discardResult.isPending ? '删除中…' : '删除这条失败记录'}
                  </button>
                </div>
                {/* 删除失败记录失败：就地提示，留在面板 */}
                {discardResult.isError && (
                  <p role="alert" className="mt-2 text-body-sm text-destructive">
                    删除失败记录失败：{errMsg(discardResult.error)}
                  </p>
                )}
              </>
            )}
          </div>
        )}

        {/* 工作流程指引弹窗（首次进页自动展示；Esc / 点遮罩 / 关闭键均等效关闭） */}
        {guideOpen && <FlowGuide onClose={closeGuide} onGo={goGuide} />}
      </div>
    </div>
  );
}

/**
 * 步骤节点着色：首节点（手头素材）弱朱虚线框（outline-variant）/
 * 中间节点（动作步骤）压印灰底（container-highest）/
 * 末节点（导入结果）深朱印泥实底（shell-seal）（拍平为早返回分支，不用嵌套三元）
 * @param i    节点下标
 * @param last 末节点下标（steps.length - 1）
 */
function stepNodeClass(i: number, last: number): string {
  if (i === 0) return 'border border-dashed border-outline-variant text-on-surface-variant';
  if (i === last) return 'bg-shell-seal text-on-shell-seal';
  return 'bg-surface-container-highest text-on-surface';
}

/**
 * 流程步骤条：三段着色节点（见 stepNodeClass），节点间箭头衔接，窄屏自动换行
 * @param steps 步骤名数组（≥2 项：首=素材，末=结果）
 */
function FlowChain({ steps }: { steps: string[] }) {
  return (
    /* 步骤链容器：flex 换行适配窄屏 */
    <div className="flex flex-wrap items-center gap-1">
      {steps.map((step, i) => (
        /* 单步骤节点与其后箭头打包（末节点不带箭头） */
        <span key={step} className="flex items-center gap-1">
          {/* 步骤节点：按首（素材）/ 中（动作）/ 末（结果）三段着色 */}
          <span className={`rounded-sm px-2 py-1 text-label-md ${stepNodeClass(i, steps.length - 1)}`}>{step}</span>
          {/* 衔接箭头（末节点后不渲染） */}
          {i < steps.length - 1 && (
            <span className="material-symbols-outlined text-[14px] text-outline" aria-hidden="true">
              arrow_forward
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

/**
 * 在线服务推荐行（语音生成/语音转写两组共用：组名 + 站点链接胶囊，外链带标识图标）
 * @param label     组名（如「语音生成」）
 * @param sites     站点清单：[站点名, 链接]
 * @param className 组容器外距（首组离小节标题 mt-2，后续组间 mt-1.5，由使用处给定）
 */
function SiteLinkList({
  label,
  sites,
  className,
}: {
  label: string;
  sites: ReadonlyArray<readonly [string, string]>;
  className: string;
}) {
  return (
    /* 组容器：组名 + 胶囊换行排布 */
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      {/* 组名 */}
      <span className="text-label-sm text-on-surface-variant">{label}</span>
      {/* 站点链接胶囊（新窗口打开，带外链图标；首页徽记 chip 同款词汇） */}
      {sites.map(([name, url]) => (
        <a
          key={url}
          href={url}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-1 rounded-sm bg-surface-container px-2.5 py-1 text-label-md text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
        >
          {name}
          <span className="material-symbols-outlined text-[14px] text-outline" aria-hidden="true">
            open_in_new
          </span>
        </a>
      ))}
    </div>
  );
}

/**
 * 工作流程指引弹窗：三场景流程图 + 在线 TTS/STT 服务推荐
 *
 * 展示「素材 → 动作 → 导入结果」的全链路，帮用户按手头素材对号入座；
 * 场景卡「去××」按钮关闭弹窗并切到对应导入路径页签。
 * 无障碍：打开即把焦点移入弹窗卡（tabIndex=-1 容器），关闭时还原到触发元素；
 * 弹窗期间锁定背景滚动（role=dialog 不止于视觉模态）。
 * @param onClose 关闭回调（记忆已读由调用方处理）
 * @param onGo 关闭并跳转到指定导入路径 tab
 */
function FlowGuide({ onClose, onGo }: { onClose: () => void; onGo: (kind: ImportKind) => void }) {
  /* 弹窗卡引用（打开时聚焦、承担 tabIndex=-1 焦点容器角色） */
  const cardRef = useRef<HTMLDivElement>(null);
  /* 键盘圈定：Esc 关闭（与点遮罩、关闭键等效）；Tab/Shift+Tab 在弹窗卡内的
     可聚焦元素间循环，焦点不出遮罩——aria-modal 的键盘语义真正落地 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      // 弹窗卡内可聚焦元素（首尾两个做循环锚点；FOCUSABLE_SELECTOR 与
      // ConfirmDialog/MobileSearch 两处陷阱共用单源）
      const focusable = cardRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (active === cardRef.current || !cardRef.current?.contains(active)) {
        // 焦点在卡容器本身（tabIndex=-1 的落焦点位）或卡外：按方向拉回
        // 末/首元素，否则 Tab/Shift+Tab 会走默认行为逃出 aria-modal
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault(); // 正向到尾 → 回首
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault(); // 逆向到首 → 回尾
        last.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  /* 焦点管理 + 背景滚动锁定：挂载即聚焦弹窗卡，卸载还原触发元素焦点；
     滚动锁同时压 html 与 body（iOS Safari PWA 只锁 body 不可靠），并按
     滚动条宽度补 padding 防桌面端去滚动条引发的布局跳动 */
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cardRef.current?.focus();
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    const prevPadRight = body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - html.clientWidth;
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    if (scrollbarWidth > 0) body.style.paddingRight = `${scrollbarWidth}px`;
    return () => {
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
      body.style.paddingRight = prevPadRight;
      opener?.focus();
    };
  }, []);

  return (
    /* 遮罩层：浓墨半透（scrim token），点空白处关闭 */
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4" onClick={onClose}>
      {/* 弹窗卡片：白纸卡（container-lowest + shadow-lg，ConfirmDialog 同款）；内容超屏时
          卡片内滚动（移动端友好）；tabIndex=-1 使卡片可编程聚焦（焦点圈定的落点） */}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label="导入工作流程指引"
        tabIndex={-1}
        className="max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-[8px] bg-surface-container-lowest p-5 shadow-lg outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 弹窗头：标题 + 一句话导语 + 关闭键 */}
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-serif text-headline-sm text-on-surface">导入工作流程</h3>
            <p className="mt-1 text-body-sm leading-relaxed text-on-surface-variant">
              精听材料的完整形态是「音/视频 + 带时间戳的字幕」。按手头素材对号入座：
            </p>
          </div>
          {/* 关闭键 */}
          <button
            onClick={onClose}
            aria-label="关闭指引"
            className="flex size-8 shrink-0 items-center justify-center rounded-sm text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        {/* 三场景卡：流程链 + 提示 + 页签跳转 */}
        <div className="mt-4 flex flex-col gap-3">
          {GUIDE_SCENARIOS.map((s) => (
            <section key={s.title} className="rounded-[8px] bg-surface-container-low p-3">
              {/* 场景标题行：图标 + 序号 + 名称（序号随场景数据走） */}
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[18px] text-shell-seal">{s.icon}</span>
                <h4 className="text-title-sm text-on-surface">
                  场景{s.num} · {s.title}
                </h4>
              </div>
              {/* 流程步骤链 */}
              <div className="mt-2.5">
                <FlowChain steps={s.steps} />
              </div>
              {/* 做法提示 + 对应页签一键跳转（页签名从 TAB_META 单源取） */}
              <div className="mt-2 flex items-end justify-between gap-2">
                <p className="text-body-sm leading-relaxed text-on-surface-variant">{s.hint}</p>
                <button
                  onClick={() => onGo(s.tab)}
                  className={`${OUTLINE_SEAL_BTN_SM} shrink-0`}
                >
                  去「{TAB_META[s.tab].label}」
                </button>
              </div>
            </section>
          ))}
        </div>

        {/* 在线服务推荐小节（两组站点行共用 SiteLinkList） */}
        <div className="mt-4 border-t border-surface-container-high pt-3">
          {/* 小节标题 */}
          <h4 className="flex items-center gap-1.5 text-title-sm text-on-surface">
            <span className="material-symbols-outlined text-[18px] text-outline">public</span>
            在线服务推荐
          </h4>
          {/* 语音生成（TTS）组（首组离小节标题稍远） */}
          <SiteLinkList label="语音生成" sites={TTS_SITES} className="mt-2" />
          {/* 语音转写（STT）组 */}
          <SiteLinkList label="语音转写" sites={STT_SITES} className="mt-1.5" />
          {/* 兼容格式与站内能力提示 */}
          <p className="mt-2 text-body-sm leading-relaxed text-on-surface-variant">
            转写请导出 SRT / VTT 字幕，与本站导入直接兼容；本站亦内置本地合成与转写，设置页可配云端档案。
          </p>
        </div>

        {/* 底部确认按钮（与主向导提交按钮同词汇） */}
        <button
          onClick={onClose}
          className="mt-4 w-full rounded-sm bg-shell-seal py-2.5 text-title-sm text-on-shell-seal shadow-sm transition-colors hover:bg-primary"
        >
          知道了，开始导入
        </button>
      </div>
    </div>
  );
}
