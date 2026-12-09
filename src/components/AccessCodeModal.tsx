import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, Loader2, Lock } from 'lucide-react';
import type { PlainErrorDetail } from '../types/lecture';
import { ErrorCard } from './ErrorCard';

interface AccessCodeModalProps {
  locked: boolean;
  error: PlainErrorDetail | null;
  isVerifying: boolean;
  onSubmit: (code: string) => void;
}

export function AccessCodeModal({
  locked,
  error,
  isVerifying,
  onSubmit,
}: AccessCodeModalProps) {
  const [code, setCode] = useState('');
  const [showCode, setShowCode] = useState(false);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim() || isVerifying || locked) return;
    onSubmit(code);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="access-code-dialog-title"
      data-testid="access-code-modal"
      className="no-print fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-7 space-y-5 shadow-2xl">
        <div className="flex items-start gap-3.5">
          <div className="p-2.5 rounded-xl bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300 shrink-0">
            {locked ? <Lock className="w-5 h-5" /> : <KeyRound className="w-5 h-5" />}
          </div>
          <div className="space-y-1">
            <h2
              id="access-code-dialog-title"
              className="text-lg font-bold text-slate-900 dark:text-white"
            >
              請輸入存取密碼
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              此伺服器已啟用存取密碼保護，通過驗證後即可開始上傳錄音或貼上連結分析。密碼僅暫存於目前分頁（關閉分頁即自動清除）。
            </p>
          </div>
        </div>

        {error && <ErrorCard error={error} />}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="app-access-code-input"
              className="block text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200"
            >
              請輸入存取密碼
            </label>
            <div className="relative">
              <input
                id="app-access-code-input"
                data-testid="access-code-input"
                type={showCode ? 'text' : 'password'}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                disabled={isVerifying || locked}
                autoFocus
                autoComplete="current-password"
                placeholder="請輸入存取密碼"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-3.5 pr-11 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600 dark:focus:ring-sky-400 disabled:opacity-60"
              />
              <button
                type="button"
                aria-label={showCode ? '隱藏密碼' : '顯示密碼'}
                onClick={() => setShowCode((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
              >
                {showCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            data-testid="access-code-submit"
            disabled={!code.trim() || isVerifying || locked}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold bg-sky-700 hover:bg-sky-800 disabled:bg-slate-300 dark:disabled:bg-slate-800 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 disabled:text-slate-500 transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            {isVerifying ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                驗證中…
              </>
            ) : locked ? (
              '目前 IP 已暫時鎖定（請稍候再試）'
            ) : (
              '確認進入'
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
