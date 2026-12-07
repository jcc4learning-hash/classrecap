import { ExternalLink, Pause, Play, RotateCcw, RotateCw, Upload, Volume2 } from 'lucide-react';
import type { ChangeEvent, RefObject } from 'react';
import type { LectureSource } from '../types/lecture';
import { formatLectureSourceLabel, isSafeHttpUrl, secondsToHms } from '../utils/lectureLogic';

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2] as const;

interface AudioPlayerBarProps {
  audioRef: RefObject<HTMLAudioElement | null>;
  audioUrl: string | null;
  title: string;
  source?: LectureSource;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  playbackRate: number;
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  onRateChange: (rate: number) => void;
  onReattachAudio: (file: File) => void;
}

export function AudioPlayerBar({
  audioUrl,
  title,
  source,
  currentTime,
  duration,
  isPlaying,
  playbackRate,
  onTogglePlay,
  onSeek,
  onRateChange,
  onReattachAudio,
}: AudioPlayerBarProps) {
  const safeDuration = Math.max(duration, 1);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onReattachAudio(file);
    }
  };

  return (
    <section
      aria-label="共用課堂音訊播放器"
      className="no-print sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md"
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <Volume2 className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
            <p className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate">
              {title}
            </p>
            {source?.type === 'podcast_url' && source.url && isSafeHttpUrl(source.url) && (
              <a
                href={source.url}
                target="_blank"
                rel="noopener noreferrer"
                title={formatLectureSourceLabel(source, title)}
                className="hidden sm:inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-400 hover:underline shrink-0 whitespace-nowrap"
              >
                原始連結
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0" role="group" aria-label="播放倍速">
            {PLAYBACK_RATES.map((rate) => (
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
        </div>

        {audioUrl ? (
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
              aria-label="音訊播放進度條"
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
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 py-1 text-xs text-slate-600 dark:text-slate-300">
            <span>此歷史紀錄尚未儲存本機音訊檔案（可瀏覽文字內容，或重新掛載原音檔以啟用點字回聽）。</span>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer font-medium whitespace-nowrap">
              <Upload className="w-3.5 h-3.5" />
              重新掛載本機音檔
              <input
                type="file"
                accept=".mp3,.m4a,.wav,.aac,.ogg,.flac,audio/*"
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>
          </div>
        )}
      </div>
    </section>
  );
}
