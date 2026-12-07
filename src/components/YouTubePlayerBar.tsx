import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Youtube,
} from 'lucide-react';
import { YouTubeController } from '../utils/playerController';
import { buildYoutubeWatchAtUrl, isSafeHttpUrl, secondsToHms } from '../utils/lectureLogic';
import { loadYoutubeIframeApi, type YTPlayerInstance } from '../utils/youtubeIframeApi';

const DEFAULT_RATES = [0.75, 1, 1.25, 1.5, 2];

interface YouTubePlayerBarProps {
  videoId: string;
  title: string;
  canonicalUrl?: string;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  playbackRate: number;
  embedDisabled?: boolean;
  onControllerReady: (controller: YouTubeController | null) => void;
  onPlayStateChange: (isPlaying: boolean) => void;
  onDurationChange: (durationSeconds: number) => void;
  onRateChangeState: (rate: number) => void;
  onEmbedDisabled: () => void;
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  onRateChange: (rate: number) => void;
}

export function YouTubePlayerBar({
  videoId,
  title,
  canonicalUrl,
  currentTime,
  duration,
  isPlaying,
  playbackRate,
  embedDisabled = false,
  onControllerReady,
  onPlayStateChange,
  onDurationChange,
  onRateChangeState,
  onEmbedDisabled,
  onTogglePlay,
  onSeek,
  onRateChange,
}: YouTubePlayerBarProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const controllerRef = useRef<YouTubeController | null>(null);

  const [isCollapsed, setIsCollapsed] = useState(false);
  const [availableRates, setAvailableRates] = useState<number[]>(DEFAULT_RATES);
  const [initError, setInitError] = useState<string | null>(null);

  const callbacksRef = useRef({
    onControllerReady,
    onPlayStateChange,
    onDurationChange,
    onRateChangeState,
    onEmbedDisabled,
  });
  callbacksRef.current = {
    onControllerReady,
    onPlayStateChange,
    onDurationChange,
    onRateChangeState,
    onEmbedDisabled,
  };

  useEffect(() => {
    if (!videoId || embedDisabled) {
      return;
    }

    let cancelled = false;
    setInitError(null);

    loadYoutubeIframeApi()
      .then((YT) => {
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = '';
        const target = document.createElement('div');
        containerRef.current.appendChild(target);

        let controller: YouTubeController | null = null;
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
              controller = new YouTubeController(ev.target, {
                pollIntervalMs: 500,
                onPlayStateChange: (playing) => callbacksRef.current.onPlayStateChange(playing),
                onDurationChange: (dur) => callbacksRef.current.onDurationChange(dur),
                onAvailableRatesChange: (rates) => {
                  if (rates.length > 0) setAvailableRates(rates);
                },
                onRateChange: (r) => callbacksRef.current.onRateChangeState(r),
              });
              controllerRef.current = controller;
              controller.handleReady();
              callbacksRef.current.onControllerReady(controller);
            },
            onStateChange: (ev) => {
              controller?.handleStateChange(ev.data);
            },
            onPlaybackRateChange: (ev) => {
              controller?.handlePlaybackRateChange(ev.data);
            },
            onError: (ev) => {
              // 101 / 150 = 影片擁有者不允許嵌入；100 = 找不到/私人影片
              if (ev.data === 101 || ev.data === 150) {
                callbacksRef.current.onEmbedDisabled();
              } else {
                setInitError(`YouTube 播放器回報無法內嵌播放（代碼 ${ev.data}），您仍可點擊右側連結到 YouTube 觀看。`);
              }
            },
          },
        });
        playerRef.current = player;
      })
      .catch((err) => {
        if (!cancelled) {
          setInitError((err as Error)?.message || 'YouTube 播放器載入失敗');
        }
      });

    return () => {
      cancelled = true;
      callbacksRef.current.onControllerReady(null);
      controllerRef.current?.destroy();
      controllerRef.current = null;
      try {
        playerRef.current?.destroy();
      } catch {
        // ignore
      }
      playerRef.current = null;
    };
  }, [videoId, embedDisabled]);

  const safeDuration = Math.max(duration, 1);
  const watchAtUrl = buildYoutubeWatchAtUrl(videoId, currentTime);
  const safeCanonical = canonicalUrl && isSafeHttpUrl(canonicalUrl) ? canonicalUrl : watchAtUrl;

  return (
    <section
      aria-label="共用 YouTube 影片播放器"
      className="no-print sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md"
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <Youtube className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
            <p className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate">
              {title}
            </p>
            <a
              href={safeCanonical}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden sm:inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-400 hover:underline shrink-0 whitespace-nowrap"
            >
              在 YouTube 開啟
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!embedDisabled && (
              <div className="flex items-center gap-1" role="group" aria-label="YouTube 播放倍速">
                {availableRates.map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => onRateChange(rate)}
                    className={`px-2 py-1 rounded text-xs font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      playbackRate === rate
                        ? 'bg-sky-700 text-white dark:bg-sky-500 dark:text-slate-950 font-semibold'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {rate}x
                  </button>
                ))}
              </div>
            )}

            {!embedDisabled && (
              <button
                type="button"
                onClick={() => setIsCollapsed((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                {isCollapsed ? (
                  <>
                    <ChevronDown className="w-3.5 h-3.5" />
                    展開影片
                  </>
                ) : (
                  <>
                    <ChevronUp className="w-3.5 h-3.5" />
                    縮小影片
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {embedDisabled ? (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-200">
            <span>
              影片擁有者不允許嵌入，仍可分析但無法在這裡點時間播放（已自動將下方所有時間戳改為另開 YouTube 分頁）。
            </span>
            <a
              href={watchAtUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-medium whitespace-nowrap shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              在 YouTube 開啟並跳到該時間
            </a>
          </div>
        ) : (
          <>
            {initError && (
              <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
                <span>{initError}</span>
                <a
                  href={watchAtUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-medium shrink-0"
                >
                  在 YouTube 開啟
                </a>
              </div>
            )}

            {/* 內嵌影片框架（縮小模式時隱藏畫面但保持 DOM 掛載，確保音訊續播不中斷） */}
            <div
              className={
                isCollapsed
                  ? 'h-0 w-0 overflow-hidden opacity-0 pointer-events-none'
                  : 'w-full max-w-md mx-auto aspect-video rounded-xl overflow-hidden bg-slate-950 border border-slate-200 dark:border-slate-800'
              }
            >
              <div ref={containerRef} className="w-full h-full" />
            </div>

            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onSeek(Math.max(0, currentTime - 10))}
                  aria-label="倒轉 10 秒"
                  title="倒轉 10 秒"
                  className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={onTogglePlay}
                  aria-label={isPlaying ? '暫停播放' : '開始播放'}
                  className="inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-sky-700 hover:bg-sky-800 dark:bg-sky-500 dark:hover:bg-sky-400 text-white dark:text-slate-950 transition-colors cursor-pointer shrink-0"
                >
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                </button>

                <button
                  type="button"
                  onClick={() => onSeek(Math.min(safeDuration, currentTime + 10))}
                  aria-label="快轉 10 秒"
                  title="快轉 10 秒"
                  className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
              </div>

              <span className="text-[11px] sm:text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
                {secondsToHms(currentTime)}
              </span>

              <input
                type="range"
                aria-label="YouTube 影片播放進度條"
                min={0}
                max={safeDuration}
                step={1}
                value={Math.min(currentTime, safeDuration)}
                onChange={(e) => onSeek(Number(e.target.value))}
                className="flex-1 min-w-0 h-1.5 accent-sky-700 dark:accent-sky-400 cursor-pointer"
              />

              <span className="text-[11px] sm:text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                {secondsToHms(safeDuration)}
              </span>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
