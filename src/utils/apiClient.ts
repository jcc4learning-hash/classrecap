import type {
  CriticalThinkingData,
  FlashcardItem,
  LectureSource,
  PlainErrorDetail,
  QuizDifficulty,
  QuizQuestion,
  ResolvedSourceResult,
  SegmentTask,
  SummaryData,
  TranscriptUtterance,
} from '../types/lecture';
import { APP_CONFIG } from '../config/models';
import {
  calculateUploadChunks,
  mapErrorToPlainChinese,
  type ServerHealthStatus,
  type SimulateQuotaKind,
} from './lectureLogic';

const ACCESS_CODE_SESSION_KEY = 'class_recap_access_code_v1';

export interface AccessChallengeEvent {
  accessRequired: boolean;
  locked: boolean;
  retryAfterSeconds?: number;
  remainingAttempts?: number;
  error?: PlainErrorDetail;
  silentInitialProbe?: boolean;
}

type AccessChallengeListener = (event: AccessChallengeEvent) => void;
const accessChallengeListeners = new Set<AccessChallengeListener>();

export function onAccessChallenge(listener: AccessChallengeListener): () => void {
  accessChallengeListeners.add(listener);
  return () => {
    accessChallengeListeners.delete(listener);
  };
}

function emitAccessChallenge(event: AccessChallengeEvent): void {
  for (const listener of accessChallengeListeners) {
    listener(event);
  }
}

export function getStoredAccessCode(): string {
  try {
    return window.sessionStorage.getItem(ACCESS_CODE_SESSION_KEY)?.trim() || '';
  } catch {
    return '';
  }
}

export function setStoredAccessCode(code: string): void {
  try {
    const trimmed = code.trim();
    if (trimmed) {
      window.sessionStorage.setItem(ACCESS_CODE_SESSION_KEY, trimmed);
    } else {
      window.sessionStorage.removeItem(ACCESS_CODE_SESSION_KEY);
    }
  } catch {
    // sessionStorage unavailable
  }
}

export function clearStoredAccessCode(): void {
  try {
    window.sessionStorage.removeItem(ACCESS_CODE_SESSION_KEY);
  } catch {
    // sessionStorage unavailable
  }
}

let activeSimulateQuotaHeader: SimulateQuotaKind | null = null;

export function setSimulateQuotaHeader(kind: SimulateQuotaKind | null) {
  activeSimulateQuotaHeader = kind;
}

function buildRequestHeaders(
  extra?: Record<string, string>,
  accessCodeOverride?: string,
): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  const accessCode = accessCodeOverride !== undefined ? accessCodeOverride.trim() : getStoredAccessCode();
  if (accessCode) {
    headers['x-access-code'] = accessCode;
  }
  if (activeSimulateQuotaHeader) {
    headers['x-simulate-quota'] = activeSimulateQuotaHeader;
  }
  return headers;
}

function extractAccessChallengeFromResponse(
  status: number,
  rawData: unknown,
  stage: string,
  options?: { silentInitialProbe?: boolean; preserveStoredOnFail?: boolean },
): { isAccessGate: boolean; error?: PlainErrorDetail; event?: AccessChallengeEvent } {
  const data =
    rawData && typeof rawData === 'object'
      ? (rawData as {
          accessRequired?: boolean;
          locked?: boolean;
          retryAfterSeconds?: number;
          remainingAttempts?: number;
          error?: PlainErrorDetail;
        })
      : undefined;

  const errorCode = data?.error?.code;
  const isAccessErrorCode =
    errorCode === 'ACCESS_CODE_REQUIRED' ||
    errorCode === 'ACCESS_CODE_INVALID' ||
    errorCode === 'ACCESS_LOCKED';

  const isAccessGate =
    status === 401 ||
    Boolean(data?.accessRequired) ||
    isAccessErrorCode;

  if (!isAccessGate) {
    return { isAccessGate: false };
  }

  const locked = Boolean(data?.locked) || errorCode === 'ACCESS_LOCKED';
  if (!options?.preserveStoredOnFail && status === 401) {
    clearStoredAccessCode();
  }

  const plainError =
    data?.error ||
    mapErrorToPlainChinese({
      status,
      code: locked ? 'ACCESS_LOCKED' : 'ACCESS_CODE_REQUIRED',
      retryAfterSeconds: data?.retryAfterSeconds,
      remainingAttempts: data?.remainingAttempts,
      stage,
    });

  const event: AccessChallengeEvent = {
    accessRequired: true,
    locked,
    retryAfterSeconds: data?.retryAfterSeconds,
    remainingAttempts: data?.remainingAttempts,
    error: options?.silentInitialProbe && !locked ? undefined : plainError,
    silentInitialProbe: options?.silentInitialProbe,
  };

  return { isAccessGate: true, error: plainError, event };
}

export interface UploadAudioResponse {
  serverSessionId: string;
  durationSeconds: number;
  segments: SegmentTask[];
  models: {
    transcription: string;
    summary: string;
    quiz: string;
    criticalThinking: string;
  };
}

export interface RemoteDownloadResult extends UploadAudioResponse {
  fileName: string;
  fileSize: number;
  mimeType: string;
}

export class ApiClientError extends Error {
  plainError: PlainErrorDetail;

  constructor(plainError: PlainErrorDetail) {
    super(plainError.whatHappened);
    this.plainError = plainError;
  }
}

function sendChunkXhr(params: {
  uploadId: string;
  chunkIndex: number;
  chunkOffset: number;
  blob: Blob;
  fileName: string;
  onChunkProgress: (loadedBytes: number) => void;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/audio/upload/chunk');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('x-upload-id', params.uploadId);
    xhr.setRequestHeader('x-chunk-index', String(params.chunkIndex));
    xhr.setRequestHeader('x-chunk-offset', String(params.chunkOffset));
    const accessCode = getStoredAccessCode();
    if (accessCode) {
      xhr.setRequestHeader('x-access-code', accessCode);
    }
    if (activeSimulateQuotaHeader) {
      xhr.setRequestHeader('x-simulate-quota', activeSimulateQuotaHeader);
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        params.onChunkProgress(event.loaded);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        params.onChunkProgress(params.blob.size);
        resolve();
        return;
      }
      const stage = `上傳音檔分塊（第 ${params.chunkIndex + 1} 塊）`;
      let parsedData: Record<string, unknown> | undefined;
      try {
        parsedData = JSON.parse(xhr.responseText || '{}');
      } catch {
        // non-JSON response (e.g. proxy 413/502)
      }
      const accessCheck = extractAccessChallengeFromResponse(xhr.status, parsedData, stage);
      if (accessCheck.isAccessGate && accessCheck.error) {
        if (accessCheck.event) emitAccessChallenge(accessCheck.event);
        reject(new ApiClientError(accessCheck.error));
        return;
      }
      if (parsedData && typeof parsedData === 'object' && 'error' in parsedData && parsedData.error) {
        reject(new ApiClientError(parsedData.error as PlainErrorDetail));
        return;
      }
      reject(
        new ApiClientError(
          mapErrorToPlainChinese({
            status: xhr.status,
            message: xhr.statusText || `HTTP_${xhr.status}`,
            stage,
            fileNameHint: params.fileName,
          }),
        ),
      );
    };

    xhr.onerror = () => {
      reject(
        new ApiClientError(
          mapErrorToPlainChinese({
            message: 'network error during chunk upload',
            stage: `上傳音檔分塊（第 ${params.chunkIndex + 1} 塊）`,
            fileNameHint: params.fileName,
          }),
        ),
      );
    };

    xhr.send(params.blob);
  });
}

export async function uploadAudioWithProgress(
  file: File,
  onProgress: (percent: number) => void,
): Promise<UploadAudioResponse> {
  const chunks = calculateUploadChunks(file.size, APP_CONFIG.UPLOAD_CHUNK_BYTES);
  const totalBytes = Math.max(1, file.size);

  const { uploadId } = await postJson<{ uploadId: string }>(
    '/api/audio/upload/init',
    {
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || 'audio/mpeg',
      totalChunks: chunks.length,
    },
    '初始化音檔上傳',
    30_000,
  );

  let uploadedBaseBytes = 0;

  for (const chunk of chunks) {
    const slice = file.slice(chunk.start, chunk.end);
    let lastError: unknown;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await sendChunkXhr({
          uploadId,
          chunkIndex: chunk.index,
          chunkOffset: chunk.start,
          blob: slice,
          fileName: file.name,
          onChunkProgress: (loadedBytes) => {
            const totalLoaded = Math.min(totalBytes, uploadedBaseBytes + loadedBytes);
            const pct = Math.min(99, Math.round((totalLoaded / totalBytes) * 100));
            onProgress(pct);
          },
        });
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 1000 * Math.pow(2, attempt)));
        }
      }
    }

    if (lastError) {
      throw lastError;
    }

    uploadedBaseBytes += slice.size;
    onProgress(Math.min(99, Math.round((uploadedBaseBytes / totalBytes) * 100)));
  }

  const completed = await postJson<UploadAudioResponse>(
    '/api/audio/upload/complete',
    { uploadId },
    '組裝並解析音檔長度',
    120_000,
  );
  onProgress(100);
  return completed;
}

async function postJson<T>(
  url: string,
  body: unknown,
  stage: string,
  timeoutMs = 210_000,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: buildRequestHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await resp.json().catch(() => ({}));
    const accessCheck = extractAccessChallengeFromResponse(resp.status, data, stage);
    if (accessCheck.isAccessGate && accessCheck.error) {
      if (accessCheck.event) emitAccessChallenge(accessCheck.event);
      throw new ApiClientError(accessCheck.error);
    }
    if (!resp.ok) {
      const plain =
        (data && data.error) ||
        mapErrorToPlainChinese({
          status: resp.status,
          message: (data && typeof data.message === 'string' && data.message) || resp.statusText,
          stage,
        });
      throw new ApiClientError(plain);
    }
    return data as T;
  } catch (err) {
    if (err instanceof ApiClientError) throw err;
    const isAbort = (err as Error)?.name === 'AbortError';
    throw new ApiClientError(
      mapErrorToPlainChinese({
        message: isAbort ? 'timeout aborted' : (err as Error)?.message || 'network failure',
        stage,
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}

async function getJson<T>(
  url: string,
  stage: string,
  timeoutMs = 30_000,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const simHeaders = buildRequestHeaders();
    const resp = await fetch(url, {
      method: 'GET',
      headers: Object.keys(simHeaders).length ? simHeaders : undefined,
      signal: controller.signal,
    });
    const data = await resp.json().catch(() => ({}));
    const accessCheck = extractAccessChallengeFromResponse(resp.status, data, stage);
    if (accessCheck.isAccessGate && accessCheck.error) {
      if (accessCheck.event) emitAccessChallenge(accessCheck.event);
      throw new ApiClientError(accessCheck.error);
    }
    if (!resp.ok) {
      const plain =
        (data && data.error) ||
        mapErrorToPlainChinese({
          status: resp.status,
          message: (data && typeof data.message === 'string' && data.message) || resp.statusText,
          stage,
        });
      throw new ApiClientError(plain);
    }
    return data as T;
  } catch (err) {
    if (err instanceof ApiClientError) throw err;
    const isAbort = (err as Error)?.name === 'AbortError';
    throw new ApiClientError(
      mapErrorToPlainChinese({
        message: isAbort ? 'timeout aborted' : (err as Error)?.message || 'network failure',
        stage,
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchServerHealthApi(): Promise<ServerHealthStatus | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const hadStoredCode = Boolean(getStoredAccessCode());
    const headers = buildRequestHeaders();
    const resp = await fetch('/api/health', {
      method: 'GET',
      headers: Object.keys(headers).length ? headers : undefined,
      signal: controller.signal,
    });
    const data = await resp.json().catch(() => ({}));
    const accessCheck = extractAccessChallengeFromResponse(
      resp.status,
      data,
      '檢查系統工具與金鑰狀態',
      { silentInitialProbe: !hadStoredCode },
    );
    if (accessCheck.isAccessGate) {
      if (accessCheck.event) emitAccessChallenge(accessCheck.event);
      return {
        ffmpeg: true,
        ffprobe: true,
        hasApiKey: true,
        accessRequired: true,
        locked: accessCheck.event?.locked,
        retryAfterSeconds: accessCheck.event?.retryAfterSeconds,
      };
    }
    if (!resp.ok) return null;
    return data as ServerHealthStatus;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyAccessCodeApi(candidateCode: string): Promise<
  | { ok: true; health: ServerHealthStatus }
  | {
      ok: false;
      locked: boolean;
      retryAfterSeconds?: number;
      remainingAttempts?: number;
      error: PlainErrorDetail;
    }
> {
  const trimmed = candidateCode.trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const headers = buildRequestHeaders(undefined, trimmed);
    const resp = await fetch('/api/health', {
      method: 'GET',
      headers: Object.keys(headers).length ? headers : undefined,
      signal: controller.signal,
    });
    const data = await resp.json().catch(() => ({}));
    const accessCheck = extractAccessChallengeFromResponse(
      resp.status,
      data,
      '驗證伺服器存取密碼',
      { preserveStoredOnFail: true },
    );
    if (accessCheck.isAccessGate) {
      clearStoredAccessCode();
      return {
        ok: false,
        locked: Boolean(accessCheck.event?.locked),
        retryAfterSeconds: accessCheck.event?.retryAfterSeconds,
        remainingAttempts: accessCheck.event?.remainingAttempts,
        error:
          accessCheck.error ||
          mapErrorToPlainChinese({
            status: resp.status,
            code: accessCheck.event?.locked ? 'ACCESS_LOCKED' : 'ACCESS_CODE_INVALID',
            stage: '驗證伺服器存取密碼',
          }),
      };
    }
    if (!resp.ok) {
      return {
        ok: false,
        locked: false,
        error:
          (data && data.error) ||
          mapErrorToPlainChinese({
            status: resp.status,
            message: resp.statusText,
            stage: '驗證伺服器存取密碼',
          }),
      };
    }
    setStoredAccessCode(trimmed);
    return { ok: true, health: data as ServerHealthStatus };
  } catch (err) {
    const isAbort = (err as Error)?.name === 'AbortError';
    return {
      ok: false,
      locked: false,
      error: mapErrorToPlainChinese({
        message: isAbort ? 'timeout aborted' : (err as Error)?.message || 'network failure',
        stage: '驗證伺服器存取密碼',
      }),
    };
  } finally {
    clearTimeout(timer);
  }
}

interface SegmentJobPollResponse {
  jobId: string;
  status: 'running' | 'done' | 'failed';
  elapsedMs: number;
  utterances?: TranscriptUtterance[];
  didSubSplit?: boolean;
  durationMs?: number;
  modelUsed?: string;
  error?: PlainErrorDetail;
}

export async function resolveSourceUrlApi(url: string): Promise<ResolvedSourceResult> {
  return postJson<ResolvedSourceResult>('/api/source/resolve', { url }, '解析連結', 45_000);
}

interface DownloadJobPollResponse {
  jobId: string;
  status: 'downloading' | 'probing' | 'done' | 'failed';
  downloadedBytes: number;
  totalBytes: number | null;
  elapsedMs: number;
  result?: RemoteDownloadResult;
  error?: PlainErrorDetail;
}

export async function downloadRemoteAudioWithProgress(
  params: { audioUrl: string; fileNameHint?: string },
  onProgress: (info: {
    percent: number;
    downloadedBytes: number;
    totalBytes: number | null;
    status: 'downloading' | 'probing';
  }) => void,
): Promise<RemoteDownloadResult> {
  const { jobId } = await postJson<{ jobId: string }>(
    '/api/source/download',
    params,
    '啟動遠端音檔下載',
    30_000,
  );

  let transientFailures = 0;
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    let jobResp: DownloadJobPollResponse;
    try {
      jobResp = await getJson<DownloadJobPollResponse>(
        `/api/source/download/${encodeURIComponent(jobId)}`,
        '下載遠端音檔',
        30_000,
      );
      transientFailures = 0;
    } catch (err) {
      if (
        err instanceof ApiClientError &&
        (err.plainError.code === 'NETWORK_INTERRUPTED' ||
          err.plainError.code === 'REQUEST_TIMEOUT') &&
        transientFailures < 3
      ) {
        transientFailures += 1;
        continue;
      }
      throw err;
    }

    if (jobResp.status === 'downloading' || jobResp.status === 'probing') {
      const pct =
        jobResp.status === 'probing'
          ? 99
          : jobResp.totalBytes && jobResp.totalBytes > 0
            ? Math.min(98, Math.round((jobResp.downloadedBytes / jobResp.totalBytes) * 98))
            : 0;
      onProgress({
        percent: pct,
        downloadedBytes: jobResp.downloadedBytes,
        totalBytes: jobResp.totalBytes,
        status: jobResp.status,
      });
      continue;
    }

    if (jobResp.status === 'done' && jobResp.result) {
      onProgress({
        percent: 100,
        downloadedBytes: jobResp.result.fileSize,
        totalBytes: jobResp.result.fileSize,
        status: 'probing',
      });
      return jobResp.result;
    }

    throw new ApiClientError(
      jobResp.error ||
        mapErrorToPlainChinese({
          status: 500,
          message: 'Remote audio download failed',
          stage: '下載遠端音檔',
        }),
    );
  }
}

export async function fetchServerAudioBlob(
  serverSessionId: string,
  fileSize: number,
  mimeType: string,
  onProgress?: (percent: number) => void,
): Promise<Blob> {
  const url = `/api/audio/session/${encodeURIComponent(serverSessionId)}/file`;
  const chunkBytes = APP_CONFIG.UPLOAD_CHUNK_BYTES;

  if (!fileSize || fileSize <= chunkBytes) {
    const headers = buildRequestHeaders();
    const resp = await fetch(url, {
      headers: Object.keys(headers).length ? headers : undefined,
    });
    if (!resp.ok) {
      const data = await resp.json().catch(() => null);
      const accessCheck = extractAccessChallengeFromResponse(resp.status, data, '讀取音檔快取');
      if (accessCheck.isAccessGate && accessCheck.error) {
        if (accessCheck.event) emitAccessChallenge(accessCheck.event);
        throw new ApiClientError(accessCheck.error);
      }
      throw new Error(`HTTP ${resp.status} fetching cached audio`);
    }
    const buf = await resp.arrayBuffer();
    onProgress?.(100);
    return new Blob([buf], { type: mimeType || 'audio/mpeg' });
  }

  const parts: ArrayBuffer[] = [];
  let offset = 0;
  while (offset < fileSize) {
    const end = Math.min(fileSize - 1, offset + chunkBytes - 1);
    const resp = await fetch(url, {
      headers: buildRequestHeaders({ Range: `bytes=${offset}-${end}` }),
    });
    if (!resp.ok && resp.status !== 206) {
      const data = await resp.json().catch(() => null);
      const accessCheck = extractAccessChallengeFromResponse(resp.status, data, '讀取音檔分塊快取');
      if (accessCheck.isAccessGate && accessCheck.error) {
        if (accessCheck.event) emitAccessChallenge(accessCheck.event);
        throw new ApiClientError(accessCheck.error);
      }
      throw new Error(`HTTP ${resp.status} fetching audio chunk`);
    }
    const buf = await resp.arrayBuffer();
    if (buf.byteLength === 0) break;
    parts.push(buf);
    offset += buf.byteLength;
    onProgress?.(Math.min(100, Math.round((offset / fileSize) * 100)));
  }
  return new Blob(parts, { type: mimeType || 'audio/mpeg' });
}

export async function transcribeSegmentApi(params: {
  serverSessionId?: string;
  source?: LectureSource;
  segmentIndex: number;
  fetchStartSeconds: number;
  fetchEndSeconds: number;
  model?: string;
}): Promise<{
  utterances: TranscriptUtterance[];
  didSubSplit: boolean;
  durationMs: number;
  modelUsed?: string;
}> {
  const stage = `第 ${params.segmentIndex + 1} 段轉錄`;
  const { jobId } = await postJson<{ jobId: string }>(
    '/api/audio/transcribe-segment',
    params,
    stage,
    30_000,
  );

  let transientFailures = 0;

  while (true) {
    await new Promise((resolve) => setTimeout(resolve, APP_CONFIG.JOB_POLL_INTERVAL_MS));

    let jobResp: SegmentJobPollResponse;
    try {
      jobResp = await getJson<SegmentJobPollResponse>(
        `/api/audio/job/${encodeURIComponent(jobId)}`,
        stage,
        30_000,
      );
      transientFailures = 0;
    } catch (err) {
      if (err instanceof ApiClientError && err.plainError.code === 'SESSION_EXPIRED') {
        throw err;
      }
      if (
        err instanceof ApiClientError &&
        (err.plainError.code === 'NETWORK_INTERRUPTED' ||
          err.plainError.code === 'REQUEST_TIMEOUT') &&
        transientFailures < 3
      ) {
        transientFailures += 1;
        continue;
      }
      throw err;
    }

    if (jobResp.status === 'running') {
      continue;
    }

    if (jobResp.status === 'done') {
      return {
        utterances: jobResp.utterances || [],
        didSubSplit: Boolean(jobResp.didSubSplit),
        durationMs: Number(jobResp.durationMs ?? jobResp.elapsedMs ?? 1),
        modelUsed: jobResp.modelUsed,
      };
    }

    throw new ApiClientError(
      jobResp.error ||
        mapErrorToPlainChinese({
          status: 500,
          message: 'Segment transcription failed',
          stage,
        }),
    );
  }
}

export async function deleteServerAudioSession(serverSessionId: string): Promise<void> {
  const headers = buildRequestHeaders();
  await fetch(`/api/audio/session/${encodeURIComponent(serverSessionId)}`, {
    method: 'DELETE',
    headers: Object.keys(headers).length ? headers : undefined,
  }).catch(() => {});
}

export async function generateSummaryApi(
  utterances: TranscriptUtterance[],
  title: string,
  model?: string,
): Promise<{ summary: SummaryData }> {
  return postJson('/api/analyze/summary', { utterances, title, model }, '產生重點整理', 180_000);
}

export async function generateQuizApi(params: {
  utterances: TranscriptUtterance[];
  summary?: SummaryData | null;
  title: string;
  count: number;
  difficulty: QuizDifficulty;
  wrongTopics?: string[];
  model?: string;
}): Promise<{ questions: QuizQuestion[]; flashcards: FlashcardItem[] }> {
  return postJson(
    '/api/analyze/quiz',
    { ...params, summary: params.summary ?? null },
    '產生模擬考題',
    180_000,
  );
}

export async function gradeShortAnswerApi(params: {
  question: string;
  referenceAnswer: string;
  userAnswer: string;
  conceptTag: string;
  model?: string;
}): Promise<{ score: number; isCorrect: boolean; feedback: string }> {
  return postJson('/api/analyze/grade-answer', params, 'AI 批改簡答題', 90_000);
}

export async function generateCriticalThinkingApi(
  utterances: TranscriptUtterance[],
  title: string,
  summary?: SummaryData | null,
  model?: string,
): Promise<{ criticalThinking: CriticalThinkingData }> {
  return postJson(
    '/api/analyze/critical',
    { utterances, title, summary: summary ?? null, model },
    '產生批判性思考',
    180_000,
  );
}

export async function critiqueSocraticApi(params: {
  question: string;
  userResponse: string;
  transcriptExcerpt: string;
  model?: string;
}): Promise<{ feedback: string }> {
  return postJson('/api/analyze/socratic-feedback', params, 'AI 蘇格拉底式回饋', 90_000);
}
