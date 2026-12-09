import {
  GoogleGenAI,
  HarmBlockThreshold,
  HarmCategory,
  MediaResolution,
  ThinkingLevel,
  Type,
  type GenerateContentResponse,
} from '@google/genai';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { APP_CONFIG } from '../src/config/models.ts';
import type {
  CriticalThinkingData,
  FlashcardItem,
  QuizDifficulty,
  QuizQuestion,
  SummaryData,
  TranscriptUtterance,
} from '../src/types/lecture.ts';
import {
  buildAnalysisContext,
  classifyQuotaError,
  extractQuotaClues,
  normalizeSegmentUtterances,
  normalizeYoutubeSegmentUtterances,
  parseYoutubeUrl,
  quotaKindToErrorCode,
  resolveAllowedModel,
  secondsToHms,
  splitSegmentIntoSubRanges,
  type QuotaClassification,
  type RawModelUtterance,
} from '../src/utils/lectureLogic.ts';

export function assertAllowedModelOrDefault(rawModel: unknown, fallback: string): string {
  const res = resolveAllowedModel(rawModel, fallback, process.env.EXTRA_ALLOWED_MODELS);
  if (!res.ok) {
    const err = new Error(`這個模型不在允許清單內（${res.requestedModel}）`);
    (err as Error & { status?: number; code?: string }).status = 400;
    (err as Error & { status?: number; code?: string }).code = 'MODEL_NOT_ALLOWED';
    throw err;
  }
  return res.model;
}

type EnrichedQuotaError = Error & {
  status?: number;
  code?: string;
  details?: unknown;
  quotaClassification?: QuotaClassification;
  preservedRawMessage?: string;
};

function enrichAndLogQuotaError(err: unknown): EnrichedQuotaError | null {
  const classified = classifyQuotaError(err);
  if (!classified) return null;

  const clues = extractQuotaClues(err);
  const logPayload = {
    kind: classified.kind,
    code: quotaKindToErrorCode(classified.kind),
    status: clues.statusNumber ?? clues.statusString ?? 429,
    message: clues.message,
    quotaIds: clues.quotaIds,
    retryAfterSeconds: clues.retryAfterSeconds,
    details: clues.details,
  };
  console.error('[gemini-429-quota]', JSON.stringify(logPayload));

  const baseErr =
    err instanceof Error
      ? (err as EnrichedQuotaError)
      : (new Error(clues.message || String(err)) as EnrichedQuotaError);
  baseErr.status = 429;
  baseErr.code = quotaKindToErrorCode(classified.kind);
  baseErr.details = clues.details;
  baseErr.quotaClassification = classified;
  baseErr.preservedRawMessage = JSON.stringify({
    status: clues.statusNumber ?? clues.statusString ?? 429,
    code: baseErr.code,
    message: clues.message,
    details: clues.details,
  });
  return baseErr;
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error('Missing GEMINI_API_KEY in server environment');
    (err as Error & { status?: number; code?: string }).status = 401;
    (err as Error & { status?: number; code?: string }).code = 'API_KEY_INVALID';
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error('Request timeout aborted'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Request timeout aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function extractHttpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const anyErr = err as Record<string, unknown>;
  if (typeof anyErr.status === 'number') return anyErr.status;
  if (typeof anyErr.code === 'number') return anyErr.code;
  const msg = String(anyErr.message || '');
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) return 429;
  if (msg.includes('401') || msg.includes('API_KEY_INVALID')) return 401;
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED')) return 403;
  if (msg.includes('404') || msg.includes('NOT_FOUND')) return 404;
  return undefined;
}

function isRetryableError(err: unknown): boolean {
  const status = extractHttpStatus(err);
  if (status === 400 || status === 401 || status === 403 || status === 404) {
    return false;
  }
  if (status === 429 || (status && status >= 500)) {
    return true;
  }
  const msg = String((err as Error)?.message || '').toLowerCase();
  if (
    msg.includes('safety') ||
    msg.includes('prohibited') ||
    msg.includes('max_tokens') ||
    msg.includes('json')
  ) {
    return false;
  }
  return (
    msg.includes('timeout') ||
    msg.includes('network') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed') ||
    msg.includes('rate') ||
    msg.includes('unavailable')
  );
}

export async function withTimeoutAndRetry<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  options: { timeoutMs?: number; maxRetries?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? APP_CONFIG.API_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? APP_CONFIG.MAX_RETRIES;
  const externalSignal = options.signal;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (externalSignal?.aborted) {
      throw new Error('Request timeout aborted');
    }

    const controller = new AbortController();
    const onExternalAbort = () => {
      controller.abort(externalSignal?.reason || new Error('Request timeout aborted'));
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    const timer = setTimeout(() => {
      controller.abort(new Error(`Request timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    try {
      const result = await Promise.race([
        fn(controller.signal),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener(
            'abort',
            () =>
              reject(
                new Error(
                  externalSignal?.aborted
                    ? 'Request timeout aborted'
                    : `Request timeout after ${timeoutMs}ms`,
                ),
              ),
            { once: true },
          );
        }),
      ]);
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      return result;
    } catch (err) {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      lastError = err;
      if (externalSignal?.aborted) {
        throw new Error('Request timeout aborted');
      }

      const enrichedQuota = enrichAndLogQuotaError(err);
      if (enrichedQuota && enrichedQuota.quotaClassification) {
        const q = enrichedQuota.quotaClassification;
        // per_day / spend_cap：立刻停止重試並丟出對應錯誤，不要等待
        if (q.kind === 'per_day' || q.kind === 'spend_cap') {
          throw enrichedQuota;
        }
        // unknown_quota：沿用退避，但最多重試 2 次
        if (q.kind === 'unknown_quota') {
          if (attempt >= 2) {
            throw enrichedQuota;
          }
          const expDelay = Math.min(60_000, 15_000 * Math.pow(2, attempt));
          const jitter = Math.floor(Math.random() * 2_000);
          await sleep(expDelay + jitter, externalSignal);
          continue;
        }
        // per_minute：每個請求 429 重試上限維持 5 次；若有 RetryInfo.retryDelay 則等待該秒數 + 1~3 秒隨機抖動
        const max429Retries = Math.min(maxRetries, 5);
        if (attempt >= max429Retries) {
          throw enrichedQuota;
        }
        if (typeof q.retryAfterSeconds === 'number' && q.retryAfterSeconds > 0) {
          const jitterMs = 1_000 + Math.floor(Math.random() * 2_001);
          await sleep(q.retryAfterSeconds * 1000 + jitterMs, externalSignal);
        } else {
          const expDelay = Math.min(60_000, 15_000 * Math.pow(2, attempt));
          const jitter = Math.floor(Math.random() * 2_000);
          await sleep(expDelay + jitter, externalSignal);
        }
        continue;
      }

      if (attempt >= maxRetries || !isRetryableError(err)) {
        throw err;
      }
      const status = extractHttpStatus(err);
      const baseDelay = status === 429 ? 15_000 : 2_000;
      const expDelay = Math.min(60_000, baseDelay * Math.pow(2, attempt));
      const jitter = Math.floor(Math.random() * 2_000);
      await sleep(expDelay + jitter, externalSignal);
    }
  }
  throw lastError;
}

let resolvedFfmpegBin = 'ffmpeg';
let resolvedFfprobeBin = 'ffprobe';
const mediaToolsStatus = {
  ffmpeg: false,
  ffprobe: false,
};

async function probeBinaryVersion(bin: string): Promise<string | null> {
  try {
    const { stdout } = await runProcess(bin, ['-version']);
    const firstLine = stdout.split(/\r?\n/)[0]?.trim() || 'ok';
    return firstLine;
  } catch {
    return null;
  }
}

/**
 * 啟動時檢查系統 ffmpeg / ffprobe；若不存在則自動改用 ffmpeg-static / ffprobe-static 備援，並將版本紀錄於 log
 */
export async function initMediaTools(): Promise<{ ffmpeg: boolean; ffprobe: boolean }> {
  const sysFfmpeg = await probeBinaryVersion('ffmpeg');
  if (sysFfmpeg) {
    resolvedFfmpegBin = 'ffmpeg';
    mediaToolsStatus.ffmpeg = true;
    console.log(`[media-tools] system ffmpeg ready: ${sysFfmpeg}`);
  } else if (ffmpegStatic) {
    const staticFfmpeg = await probeBinaryVersion(ffmpegStatic);
    if (staticFfmpeg) {
      resolvedFfmpegBin = ffmpegStatic;
      mediaToolsStatus.ffmpeg = true;
      console.log(`[media-tools] system ffmpeg missing, using ffmpeg-static: ${staticFfmpeg}`);
    } else {
      mediaToolsStatus.ffmpeg = false;
      console.warn('[media-tools] ffmpeg unavailable (system & ffmpeg-static failed)');
    }
  } else {
    mediaToolsStatus.ffmpeg = false;
    console.warn('[media-tools] ffmpeg unavailable');
  }

  const sysFfprobe = await probeBinaryVersion('ffprobe');
  if (sysFfprobe) {
    resolvedFfprobeBin = 'ffprobe';
    mediaToolsStatus.ffprobe = true;
    console.log(`[media-tools] system ffprobe ready: ${sysFfprobe}`);
  } else if (ffprobeStatic?.path) {
    const staticFfprobe = await probeBinaryVersion(ffprobeStatic.path);
    if (staticFfprobe) {
      resolvedFfprobeBin = ffprobeStatic.path;
      mediaToolsStatus.ffprobe = true;
      console.log(`[media-tools] system ffprobe missing, using ffprobe-static: ${staticFfprobe}`);
    } else {
      mediaToolsStatus.ffprobe = false;
      console.warn('[media-tools] ffprobe unavailable (system & ffprobe-static failed)');
    }
  } else {
    mediaToolsStatus.ffprobe = false;
    console.warn('[media-tools] ffprobe unavailable');
  }

  return { ...mediaToolsStatus };
}

export function getMediaToolsStatus(): { ffmpeg: boolean; ffprobe: boolean } {
  return { ...mediaToolsStatus };
}

function runProcess(
  bin: string,
  args: string[],
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  if (signal?.aborted) {
    return Promise.reject(new Error('Request timeout aborted'));
  }
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let aborted = false;

    const onAbort = () => {
      aborted = true;
      proc.kill('SIGTERM');
      reject(new Error('Request timeout aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    proc.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    proc.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      if (aborted) return;
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        const missingErr = new Error(
          `FFMPEG_MISSING: 找不到音訊處理工具 ${bin} (ENOENT)`,
        ) as Error & { code?: string; status?: number };
        missingErr.code = 'FFMPEG_MISSING';
        missingErr.status = 500;
        reject(missingErr);
        return;
      }
      reject(err);
    });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (aborted) return;
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${bin} exited with code ${code}: ${stderr.slice(-400)}`));
      }
    });
  });
}

export async function probeAudioDuration(filePath: string): Promise<number> {
  const { stdout } = await runProcess(resolvedFfprobeBin, [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  const parsed = Number.parseFloat(stdout.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error('ffprobe failed: unsupported or unreadable audio stream');
  }
  return Math.ceil(parsed);
}

/**
 * 檢查遠端下載的檔案是否真的是有效的音訊／影片檔，並回傳秒數
 */
export async function probeRemoteMediaAudioStream(filePath: string): Promise<number> {
  let stdout = '';
  try {
    const res = await runProcess(resolvedFfprobeBin, [
      '-v',
      'error',
      '-show_entries',
      'format=duration:stream=codec_type',
      '-of',
      'json',
      filePath,
    ]);
    stdout = res.stdout;
  } catch (err) {
    const anyErr = err as Error & { code?: string };
    if (anyErr.code === 'FFMPEG_MISSING') throw err;
    const notAudio = new Error('NOT_AUDIO_FILE: Downloaded content is not a valid audio or video file') as Error & {
      code?: string;
      status?: number;
    };
    notAudio.code = 'NOT_AUDIO_FILE';
    notAudio.status = 400;
    throw notAudio;
  }

  try {
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string | number };
      streams?: Array<{ codec_type?: string }>;
    };
    const hasMediaStream = (parsed.streams || []).some(
      (s) => s.codec_type === 'audio' || s.codec_type === 'video',
    );
    const dur = Number.parseFloat(String(parsed.format?.duration ?? ''));
    if (!hasMediaStream || !Number.isFinite(dur) || dur <= 0) {
      const notAudio = new Error('NOT_AUDIO_FILE: No valid audio/video stream found') as Error & {
        code?: string;
        status?: number;
      };
      notAudio.code = 'NOT_AUDIO_FILE';
      notAudio.status = 400;
      throw notAudio;
    }
    return Math.ceil(dur);
  } catch (err) {
    if ((err as { code?: string }).code === 'NOT_AUDIO_FILE') throw err;
    const notAudio = new Error('NOT_AUDIO_FILE: Failed to parse ffprobe media metadata') as Error & {
      code?: string;
      status?: number;
    };
    notAudio.code = 'NOT_AUDIO_FILE';
    notAudio.status = 400;
    throw notAudio;
  }
}

export async function sliceAudioSegment(
  sourceFilePath: string,
  outputDir: string,
  startSeconds: number,
  endSeconds: number,
  signal?: AbortSignal,
): Promise<string> {
  const duration = Math.max(1, endSeconds - startSeconds);
  const outFile = path.join(outputDir, `chunk-${crypto.randomUUID()}.mp3`);
  await runProcess(
    resolvedFfmpegBin,
    [
      '-y',
      '-ss',
      String(startSeconds),
      '-t',
      String(duration),
      '-i',
      sourceFilePath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-b:a',
      '48k',
      '-f',
      'mp3',
      outFile,
    ],
    signal,
  );
  return outFile;
}

function parseJsonSafely<T>(raw: string | undefined): T {
  const text = (raw ?? '').trim();
  if (!text) {
    throw new Error('Empty JSON response from model (possible MAX_TOKENS or truncated output)');
  }
  // Strip accidental markdown fences if present
  const cleaned = text
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch (err) {
    throw new Error(`Invalid JSON output (truncated): ${(err as Error).message}`);
  }
}

function assertNotBlocked(response: GenerateContentResponse): void {
  const candidate = response.candidates?.[0];
  const finishReason = String(candidate?.finishReason || '');
  if (finishReason === 'MAX_TOKENS') {
    throw new Error('Model response hit MAX_TOKENS limit and was truncated');
  }
  if (
    finishReason === 'SAFETY' ||
    finishReason === 'PROHIBITED_CONTENT' ||
    finishReason === 'RECITATION'
  ) {
    throw new Error(`SAFETY_BLOCKED: ${finishReason}`);
  }
  const blockReason = response.promptFeedback?.blockReason;
  if (blockReason) {
    throw new Error(`SAFETY_BLOCKED: ${blockReason}`);
  }
}

async function transcribeSingleAudioRange(params: {
  sourceFilePath: string;
  tempDir: string;
  fetchStartSeconds: number;
  fetchEndSeconds: number;
  segmentIndex: number;
  modelOverride?: string;
  relaxedSafety?: boolean;
  signal?: AbortSignal;
}): Promise<TranscriptUtterance[]> {
  if (params.signal?.aborted) {
    throw new Error('Request timeout aborted');
  }
  const activeModel = assertAllowedModelOrDefault(
    params.modelOverride,
    APP_CONFIG.TRANSCRIPTION_MODEL,
  );
  const ai = getAiClient();
  const chunkPath = await sliceAudioSegment(
    params.sourceFilePath,
    params.tempDir,
    params.fetchStartSeconds,
    params.fetchEndSeconds,
    params.signal,
  );

  let uploadedName: string | undefined;

  try {
    // 1. 使用 Gemini Files API 上傳片段音檔
    const uploaded = await withTimeoutAndRetry(
      async (sig) => {
        return ai.files.upload({
          file: chunkPath,
          config: {
            mimeType: 'audio/mp3',
            displayName: `lecture-seg-${params.segmentIndex}-${params.fetchStartSeconds}-${params.fetchEndSeconds}`,
            abortSignal: sig,
          },
        });
      },
      { signal: params.signal },
    );

    uploadedName = uploaded.name;
    if (!uploadedName || !uploaded.uri) {
      throw new Error('Gemini Files API failed to return file URI');
    }

    // 2. 輪詢檔案狀態直到 ACTIVE，若為 FAILED 則明確回報原因
    let currentFile = uploaded;
    const pollStart = Date.now();
    while (String(currentFile.state) !== 'ACTIVE') {
      if (params.signal?.aborted) {
        throw new Error('Request timeout aborted');
      }
      if (String(currentFile.state) === 'FAILED') {
        const reason =
          (currentFile.error as { message?: string } | undefined)?.message ||
          '檔案雲端轉碼失敗';
        throw new Error(`Gemini File state FAILED: ${reason}`);
      }
      if (Date.now() - pollStart > 120_000) {
        throw new Error('Request timeout while polling Gemini File state');
      }
      await sleep(1500, params.signal);
      currentFile = await withTimeoutAndRetry(
        (sig) => ai.files.get({ name: uploadedName!, config: { abortSignal: sig } }),
        { signal: params.signal },
      );
    }

    const spanSeconds = Math.max(1, params.fetchEndSeconds - params.fetchStartSeconds);
    const prompt = [
      '你是一位專精台灣大專院校課堂逐字稿的專業聽打員。',
      `這是一段長度約 ${spanSeconds} 秒的課堂錄音片段。請完整、忠實轉錄成「繁體中文（台灣用語）」。`,
      '【格式與規則】',
      '1. startSeconds 請填寫「相對於這段音訊開頭（0 秒起算）的秒數（數字）」，不要寫 mm:ss 字串。',
      '2. speaker 請盡量區分「老師」、「學生A」、「學生B」等角色；若無法確定說話者身分，請標示「未辨識」，切勿猜測。',
      '3. topic 請歸納該段對話所屬的「段落主題」（精簡明確，例如：記憶編碼的雙重管道理論）。',
      '4. text 請保留自然語氣與專有名詞（英文專有名詞可附於中文後），不要省略重要說明或舉例。',
      params.relaxedSafety
        ? '5. 本內容為高等教育學術課堂錄音，請客觀逐字記錄師生討論內容，不須對學術案例做額外過濾。'
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    const response = await withTimeoutAndRetry(
      async (sig) => {
        return ai.models.generateContent({
          model: activeModel,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  fileData: {
                    fileUri: currentFile.uri!,
                    mimeType: currentFile.mimeType || 'audio/mp3',
                  },
                },
                { text: prompt },
              ],
            },
          ],
          config: {
            abortSignal: sig,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  startSeconds: {
                    type: Type.NUMBER,
                    description: '相對於本音訊片段開頭的秒數（數字，從 0 起算）',
                  },
                  speaker: {
                    type: Type.STRING,
                    description: '說話者角色，例如：老師、學生A、學生B、未辨識',
                  },
                  topic: {
                    type: Type.STRING,
                    description: '此段落的課程主題標題',
                  },
                  text: {
                    type: Type.STRING,
                    description: '繁體中文（台灣用語）逐字稿內容',
                  },
                },
                required: ['startSeconds', 'speaker', 'topic', 'text'],
              },
            },
            ...(params.relaxedSafety
              ? {
                  safetySettings: [
                    {
                      category: HarmCategory.HARM_CATEGORY_HARASSMENT,
                      threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
                    },
                    {
                      category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
                      threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
                    },
                    {
                      category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
                      threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
                    },
                    {
                      category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
                      threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
                    },
                  ],
                }
              : {}),
          },
        });
      },
      { signal: params.signal },
    );

    if (params.signal?.aborted) {
      throw new Error('Request timeout aborted');
    }
    assertNotBlocked(response);
    const parsed = parseJsonSafely<RawModelUtterance[]>(response.text);
    return normalizeSegmentUtterances(
      parsed,
      params.fetchStartSeconds,
      params.fetchEndSeconds,
      params.segmentIndex,
    );
  } finally {
    await fs.unlink(chunkPath).catch(() => {});
    if (uploadedName) {
      await ai.files.delete({ name: uploadedName }).catch(() => {});
    }
  }
}

export async function transcribeSegmentWithFallbacks(params: {
  sourceFilePath: string;
  tempDir: string;
  fetchStartSeconds: number;
  fetchEndSeconds: number;
  segmentIndex: number;
  modelOverride?: string;
  signal?: AbortSignal;
}): Promise<{ utterances: TranscriptUtterance[]; didSubSplit: boolean; modelUsed: string }> {
  const modelUsed = assertAllowedModelOrDefault(
    params.modelOverride,
    APP_CONFIG.TRANSCRIPTION_MODEL,
  );
  try {
    const utterances = await transcribeSingleAudioRange({
      ...params,
      modelOverride: modelUsed,
    });
    return { utterances, didSubSplit: false, modelUsed };
  } catch (err) {
    if (params.signal?.aborted) {
      throw new Error('Request timeout aborted');
    }
    const msg = String((err as Error)?.message || '').toLowerCase();

    // 1. 安全過濾擋下：切換較寬鬆設定重試一次
    if (msg.includes('safety')) {
      const utterances = await transcribeSingleAudioRange({
        ...params,
        modelOverride: modelUsed,
        relaxedSafety: true,
      });
      return { utterances, didSubSplit: false, modelUsed };
    }

    // 2. MAX_TOKENS 或 JSON 不合法：自動細分成更短的 5 分鐘子片段重試
    if (
      (msg.includes('max_tokens') || msg.includes('json') || msg.includes('truncated')) &&
      params.fetchEndSeconds - params.fetchStartSeconds > 180
    ) {
      const subRanges = splitSegmentIntoSubRanges(
        params.fetchStartSeconds,
        params.fetchEndSeconds,
        10,
      );
      const collected: TranscriptUtterance[] = [];
      for (const sub of subRanges) {
        if (params.signal?.aborted) {
          throw new Error('Request timeout aborted');
        }
        const subItems = await transcribeSingleAudioRange({
          sourceFilePath: params.sourceFilePath,
          tempDir: params.tempDir,
          fetchStartSeconds: sub.fetchStartSeconds,
          fetchEndSeconds: sub.fetchEndSeconds,
          segmentIndex: params.segmentIndex,
          modelOverride: modelUsed,
          signal: params.signal,
        });
        collected.push(...subItems);
      }
      return { utterances: collected, didSubSplit: true, modelUsed };
    }

    throw err;
  }
}

function classifyYoutubeGeminiError(err: unknown): Error {
  const anyErr = err as Error & { code?: string; status?: number };
  const msg = String(anyErr?.message || '');
  const lower = msg.toLowerCase();

  if (
    anyErr.status === 429 ||
    String(anyErr.code || '').startsWith('QUOTA_') ||
    classifyQuotaError(err)
  ) {
    return anyErr;
  }

  if (anyErr.code === 'YOUTUBE_UNAVAILABLE' || anyErr.code === 'YOUTUBE_RESTRICTED' || anyErr.code === 'INVALID_URL') {
    return anyErr;
  }

  if (
    lower.includes('geo') ||
    lower.includes('region') ||
    lower.includes('country') ||
    lower.includes('copyright') ||
    lower.includes('blocked in') ||
    lower.includes('restricted')
  ) {
    const e = new Error(`YOUTUBE_RESTRICTED: ${msg}`) as Error & { code?: string; status?: number };
    e.code = 'YOUTUBE_RESTRICTED';
    e.status = 403;
    return e;
  }

  if (
    lower.includes('private') ||
    lower.includes('unlisted') ||
    lower.includes('unavailable') ||
    lower.includes('deleted') ||
    lower.includes('age') ||
    lower.includes('video not found') ||
    lower.includes('cannot access') ||
    lower.includes('permission_denied') ||
    anyErr.status === 404
  ) {
    const e = new Error(`YOUTUBE_UNAVAILABLE: ${msg}`) as Error & { code?: string; status?: number };
    e.code = 'YOUTUBE_UNAVAILABLE';
    e.status = 403;
    return e;
  }

  return anyErr;
}

async function transcribeSingleYoutubeRange(params: {
  youtubeUrl: string;
  fetchStartSeconds: number;
  fetchEndSeconds: number;
  segmentIndex: number;
  modelOverride?: string;
  relaxedSafety?: boolean;
  signal?: AbortSignal;
}): Promise<TranscriptUtterance[]> {
  // 在伺服器端重新驗證網址與 videoId，絕對不將未驗證的原始字串放進提示詞或 fileUri
  const yt = parseYoutubeUrl(params.youtubeUrl);
  if (!yt.ok) {
    const e = new Error(yt.reason) as Error & { code?: string; status?: number };
    e.code = yt.isPlaylistOrChannel ? 'YOUTUBE_PLAYLIST_NOT_SUPPORTED' : 'INVALID_URL';
    e.status = 400;
    throw e;
  }

  const activeModel = assertAllowedModelOrDefault(
    params.modelOverride,
    APP_CONFIG.TRANSCRIPTION_MODEL,
  );
  const ai = getAiClient();
  const startSec = Math.max(0, Math.floor(params.fetchStartSeconds));
  const endSec = Math.max(startSec + 1, Math.ceil(params.fetchEndSeconds));
  const spanSeconds = Math.max(1, endSec - startSec);

  const prompt = [
    '你是一位專精繁體中文（台灣用語）的影片逐字稿專業聽打員。',
    `這是一段來自 YouTube 影片的片段（並非課堂錄音），片段長度約 ${spanSeconds} 秒（影片時間軸第 ${startSec} 秒至第 ${endSec} 秒，官方標準網址 ID：${yt.videoId}）。請專注於聽覺語音內容，完整、忠實轉錄成「繁體中文（台灣用語）」。`,
    '【格式與規則】',
    '1. startSeconds 必須填寫「相對於這段影片片段開頭，從 0 秒起算」的秒數（數字，例如 0、12.5、85），不要填整支影片的累計秒數，也不要寫 mm:ss 字串。',
    '2. speaker 請依實際內容自然區分講者角色，例如「講者」、「主持人」、「來賓」、「旁白」、「訪談者」或「說話者A／B」等；若無法辨識身分請標示「未辨識」，不要硬套「老師／學生」或胡亂猜測。',
    '3. topic 請歸納該段對話所屬的「段落主題」（精簡明確，例如：模型架構的核心取捨）。',
    '4. text 請保留自然語氣與專有名詞（英文專有名詞可附於中文後），不要省略重要論點或舉例。',
    params.relaxedSafety
      ? '5. 本內容為公開知識／教育／訪談影片討論，請客觀逐字記錄對話內容，不須對學術或新聞討論案例做額外過濾。'
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const response = await withTimeoutAndRetry(
      async (sig) => {
        return ai.models.generateContent({
          model: activeModel,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  fileData: {
                    fileUri: yt.canonicalUrl,
                  },
                  // 靜態模式裁切（不設定自訂 fps）
                  videoMetadata: {
                    startOffset: `${startSec}s`,
                    endOffset: `${endSec}s`,
                  },
                },
                { text: prompt },
              ],
            },
          ],
          config: {
            abortSignal: sig,
            // 只需要聽覺內容，採用最低畫面解析度以節省 token 與提升速度
            mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  startSeconds: {
                    type: Type.NUMBER,
                    description: '相對於這段影片片段開頭的秒數（數字，必須從 0 秒起算）',
                  },
                  speaker: {
                    type: Type.STRING,
                    description: '依影片內容區分之說話者，例如：講者、主持人、來賓、未辨識',
                  },
                  topic: {
                    type: Type.STRING,
                    description: '此段落的討論主題標題',
                  },
                  text: {
                    type: Type.STRING,
                    description: '繁體中文（台灣用語）逐字稿內容',
                  },
                },
                required: ['startSeconds', 'speaker', 'topic', 'text'],
              },
            },
            ...(params.relaxedSafety
              ? {
                  safetySettings: [
                    {
                      category: HarmCategory.HARM_CATEGORY_HARASSMENT,
                      threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
                    },
                    {
                      category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
                      threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
                    },
                    {
                      category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
                      threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
                    },
                    {
                      category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
                      threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
                    },
                  ],
                }
              : {}),
          },
        });
      },
      { signal: params.signal },
    );

    if (params.signal?.aborted) {
      throw new Error('Request timeout aborted');
    }
    assertNotBlocked(response);
    const parsed = parseJsonSafely<RawModelUtterance[]>(response.text);
    return normalizeYoutubeSegmentUtterances(
      parsed,
      startSec,
      endSec,
      params.segmentIndex,
    );
  } catch (err) {
    throw classifyYoutubeGeminiError(err);
  }
}

export async function transcribeYoutubeSegment(params: {
  youtubeUrl: string;
  fetchStartSeconds: number;
  fetchEndSeconds: number;
  segmentIndex: number;
  modelOverride?: string;
  signal?: AbortSignal;
}): Promise<{ utterances: TranscriptUtterance[]; didSubSplit: boolean; modelUsed: string }> {
  const modelUsed = assertAllowedModelOrDefault(
    params.modelOverride,
    APP_CONFIG.TRANSCRIPTION_MODEL,
  );
  try {
    const utterances = await transcribeSingleYoutubeRange({
      ...params,
      modelOverride: modelUsed,
    });
    return { utterances, didSubSplit: false, modelUsed };
  } catch (err) {
    if (params.signal?.aborted) {
      throw new Error('Request timeout aborted');
    }
    const msg = String((err as Error)?.message || '').toLowerCase();

    if (msg.includes('safety')) {
      const utterances = await transcribeSingleYoutubeRange({
        ...params,
        modelOverride: modelUsed,
        relaxedSafety: true,
      });
      return { utterances, didSubSplit: false, modelUsed };
    }

    if (
      (msg.includes('max_tokens') || msg.includes('json') || msg.includes('truncated')) &&
      params.fetchEndSeconds - params.fetchStartSeconds > 180
    ) {
      const subRanges = splitSegmentIntoSubRanges(
        params.fetchStartSeconds,
        params.fetchEndSeconds,
        10,
      );
      const collected: TranscriptUtterance[] = [];
      for (const sub of subRanges) {
        if (params.signal?.aborted) {
          throw new Error('Request timeout aborted');
        }
        const subItems = await transcribeSingleYoutubeRange({
          youtubeUrl: params.youtubeUrl,
          fetchStartSeconds: sub.fetchStartSeconds,
          fetchEndSeconds: sub.fetchEndSeconds,
          segmentIndex: params.segmentIndex,
          modelOverride: modelUsed,
          signal: params.signal,
        });
        collected.push(...subItems);
      }
      return { utterances: collected, didSubSplit: true, modelUsed };
    }

    throw err;
  }
}

function formatTranscriptForPrompt(utterances: TranscriptUtterance[]): string {
  return utterances
    .map((u) => `[${Math.floor(u.startSeconds)}s | ${secondsToHms(u.startSeconds)}] (${u.topic}) ${u.speaker}：${u.text}`)
    .join('\n');
}

export async function generateLectureSummary(
  utterances: TranscriptUtterance[],
  title: string,
  modelOverride?: string,
): Promise<SummaryData> {
  const activeSummaryModel = assertAllowedModelOrDefault(modelOverride, APP_CONFIG.SUMMARY_MODEL);
  const ai = getAiClient();
  const fullText = formatTranscriptForPrompt(utterances);

  const summarySchema = {
    type: Type.OBJECT,
    properties: {
      oneSentenceSummary: { type: Type.STRING },
      outline: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            topic: { type: Type.STRING },
            startSeconds: { type: Type.NUMBER },
            summary: { type: Type.STRING },
          },
          required: ['topic', 'startSeconds', 'summary'],
        },
      },
      keyPoints: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            point: { type: Type.STRING },
            startSeconds: { type: Type.NUMBER },
          },
          required: ['point', 'startSeconds'],
        },
      },
      glossary: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            term: { type: Type.STRING },
            definition: { type: Type.STRING },
            startSeconds: { type: Type.NUMBER },
          },
          required: ['term', 'definition', 'startSeconds'],
        },
      },
      teacherReminders: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            text: { type: Type.STRING },
            category: { type: Type.STRING },
            startSeconds: { type: Type.NUMBER },
          },
          required: ['text', 'category', 'startSeconds'],
        },
      },
      actionItems: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            task: { type: Type.STRING },
            deadline: { type: Type.STRING },
            startSeconds: { type: Type.NUMBER },
          },
          required: ['task', 'startSeconds'],
        },
      },
    },
    required: [
      'oneSentenceSummary',
      'outline',
      'keyPoints',
      'glossary',
      'teacherReminders',
      'actionItems',
    ],
  };

  // 若逐字稿太長（超過 22,000 字元），採「先分段摘要、再合併成總摘要」的兩階段方式
  if (fullText.length > 22_000) {
    const chunkSize = 18_000;
    const chunks: string[] = [];
    for (let i = 0; i < fullText.length; i += chunkSize) {
      chunks.push(fullText.slice(i, i + chunkSize));
    }

    const partials: Array<Omit<SummaryData, 'generatedAt'>> = [];
    for (let i = 0; i < chunks.length; i++) {
      const resp = await withTimeoutAndRetry(() =>
        ai.models.generateContent({
          model: activeSummaryModel,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `這是課程《${title}》逐字稿的第 ${i + 1} / ${chunks.length} 部分。請提取本段的大綱（保留 startSeconds 數字秒數）、核心重點、名詞解釋、老師強調提醒（如這會考／很重要／作業）與待辦事項，一律使用繁體中文（台灣用語）。\n\n${chunks[i]}`,
                },
              ],
            },
          ],
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: summarySchema,
          },
        }),
      );
      assertNotBlocked(resp);
      partials.push(parseJsonSafely<Omit<SummaryData, 'generatedAt'>>(resp.text));
    }

    const mergeResp = await withTimeoutAndRetry(() =>
      ai.models.generateContent({
        model: activeSummaryModel,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `請將以下《${title}》的多段摘要合併成一份完整、去重、結構清晰的最終課堂重點整理（繁體中文台灣用語），務必保留每筆資料準確的 startSeconds（秒數數字）：\n\n${JSON.stringify(partials)}`,
              },
            ],
          },
        ],
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: summarySchema,
        },
      }),
    );
    assertNotBlocked(mergeResp);
    const merged = parseJsonSafely<Omit<SummaryData, 'generatedAt'>>(mergeResp.text);
    return { ...merged, generatedAt: Date.now() };
  }

  const response = await withTimeoutAndRetry(() =>
    ai.models.generateContent({
      model: activeSummaryModel,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: [
                `請根據以下課程《${title}》的完整逐字稿，產生結構化的課堂重點整理（一律使用繁體中文、台灣用語）。`,
                '每一項 startSeconds 請填入逐字稿中對應內容的整數秒數。',
                'teacherReminders 專門收錄老師特別強調的話（例如「這會考」、「很重要」、「注意」、「下次要交」等）。',
                '',
                fullText,
              ].join('\n'),
            },
          ],
        },
      ],
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: summarySchema,
      },
    }),
  );
  assertNotBlocked(response);
  const data = parseJsonSafely<Omit<SummaryData, 'generatedAt'>>(response.text);
  return { ...data, generatedAt: Date.now() };
}

export async function generateLectureQuiz(params: {
  utterances: TranscriptUtterance[];
  summary?: SummaryData | null;
  title: string;
  count: number;
  difficulty: QuizDifficulty;
  wrongTopics?: string[];
  modelOverride?: string;
}): Promise<{ questions: QuizQuestion[]; flashcards: FlashcardItem[] }> {
  const activeQuizModel = assertAllowedModelOrDefault(params.modelOverride, APP_CONFIG.QUIZ_MODEL);
  const ai = getAiClient();
  const contextText = buildAnalysisContext(
    params.utterances,
    params.summary,
    APP_CONFIG.ANALYSIS_CONTEXT_MAX_CHARS,
  );

  const isSimilarRetry = Boolean(params.wrongTopics && params.wrongTopics.length > 0);
  const prompt = [
    `請根據課程《${params.title}》的內容，出 ${params.count} 題模擬考題與 8 張記憶卡（繁體中文台灣用語）。`,
    `難易度設定為：「${params.difficulty}」。`,
    isSimilarRetry
      ? `【重要出題指示】學生在以下概念答錯了：${params.wrongTopics!.join('、')}。請設計「測驗相同核心概念，但換成全新情境或問法」的類題，幫助學生真正融會貫通！`
      : '優先針對「老師反覆強調的重點」與「較難理解、容易混淆的概念」出題。',
    '題型必須混合以下五種：single_choice（單選題）、multiple_choice（複選題）、fill_blank（填充題）、short_answer（簡答題）、scenario（情境應用題）。',
    '【欄位規範】',
    '- single_choice 與 multiple_choice 必須提供 4 個選項（options）。',
    '- single_choice 的 correctAnswer 為字串（需完全等於正確選項文字）；multiple_choice 的 correctAnswer 為字串陣列。',
    '- fill_blank、short_answer、scenario 的 options 可省略或為空陣列，correctAnswer 為標準參考答案字串。',
    '- startSeconds 必須填入該題對應的錄音秒數（數字）。',
    '- conceptTag 請填寫精準的概念標籤（例如：工作記憶容量）。',
    '',
    contextText,
  ].join('\n');

  const response = await withTimeoutAndRetry(() =>
    ai.models.generateContent({
      model: activeQuizModel,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        thinkingConfig: {
          thinkingLevel:
            params.difficulty === '困難' ? ThinkingLevel.HIGH : ThinkingLevel.MEDIUM,
        },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            questions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  type: {
                    type: Type.STRING,
                    description:
                      '必須是 single_choice, multiple_choice, fill_blank, short_answer, scenario 之一',
                  },
                  difficulty: { type: Type.STRING },
                  conceptTag: { type: Type.STRING },
                  question: { type: Type.STRING },
                  options: { type: Type.ARRAY, items: { type: Type.STRING } },
                  correctAnswerText: {
                    type: Type.STRING,
                    description: '單選、填充、簡答、情境題的正確答案文字',
                  },
                  correctAnswerList: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '複選題的正確選項陣列',
                  },
                  explanation: { type: Type.STRING },
                  startSeconds: { type: Type.NUMBER },
                },
                required: [
                  'id',
                  'type',
                  'conceptTag',
                  'question',
                  'explanation',
                  'startSeconds',
                ],
              },
            },
            flashcards: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  front: { type: Type.STRING },
                  back: { type: Type.STRING },
                  conceptTag: { type: Type.STRING },
                  startSeconds: { type: Type.NUMBER },
                },
                required: ['id', 'front', 'back', 'conceptTag', 'startSeconds'],
              },
            },
          },
          required: ['questions', 'flashcards'],
        },
      },
    }),
  );

  assertNotBlocked(response);
  const raw = parseJsonSafely<{
    questions: Array<{
      id: string;
      type: QuizQuestion['type'];
      difficulty?: QuizDifficulty;
      conceptTag: string;
      question: string;
      options?: string[];
      correctAnswerText?: string;
      correctAnswerList?: string[];
      explanation: string;
      startSeconds: number;
    }>;
    flashcards: FlashcardItem[];
  }>(response.text);

  const questions: QuizQuestion[] = (raw.questions || []).map((q, idx) => ({
    id: q.id || `q-${Date.now()}-${idx}`,
    type: q.type,
    difficulty: q.difficulty || params.difficulty,
    conceptTag: q.conceptTag || '核心概念',
    question: q.question,
    options: q.options && q.options.length > 0 ? q.options : undefined,
    correctAnswer:
      q.type === 'multiple_choice'
        ? q.correctAnswerList && q.correctAnswerList.length > 0
          ? q.correctAnswerList
          : q.correctAnswerText
            ? [q.correctAnswerText]
            : []
        : q.correctAnswerText || (q.correctAnswerList?.[0] ?? ''),
    explanation: q.explanation,
    startSeconds: Math.max(0, Math.round(q.startSeconds || 0)),
  }));

  return {
    questions,
    flashcards: (raw.flashcards || []).map((c, idx) => ({
      ...c,
      id: c.id || `fc-${Date.now()}-${idx}`,
      startSeconds: Math.max(0, Math.round(c.startSeconds || 0)),
    })),
  };
}

export async function gradeShortAnswer(params: {
  question: string;
  referenceAnswer: string;
  userAnswer: string;
  conceptTag: string;
  modelOverride?: string;
}): Promise<{ score: number; isCorrect: boolean; feedback: string }> {
  const activeQuizModel = assertAllowedModelOrDefault(
    params.modelOverride,
    APP_CONFIG.QUIZ_MODEL,
  );
  const ai = getAiClient();
  const response = await withTimeoutAndRetry(() =>
    ai.models.generateContent({
      model: activeQuizModel,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: [
                '請擔任嚴謹且具建設性的大學課程助教，依標準答案批改學生的作答（繁體中文台灣用語）。',
                `考點標籤：${params.conceptTag}`,
                `題目：${params.question}`,
                `標準答案參考：${params.referenceAnswer}`,
                `學生作答：${params.userAnswer}`,
                '請給出 0 到 100 分的評分（score），70 分以上視為通過（isCorrect: true），並具體指出寫對之處、遺漏或觀念偏差。',
              ].join('\n'),
            },
          ],
        },
      ],
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            score: { type: Type.NUMBER },
            isCorrect: { type: Type.BOOLEAN },
            feedback: { type: Type.STRING },
          },
          required: ['score', 'isCorrect', 'feedback'],
        },
      },
    }),
  );
  assertNotBlocked(response);
  return parseJsonSafely<{ score: number; isCorrect: boolean; feedback: string }>(
    response.text,
  );
}

export async function generateCriticalThinking(
  utterances: TranscriptUtterance[],
  title: string,
  summary?: SummaryData | null,
  modelOverride?: string,
): Promise<CriticalThinkingData> {
  const activeCriticalModel = assertAllowedModelOrDefault(
    modelOverride,
    APP_CONFIG.CRITICAL_THINKING_MODEL,
  );
  const ai = getAiClient();
  const contextText = buildAnalysisContext(
    utterances,
    summary,
    APP_CONFIG.ANALYSIS_CONTEXT_MAX_CHARS,
  );

  const prompt = [
    `請針對課程《${title}》的錄音內容，進行深度的批判性思考分析（一律使用繁體中文台灣用語）。`,
    '【最高誠實原則】若某論點在學術上仍有爭議、缺乏充分資料，或錄音本身未交代清楚，請誠實註明「目前無法確定／學界尚無定論／需進一步查證」，絕不可為了顯得完整而編造文獻、數據或出處！',
    '請產出以下七個部分，每項盡量引用錄音原話（quote）並附上準確的 startSeconds（整數秒數）：',
    '1. assumptions：這個說法的前提假設是什麼？（列出老師或內容隱含的前提假設）',
    '2. counterpoints：反面觀點（針對主要論點提出可能的反駁或不同學派的看法）',
    '3. evidenceChecks：證據檢驗（區分「有實證支持」、「經驗談或主張」、「具爭議需查證」）',
    '4. blindSpots：盲點與限制（在什麼條件、對象或情境下會失效或不適用）',
    '5. crossDomainLinks：跨領域連結（連結到其他學科或真實生活／產業案例）',
    '6. socraticQuestions：5 到 7 個「蘇格拉底式提問」，由淺入深（基礎思辨 → 進階推論 → 深層批判）',
    '7. honestyDisclaimer：一段誠實聲明，提醒本堂課中有哪些推論仍屬於假設或需學生自行查證的部分。',
    '',
    contextText,
  ].join('\n');

  const response = await withTimeoutAndRetry(() =>
    ai.models.generateContent({
      model: activeCriticalModel,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            assumptions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  statement: { type: Type.STRING },
                  implicitAssumption: { type: Type.STRING },
                  startSeconds: { type: Type.NUMBER },
                  quote: { type: Type.STRING },
                },
                required: ['statement', 'implicitAssumption', 'startSeconds', 'quote'],
              },
            },
            counterpoints: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  mainClaim: { type: Type.STRING },
                  counterpoint: { type: Type.STRING },
                  schoolOrAngle: { type: Type.STRING },
                  startSeconds: { type: Type.NUMBER },
                  quote: { type: Type.STRING },
                  uncertaintyNote: { type: Type.STRING },
                },
                required: [
                  'mainClaim',
                  'counterpoint',
                  'schoolOrAngle',
                  'startSeconds',
                  'quote',
                ],
              },
            },
            evidenceChecks: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  claim: { type: Type.STRING },
                  status: {
                    type: Type.STRING,
                    description: '必須為：有實證支持、經驗談或主張、具爭議需查證 之一',
                  },
                  note: { type: Type.STRING },
                  startSeconds: { type: Type.NUMBER },
                  quote: { type: Type.STRING },
                },
                required: ['claim', 'status', 'note', 'startSeconds', 'quote'],
              },
            },
            blindSpots: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  concept: { type: Type.STRING },
                  limitation: { type: Type.STRING },
                  inapplicableContext: { type: Type.STRING },
                  startSeconds: { type: Type.NUMBER },
                },
                required: ['concept', 'limitation', 'inapplicableContext', 'startSeconds'],
              },
            },
            crossDomainLinks: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  concept: { type: Type.STRING },
                  targetDomain: { type: Type.STRING },
                  realWorldCase: { type: Type.STRING },
                  startSeconds: { type: Type.NUMBER },
                },
                required: ['concept', 'targetDomain', 'realWorldCase', 'startSeconds'],
              },
            },
            socraticQuestions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  level: {
                    type: Type.STRING,
                    description: '基礎思辨、進階推論、或深層批判',
                  },
                  question: { type: Type.STRING },
                  hint: { type: Type.STRING },
                  startSeconds: { type: Type.NUMBER },
                },
                required: ['id', 'level', 'question', 'hint', 'startSeconds'],
              },
            },
            honestyDisclaimer: { type: Type.STRING },
          },
          required: [
            'assumptions',
            'counterpoints',
            'evidenceChecks',
            'blindSpots',
            'crossDomainLinks',
            'socraticQuestions',
            'honestyDisclaimer',
          ],
        },
      },
    }),
  );

  assertNotBlocked(response);
  const parsed = parseJsonSafely<Omit<CriticalThinkingData, 'generatedAt'>>(response.text);
  return { ...parsed, generatedAt: Date.now() };
}

export async function critiqueSocraticResponse(params: {
  question: string;
  userResponse: string;
  transcriptExcerpt: string;
  modelOverride?: string;
}): Promise<{ feedback: string }> {
  const activeCriticalModel = assertAllowedModelOrDefault(
    params.modelOverride,
    APP_CONFIG.CRITICAL_THINKING_MODEL,
  );
  const ai = getAiClient();
  const response = await withTimeoutAndRetry(() =>
    ai.models.generateContent({
      model: activeCriticalModel,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: [
                '你是一位嚴謹的蘇格拉底式導師（使用繁體中文台灣用語）。',
                '請審視學生針對以下問題寫下的論述，**不要直接附和或只給空洞的稱讚**。',
                '你必須做到：',
                '1. 指出學生論述中的「未明說假設」、「邏輯跳躍／漏洞」或「以偏概全之處」。',
                '2. 提出一個反例或追問，逼使學生更深一層思考。',
                '3. 指出哪裡可以補充課堂概念或實證依據來強化論證。',
                '4. 若有不確定之處請誠實明說，不可編造不存在的事實。',
                '',
                `提問：${params.question}`,
                `課堂相關脈絡：${params.transcriptExcerpt}`,
                `學生的想法：${params.userResponse}`,
              ].join('\n'),
            },
          ],
        },
      ],
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
      },
    }),
  );
  assertNotBlocked(response);
  return { feedback: (response.text || '').trim() };
}
