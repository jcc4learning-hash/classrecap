import dns from 'node:dns';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import crypto from 'node:crypto';
import type { LookupAddress, LookupAllOptions, LookupOneOptions } from 'node:dns';
import { APP_CONFIG } from '../src/config/models.ts';
import type { ResolvedSourceResult } from '../src/types/lecture.ts';
import {
  classifySourceUrl,
  isBlockedHostname,
  isPrivateOrReservedIp,
  parsePodcastRssXml,
  parseYoutubeUrl,
} from '../src/utils/lectureLogic.ts';

function createCodedError(code: string, message: string, status = 400): Error & { code: string; status: number } {
  const err = new Error(message) as Error & { code: string; status: number };
  err.code = code;
  err.status = status;
  return err;
}

/**
 * 每次建立 Socket 連線前，重新以系統 DNS 解析並阻擋所有內網／保留 IP（包含 IPv4 與 IPv6）
 */
async function resolveAndAssertPublicAddresses(hostname: string): Promise<LookupAddress[]> {
  if (isBlockedHostname(hostname)) {
    throw createCodedError('BLOCKED_PRIVATE_IP', `Blocked private/reserved host: ${hostname}`, 403);
  }

  let records: LookupAddress[];
  try {
    records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  } catch (err) {
    throw createCodedError(
      'UNREACHABLE_URL',
      `DNS lookup failed for ${hostname}: ${(err as Error)?.message || 'unknown'}`,
      502,
    );
  }

  if (!records || records.length === 0) {
    throw createCodedError('UNREACHABLE_URL', `No DNS records found for ${hostname}`, 502);
  }

  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw createCodedError(
        'BLOCKED_PRIVATE_IP',
        `Blocked private/reserved IP (${rec.address}) resolved for ${hostname}`,
        403,
      );
    }
  }

  return records;
}

function safeDnsLookup(
  hostname: string,
  options: LookupOneOptions | LookupAllOptions | undefined,
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
) {
  resolveAndAssertPublicAddresses(hostname)
    .then((records) => {
      if (options && typeof options === 'object' && options.all) {
        callback(null, records);
      } else {
        callback(null, records[0].address, records[0].family);
      }
    })
    .catch((err) => {
      callback(err as NodeJS.ErrnoException, '');
    });
}

interface SafeResponseStream {
  finalUrl: string;
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  stream: http.IncomingMessage;
  abortRequest: () => void;
}

/**
 * 執行 SSRF 防護的 HTTP/HTTPS 請求：
 * - 僅允許 http / https
 * - 禁止 URL 內嵌帳密
 * - 每次轉址（最多 5 次）重新檢查通訊協定、主機名與 DNS 實際解析 IP
 */
async function openSafeHttpStream(params: {
  url: string;
  method?: 'GET' | 'HEAD';
  headers?: Record<string, string>;
  maxRedirects?: number;
  timeoutMs?: number;
  externalSignal?: AbortSignal;
}): Promise<SafeResponseStream> {
  const maxRedirects = params.maxRedirects ?? APP_CONFIG.REMOTE_MAX_REDIRECTS;
  let currentUrl = params.url;

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount++) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      throw createCodedError('INVALID_URL', `Invalid URL: ${currentUrl}`, 400);
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw createCodedError('INVALID_URL', `Disallowed protocol: ${parsed.protocol}`, 400);
    }

    if (parsed.username || parsed.password) {
      throw createCodedError('AUTH_REQUIRED', 'URL contains embedded credentials', 401);
    }

    await resolveAndAssertPublicAddresses(parsed.hostname);

    const response = await new Promise<http.IncomingMessage & { __abortReq?: () => void }>(
      (resolve, reject) => {
        if (params.externalSignal?.aborted) {
          reject(createCodedError('DOWNLOAD_INTERRUPTED', 'Request aborted', 499));
          return;
        }

        const transport = parsed.protocol === 'https:' ? https : http;
        let settled = false;
        const req = transport.request(
          parsed,
          {
            method: params.method || 'GET',
            lookup: safeDnsLookup,
            headers: {
              'User-Agent': 'ClassRecap-AudioFetcher/1.0 (+https://ai.google.dev)',
              Accept: '*/*',
              ...(params.headers || {}),
            },
          },
          (res) => {
            if (settled) return;
            settled = true;
            params.externalSignal?.removeEventListener('abort', onExternalAbort);
            (res as http.IncomingMessage & { __abortReq?: () => void }).__abortReq = () => {
              req.destroy();
            };
            resolve(res as http.IncomingMessage & { __abortReq?: () => void });
          },
        );

        const onExternalAbort = () => {
          if (settled) return;
          settled = true;
          req.destroy(createCodedError('DOWNLOAD_INTERRUPTED', 'Request aborted', 499));
        };
        params.externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

        req.setTimeout(params.timeoutMs ?? 20_000, () => {
          if (settled) return;
          settled = true;
          req.destroy(createCodedError('DOWNLOAD_STALLED', 'Connection timed out', 504));
        });

        req.on('error', (err) => {
          params.externalSignal?.removeEventListener('abort', onExternalAbort);
          if (settled) return;
          settled = true;
          const anyErr = err as Error & { code?: string };
          if (anyErr.code === 'BLOCKED_PRIVATE_IP' || anyErr.code === 'INVALID_URL' || anyErr.code === 'UNREACHABLE_URL') {
            reject(anyErr);
            return;
          }
          reject(
            createCodedError(
              'UNREACHABLE_URL',
              `Network request error: ${anyErr.message || 'connect failed'}`,
              502,
            ),
          );
        });

        req.end();
      },
    );

    const status = response.statusCode || 0;
    if (status >= 300 && status < 400 && response.headers.location) {
      const location = response.headers.location;
      response.resume();
      if (redirectCount >= maxRedirects) {
        throw createCodedError('UNREACHABLE_URL', 'Too many redirects (> 5)', 502);
      }
      try {
        currentUrl = new URL(location, parsed).toString();
      } catch {
        throw createCodedError('INVALID_URL', `Invalid redirect target: ${location}`, 400);
      }
      continue;
    }

    return {
      finalUrl: currentUrl,
      statusCode: status,
      headers: response.headers,
      stream: response,
      abortRequest: () => {
        response.__abortReq?.();
        response.destroy();
      },
    };
  }

  throw createCodedError('UNREACHABLE_URL', 'Too many redirects', 502);
}

async function fetchSafeText(
  url: string,
  maxBytes = 10 * 1024 * 1024,
  timeoutMs = 20_000,
): Promise<{ finalUrl: string; statusCode: number; contentType: string; text: string }> {
  const res = await openSafeHttpStream({ url, method: 'GET', timeoutMs });
  if (res.statusCode === 401 || res.statusCode === 403) {
    res.stream.resume();
    throw createCodedError('AUTH_REQUIRED', `HTTP ${res.statusCode} authentication required`, res.statusCode);
  }
  if (res.statusCode >= 400) {
    res.stream.resume();
    throw createCodedError('UNREACHABLE_URL', `HTTP ${res.statusCode} while fetching ${url}`, 502);
  }

  const chunks: Buffer[] = [];
  let total = 0;

  return await new Promise((resolve, reject) => {
    res.stream.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        res.abortRequest();
        reject(createCodedError('RSS_PARSE_ERROR', 'Response body exceeded RSS size limit', 400));
        return;
      }
      chunks.push(chunk);
    });
    res.stream.on('end', () => {
      resolve({
        finalUrl: res.finalUrl,
        statusCode: res.statusCode,
        contentType: String(res.headers['content-type'] || '').toLowerCase(),
        text: Buffer.concat(chunks).toString('utf8'),
      });
    });
    res.stream.on('error', (err) => {
      reject(createCodedError('UNREACHABLE_URL', (err as Error)?.message || 'Stream error', 502));
    });
  });
}

async function fetchYoutubeOEmbed(canonicalUrl: string): Promise<{
  title: string;
  author_name?: string;
  thumbnail_url?: string;
}> {
  const oembedEndpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
  const { text } = await fetchSafeText(oembedEndpoint, 512 * 1024, 15_000);
  const parsed = JSON.parse(text) as {
    title?: string;
    author_name?: string;
    thumbnail_url?: string;
  };
  return {
    title: parsed.title?.trim() || 'YouTube 影片',
    author_name: parsed.author_name?.trim() || undefined,
    thumbnail_url: parsed.thumbnail_url?.trim() || undefined,
  };
}

function guessAudioTitleFromUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const base = path.basename(u.pathname);
    const decoded = decodeURIComponent(base || '').replace(/\.[^/.]+$/, '').trim();
    return decoded || u.hostname;
  } catch {
    return '網路音檔';
  }
}

function isAudioOrVideoContentType(ct: string): boolean {
  const lower = ct.toLowerCase();
  return (
    lower.startsWith('audio/') ||
    lower.startsWith('video/') ||
    lower.includes('application/ogg')
  );
}

/**
 * 解析使用者貼上的連結（YouTube / Apple Podcasts / RSS / 直接音檔 / 不支援平台）
 */
export async function resolveMediaSourceUrl(rawUrl: string): Promise<ResolvedSourceResult> {
  const classification = classifySourceUrl(rawUrl);

  if (classification.kind === 'invalid_url') {
    throw createCodedError('INVALID_URL', classification.reason, 400);
  }
  if (classification.kind === 'blocked_private') {
    throw createCodedError('BLOCKED_PRIVATE_IP', classification.reason, 403);
  }
  if (classification.kind === 'unsupported') {
    return {
      kind: 'unsupported',
      title: classification.title,
      sourceHost: classification.sourceHost,
      unsupportedReason: classification.reason,
      unsupportedSuggestion: classification.suggestion,
    };
  }

  // 1. YouTube 單一影片（用 oEmbed 公開介面取得標題、頻道與縮圖）
  if (classification.kind === 'youtube') {
    const ytParsed = parseYoutubeUrl(classification.normalizedUrl);
    if (!ytParsed.ok) {
      throw createCodedError('INVALID_URL', ytParsed.reason, 400);
    }
    let title = `YouTube 影片（${ytParsed.videoId}）`;
    let channelTitle: string | undefined;
    let thumbnailUrl = `https://i.ytimg.com/vi/${ytParsed.videoId}/hqdefault.jpg`;

    try {
      const oembed = await fetchYoutubeOEmbed(ytParsed.canonicalUrl);
      title = oembed.title || title;
      channelTitle = oembed.author_name;
      if (oembed.thumbnail_url) {
        thumbnailUrl = oembed.thumbnail_url;
      }
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'AUTH_REQUIRED' || (err as { status?: number })?.status === 401 || (err as { status?: number })?.status === 403) {
        throw createCodedError(
          'YOUTUBE_UNAVAILABLE',
          'Gemini 無法讀取這支影片，目前只支援公開影片',
          403,
        );
      }
      // oEmbed 若僅部分欄位暫時失敗，若為 404/無法讀取仍回報明確原因
      if (code === 'UNREACHABLE_URL') {
        throw createCodedError(
          'YOUTUBE_UNAVAILABLE',
          '無法取得這支 YouTube 影片資訊，可能為私人、不公開、已刪除或禁止嵌入。',
          404,
        );
      }
    }

    return {
      kind: 'youtube',
      title,
      sourceHost: ytParsed.sourceHost,
      videoId: ytParsed.videoId,
      canonicalUrl: ytParsed.canonicalUrl,
      channelTitle,
      thumbnailUrl,
    };
  }

  // 2. Apple Podcasts：透過 iTunes Lookup API 取得 feedUrl 再解析 RSS
  if (classification.kind === 'apple_podcasts') {
    if (!classification.podcastId) {
      throw createCodedError(
        'INVALID_URL',
        'Apple Podcasts 網址缺少節目 ID（id...），請複製完整節目連結。',
        400,
      );
    }
    const lookupUrl = `https://itunes.apple.com/lookup?id=${encodeURIComponent(classification.podcastId)}&entity=podcast`;
    const lookupRes = await fetchSafeText(lookupUrl, 2 * 1024 * 1024, 15_000);
    let feedUrl: string | undefined;
    let fallbackShowTitle: string | undefined;
    try {
      const data = JSON.parse(lookupRes.text) as {
        results?: Array<{ feedUrl?: string; collectionName?: string }>;
      };
      feedUrl = data.results?.[0]?.feedUrl;
      fallbackShowTitle = data.results?.[0]?.collectionName;
    } catch {
      throw createCodedError('RSS_PARSE_ERROR', 'iTunes Lookup 回傳格式無法解析', 502);
    }

    if (!feedUrl) {
      throw createCodedError(
        'NO_AUDIO_ENCLOSURE',
        '這個 Apple Podcasts 節目未公開 RSS Feed 位址，無法直接解析。',
        400,
      );
    }

    const feedRes = await fetchSafeText(feedUrl, 12 * 1024 * 1024, 25_000);
    const { feedTitle, episodes } = parsePodcastRssXml(feedRes.text, feedRes.finalUrl, 30);
    return {
      kind: 'apple_podcasts',
      title: feedTitle || fallbackShowTitle || 'Apple Podcasts 節目',
      feedTitle: feedTitle || fallbackShowTitle,
      sourceHost: classification.sourceHost,
      episodes,
      selectedEpisodeId: classification.episodeId,
    };
  }

  // 3. 直接音檔網址（先發 HEAD 檢查權限、Content-Type 與檔案大小，若拒絕 HEAD 則以 Range GET 檢查）
  if (classification.kind === 'direct_audio') {
    let headerRes: SafeResponseStream;
    try {
      headerRes = await openSafeHttpStream({
        url: classification.normalizedUrl,
        method: 'HEAD',
        timeoutMs: 15_000,
      });
      headerRes.stream.resume();
      if (headerRes.statusCode === 405 || headerRes.statusCode === 501) {
        headerRes = await openSafeHttpStream({
          url: classification.normalizedUrl,
          method: 'GET',
          headers: { Range: 'bytes=0-0' },
          timeoutMs: 15_000,
        });
        headerRes.stream.resume();
      }
    } catch (err) {
      throw err;
    }

    if (headerRes.statusCode === 401 || headerRes.statusCode === 403) {
      throw createCodedError('AUTH_REQUIRED', `HTTP ${headerRes.statusCode}`, headerRes.statusCode);
    }
    if (headerRes.statusCode >= 400) {
      throw createCodedError('UNREACHABLE_URL', `HTTP ${headerRes.statusCode}`, 502);
    }

    const ct = String(headerRes.headers['content-type'] || '').toLowerCase();
    const clHeader = headerRes.headers['content-length'];
    const sizeBytes = clHeader ? Number.parseInt(String(clHeader), 10) : undefined;
    if (sizeBytes && Number.isFinite(sizeBytes) && sizeBytes > APP_CONFIG.REMOTE_AUDIO_MAX_BYTES) {
      throw createCodedError(
        'REMOTE_FILE_TOO_LARGE',
        `Remote file size ${sizeBytes} exceeds 1GB limit`,
        413,
      );
    }

    if (ct.includes('xml') || ct.includes('rss')) {
      const rssRes = await fetchSafeText(headerRes.finalUrl, 12 * 1024 * 1024, 25_000);
      const { feedTitle, episodes } = parsePodcastRssXml(rssRes.text, rssRes.finalUrl, 30);
      return {
        kind: 'rss',
        title: feedTitle,
        feedTitle,
        sourceHost: new URL(rssRes.finalUrl).hostname,
        episodes,
      };
    }

    if (ct.includes('text/html')) {
      throw createCodedError(
        'NOT_AUDIO_FILE',
        'URL returned an HTML webpage instead of an audio file',
        400,
      );
    }

    return {
      kind: 'direct_audio',
      title: guessAudioTitleFromUrl(headerRes.finalUrl),
      sourceHost: new URL(headerRes.finalUrl).hostname,
      audioUrl: headerRes.finalUrl,
      sizeBytes: sizeBytes && Number.isFinite(sizeBytes) ? sizeBytes : undefined,
      mimeType: ct.split(';')[0] || undefined,
    };
  }

  // 4. RSS 候選或未明確副檔名的網址：實測 Content-Type 或 XML 開頭自動判定
  const probeRes = await openSafeHttpStream({
    url: classification.normalizedUrl,
    method: 'GET',
    timeoutMs: 20_000,
  });

  if (probeRes.statusCode === 401 || probeRes.statusCode === 403) {
    probeRes.stream.resume();
    throw createCodedError('AUTH_REQUIRED', `HTTP ${probeRes.statusCode}`, probeRes.statusCode);
  }
  if (probeRes.statusCode >= 400) {
    probeRes.stream.resume();
    throw createCodedError('UNREACHABLE_URL', `HTTP ${probeRes.statusCode}`, 502);
  }

  const ct = String(probeRes.headers['content-type'] || '').toLowerCase();
  const clHeader = probeRes.headers['content-length'];
  const sizeBytes = clHeader ? Number.parseInt(String(clHeader), 10) : undefined;

  if (isAudioOrVideoContentType(ct)) {
    probeRes.abortRequest();
    if (sizeBytes && Number.isFinite(sizeBytes) && sizeBytes > APP_CONFIG.REMOTE_AUDIO_MAX_BYTES) {
      throw createCodedError(
        'REMOTE_FILE_TOO_LARGE',
        `Remote file size ${sizeBytes} exceeds 1GB limit`,
        413,
      );
    }
    return {
      kind: 'direct_audio',
      title: guessAudioTitleFromUrl(probeRes.finalUrl),
      sourceHost: new URL(probeRes.finalUrl).hostname,
      audioUrl: probeRes.finalUrl,
      sizeBytes: sizeBytes && Number.isFinite(sizeBytes) ? sizeBytes : undefined,
      mimeType: ct.split(';')[0] || undefined,
    };
  }

  // 讀入 XML / 文字檢查是否為 RSS
  const bodyChunks: Buffer[] = [];
  let total = 0;
  const maxXmlBytes = 12 * 1024 * 1024;
  const xmlText = await new Promise<string>((resolve, reject) => {
    probeRes.stream.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxXmlBytes) {
        probeRes.abortRequest();
        reject(createCodedError('RSS_PARSE_ERROR', 'Feed exceeds max XML size', 400));
        return;
      }
      bodyChunks.push(chunk);
    });
    probeRes.stream.on('end', () => resolve(Buffer.concat(bodyChunks).toString('utf8')));
    probeRes.stream.on('error', (err) =>
      reject(createCodedError('UNREACHABLE_URL', (err as Error)?.message || 'Read error', 502)),
    );
  });

  if (ct.includes('text/html') && !/<rss[\s>]|<channel[\s>]/i.test(xmlText)) {
    return {
      kind: 'unsupported',
      title: '一般網頁連結（非音檔或 RSS）',
      sourceHost: new URL(probeRes.finalUrl).hostname,
      unsupportedReason: '這個網址回傳的是一般網頁（HTML），可能是節目介紹頁或需要登入才能瀏覽的頁面，無法直接讀取音訊。',
      unsupportedSuggestion: '請改貼該節目的 Podcast RSS 連結、Apple Podcasts 網址，或 .mp3／.m4a 直接音檔網址。',
    };
  }

  const { feedTitle, episodes } = parsePodcastRssXml(xmlText, probeRes.finalUrl, 30);
  return {
    kind: 'rss',
    title: feedTitle,
    feedTitle,
    sourceHost: new URL(probeRes.finalUrl).hostname,
    episodes,
  };
}

function inferExtension(audioUrl: string, contentType: string): string {
  try {
    const pathname = new URL(audioUrl).pathname.toLowerCase();
    const m = pathname.match(/\.([a-z0-9]{2,5})$/);
    if (m && ['mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac', 'mp4', 'webm'].includes(m[1])) {
      return `.${m[1]}`;
    }
  } catch {
    // ignore
  }
  const ct = contentType.toLowerCase();
  if (ct.includes('mp4') || ct.includes('m4a')) return '.m4a';
  if (ct.includes('wav')) return '.wav';
  if (ct.includes('aac')) return '.aac';
  if (ct.includes('ogg')) return '.ogg';
  if (ct.includes('flac')) return '.flac';
  if (ct.includes('webm')) return '.webm';
  return '.mp3';
}

/**
 * 串流下載遠端音檔至 UPLOAD_ROOT（總逾時 20 分鐘、60 秒無進展中止、1GB 上限、每次轉址檢查 SSRF）
 */
export async function downloadRemoteAudioSafely(params: {
  audioUrl: string;
  uploadRoot: string;
  fileNameHint?: string;
  onProgress: (downloadedBytes: number, totalBytes: number | null) => void;
}): Promise<{
  filePath: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
}> {
  const controller = new AbortController();
  const totalTimer = setTimeout(() => {
    controller.abort(createCodedError('DOWNLOAD_STALLED', 'Download exceeded 20 minute timeout', 504));
  }, APP_CONFIG.REMOTE_DOWNLOAD_TIMEOUT_MS);

  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  let targetPath = '';

  const resetStallTimer = (abortFn: () => void) => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      abortFn();
      controller.abort(createCodedError('DOWNLOAD_STALLED', 'No download progress for 60 seconds', 504));
    }, APP_CONFIG.REMOTE_DOWNLOAD_STALL_MS);
  };

  try {
    const res = await openSafeHttpStream({
      url: params.audioUrl,
      method: 'GET',
      timeoutMs: 30_000,
      externalSignal: controller.signal,
    });

    if (res.statusCode === 401 || res.statusCode === 403) {
      res.stream.resume();
      throw createCodedError('AUTH_REQUIRED', `HTTP ${res.statusCode}`, res.statusCode);
    }
    if (res.statusCode >= 400) {
      res.stream.resume();
      throw createCodedError('UNREACHABLE_URL', `HTTP ${res.statusCode}`, 502);
    }

    const ct = String(res.headers['content-type'] || 'audio/mpeg').toLowerCase().split(';')[0].trim();
    if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
      res.abortRequest();
      throw createCodedError('NOT_AUDIO_FILE', `Unexpected content-type: ${ct}`, 400);
    }

    const clRaw = res.headers['content-length'];
    const totalBytesNum = clRaw ? Number.parseInt(String(clRaw), 10) : Number.NaN;
    const totalBytes = Number.isFinite(totalBytesNum) && totalBytesNum > 0 ? totalBytesNum : null;

    if (totalBytes !== null && totalBytes > APP_CONFIG.REMOTE_AUDIO_MAX_BYTES) {
      res.abortRequest();
      throw createCodedError(
        'REMOTE_FILE_TOO_LARGE',
        `Remote file size ${totalBytes} exceeds limit`,
        413,
      );
    }

    const ext = inferExtension(res.finalUrl, ct);
    const id = crypto.randomUUID();
    targetPath = path.resolve(params.uploadRoot, `${id}${ext}`);
    if (!targetPath.startsWith(path.resolve(params.uploadRoot) + path.sep)) {
      res.abortRequest();
      throw createCodedError('INVALID_URL', 'Invalid target upload path', 400);
    }

    const writeStream = fs.createWriteStream(targetPath);
    let downloadedBytes = 0;

    await new Promise<void>((resolve, reject) => {
      let finished = false;
      const fail = (err: Error) => {
        if (finished) return;
        finished = true;
        if (stallTimer) clearTimeout(stallTimer);
        res.abortRequest();
        writeStream.destroy();
        reject(err);
      };

      resetStallTimer(() => res.abortRequest());

      res.stream.on('data', (chunk: Buffer) => {
        if (finished) return;
        downloadedBytes += chunk.length;
        if (downloadedBytes > APP_CONFIG.REMOTE_AUDIO_MAX_BYTES) {
          fail(createCodedError('REMOTE_FILE_TOO_LARGE', 'Downloaded stream exceeded 1GB limit', 413));
          return;
        }
        resetStallTimer(() => res.abortRequest());
        params.onProgress(downloadedBytes, totalBytes);
        if (!writeStream.write(chunk)) {
          res.stream.pause();
          writeStream.once('drain', () => res.stream.resume());
        }
      });

      res.stream.on('end', () => {
        if (finished) return;
        if (stallTimer) clearTimeout(stallTimer);
        writeStream.end(() => {
          if (finished) return;
          finished = true;
          resolve();
        });
      });

      res.stream.on('aborted', () => {
        fail(createCodedError('DOWNLOAD_INTERRUPTED', 'Remote stream aborted unexpectedly', 502));
      });

      res.stream.on('error', (err) => {
        const coded = err as Error & { code?: string };
        if (coded.code === 'DOWNLOAD_STALLED' || coded.code === 'REMOTE_FILE_TOO_LARGE') {
          fail(coded);
        } else {
          fail(createCodedError('DOWNLOAD_INTERRUPTED', (err as Error)?.message || 'Download stream failed', 502));
        }
      });

      writeStream.on('error', (err) => {
        fail(createCodedError('DOWNLOAD_INTERRUPTED', (err as Error)?.message || 'Disk write error', 500));
      });
    });

    if (downloadedBytes === 0) {
      await fsp.unlink(targetPath).catch(() => {});
      throw createCodedError('NOT_AUDIO_FILE', 'Downloaded file is empty (0 bytes)', 400);
    }

    const fileName =
      params.fileNameHint?.trim() ||
      `${guessAudioTitleFromUrl(res.finalUrl)}${ext}`;

    return {
      filePath: targetPath,
      fileName,
      mimeType: ct || 'audio/mpeg',
      fileSize: downloadedBytes,
    };
  } catch (err) {
    if (targetPath) {
      await fsp.unlink(targetPath).catch(() => {});
    }
    throw err;
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
    clearTimeout(totalTimer);
  }
}
