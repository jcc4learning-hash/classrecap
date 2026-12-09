import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer as createViteServer } from 'vite';

/**
 * ============================================================================
 * 模型與分段處理設定區：集中定義於 ./src/config/models.ts
 * 若需更換轉錄、摘要、考題或思辨模型名稱，請直接編輯 src/config/models.ts
 * ============================================================================
 */
import { APP_CONFIG } from './src/config/models.ts';
import type { PlainErrorDetail, TranscriptUtterance } from './src/types/lecture.ts';
import {
  buildSegmentJobDedupKey,
  buildSegmentPlan,
  classifyQuotaError,
  isExpiredByAge,
  mapErrorToPlainChinese,
  secondsToHms,
  type QuotaClassification,
  type SimulateQuotaKind,
} from './src/utils/lectureLogic.ts';
import {
  assertAllowedModelOrDefault,
  critiqueSocraticResponse,
  generateCriticalThinking,
  generateLectureQuiz,
  generateLectureSummary,
  getMediaToolsStatus,
  gradeShortAnswer,
  initMediaTools,
  probeAudioDuration,
  probeRemoteMediaAudioStream,
  transcribeSegmentWithFallbacks,
  transcribeYoutubeSegment,
} from './server/geminiPipeline.ts';
import {
  downloadRemoteAudioSafely,
  resolveMediaSourceUrl,
} from './server/sourceResolver.ts';
import {
  AccessRateLimiter,
  createAccessControlMiddleware,
  DEFAULT_ACCESS_LOCKOUT_MS,
  DEFAULT_MAX_ACCESS_FAILURES,
} from './server/accessControl.ts';
import { parseYoutubeUrl } from './src/utils/lectureLogic.ts';

const UPLOAD_ROOT = path.resolve(os.tmpdir(), 'lecture-analyzer-uploads');
fs.mkdirSync(UPLOAD_ROOT, { recursive: true });

interface ServerAudioSession {
  id: string;
  filePath: string;
  originalName: string;
  mimeType: string;
  durationSeconds: number;
  createdAt: number;
}

const audioSessions = new Map<string, ServerAudioSession>();

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOAD_ROOT);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^a-z0-9.]/g, '');
    cb(null, `${crypto.randomUUID()}${ext || '.audio'}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 2 * 1024 * 1024 * 1024, // 支援高達 2GB（3 小時以上錄音）
  },
});

const PRESERVED_EXPLICIT_CODES = new Set([
  'INVALID_URL',
  'BLOCKED_PRIVATE_IP',
  'AUTH_REQUIRED',
  'REMOTE_FILE_TOO_LARGE',
  'DOWNLOAD_STALLED',
  'DOWNLOAD_INTERRUPTED',
  'RSS_PARSE_ERROR',
  'NO_AUDIO_ENCLOSURE',
  'NOT_AUDIO_FILE',
  'UNREACHABLE_URL',
  'UNSUPPORTED_SOURCE_PLATFORM',
  'YOUTUBE_UNAVAILABLE',
  'YOUTUBE_RESTRICTED',
  'YOUTUBE_PLAYLIST_NOT_SUPPORTED',
  'SESSION_EXPIRED',
  'QUOTA_PER_MINUTE',
  'QUOTA_PER_DAY',
  'QUOTA_SPEND_CAP',
  'QUOTA_UNKNOWN',
  'MODEL_NOT_ALLOWED',
  'MODEL_UNSUPPORTED_FEATURE',
  'ACCESS_CODE_REQUIRED',
  'ACCESS_CODE_INVALID',
  'ACCESS_LOCKED',
]);

function toPlainErrorWithStatus(
  err: unknown,
  context: { stage: string; segmentRange?: string; fileNameHint?: string },
): { status: number; plainError: PlainErrorDetail } {
  const anyErr = err as {
    status?: number;
    code?: string;
    message?: string;
    details?: unknown;
    quotaClassification?: QuotaClassification;
    preservedRawMessage?: string;
  };
  const msg = String(anyErr?.message || 'Unknown error');
  let status = anyErr?.status || 500;
  let explicitCode = anyErr?.code;
  const quotaClass = anyErr?.quotaClassification || classifyQuotaError(err);

  if (explicitCode === 'FFMPEG_MISSING' || msg.includes('FFMPEG_MISSING') || msg.includes('ENOENT')) {
    status = 500;
    explicitCode = 'FFMPEG_MISSING';
  } else if (explicitCode && PRESERVED_EXPLICIT_CODES.has(explicitCode.toUpperCase())) {
    explicitCode = explicitCode.toUpperCase();
    if (explicitCode.startsWith('QUOTA_')) status = 429;
    if (explicitCode === 'MODEL_NOT_ALLOWED') status = 400;
  } else if (quotaClass || msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    status = 429;
  } else if (msg.includes('401') || msg.includes('API_KEY_INVALID') || msg.includes('Missing GEMINI_API_KEY')) {
    status = 401;
  } else if (msg.includes('403') || msg.includes('PERMISSION_DENIED')) {
    status = 403;
  } else if (msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('aborted')) {
    status = 504;
  } else if (msg.includes('unsupported') || msg.includes('ffprobe')) {
    status = 400;
  }

  const plainError = mapErrorToPlainChinese({
    status,
    code: explicitCode,
    message: anyErr?.preservedRawMessage || msg,
    details: anyErr?.details,
    quotaClassification: quotaClass,
    stage: context.stage,
    segmentRange: context.segmentRange,
    fileNameHint: context.fileNameHint,
  });

  return { status, plainError };
}

function sendPlainError(
  res: express.Response,
  err: unknown,
  context: { stage: string; segmentRange?: string; fileNameHint?: string },
) {
  const { status, plainError } = toPlainErrorWithStatus(err, context);
  res.status(status).json({ error: plainError });
}

function isSimulateQuotaEnabled(): boolean {
  return process.env.ALLOW_SIMULATE_QUOTA === 'true';
}

function buildSimulatedQuotaRawError(kind: SimulateQuotaKind): Record<string, unknown> {
  if (kind === 'per_minute') {
    return {
      status: 429,
      message:
        'Quota exceeded for quota metric "Generate content API requests per minute" and limit "GenerateRequestsPerMinutePerProjectPerModel-FreeTier". Please retry in 5s.',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: [
            {
              quotaMetric:
                'generativelanguage.googleapis.com/generate_content_free_tier_requests',
              quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
            },
          ],
        },
        {
          '@type': 'type.googleapis.com/google.rpc.RetryInfo',
          retryDelay: '5s',
        },
      ],
    };
  }

  if (kind === 'per_day') {
    return {
      status: 429,
      message:
        'Quota exceeded for quota metric "Generate content API requests per day" and limit "GenerateRequestsPerDayPerProjectPerModel-FreeTier".',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: [
            {
              quotaMetric:
                'generativelanguage.googleapis.com/generate_content_free_tier_requests',
              quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
            },
          ],
        },
      ],
    };
  }

  if (kind === 'spend_cap') {
    return {
      status: 429,
      message:
        'RESOURCE_EXHAUSTED: Project billing spend cap has been reached. Adjust your budget or spending cap in Google AI Studio.',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
          reason: 'BILLING_SPEND_CAP_EXCEEDED',
        },
      ],
    };
  }

  return {
    status: 429,
    message: 'RESOURCE_EXHAUSTED',
    details: [],
  };
}

function maybeRespondSimulatedQuota(
  req: express.Request,
  res: express.Response,
  context: { stage: string; segmentRange?: string; fileNameHint?: string },
): boolean {
  if (!isSimulateQuotaEnabled()) return false;
  const rawHeader = req.header('x-simulate-quota')?.trim().toLowerCase();
  if (
    rawHeader !== 'per_minute' &&
    rawHeader !== 'per_day' &&
    rawHeader !== 'spend_cap' &&
    rawHeader !== 'unknown'
  ) {
    return false;
  }

  const simulated = buildSimulatedQuotaRawError(rawHeader);
  const quotaClass = classifyQuotaError(simulated);
  const enriched = Object.assign(new Error(String(simulated.message || 'RESOURCE_EXHAUSTED')), {
    status: 429,
    details: simulated.details,
    quotaClassification: quotaClass ?? undefined,
    preservedRawMessage: JSON.stringify({
      simulated: true,
      simulateKind: rawHeader,
      status: simulated.status,
      message: simulated.message,
      details: simulated.details,
    }),
  });

  console.warn('[gemini-429-quota-simulated]', JSON.stringify({ stage: context.stage, kind: rawHeader }));
  sendPlainError(res, enriched, context);
  return true;
}

interface PendingChunkUpload {
  uploadId: string;
  filePath: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  totalChunks: number;
  receivedChunks: Set<number>;
  createdAt: number;
}

const pendingUploads = new Map<string, PendingChunkUpload>();

interface TranscriptionJob {
  jobId: string;
  dedupKey: string;
  serverSessionId: string;
  segmentIndex: number;
  status: 'running' | 'done' | 'failed';
  startedAt: number;
  finishedAt?: number;
  result?: {
    utterances: TranscriptUtterance[];
    didSubSplit: boolean;
    durationMs: number;
    modelUsed?: string;
  };
  error?: PlainErrorDetail;
}

const transcriptionJobs = new Map<string, TranscriptionJob>();

interface RemoteDownloadJob {
  jobId: string;
  audioUrl: string;
  status: 'downloading' | 'probing' | 'done' | 'failed';
  downloadedBytes: number;
  totalBytes: number | null;
  startedAt: number;
  finishedAt?: number;
  result?: {
    serverSessionId: string;
    durationSeconds: number;
    segments: ReturnType<typeof buildSegmentPlan>;
    fileName: string;
    fileSize: number;
    mimeType: string;
    models: {
      transcription: string;
      summary: string;
      quiz: string;
      criticalThinking: string;
    };
  };
  error?: PlainErrorDetail;
}

const downloadJobs = new Map<string, RemoteDownloadJob>();

async function cleanupLeftoverUploadFiles(): Promise<void> {
  try {
    const entries = await fsp.readdir(UPLOAD_ROOT);
    await Promise.all(
      entries.map((name) =>
        fsp.rm(path.join(UPLOAD_ROOT, name), { recursive: true, force: true }).catch(() => {}),
      ),
    );
  } catch {
    // UPLOAD_ROOT may not exist yet or be empty
  }
}

async function cleanupExpiredServerState(): Promise<void> {
  const now = Date.now();

  for (const [id, session] of audioSessions.entries()) {
    if (isExpiredByAge(session.createdAt, now, APP_CONFIG.SESSION_TTL_MS)) {
      audioSessions.delete(id);
      await fsp.unlink(session.filePath).catch(() => {});
    }
  }

  for (const [uploadId, pending] of pendingUploads.entries()) {
    if (isExpiredByAge(pending.createdAt, now, APP_CONFIG.SESSION_TTL_MS)) {
      pendingUploads.delete(uploadId);
      await fsp.unlink(pending.filePath).catch(() => {});
    }
  }

  for (const [jobId, job] of transcriptionJobs.entries()) {
    if (
      job.status !== 'running' &&
      job.finishedAt &&
      isExpiredByAge(job.finishedAt, now, APP_CONFIG.COMPLETED_JOB_TTL_MS)
    ) {
      transcriptionJobs.delete(jobId);
    }
  }

  for (const [jobId, job] of downloadJobs.entries()) {
    if (
      (job.status === 'done' || job.status === 'failed') &&
      job.finishedAt &&
      isExpiredByAge(job.finishedAt, now, APP_CONFIG.COMPLETED_JOB_TTL_MS)
    ) {
      downloadJobs.delete(jobId);
    }
  }
}

async function startServer() {
  await cleanupLeftoverUploadFiles();
  await initMediaTools();
  const cleanupTimer = setInterval(() => {
    void cleanupExpiredServerState();
  }, APP_CONFIG.CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '25mb' }));

  const accessLimiter = new AccessRateLimiter(
    DEFAULT_MAX_ACCESS_FAILURES,
    DEFAULT_ACCESS_LOCKOUT_MS,
  );
  app.use(
    '/api',
    createAccessControlMiddleware({
      getExpectedCode: () => process.env.APP_ACCESS_CODE,
      limiter: accessLimiter,
    }),
  );

  // 0. 系統環境健康檢查（不回傳金鑰內容）
  app.get('/api/health', (_req, res) => {
    const tools = getMediaToolsStatus();
    res.json({
      ffmpeg: tools.ffmpeg,
      ffprobe: tools.ffprobe,
      hasApiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      allowSimulateQuota: isSimulateQuotaEnabled(),
      accessRequired: false,
    });
  });

  // 1A. 初始化分塊上傳（解決雲端閘道器 32MB 單次請求限制）
  app.post('/api/audio/upload/init', async (req, res) => {
    const { fileName, fileSize, mimeType, totalChunks } = req.body || {};
    const safeName = String(fileName || 'audio');
    const ext = path.extname(safeName).replace('.', '').toLowerCase();
    const allowed = APP_CONFIG.SUPPORTED_EXTENSIONS as readonly string[];

    if (!allowed.includes(ext)) {
      return sendPlainError(res, new Error('unsupported audio format'), {
        stage: '檢查音檔格式',
        fileNameHint: safeName,
      });
    }

    const sizeNum = Number(fileSize);
    const chunksNum = Number(totalChunks);
    if (!Number.isFinite(sizeNum) || sizeNum <= 0 || sizeNum > 2 * 1024 * 1024 * 1024) {
      return sendPlainError(res, new Error('Invalid file size'), {
        stage: '初始化上傳',
        fileNameHint: safeName,
      });
    }

    const uploadId = crypto.randomUUID();
    const filePath = path.resolve(UPLOAD_ROOT, `${uploadId}.${ext}`);
    if (!filePath.startsWith(UPLOAD_ROOT + path.sep)) {
      return res.status(400).json({
        error: mapErrorToPlainChinese({
          status: 400,
          message: 'Invalid upload path',
          stage: '初始化上傳',
        }),
      });
    }

    await fsp.writeFile(filePath, Buffer.alloc(0));
    pendingUploads.set(uploadId, {
      uploadId,
      filePath,
      originalName: safeName,
      mimeType: String(mimeType || 'audio/mpeg'),
      fileSize: sizeNum,
      totalChunks: Math.max(1, chunksNum),
      receivedChunks: new Set<number>(),
      createdAt: Date.now(),
    });

    res.json({ uploadId });
  });

  // 1B. 接收單一分塊（8MB 二進位資料，支援冪等偏移寫入）
  app.post(
    '/api/audio/upload/chunk',
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
    async (req, res) => {
      const uploadId = String(req.headers['x-upload-id'] || '');
      const chunkIndex = Number(req.headers['x-chunk-index']);
      const chunkOffset = Number(req.headers['x-chunk-offset']);

      const pending = pendingUploads.get(uploadId);
      if (!pending) {
        return sendPlainError(res, new Error('Upload session not found or expired'), {
          stage: '傳送音檔分塊',
        });
      }

      if (!Buffer.isBuffer(req.body) || !Number.isFinite(chunkIndex) || !Number.isFinite(chunkOffset) || chunkOffset < 0) {
        return sendPlainError(res, new Error('Invalid chunk payload'), {
          stage: '傳送音檔分塊',
          fileNameHint: pending.originalName,
        });
      }

      let fh: fsp.FileHandle | undefined;
      try {
        fh = await fsp.open(pending.filePath, 'r+');
        await fh.write(req.body, 0, req.body.length, chunkOffset);
        pending.receivedChunks.add(chunkIndex);
        res.json({ ok: true, receivedCount: pending.receivedChunks.size });
      } catch (err) {
        sendPlainError(res, err, {
          stage: '寫入音檔分塊',
          fileNameHint: pending.originalName,
        });
      } finally {
        await fh?.close().catch(() => {});
      }
    },
  );

  // 1C. 完成分塊上傳並以 ffprobe 解析音訊總時長與分段計畫
  app.post('/api/audio/upload/complete', async (req, res) => {
    const { uploadId } = req.body || {};
    const pending = pendingUploads.get(String(uploadId || ''));
    if (!pending) {
      return sendPlainError(res, new Error('Upload session not found'), {
        stage: '完成音檔組裝',
      });
    }

    pendingUploads.delete(pending.uploadId);

    if (pending.receivedChunks.size < pending.totalChunks) {
      await fsp.unlink(pending.filePath).catch(() => {});
      return sendPlainError(res, new Error('network error: incomplete audio chunks'), {
        stage: '檢查音檔完整性',
        fileNameHint: pending.originalName,
      });
    }

    try {
      const durationSeconds = await probeAudioDuration(pending.filePath);
      const serverSessionId = crypto.randomUUID();
      audioSessions.set(serverSessionId, {
        id: serverSessionId,
        filePath: pending.filePath,
        originalName: pending.originalName,
        mimeType: pending.mimeType,
        durationSeconds,
        createdAt: Date.now(),
      });

      const segments = buildSegmentPlan(
        durationSeconds,
        APP_CONFIG.SEGMENT_DURATION_SECONDS,
        APP_CONFIG.SEGMENT_OVERLAP_SECONDS,
      );

      res.json({
        serverSessionId,
        durationSeconds,
        segments,
        models: {
          transcription: APP_CONFIG.TRANSCRIPTION_MODEL,
          summary: APP_CONFIG.SUMMARY_MODEL,
          quiz: APP_CONFIG.QUIZ_MODEL,
          criticalThinking: APP_CONFIG.CRITICAL_THINKING_MODEL,
        },
      });
    } catch (err) {
      await fsp.unlink(pending.filePath).catch(() => {});
      sendPlainError(res, err, {
        stage: '解析音檔時間長度',
        fileNameHint: pending.originalName,
      });
    }
  });

  // 1. 傳統單次上傳（小檔案備用相容）
  app.post('/api/audio/upload', upload.single('audio'), async (req, res) => {
    if (!req.file) {
      return sendPlainError(res, new Error('未收到音檔'), {
        stage: '上傳音檔',
      });
    }

    const uploadedPath = path.resolve(req.file.path);
    if (!uploadedPath.startsWith(UPLOAD_ROOT + path.sep)) {
      return res.status(400).json({
        error: mapErrorToPlainChinese({
          status: 400,
          message: 'Invalid upload path',
          stage: '上傳音檔',
        }),
      });
    }

    const ext = path.extname(req.file.originalname).replace('.', '').toLowerCase();
    const allowed = APP_CONFIG.SUPPORTED_EXTENSIONS as readonly string[];
    if (!allowed.includes(ext)) {
      await fsp.unlink(uploadedPath).catch(() => {});
      return sendPlainError(res, new Error('unsupported audio format'), {
        stage: '檢查音檔格式',
        fileNameHint: req.file.originalname,
      });
    }

    try {
      const durationSeconds = await probeAudioDuration(uploadedPath);
      const serverSessionId = crypto.randomUUID();
      audioSessions.set(serverSessionId, {
        id: serverSessionId,
        filePath: uploadedPath,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype || 'audio/mpeg',
        durationSeconds,
        createdAt: Date.now(),
      });

      const segments = buildSegmentPlan(
        durationSeconds,
        APP_CONFIG.SEGMENT_DURATION_SECONDS,
        APP_CONFIG.SEGMENT_OVERLAP_SECONDS,
      );

      res.json({
        serverSessionId,
        durationSeconds,
        segments,
        models: {
          transcription: APP_CONFIG.TRANSCRIPTION_MODEL,
          summary: APP_CONFIG.SUMMARY_MODEL,
          quiz: APP_CONFIG.QUIZ_MODEL,
          criticalThinking: APP_CONFIG.CRITICAL_THINKING_MODEL,
        },
      });
    } catch (err) {
      await fsp.unlink(uploadedPath).catch(() => {});
      sendPlainError(res, err, {
        stage: '解析音檔時間長度',
        fileNameHint: req.file.originalname,
      });
    }
  });

  // 1D. 解析外部連結（Podcast RSS / Apple Podcasts / 直接音檔 / YouTube）
  app.post('/api/source/resolve', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl) {
      return sendPlainError(
        res,
        Object.assign(new Error('URL is empty'), { code: 'INVALID_URL', status: 400 }),
        { stage: '解析連結' },
      );
    }
    try {
      const resolved = await resolveMediaSourceUrl(rawUrl);
      res.json(resolved);
    } catch (err) {
      sendPlainError(res, err, { stage: '解析連結' });
    }
  });

  // 1E. 背景安全下載遠端音檔並建立音檔分析工作階段
  app.post('/api/source/download', (req, res) => {
    const audioUrl = typeof req.body?.audioUrl === 'string' ? req.body.audioUrl.trim() : '';
    const fileNameHint =
      typeof req.body?.fileNameHint === 'string' ? req.body.fileNameHint.trim() : undefined;

    if (!audioUrl) {
      return sendPlainError(
        res,
        Object.assign(new Error('Missing audioUrl'), { code: 'INVALID_URL', status: 400 }),
        { stage: '下載遠端音檔' },
      );
    }

    const jobId = crypto.randomUUID();
    const job: RemoteDownloadJob = {
      jobId,
      audioUrl,
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: null,
      startedAt: Date.now(),
    };
    downloadJobs.set(jobId, job);

    void (async () => {
      let savedFilePath = '';
      try {
        const dl = await downloadRemoteAudioSafely({
          audioUrl,
          uploadRoot: UPLOAD_ROOT,
          fileNameHint,
          onProgress: (downloadedBytes, totalBytes) => {
            job.downloadedBytes = downloadedBytes;
            job.totalBytes = totalBytes;
          },
        });
        savedFilePath = dl.filePath;
        job.downloadedBytes = dl.fileSize;
        job.totalBytes = dl.fileSize;
        job.status = 'probing';

        const durationSeconds = await probeRemoteMediaAudioStream(dl.filePath);
        const serverSessionId = crypto.randomUUID();
        audioSessions.set(serverSessionId, {
          id: serverSessionId,
          filePath: dl.filePath,
          originalName: dl.fileName,
          mimeType: dl.mimeType,
          durationSeconds,
          createdAt: Date.now(),
        });

        const segments = buildSegmentPlan(
          durationSeconds,
          APP_CONFIG.SEGMENT_DURATION_SECONDS,
          APP_CONFIG.SEGMENT_OVERLAP_SECONDS,
        );

        job.status = 'done';
        job.finishedAt = Date.now();
        job.result = {
          serverSessionId,
          durationSeconds,
          segments,
          fileName: dl.fileName,
          fileSize: dl.fileSize,
          mimeType: dl.mimeType,
          models: {
            transcription: APP_CONFIG.TRANSCRIPTION_MODEL,
            summary: APP_CONFIG.SUMMARY_MODEL,
            quiz: APP_CONFIG.QUIZ_MODEL,
            criticalThinking: APP_CONFIG.CRITICAL_THINKING_MODEL,
          },
        };
      } catch (err) {
        if (savedFilePath) {
          await fsp.unlink(savedFilePath).catch(() => {});
        }
        job.status = 'failed';
        job.finishedAt = Date.now();
        const { plainError } = toPlainErrorWithStatus(err, {
          stage: '下載遠端音檔',
          fileNameHint,
        });
        job.error = plainError;
      }
    })();

    return res.status(202).json({ jobId });
  });

  // 1F. 查詢遠端音檔下載工作進度
  app.get('/api/source/download/:jobId', (req, res) => {
    const job = downloadJobs.get(req.params.jobId);
    if (!job) {
      return res.status(404).json({
        error: mapErrorToPlainChinese({
          status: 404,
          code: 'SESSION_EXPIRED',
          message: '下載工作紀錄不存在或已過期，請重新點擊「開始分析」。',
          stage: '查詢下載進度',
        }),
      });
    }
    res.json({
      jobId: job.jobId,
      status: job.status,
      downloadedBytes: job.downloadedBytes,
      totalBytes: job.totalBytes,
      elapsedMs: (job.finishedAt ?? Date.now()) - job.startedAt,
      result: job.result,
      error: job.error,
    });
  });

  // 1G. 支援 HTTP Range 分塊串流回傳伺服器暫存音檔，讓瀏覽器安全寫入 IndexedDB 供離線播放與重跑
  app.get('/api/audio/session/:serverSessionId/file', async (req, res) => {
    const session = audioSessions.get(req.params.serverSessionId);
    if (!session) {
      return res.status(404).json({
        error: mapErrorToPlainChinese({
          status: 404,
          code: 'SESSION_EXPIRED',
          message: '伺服器暫存音檔不存在或已過期。',
          stage: '取得暫存音檔',
        }),
      });
    }

    const resolvedPath = path.resolve(session.filePath);
    if (!resolvedPath.startsWith(UPLOAD_ROOT + path.sep)) {
      return res.status(403).end();
    }

    let stat: fs.Stats;
    try {
      stat = await fsp.stat(resolvedPath);
    } catch {
      return res.status(404).json({
        error: mapErrorToPlainChinese({
          status: 404,
          code: 'SESSION_EXPIRED',
          message: '伺服器暫存音檔檔案遺失。',
          stage: '取得暫存音檔',
        }),
      });
    }

    const fileSize = stat.size;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', session.mimeType || 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const m = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
      if (!m) {
        return res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      }
      const start = Number.parseInt(m[1], 10);
      const requestedEnd = m[2] ? Number.parseInt(m[2], 10) : fileSize - 1;
      const end = Math.min(fileSize - 1, requestedEnd);
      if (start < 0 || start >= fileSize || end < start) {
        return res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(resolvedPath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(fileSize));
    fs.createReadStream(resolvedPath).pipe(res);
  });

  // 2. 逐段轉錄（背景工作 + 去重 + 15 分鐘總逾時，立即回傳 202 { jobId }；支援本機上傳音檔與 YouTube 連結）
  app.post('/api/audio/transcribe-segment', async (req, res) => {
    const { serverSessionId, segmentIndex, fetchStartSeconds, fetchEndSeconds, source, model } =
      req.body || {};
    const startNum = Number(fetchStartSeconds);
    const endNum = Number(fetchEndSeconds);
    const segIdx = Number(segmentIndex);
    const requestedModel = typeof model === 'string' && model.trim() ? model.trim() : undefined;
    const segmentRange = `第 ${segIdx + 1} 段（${secondsToHms(startNum)}–${secondsToHms(endNum)}）`;

    if (maybeRespondSimulatedQuota(req, res, { stage: '轉錄', segmentRange })) {
      return;
    }

    if (requestedModel) {
      try {
        assertAllowedModelOrDefault(requestedModel, APP_CONFIG.TRANSCRIPTION_MODEL);
      } catch (err) {
        sendPlainError(res, err, { stage: '轉錄', segmentRange });
        return;
      }
    }

    const isYoutubeSource = source?.type === 'youtube' && typeof source?.url === 'string';
    let dedupKey = '';
    let jobSessionKey = '';
    let audioFilePath = '';
    let fileNameHint = '';
    let youtubeCanonicalUrl = '';

    if (isYoutubeSource) {
      const yt = parseYoutubeUrl(String(source.url));
      if (!yt.ok) {
        return res.status(400).json({
          error: mapErrorToPlainChinese({
            status: 400,
            code: yt.isPlaylistOrChannel ? 'YOUTUBE_PLAYLIST_NOT_SUPPORTED' : 'INVALID_URL',
            message: yt.reason,
            stage: `第 ${segIdx + 1} 段轉錄`,
          }),
        });
      }
      youtubeCanonicalUrl = yt.canonicalUrl;
      jobSessionKey = `yt:${yt.videoId}`;
      dedupKey = `${buildSegmentJobDedupKey(jobSessionKey, startNum, endNum)}:${requestedModel || 'default'}`;
      fileNameHint = `YouTube (${yt.videoId})`;
    } else {
      const sid = String(serverSessionId || '');
      const session = audioSessions.get(sid);
      if (!session) {
        return res.status(404).json({
          error: mapErrorToPlainChinese({
            status: 404,
            code: 'SESSION_EXPIRED',
            message: '伺服器暫存音檔已清理，請重新上傳音檔以繼續未完成的片段。',
            stage: `第 ${(segmentIndex ?? 0) + 1} 段轉錄`,
          }),
        });
      }
      jobSessionKey = session.id;
      dedupKey = `${buildSegmentJobDedupKey(session.id, startNum, endNum)}:${requestedModel || 'default'}`;
      audioFilePath = session.filePath;
      fileNameHint = session.originalName;
    }

    // 去重：同一個來源 + 片段範圍 + 模型若已有進行中的工作，直接回傳同一個 jobId
    for (const existing of transcriptionJobs.values()) {
      if (existing.status === 'running' && existing.dedupKey === dedupKey) {
        return res.status(202).json({ jobId: existing.jobId });
      }
    }

    const jobId = crypto.randomUUID();
    const job: TranscriptionJob = {
      jobId,
      dedupKey,
      serverSessionId: jobSessionKey,
      segmentIndex: segIdx,
      status: 'running',
      startedAt: Date.now(),
    };
    transcriptionJobs.set(jobId, job);

    const jobController = new AbortController();
    let timedOut = false;
    const jobTimer = setTimeout(() => {
      timedOut = true;
      jobController.abort(new Error('Segment transcription exceeded 15 minute timeout'));
    }, APP_CONFIG.SEGMENT_JOB_TIMEOUT_MS);

    void (async () => {
      try {
        const result = await Promise.race([
          isYoutubeSource
            ? transcribeYoutubeSegment({
                youtubeUrl: youtubeCanonicalUrl,
                fetchStartSeconds: startNum,
                fetchEndSeconds: endNum,
                segmentIndex: segIdx,
                modelOverride: requestedModel,
                signal: jobController.signal,
              })
            : transcribeSegmentWithFallbacks({
                sourceFilePath: audioFilePath,
                tempDir: UPLOAD_ROOT,
                fetchStartSeconds: startNum,
                fetchEndSeconds: endNum,
                segmentIndex: segIdx,
                modelOverride: requestedModel,
                signal: jobController.signal,
              }),
          new Promise<never>((_, reject) => {
            jobController.signal.addEventListener(
              'abort',
              () => reject(new Error('Segment transcription exceeded 15 minute timeout')),
              { once: true },
            );
          }),
        ]);

        if (timedOut || jobController.signal.aborted) {
          throw new Error('Segment transcription exceeded 15 minute timeout');
        }

        const durationMs = Math.max(1, Date.now() - job.startedAt);
        job.status = 'done';
        job.finishedAt = Date.now();
        job.result = {
          utterances: result.utterances,
          didSubSplit: result.didSubSplit,
          durationMs,
          modelUsed: result.modelUsed,
        };
      } catch (err) {
        job.status = 'failed';
        job.finishedAt = Date.now();
        if (timedOut || jobController.signal.aborted) {
          job.error = mapErrorToPlainChinese({
            status: 504,
            code: 'REQUEST_TIMEOUT',
            message: 'Segment transcription timeout after 15 minutes',
            stage: '轉錄',
            segmentRange,
            fileNameHint,
          });
        } else {
          const { plainError } = toPlainErrorWithStatus(err, {
            stage: '轉錄',
            segmentRange,
            fileNameHint,
          });
          job.error = plainError;
        }
      } finally {
        clearTimeout(jobTimer);
      }
    })();

    return res.status(202).json({ jobId });
  });

  // 2B. 查詢分段轉錄背景工作狀態
  app.get('/api/audio/job/:jobId', (req, res) => {
    const job = transcriptionJobs.get(req.params.jobId);
    if (!job) {
      return res.status(404).json({
        error: mapErrorToPlainChinese({
          status: 404,
          code: 'SESSION_EXPIRED',
          message: '伺服器工作紀錄不存在或已因重啟而遺失，請重新上傳音檔後接續處理。',
          stage: '查詢轉錄進度',
        }),
      });
    }

    const elapsedMs = (job.finishedAt ?? Date.now()) - job.startedAt;
    if (job.status === 'running') {
      return res.json({
        jobId: job.jobId,
        status: 'running',
        elapsedMs,
      });
    }

    if (job.status === 'done' && job.result) {
      return res.json({
        jobId: job.jobId,
        status: 'done',
        elapsedMs,
        utterances: job.result.utterances,
        didSubSplit: job.result.didSubSplit,
        durationMs: job.result.durationMs,
        modelUsed: job.result.modelUsed,
      });
    }

    return res.json({
      jobId: job.jobId,
      status: 'failed',
      elapsedMs,
      error:
        job.error ||
        mapErrorToPlainChinese({
          status: 500,
          message: 'Segment transcription failed',
          stage: `第 ${job.segmentIndex + 1} 段轉錄`,
        }),
    });
  });

  // 3. 清理暫存音檔
  app.delete('/api/audio/session/:serverSessionId', async (req, res) => {
    const id = req.params.serverSessionId;
    const session = audioSessions.get(id);
    if (session) {
      audioSessions.delete(id);
      await fsp.unlink(session.filePath).catch(() => {});
    }
    res.json({ ok: true });
  });

  // 4. 產生重點整理（支援兩階段長文摘要）
  app.post('/api/analyze/summary', async (req, res) => {
    if (maybeRespondSimulatedQuota(req, res, { stage: '產生重點整理' })) {
      return;
    }
    try {
      const { utterances, title, model } = req.body || {};
      if (!Array.isArray(utterances) || utterances.length === 0) {
        return res.status(400).json({
          error: mapErrorToPlainChinese({
            status: 400,
            message: '缺少逐字稿內容，無法產生重點整理。',
            stage: '產生重點整理',
          }),
        });
      }
      const summary = await generateLectureSummary(
        utterances,
        String(title || '課堂錄音'),
        typeof model === 'string' ? model : undefined,
      );
      res.json({ summary });
    } catch (err) {
      sendPlainError(res, err, { stage: '產生重點整理' });
    }
  });

  // 5. 產生模擬考題與記憶卡
  app.post('/api/analyze/quiz', async (req, res) => {
    if (maybeRespondSimulatedQuota(req, res, { stage: '產生模擬考題' })) {
      return;
    }
    try {
      const { utterances, summary, title, count, difficulty, wrongTopics, model } = req.body || {};
      if (!Array.isArray(utterances) || utterances.length === 0) {
        return res.status(400).json({
          error: mapErrorToPlainChinese({
            status: 400,
            message: '缺少逐字稿內容，無法出題。',
            stage: '產生模擬考題',
          }),
        });
      }
      const result = await generateLectureQuiz({
        utterances,
        summary: summary ?? null,
        title: String(title || '課堂錄音'),
        count: Number(count) || 15,
        difficulty: difficulty || '進階',
        wrongTopics: Array.isArray(wrongTopics) ? wrongTopics : undefined,
        modelOverride: typeof model === 'string' ? model : undefined,
      });
      res.json(result);
    } catch (err) {
      sendPlainError(res, err, { stage: '產生模擬考題' });
    }
  });

  // 6. 批改簡答題／情境題
  app.post('/api/analyze/grade-answer', async (req, res) => {
    try {
      const { question, referenceAnswer, userAnswer, conceptTag, model } = req.body || {};
      const graded = await gradeShortAnswer({
        question: String(question || ''),
        referenceAnswer: String(referenceAnswer || ''),
        userAnswer: String(userAnswer || ''),
        conceptTag: String(conceptTag || '核心概念'),
        modelOverride: typeof model === 'string' ? model : undefined,
      });
      res.json(graded);
    } catch (err) {
      sendPlainError(res, err, { stage: 'AI 批改簡答題' });
    }
  });

  // 7. 產生批判性思考與蘇格拉底提問
  app.post('/api/analyze/critical', async (req, res) => {
    if (maybeRespondSimulatedQuota(req, res, { stage: '產生批判性思考' })) {
      return;
    }
    try {
      const { utterances, title, summary, model } = req.body || {};
      if (!Array.isArray(utterances) || utterances.length === 0) {
        return res.status(400).json({
          error: mapErrorToPlainChinese({
            status: 400,
            message: '缺少逐字稿內容，無法進行批判性思考分析。',
            stage: '產生批判性思考',
          }),
        });
      }
      const criticalThinking = await generateCriticalThinking(
        utterances,
        String(title || '課堂錄音'),
        summary ?? null,
        typeof model === 'string' ? model : undefined,
      );
      res.json({ criticalThinking });
    } catch (err) {
      sendPlainError(res, err, { stage: '產生批判性思考' });
    }
  });

  // 8. 蘇格拉底提問 AI 邏輯回饋
  app.post('/api/analyze/socratic-feedback', async (req, res) => {
    try {
      const { question, userResponse, transcriptExcerpt, model } = req.body || {};
      const result = await critiqueSocraticResponse({
        question: String(question || ''),
        userResponse: String(userResponse || ''),
        transcriptExcerpt: String(transcriptExcerpt || ''),
        modelOverride: typeof model === 'string' ? model : undefined,
      });
      res.json(result);
    } catch (err) {
      sendPlainError(res, err, { stage: '產生蘇格拉底式思考回饋' });
    }
  });

  // Vite 開發伺服器中介軟體 or 正式靜態檔案
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Lecture Analyzer server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
