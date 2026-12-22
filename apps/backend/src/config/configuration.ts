export default () => {
  const environment = process.env.NODE_ENV ?? 'development';
  const normalizeOrigin = (value: string): string => value.trim().replace(/\/+$/, '');
  const corsOrigins = (process.env.CORS_ORIGINS ?? process.env.CORS_ORIGIN ?? 'http://localhost:5173')
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);
  // Vite can fall back to 5174 when 5173 is occupied. Keep that development
  // port usable without widening the production allow-list.
  if (environment !== 'production' && !corsOrigins.includes('http://localhost:5174')) {
    corsOrigins.push('http://localhost:5174');
  }
  // The Vercel frontend proxies /api through its public domain, so the browser
  // sends that origin to the backend even though the call is same-origin to the
  // user. Keep it allow-listed when the backend runs in production.
  if (environment === 'production') {
    const publicWebOrigin = process.env.WEB_PUBLIC_URL ? normalizeOrigin(process.env.WEB_PUBLIC_URL) : '';
    for (const origin of [
      publicWebOrigin,
      'https://examnexus-five.vercel.app',
      'https://examnexus-mr-damodar.vercel.app',
      'https://examnexus-git-main-mr-damodar.vercel.app',
    ]) {
      if (origin && !corsOrigins.includes(origin)) corsOrigins.push(origin);
    }
  }

  const configuredAllowlist = (process.env.INTEGRATION_OUTBOUND_ALLOWLIST ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase().replace(/^\./, ''))
    .filter(Boolean);
  const firebaseProjectId =
    process.env.FIREBASE_PROJECT_ID ?? process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? '';
  const resendApiKey = process.env.RESEND_API_KEY ?? '';
  const geminiApiKey = process.env.GEMINI_API_KEY ?? '';
  const openAiApiKey = process.env.OPENAI_API_KEY ?? '';
  const openAiBaseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1';
  const twilioConfigured = Boolean(
    process.env.TWILIO_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_PHONE,
  );
  // Provider hosts are permitted only when their credentials are present. The
  // rest of the integration gateway remains pinned to the configured allow-list.
  const outboundAllowlist = [...configuredAllowlist];
  if (firebaseProjectId) outboundAllowlist.push('www.googleapis.com');
  if (resendApiKey) outboundAllowlist.push('api.resend.com');
  if (twilioConfigured) outboundAllowlist.push('api.twilio.com');
  if (geminiApiKey) outboundAllowlist.push('generativelanguage.googleapis.com');
  if (openAiApiKey) {
    try {
      outboundAllowlist.push(new URL(openAiBaseUrl).hostname.toLowerCase());
    } catch {
      outboundAllowlist.push('api.openai.com');
    }
  }

  return {
    app: {
      environment,
      port: Number.parseInt(process.env.API_PORT ?? process.env.PORT ?? '3000', 10),
      webPublicUrl: process.env.WEB_PUBLIC_URL ?? (environment === 'production' ? '' : 'http://localhost:5173'),
      corsOrigin: corsOrigins[0] ?? 'http://localhost:5173',
      corsOrigins,
      jsonBodyLimit: process.env.API_JSON_BODY_LIMIT?.trim() || '25mb',
      cookieDomain: process.env.COOKIE_DOMAIN ?? 'localhost',
      trustProxy:
        (process.env.TRUST_PROXY ?? (environment === 'production' ? 'true' : 'false')).toLowerCase() ===
        'true',
    },
  database: {
    url: process.env.DATABASE_URL ?? '',
    directUrl: process.env.DIRECT_URL ?? '',
  },
  redis: {
    url: process.env.REDIS_URL ?? 'redis://localhost:6379',
  },
  security: {
    jwtAccessSecret: process.env.JWT_ACCESS_SECRET ?? '',
    jwtRefreshSecret: process.env.JWT_REFRESH_SECRET ?? '',
    encryptionMasterKey: process.env.ENCRYPTION_MASTER_KEY ?? '',
  },
  storage: {
    driver: process.env.STORAGE_DRIVER ?? 'local',
    endpoint: process.env.S3_ENDPOINT ?? '',
    region: process.env.S3_REGION ?? 'us-east-1',
    bucket: process.env.S3_BUCKET ?? '',
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
    forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true').toLowerCase() === 'true',
    localPath: process.env.STORAGE_LOCAL_PATH ?? `${process.cwd()}/storage`,
  },
  integrations: {
    // Comma-separated HTTPS hostnames (optionally with leading dot for subdomains).
    // Empty means any public host is permitted; production deployments should pin it.
    // Configured provider hosts are added above only when credentials exist.
    outboundAllowlist: [...new Set(outboundAllowlist)].join(','),
    webhookToleranceSeconds: Math.max(
      1,
      Number.parseInt(process.env.WEBHOOK_TOLERANCE_SECONDS ?? '300', 10) || 300,
    ),
    retryEnabled: (process.env.WEBHOOK_RETRY_ENABLED ?? 'false').toLowerCase() === 'true',
    retryIntervalMs: Math.max(
      1_000,
      Number.parseInt(process.env.WEBHOOK_RETRY_INTERVAL_MS ?? '30000', 10) || 30000,
    ),
    retryBatchSize: Math.max(
      1,
      Number.parseInt(process.env.WEBHOOK_RETRY_BATCH_SIZE ?? '20', 10) || 20,
    ),
    oauthStateTtlSeconds: Math.max(
      60,
      Number.parseInt(process.env.OAUTH_STATE_TTL_SECONDS ?? '600', 10) || 600,
    ),
  },
  alerts: {
    webhookUrl: process.env.ALERT_WEBHOOK_URL ?? '',
    escalationMinutes: Math.max(
      1,
      Number.parseInt(process.env.ALERT_ESCALATION_MINUTES ?? '15', 10) || 15,
    ),
    onCallAlias: process.env.ALERT_ONCALL_ALIAS ?? 'platform-oncall',
    slaMinutes: Math.max(1, Number.parseInt(process.env.ALERT_SLA_MINUTES ?? '60', 10) || 60),
  },
  firebase: {
    // Browser keys are safe to expose; all tokens are verified server-side.
    projectId: firebaseProjectId,
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? '',
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? '',
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? '',
  },
  notifications: {
    emailWebhookUrl: process.env.NOTIFICATION_EMAIL_WEBHOOK_URL ?? '',
    smsWebhookUrl: process.env.NOTIFICATION_SMS_WEBHOOK_URL ?? '',
    fromAddress: process.env.NOTIFICATION_FROM_ADDRESS ?? 'noreply@examnexus.local',
    emailProvider: process.env.NOTIFICATION_EMAIL_PROVIDER ?? (resendApiKey ? 'RESEND' : 'NONE'),
    resendApiKey,
    resendFrom: process.env.RESEND_FROM ?? process.env.NOTIFICATION_FROM_ADDRESS ?? 'onboarding@resend.dev',
    twilioSid: process.env.TWILIO_SID ?? '',
    twilioAuthToken: process.env.TWILIO_AUTH_TOKEN ?? '',
    twilioFrom: process.env.TWILIO_PHONE ?? '',
    twilioWhatsappFrom: process.env.TWILIO_WHATSAPP_FROM ?? '',
    contactEmail: process.env.CONTACT_NOTIFY_EMAIL ?? '',
    contactWhatsapp: process.env.CONTACT_NOTIFY_WHATSAPP ?? '',
  },
  billing: {
    providerBaseUrl: process.env.BILLING_PROVIDER_BASE_URL ?? '',
    keyId: process.env.BILLING_PROVIDER_KEY_ID ?? '',
    keySecret: process.env.BILLING_PROVIDER_KEY_SECRET ?? '',
    webhookSecret: process.env.BILLING_WEBHOOK_SECRET ?? '',
  },
  ai: {
    geminiApiKey,
    geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-2.0-flash',
    openAiApiKey,
    openAiModel: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
    openAiBaseUrl,
  },
  };
};
