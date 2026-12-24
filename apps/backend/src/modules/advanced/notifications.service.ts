import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async listForUser(tenantId: string | null, userId: string) {
    return this.prisma.withElevated((tx) =>
      tx.notification.findMany({
        where: {
          userId,
          ...(tenantId ? { OR: [{ tenantId }, { tenantId: null }] } : {}),
          channel: 'IN_APP',
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true,
          tenantId: true,
          channel: true,
          templateKey: true,
          subject: true,
          body: true,
          status: true,
          readAt: true,
          createdAt: true,
        },
      }),
    );
  }

  async unreadCount(tenantId: string | null, userId: string) {
    const count = await this.prisma.withElevated((tx) =>
      tx.notification.count({
        where: {
          userId,
          ...(tenantId ? { OR: [{ tenantId }, { tenantId: null }] } : {}),
          channel: 'IN_APP',
          readAt: null,
        },
      }),
    );
    return { count };
  }

  async markRead(id: string, tenantId: string | null, userId: string) {
    await this.prisma.withElevated((tx) =>
      tx.notification.updateMany({
        where: {
          id,
          userId,
          channel: 'IN_APP',
          ...(tenantId ? { OR: [{ tenantId }, { tenantId: null }] } : { tenantId: null }),
        },
        data: { readAt: new Date(), status: 'READ' },
      }),
    );
    return { ok: true };
  }

  async markAllRead(tenantId: string | null, userId: string) {
    await this.prisma.withElevated((tx) =>
      tx.notification.updateMany({
        where: {
          userId,
          ...(tenantId ? { OR: [{ tenantId }, { tenantId: null }] } : {}),
          channel: 'IN_APP',
          readAt: null,
        },
        data: { readAt: new Date(), status: 'READ' },
      }),
    );
    return { ok: true };
  }
}
