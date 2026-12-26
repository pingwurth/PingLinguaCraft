'use client';

/**
 * 设置页 —— AI 服务配置（M1 核心：provider 档案管理 + 引擎状态）
 *
 * - 学习资产入口：句藏（/favorites 收藏句列表；底部导航固定 5-tab，从本页进入）
 * - 引擎状态卡：健康、本地引擎可用性、GPU、kokoro 模型落盘状态与下载入口
 * - 六能力档案管理：新增、设默认、编辑、删除、连通性测试
 *   （STT/TTS/对齐/翻译可选本地或云端；LLM 不分本地/云端，按 API 格式区分
 *   OpenAI Compatible/Responses/Anthropic/Gemini；口语评测配腾讯云凭据）
 * - 模型字段为可输入下拉（combobox）：本地按能力给预设（TTS=引擎音色清单，
 *   STT=whisper 规格，对齐=引擎后端 whisperx / MFA），云端可「获取模型」
 *   拉端点 /models 填充选项
 * - TTS 本地档案双引擎：edge-tts（联网微软）/ kokoro（本地离线，
 *   模型与音色存 ~/.pinglc/models/kokoro/，下载先查本地缺啥补啥）
 */

import Link from 'next/link';
import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ENGINE_STATUS_META, engineStatusOf } from '@/lib/engine-status';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { api, type EngineInfo, type ProviderDTO } from '@/lib/api';
import { errMsg } from '@/lib/format';
import { ApiError, type EngineCapabilities, type JobDTO, type TtsVoiceOptions } from '@pinglc/core';
import { parseParamsJson, ttsEngineOf } from '@/lib/providers';
import { resetTtsVersion } from '@/lib/ttsUrl';
import { isJobActive } from '@/lib/jobs/types';
import { INPUT_CLS, PRIMARY_BTN_SM, SECONDARY_BTN_SM } from '@/lib/ui-classes';

/** 设置页表单输入件类串（select / input / 可输入下拉共用）：冷灰压印输入面；
 *  打字面 text-base 防 iOS Safari 聚焦缩放，桌面回 body-sm；禁用态降不透明度 */
const FORM_INPUT_CLS = `${INPUT_CLS} px-2.5 py-1.5 text-base md:text-body-sm disabled:opacity-60`;

/** 模型字段名后的括注（按能力/类型；早返回不嵌套三元） */
function modelHint(d: { capability: string; kind: 'cloud' | 'local' }): string {
  if (d.capability === 'stt') return '（可下拉选规格）';
  if (d.capability === 'align' && d.kind === 'local') return '（可选对齐引擎）';
  return '';
}

/** 模型输入框占位示例（本地对齐 / 其余本地 / 云端；早返回不嵌套三元） */
function modelPlaceholder(d: { capability: string; kind: 'cloud' | 'local' }): string {
  if (d.kind !== 'local') return 'glm-5.3-flash / deepseek-chat / gpt-5…';
  return d.capability === 'align' ? 'whisperx（默认，可下拉换 MFA）' : '留空用引擎默认';
}

/** 保存钮文案（早返回不嵌套三元）：保存中 / 编辑态=保存修改 / 新增=保存档案
 * @param pending  新增或编辑请求进行中
 * @param editing  是否编辑态（档案带 id）
 */
function saveLabel(pending: boolean, editing: boolean): string {
  if (pending) return '保存中…';
  return editing ? '保存修改' : '保存档案';
}

/** 能力未配置时的提示文案（按能力；早返回不嵌套三元） */
function unconfiguredHint(cap: string): string {
  if (cap === 'stt' || cap === 'tts') return '未配置 —— 引擎内置本地默认将生效';
  if (cap === 'translate') return '未配置 —— 字幕将不带中文译文（可后补）';
  if (cap === 'llm') return '未配置 —— AI 解析/笔记不可用（推荐先配 GLM/DeepSeek）';
  if (cap === 'speech_eval') return '未配置 —— 跟读口语评分不可用';
  return '未配置 —— 词级时间戳已由 STT 提供；音素对齐供跟读精细评分';
}

/** LLM 的 API 格式（取代 local/cloud 区分；引擎 llm_formats.py 按此分发）。
 *  short=机器可读短名（档案行副文案用）——不从 label 切括号取，改文案措辞
 *  不会静默破坏副文案的数据侧 */
const API_FORMATS: Array<{ value: string; label: string; short: string }> = [
  { value: 'openai-compatible', label: 'OpenAI Compatible（GLM/DeepSeek/vLLM/LM Studio…）', short: 'OpenAI Compatible' },
  { value: 'openai-responses', label: 'OpenAI Responses', short: 'Responses' },
  { value: 'anthropic', label: 'Anthropic（Claude）', short: 'Anthropic' },
  { value: 'gemini', label: 'Google（Gemini）', short: 'Gemini' },
];

/** 口语评测服务商（评测凭据：provider/url/appId/secretId/secretKey） */
const SPEECH_EVAL_PROVIDERS: Array<{ value: string; label: string }> = [
  { value: 'tencent', label: '腾讯云智聆口语评测（SOE）' },
];

/** 本地 STT/对齐（faster-whisper 规格）的模型预设（带选型提示；其它规格仍可手输） */
const WHISPER_SPECS: Array<{ value: string; label: string }> = [
  { value: 'tiny', label: '最快 · 精度低（验证链路用）' },
  { value: 'base', label: '快 · 精度低' },
  { value: 'large-v3', label: '最准 · 引擎默认（推荐）' },
];

/**
 * 本地对齐引擎下拉选项（值即档案 model 字段，未来 /align handler 按此分发：
 * whisperx=本机 wav2vec2 强制对齐；mfa:<声学模型名>=pinglc-mfa 镜像内烘焙的模型）
 *
 * 未就绪的后端也列出但标注未安装——能力探测 15s 轮询，装好（uv extra /
 * docker build）后标注自动消失；选中未安装后端属于超前配置，调用时引擎会如实报错
 * @param caps 引擎能力探测结果（null/undefined=引擎离线，按未安装标注）
 */
function alignEngineOptions(caps: EngineCapabilities | null | undefined): ComboOption[] {
  return [
    {
      value: 'whisperx',
      label: caps?.align.whisperx ? '本机 wav2vec2 · GPU 快' : '本机 wav2vec2（未安装：uv sync --extra align）',
    },
    {
      value: 'mfa:english_us_arpa',
      label: caps?.align.mfa_docker ? 'MFA Docker · 经典 GMM · 稳' : 'MFA Docker · 经典 GMM（镜像未构建）',
    },
    {
      value: 'mfa:english_mfa',
      label: caps?.align.mfa_docker ? 'MFA Docker · 现代默认 · 更准（跟读评分首选）' : 'MFA Docker · 现代默认（镜像未构建）',
    },
  ];
}

/** 档案表单状态（有 id=编辑已有档案，无 id=新增） */
interface Draft {
  /** 编辑中的档案 id（undefined=新增） */
  id?: number;
  capability: string;
  name: string;
  /** LLM 不分本地/云端，统一走云端形态（本地 vLLM 等= OpenAI Compatible + 本机地址） */
  kind: 'cloud' | 'local';
  endpointUrl: string;
  apiKey: string;
  model: string;
  /** TTS 本地档案的引擎选择（edge 联网 / kokoro 本地离线） */
  engine: 'edge' | 'kokoro';
  /** LLM 的 API 格式（存 paramsJson.apiFormat，引擎按此分发） */
  apiFormat: string;
  /** 口语评测：服务商（paramsJson.provider） */
  provider: string;
  /** 口语评测：appId（paramsJson.appId） */
  appId: string;
  /** 口语评测：secretId（paramsJson.secretId） */
  secretId: string;
  /** 口语评测：苛刻指数 1.0 宽松~4.0 严格（paramsJson.scoreCoeff） */
  scoreCoeff: string;
  /** STT 云端的接口路径（paramsJson.apiPath）：阿里云等原生 API 的专属路径，
   *  如 /api/v1/services/aigc/multimodal-generation/generation；OpenAI 兼容端点无需填写。
   *  （TTS 云端不存 apiPath——WebSocket 地址由端点 host 推导） */
  apiPath: string;
  /** 云端 TTS 音色（paramsJson.voice）：系统音色清单经 /api/engine/tts-voices 的 cloud 字段
   *  下发（基础音色可手输）；空串=不写 voice，用引擎默认音色 */
  cloudVoice: string;
  /** 编辑时原档案是否已配 Key（Key 只进不出，不回填进表单；留空保存=保持原值） */
  hasKey?: boolean;
}

/** 新增档案的空白表单（能力预选 LLM） */
function blankDraft(): Draft {
  return {
    capability: 'llm',
    name: '',
    kind: 'cloud',
    endpointUrl: '',
    apiKey: '',
    model: '',
    engine: 'edge',
    apiFormat: 'openai-compatible',
    provider: 'tencent',
    appId: '',
    secretId: '',
    scoreCoeff: '2',
    apiPath: '',
    cloudVoice: '',
  };
}

/**
 * 能力表单规则表（单一来源）：能力中文名、是否统一云端形态、档案名示例、
 * 附加参数（paramsJson）构造。此前这些按能力散在 draftParams/namePlaceholder/
 * 能力切换 onChange/编辑回填 startEdit 四处分支里，新增能力要改四处、
 * 漏一处即静默错（如漏掉 params 分支会以 undefined 提交、引擎回退默认值，
 * 用户配置的 apiFormat/appId 从不生效）——现在加能力只需在此加一行。
 * 表单 JSX 中结构迥异的字段组（口语评测凭据组、TTS 引擎+音色双下拉）仍
 * 按能力显式渲染，不强行套字段 schema。
 */
const CAP_RULES: Record<
  string,
  {
    /** 能力中文名（能力下拉与列表分组标题） */
    label: string;
    /** 统一云端形态（本地服务= OpenAI 兼容 + 本机地址，如 LM Studio；不提供 local 选项） */
    cloudOnly: boolean;
    /** 档案名输入示例（local 仅非 cloudOnly 能力使用） */
    nameHint: { local: string; cloud: string };
    /** 表单附加参数构造（存 paramsJson；无附加参数的能力省略此字段；
        返回 undefined 表示该形态下无附加参数，如本地 STT） */
    params?: (d: Draft) => Record<string, unknown> | undefined;
  }
> = {
  stt: {
    label: '语音转写 STT',
    cloudOnly: false,
    nameHint: { local: '如 Faster Whisper', cloud: '如 GLM ASR' },
    // 云端档案可带原生 API 的接口路径（阿里云等），OpenAI 兼容端点留空；
    // params 值一律 trim（服务端只 trim 顶层字段，文档复制常带首尾空格）
    params: (d) => (d.kind === 'cloud' ? { apiPath: d.apiPath.trim() } : undefined),
  },
  tts: {
    label: '语音合成 TTS',
    cloudOnly: false,
    nameHint: { local: '如 Kokoro', cloud: '如 阿里云 TTS' },
    // 本地档案带 engine（edge 联网 / kokoro 离线路由）；云端档案带音色（trim 后
    // 为空则不写——引擎按 DEFAULT_TTS_VOICE 兜底，且空值不污染缓存指纹）
    // （apiPath 已废弃——TTS 走 WebSocket 由端点推地址，历史档案残留无害）
    params: (d) => {
      if (d.kind === 'local') return { engine: d.engine };
      const voice = d.cloudVoice.trim();
      return voice ? { voice } : {};
    },
  },
  align: {
    label: '音素对齐',
    cloudOnly: false,
    nameHint: { local: '如 WhisperX', cloud: '如 云端对齐' },
  },
  translate: {
    label: '翻译',
    cloudOnly: true, // 不分本地/云端（统一 OpenAI 兼容端点，本地模型走 LM Studio 等本机地址）
    nameHint: { local: 'Hy-MT2', cloud: 'Hy-MT2' },
  },
  llm: {
    label: '大语言模型',
    cloudOnly: true, // 不分本地/云端，按 API 格式分发（见 API_FORMATS）
    nameHint: { local: '如 GLM-5.3-Flash', cloud: '如 GLM-5.3-Flash' },
    params: (d) => ({ apiFormat: d.apiFormat }),
  },
  speech_eval: {
    label: '口语评测',
    cloudOnly: true, // 无本地口语评测引擎，必配云端凭据
    nameHint: { local: '如 腾讯云口语评测', cloud: '如 腾讯云口语评测' },
    // 凭据：url→endpointUrl、secretKey→apiKey，其余入 params（一律 trim）
    params: (d) => ({
      provider: d.provider,
      appId: d.appId.trim(),
      secretId: d.secretId.trim(),
      scoreCoeff: Number(d.scoreCoeff),
    }),
  },
};

/** 能力中文名映射（能力下拉与分组标题用；来源于 CAP_RULES 单一来源） */
const CAP_LABEL: Record<string, string> = Object.fromEntries(
  Object.entries(CAP_RULES).map(([k, v]) => [k, v.label])
);

/**
 * TTS 音色下拉 placeholder：引擎下发的默认音色名 +「（默认）」。
 * defaults 用可选链取——代理路由原样透传引擎响应，引擎未重启到新版（旧
 * {edge,kokoro} 形态、无 defaults 字段）时只退化为「默认音色」占位，
 * 不崩设置页（版本错配窗口内表单仍可用；下拉选项数组本就 ?? [] 兜底）
 * @param engine 引擎形态（edge/kokoro=本地双引擎，cloud=云端阿里云）
 * @param data   /api/engine/tts-voices 响应（加载中/失败为 undefined）
 */
function ttsVoicePlaceholder(engine: 'edge' | 'kokoro' | 'cloud', data: TtsVoiceOptions | undefined): string {
  const v = data?.defaults?.[engine];
  return v ? `${v}（默认）` : '默认音色';
}

/** kind 归一：cloudOnly 能力一律 cloud（能力切换与遗留 local 行编辑共用此规则） */
function normalizedKind(capability: string, kind: 'cloud' | 'local'): 'cloud' | 'local' {
  return CAP_RULES[capability]?.cloudOnly ? 'cloud' : kind;
}

/** 按能力构造档案附加参数（paramsJson；规则见 CAP_RULES 单一来源） */
function draftParams(d: Draft): Record<string, unknown> | undefined {
  return CAP_RULES[d.capability]?.params?.(d);
}

/** 档案名输入提示（按 CAP_RULES 给出本地/云端示例） */
function namePlaceholder(d: { capability: string; kind: 'cloud' | 'local' }): string {
  const rule = CAP_RULES[d.capability];
  if (!rule) return '如 本地引擎';
  return d.kind === 'local' && !rule.cloudOnly ? rule.nameHint.local : rule.nameHint.cloud;
}

/**
 * 设置页组件：页头 + 句藏入口 + 引擎状态卡 + 六能力档案管理 + 使用说明
 * （档案表单在新增位与被编辑行原位置两处复用；删除档案走共享确认弹窗）
 */
export default function SettingsPage() {
  /* 档案表单状态（null=未展开表单） */
  const [draft, setDraft] = useState<Draft | null>(null);
  /* 待删除确认的档案（null=未弹确认） */
  const [deleting, setDeleting] = useState<ProviderDTO | null>(null);

  /* 引擎状态 */
  const engine = useQuery({
    queryKey: ['engine'],
    queryFn: () => api<EngineInfo>('/api/engine'),
    refetchInterval: 15000,
  });
  /* 引擎状态呈现（状态点 + 文案）：查表一次，两处呈现共用 */
  const engineMeta = ENGINE_STATUS_META[engineStatusOf(engine)];

  /* 档案列表 */
  const providers = useQuery({
    queryKey: ['providers'],
    queryFn: () => api<{ providers: ProviderDTO[] }>('/api/providers'),
  });

  /* 新增档案（params 按能力构造：TTS 本地 engine / LLM apiFormat / 口语评测凭据） */
  const create = useMutation({
    mutationFn: (d: Draft) =>
      api('/api/providers', {
        method: 'POST',
        body: JSON.stringify({
          capability: d.capability,
          name: d.name,
          kind: d.kind,
          endpointUrl: d.endpointUrl || undefined,
          apiKey: d.apiKey || undefined,
          model: d.model || undefined,
          params: draftParams(d),
        }),
      }),
    onSuccess: (_r, d) => {
      // TTS 档案变更影响朗读音频指纹：失效客户端记忆的版本，下次播放取新指纹
      if (d.capability === 'tts') resetTtsVersion();
      setDraft(null);
      void providers.refetch();
    },
  });

  /* 编辑档案（PATCH 局部更新；apiKey 留空=不传=保持原值，其余字段所见即所得。
     kind 一并提交——旧版 UI 存下的 local LLM/翻译档案在编辑流统一修正为 cloud） */
  const update = useMutation({
    mutationFn: (d: Draft) =>
      api(`/api/providers/${d.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: d.name,
          kind: d.kind,
          endpointUrl: d.endpointUrl,
          apiKey: d.apiKey || undefined,
          model: d.model,
          params: draftParams(d),
        }),
      }),
    onSuccess: (_r, d) => {
      if (d.capability === 'tts') resetTtsVersion();
      setDraft(null);
      void providers.refetch();
    },
  });

  /** 点「编辑」：档案回填进表单（API Key 不回显，留空保存即保持原值；云端模型清单随之失效清空）。
      cloudOnly 能力（LLM/翻译/口语评测）的遗留 local 行归一为 cloud（规则在 CAP_RULES） */
  const startEdit = (p: ProviderDTO) => {
    resetAux();
    const params = parseParamsJson(p.paramsJson);
    setDraft({
      id: p.id,
      capability: p.capability,
      name: p.name,
      kind: normalizedKind(p.capability, p.kind),
      endpointUrl: p.endpointUrl ?? '',
      apiKey: '',
      model: p.model ?? '',
      engine: ttsEngineOf(p),
      apiFormat: typeof params.apiFormat === 'string' ? params.apiFormat : 'openai-compatible',
      provider: typeof params.provider === 'string' ? params.provider : 'tencent',
      appId: typeof params.appId === 'string' ? params.appId : '',
      secretId: typeof params.secretId === 'string' ? params.secretId : '',
      scoreCoeff: params.scoreCoeff != null ? String(params.scoreCoeff) : '2',
      apiPath: typeof params.apiPath === 'string' ? params.apiPath : '',
      cloudVoice: typeof params.voice === 'string' ? params.voice : '',
      hasKey: p.hasKey,
    });
  };

  /* 设默认（切默认档案可能改变 TTS 生效音色 → 失效朗读版本记忆） */
  const setDefault = useMutation({
    mutationFn: (id: number) => api(`/api/providers/${id}?action=default`, { method: 'POST' }),
    onSuccess: () => {
      resetTtsVersion();
      void providers.refetch();
    },
  });

  /* 删除（默认 TTS 档案被删同样可能切换生效音色） */
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/providers/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setDeleting(null);
      resetTtsVersion();
      void providers.refetch();
    },
  });

  /* 连通性测试（编辑态 Key 兜底：表单留空按 profileId 由服务端回库取已存 Key） */
  const test = useMutation({
    mutationFn: (d: {
      capability: string;
      endpointUrl: string;
      apiKey: string;
      model: string;
      /** 编辑中的档案 id（Key 留空时服务端回库取） */
      profileId?: number;
      /** 表单附加参数（LLM 的 apiFormat 等，测试与实际调用同格式分发） */
      params?: Record<string, unknown>;
    }) =>
      api<{ ok: boolean; detail: string }>('/api/providers/test', {
        method: 'POST',
        body: JSON.stringify(d),
      }),
  });

  /* 云端模型清单（「获取模型」按档案 API 格式拉端点模型列表；表单 Key 留空时服务端按档案 id 回库取）。
     结果直接读 mutation.data——不再镜像进 useState（两份来源需成对重置，漏一处即旧清单残留） */
  const fetchModels = useMutation({
    mutationFn: (d: Draft) =>
      api<{ models: string[] }>('/api/providers/models', {
        method: 'POST',
        body: JSON.stringify({
          endpointUrl: d.endpointUrl,
          apiKey: d.apiKey || undefined,
          profileId: d.id,
          // 能力随表单提交：服务端回库取 Key 按能力限定（Key 只进不出，防跨能力越权取用）
          capability: d.capability,
          // LLM 档案按 API 格式分发（anthropic/gemini 的鉴权头与字段名不同）
          apiFormat: d.capability === 'llm' ? d.apiFormat : undefined,
        }),
      }),
  });

  /** 重置表单附属结果（测试结论 + 模型清单）：凡切换档案、变更端点/能力/类型/API 格式、
   *  关闭表单的入口都调用——mutation 状态挂在组件上不随 draft 变，不重置就会残留显示 */
  const resetAux = () => {
    test.reset();
    fetchModels.reset();
  };

  const caps = engine.data?.capabilities;

  /* TTS 音色清单与默认音色（引擎透传；本地/云端 TTS 档案表单展开时才拉取；
     清单与默认值均只在引擎持一份，契约类型在 core） */
  const ttsVoices = useQuery({
    queryKey: ['tts-voices'],
    queryFn: () => api<TtsVoiceOptions>('/api/engine/tts-voices'),
    enabled: draft?.capability === 'tts',
  });

  /* 模型字段下拉选项：本地按能力给预设（TTS=音色清单，STT=whisper 规格，
     对齐=引擎后端：whisperx 本机 / mfa:<声学模型> Docker，含可用性标注；
     其余本地能力无预设——翻译/LLM/口语评测本就统一云端形态，不再误给 whisper 型号）；
     云端=「获取模型」结果 */
  const modelOptions: ComboOption[] =
    draft?.kind === 'local'
      ? draft.capability === 'tts'
        ? ((draft.engine === 'kokoro' ? ttsVoices.data?.kokoro : ttsVoices.data?.edge) ?? [])
        : draft.capability === 'align'
          ? alignEngineOptions(caps)
          : draft.capability === 'stt'
            ? WHISPER_SPECS
            : []
      : (fetchModels.data?.models ?? []).map((m) => ({ value: m }));

  /* kokoro 模型下载任务（走通用 jobs 管线：web 任务行 + 引擎队列执行；
     本地优先，在位文件自动跳过；web/引擎重启由 recovery 续传）。
     只记任务 id——进度快照由下方 useQuery 轮询取权威值（此前 onSuccess 手拼
     9 字段 JobDTO 占位，1 秒后就被首次轮询整体覆盖） */
  const [modelJobId, setModelJobId] = useState<string | null>(null);
  /* 进页回查在途任务是否已落地：回查返回前不知道有没有任务在跑，下载键先禁用（防这空档里
     再点出一个重复任务） */
  /** 本页唯一涉及的任务类型（下载回查与 404 兜底同源） */
  const MODEL_DOWNLOAD_JOB_TYPE = 'model_download';
  const [jobLookupDone, setJobLookupDone] = useState(false);
  /* 回查失败原因 / 重试节拍 / 回查在途（tick 变化重跑回查）：失败不静默——下载键保持
     禁用（不放行，防看不见在途任务时点出重复下载），但带原因给出重试入口；重试期间
     保留原因并切「重试中…」，不让下载键回到无声置灰 */
  const [jobLookupError, setJobLookupError] = useState<string | null>(null);
  const [jobLookupChecking, setJobLookupChecking] = useState(false);
  const [jobLookupTick, setJobLookupTick] = useState(0);
  const startDownload = useMutation({
    mutationFn: () => api<{ jobId: string }>('/api/engine/models/kokoro', { method: 'POST' }),
    onSuccess: (r) => setModelJobId(r.jobId),
  });

  /* 下载任务进度轮询（通用 /api/jobs/:id）：useQuery 声明式 refetchInterval——
     手写 setInterval 会随每次 setModelJob 重建定时器、misses 失败上限被任何
     无关渲染归零；此处活态（queued/running）1s 一拉、终态即停。404=任务行
     不存在 → 映射为 failed 终态引导重试；瞬时网络错误由默认 retry 兜底，
     连续失败达上限（failureCount≥10，成功即清零）即停轮询并进入 error 态
     显示提示——绝不 1Hz 永久空转（data 保留旧快照不参与停判，停判看失败计数） */
  const modelJob = useQuery({
    queryKey: ['job', modelJobId],
    enabled: !!modelJobId,
    queryFn: async (): Promise<JobDTO> => {
      try {
        const r = await api<{ job: JobDTO }>(`/api/jobs/${modelJobId}`);
        return r.job;
      } catch (err) {
        // 任务行不存在（数据异常）→ 映射为 failed 终态，轮询随之停止
        if (err instanceof ApiError && err.status === 404) {
          return {
            id: modelJobId!,
            type: MODEL_DOWNLOAD_JOB_TYPE,
            status: 'failed',
            progress: 0,
            message: null,
            error: '下载任务不存在（数据异常），请重新点击下载',
            materialId: null,
            cueId: null,
          };
        }
        throw err;
      }
    },
    refetchInterval: (q) => {
      const st = q.state.data?.status;
      // fetchFailureCount：连续失败计数（成功即清零）——达到上限停轮询，
      // 防「data 保留旧活态快照」导致服务不可达时 1Hz 空转
      return st !== undefined && isJobActive({ status: st }) && q.state.fetchFailureCount < 10 ? 1000 : false;
    },
  });

  /* 进页回查在途下载任务：任务 id 只是组件态，刷新即丢——服务端任务行还在，不接上
     就看不到进度，还能再点出第二个任务。GET /api/jobs 返回全部活跃（queued/running）任务；
     接上后下方轮询与「下载模型」键的禁用都随 modelJob 生效。回查失败进入失败态：
     按钮保持禁用（不放行防重复下载），按钮旁给出原因与重试 */
  useEffect(() => {
    if (modelJobId) {
      // 已接上在途任务：jobLookupDone 置真放行禁用判据，防重复改由 modelJob.data?.status
      // 接管（modelJobId 从不复位，本效果不因任务结束而重跑）
      setJobLookupDone(true);
      return;
    }
    let cancelled = false;
    setJobLookupChecking(true);
    api<{ jobs: JobDTO[] }>('/api/jobs')
      .then((r) => {
        if (cancelled) return;
        const running = r.jobs.find((j) => j.type === MODEL_DOWNLOAD_JOB_TYPE && isJobActive(j));
        if (running) setModelJobId(running.id);
        setJobLookupDone(true); // 回查成功：有在途任务则任务态接管禁用，无则放行下载键
        setJobLookupError(null);
        setJobLookupChecking(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setJobLookupError(errMsg(err)); // 失败带原因；下载键保持禁用（不放行防重复下载）
        setJobLookupChecking(false);
      });
    return () => {
      cancelled = true; // 卸载/重触发丢弃过期响应：慢失败不得覆盖新一轮成功
    };
  }, [modelJobId, jobLookupTick]);

  /* 下载成功后刷新引擎能力（翻转「已就绪」徽标；按状态变更触发一次）。
     依赖只挂 refetch（react-query 引用稳定）——挂整个 engine 结果对象会随
     isFetching 每次翻转拿到新引用：succeeded 后 refetch → isFetching 翻转 →
     effect 重跑 → 再 refetch 的自激循环 */
  const refetchEngine = engine.refetch;
  useEffect(() => {
    if (modelJob.data?.status === 'succeeded') void refetchEngine();
  }, [modelJob.data?.status, refetchEngine]);

  /** 档案表单（新增=列表上方；编辑=在被编辑档案行的原位置就地渲染；同一 JSX 两处复用） */
  const renderProfileForm = () => {
    /* 两处调用点均已由条件保证 draft 存在，此处守卫仅做类型收窄 */
    if (!draft) return null;

    /** 表单第二列（早返回不嵌套三元）：翻译不渲染；LLM=API 格式；口语评测=服务商；其余=本地或云端 */
    const renderKindColumn = (): ReactNode => {
      if (draft.capability === 'translate') return null;
      if (draft.capability === 'llm') {
        return (
          <label className="flex flex-col gap-1">
            {/* API 格式下拉（LLM 专用） */}
            <span className="text-label-sm text-outline">API 格式</span>
            <select
              value={draft.apiFormat}
              onChange={(e) => {
                setDraft({ ...draft, apiFormat: e.target.value });
                // 格式切换后旧测试结论失效（测试按格式分发）
                resetAux();
              }}
              className={FORM_INPUT_CLS}
            >
              {/* API 格式选项列表 */}
              {API_FORMATS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
        );
      }
      if (draft.capability === 'speech_eval') {
        return (
          <label className="flex flex-col gap-1">
            {/* 服务商下拉（口语评测凭据组） */}
            <span className="text-label-sm text-outline">服务商</span>
            <select
              value={draft.provider}
              onChange={(e) => setDraft({ ...draft, provider: e.target.value })}
              className={FORM_INPUT_CLS}
            >
              {/* 服务商选项列表 */}
              {SPEECH_EVAL_PROVIDERS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
        );
      }
      return (
        <label className="flex flex-col gap-1">
          {/* 类型下拉（云端 API / 本地引擎；编辑时锁定） */}
          <span className="text-label-sm text-outline">类型</span>
          <select
            value={draft.kind}
            onChange={(e) => {
              setDraft({ ...draft, kind: e.target.value as 'cloud' | 'local' });
              // 类型切换后旧测试结论/模型清单失效
              resetAux();
            }}
            disabled={!!draft.id}
            className={FORM_INPUT_CLS}
          >
            {/* TTS 云端仅走阿里云 WebSocket（引擎路由固定），如实标注防误填 OpenAI 兼容端点 */}
            <option value="cloud">
              {draft.capability === 'tts' ? '云端 API（阿里云 WebSocket）' : '云端 API（OpenAI 兼容）'}
            </option>
            {/* 本地引擎选项 */}
            <option value="local">本地引擎</option>
          </select>
        </label>
      );
    };

    /** 凭据字段组（早返回不嵌套三元）：口语评测=专用凭据组；其余仅云端档案显示端点 + API Key */
    const renderCredentialFields = (): ReactNode => {
      if (draft.capability === 'speech_eval') {
        return (
          <>
            <UrlKeyFields
              urlLabel="服务地址 URL"
              urlPlaceholder="wss://soe.cloud.tencent.com/soe/api"
              keyLabel="SecretKey（只存本机）"
              keyPlaceholder={draft.id && draft.hasKey ? '留空保持原 Key' : '凭据密钥'}
              draft={draft}
              setDraft={setDraft}
              onUrlChange={resetAux}
            />
            {/* 苛刻指数（1.0 宽松~4.0 严格；随 params.scoreCoeff 传引擎） */}
            <label className="flex flex-col gap-1">
              <span className="text-label-sm text-outline">评分苛刻度</span>
              <select
                value={draft.scoreCoeff}
                onChange={(e) => setDraft({ ...draft, scoreCoeff: e.target.value })}
                className={FORM_INPUT_CLS}
              >
                {/* 苛刻度四档 */}
                <option value="1">宽松（儿童）</option>
                <option value="2">标准（推荐）</option>
                <option value="3">较严</option>
                <option value="4">严格</option>
              </select>
            </label>
            {/* AppId */}
            <label className="flex flex-col gap-1">
              <span className="text-label-sm text-outline">AppId</span>
              <input
                value={draft.appId}
                onChange={(e) => setDraft({ ...draft, appId: e.target.value })}
                required
                className={FORM_INPUT_CLS}
              />
            </label>
            {/* SecretId */}
            <label className="flex flex-col gap-1 md:col-span-2">
              <span className="text-label-sm text-outline">SecretId</span>
              <input
                value={draft.secretId}
                onChange={(e) => setDraft({ ...draft, secretId: e.target.value })}
                required
                className={FORM_INPUT_CLS}
              />
            </label>
          </>
        );
      }
      if (draft.kind !== 'cloud') return null;
      return (
        <>
          {/* 端点 + API Key（与口语评测凭据组共用 UrlKeyFields） */}
          <UrlKeyFields
            urlLabel="端点 URL（…/v1）"
            urlPlaceholder={
              draft.capability === 'translate' ? 'http://localhost:1234/v1' : 'https://open.bigmodel.cn/api/paas/v4'
            }
            keyLabel="API Key（只存本机）"
            keyPlaceholder={draft.id && draft.hasKey ? '留空保持原 Key' : 'sk-…'}
            draft={draft}
            setDraft={setDraft}
            onUrlChange={resetAux}
          />
          {/* 端点路径（仅 STT 云端）：阿里云等原生 API 的专属接口路径，OpenAI 兼容端点无需填写。
              TTS 云端不显示——地址由端点 host 推导（WebSocket），params 不再存 apiPath */}
          {draft.capability === 'stt' && (
            <label className="flex flex-col gap-1 md:col-span-2">
              <span className="text-label-sm text-outline">端点路径（OpenAI 兼容端点留空）</span>
              <input
                value={draft.apiPath}
                onChange={(e) => setDraft({ ...draft, apiPath: e.target.value })}
                placeholder="/api/v1/services/aigc/multimodal-generation/generation"
                className={FORM_INPUT_CLS}
              />
            </label>
          )}
        </>
      );
    };

    /** 模型/音色字段（早返回不嵌套三元）：口语评测无模型概念不渲染；本地 TTS=「引擎 + 音色」双下拉；其余=可输入下拉 */
    const renderModelField = (): ReactNode => {
      if (draft.capability === 'speech_eval') return null;
      if (draft.capability === 'tts' && draft.kind === 'local') {
        return (
          <>
            {/* TTS 引擎（edge 联网微软 / kokoro 本地离线） */}
            <label className="flex flex-col gap-1">
              <span className="text-label-sm text-outline">引擎</span>
              <select
                value={draft.engine}
                onChange={(e) => {
                  const next = e.target.value as 'edge' | 'kokoro';
                  setDraft({
                    ...draft,
                    engine: next,
                    model: next === 'kokoro' ? 'bm_george' : 'en-GB-RyanNeural',
                  });
                }}
                className={FORM_INPUT_CLS}
              >
                {/* edge-tts 引擎选项 */}
                <option value="edge">edge-tts（联网 · 微软）</option>
                {/* 未安装也列出但标注（对齐 alignEngineOptions 的做法）：装好（uv sync
                    --extra tts）后能力探测自动去掉标注；超前选中属超前配置，调用时引擎如实报错 */}
                <option value="kokoro">
                  {caps?.tts.kokoro ? 'kokoro（本地离线）' : 'kokoro（未安装：uv sync --extra tts）'}
                </option>
              </select>
            </label>
            {/* 音色（可输入下拉：清单与默认值均来自引擎 /tts/voices，亦可手输清单外音色） */}
            <label className="flex flex-col gap-1">
              <span className="text-label-sm text-outline">音色</span>
              <ComboboxInput
                value={draft.model}
                onChange={(v) => setDraft({ ...draft, model: v })}
                options={(draft.engine === 'kokoro' ? ttsVoices.data?.kokoro : ttsVoices.data?.edge) ?? []}
                placeholder={ttsVoicePlaceholder(draft.engine, ttsVoices.data)}
              />
            </label>
          </>
        );
      }
      return (
        <label className="flex flex-col gap-1">
          {/* 字段名行：左「模型 + 括注」，右「获取模型」 */}
          <span className="flex items-center justify-between text-label-sm text-outline">
            {/* 字段名 + 括注 */}
            <span>
              模型{modelHint(draft)}
            </span>
            {/* 获取模型：拉云端端点 /models 填充下拉（仅云端档案）。
                新增档案（无 id）且远端端点未填 Key 时禁用——绝大多数 OpenAI 兼容
                服务列模型要鉴权，空 Key 获取必 401，先提示而不是让用户撞错误；
                本机地址（LM Studio/vLLM 等）常免鉴权，不限制 */}
            {draft.kind === 'cloud' && (
              <button
                type="button"
                onClick={() => fetchModels.mutate(draft)}
                disabled={
                  fetchModels.isPending ||
                  !draft.endpointUrl ||
                  (!draft.id && !draft.apiKey && !/^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])/.test(draft.endpointUrl))
                }
                title={
                  !draft.id && !draft.apiKey
                    ? '云端端点需要 API Key 才能获取模型，请先填写'
                    : undefined
                }
                className="rounded-sm bg-surface-container px-2 py-1 text-label-sm text-on-surface transition-colors hover:bg-surface-container-high disabled:opacity-40"
              >
                {fetchModels.isPending ? '获取中…' : '获取模型'}
              </button>
            )}
          </span>
          {/* 模型可输入下拉 */}
          <ComboboxInput
            value={draft.model}
            onChange={(v) => setDraft({ ...draft, model: v })}
            options={modelOptions}
            placeholder={modelPlaceholder(draft)}
          />
          {/* 获取模型失败原因 */}
          {fetchModels.isError && (
            <span role="alert" className="text-label-sm text-destructive">
              {((fetchModels.error as Error | null)?.message ?? '').slice(0, 80)}
            </span>
          )}
        </label>
      );
    };

    return (
      /* 档案表单（白卡；编辑态在档案行原位置替换该行） */
      <form
        className="mb-4 rounded-[8px] bg-surface-container-lowest p-4 shadow-sm md:p-5"
        onSubmit={(e) => {
          e.preventDefault();
          // 有 id=编辑（PATCH），无 id=新增（POST）
          if (draft.id) update.mutate(draft);
          else create.mutate(draft);
        }}
      >
        {/* 字段格：移动两列 / 桌面三列 */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {/* 能力（编辑时锁定：换能力=另建档案，PATCH 不支持改能力） */}
          <label className="flex flex-col gap-1">
            <span className="text-label-sm text-outline">能力</span>
            <select
              value={draft.capability}
              onChange={(e) => {
                const cap = e.target.value;
                // cloudOnly 能力（LLM/翻译/口语评测）归一为云端形态，规则在 CAP_RULES
                setDraft({ ...draft, capability: cap, kind: normalizedKind(cap, draft.kind) });
                // 换能力后旧测试结论/模型清单失效
                resetAux();
              }}
              disabled={!!draft.id}
              className={FORM_INPUT_CLS}
            >
              {/* 六能力选项列表 */}
              {Object.entries(CAP_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {renderKindColumn()}
          {/* 档案名：本地 STT 给「引擎+规格」预设下拉（亦可手输）；其余按能力给示例提示 */}
          <label className="flex flex-col gap-1">
            <span className="text-label-sm text-outline">档案名</span>
            {draft.capability === 'stt' && draft.kind === 'local' ? (
              /* 本地 STT：规格预设可输入下拉 */
              <ComboboxInput
                value={draft.name}
                onChange={(v) => setDraft({ ...draft, name: v })}
                options={WHISPER_SPECS.map((s) => ({
                  value: `Faster Whisper ${s.value}`,
                  label: s.label,
                }))}
                placeholder={namePlaceholder(draft)}
                required
              />
            ) : (
              /* 其余能力：普通文本输入 */
              <input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder={namePlaceholder(draft)}
                required
                className={FORM_INPUT_CLS}
              />
            )}
          </label>
          {/* 凭据字段组（口语评测专用凭据 / 云端档案端点与 Key；本地档案不渲染） */}
          {renderCredentialFields()}
          {/* 模型/音色字段 */}
          {renderModelField()}
          {/* 云端 TTS 音色（可输入下拉：系统音色清单来自引擎 /tts/voices 的 cloud 字段，
              基础音色可手输；存 paramsJson.voice，留空=引擎默认音色（placeholder 展示）） */}
          {draft.capability === 'tts' && draft.kind === 'cloud' && (
            <label className="flex flex-col gap-1">
              <span className="text-label-sm text-outline">音色</span>
              <ComboboxInput
                value={draft.cloudVoice}
                onChange={(v) => setDraft({ ...draft, cloudVoice: v })}
                options={ttsVoices.data?.cloud ?? []}
                placeholder={ttsVoicePlaceholder('cloud', ttsVoices.data)}
              />
            </label>
          )}
        </div>
        {/* 测试 + 提交行（仅 llm/translate 有连通性测试通道，其余能力不显示测试按钮） */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {/* 连通性测试（编辑态 Key 兜底：表单留空按 profileId 由服务端回库取已存 Key） */}
          {(draft.capability === 'llm' || draft.capability === 'translate') && (
            <button
              type="button"
              onClick={() =>
                test.mutate({
                  capability: draft.capability,
                  endpointUrl: draft.endpointUrl,
                  apiKey: draft.apiKey,
                  model: draft.model,
                  // 编辑态 Key 兜底：表单留空时服务端按档案 id 回库取已存 Key
                  profileId: draft.id,
                  // 附加参数随表单透传（LLM 的 apiFormat，测试与实际调用同格式分发）
                  params: draftParams(draft),
                })
              }
              disabled={draft.kind !== 'cloud' || !draft.endpointUrl || test.isPending}
              title={draft.id && draft.hasKey ? 'API Key 留空时用档案已存 Key 测试' : undefined}
              className={SECONDARY_BTN_SM}
            >
              {test.isPending ? '测试中…' : '连通性测试'}
            </button>
          )}
          {/* 测试结论（通过竹青 / 不通过破红） */}
          {test.data && (
            <span className={`text-label-md ${test.data.ok ? 'text-shell-bamboo' : 'text-destructive'}`}>
              {test.data.detail}
            </span>
          )}
          {/* 测试失败提示（502 抛错走 isError 分支，此前静默无显示） */}
          {test.isError && (
            <span role="alert" className="text-label-md text-destructive">
              {((test.error as Error | null)?.message ?? '测试失败').slice(0, 80)}
            </span>
          )}
          {/* 右侧动作组：取消 / 保存 */}
          <div className="ml-auto flex gap-2">
            {/* 取消（收起表单） */}
            <button
              type="button"
              onClick={() => {
                resetAux();
                setDraft(null);
              }}
              className={SECONDARY_BTN_SM}
            >
              取消
            </button>
            {/* 保存（编辑=保存修改，新增=保存档案；保存中禁用） */}
            <button
              type="submit"
              className={PRIMARY_BTN_SM}
              disabled={create.isPending || update.isPending}
            >
              {saveLabel(create.isPending || update.isPending, !!draft.id)}
            </button>
          </div>
        </div>
        {/* 保存失败原因 */}
        {(create.isError || update.isError) && (
          <p role="alert" className="mt-2 text-label-md text-destructive">
            {((update.error ?? create.error) as Error | null)?.message}
          </p>
        )}
      </form>
    );
  };

  return (
    /* 页面容器：与首页同款冷灰页底；内容限宽列 4xl */
    <div className="w-full bg-surface px-5 py-6 md:px-10 md:py-10 md:pb-16">
      {/* 内容限宽列 */}
      <div className="mx-auto w-full max-w-4xl">
        {/* 页头：小签 + 衬线大标 + 副标 */}
        <header className="mb-6 flex flex-col gap-1">
          {/* 栏目小签 */}
          <span className="self-start rounded-xl bg-surface-container-high px-2 py-0.5 text-label-sm uppercase tracking-widest text-on-surface-variant">
            我的 · 案头设置
          </span>
          {/* 页标题 */}
          <h1 className="font-serif text-headline-md font-normal tracking-tight text-on-surface md:text-headline-lg">
            我的 · 设置
          </h1>
          {/* 副标 */}
          <p className="text-body-sm text-on-surface-variant">AI 引擎与云端档案 · 数据都在本机 ~/.pinglc/</p>
        </header>

        {/* 学习资产入口：句藏（导航壳未给 /settings、/favorites 设条目——本页与
            收藏页都不参与侧栏/底栏高亮，收藏句唯一入口在此，删改入口须同步） */}
        <section className="mb-6 rounded-[8px] bg-surface-container-lowest p-2 shadow-sm">
          {/* 入口行（首页同款行卡：图标 + 标题 + 右注 + chevron） */}
          <Link
            href="/favorites"
            className="flex items-center gap-3 rounded-sm px-3 py-2.5 transition-colors hover:bg-surface-container-low"
          >
            {/* 图标 */}
            <span aria-hidden className="material-symbols-outlined text-xl text-outline">bookmarks</span>
            {/* 入口名 */}
            <span className="text-title-sm text-on-surface">句藏</span>
            {/* 右注 */}
            <span className="ml-auto text-label-md text-outline">收藏句 · AI 解析 · 分类 · 笔记</span>
            {/* 右向箭头 */}
            <span aria-hidden className="material-symbols-outlined text-lg text-outline">chevron_right</span>
          </Link>
        </section>

        {/* 引擎状态卡（白卡） */}
        <section className="mb-6 rounded-[8px] bg-surface-container-lowest p-4 shadow-sm md:p-5">
          {/* 状态行：状态点 + 标题 + 状态文案 */}
          <div className="flex flex-wrap items-center gap-2">
            {/* 状态点（在线竹青 / 离线破红 / 查询失败与查询中为中性灰） */}
            <span
              aria-hidden
              className={`inline-block size-2.5 rounded-full ${engineMeta.cardDot}`}
            />
            {/* 卡片标题 */}
            <h3 className="text-title-sm text-on-surface">本地 AI 引擎（127.0.0.1:8765）</h3>
            {/* 状态文案 */}
            <span className="ml-auto text-label-md text-on-surface-variant">
              {engineMeta.card}
            </span>
          </div>
          {/* 引擎状态查询失败（失败态与「未启动」分开呈现） */}
          {engine.isError && (
            <p role="alert" className="mt-2 text-label-md text-destructive">
              引擎状态查询失败：{errMsg(engine.error)}
            </p>
          )}
          {/* 能力徽标格 */}
          {caps && (
            <div className="mt-3 grid grid-cols-2 gap-2 text-label-md text-on-surface-variant sm:grid-cols-3">
              <Cap ok={caps.stt.faster_whisper} label="faster-whisper" />
              <Cap ok={caps.tts.edge_tts} label="edge-tts" />
              <Cap ok={caps.tts.kokoro} label="kokoro" />
              <Cap ok={caps.align.whisperx} label="whisperx" />
              <Cap ok={caps.align.mfa_docker} label="MFA (Docker)" />
              <Cap ok={caps.cuda} label={`GPU ${caps.cuda ? '（CUDA）' : ''}`} />
            </div>
          )}
          {/* 引擎在线但能力探测失败：给出原因（EngineInfo.error，此前静默丢弃） */}
          {engine.data?.error && !caps && (
            <p role="alert" className="mt-2 text-label-md text-destructive">能力探测失败：{engine.data.error}</p>
          )}
          {/* kokoro 模型落盘状态：模块已装而文件未下载时给一键入口（先查本地，缺啥补啥）。
              kokoro_models 显式为 false 才提示——仍在跑旧代码的引擎进程不回报该字段，
              undefined 视为未知，不误报「未下载」 */}
          {caps?.tts.kokoro && caps.tts.kokoro_models === false && (
            <div className="mt-3 rounded-sm border border-dashed border-outline-variant/60 bg-surface-container-low p-3 text-body-sm text-on-surface-variant">
              {modelJob.data && (modelJob.data.status === 'queued' || modelJob.data.status === 'running') ? (
                /* 下载进行中：文案 + 百分比 + 进度条 */
                <div>
                  {/* 下载进度文案行（引擎任务回传文案 + 百分比） */}
                  <div className="flex items-center justify-between text-label-md">
                    <span>{modelJob.data.message ?? '准备下载…'}</span>
                    <span>{Math.round(modelJob.data.progress * 100)}%</span>
                  </div>
                  {/* 进度条 */}
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-container-highest">
                    {/* 进度条填充 */}
                    <div
                      className="h-full rounded-full bg-shell-seal transition-all"
                      style={{ width: `${Math.round(modelJob.data.progress * 100)}%` }}
                    />
                  </div>
                </div>
              ) : (
                /* 未下载：提示 + 一键下载 + 失败原因 */
                <div className="flex flex-wrap items-center gap-2">
                  {/* 提示文案 */}
                  <span className="text-label-md">
                    kokoro 模型未下载（模型+音色约 336MB，存 ~/.pinglc/models/kokoro/；已在位的文件只补缺失）
                  </span>
                  {/* 一键下载（任务回查未完成 / 提交中 / 下载进行中禁用） */}
                  <button
                    type="button"
                    onClick={() => startDownload.mutate()}
                    disabled={
                      !jobLookupDone ||
                      startDownload.isPending ||
                      (modelJob.data !== undefined && isJobActive(modelJob.data))
                    }
                    className={PRIMARY_BTN_SM}
                  >
                    {startDownload.isPending ? '提交中…' : '下载模型'}
                  </button>
                  {/* 回查失败（GET /api/jobs 失败）：下载键因防重复而保持禁用，这里带原因给重试
                      （alert 只挂文字，按钮放实时播报区外） */}
                  {jobLookupError !== null && (
                    <>
                      <span role="alert" className="text-label-md text-destructive">
                        任务回查失败：{jobLookupError}
                      </span>
                      <button
                        type="button"
                        className={SECONDARY_BTN_SM}
                        disabled={jobLookupChecking}
                        onClick={() => setJobLookupTick((t) => t + 1)}
                      >
                        {jobLookupChecking ? '重试中…' : '重试'}
                      </button>
                    </>
                  )}
                  {/* 任务创建失败（POST /api/engine/models/kokoro 抛错）：不显示的话
                      按钮静默恢复可用，用户无从知道下载任务根本没建 */}
                  {startDownload.isError && (
                    <span role="alert" className="text-label-md text-destructive">
                      下载任务创建失败：{((startDownload.error as Error | null)?.message ?? '').slice(0, 80)}
                    </span>
                  )}
                  {/* 下载任务失败原因 */}
                  {modelJob.data?.status === 'failed' && (
                    <span role="alert" className="text-label-md text-destructive">下载失败：{modelJob.data.error}</span>
                  )}
                  {/* 进度轮询持续失败（服务不可达超重试上限）：任务本身可能仍在跑 */}
                  {modelJob.isError && (
                    <span role="alert" className="text-label-md text-destructive">
                      进度查询失败（服务不可达），可稍后回来查看
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        {/* 档案管理 */}
        <section>
          {/* 区头：标题 + 新增档案 */}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            {/* 区标题 */}
            <h3 className="text-title-sm text-on-surface">AI 服务档案（按能力可配多个，默认档案即时生效）</h3>
            {/* 新增档案（展开空白表单） */}
            <button
              type="button"
              onClick={() => {
                // 测试结果/获取模型属于上一个表单，随切换重置
                resetAux();
                setDraft(blankDraft());
              }}
              className={PRIMARY_BTN_SM}
            >
              <span aria-hidden className="material-symbols-outlined text-base">add</span>
              新增档案
            </button>
          </div>

          {/* 档案列表查询失败（失败态不落「未配置」空态） */}
          {providers.isError && (
            <p role="alert" className="mb-3 text-label-md text-destructive">
              档案列表装载失败：{errMsg(providers.error)}
            </p>
          )}

          {/* 新增表单（编辑表单在对应档案行的原位置就地渲染） */}
          {draft && !draft.id && <div className="mb-4">{renderProfileForm()}</div>}

          {/* 档案列表（按能力分组）；列表查询失败时不渲染——data 为空会让六个能力组各自
              落「未配置」空态，与上方失败提示同屏，用户会误以为档案真没配过 */}
          {!providers.isError &&
            (['llm', 'translate', 'stt', 'tts', 'align', 'speech_eval'] as const).map((cap) => {
            const rows = (providers.data?.providers ?? []).filter((p) => p.capability === cap);
            return (
              /* 单个能力分组 */
              <div key={cap} className="mb-4">
                {/* 能力分组标题 */}
                <h4 className="mb-2 text-label-sm uppercase tracking-wider text-outline">{CAP_LABEL[cap]}</h4>
                {rows.length === 0 ? (
                  /* 未配置提示 */
                  <p className="rounded-sm border border-dashed border-outline-variant/60 px-3 py-2 text-body-sm text-on-surface-variant">
                    {unconfiguredHint(cap)}
                  </p>
                ) : (
                  rows.map((p) =>
                    /* 编辑态：在被编辑档案行的原位置就地渲染表单（替换该行） */
                    draft?.id === p.id ? (
                      <div key={p.id} className="mb-1.5">{renderProfileForm()}</div>
                    ) : (
                      /* 单档案行（白卡行卡） */
                      <div
                        key={p.id}
                        className="mb-1.5 flex items-center gap-3 rounded-[8px] bg-surface-container-lowest px-4 py-2.5 shadow-sm"
                      >
                        {/* 云端 / 本地图标 */}
                        <span aria-hidden className="material-symbols-outlined text-lg text-outline">
                          {p.kind === 'cloud' ? 'cloud' : 'dns'}
                        </span>
                        {/* 名称与副文案 */}
                        <div className="min-w-0 flex-1">
                          {/* 档案名 + 默认签 */}
                          <p className="truncate text-title-sm text-on-surface">
                            {p.name}
                            {p.isDefault && (
                              <span className="ml-2 rounded-sm bg-primary-fixed/60 px-2 py-0.5 text-label-sm text-shell-seal">
                                默认
                              </span>
                            )}
                          </p>
                          {/* 副文案（端点 · 模型 · Key 状态） */}
                          <p className="truncate text-label-md text-outline">{sublineOf(p)}</p>
                        </div>
                        {/* 设为默认（仅非默认档案显示） */}
                        {!p.isDefault && (
                          <button type="button" onClick={() => setDefault.mutate(p.id)} className={SECONDARY_BTN_SM}>
                            设为默认
                          </button>
                        )}
                        {/* 编辑：在原位置就地展开表单（PATCH 保存） */}
                        <button
                          type="button"
                          onClick={() => startEdit(p)}
                          aria-label="编辑档案"
                          title="编辑档案"
                          className="flex size-8 shrink-0 items-center justify-center rounded-sm text-outline transition-colors hover:bg-surface-container-low hover:text-on-surface"
                        >
                          <span aria-hidden className="material-symbols-outlined text-lg">edit</span>
                        </button>
                        {/* 删除：走共享确认弹窗 */}
                        <button
                          type="button"
                          onClick={() => setDeleting(p)}
                          aria-label="删除档案"
                          title="删除档案"
                          className="flex size-8 shrink-0 items-center justify-center rounded-sm text-outline transition-colors hover:bg-destructive/10 hover:text-destructive"
                        >
                          <span aria-hidden className="material-symbols-outlined text-lg">delete</span>
                        </button>
                      </div>
                    ),
                  )
                )}
              </div>
            );
          })}
        </section>

        {/* 使用说明（浅卡） */}
        <section className="mt-8 rounded-[8px] bg-surface-container-low p-5 text-body-sm leading-relaxed text-on-surface-variant">
          {/* 小标：云端端点示例 */}
          <p className="mb-1 text-title-sm text-on-surface">云端端点示例（OpenAI 兼容 /v1 结尾）</p>
          {/* 示例端点 */}
          <p>智谱 GLM：https://open.bigmodel.cn/api/paas/v4 ｜ DeepSeek：https://api.deepseek.com/v1</p>
          {/* 本地翻译模型端点 */}
          <p>本地 hy-MT2（自部署 vLLM/Ollama）：http://127.0.0.1:8000/v1（无需 Key）</p>
          {/* 小标：口语评测 */}
          <p className="mb-1 mt-3 text-title-sm text-on-surface">口语评测（跟读评分）</p>
          {/* 口语评测接入说明 */}
          <p>
            腾讯云智聆口语评测（新版）：控制台开通服务并购买套餐包（初次接入有 9.9 元调试包）；
            AppId 为账号 AppID，SecretId/SecretKey 在「访问管理 → API 密钥管理」创建；
            服务地址填 wss://soe.cloud.tencent.com/soe/api。未配置时跟读评分自动降级本地近似评分。
          </p>
        </section>

        {/* 删除档案确认（共享确认弹窗，替代原生 confirm；失败就地展示） */}
        <ConfirmDialog
          open={!!deleting}
          title="删除档案"
          icon="delete"
          destructive
          confirmLabel="确认删除"
          pending={remove.isPending}
          error={remove.isError ? remove.error.message : null}
          onConfirm={() => deleting && remove.mutate(deleting.id)}
          onClose={() => {
            remove.reset();
            setDeleting(null);
          }}
          body={<>删除档案「{deleting?.name}」？删除后不可恢复。</>}
        />
      </div>
    </div>
  );
}

/** combobox 选项形态 */
interface ComboOption {
  value: string;
  /** 辅助说明（可选；如音色「Ryan · 英音男声 · 沉稳」、模型「最准 · 引擎默认（推荐）」） */
  label?: string;
}

/** 端点 + 密钥字段组（云端档案与口语评测凭据共用）：URL 占双列宽、密码框单列。
 *  此前两处各持 ~30 行拷贝且已漂移（口语评测的 URL 变更不重置附属结果）——
 *  现在布局与「留空保持原 Key」语义只存一份，差异全在调用点的文案 props。 */
function UrlKeyFields({
  urlLabel,
  urlPlaceholder,
  keyLabel,
  keyPlaceholder,
  draft,
  setDraft,
  onUrlChange,
}: {
  /** 端点/服务地址输入框标签 */
  urlLabel: string;
  /** 端点输入框占位示例 */
  urlPlaceholder: string;
  /** 密钥输入框标签 */
  keyLabel: string;
  /** 密钥占位文案（编辑态已配 Key 时调用方传「留空保持原 Key」） */
  keyPlaceholder: string;
  /** 表单状态（读写 endpointUrl/apiKey 两个字段） */
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft | null>>;
  /** URL 变更时的附加动作（两处调用点都传 resetAux：端点变了旧测试结论/模型清单即失效） */
  onUrlChange: () => void;
}) {
  return (
    <>
      {/* 端点/服务地址（双列宽；变更时由调用方的 onUrlChange 重置附属结果） */}
      <label className="flex flex-col gap-1 md:col-span-2">
        <span className="text-label-sm text-outline">{urlLabel}</span>
        <input
          value={draft.endpointUrl}
          onChange={(e) => {
            setDraft({ ...draft, endpointUrl: e.target.value });
            onUrlChange();
          }}
          placeholder={urlPlaceholder}
          required
          className={FORM_INPUT_CLS}
        />
      </label>
      {/* 密钥（敏感凭据，走 apiKey 字段：只进不出，编辑留空=保持原值） */}
      <label className="flex flex-col gap-1">
        <span className="text-label-sm text-outline">{keyLabel}</span>
        <input
          value={draft.apiKey}
          onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
          type="password"
          placeholder={keyPlaceholder}
          className={FORM_INPUT_CLS}
        />
      </label>
    </>
  );
}

/**
 * 可输入下拉（combobox）：点击输入框或右侧箭头展开全量选项，点击选中；亦可手输清单外值
 *
 * 不用原生 datalist 的原因：浏览器会按输入框当前值做前缀过滤，而表单常态是
 * 「已预填默认音色 / 编辑回填原值」——一展开就只剩当前项自己，全部选项被过滤
 * 掉（上一版实际缺陷）。自绘弹层展开即全量，当前值仅高亮不过滤。
 */
function ComboboxInput({
  value,
  onChange,
  options,
  placeholder,
  required,
}: {
  value: string;
  onChange: (v: string) => void;
  options: ComboOption[];
  placeholder?: string;
  /** 表单必填校验（透传给内部 input） */
  required?: boolean;
}) {
  /* 弹层展开状态 */
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  /* 点击组件外部时收起弹层 */
  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, []);

  return (
    /* 相对定位容器（弹层挂在其内） */
    <div ref={rootRef} className="relative">
      {/* 文本输入：聚焦展开，Esc 收起；输入不受选项过滤 */}
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
        placeholder={placeholder}
        required={required}
        className={`${FORM_INPUT_CLS} w-full pr-7`}
      />
      {/* 展开/收起切换箭头 */}
      <button
        type="button"
        aria-label={open ? '收起选项' : '展开选项'}
        onClick={() => setOpen((o) => !o)}
        className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 text-outline transition-colors hover:text-on-surface"
      >
        <span className={`material-symbols-outlined text-base transition-transform ${open ? 'rotate-180' : ''}`}>
          expand_more
        </span>
      </button>
      {/* 选项弹层（全量列出；当前值高亮；无选项时不渲染） */}
      {open && options.length > 0 && (
        <div
          role="listbox"
          className="absolute inset-x-0 top-full z-20 mt-1 max-h-48 overflow-y-auto rounded-[8px] bg-surface-container-lowest p-1 shadow-panel"
        >
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              onClick={() => {
                onChange(o.value);
                setOpen(false);
              }}
              className={`block w-full rounded-sm px-3 py-1.5 text-left text-body-sm ${
                o.value === value ? 'bg-primary-fixed/60 text-shell-seal' : 'hover:bg-surface-container-low'
              }`}
            >
              {/* 选项值（实际写入档案的模型名/音色名） */}
              <span className="block truncate">{o.value}</span>
              {/* 辅助说明行（有则显示） */}
              {o.label && <span className="block truncate text-label-sm text-outline">{o.label}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 本地档案的引擎标签（TTS 从 paramsJson 解析所选引擎，其余能力显示「本地」；解析在 lib/providers 单一来源） */
function localEngineLabel(p: ProviderDTO): string {
  if (p.capability !== 'tts') return '本地';
  return ttsEngineOf(p) === 'kokoro' ? '本地 kokoro' : '本地 edge-tts';
}

/** 档案行副文案（按能力/类型给出端点·模型/凭据/格式摘要） */
function sublineOf(p: ProviderDTO): string {
  // 口语评测：服务地址 · appId（凭据状态以 🔑 示意）
  if (p.capability === 'speech_eval') {
    const params = parseParamsJson(p.paramsJson);
    return `${p.endpointUrl ?? ''} · ${String(params.appId ?? '')}${p.hasKey ? ' · 🔑' : ''}`;
  }
  // LLM：API 格式 · 端点 · 模型（格式短名取 API_FORMATS.short，与展示文案解耦）
  if (p.capability === 'llm' && p.kind === 'cloud') {
    const fmt = parseParamsJson(p.paramsJson).apiFormat;
    const short = API_FORMATS.find((f) => f.value === fmt)?.short ?? API_FORMATS[0]!.short;
    return `${short} · ${p.endpointUrl ?? ''} · ${p.model ?? ''}${p.hasKey ? ' · 🔑' : ' · 无Key'}`;
  }
  if (p.kind === 'cloud') {
    // 云端 TTS：模型 · 音色（音色存 paramsJson.voice，缺省=引擎默认）
    if (p.capability === 'tts') {
      const voice = parseParamsJson(p.paramsJson).voice;
      return `${p.endpointUrl ?? ''} · ${p.model ?? ''} · ${voice ? String(voice) : '默认音色'}${p.hasKey ? ' · 🔑' : ' · 无Key'}`;
    }
    // 云端 STT 配置了端点路径时拼接显示（完整调用地址 = URL + 路径）
    const apiPath = parseParamsJson(p.paramsJson).apiPath;
    const suffix = p.capability === 'stt' && apiPath ? String(apiPath) : '';
    return `${p.endpointUrl ?? ''}${suffix} · ${p.model ?? ''}${p.hasKey ? ' · 🔑' : ' · 无Key'}`;
  }
  return `${localEngineLabel(p)} · ${p.model ?? '默认'}`;
}

/** 能力小徽标（可用绿点/不可用灰点） */
function Cap({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      {/* 可用性圆点（可用竹青 / 不可用浅灰） */}
      <span className={`inline-block size-1.5 rounded-full ${ok ? 'bg-shell-bamboo' : 'bg-surface-container-highest'}`} />
      {/* 能力名 */}
      {label}
      {/* 未安装括注 */}
      {!ok && <span className="text-label-sm text-outline">（未安装）</span>}
    </span>
  );
}
