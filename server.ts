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
  isExpiredByAge,
  mapErrorToPlainChinese,
  secondsToHms,
} from './src/utils/lectureLogic.ts';
import {
  critiqueSocraticResponse,
  generateCriticalThinking,
  generateLectureQuiz,
  generateLectureSummary,
  getMediaToolsStatus,
  gradeShortAnswer,
  initMediaTools,
  probeAudioDuration,
  transcribeSegmentWithFallbacks,
} from './server/geminiPipeline.ts';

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

function toPlainErrorWithStatus(
  err: unknown,
  context: { stage: string; segmentRange?: string; fileNameHint?: string },
): { status: number; plainError: PlainErrorDetail } {
  const anyErr = err as { status?: number; code?: string; message?: string };
  const msg = String(anyErr?.message || 'Unknown error');
  let status = anyErr?.status || 500;
  let explicitCode = anyErr?.code;
  if (explicitCode === 'FFMPEG_MISSING' || msg.includes('FFMPEG_MISSING') || msg.includes('ENOENT')) {
    status = 500;
    explicitCode = 'FFMPEG_MISSING';
  } else if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) status = 429;
  else if (msg.includes('401') || msg.includes('API_KEY_INVALID') || msg.includes('Missing GEMINI_API_KEY')) status = 401;
  else if (msg.includes('403') || msg.includes('PERMISSION_DENIED')) status = 403;
  else if (msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('aborted')) status = 504;
  else if (msg.includes('unsupported') || msg.includes('ffprobe')) status = 400;

  const plainError = mapErrorToPlainChinese({
    status,
    code: explicitCode,
    message: msg,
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
  };
  error?: PlainErrorDetail;
}

const transcriptionJobs = new Map<string, TranscriptionJob>();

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
}

async function startServer() {
  await cleanupLeftoverUploadFiles();
  await initMediaTools();
  const cleanupTimer = setInterval(() => {
    void cleanupExpiredServerState();
  }, APP_CONFIG.CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();

  const app = express();
  app.use(express.json({ limit: '25mb' }));

  // 0. 系統環境健康檢查（不回傳金鑰內容）
  app.get('/api/health', (_req, res) => {
    const tools = getMediaToolsStatus();
    res.json({
      ffmpeg: tools.ffmpeg,
      ffprobe: tools.ffprobe,
      hasApiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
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

  // 2. 逐段轉錄（背景工作 + 去重 + 15 分鐘總逾時，立即回傳 202 { jobId }）
  app.post('/api/audio/transcribe-segment', async (req, res) => {
    const { serverSessionId, segmentIndex, fetchStartSeconds, fetchEndSeconds } = req.body || {};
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

    const startNum = Number(fetchStartSeconds);
    const endNum = Number(fetchEndSeconds);
    const segIdx = Number(segmentIndex);
    const segmentRange = `第 ${segIdx + 1} 段（${secondsToHms(startNum)}–${secondsToHms(endNum)}）`;
    const dedupKey = buildSegmentJobDedupKey(session.id, startNum, endNum);

    // 去重：同一個 serverSessionId + 片段範圍若已有進行中的工作，直接回傳同一個 jobId
    for (const existing of transcriptionJobs.values()) {
      if (existing.status === 'running' && existing.dedupKey === dedupKey) {
        return res.status(202).json({ jobId: existing.jobId });
      }
    }

    const jobId = crypto.randomUUID();
    const job: TranscriptionJob = {
      jobId,
      dedupKey,
      serverSessionId: session.id,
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
          transcribeSegmentWithFallbacks({
            sourceFilePath: session.filePath,
            tempDir: UPLOAD_ROOT,
            fetchStartSeconds: startNum,
            fetchEndSeconds: endNum,
            segmentIndex: segIdx,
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
            fileNameHint: session.originalName,
          });
        } else {
          const { plainError } = toPlainErrorWithStatus(err, {
            stage: '轉錄',
            segmentRange,
            fileNameHint: session.originalName,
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
    try {
      const { utterances, title } = req.body || {};
      if (!Array.isArray(utterances) || utterances.length === 0) {
        return res.status(400).json({
          error: mapErrorToPlainChinese({
            status: 400,
            message: '缺少逐字稿內容，無法產生重點整理。',
            stage: '產生重點整理',
          }),
        });
      }
      const summary = await generateLectureSummary(utterances, String(title || '課堂錄音'));
      res.json({ summary });
    } catch (err) {
      sendPlainError(res, err, { stage: '產生重點整理' });
    }
  });

  // 5. 產生模擬考題與記憶卡
  app.post('/api/analyze/quiz', async (req, res) => {
    try {
      const { utterances, summary, title, count, difficulty, wrongTopics } = req.body || {};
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
      });
      res.json(result);
    } catch (err) {
      sendPlainError(res, err, { stage: '產生模擬考題' });
    }
  });

  // 6. 批改簡答題／情境題
  app.post('/api/analyze/grade-answer', async (req, res) => {
    try {
      const { question, referenceAnswer, userAnswer, conceptTag } = req.body || {};
      const graded = await gradeShortAnswer({
        question: String(question || ''),
        referenceAnswer: String(referenceAnswer || ''),
        userAnswer: String(userAnswer || ''),
        conceptTag: String(conceptTag || '核心概念'),
      });
      res.json(graded);
    } catch (err) {
      sendPlainError(res, err, { stage: 'AI 批改簡答題' });
    }
  });

  // 7. 產生批判性思考與蘇格拉底提問
  app.post('/api/analyze/critical', async (req, res) => {
    try {
      const { utterances, title, summary } = req.body || {};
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
      );
      res.json({ criticalThinking });
    } catch (err) {
      sendPlainError(res, err, { stage: '產生批判性思考' });
    }
  });

  // 8. 蘇格拉底提問 AI 邏輯回饋
  app.post('/api/analyze/socratic-feedback', async (req, res) => {
    try {
      const { question, userResponse, transcriptExcerpt } = req.body || {};
      const result = await critiqueSocraticResponse({
        question: String(question || ''),
        userResponse: String(userResponse || ''),
        transcriptExcerpt: String(transcriptExcerpt || ''),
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
