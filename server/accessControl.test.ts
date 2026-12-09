import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  AccessRateLimiter,
  constantTimeEqualAccessCode,
  createAccessControlMiddleware,
  DEFAULT_ACCESS_LOCKOUT_MS,
  DEFAULT_MAX_ACCESS_FAILURES,
} from './accessControl.ts';

test('constantTimeEqualAccessCode validates exact matches and rejects mismatches/empty values safely', () => {
  assert.equal(constantTimeEqualAccessCode('class-2026!', 'class-2026!'), true);
  assert.equal(constantTimeEqualAccessCode('課程密碼#1', '課程密碼#1'), true);

  // 同長度不同字元
  assert.equal(constantTimeEqualAccessCode('class-2026?', 'class-2026!'), false);

  // 不同長度（含前綴、多一字元、空字串、null/undefined）不得拋錯且須回傳 false
  assert.equal(constantTimeEqualAccessCode('class-2026', 'class-2026!'), false);
  assert.equal(constantTimeEqualAccessCode('class-2026!extra', 'class-2026!'), false);
  assert.equal(constantTimeEqualAccessCode('', 'class-2026!'), false);
  assert.equal(constantTimeEqualAccessCode(undefined, 'class-2026!'), false);
  assert.equal(constantTimeEqualAccessCode(null, 'class-2026!'), false);
  assert.equal(constantTimeEqualAccessCode('class-2026!', ''), false);
  assert.equal(constantTimeEqualAccessCode('', ''), false);
});

test('AccessRateLimiter locks an IP after 10 consecutive failures for 15 minutes and isolates other IPs', () => {
  const limiter = new AccessRateLimiter(DEFAULT_MAX_ACCESS_FAILURES, DEFAULT_ACCESS_LOCKOUT_MS);
  const ipA = '203.0.113.10';
  const ipB = '203.0.113.11';
  const t0 = 1_700_000_000_000;

  // 前 9 次失敗不應鎖定，剩餘次數由 9 遞減至 1
  for (let i = 1; i <= 9; i++) {
    const res = limiter.recordFailure(ipA, t0 + i * 1000);
    assert.equal(res.locked, false);
    assert.equal(res.consecutiveFailures, i);
    assert.equal(res.remainingAttempts, 10 - i);
    assert.equal(limiter.check(ipA, t0 + i * 1000).allowed, true);
  }

  // 第 10 次連續失敗觸發 15 分鐘鎖定
  const tenth = limiter.recordFailure(ipA, t0 + 10_000);
  assert.equal(tenth.locked, true);
  assert.equal(tenth.consecutiveFailures, 10);
  assert.equal(tenth.remainingAttempts, 0);
  assert.equal(tenth.retryAfterSeconds, 15 * 60);

  // 鎖定期間（第 14 分鐘）仍拒絕同一 IP，但其他 IP 不受影響
  const midLock = t0 + 10_000 + 14 * 60 * 1000;
  const checkMid = limiter.check(ipA, midLock);
  assert.equal(checkMid.allowed, false);
  assert.equal(checkMid.locked, true);
  assert.equal(checkMid.retryAfterSeconds, 60);
  assert.equal(limiter.check(ipB, midLock).allowed, true);

  // 滿 15 分鐘後自動解鎖並歸零計數
  const afterLock = t0 + 10_000 + 15 * 60 * 1000;
  const checkAfter = limiter.check(ipA, afterLock);
  assert.equal(checkAfter.allowed, true);
  assert.equal(checkAfter.locked, false);
  assert.equal(checkAfter.consecutiveFailures, 0);
  assert.equal(checkAfter.remainingAttempts, 10);
});

test('AccessRateLimiter reset clears prior failure streak upon valid login', () => {
  const limiter = new AccessRateLimiter(10, 15 * 60 * 1000);
  const ip = '198.51.100.42';
  const t0 = 1_700_000_000_000;

  for (let i = 0; i < 6; i++) {
    limiter.recordFailure(ip, t0 + i * 1000);
  }
  assert.equal(limiter.check(ip, t0 + 7000).consecutiveFailures, 6);

  limiter.reset(ip);
  assert.equal(limiter.check(ip, t0 + 8000).consecutiveFailures, 0);
  assert.equal(limiter.check(ip, t0 + 8000).remainingAttempts, 10);

  // 成功重設後再錯 6 次仍不會鎖定
  for (let i = 0; i < 6; i++) {
    const r = limiter.recordFailure(ip, t0 + 10_000 + i * 1000);
    assert.equal(r.locked, false);
  }
});

async function withMiddlewareServer(
  options: { expectedCode: string | undefined; getNow: () => number },
  run: (baseUrl: string) => Promise<void>,
) {
  const app = express();
  const limiter = new AccessRateLimiter(10, 15 * 60 * 1000);
  app.use(express.json());
  app.use(
    '/api',
    createAccessControlMiddleware({
      getExpectedCode: () => options.expectedCode,
      limiter,
      getClientIp: (req) => String(req.header('x-test-ip') || '127.0.0.1'),
      now: options.getNow,
    }),
  );
  app.get('/api/health', (_req, res) => {
    res.json({ ffmpeg: true, ffprobe: true, hasApiKey: true, accessRequired: false });
  });
  app.post('/api/echo', (req, res) => {
    res.json({ ok: true, body: req.body });
  });

  const server = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  try {
    const addr = server.address() as { port: number };
    await run(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

test('createAccessControlMiddleware keeps /api open when APP_ACCESS_CODE is unset', async () => {
  await withMiddlewareServer({ expectedCode: undefined, getNow: () => 1_700_000_000_000 }, async (baseUrl) => {
    const healthResp = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthResp.status, 200);
    const healthJson = await healthResp.json();
    assert.equal(healthJson.ffmpeg, true);

    const postResp = await fetch(`${baseUrl}/api/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hello: 'world' }),
    });
    assert.equal(postResp.status, 200);
  });
});

test('createAccessControlMiddleware protects /api/*, returns { accessRequired: true } on /api/health, and locks IP after 10 wrong attempts', async () => {
  let fakeNow = 1_700_000_000_000;
  await withMiddlewareServer({ expectedCode: 'secret-pass-99', getNow: () => fakeNow }, async (baseUrl) => {
    // 1. 無標頭探測 /api/health 多次應回 401 { accessRequired: true } 且不計入鎖定次數
    for (let i = 0; i < 12; i++) {
      const r = await fetch(`${baseUrl}/api/health`, {
        headers: { 'x-test-ip': '10.0.0.1' },
      });
      assert.equal(r.status, 401);
      const data = await r.json();
      assert.equal(data.accessRequired, true);
      assert.equal(data.locked, false);
    }

    // 2. 其他 /api/* 未帶密碼回傳 401 且包含白話錯誤
    const unauthPost = await fetch(`${baseUrl}/api/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-ip': '10.0.0.2' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthPost.status, 401);
    const unauthData = await unauthPost.json();
    assert.equal(unauthData.accessRequired, true);
    assert.equal(unauthData.error.code, 'ACCESS_CODE_REQUIRED');

    // 3. 正確密碼可通過所有 /api/*
    const validHealth = await fetch(`${baseUrl}/api/health`, {
      headers: { 'x-test-ip': '10.0.0.1', 'x-access-code': 'secret-pass-99' },
    });
    assert.equal(validHealth.status, 200);

    const validEcho = await fetch(`${baseUrl}/api/echo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-ip': '10.0.0.1',
        'x-access-code': 'secret-pass-99',
      },
      body: JSON.stringify({ test: 1 }),
    });
    assert.equal(validEcho.status, 200);

    // 4. 同一 IP 連續輸錯 10 次後鎖定 15 分鐘（期間連正確密碼也擋）
    for (let i = 1; i <= 9; i++) {
      const bad = await fetch(`${baseUrl}/api/health`, {
        headers: { 'x-test-ip': '10.0.0.3', 'x-access-code': `wrong-${i}` },
      });
      assert.equal(bad.status, 401);
      const badData = await bad.json();
      assert.equal(badData.locked, false);
      assert.equal(badData.remainingAttempts, 10 - i);
      assert.equal(badData.error.code, 'ACCESS_CODE_INVALID');
    }

    const tenthBad = await fetch(`${baseUrl}/api/health`, {
      headers: { 'x-test-ip': '10.0.0.3', 'x-access-code': 'wrong-10' },
    });
    assert.equal(tenthBad.status, 429);
    const lockData = await tenthBad.json();
    assert.equal(lockData.accessRequired, true);
    assert.equal(lockData.locked, true);
    assert.equal(lockData.error.code, 'ACCESS_LOCKED');

    // 鎖定期間即使帶正確密碼仍遭封鎖
    fakeNow += 5 * 60 * 1000;
    const stillLocked = await fetch(`${baseUrl}/api/echo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-ip': '10.0.0.3',
        'x-access-code': 'secret-pass-99',
      },
      body: JSON.stringify({}),
    });
    assert.equal(stillLocked.status, 429);

    // 滿 15 分鐘後自動解除，正確密碼恢復通行
    fakeNow += 10 * 60 * 1000;
    const unlocked = await fetch(`${baseUrl}/api/health`, {
      headers: { 'x-test-ip': '10.0.0.3', 'x-access-code': 'secret-pass-99' },
    });
    assert.equal(unlocked.status, 200);
  });
});
