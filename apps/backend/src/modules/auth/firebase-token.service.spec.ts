import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createHmac, createSign, generateKeyPairSync } from 'node:crypto';
import { FirebaseTokenService } from './firebase-token.service';

const PROJECT_ID = 'examnexus-test';
const ISSUER = `https://securetoken.google.com/${PROJECT_ID}`;
const JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'google-key-1', alg: 'RS256', use: 'sig' };

function fixture(projectId: string | undefined = PROJECT_ID, jwks?: { keys: unknown[] }) {
  const http = {
    request: jest.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify(jwks ?? { keys: [publicJwk] }),
      latencyMs: 1,
    })),
  };
  const config = { get: jest.fn(() => projectId) };
  return { service: new FirebaseTokenService(http as never, config as never), http };
}

interface TokenOptions {
  sub?: string;
  email?: string;
  emailVerified?: boolean;
  audience?: string;
  issuer?: string;
  expiresAt?: number;
  notBefore?: number;
  alg?: 'RS256' | 'HS256';
  kid?: string;
  includeEmail?: boolean;
}

function encode(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function idToken(options: TokenOptions = {}): string {
  const header = encode({ alg: options.alg ?? 'RS256', kid: options.kid ?? 'google-key-1', typ: 'JWT' });
  const claims: Record<string, unknown> = {
    iss: options.issuer ?? ISSUER,
    aud: options.audience ?? PROJECT_ID,
    sub: options.sub ?? 'google-sub',
    iat: Math.floor(Date.now() / 1000),
    exp: options.expiresAt ?? Math.floor(Date.now() / 1000) + 3600,
    ...(options.notBefore === undefined ? {} : { nbf: options.notBefore }),
  };
  if (options.includeEmail !== false) {
    claims.email = options.email ?? 'member@example.invalid';
    claims.email_verified = options.emailVerified ?? true;
  }
  const body = encode(claims);
  const signed = `${header}.${body}`;
  const signature =
    options.alg === 'HS256'
      ? createHmac('sha256', 'a-shared-secret-that-is-long-enough').update(signed).digest('base64url')
      : createSign('RSA-SHA256').update(signed).sign(privateKey).toString('base64url');
  return `${signed}.${signature}`;
}

describe('Firebase ID token verification', () => {
  it('verifies a Google-signed token against the configured project and normalises the email', async () => {
    const { service } = fixture();
    await expect(service.verify(idToken({ email: 'MiXeD@Example.INVALID' }))).resolves.toEqual({
      sub: 'google-sub',
      email: 'mixed@example.invalid',
    });
  });

  it('caches the public JWKS instead of fetching it for every login', async () => {
    const { service, http } = fixture();
    await service.verify(idToken());
    await service.verify(idToken());

    expect(http.request).toHaveBeenCalledTimes(1);
    expect(http.request).toHaveBeenCalledWith(
      expect.objectContaining({ url: JWKS_URL, method: 'GET' }),
    );
  });

  it.each([
    ['wrong audience', { audience: 'another-project' }],
    ['wrong issuer', { issuer: 'https://securetoken.google.com/another-project' }],
    ['unverified email', { emailVerified: false }],
    ['malformed email', { email: 'not-an-email' }],
    ['missing email claims', { includeEmail: false }],
    ['empty subject', { sub: '   ' }],
    ['expired token', { expiresAt: Math.floor(Date.now() / 1000) - 60 }],
    ['future nbf', { notBefore: Math.floor(Date.now() / 1000) + 3600 }],
    ['unknown key id', { kid: 'another-key' }],
    ['non-RSA algorithm', { alg: 'HS256' as const }],
  ] as const)('rejects a token with %s', async (_label, options) => {
    const { service } = fixture();
    await expect(service.verify(idToken(options))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token with a modified payload', async () => {
    const { service } = fixture();
    const [header, , signature] = idToken().split('.');
    const tampered = `${header}.${encode({ sub: 'attacker', email: 'member@example.invalid', email_verified: true, iss: ISSUER, aud: PROJECT_ID, exp: Math.floor(Date.now() / 1000) + 3600 })}.${signature}`;

    await expect(service.verify(tampered)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('fails closed when the Firebase project is not configured', async () => {
    const { service, http } = fixture('');
    await expect(service.verify(idToken())).rejects.toBeInstanceOf(ForbiddenException);
    expect(http.request).not.toHaveBeenCalled();
  });

  it('does not accept a token when the signing keys cannot be loaded', async () => {
    const http = { request: jest.fn(async () => ({ ok: false, status: 503, body: '', latencyMs: 1 })) };
    const config = { get: jest.fn(() => PROJECT_ID) };
    const service = new FirebaseTokenService(http as never, config as never);

    await expect(service.verify(idToken())).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
