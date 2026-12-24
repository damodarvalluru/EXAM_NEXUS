import { Controller, Get, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Principal } from '@examnexus/shared';
import { CurrentPrincipal } from '../../common/decorators/current-principal.decorator';
import { NotificationsService } from './notifications.service';

@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'List in-app notifications for the current user' })
  list(@CurrentPrincipal() principal: Principal) {
    return this.notifications.listForUser(principal.tenantId ?? null, principal.userId);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Unread in-app notification count' })
  unreadCount(@CurrentPrincipal() principal: Principal) {
    return this.notifications.unreadCount(principal.tenantId ?? null, principal.userId);
  }

  @Post(':id/read')
  @ApiOperation({ summary: 'Mark a notification as read' })
  markRead(@Param('id') id: string, @CurrentPrincipal() principal: Principal) {
    return this.notifications.markRead(id, principal.tenantId ?? null, principal.userId);
  }

  @Post('read-all')
  @ApiOperation({ summary: 'Mark all in-app notifications as read' })
  markAllRead(@CurrentPrincipal() principal: Principal) {
    return this.notifications.markAllRead(principal.tenantId ?? null, principal.userId);
  }
}
