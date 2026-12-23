import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { Download, Printer, ShieldCheck } from 'lucide-react';
import type {
  PublicCandidateResultResponse,
  PublicOrganisationOption,
  PublicResultLinkInfo,
} from '@examnexus/shared';
import { ApiError, apiDownloadFile, publicGet, publicPost, saveBlobAsFile } from '../../lib/api-client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { LoadingRows, PageHeader } from '../../components/ui/DataState';
import { CandidateResultCard } from '../examinations/CandidatePortalPage';

export function ResultAccessPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [organisationId, setOrganisationId] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [resultData, setResultData] = useState<PublicCandidateResultResponse | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const linkQuery = useQuery({
    queryKey: ['public', 'result-link', token],
    enabled: Boolean(token),
    retry: false,
    queryFn: ({ signal }) => publicGet<PublicResultLinkInfo>(`/public/results/links/${encodeURIComponent(token)}`, { signal }),
  });

  const organisationsQuery = useQuery({
    queryKey: ['public', 'approved-organisations'],
    retry: false,
    queryFn: ({ signal }) =>
      publicGet<PublicOrganisationOption[]>('/public/organisations/approved', { signal }),
  });

  useEffect(() => {
    if (!organisationId && linkQuery.data?.organisationId) {
      setOrganisationId(linkQuery.data.organisationId);
    }
  }, [linkQuery.data, organisationId]);

  const lookup = useMutation({
    mutationFn: () =>
      publicPost<PublicCandidateResultResponse>(`/public/results/links/${encodeURIComponent(token)}/lookup`, {
        organisationId,
        identifier: identifier.trim(),
      }),
    onSuccess: (response) => {
      setResultData(response);
      setDownloadError(null);
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!identifier.trim() || !organisationId) return;
    lookup.mutate();
  };

  const handleDownloadExcel = async () => {
    const idValue = resultData?.candidate.matchedIdentifierValue ?? identifier.trim();
    if (!idValue) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      const { blob, fileName } = await apiDownloadFile(
        `/public/results/links/${encodeURIComponent(token)}/download`,
        {
          method: 'POST',
          body: { organisationId, identifier: idValue },
          skipAuth: true,
          defaultFileName: 'examination-result.xlsx',
        },
      );
      saveBlobAsFile(blob, fileName);
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : 'Unable to download scorecard');
    } finally {
      setDownloading(false);
    }
  };

  if (linkQuery.isLoading) {
    return (
      <div className="mx-auto max-w-3xl py-8">
        <LoadingRows count={4} />
      </div>
    );
  }

  if (linkQuery.isError) {
    const err = linkQuery.error;
    const isGoneOrExpired = err instanceof ApiError && (err.status === 410 || err.code === 'RESULT_LINK_EXPIRED' || err.code === 'RESULT_LINK_CLOSED');
    return (
      <div className="mx-auto max-w-xl py-10">
        <Card
          title={isGoneOrExpired ? 'Result link unavailable' : 'Result link not found'}
          subtitle="This portal verifies every result link against its 27-day activation window."
        >
          <p className="text-sm text-danger">
            {err instanceof Error ? err.message : 'This result link is invalid, closed, or expired.'}
          </p>
          <div className="mt-4 flex flex-wrap gap-3 text-xs">
            <Link to="/login" className="font-medium text-brand no-underline hover:underline">
              Sign in to Student Portal
            </Link>
            <Link to="/" className="text-muted no-underline hover:underline">
              Back to home
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  const linkInfo = linkQuery.data!;

  return (
    <div className="mx-auto max-w-4xl space-y-6 py-8">
      <PageHeader
        title={linkInfo.examinationTitle}
        subtitle={`${linkInfo.organisationName} · Individual Student Result Portal`}
        action={
          <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/10 px-3 py-1 text-xs font-medium text-success">
            <ShieldCheck size={14} /> Active · {linkInfo.remainingDays} day(s) remaining
          </span>
        }
      />

      <Card
        title="Retrieve your result"
        subtitle={`Enter your ${linkInfo.identifierLabel} to view or download your individual result.`}
      >
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="result-organisation-select" className="mb-1.5 block text-xs font-medium text-ink">
                Organisation
              </label>
              <select
                id="result-organisation-select"
                className="input w-full"
                value={organisationId}
                onChange={(event) => setOrganisationId(event.target.value)}
                required
              >
                <option value="">Select an approved organisation</option>
                {(organisationsQuery.data ?? []).map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
                {!(
                  organisationsQuery.data ?? []
                ).some((org) => org.id === linkInfo.organisationId) && (
                  <option value={linkInfo.organisationId}>{linkInfo.organisationName}</option>
                )}
              </select>
              {organisationsQuery.isError && (
                <span className="mt-1 block text-[11px] text-danger">
                  Could not load the organisation list. The link's organisation is preselected.
                </span>
              )}
            </div>
            <div>
              <label htmlFor="result-identifier-input" className="mb-1.5 block text-xs font-medium text-ink">
                {linkInfo.identifierLabel}
              </label>
              <input
                id="result-identifier-input"
                className="input w-full"
                placeholder={`Enter your ${linkInfo.identifierLabel}`}
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
                required
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={lookup.isPending || !identifier.trim() || !organisationId}>
              {lookup.isPending ? 'Checking…' : 'View Result'}
            </Button>
            <button
              type="button"
              className="text-xs font-medium text-brand"
              onClick={() => setOrganisationId(linkInfo.organisationId)}
            >
              Use link organisation
            </button>
          </div>
          {lookup.isError && (
            <p className="rounded-lg border border-danger/20 bg-danger/[0.06] px-3 py-2 text-xs text-danger">
              {lookup.error instanceof Error ? lookup.error.message : 'Could not find a matching published result'}
            </p>
          )}
          <p className="text-xs text-muted">
            Link valid until {new Date(linkInfo.expiresAt).toLocaleString()}. Only the student matching the entered{' '}
            {linkInfo.identifierLabel} for this examination can retrieve this record.
          </p>
        </form>
      </Card>

      {resultData && (
        <Card
          title={`Result for ${resultData.candidate.name}`}
          subtitle={`${resultData.candidate.matchedIdentifierLabel}: ${resultData.candidate.matchedIdentifierValue}`}
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
            <div className="text-xs text-muted">
              Candidate Code: <span className="font-mono text-ink">{resultData.candidate.candidateCode}</span>
              {resultData.result.publishedAt && (
                <> · Published {new Date(resultData.result.publishedAt).toLocaleString()}</>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={downloading} onClick={() => void handleDownloadExcel()}>
                <Download size={15} /> {downloading ? 'Preparing…' : 'Download Excel (.xlsx)'}
              </Button>
              <Button variant="secondary" disabled={downloading} onClick={async () => {
                const idValue = resultData?.candidate.matchedIdentifierValue ?? identifier.trim();
                if (!idValue) return;
                setDownloading(true);
                setDownloadError(null);
                try {
                  const { blob, fileName } = await apiDownloadFile(
                    `/public/results/links/${encodeURIComponent(token)}/download-pdf`,
                    { method: 'POST', body: { organisationId, identifier: idValue }, skipAuth: true, defaultFileName: 'examination-result.pdf' },
                  );
                  saveBlobAsFile(blob, fileName);
                } catch (error) {
                  setDownloadError(error instanceof Error ? error.message : 'Unable to download PDF scorecard');
                } finally {
                  setDownloading(false);
                }
              }}>
                <Download size={15} /> {downloading ? 'Preparing…' : 'Download PDF'}
              </Button>
              <Button variant="ghost" onClick={() => window.print()}>
                <Printer size={15} /> Print
              </Button>
            </div>
          </div>
          {downloadError && (
            <p className="mb-3 rounded-lg border border-danger/20 bg-danger/[0.06] px-3 py-2 text-xs text-danger">
              {downloadError}
            </p>
          )}
          <CandidateResultCard result={resultData.result} />
        </Card>
      )}
    </div>
  );
}
