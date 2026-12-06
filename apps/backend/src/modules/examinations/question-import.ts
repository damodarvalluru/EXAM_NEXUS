import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import {
  Difficulty,
  QuestionType,
  type QuestionImportPreview,
  type QuestionImportPreviewItem,
} from '@examnexus/shared';
import { parseCsv } from '../integrations/csv';

const VALID_TYPES = new Set<string>(Object.values(QuestionType));
const VALID_DIFFICULTIES = new Set<string>(Object.values(Difficulty));

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text.trim();
    if (Array.isArray(obj.richText)) {
      return obj.richText.map((part) => String((part as { text?: unknown }).text ?? '')).join('').trim();
    }
    if ('result' in obj && obj.result !== undefined) return cellToString(obj.result);
  }
  return String(value).trim();
}

function normalizeQuestionType(raw: string | undefined, optionCount: number, correctTokens: string[]): QuestionType {
  const upper = (raw ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (upper === 'MCQ' || upper === 'SINGLE' || upper === 'SCQ') return QuestionType.SINGLE_CHOICE;
  if (upper === 'MSQ' || upper === 'MULTI' || upper === 'MULTIPLE') return QuestionType.MULTIPLE_CHOICE;
  if (upper === 'TF' || upper === 'TRUEFALSE' || upper === 'BOOLEAN') return QuestionType.TRUE_FALSE;
  if (upper === 'FILL' || upper === 'FILL_IN_THE_BLANK' || upper === 'BLANK') return QuestionType.FILL_BLANK;
  if (upper === 'SUBJECTIVE' || upper === 'SHORT') return QuestionType.SHORT_ANSWER;
  if (upper === 'LONG' || upper === 'DESCRIPTIVE') return QuestionType.LONG_ANSWER;
  if (VALID_TYPES.has(upper)) return upper as QuestionType;
  if (correctTokens.length > 1) return QuestionType.MULTIPLE_CHOICE;
  if (optionCount === 0 && correctTokens.length === 1) return QuestionType.FILL_BLANK;
  if (optionCount === 0) return QuestionType.SHORT_ANSWER;
  return QuestionType.SINGLE_CHOICE;
}

function normalizeDifficulty(raw: string | undefined): Difficulty {
  const upper = (raw ?? '').trim().toUpperCase();
  if (VALID_DIFFICULTIES.has(upper)) return upper as Difficulty;
  return Difficulty.MEDIUM;
}

function parseMarks(raw: string | number | undefined, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const num = Number(String(raw ?? '').trim());
  return Number.isFinite(num) ? num : fallback;
}

function parseTags(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((item) => String(item).trim()).filter(Boolean);
  if (typeof raw === 'string') return raw.split(/[,;|]/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function validateQuestionItem(item: Omit<QuestionImportPreviewItem, 'valid' | 'errors'>): QuestionImportPreviewItem {
  const errors: string[] = [];
  if (!item.prompt.trim()) errors.push('Question prompt is required');
  if (!Number.isFinite(item.marks) || item.marks <= 0) errors.push('Marks must be greater than 0');
  if (!Number.isFinite(item.negativeMarks) || item.negativeMarks < 0) errors.push('Negative marks cannot be negative');

  const objective = new Set<QuestionType>([
    QuestionType.SINGLE_CHOICE,
    QuestionType.MULTIPLE_CHOICE,
    QuestionType.TRUE_FALSE,
    QuestionType.FILL_BLANK,
  ]);

  let options = [...item.options];
  if (item.type === QuestionType.TRUE_FALSE && options.length === 0) {
    options = [
      { label: 'A', content: 'True', isCorrect: true, position: 0 },
      { label: 'B', content: 'False', isCorrect: false, position: 1 },
    ];
  }

  if (objective.has(item.type)) {
    if (item.type === QuestionType.FILL_BLANK) {
      if (!options.some((opt) => opt.isCorrect && opt.content.trim())) {
        errors.push('FILL_BLANK question requires a non-empty expected answer');
      }
    } else {
      if (options.length < 2) errors.push('Objective question requires at least 2 options');
      if (options.some((opt) => !opt.content.trim())) errors.push('All options must have non-empty content');
      if (!options.some((opt) => opt.isCorrect)) errors.push('At least one option must be marked correct');
    }
  }

  return { ...item, options, valid: errors.length === 0, errors };
}

function resolveCorrectTokens(rawAnswer: string): string[] {
  if (!rawAnswer.trim()) return [];
  return rawAnswer
    .split(/[,;|/]/)
    .map((token) => token.trim())
    .filter(Boolean);
}

function applyCorrectTokens(
  options: Array<{ label: string; content: string; isCorrect: boolean; position: number }>,
  tokens: string[],
): Array<{ label: string; content: string; isCorrect: boolean; position: number }> {
  if (!tokens.length) return options;
  const normTokens = new Set(tokens.map((t) => t.toLowerCase()));
  return options.map((opt) => {
    const labelMatch = normTokens.has(opt.label.toLowerCase());
    const contentMatch = normTokens.has(opt.content.toLowerCase());
    return { ...opt, isCorrect: opt.isCorrect || labelMatch || contentMatch };
  });
}

function rowObjectToQuestion(rowNumber: number, row: Record<string, string>): QuestionImportPreviewItem {
  const get = (...keys: string[]): string => {
    for (const key of keys) {
      for (const [col, val] of Object.entries(row)) {
        const norm = col.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (norm === key && val.trim()) return val.trim();
      }
    }
    return '';
  };

  const prompt = get('prompt', 'question', 'questiontext', 'title', 'stem');
  const rawAnswer = get('correctanswer', 'correct', 'answer', 'ans', 'correctoption', 'expectedanswer');
  const correctTokens = resolveCorrectTokens(rawAnswer);

  const optionLetters = ['A', 'B', 'C', 'D', 'E', 'F'];
  const options: Array<{ label: string; content: string; isCorrect: boolean; position: number }> = [];

  for (const [idx, letter] of optionLetters.entries()) {
    const lower = letter.toLowerCase();
    const content = get(`option${lower}`, `opt${lower}`, lower, `choice${lower}`);
    if (content) {
      options.push({ label: letter, content, isCorrect: false, position: idx });
    }
  }

  if (options.length === 0) {
    const packedOptions = get('options', 'choices');
    if (packedOptions) {
      packedOptions
        .split(/\s*\|\s*|\s*;\s*/)
        .map((part) => part.trim())
        .filter(Boolean)
        .forEach((content, idx) => {
          options.push({ label: String.fromCharCode(65 + idx), content, isCorrect: false, position: idx });
        });
    }
  }

  const rawType = get('type', 'questiontype');
  const type = normalizeQuestionType(rawType, options.length, correctTokens);

  let finalOptions = options;
  if (type === QuestionType.TRUE_FALSE && finalOptions.length === 0) {
    finalOptions = [
      { label: 'A', content: 'True', isCorrect: false, position: 0 },
      { label: 'B', content: 'False', isCorrect: false, position: 1 },
    ];
  }
  if (type === QuestionType.FILL_BLANK && finalOptions.length === 0 && rawAnswer) {
    finalOptions = [{ label: 'A', content: rawAnswer, isCorrect: true, position: 0 }];
  } else {
    finalOptions = applyCorrectTokens(finalOptions, correctTokens);
  }

  const marks = parseMarks(get('marks', 'points', 'score'), 1);
  const negativeMarks = parseMarks(get('negativemarks', 'negative', 'penalty'), 0);
  const difficulty = normalizeDifficulty(get('difficulty', 'level'));
  const explanation = get('explanation', 'rationale', 'solution') || undefined;
  const tags = parseTags(get('tags', 'subject', 'topic', 'category'));

  return validateQuestionItem({
    row: rowNumber,
    type,
    prompt,
    marks,
    negativeMarks,
    difficulty,
    explanation,
    tags,
    options: finalOptions,
  });
}

function parseStructuredTextQuestions(rawText: string): QuestionImportPreviewItem[] {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim());

  const questionStartRe = /^(?:Q(?:uestion)?\s*\d+[:.)\-]|\d+[:.)])\s+(.+)$/i;
  const optionRe = /^(?:\(?([A-Fa-f])\)?[.)\]:-]\s+)(.+)$/;
  const answerRe = /^(?:ANSWER|ANS|CORRECT(?:\s*ANSWER)?)\s*[:\-]\s*(.+)$/i;
  const marksRe = /^(?:MARKS?|POINTS?|SCORE)\s*[:\-]\s*(\d+(?:\.\d+)?)$/i;
  const negRe = /^(?:NEGATIVE(?:\s*MARKS?)?|PENALTY)\s*[:\-]\s*(\d+(?:\.\d+)?)$/i;
  const typeRe = /^(?:TYPE|QUESTION\s*TYPE)\s*[:\-]\s*(.+)$/i;
  const diffRe = /^(?:DIFFICULTY|LEVEL)\s*[:\-]\s*(.+)$/i;
  const expRe = /^(?:EXPLANATION|SOLUTION|RATIONALE)\s*[:\-]\s*(.+)$/i;
  const tagRe = /^(?:SUBJECT|TOPIC|TAGS?|CATEGORY)\s*[:\-]\s*(.+)$/i;
  const inlineMarksRe = /\[(?:Marks?|Pts?)\s*:\s*(\d+(?:\.\d+)?)\]/i;

  const isOptionOrMetaLine = (line: string): boolean =>
    optionRe.test(line) ||
    answerRe.test(line) ||
    marksRe.test(line) ||
    negRe.test(line) ||
    typeRe.test(line) ||
    diffRe.test(line) ||
    expRe.test(line) ||
    tagRe.test(line);

  const blocks: string[][] = [];
  let current: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^[-=]{3,}$/.test(line)) {
      if (current.length) {
        blocks.push(current);
        current = [];
      }
      continue;
    }
    if (!line) {
      let nextIdx = i + 1;
      let blankCount = 1;
      while (nextIdx < lines.length && !lines[nextIdx]) {
        blankCount += 1;
        nextIdx += 1;
      }
      if (nextIdx >= lines.length) {
        break;
      }
      const nextLine = lines[nextIdx]!;
      // Word (.docx via mammoth) puts blank lines between paragraphs; keep options/meta attached to the question.
      if (!isOptionOrMetaLine(nextLine)) {
        const hasBody = current.some((entry) => optionRe.test(entry) || answerRe.test(entry));
        if (current.length && (questionStartRe.test(nextLine) || hasBody || blankCount >= 2)) {
          blocks.push(current);
          current = [];
        }
      }
      i = nextIdx - 1;
      continue;
    }
    if (questionStartRe.test(line) && current.length) {
      blocks.push(current);
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length) blocks.push(current);

  const items: QuestionImportPreviewItem[] = [];
  blocks.forEach((block, index) => {
    const promptLines: string[] = [];
    const options: Array<{ label: string; content: string; isCorrect: boolean; position: number }> = [];
    let rawAnswer = '';
    let marks = 1;
    let negativeMarks = 0;
    let rawType = '';
    let rawDiff = '';
    let explanation: string | undefined;
    let tags: string[] = [];

    for (const rawLine of block) {
      let line = rawLine;
      const inlineMarks = line.match(inlineMarksRe);
      if (inlineMarks) {
        marks = parseMarks(inlineMarks[1], marks);
        line = line.replace(inlineMarksRe, '').trim();
      }

      if (answerRe.test(line)) {
        rawAnswer = line.match(answerRe)![1]!.trim();
        continue;
      }
      if (marksRe.test(line)) {
        marks = parseMarks(line.match(marksRe)![1], marks);
        continue;
      }
      if (negRe.test(line)) {
        negativeMarks = parseMarks(line.match(negRe)![1], negativeMarks);
        continue;
      }
      if (typeRe.test(line)) {
        rawType = line.match(typeRe)![1]!.trim();
        continue;
      }
      if (diffRe.test(line)) {
        rawDiff = line.match(diffRe)![1]!.trim();
        continue;
      }
      if (expRe.test(line)) {
        explanation = line.match(expRe)![1]!.trim();
        continue;
      }
      if (tagRe.test(line)) {
        tags = parseTags(line.match(tagRe)![1]);
        continue;
      }

      const optMatch = line.match(optionRe);
      if (optMatch) {
        let content = optMatch[2]!.trim();
        let isCorrect = false;
        if (/\*+$/.test(content) || /\(correct\)$/i.test(content)) {
          isCorrect = true;
          content = content.replace(/\*+$/, '').replace(/\(correct\)$/i, '').trim();
        }
        options.push({
          label: optMatch[1]!.toUpperCase(),
          content,
          isCorrect,
          position: options.length,
        });
        continue;
      }

      const qStart = line.match(questionStartRe);
      promptLines.push(qStart ? qStart[1]!.trim() : line);
    }

    const prompt = promptLines.join(' ').trim();
    if (!prompt && options.length === 0) return;

    const tokens = resolveCorrectTokens(rawAnswer);
    const type = normalizeQuestionType(rawType, options.length, tokens);
    let finalOptions = options;
    if (type === QuestionType.TRUE_FALSE && finalOptions.length === 0) {
      finalOptions = [
        { label: 'A', content: 'True', isCorrect: false, position: 0 },
        { label: 'B', content: 'False', isCorrect: false, position: 1 },
      ];
    }
    if (type === QuestionType.FILL_BLANK && finalOptions.length === 0 && rawAnswer) {
      finalOptions = [{ label: 'A', content: rawAnswer, isCorrect: true, position: 0 }];
    } else {
      finalOptions = applyCorrectTokens(finalOptions, tokens);
    }

    items.push(
      validateQuestionItem({
        row: index + 1,
        type,
        prompt,
        marks,
        negativeMarks,
        difficulty: normalizeDifficulty(rawDiff),
        explanation,
        tags,
        options: finalOptions,
      }),
    );
  });

  return items;
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDocxHtmlTables(html: string): QuestionImportPreviewItem[] {
  const tableMatches = html.match(/<table[\s\S]*?<\/table>/gi);
  if (!tableMatches?.length) return [];
  const items: QuestionImportPreviewItem[] = [];
  for (const tableHtml of tableMatches) {
    const trMatches = tableHtml.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
    if (trMatches.length < 2) continue;
    const rows = trMatches.map((tr) =>
      (tr.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) ?? []).map((cell) => stripHtmlTags(cell)),
    );
    const headers = rows[0]!;
    if (!headers.some((h) => /question|prompt/i.test(h))) continue;
    rows.slice(1).forEach((cells, idx) => {
      if (!cells.some(Boolean)) return;
      const record: Record<string, string> = {};
      headers.forEach((h, cIdx) => {
        record[h] = cells[cIdx] ?? '';
      });
      items.push(rowObjectToQuestion(idx + 2, record));
    });
  }
  return items;
}

export async function parseQuestionImportFile(fileName: string, buffer: Buffer): Promise<QuestionImportPreview> {
  const lower = fileName.toLowerCase();
  let detectedFormat = 'UNKNOWN';
  let items: QuestionImportPreviewItem[] = [];

  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    detectedFormat = 'EXCEL';
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as never);
    const sheet = workbook.worksheets[0];
    if (sheet) {
      let headerRowIndex = 1;
      let headers: string[] = [];
      sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (headers.length) return;
        const values = (row.values as unknown[]).slice(1).map(cellToString);
        if (values.some((v) => v.length > 0)) {
          headerRowIndex = rowNumber;
          headers = values.map((v, idx) => v || `Column_${idx + 1}`);
        }
      });
      if (headers.length) {
        sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
          if (rowNumber <= headerRowIndex) return;
          const record: Record<string, string> = {};
          let hasValue = false;
          headers.forEach((header, idx) => {
            const val = cellToString(row.getCell(idx + 1).value);
            if (val) hasValue = true;
            record[header] = val;
          });
          if (hasValue) items.push(rowObjectToQuestion(rowNumber, record));
        });
      }
    }
  } else if (lower.endsWith('.csv')) {
    detectedFormat = 'CSV';
    const parsed = parseCsv(buffer.toString('utf8'));
    if (parsed.length > 1) {
      const headers = parsed[0]!.values.map((h) => h.trim());
      parsed.slice(1).forEach((entry) => {
        const record: Record<string, string> = {};
        headers.forEach((h, idx) => {
          record[h] = (entry.values[idx] ?? '').trim();
        });
        items.push(rowObjectToQuestion(entry.line, record));
      });
    }
  } else if (lower.endsWith('.json')) {
    detectedFormat = 'JSON';
    const parsed = JSON.parse(buffer.toString('utf8')) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { questions?: unknown }).questions)
        ? (parsed as { questions: unknown[] }).questions
        : [];
    items = list.map((entry, idx) => {
      const raw = (entry ?? {}) as Record<string, unknown>;
      const rawOptions = Array.isArray(raw.options) ? raw.options : [];
      const options = rawOptions.map((opt, optIdx) => {
        const o = (opt ?? {}) as Record<string, unknown>;
        return {
          label: String(o.label ?? String.fromCharCode(65 + optIdx)),
          content: String(o.content ?? ''),
          isCorrect: Boolean(o.isCorrect),
          position: typeof o.position === 'number' ? o.position : optIdx,
        };
      });
      const type = normalizeQuestionType(typeof raw.type === 'string' ? raw.type : undefined, options.length, []);
      return validateQuestionItem({
        row: idx + 1,
        type,
        prompt: String(raw.prompt ?? raw.question ?? ''),
        marks: parseMarks(raw.marks as string | number | undefined, 1),
        negativeMarks: parseMarks(raw.negativeMarks as string | number | undefined, 0),
        difficulty: normalizeDifficulty(typeof raw.difficulty === 'string' ? raw.difficulty : undefined),
        explanation: typeof raw.explanation === 'string' ? raw.explanation : undefined,
        tags: parseTags(raw.tags ?? raw.subject),
        options,
      });
    });
  } else if (lower.endsWith('.docx')) {
    detectedFormat = 'WORD_DOCX';
    const [textResult, htmlResult] = await Promise.all([
      mammoth.extractRawText({ buffer }),
      mammoth.convertToHtml({ buffer }),
    ]);
    const tableQuestions = parseDocxHtmlTables(htmlResult.value);
    const textQuestions = parseStructuredTextQuestions(textResult.value);
    items = tableQuestions.length >= textQuestions.length ? tableQuestions : textQuestions;
  } else if (lower.endsWith('.txt')) {
    detectedFormat = 'TEXT';
    items = parseStructuredTextQuestions(buffer.toString('utf8'));
  } else {
    throw new Error('Unsupported question import format. Supported formats: .docx, .xlsx, .xls, .csv, .json, .txt');
  }

  const validCount = items.filter((item) => item.valid).length;
  const errors = items
    .filter((item) => !item.valid)
    .map((item) => ({ row: item.row, message: item.errors.join('; ') }));

  return {
    detectedFormat,
    totalParsed: items.length,
    validCount,
    invalidCount: items.length - validCount,
    questions: items,
    errors,
  };
}
