import crypto from 'node:crypto';
import type express from 'express';
import { mapErrorToPlainChinese } from '../src/utils/lectureLogic.ts';

export const DEFAULT_MAX_ACCESS_FAILURES = 10;
export const DEFAULT_ACCESS_LOCKOUT_MS = 15 * 60 * 1000;

/**
 * 以固定時間比較存取密碼，避免使用 === 造成時序側信道外洩或長度推斷。
 * 雙方先做 SHA-256 固定長度摘要，再呼叫 crypto.timingSafeEqual。
 */
export function constantTimeEqualAccessCode(
  provided: string | undefined | null,
  expected: string | undefined | null,
): boolean {
  if (typeof expected !== 'string' || expected.length === 0) return false;
  if (typeof provided !== 'string' || provided.length === 0) return false;

  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const providedDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

interface IpFailureRecord {
  consecutiveFailures: number;
  lockedUntilMs: number | null;
  lastAttemptMs: number;
}

export interface AccessCheckResult {
  allowed: boolean;
  locked: boolean;
  consecutiveFailures: number;
  remainingAttempts: number;
  retryAfterSeconds?: number;
}

export interface AccessFailureResult {
  locked: boolean;
  consecutiveFailures: number;
  remainingAttempts: number;
  retryAfterSeconds?: number;
}

/**
 * 記憶體內依來源 IP 統計存取密碼失敗次數：
 * 同一來源 IP 連續失敗達 maxFailures（預設 10 次）即鎖定 lockoutMs（預設 15 分鐘）。
 */
export class AccessRateLimiter {
  private readonly records = new Map<string, IpFailureRecord>();
  private readonly maxFailures: number;
  private readonly lockoutMs: number;
  private readonly maxTrackedIps: number;

  constructor(
    maxFailures = DEFAULT_MAX_ACCESS_FAILURES,
    lockoutMs = DEFAULT_ACCESS_LOCKOUT_MS,
    maxTrackedIps = 10_000,
  ) {
    this.maxFailures = Math.max(1, maxFailures);
    this.lockoutMs = Math.max(1_000, lockoutMs);
    this.maxTrackedIps = Math.max(100, maxTrackedIps);
  }

  private normalizeIp(ip: string | undefined | null): string {
    const trimmed = String(ip || '').trim();
    return trimmed || 'unknown';
  }

  private cleanupIfOversized(nowMs: number): void {
    if (this.records.size < this.maxTrackedIps) return;
    for (const [key, rec] of this.records.entries()) {
      const lockExpired = rec.lockedUntilMs !== null && nowMs >= rec.lockedUntilMs;
      const stale = nowMs - rec.lastAttemptMs > this.lockoutMs * 2;
      if (lockExpired || stale) {
        this.records.delete(key);
      }
    }
    while (this.records.size >= this.maxTrackedIps) {
      const firstKey = this.records.keys().next().value;
      if (!firstKey) break;
      this.records.delete(firstKey);
    }
  }

  check(ip: string | undefined | null, nowMs = Date.now()): AccessCheckResult {
    const key = this.normalizeIp(ip);
    const rec = this.records.get(key);
    if (!rec) {
      return {
        allowed: true,
        locked: false,
        consecutiveFailures: 0,
        remainingAttempts: this.maxFailures,
      };
    }

    if (rec.lockedUntilMs !== null) {
      if (nowMs < rec.lockedUntilMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((rec.lockedUntilMs - nowMs) / 1000));
        return {
          allowed: false,
          locked: true,
          consecutiveFailures: rec.consecutiveFailures,
          remainingAttempts: 0,
          retryAfterSeconds,
        };
      }
      // 鎖定時間已到：自動解除並歸零
      this.records.delete(key);
      return {
        allowed: true,
        locked: false,
        consecutiveFailures: 0,
        remainingAttempts: this.maxFailures,
      };
    }

    return {
      allowed: true,
      locked: false,
      consecutiveFailures: rec.consecutiveFailures,
      remainingAttempts: Math.max(0, this.maxFailures - rec.consecutiveFailures),
    };
  }

  recordFailure(ip: string | undefined | null, nowMs = Date.now()): AccessFailureResult {
    const key = this.normalizeIp(ip);
    const current = this.check(key, nowMs);
    if (current.locked) {
      return {
        locked: true,
        consecutiveFailures: current.consecutiveFailures,
        remainingAttempts: 0,
        retryAfterSeconds: current.retryAfterSeconds,
      };
    }

    this.cleanupIfOversized(nowMs);
    const nextFailures = current.consecutiveFailures + 1;
    if (nextFailures >= this.maxFailures) {
      const lockedUntilMs = nowMs + this.lockoutMs;
      this.records.set(key, {
        consecutiveFailures: nextFailures,
        lockedUntilMs,
        lastAttemptMs: nowMs,
      });
      return {
        locked: true,
        consecutiveFailures: nextFailures,
        remainingAttempts: 0,
        retryAfterSeconds: Math.max(1, Math.ceil(this.lockoutMs / 1000)),
      };
    }

    this.records.set(key, {
      consecutiveFailures: nextFailures,
      lockedUntilMs: null,
      lastAttemptMs: nowMs,
    });
    return {
      locked: false,
      consecutiveFailures: nextFailures,
      remainingAttempts: Math.max(0, this.maxFailures - nextFailures),
    };
  }

  reset(ip: string | undefined | null): void {
    const key = this.normalizeIp(ip);
    this.records.delete(key);
  }
}

export function extractClientIp(req: Pick<express.Request, 'ip' | 'socket'>): string {
  return String(req.ip || req.socket?.remoteAddress || 'unknown').trim() || 'unknown';
}

export interface AccessMiddlewareOptions {
  getExpectedCode: () => string | undefined | null;
  limiter: AccessRateLimiter;
  getClientIp?: (req: express.Request) => string;
  now?: () => number;
}

/**
 * 保護所有 /api/* 路由的中介軟體：
 * - APP_ACCESS_CODE 未設定或為空白時直接放行（維持既有公開行為）
 * - 已設定時檢查來源 IP 是否已遭鎖定（10 次錯誤鎖定 15 分鐘）
 * - GET /api/health 若未帶密碼標頭，回傳 401 { accessRequired: true } 且不計入錯誤次數
 * - 帶了錯誤密碼或其他 /api/* 未帶密碼，計入失敗次數並以固定時間比較驗證
 */
export function createAccessControlMiddleware(options: AccessMiddlewareOptions): express.RequestHandler {
  const getClientIp = options.getClientIp ?? extractClientIp;
  const getNow = options.now ?? (() => Date.now());

  return (req, res, next) => {
    const expectedCode = String(options.getExpectedCode() || '').trim();
    if (!expectedCode) {
      next();
      return;
    }

    const nowMs = getNow();
    const clientIp = getClientIp(req);
    const lockState = options.limiter.check(clientIp, nowMs);

    if (!lockState.allowed) {
      const retryAfterSeconds = lockState.retryAfterSeconds ?? Math.ceil(DEFAULT_ACCESS_LOCKOUT_MS / 1000);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        accessRequired: true,
        locked: true,
        retryAfterSeconds,
        error: mapErrorToPlainChinese({
          status: 429,
          code: 'ACCESS_LOCKED',
          retryAfterSeconds,
          stage: '驗證伺服器存取密碼',
          nowMs,
        }),
      });
      return;
    }

    const providedHeader = req.header('x-access-code');
    const providedCode = typeof providedHeader === 'string' ? providedHeader.trim() : '';
    const isHealthProbe = req.path === '/health' && req.method.toUpperCase() === 'GET';

    // 首頁載入自動探測 /api/health 且尚未輸入密碼時，不累計失敗次數，避免重新整理頁面就觸發鎖定
    if (isHealthProbe && !providedCode) {
      res.status(401).json({
        accessRequired: true,
        locked: false,
        error: mapErrorToPlainChinese({
          status: 401,
          code: 'ACCESS_CODE_REQUIRED',
          stage: '驗證伺服器存取密碼',
          nowMs,
        }),
      });
      return;
    }

    if (constantTimeEqualAccessCode(providedCode, expectedCode)) {
      options.limiter.reset(clientIp);
      next();
      return;
    }

    const failure = options.limiter.recordFailure(clientIp, nowMs);
    if (failure.locked) {
      const retryAfterSeconds = failure.retryAfterSeconds ?? Math.ceil(DEFAULT_ACCESS_LOCKOUT_MS / 1000);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        accessRequired: true,
        locked: true,
        retryAfterSeconds,
        error: mapErrorToPlainChinese({
          status: 429,
          code: 'ACCESS_LOCKED',
          retryAfterSeconds,
          stage: '驗證伺服器存取密碼',
          nowMs,
        }),
      });
      return;
    }

    const code = providedCode ? 'ACCESS_CODE_INVALID' : 'ACCESS_CODE_REQUIRED';
    res.status(401).json({
      accessRequired: true,
      locked: false,
      remainingAttempts: failure.remainingAttempts,
      error: mapErrorToPlainChinese({
        status: 401,
        code,
        remainingAttempts: failure.remainingAttempts,
        stage: '驗證伺服器存取密碼',
        nowMs,
      }),
    });
  };
}
