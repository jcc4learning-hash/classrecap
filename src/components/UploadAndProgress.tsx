import { useRef, useState, type DragEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileAudio,
  History,
  Loader2,
  PlayCircle,
  RotateCcw,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { APP_CONFIG } from '../config/models';
import type { LectureSession, PlainErrorDetail } from '../types/lecture';
import {
  buildHealthWarningMessage,
  formatRemainingTimeZh,
  secondsToHms,
  type ServerHealthStatus,
} from '../utils/lectureLogic';
import { ErrorCard } from './ErrorCard';

interface UploadAndProgressProps {
  activeSession: LectureSession | null;
  history: LectureSession[];
  etaSeconds: number | null;
  postAnalysisNote?: string | null;
  serverHealth?: ServerHealthStatus | null;
  isProcessing: boolean;
  uploadError: PlainErrorDetail | null;
  onSelectFile: (file: File) => void;
  onLoadDemo: () => void;
  onOpenHistory: (id: string) => void;
  onDeleteHistory: (id: string) => void;
  onRetryFailedSegments: () => void;
  onReattachAudio?: (file: File) => void;
}

export function UploadAndProgress({
  activeSession,
  history,
  etaSeconds,
  postAnalysisNote = null,
  serverHealth = null,
  isProcessing,
  uploadError,
  onSelectFile,
  onLoadDemo,
  onOpenHistory,
  onDeleteHistory,
  onRetryFailedSegments,
  onReattachAudio,
}: UploadAndProgressProps) {
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onSelectFile(file);
  };

  const completedSegments =
    activeSession?.segments.filter((s) => s.status === 'done').length ?? 0;
  const totalSegments = activeSession?.segments.length ?? 0;
  const failedSegments =
    activeSession?.segments.filter((s) => s.status === 'failed') ?? [];

  const overallPercent =
    totalSegments > 0
      ? Math.round((completedSegments / totalSegments) * 100)
      : activeSession?.uploadPercent ?? 0;

  const healthWarning = buildHealthWarningMessage(serverHealth);

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-10">
      {/* 上傳與核心流程說明區 */}
      <section className="space-y-6">
        <div className="space-y-2 max-w-3xl">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
            將數小時的課堂錄音，轉化為可檢索、可測驗、可思辨的學習筆記
          </h1>
          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
            支援 1 至 3 小時以上的長錄音。上傳後系統依序完成「分段逐字稿 → 重點整理 → 模擬考題 → 批判性思考」，每段完成即自動存入瀏覽器，重整頁面也不會遺失。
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

        {/* 拖曳上傳區 */}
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
              if (file) onSelectFile(file);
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

          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <FileAudio className="w-4 h-4" />
              選擇音檔開始分析
            </button>

            <button
              type="button"
              disabled={isProcessing}
              onClick={onLoadDemo}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <PlayCircle className="w-4 h-4 text-sky-700 dark:text-sky-400" />
              載入範例課程（無須上傳即可體驗）
            </button>
          </div>

          <p className="mt-5 text-xs text-slate-500 dark:text-slate-400 max-w-2xl mx-auto leading-relaxed">
            分段處理方式說明：大檔案自動以每塊 8 MB 分塊上傳（不受雲端單次傳輸容量限制），並採用「伺服器端串流切段（每 10 分鐘一段、前後重疊 15 秒）＋ Gemini Files API 狀態輪詢（ACTIVE 才轉錄）」，每完成一段即寫入瀏覽器 IndexedDB；若單段過長遭截斷，會自動細分為 5 分鐘重試。
          </p>
        </div>

        {uploadError && (
          <div className="space-y-3">
            <ErrorCard error={uploadError} />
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

      {/* 即時處理進度與分段狀態（正在處理或有部分失敗時顯示） */}
      {activeSession && !activeSession.isDemo && (isProcessing || failedSegments.length > 0 || activeSession.error) && (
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
                檔案：{activeSession.fileName} · 總長 {secondsToHms(activeSession.durationSeconds)}
                {activeSession.status === 'uploading'
                  ? ` · 上傳進度 ${activeSession.uploadPercent}%`
                  : totalSegments > 0
                    ? ` · 第 ${completedSegments} / ${totalSegments} 段`
                    : ''}
              </p>
            </div>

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
          </div>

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

          {/* 片段明細與失敗重試 */}
          {activeSession.segments.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  分段處理狀態（每段完成即寫入 IndexedDB）
                </span>
                {failedSegments.length > 0 && !isProcessing && (
                  <button
                    type="button"
                    onClick={onRetryFailedSegments}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-amber-600 hover:bg-amber-700 text-white transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    只重跑失敗片段（{failedSegments.length} 段）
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

          {activeSession.error &&
            !(
              uploadError &&
              uploadError.code === activeSession.error.code &&
              uploadError.timestamp === activeSession.error.timestamp
            ) && (
              <div className="space-y-3">
                <ErrorCard error={activeSession.error} />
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

          {failedSegments.map((seg) =>
            seg.error ? (
              <ErrorCard
                key={seg.index}
                error={seg.error}
                onRetry={!isProcessing ? onRetryFailedSegments : undefined}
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
            目前還沒有分析紀錄。上傳一堂課堂錄音，或點擊上方「載入範例課程」立即體驗完整功能。
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {history.map((item) => {
              const doneCount = item.segments.filter((s) => s.status === 'done').length;
              return (
                <div
                  key={item.id}
                  className="p-4 sm:px-5 flex flex-wrap items-center justify-between gap-4 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <button
                      type="button"
                      onClick={() => onOpenHistory(item.id)}
                      className="text-left text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 hover:text-sky-700 dark:hover:text-sky-400 transition-colors cursor-pointer truncate block max-w-full"
                    >
                      {item.title}
                    </button>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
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
