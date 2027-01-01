import { BadRequestException } from '@nestjs/common';
import { AssistantService } from './assistant.service';

describe('AssistantService', () => {
  function buildService(options?: {
    geminiApiKey?: string;
    openAiApiKey?: string;
    principal?: Record<string, unknown>;
    httpResult?: { ok: boolean; status: number; body: string };
  }) {
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'ai.geminiApiKey') return options?.geminiApiKey ?? '';
        if (key === 'ai.openAiApiKey') return options?.openAiApiKey ?? '';
        if (key === 'ai.geminiModel') return 'gemini-2.0-flash';
        if (key === 'ai.openAiModel') return 'gpt-4o-mini';
        if (key === 'ai.openAiBaseUrl') return 'https://api.openai.com/v1';
        return undefined;
      }),
    };
    const http = {
      request: jest.fn().mockResolvedValue(
        options?.httpResult ?? { ok: false, status: 500, body: '{}' },
      ),
    };
    const rateLimit = { consume: jest.fn() };
    const tokenService = options?.principal
      ? { verifyAccess: jest.fn().mockResolvedValue({ sub: 'u1' }) }
      : undefined;
    const principalService = options?.principal
      ? { resolve: jest.fn().mockResolvedValue(options.principal) }
      : undefined;

    return {
      service: new AssistantService(
        config as never,
        http as never,
        rateLimit as never,
        tokenService as never,
        principalService as never,
      ),
      http,
    };
  }

  it('returns honest KNOWLEDGE_SEARCH mode and hides admin-only articles from PUBLIC callers', async () => {
    const { service } = buildService();
    const knowledge = await service.getKnowledge(undefined);
    expect(knowledge.audience).toBe('PUBLIC');
    expect(knowledge.aiConfigured).toBe(false);
    expect(knowledge.mode).toBe('KNOWLEDGE_SEARCH');
    expect(knowledge.articles.some((a) => a.id === 'app-admin-org-lifecycle')).toBe(false);
    expect(knowledge.articles.some((a) => a.id === 'org-admin-result-sessions-guide')).toBe(false);
    expect(knowledge.articles.some((a) => a.id === 'certificates-stamp-verification')).toBe(true);
  });

  it('exposes APP_ADMIN articles only when verified JWT resolves to platform admin', async () => {
    const { service } = buildService({
      principal: {
        userId: 'sa-1',
        email: 'admin@example.com',
        tenantId: null,
        globalRoles: ['SUPER_ADMIN'],
        tenantRoles: [],
        permissions: ['*'],
        sessionId: 's1',
        authMethod: 'PIN',
        stepUpVerifiedAt: null,
      },
    });
    const knowledge = await service.getKnowledge('Bearer valid-token');
    expect(knowledge.audience).toBe('APP_ADMIN');
    expect(knowledge.articles.some((a) => a.id === 'app-admin-org-lifecycle')).toBe(true);
    expect(knowledge.articles.some((a) => a.id === 'app-admin-user-restrictions')).toBe(true);
  });

  it('prevents STUDENT callers from receiving ORG_ADMIN or APP_ADMIN excerpts when asking', async () => {
    const { service } = buildService({
      principal: {
        userId: 'st-1',
        email: 'student@example.com',
        tenantId: 't1',
        globalRoles: [],
        tenantRoles: ['CANDIDATE'],
        permissions: [],
        sessionId: 's2',
        authMethod: 'PASSWORD',
        stepUpVerifiedAt: null,
      },
    });
    const reply = await service.ask('How do I blacklist user or create result session 7 days quota?', 'Bearer token');
    expect(reply.audience).toBe('STUDENT');
    expect(reply.mode).toBe('KNOWLEDGE_SEARCH');
    expect(reply.sources.some((s) => s.id === 'app-admin-user-restrictions')).toBe(false);
    expect(reply.sources.some((s) => s.id === 'org-admin-result-sessions-guide')).toBe(false);
    expect(reply.notice).toMatch(/GEMINI_API_KEY/i);
  });

  it('uses Gemini LLM when configured and falls back honestly on HTTP error', async () => {
    const okService = buildService({
      geminiApiKey: 'test-key',
      httpResult: {
        ok: true,
        status: 200,
        body: JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Certificates carry the official ExamNexus stamp.' }] } }],
        }),
      },
    });
    const llmReply = await okService.service.ask('Tell me about certificate stamp', undefined);
    expect(llmReply.mode).toBe('LLM');
    expect(llmReply.provider).toBe('GEMINI');
    expect(llmReply.answer).toContain('official ExamNexus stamp');

    const failService = buildService({
      geminiApiKey: 'bad-key',
      httpResult: { ok: false, status: 403, body: 'Forbidden' },
    });
    const fallbackReply = await failService.service.ask('certificate stamp', undefined);
    expect(fallbackReply.mode).toBe('KNOWLEDGE_SEARCH');
    expect(fallbackReply.notice).toContain('HTTP 403');
  });

  it('rejects empty or oversized questions', async () => {
    const { service } = buildService();
    await expect(service.ask('   ', undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.ask('a'.repeat(1001), undefined)).rejects.toBeInstanceOf(BadRequestException);
  });
});
