import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { StudentPortalRequestView } from '@examnexus/shared';
import { apiGet, apiPost } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, ErrorBanner, LoadingRows, PageHeader } from '../../components/ui/DataState';

function severityTone(severity: StudentPortalRequestView['severity']) {
  return severity === 'HIGH' ? 'danger' : 'warning';
}

export function StudentPortalRequestsPage() {
  const queryClient = useQueryClient();
  const requests = useQuery({
    queryKey: ['tenant', 'student-access-requests'],
    queryFn: ({ signal }) =>
      apiGet<StudentPortalRequestView[]>('/organisations/me/student-access-requests', { signal }),
    refetchInterval: 5000,
  });
  const handle = useMutation({
    mutationFn: (id: string) =>
      apiPost(`/organisations/me/student-access-requests/${encodeURIComponent(id)}/handle`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tenant', 'student-access-requests'] }),
  });

  if (requests.isError) {
    return <ErrorBanner error={requests.error} onRetry={() => void requests.refetch()} />;
  }
  if (requests.isLoading || !requests.data) return <LoadingRows count={4} />;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Student notifications"
        subtitle="Enrolment requests and examination-access issues routed to this organisation."
      />
      {handle.isError && (
        <p className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-xs text-danger">
          {handle.error instanceof Error ? handle.error.message : 'Could not update the notification.'}
        </p>
      )}
      {requests.data.length === 0 ? (
        <Card><EmptyState message="There are no student requests or notifications." /></Card>
      ) : (
        <div className="space-y-4">
          {requests.data.map((item) => (
            <Card key={item.id}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-ink">
                    {item.requestType === 'ENROLMENT' ? 'Enrolment request' : 'Student access issue'}
                  </h2>
                  <p className="mt-1 text-xs text-muted">
                    {item.examinationTitle} · {new Date(item.createdAt).toLocaleString()}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Badge tone={severityTone(item.severity)}>{item.severity}</Badge>
                  <Badge tone={item.status === 'OPEN' ? 'warning' : 'success'}>{item.status}</Badge>
                </div>
              </div>
              <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-2">
                <div><dt className="text-muted">Student</dt><dd className="mt-1 font-medium text-ink">{item.candidateName}</dd></div>
                <div><dt className="text-muted">Roll Number</dt><dd className="mt-1 font-medium text-ink">{item.rollNumber || 'Not provided'}</dd></div>
                {item.studentDetails &&
                  Object.entries(item.studentDetails)
                    .filter(([key, value]) => !['firstName', 'lastName', 'rollNumber'].includes(key) && value)
                    .map(([key, value]) => (
                      <div key={key}>
                        <dt className="capitalize text-muted">{key.replace(/[A-Z]/g, (letter) => ` ${letter}`)}</dt>
                        <dd className="mt-1 break-words font-medium text-ink">{value}</dd>
                      </div>
                    ))}
                {item.query && (
                  <div className="sm:col-span-2">
                    <dt className="text-muted">Query / issue</dt>
                    <dd className="mt-1 whitespace-pre-wrap text-ink">{item.query}</dd>
                  </div>
                )}
              </dl>
              <div className="mt-4 flex flex-wrap gap-2">
                {item.requestType === 'ENROLMENT' && (
                  <Link
                    to={`/org/candidates?requestId=${encodeURIComponent(item.id)}${item.candidateId ? `&candidateId=${encodeURIComponent(item.candidateId)}` : ''}`}
                    className="inline-flex items-center rounded-md bg-brand px-3 py-2 text-xs font-medium text-white no-underline"
                  >
                    Enrol Student
                  </Link>
                )}
                {item.status === 'OPEN' && (
                  <Button
                    variant="secondary"
                    disabled={handle.isPending}
                    onClick={() => handle.mutate(item.id)}
                  >
                    Mark handled
                  </Button>
                )}
                {item.status === 'HANDLED' && item.handledAt && (
                  <span className="self-center text-xs text-muted">
                    Handled {new Date(item.handledAt).toLocaleString()}
                  </span>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
