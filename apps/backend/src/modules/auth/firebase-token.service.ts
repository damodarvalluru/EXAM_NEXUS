import { ForbiddenException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createPublicKey, verify as verifySignature, type JsonWebKey } from 'node:crypto';
import { ERROR_CODES } from '@examnexus/shared';
import { OutboundHttpService } from '../../common/net/outbound-http.service';

/**
 * Firebase has no Admin private key in this deployment: ID tokens are verified
 * with Google's public signing keys only. Parsing and verification use
 * node:crypto so the backend keeps working under its CommonJS runtime.
 * The token determines *who* is calling, never their tenant or role.
 */
const GOOGLE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const JWKS_CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_TOKEN_LENGTH = 4096;
const MAX_JWKS_BYTES = 256 * 1024;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface SigningJwk extends JsonWebKey {
  kid: string;
  kty: 'RSA';
  n: string;
  e: string;
  alg?: string;
  use?: string;
}

interface JwtHeader {
  alg?: unknown;
  kid?: unknown;
}

interface JwtClaims {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  exp?: unknown;
  nbf?: unknown;
  email?: unknown;
  email_verified?: unknown;
}

export interface VerifiedFirebaseToken {
  sub: string;
  /** Normalised (lowercase) verified email address. */
  email: string;
}

@Injectable()
export class FirebaseTokenService {
  private readonly logger = new Logger(FirebaseTokenService.name);
  private cachedKeys: SigningJwk[] | null = null;
  private cachedUntil = 0;
  private pendingFetch: Promise<SigningJwk[]> | null = null;

  constructor(
    private readonly http: OutboundHttpService,
    private readonly config: ConfigService,
  ) {}

  async verify(idToken: string): Promise<VerifiedFirebaseToken> {
    const projectId = this.requireProjectId();
    if (typeof idToken !== 'string' || !idToken.trim() || idToken.length > MAX_TOKEN_LENGTH) {
      throw this.invalidToken();
    }

    const parts = idToken.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) throw this.invalidToken();
    const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];

    const header = this.parseSegment<JwtHeader>(encodedHeader);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim()) {
      throw this.invalidToken();
    }

    let keys: SigningJwk[];
    try {
      keys = await this.loadKeys();
    } catch (error) {
      this.logger.warn(
        `Google signing keys unavailable: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Google token verification is temporarily unavailable',
      });
    }

    const jwk = keys.find(
      (candidate) =>
        candidate.kid === header.kid &&
        (!candidate.use || candidate.use === 'sig') &&
        (!candidate.alg || candidate.alg === 'RS256'),
    );
    if (!jwk) throw this.invalidToken();

    try {
      const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
      const signatureValid = verifySignature(
        'RSA-SHA256',
        Buffer.from(`${encodedHeader}.${encodedPayload}`),
        publicKey,
        Buffer.from(encodedSignature, 'base64url'),
      );
      if (!signatureValid) throw this.invalidToken();
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw this.invalidToken();
    }

    const claims = this.parseSegment<JwtClaims>(encodedPayload);
    const now = Math.floor(Date.now() / 1000);
    if (
      claims.iss !== `https://securetoken.google.com/${projectId}` ||
      claims.aud !== projectId ||
      typeof claims.exp !== 'number' ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= now ||
      (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > now)) ||
      typeof claims.sub !== 'string' ||
      !claims.sub.trim() ||
      claims.sub.length > 256 ||
      claims.email_verified !== true ||
      typeof claims.email !== 'string' ||
      claims.email.length > 320 ||
      !EMAIL_PATTERN.test(claims.email)
    ) {
      throw this.invalidToken();
    }

    return { sub: claims.sub, email: claims.email.toLowerCase() };
  }

  private parseSegment<T>(segment: string): T {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('not an object');
      }
      return parsed as T;
    } catch {
      throw this.invalidToken();
    }
  }

  private requireProjectId(): string {
    const projectId = this.config.get<string>('firebase.projectId')?.trim();
    if (!projectId) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Google sign-in is not configured',
      });
    }
    return projectId;
  }

  private invalidToken(): UnauthorizedException {
    return new UnauthorizedException({
      code: ERROR_CODES.UNAUTHENTICATED,
      message: 'Invalid Google identity token',
    });
  }

  private async loadKeys(): Promise<SigningJwk[]> {
    const now = Date.now();
    if (this.cachedKeys && this.cachedUntil > now) return this.cachedKeys;
    if (this.pendingFetch) return this.pendingFetch;

    this.pendingFetch = this.fetchKeys()
      .then((keys) => {
        this.cachedKeys = keys;
        this.cachedUntil = Date.now() + JWKS_CACHE_TTL_MS;
        return keys;
      })
      .finally(() => {
        this.pendingFetch = null;
      });
    return this.pendingFetch;
  }

  private async fetchKeys(): Promise<SigningJwk[]> {
    const response = await this.http.request({
      url: GOOGLE_JWKS_URL,
      method: 'GET',
      headers: { accept: 'application/json' },
      timeoutMs: 5000,
      maxBytes: MAX_JWKS_BYTES,
    });
    if (!response.ok) throw new Error(`Google JWKS request returned ${response.status}`);

    const body = JSON.parse(response.body) as { keys?: unknown };
    if (!Array.isArray(body.keys)) throw new Error('Google JWKS response is malformed');
    const keys = body.keys.filter(isSigningRsaJwk);
    if (!keys.length) throw new Error('No usable Google signing keys');
    return keys;
  }
}

function isSigningRsaJwk(value: unknown): value is SigningJwk {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const jwk = value as SigningJwk;
  return (
    jwk.kty === 'RSA' &&
    typeof jwk.kid === 'string' &&
    jwk.kid.trim().length > 0 &&
    typeof jwk.n === 'string' &&
    typeof jwk.e === 'string' &&
    (!jwk.use || jwk.use === 'sig') &&
    (!jwk.alg || jwk.alg === 'RS256')
  );
}
