import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  BookOpenText,
  ExternalLink,
  KeyRound,
  Search,
  ShieldCheck,
  Sparkles,
  Award,
} from 'lucide-react';
import {
  ASSISTANT_AUDIENCE_LABELS,
  HELP_CATEGORY_LABELS,
  filterKnowledgeForRole,
  type AssistantKnowledgeResponse,
  type HelpCategory,
} from '@examnexus/shared';
import { apiGet } from '../../lib/api-client';
import { useAuth } from '../auth/AuthProvider';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, PageHeader } from '../../components/ui/DataState';

const CATEGORIES: Array<'ALL' | HelpCategory> = [
  'ALL',
  'GETTING_STARTED',
  'GUIDELINES',
  'EXAMINATIONS',
  'RESULTS_CERTIFICATES',
  'SECURITY_LOGIN',
  'ADMINISTRATION',
];

function openAssistantWithQuestion(question: string) {
  window.dispatchEvent(new CustomEvent('examnexus:open-assistant', { detail: { question } }));
}

export function StudentHelpCentrePage() {
  const { status, user } = useAuth();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'ALL' | HelpCategory>('ALL');

  const knowledgeQuery = useQuery({
    queryKey: ['assistant', 'knowledge', status, user?.id ?? 'anon'],
    queryFn: ({ signal }) =>
      apiGet<AssistantKnowledgeResponse>('/assistant/knowledge', { signal, skipRefresh: true }),
    staleTime: 60_000,
    retry: false,
  });

  // Fallback to PUBLIC knowledge if backend knowledge endpoint is momentarily unavailable
  const audience = knowledgeQuery.data?.audience ?? 'PUBLIC';
  const articles = knowledgeQuery.data?.articles ?? filterKnowledgeForRole('PUBLIC');
  const aiConfigured = Boolean(knowledgeQuery.data?.aiConfigured);

  const visibleArticles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return articles.filter((article) => {
      if (category !== 'ALL' && article.category !== category) return false;
      if (!q) return true;
      return (
        article.title.toLowerCase().includes(q) ||
        article.summary.toLowerCase().includes(q) ||
        article.content.toLowerCase().includes(q) ||
        article.keywords.some((kw) => kw.toLowerCase().includes(q))
      );
    });
  }, [articles, category, search]);

  return (
    <div className="mx-auto max-w-6xl space-y-6 py-4">
      <PageHeader
        title="ExamNexus Help Centre"
        subtitle="Role-aware Guidelines Book, examination instructions, security policies, certificate help, and AI assistant integration."
        action={
          <Button
            variant="secondary"
            onClick={() => openAssistantWithQuestion('How can I get started with ExamNexus?')}
          >
            <Sparkles size={15} className="mr-1.5 text-brand" />
            Ask AI Assistant
          </Button>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Link to="/guidelines" className="no-underline">
          <Card title="Guideline Book" className="h-full transition hover:border-brand/50">
            <p className="flex items-center gap-2 text-xs text-muted">
              <BookOpenText size={16} className="shrink-0 text-brand" />
              Complete source-backed procedures, controls, and governance.
            </p>
          </Card>
        </Link>
        <Link to="/instructions" className="no-underline">
          <Card title="Instructions" className="h-full transition hover:border-brand/50">
            <p className="flex items-center gap-2 text-xs text-muted">
              <ShieldCheck size={16} className="shrink-0 text-brand" />
              Examination-specific rules published by your organisation.
            </p>
          </Card>
        </Link>
        <Link to="/verify-certificate" className="no-underline">
          <Card title="Verify Certificate" className="h-full transition hover:border-brand/50">
            <p className="flex items-center gap-2 text-xs text-muted">
              <Award size={16} className="shrink-0 text-brand" />
              Check official ExamNexus seals and certificate validity.
            </p>
          </Card>
        </Link>
        <Link to="/password/forgot" className="no-underline">
          <Card title="Account Recovery" className="h-full transition hover:border-brand/50">
            <p className="flex items-center gap-2 text-xs text-muted">
              <KeyRound size={16} className="shrink-0 text-brand" />
              Forgot password email verification and sign-in assistance.
            </p>
          </Card>
        </Link>
      </div>

      <Card title="Search documentation" subtitle="Content is automatically filtered to match your permitted ExamNexus role.">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                className="input pl-9"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search guidelines, exams, result sessions, certificates, MFA…"
                aria-label="Search Help Centre"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="neutral">{ASSISTANT_AUDIENCE_LABELS[audience]}</Badge>
              <Badge tone={aiConfigured ? 'success' : 'neutral'}>
                {aiConfigured ? 'AI Assistant Active' : 'Knowledge Search Mode'}
              </Badge>
            </div>
          </div>

          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Help Centre categories">
            {CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={category === cat}
                onClick={() => setCategory(cat)}
                className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                  category === cat
                    ? 'border-brand bg-brand text-on-brand'
                    : 'border-line bg-surface-2 text-muted hover:border-brand/40 hover:text-ink'
                }`}
              >
                {cat === 'ALL' ? 'All permitted topics' : HELP_CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {visibleArticles.length === 0 ? (
        <EmptyState message="No Help Centre articles match your current search and category filter." />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {visibleArticles.map((article) => (
            <article
              key={article.id}
              className="instruction-item-box flex flex-col justify-between gap-4"
            >
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge tone="neutral">{HELP_CATEGORY_LABELS[article.category]}</Badge>
                </div>
                <h2 className="text-base font-semibold text-ink">{article.title}</h2>
                <p className="text-xs font-medium text-brand">{article.summary}</p>
                <p className="text-sm leading-6 text-muted">{article.content}</p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  {article.linkPath && (
                    <Link
                      to={article.linkPath}
                      className="inline-flex items-center gap-1 font-medium text-brand underline"
                    >
                      {article.linkLabel || 'Open page'} <ExternalLink size={12} />
                    </Link>
                  )}
                  {article.relatedPaths?.map((rel) => (
                    <Link
                      key={rel.path}
                      to={rel.path}
                      className="text-muted underline hover:text-ink"
                    >
                      {rel.label}
                    </Link>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => openAssistantWithQuestion(`Tell me more about ${article.title}`)}
                  className="inline-flex items-center gap-1 rounded-full border border-brand/30 bg-brand/5 px-2.5 py-1 text-[11px] font-semibold text-brand transition hover:bg-brand/15"
                >
                  <Sparkles size={12} /> Ask AI
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      <footer className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface-2 px-5 py-4 text-xs text-muted">
        <p>
          All Help Centre articles are directly synced with the ExamNexus AI Assistant knowledge base.
          Return to <Link to="/" className="text-brand underline">ExamNexus Home</Link>.
        </p>
        <p>Need generative AI answers? Configure <code className="font-mono">GEMINI_API_KEY</code> or <code className="font-mono">OPENAI_API_KEY</code> on the backend.</p>
      </footer>
    </div>
  );
}
