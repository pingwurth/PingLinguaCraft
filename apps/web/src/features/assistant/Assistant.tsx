'use client';

/**
 * AI 侍读悬浮球与聊天抽屉（需求 15）
 *
 * - 悬浮球：所有页面右下角（避开底部导航安全区），抽屉打开时隐藏
 * - 抽屉：移动端 = 底部抽屉高 90dvh；桌面 = 右侧抽屉，宽度 1/6 视口起、可拖拽调整（持久化）
 * - 对话：SSE 流式（fetch + ReadableStream 读 text/event-stream）
 * - 会话：列表切换、新对话、删除；划词引用自动带上
 */

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MarkdownView } from '@/components/MarkdownView';
import { api } from '@/lib/api';
import { errMsg } from '@/lib/format';
import { INPUT_CLS, SECONDARY_BTN_SM } from '@/lib/ui-classes';
import { useAssistant } from './AssistantContext';

/** 消息形态 */
interface Msg {
  id: number | string;
  role: string;
  contentMd: string;
}

/** 会话列表项 */
interface ThreadDTO {
  id: number;
  title: string;
  updatedAt: string;
  preview: string;
}

/**
 * 侍读整套 UI（球 + 抽屉）；由 AssistantHost 挂在 AppShell 之外层
 */
export function Assistant() {
  const { open } = useAssistant();
  return (
    <>
      {/* 悬浮球（抽屉打开时隐藏——需求 15） */}
      {!open && <AssistantBall />}
      {/* 抽屉（球与抽屉互斥出现） */}
      <AssistantDrawer />
    </>
  );
}

/**
 * 悬浮球：右下角朱砂印章样式，点击开抽屉
 */
function AssistantBall() {
  const { setOpen } = useAssistant();
  return (
    <button
      onClick={() => setOpen(true)}
      aria-label="问侍读"
      className="fixed bottom-[calc(env(safe-area-inset-bottom)+5rem)] right-4 z-40 flex size-14 flex-col items-center justify-center rounded-full bg-shell-seal text-on-shell-seal shadow-lg transition-transform active:scale-95 md:bottom-6 md:size-16"
    >
      {/* 印章「问」字意象 */}
      <span className="font-serif text-lg leading-none md:text-xl">问</span>
      <span className="mt-0.5 text-label-sm leading-none opacity-80">侍读</span>
    </button>
  );
}

/** 把消息区滚到底（ref 稳定，可作为 effect 外的普通函数被各处复用） */
function scrollToBottom(ref: React.RefObject<HTMLDivElement | null>): void {
  ref.current?.scrollTo({ top: ref.current.scrollHeight });
}

/**
 * 聊天抽屉：移动底部 90dvh / 桌面右侧可调宽
 */
function AssistantDrawer() {
  const { open, setOpen, pendingAsk, clearPendingAsk, drawerWidth, setDrawerWidth } = useAssistant();
  const qc = useQueryClient();
  const [threadId, setThreadId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [showThreads, setShowThreads] = useState(false);
  const [quote, setQuote] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const resizeRef = useRef<{ startX: number; startW: number } | null>(null);
  /* 最近一次拖宽结束的时刻：拖出抽屉后松手时 click 会落到遮罩上，遮罩据此忽略这次 click */
  const resizeEndRef = useRef(0);
  /* 贴底跟随标记：距底 < 80px 时为 true；用户往上翻看后为 false，新内容不再把人拽回 */
  const stickToBottomRef = useRef(true);
  /* 流式中止器：组件真正卸载（应用拆链）时中止在飞请求，防卸载后 setState */
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);
  /* 在飞 reader 引用：异常跳出读取循环时在 finally 里释放底层连接 */
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  /* 桌面判定：matchMedia 在渲染期读会产生服务端/客户端水合不一致，
   * 改为挂载后订阅（顺带响应视口跨断点变化） */
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  /* 会话列表 */
  const threads = useQuery({
    queryKey: ['ai-threads'],
    queryFn: () => api<{ threads: ThreadDTO[] }>('/api/ai/threads'),
    enabled: open && showThreads,
  });

  /* 会话消息装载（失败就地可见——调用方全是 void，抛出即未处理 rejection） */
  const loadThread = async (id: number | null) => {
    setThreadId(id);
    setMessages([]);
    setShowThreads(false);
    if (id) {
      try {
        const r = await api<{ messages: Msg[] }>(`/api/ai/threads/${id}`);
        setMessages(r.messages);
      } catch (err) {
        setMessages([
          { id: `e-${Date.now()}`, role: 'assistant', contentMd: `⚠️ 会话装载失败：${errMsg(err)}` },
        ]);
      }
    }
  };

  /* 划词待发：抽屉打开且有 pendingAsk 时自动带入 */
  useEffect(() => {
    if (open && pendingAsk) {
      setQuote(pendingAsk.quote);
      setThreadId((cur) => cur); // 保留当前会话
      if (pendingAsk.question) {
        setInput(pendingAsk.question);
      } else {
        setInput('');
        // 无预设问题时聚焦输入框由用户提问
      }
      clearPendingAsk();
    }
  }, [open, pendingAsk, clearPendingAsk]);

  /* 流式发送 */
  const send = async () => {
    const content = input.trim();
    if (!content || streaming) return;
    setInput('');
    setStreaming(true);
    setStreamText('');
    // 自己发消息必回到底部：上翻阅读历史时贴底标记是 false，不复位的话发出去的消息不在视野里
    stickToBottomRef.current = true;
    const userMsg: Msg = { id: `u-${Date.now()}`, role: 'user', contentMd: quote ? `【引用】${quote}\n\n${content}` : content };
    setMessages((prev) => [...prev, userMsg]);
    const activeQuote = quote;
    setQuote(null);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const resp = await fetch('/api/ai/tutor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId, content, quote: activeQuote }),
        signal: ac.signal,
      });
      if (!resp.ok || !resp.body) {
        const data = await resp.json().catch(() => ({ error: '请求失败' }));
        throw new Error((data as { error?: string }).error ?? '请求失败');
      }
      const reader = resp.body.getReader();
      readerRef.current = reader;
      const decoder = new TextDecoder();
      let buf = '';
      let assistant = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const evt = JSON.parse(payload);
            if (evt.error) throw new Error(evt.error);
            if (evt.threadId) setThreadId(evt.threadId);
            if (evt.delta) {
              assistant += evt.delta;
              setStreamText(assistant);
            }
          } catch (parseErr) {
            if (parseErr instanceof Error && !(parseErr instanceof SyntaxError)) throw parseErr;
          }
        }
      }
      setMessages((prev) => [...prev, { id: `a-${Date.now()}`, role: 'assistant', contentMd: assistant || '（空回复）' }]);
    } catch (err) {
      // 中止（组件卸载）不算失败：部分已收到的内容照常成条，不再向已卸载组件置态
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setMessages((prev) => [
        ...prev,
        { id: `e-${Date.now()}`, role: 'assistant', contentMd: `⚠️ ${err instanceof Error ? err.message : '对话失败'}` },
      ]);
    } finally {
      // 异常路径释放 reader（服务端 evt.error 直接 throw 跳出循环，底层连接悬到 GC）
      void readerRef.current?.cancel().catch(() => undefined);
      readerRef.current = null;
      setStreaming(false);
      setStreamText('');
      void qc.invalidateQueries({ queryKey: ['ai-threads'] });
    }
  };

  /* 删除会话 */
  const removeThread = useMutation({
    mutationFn: (id: number) => api(`/api/ai/threads/${id}`, { method: 'DELETE' }),
    onSuccess: (_r, id) => {
      if (id === threadId) void loadThread(null);
      void qc.invalidateQueries({ queryKey: ['ai-threads'] });
    },
  });

  /* 自动滚底：盯消息区的 DOM 变化而不是 messages——每条消息的 MarkdownView 有挂载门，
     真实内容晚一次提交才出现，按 messages 触发时量到的还是占位高度（流结束定格、
     长引用上屏后消息区不贴底）。抽屉打开后才挂观察器（关闭时消息区不在 DOM 里）；
     依赖 open 而非空数组：组件先于抽屉挂载，空依赖的 effect 那时拿不到滚动容器 */
  useEffect(() => {
    const box = scrollRef.current;
    if (!open || !box) return;
    const nearBottom = () => box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const onScroll = () => {
      stickToBottomRef.current = nearBottom();
    };
    const observer = new MutationObserver(() => {
      if (stickToBottomRef.current || nearBottom()) scrollToBottom(scrollRef);
    });
    observer.observe(box, { childList: true, subtree: true });
    box.addEventListener('scroll', onScroll, { passive: true });
    // 每次打开都复位贴底：关闭时消息区整块卸载，重开后 scrollTop 归零，沿用关闭前的
    // 「用户已上翻」标记会让长会话停在顶部
    stickToBottomRef.current = true;
    scrollToBottom(scrollRef);
    return () => {
      observer.disconnect();
      box.removeEventListener('scroll', onScroll);
    };
  }, [open]);
  /* 换会话：贴底跟随复位并滚到新会话底部 */
  useEffect(() => {
    stickToBottomRef.current = true;
    scrollToBottom(scrollRef);
  }, [threadId]);

  /* 桌面抽屉拖宽（左缘把手）：宽度 = 起始宽度 +（起点 - 当前点），右移拖窄左移拖宽 */
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!resizeRef.current) return;
      const { startX, startW } = resizeRef.current;
      setDrawerWidth(startW + (startX - e.clientX));
    };
    const onUp = () => {
      // 没有在拖就不记：普通点按同样会走到这里（pointerup 先于 click），无条件记时间戳的话
      // 随后的遮罩 click 一律被当成「拖宽刚结束」——点遮罩关抽屉就再也关不上了
      if (!resizeRef.current) return;
      resizeRef.current = null;
      resizeEndRef.current = Date.now();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [setDrawerWidth]);

  if (!open) return null;

  return (
    /* 遮罩（移动端点遮罩关；桌面点击输入区外不强制关） */
    <div
      className="fixed inset-0 z-50"
      onClick={() => {
        // 拖宽刚结束的 click 不是「点遮罩」：按下在把手上、松手在遮罩上时 click 的目标
        // 是两者的公共祖先（即遮罩），不拦会把抽屉关掉
        if (Date.now() - resizeEndRef.current < 150) return;
        setOpen(false);
      }}
    >
      {/* 抽屉主体：移动底部 / 桌面右侧 */}
      <div
        className={`absolute flex flex-col bg-surface-container-lowest shadow-panel ${
          'inset-x-0 bottom-0 h-[90dvh] rounded-t-[8px]' /* 需求 15：移动 90% 屏高 */
        } max-md:pb-safe md:inset-y-0 md:right-0 md:left-auto md:h-dvh md:w-px`}
        style={isDesktop ? { width: drawerWidth } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 桌面拖宽把手 */}
        <div
          className="absolute inset-y-0 left-0 hidden w-1.5 cursor-col-resize bg-transparent hover:bg-shell-seal/20 md:block"
          onPointerDown={(e) => {
            e.preventDefault();
            resizeRef.current = { startX: e.clientX, startW: drawerWidth };
          }}
        />
        {/* 头部：标题 + 会话操作 */}
        <header className="flex items-center gap-2 border-b border-surface-container-high px-4 py-3 pt-safe">
          {/* 抽屉标题 */}
          <h3 className="font-serif text-title-sm text-on-surface">语匠 · AI 侍读</h3>
          {/* 头部动作组：新对话 / 会话 / 关闭 */}
          <div className="ml-auto flex items-center gap-1">
            {/* 新对话（清空当前会话） */}
            <button type="button" onClick={() => void loadThread(null)} className={SECONDARY_BTN_SM}>
              新对话
            </button>
            {/* 会话（展开/收起会话列表面板；aria-expanded 暴露开合状态） */}
            <button
              type="button"
              aria-expanded={showThreads}
              onClick={() => setShowThreads((v) => !v)}
              className={SECONDARY_BTN_SM}
            >
              会话
            </button>
            {/* 关闭抽屉 */}
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="关闭"
              title="关闭"
              className="flex size-8 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-surface-container hover:text-on-surface"
            >
              <span aria-hidden className="material-symbols-outlined text-lg">close</span>
            </button>
          </div>
        </header>

        {/* 会话列表（下拉面板） */}
        {showThreads && (
          <div className="max-h-48 overflow-y-auto border-b border-surface-container-high bg-surface-container-low">
            {(threads.data?.threads ?? []).length === 0 ? (
              /* 空态：尚无会话 */
              <p className="p-4 text-center text-body-sm text-on-surface-variant">还没有会话</p>
            ) : (
              (threads.data?.threads ?? []).map((t) => (
                /* 单条会话行：点标题切换；行尾删除 */
                <div
                  key={t.id}
                  className="flex items-center gap-2 px-3 py-2 transition-colors hover:bg-surface-container"
                >
                  {/* 会话切换钮（当前会话染深朱） */}
                  <button
                    type="button"
                    onClick={() => void loadThread(t.id)}
                    className={`min-w-0 flex-1 text-left ${
                      t.id === threadId ? 'text-shell-seal' : 'text-on-surface'
                    }`}
                  >
                    {/* 会话标题 */}
                    <p className="truncate text-title-sm">{t.title}</p>
                    {/* 最近一条预览 */}
                    <p className="truncate text-label-sm text-outline">{t.preview}</p>
                  </button>
                  {/* 删除会话 */}
                  <button
                    type="button"
                    onClick={() => removeThread.mutate(t.id)}
                    aria-label="删除会话"
                    title="删除会话"
                    className="flex size-8 shrink-0 items-center justify-center rounded-sm text-outline transition-colors hover:bg-destructive/10 hover:text-destructive"
                  >
                    <span aria-hidden className="material-symbols-outlined text-base">delete</span>
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {/* 消息区 */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-3">
          {messages.length === 0 && !streaming && (
            /* 空态：印字 + 两行引导 */
            <div className="flex h-full flex-col items-center justify-center text-center text-on-surface-variant">
              {/* 印字「匠」 */}
              <span aria-hidden className="mb-2 font-serif text-headline-lg text-outline">匠</span>
              {/* 引导一 */}
              <p className="text-body-sm">问句法、问词源、问仿说——</p>
              {/* 引导二 */}
              <p className="mt-1 text-label-sm">在播放页划词可直接带引用提问</p>
            </div>
          )}
          {messages.map((m) => (
            <div key={m.id} className={`mb-3 flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
              <div
                className={`max-w-[92%] rounded-[8px] px-3 py-2 text-body-sm ${
                  m.role === 'user' ? 'bg-primary-fixed/60 text-on-surface' : 'bg-surface-container-low'
                }`}
              >
                <MarkdownView source={m.contentMd} />
              </div>
            </div>
          ))}
          {/* 流式气泡 */}
          {streaming && (
            <div className="mb-3 flex flex-col items-start">
              <div className="max-w-[92%] rounded-[8px] bg-surface-container-low px-3 py-2 text-body-sm">
                {streamText ? (
                  <MarkdownView source={streamText} />
                ) : (
                  /* 尚无首字：运思占位 */
                  <span className="text-label-sm text-on-surface-variant">运思中…</span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 引用条（划词带入） */}
        {quote && (
          <div className="mx-4 mb-1 flex items-start gap-2 rounded-sm bg-surface-container-low px-3 py-2 text-label-md">
            {/* 引号图标 */}
            <span aria-hidden className="material-symbols-outlined text-base text-outline">format_quote</span>
            {/* 引用原文（最多两行） */}
            <p className="line-clamp-2 flex-1 italic text-on-surface">{quote}</p>
            {/* 移除引用钮 */}
            <button
              type="button"
              onClick={() => setQuote(null)}
              aria-label="移除引用"
              title="移除引用"
              className="text-outline transition-colors hover:text-on-surface"
            >
              <span className="material-symbols-outlined text-base">close</span>
            </button>
          </div>
        )}

        {/* 输入区 */}
        <div className="flex items-end gap-2 border-t border-surface-container-high px-3 py-2 pb-safe">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // 输入法合成中的 Enter 是「确认候选词」，不是发送（中文输入高频路径）
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder="问点什么…（Enter 发送）"
            rows={1}
            className={`${INPUT_CLS} max-h-32 min-h-10 flex-1 resize-none px-3 py-2 text-base`}
          />
          <button
            onClick={() => void send()}
            disabled={streaming || !input.trim()}
            className="flex size-10 shrink-0 items-center justify-center rounded-sm bg-shell-seal text-on-shell-seal transition-colors hover:bg-primary disabled:opacity-40"
            aria-label="发送"
          >
            <span className="material-symbols-outlined">{streaming ? 'hourglass_top' : 'send'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
