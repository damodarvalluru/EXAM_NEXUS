import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { apiGet, apiPost } from '../../lib/api-client';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState, ErrorBanner, LoadingRows } from '../../components/ui/DataState';

interface InAppNotification {
  id: string;
  tenantId: string | null;
  channel: string;
  templateKey: string;
  subject: string | null;
  body: string | null;
  status: string;
  readAt: string | null;
  createdAt: string;
}

export function InAppNotificationsCard() {
  const queryClient = useQueryClient();
  const notifications = useQuery({
    queryKey: ['notifications', 'inbox'],
    queryFn: ({ signal }) => apiGet<InAppNotification[]>('/notifications', { signal }),
    refetchInterval: 30_000,
  });
  const markRead = useMutation({
    mutationFn: (id: string) => apiPost(`/notifications/${encodeURIComponent(id)}/read`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });
  const markAllRead = useMutation({
    mutationFn: () => apiPost('/notifications/read-all'),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['notifications'] });
  const items = notifications.data ?? [];
  const unread = items.filter((item) => !item.readAt).length;

  return (
    <Card
      title="In-app notifications"
      subtitle="System messages issued to your account. Marking a message read updates your notification inbox."
      action={
        unread > 0 ? (
          <Button
            variant="secondary"
            loading={markAllRead.isPending}
            onClick={() => markAllRead.mutate()}
          >
            Mark all as read ({unread})
          </Button>
        ) : undefined
      }
    >
      {(notifications.isError || markRead.isError || markAllRead.isError) && (
        <ErrorBanner
          error={notifications.error ?? markRead.error ?? markAllRead.error}
          onRetry={() => {
            if (notifications.isError) void notifications.refetch();
            else void invalidate();
          }}
        />
      )}
      {notifications.isLoading ? (
        <LoadingRows count={3} />
      ) : items.length === 0 ? (
        <EmptyState message="No in-app notifications yet." />
      ) : (
        <ul className="space-y-2">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-line p-3"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <Bell size={15} className="mt-0.5 shrink-0 text-brand" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">
                    {item.subject || item.templateKey.replace(/[._]/g, ' ')}
                  </p>
                  {item.body && <p className="mt-1 text-xs text-muted">{item.body}</p>}
                  <p className="mt-1 text-[11px] text-muted">{new Date(item.createdAt).toLocaleString()}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={item.readAt ? 'neutral' : 'warning'}>
                  {item.readAt ? 'Read' : 'Unread'}
                </Badge>
                {!item.readAt && (
                  <Button
                    variant="ghost"
                    loading={markRead.isPending && markRead.variables === item.id}
                    onClick={() => markRead.mutate(item.id)}
                  >
                    Mark as read
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
