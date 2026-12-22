import type { AuditOutcome } from './enums';

export interface PlatformOverview {
  organisations: {
    total: number;
    verified: number;
    pending: number;
    suspended: number;
    byStatus: Array<{ status: string; count: number }>;
  };
  users: {
    total: number;
    active: number;
    superAdmins: number;
  };
  examinations: {
    total: number;
    live: number;
    scheduled: number;
    completed: number;
    cancelled: number;
    attempts: number;
  };
  integrations: {
    total: number;
    connected: number;
    syncActive: number;
    pending: number;
    failed: number;
    health: Array<{ status: string; count: number }>;
    lastSyncAt: string | null;
  };
  candidates: {
    total: number;
    active: number;
  };
  api: {
    requests24Hours: number;
    failures24Hours: number;
  };
  security: {
    openAlerts: number;
    criticalAlerts: number;
    openIncidents: number;
  };
  examinationsByType: Array<{ type: string; count: number }>;
  authentication: {
    last24Hours: number;
    failedLast24Hours: number;
    byOutcome: Array<{ outcome: string; count: number }>;
  };
  audit: {
    last24Hours: number;
  };
}

export interface AuditLogView {
  id: string;
  tenantId: string | null;
  actorEmail: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  outcome: AuditOutcome;
  ip: string | null;
  correlationId: string | null;
  createdAt: string;
}

export interface PermissionView {
  id: string;
  key: string;
  description: string | null;
  category: string | null;
}

export interface PlatformUserView {
  id: string;
  email: string | null;
  username: string | null;
  globalRole: string | null;
  status: string;
  tenantId: string | null;
  organisationName?: string | null;
  organisationSlug?: string | null;
  organisationStatus?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  designation?: string | null;
  departmentName?: string | null;
  tenantRoles?: string[];
  mfaEnabled?: boolean;
  restrictedUntil?: string | null;
  restrictionReason?: string | null;
  disabledUntil?: string | null;
  disableReason?: string | null;
  blacklistedAt?: string | null;
  blacklistReason?: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface UserStatusHistoryView {
  id: string;
  action: string;
  previousStatus: string | null;
  newStatus: string;
  reason: string | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  notifyEmail: boolean;
  notifySms: boolean;
  actorEmail: string | null;
  createdAt: string;
}

export interface AdminUserDetailView extends PlatformUserView {
  emailVerifiedAt: string | null;
  phoneVerifiedAt: string | null;
  lastLoginIp: string | null;
  restrictedAt: string | null;
  disabledAt: string | null;
  failedLoginCount: number;
  lockedUntil: string | null;
  history: UserStatusHistoryView[];
}

export interface AdminUserActivityView {
  authEvents: Array<{
    id: string;
    method: string;
    outcome: string;
    ip: string | null;
    location: string | null;
    createdAt: string;
  }>;
  auditLogs: Array<{
    id: string;
    action: string;
    resourceType: string;
    resourceId: string | null;
    outcome: string;
    examTitle?: string | null;
    studentName?: string | null;
    studentCode?: string | null;
    createdAt: string;
  }>;
}
