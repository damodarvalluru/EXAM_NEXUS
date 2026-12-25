import { useQuery } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiGet } from '../lib/api-client';

export function NotificationBell() {
  const unread = useQuery({
    queryKey: ['notifications', 'unread-count'],
    queryFn: ({ signal }) => apiGet<{ count: number }>('/notifications/unread-count', { signal }),
    refetchInterval: 30_000,
  });
  const count = unread.data?.count ?? 0;

  return (
    <Link
      to="/org/notifications"
      className="relative rounded-lg p-2 text-muted no-underline transition hover:bg-surface-2 hover:text-ink"
      aria-label={count > 0 ? `Notifications (${count} unread)` : 'Notifications'}
      title="Notifications"
    >
      <Bell size={18} aria-hidden="true" />
      {count > 0 && (
        <span className="absolute right-0.5 top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-brand px-1 text-[10px] font-bold text-on-brand">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  );
}
