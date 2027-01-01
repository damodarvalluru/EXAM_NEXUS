import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ASSISTANT_AUDIENCE_LABELS,
  ERROR_CODES,
  filterKnowledgeForRole,
  searchKnowledge,
  type AssistantAskResponse,
  type AssistantAudience,
  type AssistantKnowledgeResponse,
  type AssistantSourceRef,
  type HelpArticle,
} from '@examnexus/shared';
import { OutboundHttpService } from '../../common/net/outbound-http.service';
import { RateLimitService } from '../../common/services/rate-limit.service';
import { PrincipalService } from '../auth/principal.service';
import { TokenService } from '../auth/token.service';

@Injectable()
export class AssistantService {
  constructor(
    private readonly config: ConfigService,
    private readonly http: OutboundHttpService,
    private readonly rateLimit: RateLimitService,
    @Optional() private readonly tokenService?: TokenService,
    @Optional() private readonly principalService?: PrincipalService,
  ) {}

  private getAiProvider(): 'GEMINI' | 'OPENAI_COMPATIBLE' | null {
    if (this.config.get<string>('ai.geminiApiKey')) return 'GEMINI';
    if (this.config.get<string>('ai.openAiApiKey')) return 'OPENAI_COMPATIBLE';
    return null;
  }

  /**
   * Resolves caller audience strictly from a verified server-side JWT.
   * Never trusts client-supplied role hints. Invalid/missing tokens fall back to PUBLIC.
   */
  async resolveAudience(authHeader: string | undefined): Promise<AssistantAudience> {
    if (!authHeader || !authHeader.startsWith('Bearer ') || !this.tokenService || !this.principalService) {
      return 'PUBLIC';
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) return 'PUBLIC';
    try {
      const payload = await this.tokenService.verifyAccess(token);
      const principal = await this.principalService.resolve(payload);
      if (
        !principal.tenantId &&
        principal.globalRoles.some((role) =>
          role === 'SUPER_ADMIN' || role === 'PLATFORM_STAFF' || role === 'AUDITOR',
        )
      ) {
        return 'APP_ADMIN';
      }
      if (principal.tenantRoles.includes('ORG_ADMIN')) {
        return 'ORG_ADMIN';
      }
      if (
        principal.tenantRoles.includes('CANDIDATE') &&
        principal.tenantRoles.every((role) => role === 'CANDIDATE')
      ) {
        return 'STUDENT';
      }
      if (principal.tenantId) {
        return 'ORG_STAFF';
      }
      return 'PUBLIC';
    } catch {
      return 'PUBLIC';
    }
  }

  async getKnowledge(authHeader: string | undefined): Promise<AssistantKnowledgeResponse> {
    const audience = await this.resolveAudience(authHeader);
    const provider = this.getAiProvider();
    return {
      audience,
      aiConfigured: Boolean(provider),
      provider,
      mode: provider ? 'LLM' : 'KNOWLEDGE_SEARCH',
      articles: filterKnowledgeForRole(audience),
    };
  }

  private toSources(articles: HelpArticle[]): AssistantSourceRef[] {
    return articles.map((article) => ({
      id: article.id,
      title: article.title,
      category: article.category,
      summary: article.summary,
      linkLabel: article.linkLabel,
      linkPath: article.linkPath,
    }));
  }

  private buildKnowledgeFallback(
    audience: AssistantAudience,
    matched: HelpArticle[],
    notice: string,
  ): AssistantAskResponse {
    if (matched.length === 0) {
      return {
        audience,
        mode: 'KNOWLEDGE_SEARCH',
        provider: this.getAiProvider(),
        answer: `No permitted ExamNexus Help Centre articles matched your question for the ${ASSISTANT_AUDIENCE_LABELS[audience]} role. Try browsing the Help Centre categories or asking about login, examinations, results, certificates, or guidelines.`,
        sources: [],
        notice,
      };
    }

    const lines = matched.slice(0, 3).map(
      (article, idx) => `${idx + 1}. ${article.title}: ${article.content}`,
    );
    return {
      audience,
      mode: 'KNOWLEDGE_SEARCH',
      provider: this.getAiProvider(),
      answer: [
        `Based on the ExamNexus Help Centre documentation permitted for ${ASSISTANT_AUDIENCE_LABELS[audience]}:`,
        '',
        ...lines,
      ].join('\n'),
      sources: this.toSources(matched),
      notice,
    };
  }

  async ask(
    question: string,
    authHeader: string | undefined,
    clientIp = 'unknown',
  ): Promise<AssistantAskResponse> {
    await this.rateLimit.consume('assistant-ask', clientIp, 30, 600);
    const trimmed = question.trim();
    if (!trimmed) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Please enter a question for the ExamNexus Assistant.',
      });
    }
    if (trimmed.length > 1000) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Questions must be 1,000 characters or fewer.',
      });
    }

    const audience = await this.resolveAudience(authHeader);
    const matched = searchKnowledge(audience, trimmed, 5);
    const provider = this.getAiProvider();

    if (!provider) {
      return this.buildKnowledgeFallback(
        audience,
        matched,
        'Live generative AI is not enabled yet because GEMINI_API_KEY or OPENAI_API_KEY is not configured on the backend server. Showing verified excerpts directly from the ExamNexus Help Centre.',
      );
    }

    const contextText = matched.length
      ? matched
          .map(
            (article, idx) =>
              `[${idx + 1}] ${article.title} (${article.category})\n${article.content}`,
          )
          .join('\n\n')
      : 'No matching documentation excerpts were found for this role.';

    const systemInstruction = [
      `You are the official ExamNexus Help Assistant.`,
      `The authenticated user's permitted role is: ${ASSISTANT_AUDIENCE_LABELS[audience]} (${audience}).`,
      `Answer ONLY using the grounded ExamNexus documentation excerpts below.`,
      `NEVER reveal admin-only, organisation-admin-only, or privileged instructions not present in the excerpts.`,
      `NEVER claim to perform actions, modify database records, reset passwords, or access personal data.`,
      `If the excerpts do not cover the question, state clearly that this information is not available in the user's permitted ExamNexus Help Centre documentation.`,
    ].join('\n');

    const userPrompt = `Documentation excerpts:\n${contextText}\n\nUser question:\n${trimmed}`;

    try {
      if (provider === 'GEMINI') {
        const apiKey = this.config.get<string>('ai.geminiApiKey') ?? '';
        const model = this.config.get<string>('ai.geminiModel') ?? 'gemini-2.0-flash';
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await this.http.request({
          url,
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemInstruction }] },
            contents: [{ parts: [{ text: userPrompt }] }],
            generationConfig: { temperature: 0.2, maxOutputTokens: 600 },
          }),
        });
        if (!res.ok) {
          return this.buildKnowledgeFallback(
            audience,
            matched,
            `The configured AI service (Gemini) returned HTTP ${res.status}. Showing verified Help Centre excerpts instead.`,
          );
        }
        const data = JSON.parse(res.body) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (!text) {
          return this.buildKnowledgeFallback(
            audience,
            matched,
            'The AI service returned an empty response. Showing verified Help Centre excerpts instead.',
          );
        }
        return {
          audience,
          mode: 'LLM',
          provider: 'GEMINI',
          answer: text,
          sources: this.toSources(matched),
          notice: null,
        };
      }

      const apiKey = this.config.get<string>('ai.openAiApiKey') ?? '';
      const model = this.config.get<string>('ai.openAiModel') ?? 'gpt-4o-mini';
      const baseUrl = (this.config.get<string>('ai.openAiBaseUrl') ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
      const res = await this.http.request({
        url: `${baseUrl}/chat/completions`,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: 600,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!res.ok) {
        return this.buildKnowledgeFallback(
          audience,
          matched,
          `The configured AI service returned HTTP ${res.status}. Showing verified Help Centre excerpts instead.`,
        );
      }
      const data = JSON.parse(res.body) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content?.trim();
      if (!text) {
        return this.buildKnowledgeFallback(
          audience,
          matched,
          'The AI service returned an empty response. Showing verified Help Centre excerpts instead.',
        );
      }
      return {
        audience,
        mode: 'LLM',
        provider: 'OPENAI_COMPATIBLE',
        answer: text,
        sources: this.toSources(matched),
        notice: null,
      };
    } catch {
      return this.buildKnowledgeFallback(
        audience,
        matched,
        'The AI service is temporarily unreachable. Showing verified Help Centre excerpts instead.',
      );
    }
  }
}
