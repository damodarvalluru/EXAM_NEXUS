import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  DEFAULT_RESULT_DISPLAY_CONFIG,
  PERMISSIONS,
  RESULT_IDENTIFIER_LABELS,
  type GradeBand,
  type ResultAccessIdentifierType,
  type ResultDisplayConfig,
} from '@examnexus/shared';
import { apiGet, apiPatch } from '../../lib/api-client';
import { hasPermission } from '../../components/auth/PermissionGate';
import { useAuth } from '../auth/AuthProvider';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ErrorBanner, LoadingRows, PageHeader } from '../../components/ui/DataState';
import { Notice } from './common';

type ResultVisibilityKey = Exclude<
  keyof ResultDisplayConfig,
  'gradeBands' | 'resultIdentifierType' | 'resultIdentifierLabel'
>;

const TOGGLES: Array<{ key: ResultVisibilityKey; label: string; description: string }> = [
  { key: 'showResultImmediately', label: 'Publish objective results immediately', description: 'Automatically publish results upon submission for fully objective exams.' },
  { key: 'showTotalMarks', label: 'Show total marks', description: 'Display the maximum possible marks of the examination.' },
  { key: 'showMarksObtained', label: 'Show marks obtained', description: 'Display the numeric score achieved by the student.' },
  { key: 'showPercentage', label: 'Show percentage', description: 'Display the calculated percentage score.' },
  { key: 'showGrade', label: 'Show grade', description: 'Display the letter grade derived from the configured grade bands.' },
  { key: 'showRank', label: 'Show rank', description: 'Display the student’s competition rank within the examination.' },
  { key: 'showSubjectWiseMarks', label: 'Show subject-wise / section-wise marks', description: 'Display score breakdown grouped by subject tag or exam section.' },
  { key: 'showPassFailStatus', label: 'Show pass/fail status', description: 'Display pass/fail outcome and passing threshold.' },
  { key: 'showDetailedAnswers', label: 'Show detailed question-by-question breakdown', description: 'Allow students to review their submitted answers and marks per question.' },
  { key: 'showCorrectAnswers', label: 'Show correct answers & explanations', description: 'Include the right answers and explanations inside detailed answer review.' },
];

export function ResultSettingsPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canManage = hasPermission(user?.permissions ?? [], [
    PERMISSIONS.ORG_EVALUATION_MANAGE,
    PERMISSIONS.ORG_PROFILE_MANAGE,
    PERMISSIONS.ORG_RESULTS_DISPLAY_MANAGE,
  ]);
  const [form, setForm] = useState<ResultDisplayConfig>(DEFAULT_RESULT_DISPLAY_CONFIG);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const settings = useQuery({
    queryKey: ['tenant', 'result-settings'],
    queryFn: ({ signal }) => apiGet<ResultDisplayConfig>('/organisations/me/result-settings', { signal }),
  });

  useEffect(() => {
    if (settings.data) setForm(settings.data);
  }, [settings.data]);

  const save = useMutation({
    mutationFn: () => apiPatch<ResultDisplayConfig>('/organisations/me/result-settings', form),
    onSuccess: (updated) => {
      setForm(updated);
      setError(null);
      setNotice('Result display settings saved. Student result pages now enforce these visibility rules.');
      void queryClient.invalidateQueries({ queryKey: ['tenant', 'result-settings'] });
    },
    onError: (cause) => {
      setNotice(null);
      setError(cause instanceof Error ? cause.message : 'Could not save result display settings');
    },
  });

  const updateBand = (index: number, patch: Partial<GradeBand>) => {
    setForm((current) => ({
      ...current,
      gradeBands: current.gradeBands.map((band, idx) => (idx === index ? { ...band, ...patch } : band)),
    }));
  };

  if (settings.isError) {
    return <ErrorBanner error={settings.error} onRetry={() => void settings.refetch()} />;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Result display settings"
        subtitle="Control result access identification and exactly which result parameters students are authorised to view."
        action={
          <div className="flex flex-wrap gap-3 text-sm">
            <Link to="/org/results" className="text-brand no-underline">Results & Links ↗</Link>
            <Link to="/org/results/approval" className="text-brand no-underline">Result approval ↗</Link>
          </div>
        }
      />
      <Notice message={notice} />
      <Notice message={error} tone="danger" />

      {settings.isLoading ? <LoadingRows count={6} /> : (
        <>
          <Card
            title="Student result access identification"
            subtitle="Choose which student identification field students must enter on generated 27-day result links."
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs text-muted">Required student identifier
                <select
                  className="input w-full"
                  disabled={!canManage}
                  value={form.resultIdentifierType}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      resultIdentifierType: event.target.value as ResultAccessIdentifierType,
                    })
                  }
                >
                  {(Object.entries(RESULT_IDENTIFIER_LABELS) as Array<[ResultAccessIdentifierType, string]>).map(
                    ([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ),
                  )}
                </select>
              </label>
              <label className="space-y-1 text-xs text-muted">Custom prompt label (optional)
                <input
                  className="input w-full"
                  disabled={!canManage}
                  placeholder={
                    form.resultIdentifierType === 'OTHER'
                      ? 'e.g. Hall Ticket Number'
                      : `Defaults to ${RESULT_IDENTIFIER_LABELS[form.resultIdentifierType]}`
                  }
                  value={form.resultIdentifierLabel ?? ''}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      resultIdentifierLabel: event.target.value || null,
                    })
                  }
                />
              </label>
            </div>
          </Card>

          <Card title="Student result visibility" subtitle="Only enabled fields are returned by the API and rendered on student result screens.">
            <div className="grid gap-3 md:grid-cols-2">
              {TOGGLES.map((item) => (
                <label key={item.key} className="flex items-start gap-3 rounded-xl border border-line bg-surface-2/60 p-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    disabled={!canManage}
                    checked={form[item.key]}
                    onChange={(event) => setForm({ ...form, [item.key]: event.target.checked })}
                  />
                  <div>
                    <p className="font-medium text-ink">{item.label}</p>
                    <p className="mt-0.5 text-xs text-muted">{item.description}</p>
                  </div>
                </label>
              ))}
            </div>
          </Card>

          <Card title="Grade scale" subtitle="Minimum percentage thresholds evaluated from highest to lowest.">
            <div className="space-y-2">
              {form.gradeBands.map((band, index) => (
                <div key={index} className="grid grid-cols-[1fr_140px_auto] items-center gap-2">
                  <input
                    className="input"
                    disabled={!canManage}
                    value={band.label}
                    placeholder="Grade label (e.g. A+)"
                    onChange={(event) => updateBand(index, { label: event.target.value })}
                  />
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={100}
                    disabled={!canManage}
                    value={band.minPercentage}
                    onChange={(event) => updateBand(index, { minPercentage: Number(event.target.value) })}
                  />
                  <Button
                    variant="ghost"
                    disabled={!canManage || form.gradeBands.length <= 1}
                    onClick={() => setForm((current) => ({
                      ...current,
                      gradeBands: current.gradeBands.filter((_, idx) => idx !== index),
                    }))}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              {canManage && (
                <Button
                  variant="secondary"
                  onClick={() => setForm((current) => ({
                    ...current,
                    gradeBands: [...current.gradeBands, { label: 'B+', minPercentage: 75 }],
                  }))}
                >
                  Add grade band
                </Button>
              )}
            </div>
          </Card>

          {canManage && (
            <div className="flex items-center gap-3">
              <Button disabled={save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? 'Saving…' : 'Save result settings'}
              </Button>
              <Button variant="secondary" onClick={() => setForm(DEFAULT_RESULT_DISPLAY_CONFIG)}>
                Reset to defaults
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
