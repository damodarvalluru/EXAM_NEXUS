import {
  BadGatewayException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Difficulty, ERROR_CODES, QuestionType } from '@examnexus/shared';
import { OutboundHttpService } from '../../common/net/outbound-http.service';

export interface GenerateQuestionDraftsInput {
  topic: string;
  questionType: QuestionType;
  difficulty: Difficulty;
  count: number;
  marks: number;
  negativeMarks: number;
  instructions?: string;
}

export interface GeneratedQuestionDraft {
  type: QuestionType;
  difficulty: Difficulty;
  prompt: string;
  marks: number;
  negativeMarks: number;
  explanation: string;
  tags: string[];
  options: Array<{ label: string; content: string; isCorrect: boolean; position: number }>;
  requiresFacultyReview: true;
}

export interface GenerateQuestionDraftsResponse {
  provider: 'GEMINI' | 'OPENAI_COMPATIBLE';
  model: string;
  requiresFacultyReview: true;
  drafts: GeneratedQuestionDraft[];
}

const OBJECTIVE_TYPES = new Set<QuestionType>([
  QuestionType.SINGLE_CHOICE,
  QuestionType.MULTIPLE_CHOICE,
  QuestionType.TRUE_FALSE,
  QuestionType.FILL_BLANK,
]);

function extractJsonArray(rawText: string): unknown[] {
  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) {
    throw new BadGatewayException({
      code: ERROR_CODES.EXTERNAL_SERVICE_ERROR,
      message: 'AI provider did not return a valid JSON array of question drafts.',
    });
  }
  const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
  if (!Array.isArray(parsed)) {
    throw new BadGatewayException({
      code: ERROR_CODES.EXTERNAL_SERVICE_ERROR,
      message: 'AI provider response must be a JSON array.',
    });
  }
  return parsed;
}

/**
 * Generates unreviewed DRAFT questions through a real configured LLM provider
 * (Gemini or OpenAI-compatible). Never fabricates placeholder questions and
 * never writes to the database: faculty must inspect, edit, and explicitly
 * approve drafts before saving them into a question bank.
 */
@Injectable()
export class AiQuestionGeneratorService {
  constructor(
    private readonly config: ConfigService,
    private readonly http: OutboundHttpService,
  ) {}

  isConfigured(): boolean {
    return Boolean(
      this.config.get<string>('ai.geminiApiKey') || this.config.get<string>('ai.openAiApiKey'),
    );
  }

  async generateDrafts(input: GenerateQuestionDraftsInput): Promise<GenerateQuestionDraftsResponse> {
    const geminiApiKey = this.config.get<string>('ai.geminiApiKey') ?? '';
    const openAiApiKey = this.config.get<string>('ai.openAiApiKey') ?? '';

    if (!geminiApiKey && !openAiApiKey) {
      throw new ServiceUnavailableException({
        code: ERROR_CODES.SERVICE_UNAVAILABLE,
        message:
          'AI question generation requires GEMINI_API_KEY or OPENAI_API_KEY to be configured on the backend server. No placeholder questions were generated.',
      });
    }

    const prompt = this.buildPrompt(input);
    if (geminiApiKey) {
      const model = this.config.get<string>('ai.geminiModel') ?? 'gemini-2.0-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
      const res = await this.http.request({
        url,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.4 },
        }),
      });
      if (!res.ok) {
        throw new BadGatewayException({
          code: ERROR_CODES.EXTERNAL_SERVICE_ERROR,
          message: `Gemini API returned HTTP ${res.status}. Verify GEMINI_API_KEY and quota.`,
        });
      }
      const data = JSON.parse(res.body) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      return {
        provider: 'GEMINI',
        model,
        requiresFacultyReview: true,
        drafts: this.normalizeDrafts(extractJsonArray(text), input),
      };
    }

    const model = this.config.get<string>('ai.openAiModel') ?? 'gpt-4o-mini';
    const baseUrl = (this.config.get<string>('ai.openAiBaseUrl') ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
    const res = await this.http.request({
      url: `${baseUrl}/chat/completions`,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${openAiApiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        messages: [
          {
            role: 'system',
            content: 'You are an academic exam author. Return ONLY a valid JSON array with no markdown.',
          },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res.ok) {
      throw new BadGatewayException({
        code: ERROR_CODES.EXTERNAL_SERVICE_ERROR,
        message: `OpenAI-compatible API returned HTTP ${res.status}. Verify OPENAI_API_KEY and model configuration.`,
      });
    }
    const data = JSON.parse(res.body) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content ?? '';
    return {
      provider: 'OPENAI_COMPATIBLE',
      model,
      requiresFacultyReview: true,
      drafts: this.normalizeDrafts(extractJsonArray(text), input),
    };
  }

  private buildPrompt(input: GenerateQuestionDraftsInput): string {
    const isObj = OBJECTIVE_TYPES.has(input.questionType);
    const optionGuidance = input.questionType === QuestionType.TRUE_FALSE
      ? 'Each item must have exactly 2 options: A="True", B="False", with exactly one isCorrect=true.'
      : input.questionType === QuestionType.FILL_BLANK
        ? 'Each item must have exactly 1 option containing the expected short exact answer with isCorrect=true.'
        : input.questionType === QuestionType.MULTIPLE_CHOICE
          ? 'Each item must have 4 options (A-D) with 2 or more isCorrect=true.'
          : isObj
            ? 'Each item must have 4 options (A-D) with exactly one isCorrect=true.'
            : 'Descriptive/practical question: set options to [].';

    return [
      `Generate ${input.count} distinct ${input.difficulty} difficulty ${input.questionType} exam question(s) on the topic: "${input.topic}".`,
      optionGuidance,
      input.instructions ? `Additional instructions: ${input.instructions}` : '',
      'Return strictly a JSON array where each object has shape:',
      '{"prompt":"string","explanation":"string","tags":["string"],"options":[{"label":"A","content":"string","isCorrect":false}]}',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private normalizeDrafts(raw: unknown[], input: GenerateQuestionDraftsInput): GeneratedQuestionDraft[] {
    const drafts: GeneratedQuestionDraft[] = [];
    for (const item of raw.slice(0, input.count)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim() : '';
      if (!prompt) continue;
      const explanation = typeof obj.explanation === 'string' ? obj.explanation.trim() : '';
      const tags = Array.isArray(obj.tags)
        ? obj.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim())
        : [input.topic];
      const rawOptions = Array.isArray(obj.options) ? obj.options : [];
      const options = rawOptions
        .filter((opt): opt is Record<string, unknown> => Boolean(opt && typeof opt === 'object'))
        .map((opt, idx) => ({
          label: typeof opt.label === 'string' && opt.label.trim() ? opt.label.trim() : String.fromCharCode(65 + idx),
          content: typeof opt.content === 'string' ? opt.content.trim() : '',
          isCorrect: Boolean(opt.isCorrect),
          position: idx,
        }))
        .filter((opt) => opt.content.length > 0);

      drafts.push({
        type: input.questionType,
        difficulty: input.difficulty,
        prompt,
        marks: input.marks,
        negativeMarks: input.negativeMarks,
        explanation,
        tags,
        options,
        requiresFacultyReview: true,
      });
    }
    if (!drafts.length) {
      throw new BadGatewayException({
        code: ERROR_CODES.EXTERNAL_SERVICE_ERROR,
        message: 'AI provider returned no usable question drafts.',
      });
    }
    return drafts;
  }
}
