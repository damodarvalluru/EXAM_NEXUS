import { ServiceUnavailableException } from '@nestjs/common';
import { Difficulty, QuestionType } from '@examnexus/shared';
import { AiQuestionGeneratorService } from './ai-question-generator.service';

describe('AiQuestionGeneratorService', () => {
  const makeConfig = (values: Record<string, string>) => ({
    get: (key: string) => values[key] ?? '',
  });

  it('refuses to fabricate placeholder questions when no provider key is configured', async () => {
    const http = { request: jest.fn() };
    const service = new AiQuestionGeneratorService(makeConfig({}) as never, http as never);

    expect(service.isConfigured()).toBe(false);
    await expect(
      service.generateDrafts({
        topic: 'Operating Systems',
        questionType: QuestionType.SINGLE_CHOICE,
        difficulty: Difficulty.MEDIUM,
        count: 2,
        marks: 1,
        negativeMarks: 0,
      }),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(http.request).not.toHaveBeenCalled();
  });

  it('parses Gemini drafts and always marks them requiresFacultyReview=true', async () => {
    const payload = JSON.stringify([
      {
        prompt: 'Which scheduling algorithm can cause starvation?',
        explanation: 'Priority scheduling may starve low-priority processes without aging.',
        tags: ['scheduling'],
        options: [
          { label: 'A', content: 'Round Robin', isCorrect: false },
          { label: 'B', content: 'Priority Scheduling', isCorrect: true },
        ],
      },
    ]);
    const http = {
      request: jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        body: JSON.stringify({
          candidates: [{ content: { parts: [{ text: payload }] } }],
        }),
        latencyMs: 42,
      }),
    };
    const service = new AiQuestionGeneratorService(
      makeConfig({ 'ai.geminiApiKey': 'test-key', 'ai.geminiModel': 'gemini-2.0-flash' }) as never,
      http as never,
    );

    expect(service.isConfigured()).toBe(true);
    const result = await service.generateDrafts({
      topic: 'Scheduling',
      questionType: QuestionType.SINGLE_CHOICE,
      difficulty: Difficulty.EASY,
      count: 1,
      marks: 2,
      negativeMarks: 0.5,
    });
    expect(result.provider).toBe('GEMINI');
    expect(result.requiresFacultyReview).toBe(true);
    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0]).toMatchObject({
      type: QuestionType.SINGLE_CHOICE,
      difficulty: Difficulty.EASY,
      marks: 2,
      negativeMarks: 0.5,
      requiresFacultyReview: true,
    });
  });
});
