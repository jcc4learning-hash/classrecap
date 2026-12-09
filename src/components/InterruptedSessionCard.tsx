import { AlertTriangle, Download, FileAudio, Play, UploadCloud } from 'lucide-react';
import type { LectureSession } from '../types/lecture';

interface InterruptedSessionCardProps {
  session: LectureSession;
  hasLocalAudioBlob: boolean;
  isProcessing?: boolean;
  onContinueProcessing: () => void;
  onContinueAnalysis: () => void;
  onRestartInterruptedUpload: () => void;
  onReattachAudio?: (file: File) => void;
}

function formatAnalysisStageZh(
  stage?: 'summarizing' | 'quizzing' | 'critical',
): string {
  switch (stage) {
    case 'summarizing':
      return '重點整理';
    case 'quizzing':
      return '模擬考題';
    case 'critical':
      return '批判性思考';
    default:
      return '重點整理、考題或批判性思考';
  }
}

export function InterruptedSessionCard({
  session,
  hasLocalAudioBlob,
  isProcessing = false,
  onContinueProcessing,
  onContinueAnalysis,
  onRestartInterruptedUpload,
  onReattachAudio,
}: InterruptedSessionCardProps) {
  const info = session.interruptedInfo;
  if (!info || session.quotaPause) return null;

  const isUpload = info.kind === 'upload';
  const isAnalysis = info.kind === 'analysis';
  const totalCount = info.totalCount || session.segments.length || 1;
  const doneCount = info.doneCount;
  const remainingCount = Math.max(0, totalCount - doneCount);
  const interruptedSegmentNumber = Math.min(totalCount, doneCount + 1);
  const isPodcastUrl = session.source?.type === 'podcast_url' && Boolean(session.source.url);

  const title = isUpload ? '上次上傳被中斷' : '上次處理被中斷';

  let whatHappened = '';
  let suggestedAction = '';

  if (isUpload) {
    whatHappened = '上次在上傳或下載音檔的途中被中斷，暫存的傳輸進度無法接續。';
    if (isPodcastUrl) {
      suggestedAction =
        '這筆紀錄來自網路音檔連結，按「重新下載並繼續」即可重新下載音檔並自動接續分析。';
    } else if (hasLocalAudioBlob) {
      suggestedAction =
        '瀏覽器仍保留您原本的音檔，按「重新上傳並繼續」即可直接從頭上傳並開始分析。';
    } else {
      suggestedAction =
        '找不到瀏覽器暫存的音檔，請重新選擇原本的音檔以繼續上傳與分析。';
    }
  } else if (isAnalysis) {
    const stageZh = formatAnalysisStageZh(info.pausedAnalysisStage);
    whatHappened = `所有 ${totalCount} 段逐字稿都已轉錄完成，但在進行「${stageZh}」階段時被中斷。`;
    suggestedAction =
      '已完成的內容都已保存，不需要重做；按「繼續處理」即可直接補做尚未完成的重點整理、模擬考題或批判性思考。';
  } else {
    whatHappened = `上次處理在第 ${interruptedSegmentNumber} / ${totalCount} 段被中斷（已完成 ${doneCount} 段，尚餘 ${remainingCount} 段）。`;
    suggestedAction =
      '已完成的內容都已保存，不需要重做；按「繼續處理」即可從中斷的地方接著做。';
  }

  return (
    <section
      role="status"
      aria-live="polite"
      data-testid="interrupted-session-card"
      className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/35 p-5 sm:p-6 space-y-4 text-slate-900 dark:text-slate-100"
    >
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-900/60 flex items-center justify-center text-amber-700 dark:text-amber-300 shrink-0">
          <AlertTriangle className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h3 className="text-base sm:text-lg font-bold text-amber-950 dark:text-amber-100">
            {title}
          </h3>
          <p className="text-xs text-amber-900/80 dark:text-amber-200/80">
            系統不會自動開始執行，請確認後點擊下方按鈕繼續。
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-white/85 dark:bg-slate-900/70 p-4 space-y-2 text-xs sm:text-sm leading-relaxed">
        <p>
          <strong className="text-slate-900 dark:text-white">發生了什麼事：</strong>
          {whatHappened}
        </p>
        <p>
          <strong className="text-slate-900 dark:text-white">可能原因：</strong>
          關閉或重新整理了頁面、電腦睡眠、網路中斷。
        </p>
        <p>
          <strong className="text-slate-900 dark:text-white">建議怎麼做：</strong>
          {suggestedAction}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        {isUpload ? (
          isPodcastUrl ? (
            <button
              type="button"
              disabled={isProcessing}
              onClick={onRestartInterruptedUpload}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              重新下載並繼續
            </button>
          ) : hasLocalAudioBlob ? (
            <button
              type="button"
              disabled={isProcessing}
              onClick={onRestartInterruptedUpload}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
            >
              <UploadCloud className="w-4 h-4" />
              重新上傳並繼續
            </button>
          ) : (
            onReattachAudio && (
              <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-sky-700 hover:bg-sky-800 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap">
                <FileAudio className="w-4 h-4" />
                重新選擇原本的音檔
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
            )
          )
        ) : (
          <button
            type="button"
            disabled={isProcessing}
            onClick={isAnalysis ? onContinueAnalysis : onContinueProcessing}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Play className="w-4 h-4" />
            繼續處理
          </button>
        )}
      </div>
    </section>
  );
}
