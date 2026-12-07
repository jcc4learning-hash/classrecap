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
import {
  buildSegmentPlan,
  mapErrorToPlainChinese,
  secondsToHms,
} from './src/utils/lectureLogic.ts';
import {
  critiqueSocraticResponse,
  generateCriticalThinking,
  generateLectureQuiz,
  generateLectureSummary,
  gradeShortAnswer,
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

function sendPlainError(
  res: express.Response,
  err: unknown,
  context: { stage: string; segmentRange?: string; fileNameHint?: string },
) {
  const anyErr = err as { status?: number; code?: string; message?: string };
  const msg = String(anyErr?.message || 'Unknown error');
  let status = anyErr?.status || 500;
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) status = 429;
  else if (msg.includes('401') || msg.includes('API_KEY_INVALID') || msg.includes('Missing GEMINI_API_KEY')) status = 401;
  else if (msg.includes('403') || msg.includes('PERMISSION_DENIED')) status = 403;
  else if (msg.includes('timeout')) status = 504;
  else if (msg.includes('unsupported') || msg.includes('ffprobe')) status = 400;

  const plainError = mapErrorToPlainChinese({
    status,
    code: anyErr?.code,
    message: msg,
    stage: context.stage,
    segmentRange: context.segmentRange,
    fileNameHint: context.fileNameHint,
  });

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
}

const pendingUploads = new Map<string, PendingChunkUpload>();

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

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

  // 2. 逐段轉錄（伺服器以 ffmpeg 切段 -> Gemini Files API 上傳與輪詢 ACTIVE -> 結構化 JSON）
  app.post('/api/audio/transcribe-segment', async (req, res) => {
    const { serverSessionId, segmentIndex, fetchStartSeconds, fetchEndSeconds } = req.body || {};
    const session = audioSessions.get(String(serverSessionId || ''));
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

    const startedAt = Date.now();
    try {
      const result = await transcribeSegmentWithFallbacks({
        sourceFilePath: session.filePath,
        tempDir: UPLOAD_ROOT,
        fetchStartSeconds: startNum,
        fetchEndSeconds: endNum,
        segmentIndex: segIdx,
      });
      res.json({
        utterances: result.utterances,
        didSubSplit: result.didSubSplit,
        durationMs: Date.now() - startedAt,
      });
    } catch (err) {
      sendPlainError(res, err, {
        stage: '轉錄',
        segmentRange,
        fileNameHint: session.originalName,
      });
    }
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
      const { utterances, summaryText, title, count, difficulty, wrongTopics } = req.body || {};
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
        summaryText,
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
      const { utterances, title } = req.body || {};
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
