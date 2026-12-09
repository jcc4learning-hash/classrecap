import { useState } from 'react';
import { AlertCircle, Check, Copy, RotateCcw } from 'lucide-react';
import type { PlainErrorDetail } from '../types/lecture';

interface ErrorCardProps {
  error: PlainErrorDetail;
  onRetry?: () => void;
  retryLabel?: string;
  onResetDefaultModel?: () => void;
  resetModelLabel?: string;
}

export function ErrorCard({
  error,
  onRetry,
  retryLabel = '重試失敗片段',
  onResetDefaultModel,
  resetModelLabel = '改回預設模型',
}: ErrorCardProps) {
  const [copied, setCopied] = useState(false);
  const showResetDefaultModel =
    Boolean(onResetDefaultModel) &&
    (error.code === 'MODEL_UNSUPPORTED_FEATURE' || error.code === 'MODEL_NOT_ALLOWED');

  const handleCopy = async () => {
    const text = [
      `【錯誤回報詳情】`,
      `發生時間：${error.timestamp}`,
      `錯誤代碼：${error.code}`,
      error.segmentRange ? `片段範圍：${error.segmentRange}` : '',
      `發生了什麼事：${error.whatHappened}`,
      `可能原因：${error.possibleCause}`,
      `建議怎麼做：${error.suggestedAction}`,
      error.rawMessage ? `技術訊息：${error.rawMessage}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  return (
    <div
      role="alert"
      className="rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30 p-5 text-slate-900 dark:text-slate-100"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
          <div className="space-y-2.5 text-sm leading-relaxed">
            <div>
              <span className="font-semibold text-rose-900 dark:text-rose-200">
                發生了什麼事：
              </span>
              <span>{error.whatHappened}</span>
            </div>
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                可能原因：
              </span>
              <span className="text-slate-700 dark:text-slate-300">{error.possibleCause}</span>
            </div>
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                建議怎麼做：
              </span>
              <span className="text-slate-700 dark:text-slate-300">{error.suggestedAction}</span>
            </div>
            <div className="pt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              代碼：{error.code} · {error.timestamp}
              {error.segmentRange ? ` · ${error.segmentRange}` : ''}
            </div>
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3 pl-8">
        {showResetDefaultModel && onResetDefaultModel && (
          <button
            type="button"
            data-testid="reset-default-model-btn"
            onClick={onResetDefaultModel}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-amber-600 hover:bg-amber-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {resetModelLabel}
          </button>
        )}
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-rose-700 hover:bg-rose-800 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {retryLabel}
          </button>
        )}
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? '已複製錯誤詳情' : '複製錯誤詳情'}
        </button>
      </div>
    </div>
  );
}
