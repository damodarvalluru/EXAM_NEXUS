import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Bot, BookOpen, ExternalLink, Send, Sparkles, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  ASSISTANT_AUDIENCE_LABELS,
  type AssistantAskResponse,
  type AssistantKnowledgeResponse,
  type AssistantSourceRef,
} from '@examnexus/shared';
import { apiGet, apiPost } from '../../lib/api-client';
import { useAuth } from '../../features/auth/AuthProvider';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  sources?: AssistantSourceRef[];
  notice?: string | null;
  mode?: 'LLM' | 'KNOWLEDGE_SEARCH';
  error?: boolean;
}

const QUICK_PROMPTS = [
  'How do I verify a certificate?',
  'How do student result-access sessions work?',
  'How does proctoring review work?',
  'Help with login, MFA, or forgot password',
];

export function ExamNexusAssistant() {
  const { status, user } = useAuth();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [knowledge, setKnowledge] = useState<AssistantKnowledgeResponse | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    apiGet<AssistantKnowledgeResponse>('/assistant/knowledge', {
      signal: controller.signal,
      skipRefresh: true,
    })
      .then((data) => setKnowledge(data))
      .catch(() => {
        // Keep panel usable even if metadata lookup is temporarily unavailable
      });
    return () => controller.abort();
  }, [open, status, user?.id]);

  useEffect(() => {
    const handleOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ question?: string }>).detail;
      setOpen(true);
      if (detail?.question) {
        setInput(detail.question);
      }
    };
    window.addEventListener('examnexus:open-assistant', handleOpen);
    return () => window.removeEventListener('examnexus:open-assistant', handleOpen);
  }, []);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, open, sending]);

  const sendQuestion = async (raw: string) => {
    const question = raw.trim();
    if (!question || sending) return;
    setInput('');
    setMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: 'user', text: question },
    ]);
    setSending(true);
    try {
      const reply = await apiPost<AssistantAskResponse>(
        '/assistant/ask',
        { question },
        { skipRefresh: true },
      );
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: reply.answer,
          sources: reply.sources,
          notice: reply.notice,
          mode: reply.mode,
        },
      ]);
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          text: error instanceof Error
            ? error.message
            : 'The ExamNexus Assistant is temporarily unavailable. Please browse the Help Centre.',
          error: true,
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void sendQuestion(input);
  };

  const audienceLabel = knowledge
    ? ASSISTANT_AUDIENCE_LABELS[knowledge.audience]
    : user?.globalRole
      ? 'App Admin'
      : user?.tenantRoles?.includes('ORG_ADMIN')
        ? 'Organisation Admin'
        : user?.tenantId
          ? 'Organisation User'
          : 'Visitor';

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="assistant-fab"
        aria-label="Open ExamNexus AI Assistant"
      >
        <Sparkles size={17} aria-hidden="true" />
        <span className="hidden sm:inline">Ask AI</span>
      </button>
    );
  }

  return (
    <section
      className="assistant-panel"
      role="dialog"
      aria-label="ExamNexus AI Assistant"
    >
      <header className="flex items-center justify-between gap-2 border-b border-line bg-surface-2 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-brand/15 text-brand">
            <Bot size={18} />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-bold text-ink">ExamNexus Assistant</h2>
            <p className="truncate text-[11px] text-muted">
              {audienceLabel} ·{' '}
              {knowledge?.aiConfigured ? 'AI Powered' : 'Help Knowledge Search'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Link
            to="/help-centre"
            onClick={() => setOpen(false)}
            className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-ink"
            title="Open Help Centre"
            aria-label="Open Help Centre"
          >
            <BookOpen size={16} />
          </Link>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-ink"
            aria-label="Close ExamNexus Assistant"
          >
            <X size={16} />
          </button>
        </div>
      </header>

      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-3.5 text-sm">
        {knowledge && !knowledge.aiConfigured && (
          <div className="rounded-xl border border-line bg-surface-2 p-2.5 text-[11px] leading-5 text-muted">
            Grounded in official ExamNexus Help Centre documentation permitted for your role.
            Set <code className="font-mono">GEMINI_API_KEY</code> or{' '}
            <code className="font-mono">OPENAI_API_KEY</code> on the server to enable generative AI replies.
          </div>
        )}

        {messages.length === 0 ? (
          <div className="space-y-3 pt-1">
            <p className="text-xs leading-5 text-muted">
              Ask about ExamNexus workflows, examinations, results, certificates, or policies. Answers are strictly filtered for your role.
            </p>
            <div className="space-y-1.5">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void sendQuestion(prompt)}
                  className="block w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-left text-xs font-medium text-ink transition hover:border-brand/50 hover:bg-brand/5"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-2xl px-3.5 py-2.5 text-xs leading-5 ${
                msg.role === 'user'
                  ? 'ml-6 bg-brand text-on-brand'
                  : msg.error
                    ? 'mr-2 border border-danger/40 bg-danger/10 text-danger'
                    : 'mr-2 border border-line bg-surface-2 text-ink'
              }`}
            >
              <p className="whitespace-pre-wrap break-words">{msg.text}</p>
              {msg.notice && (
                <p className="mt-2 border-t border-line pt-1.5 text-[10px] text-muted">
                  {msg.notice}
                </p>
              )}
              {msg.sources && msg.sources.length > 0 && (
                <div className="mt-2 space-y-1 border-t border-line pt-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                    Sources
                  </p>
                  {msg.sources.map((src) => (
                    <div key={src.id} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate font-medium text-ink">{src.title}</span>
                      {src.linkPath && (
                        <Link
                          to={src.linkPath}
                          onClick={() => setOpen(false)}
                          className="inline-flex shrink-0 items-center gap-0.5 text-brand underline"
                        >
                          Open <ExternalLink size={10} />
                        </Link>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))
        )}

        {sending && (
          <p className="px-1 text-xs text-muted">Searching ExamNexus documentation…</p>
        )}
      </div>

      <form onSubmit={onSubmit} className="flex items-center gap-2 border-t border-line bg-surface p-2.5">
        <input
          className="input flex-1 text-xs"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Ask about ExamNexus…"
          aria-label="Question for ExamNexus Assistant"
          maxLength={1000}
        />
        <button
          type="submit"
          disabled={!input.trim() || sending}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand text-on-brand disabled:opacity-50"
          aria-label="Send question"
        >
          <Send size={15} />
        </button>
      </form>
    </section>
  );
}
