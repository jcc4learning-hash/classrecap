import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileAudio,
  History,
  Link2,
  Loader2,
  Podcast,
  RotateCcw,
  Search,
  Trash2,
  UploadCloud,
  Youtube,
} from 'lucide-react';
import { APP_CONFIG } from '../config/models';
import type {
  LectureSession,
  PlainErrorDetail,
  ResolvedEpisode,
  ResolvedSourceResult,
} from '../types/lecture';
import {
  buildHealthWarningMessage,
  computeYoutubeQuotaSummary,
  formatBytesZh,
  formatLectureSourceLabel,
  formatRemainingTimeZh,
  formatTaiwanDateTimeZh,
  isSafeHttpUrl,
  mapErrorToPlainChinese,
  readYoutubeDailyUsageSeconds,
  secondsToHms,
  shouldWarnBeforeQuotaResume,
  type ServerHealthStatus,
} from '../utils/lectureLogic';
import { ApiClientError, resolveSourceUrlApi } from '../utils/apiClient';
import { loadYoutubeIframeApi, type YTPlayerInstance } from '../utils/youtubeIframeApi';
import { ErrorCard } from './ErrorCard';
import { InterruptedSessionCard } from './InterruptedSessionCard';
import { QuotaPauseCard } from './QuotaPauseCard';

interface UploadAndProgressProps {
  activeSession: LectureSession | null;
  history: LectureSession[];
  etaSeconds: number | null;
  postAnalysisNote?: string | null;
  serverHealth?: ServerHealthStatus | null;
  isProcessing: boolean;
  uploadError: PlainErrorDetail | null;
  testModeOnlyFirst5Min: boolean;
  onToggleTestMode: (enabled: boolean) => void;
  onSelectFile: (file: File) => void;
  onStartRemoteAudio: (params: {
    resolved: ResolvedSourceResult;
    episode?: ResolvedEpisode;
  }) => void;
  onStartYoutube: (params: {
    resolved: ResolvedSourceResult;
    durationSeconds: number;
    embedDisabled?: boolean;
  }) => void;
  onOpenHistory: (id: string) => void;
  onDeleteHistory: (id: string) => void;
  onRetryFailedSegments: () => void;
  onReattachAudio?: (file: File) => void;
  hasLocalAudioBlob?: boolean;
  onContinueAfterRecovery: () => void;
  onContinueInterruptedAnalysis: () => void;
  onRestartInterruptedUpload: () => void;
  onRetryProbeOnce: () => void;
  onSwitchTranscriptionModel: (modelId: string) => void;
  onSwitchAnalysisModel: (modelId: string) => void;
  onResetDefaultModel?: (target: 'transcription' | 'analysis' | 'both') => void;
}

export function UploadAndProgress({
  activeSession,
  history,
  etaSeconds,
  postAnalysisNote = null,
  serverHealth = null,
  isProcessing,
  uploadError,
  testModeOnlyFirst5Min,
  onToggleTestMode,
  onSelectFile,
  onStartRemoteAudio,
  onStartYoutube,
  onOpenHistory,
  onDeleteHistory,
  onRetryFailedSegments,
  onReattachAudio,
  hasLocalAudioBlob = false,
  onContinueAfterRecovery,
  onContinueInterruptedAnalysis,
  onRestartInterruptedUpload,
  onRetryProbeOnce,
  onSwitchTranscriptionModel,
  onSwitchAnalysisModel,
  onResetDefaultModel,
}: UploadAndProgressProps) {
  const [sourceTab, setSourceTab] = useState<'file' | 'link'>('file');
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // 貼上連結狀態
  const [linkInput, setLinkInput] = useState('');
  const [isResolvingLink, setIsResolvingLink] = useState(false);
  const [resolveError, setResolveError] = useState<PlainErrorDetail | null>(null);
  const [resolvedSource, setResolvedSource] = useState<ResolvedSourceResult | null>(null);
  const [episodeSearch, setEpisodeSearch] = useState('');
  const [selectedEpisode, setSelectedEpisode] = useState<ResolvedEpisode | null>(null);

  // YouTube 確認卡 IFrame 探測影片長度狀態
  const ytProbeContainerRef = useRef<HTMLDivElement | null>(null);
  const ytProbePlayerRef = useRef<YTPlayerInstance | null>(null);
  const [ytProbeStatus, setYtProbeStatus] = useState<
    'idle' | 'loading' | 'ready' | 'live_zero' | 'embed_disabled' | 'error'
  >('idle');
  const [ytDurationSeconds, setYtDurationSeconds] = useState<number>(0);
  const [ytEmbedDisabled, setYtEmbedDisabled] = useState(false);
  const [ytFallbackMinutes, setYtFallbackMinutes] = useState('60');
  const [ytProbeErrorText, setYtProbeErrorText] = useState<string | null>(null);

  // 開始前檢查：24 小時內曾遇每日額度用完且尚未過恢復時間時，先跳出提醒確認
  const [pendingStartAction, setPendingStartAction] = useState<{
    resumeAtMs?: number;
    run: () => void;
  } | null>(null);

  useEffect(() => {
    if (resolvedSource?.kind !== 'youtube' || !resolvedSource.videoId) {
      setYtProbeStatus('idle');
      setYtDurationSeconds(0);
      setYtEmbedDisabled(false);
      setYtProbeErrorText(null);
      return;
    }

    const videoId = resolvedSource.videoId;
    let cancelled = false;
    setYtProbeStatus('loading');
    setYtDurationSeconds(0);
    setYtEmbedDisabled(false);
    setYtProbeErrorText(null);

    loadYoutubeIframeApi()
      .then((YT) => {
        if (cancelled || !ytProbeContainerRef.current) return;
        ytProbeContainerRef.current.innerHTML = '';
        const target = document.createElement('div');
        ytProbeContainerRef.current.appendChild(target);

        const player = new YT.Player(target, {
          videoId,
          width: '100%',
          height: '100%',
          playerVars: {
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (ev) => {
              if (cancelled) return;
              const dur = Math.round(Number(ev.target.getDuration?.() || 0));
              if (!Number.isFinite(dur) || dur <= 0) {
                setYtDurationSeconds(0);
                setYtProbeStatus('live_zero');
              } else {
                setYtDurationSeconds(dur);
                setYtProbeStatus('ready');
              }
            },
            onError: (ev) => {
              if (cancelled) return;
              if (ev.data === 101 || ev.data === 150) {
                setYtEmbedDisabled(true);
                setYtProbeStatus('embed_disabled');
              } else {
                setYtProbeStatus('error');
                setYtProbeErrorText(
                  `YouTube 播放器回報無法載入影片資訊（代碼 ${ev.data}），請確認這是一支公開影片而非私人或已刪除影片。`,
                );
              }
            },
          },
        });
        ytProbePlayerRef.current = player;
      })
      .catch((err) => {
        if (!cancelled) {
          setYtProbeStatus('error');
          setYtProbeErrorText((err as Error)?.message || 'YouTube 播放器載入失敗');
        }
      });

    return () => {
      cancelled = true;
      try {
        ytProbePlayerRef.current?.destroy();
      } catch {
        // ignore
      }
      ytProbePlayerRef.current = null;
    };
  }, [resolvedSource]);

  const recentPerDayQuotaWarning = useMemo(() => {
    const candidates: LectureSession[] = [];
    if (activeSession) candidates.push(activeSession);
    for (const item of history) {
      if (!activeSession || item.id !== activeSession.id) {
        candidates.push(item);
      }
    }
    for (const candidate of candidates) {
      const check = shouldWarnBeforeQuotaResume(candidate);
      if (check.shouldWarn) {
        return check;
      }
    }
    return { shouldWarn: false as const };
  }, [activeSession, history]);

  const runWithQuotaPreflight = (action: () => void) => {
    if (recentPerDayQuotaWarning.shouldWarn) {
      setPendingStartAction({
        resumeAtMs: recentPerDayQuotaWarning.resumeAtMs,
        run: action,
      });
      return;
    }
    setPendingStartAction(null);
    action();
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) runWithQuotaPreflight(() => onSelectFile(file));
  };

  const handleResolveSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!linkInput.trim() || isResolvingLink || isProcessing) return;

    setIsResolvingLink(true);
    setResolveError(null);
    setResolvedSource(null);
    setSelectedEpisode(null);
    setEpisodeSearch('');

    try {
      const res = await resolveSourceUrlApi(linkInput.trim());
      setResolvedSource(res);
      if (res.episodes && res.episodes.length > 0 && res.selectedEpisodeId) {
        const preselected = res.episodes.find((ep) => ep.id.includes(res.selectedEpisodeId!));
        if (preselected) setSelectedEpisode(preselected);
      }
    } catch (err) {
      const plain =
        err instanceof ApiClientError
          ? err.plainError
          : mapErrorToPlainChinese({
              message: (err as Error)?.message,
              stage: '解析連結',
            });
      setResolveError(plain);
    } finally {
      setIsResolvingLink(false);
    }
  };

  const filteredEpisodes = useMemo(() => {
    if (!resolvedSource?.episodes) return [];
    const q = episodeSearch.trim().toLowerCase();
    if (!q) return resolvedSource.episodes;
    return resolvedSource.episodes.filter(
      (ep) =>
        ep.title.toLowerCase().includes(q) ||
        (ep.publishedAt || '').toLowerCase().includes(q),
    );
  }, [resolvedSource, episodeSearch]);

  const effectiveYoutubeDuration = useMemo(() => {
    if (ytProbeStatus === 'ready' && ytDurationSeconds > 0) return ytDurationSeconds;
    if (ytProbeStatus === 'embed_disabled') {
      const mins = Number.parseFloat(ytFallbackMinutes);
      return Number.isFinite(mins) && mins > 0 ? Math.round(mins * 60) : 3600;
    }
    return 0;
  }, [ytProbeStatus, ytDurationSeconds, ytFallbackMinutes]);

  const youtubeQuotaInfo = useMemo(() => {
    const usedToday = readYoutubeDailyUsageSeconds();
    const countedDuration = testModeOnlyFirst5Min
      ? Math.min(effectiveYoutubeDuration, APP_CONFIG.TEST_MODE_DURATION_SECONDS)
      : effectiveYoutubeDuration;
    return computeYoutubeQuotaSummary(
      usedToday,
      countedDuration,
      APP_CONFIG.YOUTUBE_FREE_DAILY_LIMIT_SECONDS,
    );
  }, [effectiveYoutubeDuration, testModeOnlyFirst5Min]);

  const completedSegments =
    activeSession?.segments.filter((s) => s.status === 'done').length ?? 0;
  const totalSegments = activeSession?.segments.length ?? 0;
  const failedSegments =
    activeSession?.segments.filter((s) => s.status === 'failed') ?? [];
  const retryableSegments =
    activeSession?.segments.filter(
      (s) => s.status === 'failed' || s.status === 'pending',
    ) ?? [];
  const isQuotaPaused =
    Boolean(activeSession?.quotaPause) || activeSession?.status === 'paused_quota';
  const isInterrupted =
    Boolean(activeSession?.interruptedInfo) && !isQuotaPaused;

  const overallPercent =
    totalSegments > 0
      ? Math.round((completedSegments / totalSegments) * 100)
      : activeSession?.uploadPercent ?? 0;

  const healthWarning = buildHealthWarningMessage(serverHealth);

  const testModeToggle = (
    <label className="inline-flex items-center gap-2 text-xs sm:text-sm text-slate-700 dark:text-slate-300 cursor-pointer select-none">
      <input
        type="checkbox"
        checked={testModeOnlyFirst5Min}
        disabled={isProcessing}
        onChange={(e) => onToggleTestMode(e.target.checked)}
        className="w-4 h-4 rounded accent-sky-700 dark:accent-sky-400 cursor-pointer"
      />
      <span>測試模式（只處理前 5 分鐘，快速確認轉錄與分析效果）</span>
    </label>
  );

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-10">
      {/* 上傳／貼上連結與核心流程說明區 */}
      <section className="space-y-6">
        <div className="space-y-2 max-w-3xl">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
            將數小時的課堂錄音，轉化為可檢索、可測驗、可思辨的學習筆記
          </h1>
          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
            支援 1 至 3 小時以上的長錄音、Podcast 連結與 YouTube 公開影片。系統依序完成「分段逐字稿 → 重點整理 → 模擬考題 → 批判性思考」，每段完成即自動存入瀏覽器，重整頁面也不會遺失。
          </p>
        </div>

        {healthWarning && (
          <div
            role="alert"
            className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 flex items-start gap-3 text-sm text-amber-950 dark:text-amber-200"
          >
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">環境檢查提醒：暫時無法完整處理音檔</p>
              <p className="text-xs sm:text-sm leading-relaxed">{healthWarning.message}</p>
            </div>
          </div>
        )}

        {/* 上傳區上方的兩個分頁切換：「上傳檔案」與「貼上連結」 */}
        <div className="space-y-4">
          <div
            role="tablist"
            aria-label="選擇音訊或影片來源方式"
            className="inline-flex rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900 p-1 gap-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'file'}
              onClick={() => setSourceTab('file')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                sourceTab === 'file'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <UploadCloud className="w-4 h-4" />
              上傳檔案
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'link'}
              onClick={() => setSourceTab('link')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                sourceTab === 'link'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Link2 className="w-4 h-4" />
              貼上連結
            </button>
          </div>

          {sourceTab === 'file' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`rounded-2xl border-2 border-dashed p-8 sm:p-10 text-center transition-colors ${
                isDragging
                  ? 'border-sky-600 bg-sky-50/70 dark:border-sky-400 dark:bg-sky-950/30'
                  : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900'
              }`}
            >
              <input
                ref={inputRef}
                type="file"
                accept=".mp3,.m4a,.wav,.aac,.ogg,.flac,audio/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) runWithQuotaPreflight(() => onSelectFile(file));
                  e.target.value = '';
                }}
                className="sr-only"
              />

              <div className="mx-auto w-12 h-12 rounded-xl bg-sky-50 dark:bg-sky-950/60 flex items-center justify-center text-sky-700 dark:text-sky-400 mb-4">
                <UploadCloud className="w-6 h-6" />
              </div>

              <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
                拖曳上課錄音檔到此處，或點擊選擇檔案
              </p>
              <p className="mt-1.5 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                支援格式：{APP_CONFIG.SUPPORTED_EXTENSIONS.join(' / ')} · 單檔可超過 3 小時（最高 2GB）
              </p>

              <div className="mt-6 flex flex-col items-center gap-3">
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => inputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FileAudio className="w-4 h-4" />
                  選擇音檔開始分析
                </button>
                {testModeToggle}
              </div>

              <p className="mt-5 text-xs text-slate-500 dark:text-slate-400 max-w-2xl mx-auto leading-relaxed">
                分段處理方式說明：大檔案自動以每塊 8 MB 分塊上傳（不受雲端單次傳輸容量限制），並採用「伺服器端串流切段（每 10 分鐘一段、前後重疊 15 秒）＋ Gemini Files API 狀態輪詢（ACTIVE 才轉錄）」，每完成一段即寫入瀏覽器 IndexedDB；若單段過長遭截斷，會自動細分為 5 分鐘重試。
              </p>
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-6">
              <form onSubmit={handleResolveSubmit} className="space-y-3">
                <label
                  htmlFor="source-url-input"
                  className="block text-sm font-semibold text-slate-900 dark:text-slate-100"
                >
                  貼上 Podcast、網路音檔或 YouTube 公開影片連結
                </label>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    id="source-url-input"
                    type="text"
                    value={linkInput}
                    onChange={(e) => setLinkInput(e.target.value)}
                    disabled={isResolvingLink || isProcessing}
                    placeholder="https://www.youtube.com/watch?v=... 或 Podcast RSS / Apple Podcasts / .mp3 網址"
                    className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600"
                  />
                  <button
                    type="submit"
                    disabled={!linkInput.trim() || isResolvingLink || isProcessing}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-sm font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {isResolvingLink && <Loader2 className="w-4 h-4 animate-spin" />}
                    解析連結
                  </button>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  自動判斷：YouTube 單一影片（watch?v=、youtu.be/、/live/、/shorts/）、Podcast RSS Feed、Apple Podcasts 節目網址，或直接音檔連結（mp3 / m4a / wav / aac / ogg / flac）。
                </p>
              </form>

              {resolveError && <ErrorCard error={resolveError} />}

              {/* 不支援平台說明卡 */}
              {resolvedSource?.kind === 'unsupported' && (
                <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 p-5 space-y-2 text-sm">
                  <div className="flex items-center gap-2 font-semibold text-amber-950 dark:text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>{resolvedSource.title}</span>
                  </div>
                  <p className="text-slate-800 dark:text-slate-200">
                    <strong>無法解析的原因：</strong>
                    {resolvedSource.unsupportedReason}
                  </p>
                  {resolvedSource.unsupportedSuggestion && (
                    <p className="text-slate-700 dark:text-slate-300">
                      <strong>建議做法：</strong>
                      {resolvedSource.unsupportedSuggestion}
                    </p>
                  )}
                </div>
              )}

              {/* RSS / Apple Podcasts 單集清單（尚未選取單集時顯示） */}
              {(resolvedSource?.kind === 'rss' || resolvedSource?.kind === 'apple_podcasts') &&
                !selectedEpisode && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-800 pt-4">
                      <div className="flex items-center gap-2">
                        <Podcast className="w-4 h-4 text-sky-700 dark:text-sky-400" />
                        <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                          {resolvedSource.feedTitle || resolvedSource.title}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          （最近 {resolvedSource.episodes?.length || 0} 集，請點選要分析的一集）
                        </span>
                      </div>

                      <div className="relative min-w-[220px]">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="search"
                          value={episodeSearch}
                          onChange={(e) => setEpisodeSearch(e.target.value)}
                          placeholder="搜尋單集標題或日期…"
                          className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
                        />
                      </div>
                    </div>

                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                      {filteredEpisodes.length === 0 ? (
                        <div className="p-6 text-center text-xs text-slate-500">
                          找不到符合「{episodeSearch}」的單集。
                        </div>
                      ) : (
                        filteredEpisodes.map((ep) => (
                          <button
                            key={ep.id}
                            type="button"
                            onClick={() => setSelectedEpisode(ep)}
                            className="w-full text-left px-4 py-3 hover:bg-sky-50/70 dark:hover:bg-sky-950/30 transition-colors flex items-center justify-between gap-3 cursor-pointer"
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                                {ep.title}
                              </p>
                              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                                {ep.publishedAt && <span>{ep.publishedAt}</span>}
                                {ep.durationSeconds ? (
                                  <>
                                    {ep.publishedAt && <span aria-hidden="true">·</span>}
                                    <span>時長 {secondsToHms(ep.durationSeconds)}</span>
                                  </>
                                ) : null}
                                {ep.sizeBytes ? (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatBytesZh(ep.sizeBytes)}</span>
                                  </>
                                ) : null}
                              </div>
                            </div>
                            <span className="text-xs font-medium text-sky-700 dark:text-sky-400 shrink-0">
                              選擇此集 →
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}

              {/* Podcast / 直接音檔確認卡片 */}
              {(resolvedSource?.kind === 'direct_audio' ||
                ((resolvedSource?.kind === 'rss' || resolvedSource?.kind === 'apple_podcasts') &&
                  selectedEpisode)) && (
                <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/40 dark:bg-sky-950/20 p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-sky-800 dark:text-sky-300">
                      <Podcast className="w-4 h-4" />
                      <span>
                        {resolvedSource.kind === 'direct_audio'
                          ? '已辨識為直接音檔網址，請確認資訊後開始下載與分析'
                          : `已選取單集（${resolvedSource.feedTitle || resolvedSource.title}）`}
                      </span>
                    </div>
                    {selectedEpisode && (
                      <button
                        type="button"
                        onClick={() => setSelectedEpisode(null)}
                        className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        換選其他單集
                      </button>
                    )}
                  </div>

                  <div className="space-y-1">
                    <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      {selectedEpisode ? selectedEpisode.title : resolvedSource.title}
                    </h3>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                      <span>來源網站：{resolvedSource.sourceHost}</span>
                      <span>
                        預估時長：
                        {selectedEpisode?.durationSeconds
                          ? secondsToHms(selectedEpisode.durationSeconds)
                          : resolvedSource.durationSeconds
                            ? secondsToHms(resolvedSource.durationSeconds)
                            : '下載後自動偵測'}
                      </span>
                      <span>
                        檔案大小：
                        {selectedEpisode?.sizeBytes
                          ? formatBytesZh(selectedEpisode.sizeBytes)
                          : resolvedSource.sizeBytes
                            ? formatBytesZh(resolvedSource.sizeBytes)
                            : '未知大小'}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-sky-200/70 dark:border-sky-900/50">
                    {testModeToggle}
                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={() =>
                        runWithQuotaPreflight(() =>
                          onStartRemoteAudio({
                            resolved: resolvedSource,
                            episode: selectedEpisode || undefined,
                          }),
                        )
                      }
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      開始分析
                    </button>
                  </div>
                </div>
              )}

              {/* YouTube 確認卡片（載入 oEmbed 標題/頻道/縮圖 ＋ YouTube IFrame API 取得長度 ＋ 台灣時間每日 8 小時提醒） */}
              {resolvedSource?.kind === 'youtube' && resolvedSource.videoId && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row gap-4">
                    <div className="w-full sm:w-56 aspect-video rounded-lg overflow-hidden bg-slate-900 border border-slate-200 dark:border-slate-800 shrink-0 relative">
                      {resolvedSource.thumbnailUrl && isSafeHttpUrl(resolvedSource.thumbnailUrl) && (
                        <img
                          src={resolvedSource.thumbnailUrl}
                          alt={resolvedSource.title}
                          className="w-full h-full object-cover"
                        />
                      )}
                      {/* 內嵌探測用的 YouTube IFrame 容器（載入就緒後取得 getDuration()） */}
                      <div
                        ref={ytProbeContainerRef}
                        className="absolute inset-0 w-full h-full opacity-0 pointer-events-none"
                        aria-hidden="true"
                      />
                    </div>

                    <div className="flex-1 min-w-0 space-y-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-700 dark:text-rose-400">
                        <Youtube className="w-4 h-4" />
                        <span>YouTube 公開影片分析（不下載影片，直接分段送交 Gemini 分析）</span>
                      </div>
                      <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 leading-snug">
                        {resolvedSource.title}
                      </h3>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
                        {resolvedSource.channelTitle && (
                          <span>頻道：{resolvedSource.channelTitle}</span>
                        )}
                        {ytProbeStatus === 'loading' && (
                          <span className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-400">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            正在讀取影片長度…
                          </span>
                        )}
                        {ytProbeStatus === 'ready' && (
                          <span className="font-mono tabular-nums">
                            影片長度：{secondsToHms(ytDurationSeconds)}
                          </span>
                        )}
                        {resolvedSource.canonicalUrl && isSafeHttpUrl(resolvedSource.canonicalUrl) && (
                          <a
                            href={resolvedSource.canonicalUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-400 hover:underline"
                          >
                            在 YouTube 檢視
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>

                  {ytProbeStatus === 'live_zero' && (
                    <div
                      role="alert"
                      className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3.5 text-xs sm:text-sm text-rose-900 dark:text-rose-200"
                    >
                      直播中或尚未結束的影片無法分析，請等直播結束後再試。
                    </div>
                  )}

                  {ytProbeStatus === 'embed_disabled' && (
                    <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3.5 space-y-2 text-xs text-amber-950 dark:text-amber-200">
                      <p className="font-semibold">
                        影片擁有者不允許嵌入，仍可分析但無法在這裡點時間播放（分析後所有時間戳會改為在 YouTube 開啟）。
                      </p>
                      <label className="inline-flex items-center gap-2">
                        <span>因無法嵌入自動取得總長，請估計影片長度（分鐘，用於分段切分）：</span>
                        <input
                          type="number"
                          min={1}
                          max={600}
                          value={ytFallbackMinutes}
                          onChange={(e) => setYtFallbackMinutes(e.target.value)}
                          className="w-20 px-2 py-1 rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 font-mono"
                        />
                      </label>
                    </div>
                  )}

                  {ytProbeStatus === 'error' && ytProbeErrorText && (
                    <div className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3.5 text-xs text-rose-900 dark:text-rose-200">
                      {ytProbeErrorText}
                    </div>
                  )}

                  {effectiveYoutubeDuration > 0 && (
                    <div
                      className={`rounded-lg border p-3.5 text-xs space-y-1 leading-relaxed ${
                        youtubeQuotaInfo.exceedsAfterVideo
                          ? 'border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-amber-950 dark:text-amber-200'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <p>
                        僅支援公開影片。免費方案每天最多處理 8 小時的 YouTube 影片，這支影片約{' '}
                        <strong>{youtubeQuotaInfo.videoDurationText}</strong>。
                      </p>
                      <p className="text-slate-500 dark:text-slate-400">
                        今日累計已處理（台灣時間 00:00 重置，僅供參考）：{youtubeQuotaInfo.usedText} · 免費額度約剩{' '}
                        {youtubeQuotaInfo.remainingText}。
                        {youtubeQuotaInfo.exceedsAfterVideo &&
                          ' 提醒：此影片加上今日累計將超過免費 8 小時參考額度，若您使用的是付費方案仍可點擊開始分析。'}
                      </p>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                    {testModeToggle}
                    <button
                      type="button"
                      disabled={
                        isProcessing ||
                        ytProbeStatus === 'loading' ||
                        ytProbeStatus === 'live_zero' ||
                        ytProbeStatus === 'error' ||
                        effectiveYoutubeDuration <= 0
                      }
                      onClick={() =>
                        runWithQuotaPreflight(() =>
                          onStartYoutube({
                            resolved: resolvedSource,
                            durationSeconds: effectiveYoutubeDuration,
                            embedDisabled: ytEmbedDisabled,
                          }),
                        )
                      }
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      開始分析
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {pendingStartAction && (
          <div
            role="alert"
            data-testid="quota-preflight-warning"
            className="rounded-2xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-5 space-y-3 text-sm text-amber-950 dark:text-amber-100"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">今天的額度可能已用完，現在開始很可能會立刻暫停</p>
                <p className="text-xs sm:text-sm text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
                  您在 24 小時內曾遇過今日免費額度用完的紀錄
                  {pendingStartAction.resumeAtMs
                    ? `，預計會在台灣時間 ${formatTaiwanDateTimeZh(pendingStartAction.resumeAtMs)} 後恢復`
                    : ''}
                  。建議等到恢復時間後再開始，或先換用付費方案再試。
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 pl-8">
              <button
                type="button"
                onClick={() => {
                  const action = pendingStartAction.run;
                  setPendingStartAction(null);
                  action();
                }}
                className="px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-amber-600 hover:bg-amber-700 text-white transition-colors cursor-pointer"
              >
                仍要嘗試
              </button>
              <button
                type="button"
                onClick={() => setPendingStartAction(null)}
                className="px-4 py-2 rounded-lg text-xs sm:text-sm font-medium border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                稍後再試
              </button>
            </div>
          </div>
        )}

        {uploadError && !isQuotaPaused && !isInterrupted && (
          <div className="space-y-3">
            <ErrorCard
              error={uploadError}
              onResetDefaultModel={
                onResetDefaultModel ? () => onResetDefaultModel('both') : undefined
              }
            />
            {onReattachAudio &&
              !isProcessing &&
              (uploadError.code === 'AUDIO_BLOB_MISSING' ||
                uploadError.code === 'AUDIO_DURATION_MISMATCH') && (
                <div>
                  <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-sky-700 hover:bg-sky-800 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer">
                    <FileAudio className="w-4 h-4" />
                    重新選擇原音檔以接續處理
                    <input
                      type="file"
                      accept=".mp3,.m4a,.wav,.aac,.ogg,.flac,audio/*"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) onReattachAudio(file);
                        e.target.value = '';
                      }}
                      className="sr-only"
                    />
                  </label>
                </div>
              )}
          </div>
        )}
      </section>

      {/* 即時處理進度、額度暫停卡片、上次中斷卡片與分段狀態 */}
      {activeSession &&
        !activeSession.isDemo &&
        (isProcessing ||
          isQuotaPaused ||
          isInterrupted ||
          retryableSegments.length > 0 ||
          activeSession.error) && (
        <section
          aria-label="分析處理進度"
          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                {isProcessing && <Loader2 className="w-4 h-4 animate-spin text-sky-700 dark:text-sky-400" />}
                <span>目前階段：{activeSession.stageLabel}</span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                來源：{activeSession.fileName}
                {activeSession.durationSeconds > 0 ? ` · 總長 ${secondsToHms(activeSession.durationSeconds)}` : ''}
                {activeSession.status === 'uploading'
                  ? ` · 進度 ${activeSession.uploadPercent}%`
                  : totalSegments > 0
                    ? ` · 第 ${completedSegments} / ${totalSegments} 段`
                    : ''}
              </p>
            </div>

            {!isQuotaPaused && !isInterrupted && (
              <div className="text-right space-y-1">
                <div className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-800 dark:text-slate-200 tabular-nums">
                  <Clock className="w-4 h-4 text-sky-700 dark:text-sky-400" />
                  <span>
                    {activeSession.status === 'transcribing' || activeSession.status === 'uploading'
                      ? `轉錄剩餘時間：${formatRemainingTimeZh(etaSeconds, isProcessing)}`
                      : `預估剩餘時間：${formatRemainingTimeZh(etaSeconds, isProcessing)}`}
                  </span>
                </div>
                {postAnalysisNote && isProcessing && (
                  <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                    {postAnalysisNote}
                  </p>
                )}
                {isProcessing && (
                  <p className="text-xs text-amber-700 dark:text-amber-400 font-medium">
                    處理進行中，請勿關閉或重新整理此分頁
                  </p>
                )}
              </div>
            )}
          </div>

          {isQuotaPaused && !isProcessing && (
            <QuotaPauseCard
              session={activeSession}
              isProcessing={isProcessing}
              onContinueAfterRecovery={onContinueAfterRecovery}
              onRetryProbeOnce={onRetryProbeOnce}
              onSwitchTranscriptionModel={onSwitchTranscriptionModel}
              onSwitchAnalysisModel={onSwitchAnalysisModel}
            />
          )}

          {isInterrupted && !isProcessing && (
            <InterruptedSessionCard
              session={activeSession}
              hasLocalAudioBlob={hasLocalAudioBlob}
              isProcessing={isProcessing}
              onContinueProcessing={onContinueAfterRecovery}
              onContinueAnalysis={onContinueInterruptedAnalysis}
              onRestartInterruptedUpload={onRestartInterruptedUpload}
              onReattachAudio={onReattachAudio}
            />
          )}

          {/* 整體進度條 */}
          <div className="space-y-1.5">
            <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-sky-700 dark:bg-sky-500 transition-all duration-300"
                style={{
                  width: `${
                    activeSession.status === 'uploading'
                      ? activeSession.uploadPercent
                      : overallPercent
                  }%`,
                }}
              />
            </div>
          </div>

          {/* 片段明細與失敗／待續重試 */}
          {activeSession.segments.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  分段處理狀態（每段完成即寫入 IndexedDB）
                </span>
                {retryableSegments.length > 0 && !isProcessing && !isQuotaPaused && (
                  <button
                    type="button"
                    onClick={onRetryFailedSegments}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-amber-600 hover:bg-amber-700 text-white transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    只重跑失敗片段（{retryableSegments.length} 段）
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2">
                {activeSession.segments.map((seg) => (
                  <div
                    key={seg.index}
                    className={`rounded-lg border px-2.5 py-2 text-xs font-mono tabular-nums ${
                      seg.status === 'done'
                        ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                        : seg.status === 'processing'
                          ? 'border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-300'
                          : seg.status === 'failed'
                            ? 'border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 font-semibold">
                      <span>第 {seg.index + 1} 段</span>
                      {seg.status === 'done' && <CheckCircle2 className="w-3.5 h-3.5" />}
                      {seg.status === 'processing' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {seg.status === 'failed' && <AlertTriangle className="w-3.5 h-3.5" />}
                    </div>
                    <div className="mt-0.5 text-[11px] opacity-85">
                      {secondsToHms(seg.startSeconds)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {!isQuotaPaused &&
            !isInterrupted &&
            activeSession.error &&
            !(
              uploadError &&
              uploadError.code === activeSession.error.code &&
              uploadError.timestamp === activeSession.error.timestamp
            ) && (
              <div className="space-y-3">
                <ErrorCard
                  error={activeSession.error}
                  onResetDefaultModel={
                    onResetDefaultModel ? () => onResetDefaultModel('both') : undefined
                  }
                />
                {onReattachAudio &&
                  !isProcessing &&
                  (activeSession.error.code === 'AUDIO_BLOB_MISSING' ||
                    activeSession.error.code === 'AUDIO_DURATION_MISMATCH') && (
                    <div>
                      <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-sky-700 hover:bg-sky-800 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer">
                        <FileAudio className="w-4 h-4" />
                        重新選擇原音檔以接續處理
                        <input
                          type="file"
                          accept=".mp3,.m4a,.wav,.aac,.ogg,.flac,audio/*"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) onReattachAudio(file);
                            e.target.value = '';
                          }}
                          className="sr-only"
                        />
                      </label>
                    </div>
                  )}
              </div>
            )}

          {!isQuotaPaused &&
            !isInterrupted &&
            failedSegments.map((seg) =>
              seg.error ? (
                <ErrorCard
                  key={seg.index}
                  error={seg.error}
                  onRetry={!isProcessing ? onRetryFailedSegments : undefined}
                  onResetDefaultModel={
                    onResetDefaultModel ? () => onResetDefaultModel('transcription') : undefined
                  }
                />
              ) : null,
            )}
        </section>
      )}

      {/* 歷史紀錄清單 */}
      <section aria-label="歷史紀錄清單" className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <History className="w-5 h-5 text-slate-500" />
            <span>歷史紀錄（自動儲存於瀏覽器）</span>
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            共 {history.length} 筆課程
          </span>
        </div>

        {history.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            目前還沒有分析紀錄。上傳錄音或貼上連結，即可開始自動產出逐字稿與學習筆記。
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {history.map((item) => {
              const doneCount = item.segments.filter((s) => s.status === 'done').length;
              const safeUrl =
                item.source?.url && isSafeHttpUrl(item.source.url) ? item.source.url : null;
              return (
                <div
                  key={item.id}
                  className="p-4 sm:px-5 flex flex-wrap items-center justify-between gap-4 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenHistory(item.id)}
                        className="text-left text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 hover:text-sky-700 dark:hover:text-sky-400 transition-colors cursor-pointer truncate max-w-full"
                      >
                        {item.title}
                      </button>
                      {item.interruptedInfo && !item.quotaPause && item.status !== 'completed' && (
                        <span
                          data-testid={`history-interrupted-badge-${item.id}`}
                          className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700 shrink-0"
                        >
                          ⚠ 已中斷，可繼續
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      <span className="font-medium text-slate-600 dark:text-slate-300">
                        {formatLectureSourceLabel(item.source, item.title)}
                      </span>
                      {safeUrl && (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-sky-700 dark:text-sky-400 hover:underline"
                        >
                          原始連結
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>時長 {secondsToHms(item.durationSeconds)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        段落 {doneCount}/{item.segments.length || 1}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{item.stageLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span>{new Date(item.updatedAt).toLocaleString('zh-TW', { hour12: false })}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenHistory(item.id)}
                      className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      開啟筆記
                    </button>
                    <button
                      type="button"
                      aria-label={`刪除「${item.title}」`}
                      onClick={() => onDeleteHistory(item.id)}
                      className="p-2 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
