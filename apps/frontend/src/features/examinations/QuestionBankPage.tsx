import { useState, type ChangeEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Difficulty,
  QuestionType,
  type QuestionBankItemView,
  type QuestionBankView,
  type QuestionImportPreview,
  type QuestionImportResult,
} from '@examnexus/shared';
import { FileUp, Pencil, Trash2 } from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, ErrorBanner, LoadingRows, PageHeader } from '../../components/ui/DataState';

const QUESTION_TYPES = Object.values(QuestionType);
const DIFFICULTIES = Object.values(Difficulty);

const OPTION_CHOICE_TYPES = new Set<QuestionType>([
  QuestionType.SINGLE_CHOICE,
  QuestionType.MULTIPLE_CHOICE,
  QuestionType.TRUE_FALSE,
  QuestionType.MATCHING,
  QuestionType.ORDERING,
]);

interface OptionDraft {
  label: string;
  content: string;
  isCorrect: boolean;
}

function fileToBase64(file: File): Promise<{ fileName: string; contentBase64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result);
      resolve({ fileName: file.name, contentBase64: value.slice(value.indexOf(',') + 1) });
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function defaultOptionsForType(type: QuestionType): OptionDraft[] {
  if (type === QuestionType.TRUE_FALSE) {
    return [
      { label: 'A', content: 'True', isCorrect: true },
      { label: 'B', content: 'False', isCorrect: false },
    ];
  }
  if (type === QuestionType.FILL_BLANK) {
    return [{ label: 'A', content: '', isCorrect: true }];
  }
  if (!OPTION_CHOICE_TYPES.has(type)) {
    return [];
  }
  return [
    { label: 'A', content: '', isCorrect: true },
    { label: 'B', content: '', isCorrect: false },
  ];
}

export function QuestionBankPage() {
  const queryClient = useQueryClient();
  const [bankName, setBankName] = useState('');
  const [bankCategory, setBankCategory] = useState('');
  const [selectedBankId, setSelectedBankId] = useState('');
  const [question, setQuestion] = useState({
    type: QuestionType.SINGLE_CHOICE as (typeof QUESTION_TYPES)[number],
    difficulty: Difficulty.MEDIUM as (typeof DIFFICULTIES)[number],
    prompt: '',
    marks: 1,
    negativeMarks: 0,
    explanation: '',
    tags: '',
    options: defaultOptionsForType(QuestionType.SINGLE_CHOICE),
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState({
    prompt: '',
    marks: 1,
    negativeMarks: 0,
    difficulty: Difficulty.MEDIUM as (typeof DIFFICULTIES)[number],
    explanation: '',
    type: QuestionType.SINGLE_CHOICE as (typeof QUESTION_TYPES)[number],
    options: [] as OptionDraft[],
  });
  const [importFile, setImportFile] = useState<{ fileName: string; contentBase64: string } | null>(null);
  const [importPreview, setImportPreview] = useState<QuestionImportPreview | null>(null);
  const [importResult, setImportResult] = useState<QuestionImportResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [aiTopic, setAiTopic] = useState('');
  const [aiCount, setAiCount] = useState(3);
  const [aiType, setAiType] = useState<QuestionType>(QuestionType.SINGLE_CHOICE);
  const [aiDifficulty, setAiDifficulty] = useState<Difficulty>(Difficulty.MEDIUM);
  const [aiDrafts, setAiDrafts] = useState<any[] | null>(null);

  const banks = useQuery({
    queryKey: ['examinations', 'banks'],
    queryFn: ({ signal }) => apiGet<QuestionBankView[]>('/examinations/question-banks', { signal }),
  });
  const questions = useQuery({
    queryKey: ['examinations', 'questions', selectedBankId],
    queryFn: ({ signal }) =>
      apiGet<QuestionBankItemView[]>(`/examinations/questions${selectedBankId ? `?bankId=${selectedBankId}` : ''}`, { signal }),
  });

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['examinations', 'banks'] });
    await queryClient.invalidateQueries({ queryKey: ['examinations', 'questions'] });
  };

  const createBank = useMutation({
    mutationFn: () => apiPost<{ id: string }>('/examinations/question-banks', { name: bankName, category: bankCategory || undefined }),
    onSuccess: async (created: { id: string }) => {
      setBankName('');
      setBankCategory('');
      setSelectedBankId(created.id);
      setNotice('Question bank created.');
      await refresh();
    },
  });

  const createQuestion = useMutation({
    mutationFn: () => {
      const options = OPTION_CHOICE_TYPES.has(question.type) || question.type === QuestionType.FILL_BLANK
        ? question.options.map((option, index) => ({ ...option, position: index }))
        : [];
      const tags = question.tags.split(',').map((s) => s.trim()).filter(Boolean);
      return apiPost(`/examinations/question-banks/${selectedBankId}/questions`, {
        questions: [{
          type: question.type,
          difficulty: question.difficulty,
          prompt: question.prompt,
          marks: Number(question.marks),
          negativeMarks: Number(question.negativeMarks) || 0,
          explanation: question.explanation.trim() || undefined,
          tags: tags.length ? tags : undefined,
          options,
        }],
      });
    },
    onSuccess: async () => {
      setQuestion({
        ...question,
        prompt: '',
        explanation: '',
        tags: '',
        options: defaultOptionsForType(question.type),
      });
      setNotice('Question added to the bank.');
      await refresh();
    },
  });

  const updateQuestion = useMutation({
    mutationFn: () =>
      apiPatch(`/examinations/questions/${editingId}`, {
        prompt: editDraft.prompt,
        marks: Number(editDraft.marks),
        negativeMarks: Number(editDraft.negativeMarks) || 0,
        difficulty: editDraft.difficulty,
        explanation: editDraft.explanation.trim() || undefined,
        ...(OPTION_CHOICE_TYPES.has(editDraft.type) || editDraft.type === QuestionType.FILL_BLANK
          ? { options: editDraft.options.map((opt, idx) => ({ ...opt, position: idx })) }
          : {}),
      }),
    onSuccess: async () => {
      setEditingId(null);
      setNotice('Question updated.');
      await refresh();
    },
  });

  const deleteQuestion = useMutation({
    mutationFn: (id: string) => apiDelete(`/examinations/questions/${id}`),
    onSuccess: async () => {
      setNotice('Question deleted.');
      await refresh();
    },
  });

  const previewImport = useMutation({
    mutationFn: async (file: File) => {
      const payload = await fileToBase64(file);
      setImportFile(payload);
      setImportResult(null);
      return apiPost<QuestionImportPreview>(
        `/examinations/question-banks/${selectedBankId}/import/preview`,
        payload,
      );
    },
    onSuccess: (preview) => {
      setImportPreview(preview);
      setNotice(`Parsed ${preview.totalParsed} questions (${preview.validCount} valid, ${preview.invalidCount} invalid).`);
    },
  });

  const confirmImport = useMutation({
    mutationFn: () =>
      apiPost<QuestionImportResult>(`/examinations/question-banks/${selectedBankId}/import`, importFile!),
    onSuccess: async (result) => {
      setImportResult(result);
      setImportPreview(null);
      setImportFile(null);
      setNotice(`Imported ${result.importedCount} validated questions into the bank.`);
      await refresh();
    },
  });

  const generateAi = useMutation({
    mutationFn: () =>
      apiPost<{ drafts: any[]; provider: string; model: string }>(`/examinations/question-banks/${selectedBankId}/generate-ai`, {
        topic: aiTopic,
        questionType: aiType,
        difficulty: aiDifficulty,
        count: aiCount,
        marks: 1,
        negativeMarks: 0,
      }),
    onSuccess: (res) => {
      setAiDrafts(res.drafts ?? []);
      setNotice(`AI generated ${(res.drafts ?? []).length} draft question(s) using ${res.provider}. Review before saving.`);
    },
  });

  const saveAiDrafts = useMutation({
    mutationFn: () => {
      const sanitized = (aiDrafts ?? []).map((draft) => ({
        type: draft.type,
        prompt: String(draft.prompt ?? '').trim(),
        marks: Number(draft.marks ?? 1),
        negativeMarks: Number(draft.negativeMarks ?? 0),
        difficulty: draft.difficulty,
        ...(draft.explanation ? { explanation: String(draft.explanation) } : {}),
        ...(Array.isArray(draft.tags) ? { tags: draft.tags.map(String) } : {}),
        options: Array.isArray(draft.options)
          ? draft.options.map((opt: { label: string; content: string; isCorrect?: boolean; position?: number }, idx: number) => ({
              label: String(opt.label),
              content: String(opt.content),
              isCorrect: Boolean(opt.isCorrect),
              position: typeof opt.position === 'number' ? opt.position : idx,
            }))
          : [],
      }));
      return apiPost(`/examinations/question-banks/${selectedBankId}/questions`, { questions: sanitized });
    },
    onSuccess: async () => {
      setAiDrafts(null);
      setAiTopic('');
      setNotice('Reviewed AI drafts saved to the question bank.');
      await refresh();
    },
  });

  const exportBank = useMutation({
    mutationFn: async (format: 'json' | 'csv') => {
      const res = await apiGet<{ fileName: string; contentType: string; contentBase64: string }>(
        `/examinations/question-banks/${selectedBankId}/export?format=${format}`,
      );
      const bytes = Uint8Array.from(atob(res.contentBase64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: res.contentType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.fileName;
      a.click();
      URL.revokeObjectURL(url);
      return res;
    },
  });

  if (banks.isError || questions.isError) {
    return (
      <ErrorBanner
        error={banks.error ?? questions.error}
        onRetry={() => {
          void banks.refetch();
          void questions.refetch();
        }}
      />
    );
  }

  const actionError =
    createBank.error ??
    createQuestion.error ??
    updateQuestion.error ??
    deleteQuestion.error ??
    previewImport.error ??
    confirmImport.error ??
    generateAi.error ??
    saveAiDrafts.error ??
    exportBank.error;

  const isChoice = OPTION_CHOICE_TYPES.has(question.type);
  const isFillBlank = question.type === QuestionType.FILL_BLANK;
  const isMultiCorrect = question.type === QuestionType.MULTIPLE_CHOICE || question.type === QuestionType.MATCHING || question.type === QuestionType.ORDERING;

  const canCreateQuestion = Boolean(
    selectedBankId &&
      question.prompt.trim() &&
      (!isChoice || (question.options.length >= 2 && question.options.every((o) => o.content.trim()) && question.options.some((o) => o.isCorrect))) &&
      (!isFillBlank || question.options[0]?.content.trim()),
  );

  const startEditing = (item: QuestionBankItemView) => {
    setEditingId(item.id);
    setEditDraft({
      prompt: item.prompt,
      marks: item.marks,
      negativeMarks: item.negativeMarks,
      difficulty: item.difficulty as Difficulty,
      explanation: item.explanation ?? '',
      type: item.type,
      options: item.options.map((opt) => ({ label: opt.label, content: opt.content, isCorrect: opt.isCorrect })),
    });
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Question bank management" subtitle="Create, import (Word/Excel/CSV/JSON), validate and maintain reusable question banks." />
      {notice && <p className="rounded-lg border border-success/30 bg-success/10 p-3 text-sm text-success">{notice}</p>}
      {actionError && (
        <div className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
          <p className="font-semibold">Action could not be completed</p>
          <p className="mt-1 text-xs">{actionError instanceof Error ? actionError.message : 'Request failed'}</p>
        </div>
      )}

      {banks.isLoading ? <LoadingRows /> : (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            <Card title="Create question bank">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs text-muted">Name
                  <input className="input w-full" value={bankName} onChange={(event) => setBankName(event.target.value)} />
                </label>
                <label className="space-y-1 text-xs text-muted">Category
                  <input className="input w-full" value={bankCategory} onChange={(event) => setBankCategory(event.target.value)} />
                </label>
              </div>
              <Button className="mt-3" disabled={createBank.isPending || bankName.length < 2} onClick={() => createBank.mutate()}>Create bank</Button>
            </Card>

            <Card title="AI-assisted question drafts (review required)" subtitle="Generate drafts using the configured AI provider. Drafts are never auto-published; review and save explicitly.">
              <div className="space-y-3">
                <label className="block space-y-1 text-xs text-muted">Target question bank
                  <select className="input w-full" value={selectedBankId} onChange={(event) => setSelectedBankId(event.target.value)}>
                    <option value="">Select bank</option>
                    {(banks.data ?? []).map((bank) => <option key={bank.id} value={bank.id}>{bank.name}</option>)}
                  </select>
                </label>
                <input className="input w-full" placeholder="Topic (e.g. Newton's laws of motion)" value={aiTopic} onChange={(e) => setAiTopic(e.target.value)} />
                <div className="grid gap-2 sm:grid-cols-3">
                  <select className="input w-full" value={aiType} onChange={(e) => setAiType(e.target.value as QuestionType)}>{QUESTION_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select>
                  <select className="input w-full" value={aiDifficulty} onChange={(e) => setAiDifficulty(e.target.value as Difficulty)}>{DIFFICULTIES.map((d) => <option key={d} value={d}>{d}</option>)}</select>
                  <input className="input w-full" type="number" min={1} max={10} value={aiCount} onChange={(e) => setAiCount(Number(e.target.value || 1))} />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={!selectedBankId || !aiTopic.trim() || generateAi.isPending} onClick={() => generateAi.mutate()}>{generateAi.isPending ? 'Generating...' : 'Generate drafts'}</Button>
                  <Button variant="secondary" disabled={!selectedBankId || exportBank.isPending} onClick={() => exportBank.mutate('json')}>Export JSON</Button>
                  <Button variant="secondary" disabled={!selectedBankId || exportBank.isPending} onClick={() => exportBank.mutate('csv')}>Export CSV</Button>
                </div>
                {generateAi.error && <p className="text-xs text-danger">{generateAi.error instanceof Error ? generateAi.error.message : 'AI generation failed.'}</p>}
                {aiDrafts && aiDrafts.length > 0 && (
                  <div className="space-y-2 rounded-xl border border-line bg-surface-2/40 p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">{aiDrafts.length} draft(s) ready for review</span>
                      <Button disabled={saveAiDrafts.isPending} onClick={() => saveAiDrafts.mutate()}>{saveAiDrafts.isPending ? 'Saving...' : 'Save reviewed drafts'}</Button>
                    </div>
                    {aiDrafts.map((d, i) => (
                      <div key={i} className="rounded border border-line bg-surface p-2">
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-medium">{i + 1}. {d.prompt}</p>
                          <button
                            type="button"
                            className="shrink-0 text-[11px] font-medium text-danger hover:underline"
                            onClick={() => setAiDrafts((curr) => (curr ? curr.filter((_, idx) => idx !== i) : null))}
                          >
                            Discard
                          </button>
                        </div>
                        <p className="mt-1 text-[11px] text-muted">{d.type} · {d.difficulty} · {d.marks} marks</p>
                      </div>
                    ))}
                    <p className="text-[11px] text-muted">Review/edit questions after saving before using them in an exam.</p>
                  </div>
                )}
              </div>
            </Card>

            <Card title="Import questions (Word .docx / Excel / CSV / JSON)" subtitle="Select a target bank, upload a file to validate questions, then confirm import.">
              <div className="space-y-3">
                <label className="block space-y-1 text-xs text-muted">Target question bank
                  <select className="input w-full" value={selectedBankId} onChange={(event) => setSelectedBankId(event.target.value)}>
                    <option value="">Select bank</option>
                    {(banks.data ?? []).map((bank) => <option key={bank.id} value={bank.id}>{bank.name} ({bank.questionCount})</option>)}
                  </select>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-line bg-surface-2/50 p-3 text-xs text-muted hover:bg-surface-2">
                  <FileUp size={16} className="text-brand" />
                  <span>{importFile ? importFile.fileName : 'Choose .docx, .xlsx, .xls, .csv, .json or .txt file'}</span>
                  <input
                    type="file"
                    accept=".docx,.xlsx,.xls,.csv,.json,.txt"
                    className="hidden"
                    disabled={!selectedBankId || previewImport.isPending}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => {
                      const file = event.target.files?.[0];
                      if (file && selectedBankId) previewImport.mutate(file);
                      event.target.value = '';
                    }}
                  />
                </label>
                <p className="text-[11px] text-muted">
                  Excel/CSV columns: <code>prompt</code>, <code>type</code>, <code>optionA..optionD</code>, <code>correctAnswer</code>, <code>marks</code>, <code>negativeMarks</code>, <code>difficulty</code>, <code>tags</code>, <code>explanation</code>. Word (.docx): numbered questions (<code>1. ...</code>), options (<code>A. ...</code>), and <code>Answer: A</code> (or Word tables).
                </p>

                {importPreview && (
                  <div className="space-y-3 rounded-xl border border-line bg-surface-2/40 p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">
                        Format: {importPreview.detectedFormat} · {importPreview.validCount}/{importPreview.totalParsed} valid
                      </span>
                      <Button
                        disabled={confirmImport.isPending || importPreview.validCount === 0}
                        onClick={() => confirmImport.mutate()}
                      >
                        {confirmImport.isPending ? 'Importing…' : `Import ${importPreview.validCount} valid question(s)`}
                      </Button>
                    </div>
                    {importPreview.errors.length > 0 && (
                      <div className="max-h-28 overflow-y-auto rounded border border-danger/30 bg-danger/5 p-2 text-danger">
                        {importPreview.errors.map((err, idx) => (
                          <p key={idx}>Row {err.row}: {err.message}</p>
                        ))}
                      </div>
                    )}
                    <div className="max-h-48 space-y-1.5 overflow-y-auto">
                      {importPreview.questions.slice(0, 20).map((item) => (
                        <div key={item.row} className="rounded border border-line bg-surface p-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium">#{item.row} {item.prompt || '(empty prompt)'}</span>
                            <Badge tone={item.valid ? 'success' : 'danger'}>{item.valid ? item.type : 'Invalid'}</Badge>
                          </div>
                          <p className="mt-1 text-[11px] text-muted">
                            {item.marks} marks · {item.difficulty} · {item.options.map((o) => `${o.label}${o.isCorrect ? '*' : ''}: ${o.content}`).join(' | ')}
                          </p>
                          {!item.valid && <p className="mt-1 text-[11px] text-danger">{item.errors.join('; ')}</p>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {importResult && (
                  <p className="rounded border border-success/30 bg-success/10 p-2 text-xs text-success">
                    Import complete: {importResult.importedCount} stored, {importResult.failedCount} skipped/invalid.
                  </p>
                )}
              </div>
            </Card>
          </div>

          <Card title="Add question">
            {banks.data?.length === 0 ? <EmptyState message="Create a bank first." /> : (
              <div className="space-y-3">
                <label className="block space-y-1 text-xs text-muted">Question bank
                  <select className="input w-full" value={selectedBankId} onChange={(event) => setSelectedBankId(event.target.value)}>
                    <option value="">Select bank</option>
                    {(banks.data ?? []).map((bank) => <option key={bank.id} value={bank.id}>{bank.name}</option>)}
                  </select>
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs text-muted">Type
                    <select
                      className="input w-full"
                      value={question.type}
                      onChange={(event) => {
                        const nextType = event.target.value as QuestionType;
                        setQuestion({ ...question, type: nextType, options: defaultOptionsForType(nextType) });
                      }}
                    >
                      {QUESTION_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs text-muted">Difficulty
                    <select className="input w-full" value={question.difficulty} onChange={(event) => setQuestion({ ...question, difficulty: event.target.value as typeof question.difficulty })}>
                      {DIFFICULTIES.map((level) => <option key={level} value={level}>{level}</option>)}
                    </select>
                  </label>
                </div>
                <label className="block space-y-1 text-xs text-muted">Prompt
                  <textarea className="input w-full" rows={3} value={question.prompt} onChange={(event) => setQuestion({ ...question, prompt: event.target.value })} />
                </label>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="block space-y-1 text-xs text-muted">Marks
                    <input className="input w-full" type="number" min={0} step="0.5" value={question.marks} onChange={(event) => setQuestion({ ...question, marks: Number(event.target.value) })} />
                  </label>
                  <label className="block space-y-1 text-xs text-muted">Negative marks
                    <input className="input w-full" type="number" min={0} step="0.25" value={question.negativeMarks} onChange={(event) => setQuestion({ ...question, negativeMarks: Number(event.target.value) })} />
                  </label>
                  <label className="block space-y-1 text-xs text-muted">Subject / Tags
                    <input className="input w-full" placeholder="e.g. Physics, Optics" value={question.tags} onChange={(event) => setQuestion({ ...question, tags: event.target.value })} />
                  </label>
                </div>
                <label className="block space-y-1 text-xs text-muted">Explanation (optional)
                  <input className="input w-full" value={question.explanation} onChange={(event) => setQuestion({ ...question, explanation: event.target.value })} />
                </label>

                {isFillBlank && (
                  <label className="block space-y-1 text-xs text-muted">Expected answer (hidden from candidates)
                    <input
                      className="input w-full"
                      placeholder="Exact expected answer"
                      value={question.options[0]?.content ?? ''}
                      onChange={(event) => setQuestion({
                        ...question,
                        options: [{ label: 'A', content: event.target.value, isCorrect: true }],
                      })}
                    />
                  </label>
                )}

                {isChoice && (
                  <div className="space-y-2">
                    <p className="text-xs font-medium">Options {isMultiCorrect ? '(select one or more correct)' : '(select one correct)'}</p>
                    {question.options.map((option, index) => (
                      <div key={index} className="grid grid-cols-[60px_1fr_auto] items-center gap-2">
                        <input className="input w-full" value={option.label} onChange={(event) => {
                          const options = [...question.options];
                          options[index] = { ...option, label: event.target.value };
                          setQuestion({ ...question, options });
                        }} />
                        <input className="input w-full" placeholder="Option content" value={option.content} onChange={(event) => {
                          const options = [...question.options];
                          options[index] = { ...option, content: event.target.value };
                          setQuestion({ ...question, options });
                        }} />
                        <label className="flex items-center gap-1 text-xs text-muted">
                          <input
                            type="checkbox"
                            checked={option.isCorrect}
                            onChange={(event) => {
                              const checked = event.target.checked;
                              const options = question.options.map((item, itemIndex) => {
                                if (isMultiCorrect) {
                                  return itemIndex === index ? { ...item, isCorrect: checked } : item;
                                }
                                return { ...item, isCorrect: itemIndex === index ? checked : false };
                              });
                              setQuestion({ ...question, options });
                            }}
                          />
                          Correct
                        </label>
                      </div>
                    ))}
                    <Button variant="ghost" onClick={() => setQuestion({ ...question, options: [...question.options, { label: String.fromCharCode(65 + question.options.length), content: '', isCorrect: false }] })}>
                      Add option
                    </Button>
                  </div>
                )}

                <Button disabled={createQuestion.isPending || !canCreateQuestion} onClick={() => createQuestion.mutate()}>
                  Add question
                </Button>
              </div>
            )}
          </Card>
        </div>
      )}

      {editingId && (
        <Card title="Edit question">
          <div className="space-y-3">
            <textarea className="input w-full" rows={2} value={editDraft.prompt} onChange={(e) => setEditDraft({ ...editDraft, prompt: e.target.value })} />
            <div className="grid gap-3 sm:grid-cols-3">
              <input className="input" type="number" min={0} step="0.5" value={editDraft.marks} onChange={(e) => setEditDraft({ ...editDraft, marks: Number(e.target.value) })} />
              <input className="input" type="number" min={0} step="0.25" value={editDraft.negativeMarks} onChange={(e) => setEditDraft({ ...editDraft, negativeMarks: Number(e.target.value) })} />
              <select className="input" value={editDraft.difficulty} onChange={(e) => setEditDraft({ ...editDraft, difficulty: e.target.value as Difficulty })}>
                {DIFFICULTIES.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>
            {editDraft.options.length > 0 && (
              <div className="space-y-2">
                {editDraft.options.map((opt, idx) => (
                  <div key={idx} className="grid grid-cols-[60px_1fr_auto] items-center gap-2">
                    <input className="input" value={opt.label} onChange={(e) => setEditDraft({ ...editDraft, options: editDraft.options.map((o, i) => i === idx ? { ...o, label: e.target.value } : o) })} />
                    <input className="input" value={opt.content} onChange={(e) => setEditDraft({ ...editDraft, options: editDraft.options.map((o, i) => i === idx ? { ...o, content: e.target.value } : o) })} />
                    <label className="flex items-center gap-1 text-xs">
                      <input type="checkbox" checked={opt.isCorrect} onChange={(e) => setEditDraft({ ...editDraft, options: editDraft.options.map((o, i) => i === idx ? { ...o, isCorrect: e.target.checked } : o) })} />
                      Correct
                    </label>
                  </div>
                ))}
              </div>
            )}
            <div className="flex gap-2">
              <Button disabled={updateQuestion.isPending} onClick={() => updateQuestion.mutate()}>Save question</Button>
              <Button variant="ghost" onClick={() => setEditingId(null)}>Cancel</Button>
            </div>
          </div>
        </Card>
      )}

      <Card title={`Questions${selectedBankId ? ` in ${banks.data?.find((bank) => bank.id === selectedBankId)?.name ?? ''}` : ''}`}>
        {questions.isLoading ? <LoadingRows count={5} /> : (questions.data?.length ?? 0) === 0 ? <EmptyState message="No questions in this bank yet." /> : (
          <div className="space-y-3">
            {questions.data?.map((item) => (
              <div key={item.id} className="rounded-lg border border-line p-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium">{item.prompt}</p>
                    {item.tags && item.tags.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {item.tags.map((tag) => <Badge key={tag} tone="neutral">{tag}</Badge>)}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 text-xs text-muted">{item.type} · {item.marks} marks · {item.difficulty}</span>
                    <Button variant="ghost" onClick={() => startEditing(item)} title="Edit question"><Pencil size={14} /></Button>
                    <Button variant="ghost" disabled={deleteQuestion.isPending} onClick={() => deleteQuestion.mutate(item.id)} title="Delete question"><Trash2 size={14} /></Button>
                  </div>
                </div>
                {item.options.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2 text-xs">
                    {item.options.map((option) => (
                      <span
                        key={option.id}
                        className={`rounded border px-2 py-1 ${option.isCorrect ? 'border-success/40 bg-success/10 font-medium text-success' : 'border-line text-muted'}`}
                      >
                        {option.label}. {option.content}{option.isCorrect ? ' ✓' : ''}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
