import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  HelpCircle,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { APP_CONFIG, DEPRECATED_REMOVED_MODELS, MODEL_PRESETS } from '../config/models';
import type { LectureSession, ModelPurpose, QuotaErrorKind } from '../types/lecture';
import {
  countCompletedSegments,
  evaluateQuotaPauseState,
  formatCountdownZh,
} from '../utils/lectureLogic';

const CUSTOM_TRANSCRIPTION_MODELS_KEY = 'class_recap_custom_models_transcription_v1';
const CUSTOM_ANALYSIS_MODELS_KEY = 'class_recap_custom_models_analysis_v1';

interface QuotaPauseCardProps {
  session: LectureSession;
  isProcessing?: boolean;
  onContinueAfterRecovery: () => void;
  onRetryProbeOnce: () => void;
  onSwitchTranscriptionModel: (modelId: string) => void;
  onSwitchAnalysisModel: (modelId: string) => void;
}

function readCustomModels(storageKey: string): string[] {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is string =>
          typeof item === 'string' &&
          item.trim().length > 0 &&
          !DEPRECATED_REMOVED_MODELS.has(item.trim()),
      )
      .slice(0, 20);
  } catch {
    return [];
  }
}

function saveCustomModels(storageKey: string, models: string[]) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(models));
  } catch {
    // ignore storage errors
  }
}

function buildModelOptions(
  purpose: ModelPurpose,
  customModels: string[],
  currentModel: string,
): Array<{ id: string; label: string; note?: string }> {
  const map = new Map<string, { label: string; note?: string }>();
  for (const preset of MODEL_PRESETS) {
    if (preset.usableFor.includes(purpose)) {
      map.set(preset.id, { label: preset.label, note: preset.note });
    }
  }
  for (const m of customModels) {
    if (!map.has(m) && !DEPRECATED_REMOVED_MODELS.has(m)) {
      map.set(m, { label: `${m}（自訂，未經驗證）` });
    }
  }
  if (currentModel && !map.has(currentModel) && !DEPRECATED_REMOVED_MODELS.has(currentModel)) {
    map.set(currentModel, { label: `${currentModel}（自訂，未經驗證）` });
  }
  return Array.from(map.entries()).map(([id, info]) => ({
    id,
    label: info.label,
    note: info.note,
  }));
}

function formatQuotaKindLabel(kind: QuotaErrorKind): string {
  switch (kind) {
    case 'per_day':
      return '每日免費額度已用完（per_day）';
    case 'spend_cap':
      return '花費上限已達（spend_cap）';
    case 'per_minute':
      return '每分鐘請求或用量限制（per_minute）';
    default:
      return '無法確定的額度類型（unknown_quota）';
  }
}

function buildRawHintText(session: LectureSession): string {
  const err = session.quotaPause?.error;
  if (err?.quota?.rawHint) {
    return err.quota.rawHint;
  }
  const statusText = err?.code || 'HTTP 429';
  const quotaIdText = err?.quota?.quotaId || '無';
  const retryDelayText =
    typeof err?.quota?.retryAfterSeconds === 'number'
      ? `${err.quota.retryAfterSeconds}s`
      : '無';
  const messageText =
    err?.rawMessage || err?.whatHappened || session.quotaPause?.reason || '（無錯誤訊息）';
  return [
    `status: ${statusText}`,
    `quotaId: ${quotaIdText}`,
    `retryDelay: ${retryDelayText}`,
    `message: ${messageText}`,
  ].join('\n');
}

function formatPausedStageLabel(
  pausedStage?: 'transcribing' | 'summarizing' | 'quizzing' | 'critical',
): string {
  switch (pausedStage) {
    case 'summarizing':
      return '重點整理階段';
    case 'quizzing':
      return '模擬考題生成階段';
    case 'critical':
      return '批判性思考分析階段';
    default:
      return '分段逐字稿轉錄階段';
  }
}

export function QuotaPauseCard({
  session,
  isProcessing = false,
  onContinueAfterRecovery,
  onRetryProbeOnce,
  onSwitchTranscriptionModel,
  onSwitchAnalysisModel,
}: QuotaPauseCardProps) {
  const quotaPause = session.quotaPause;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [confirmEarlyResume, setConfirmEarlyResume] = useState(false);
  const [showBillingGuide, setShowBillingGuide] = useState(false);
  const [customTranscriptionModels, setCustomTranscriptionModels] = useState<string[]>(() =>
    typeof window !== 'undefined' ? readCustomModels(CUSTOM_TRANSCRIPTION_MODELS_KEY) : [],
  );
  const [customAnalysisModels, setCustomAnalysisModels] = useState<string[]>(() =>
    typeof window !== 'undefined' ? readCustomModels(CUSTOM_ANALYSIS_MODELS_KEY) : [],
  );
  const [showCustomTranscriptionInput, setShowCustomTranscriptionInput] = useState(false);
  const [showCustomAnalysisInput, setShowCustomAnalysisInput] = useState(false);
  const [customTranscriptionInput, setCustomTranscriptionInput] = useState('');
  const [customAnalysisInput, setCustomAnalysisInput] = useState('');
  const [copiedError, setCopiedError] = useState(false);

  // 每秒檢查目前時間，若頁面開著跨過恢復時間會自動切換顯示「額度應已恢復」，但絕不自動在背景開跑
  useEffect(() => {
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [quotaPause?.since, quotaPause?.resumeAtMs]);

  useEffect(() => {
    setConfirmEarlyResume(false);
  }, [quotaPause?.since, quotaPause?.kind]);

  const pauseState = useMemo(
    () => evaluateQuotaPauseState(quotaPause, nowMs),
    [quotaPause, nowMs],
  );

  const currentTranscriptionModel =
    session.transcriptionModelOverride &&
    !DEPRECATED_REMOVED_MODELS.has(session.transcriptionModelOverride)
      ? session.transcriptionModelOverride
      : APP_CONFIG.TRANSCRIPTION_MODEL;

  const currentAnalysisModel =
    session.analysisModelOverride &&
    !DEPRECATED_REMOVED_MODELS.has(session.analysisModelOverride)
      ? session.analysisModelOverride
      : APP_CONFIG.SUMMARY_MODEL;

  const transcriptionOptions = useMemo(
    () =>
      buildModelOptions(
        'transcription',
        customTranscriptionModels,
        currentTranscriptionModel,
      ),
    [customTranscriptionModels, currentTranscriptionModel],
  );

  const analysisOptions = useMemo(
    () => buildModelOptions('analysis', customAnalysisModels, currentAnalysisModel),
    [customAnalysisModels, currentAnalysisModel],
  );

  if (!quotaPause) return null;

  const totalSegments = session.segments.length;
  const doneSegments = countCompletedSegments(session.segments);
  const remainingSegments = Math.max(0, totalSegments - doneSegments);
  const isSpendCap = quotaPause.kind === 'spend_cap';
  const isUnknownQuota = quotaPause.kind === 'unknown_quota';
  const isPerMinute = quotaPause.kind === 'per_minute';
  const rawHintText = buildRawHintText(session);
  const kindJudgmentLabel = formatQuotaKindLabel(quotaPause.kind);

  const titleText = isSpendCap
    ? '付費方案的花費上限已達，已暫停'
    : isUnknownQuota
      ? '遇到額度限制，已暫停'
      : isPerMinute
        ? '請求太密集，已暫停'
        : '今日免費額度已用完，已暫停';

  const handleContinueClick = () => {
    if (isProcessing) return;
    if (!pauseState.canResumeWithoutWarning) {
      setConfirmEarlyResume(true);
      return;
    }
    setConfirmEarlyResume(false);
    onContinueAfterRecovery();
  };

  const handleAddCustomModel = (purpose: ModelPurpose) => {
    const raw =
      purpose === 'transcription' ? customTranscriptionInput : customAnalysisInput;
    const trimmed = raw.trim();
    if (!trimmed) return;

    if (purpose === 'transcription') {
      const nextList = Array.from(new Set([...customTranscriptionModels, trimmed]));
      setCustomTranscriptionModels(nextList);
      saveCustomModels(CUSTOM_TRANSCRIPTION_MODELS_KEY, nextList);
      onSwitchTranscriptionModel(trimmed);
      setCustomTranscriptionInput('');
      setShowCustomTranscriptionInput(false);
    } else {
      const nextList = Array.from(new Set([...customAnalysisModels, trimmed]));
      setCustomAnalysisModels(nextList);
      saveCustomModels(CUSTOM_ANALYSIS_MODELS_KEY, nextList);
      onSwitchAnalysisModel(trimmed);
      setCustomAnalysisInput('');
      setShowCustomAnalysisInput(false);
    }
  };

  const selectedTranscriptionPreset = transcriptionOptions.find(
    (o) => o.id === currentTranscriptionModel,
  );
  const selectedAnalysisPreset = analysisOptions.find(
    (o) => o.id === currentAnalysisModel,
  );

  const handleCopyError = async () => {
    const err = quotaPause.error;
    const text = [
      `【額度暫停錯誤詳情】`,
      err ? `發生時間：${err.timestamp}` : '',
      err ? `錯誤代碼：${err.code}` : `判斷類型：${quotaPause.kind}`,
      err?.segmentRange ? `影響範圍：${err.segmentRange}` : '',
      err ? `發生了什麼事：${err.whatHappened}` : `原因：${quotaPause.reason}`,
      err ? `可能原因：${err.possibleCause}` : '',
      err ? `建議怎麼做：${err.suggestedAction}` : '',
      `原始錯誤（rawHint）：\n${rawHintText}`,
      err?.rawMessage ? `技術訊息：${err.rawMessage}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await navigator.clipboard.writeText(text);
      setCopiedError(true);
      setTimeout(() => setCopiedError(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const perMinuteWaitText = quotaPause.error?.quota?.retryAfterSeconds
    ? String(quotaPause.error.quota.retryAfterSeconds)
    : '數十';

  return (
    <section
      role="status"
      aria-live="polite"
      data-testid="quota-pause-card"
      className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/35 p-5 sm:p-6 space-y-5 text-slate-900 dark:text-slate-100"
    >
      {/* 標題與暫停狀態摘要 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-900/60 flex items-center justify-center text-amber-700 dark:text-amber-300 shrink-0">
            <PauseCircle className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base sm:text-lg font-bold text-amber-950 dark:text-amber-100">
              {titleText}
            </h3>
            <p className="text-xs text-amber-900/80 dark:text-amber-200/80 leading-relaxed">
              系統根據錯誤內容判斷為{kindJudgmentLabel}；若與你的實際情況不符，請按『複製錯誤詳情』回報。
            </p>
            <p className="text-xs sm:text-sm text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
              暫停於「{formatPausedStageLabel(quotaPause.pausedStage)}」・已完成{' '}
              <strong className="font-mono tabular-nums">
                {doneSegments} / {totalSegments || 1}
              </strong>{' '}
              段，還有{' '}
              <strong className="font-mono tabular-nums">{remainingSegments}</strong>{' '}
              段尚未處理。已完成的逐字稿與筆記內容都已安全保留在瀏覽器，不會遺失。
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleCopyError}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-amber-300 dark:border-amber-700 bg-white/80 dark:bg-slate-900/70 hover:bg-white dark:hover:bg-slate-900 text-amber-900 dark:text-amber-200 transition-colors cursor-pointer shrink-0"
        >
          {copiedError ? (
            <Check className="w-3.5 h-3.5 text-emerald-600" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
          {copiedError ? '已複製詳情' : '複製錯誤詳情'}
        </button>
      </div>

      {/* 依額度類型顯示白話說明 */}
      <div className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-white/85 dark:bg-slate-900/70 p-4 space-y-2.5 text-xs sm:text-sm">
        {isSpendCap ? (
          <div className="flex items-start gap-2.5 text-slate-700 dark:text-slate-200">
            <CreditCard className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">已達你在 Google AI Studio 設定的花費上限，請到 Spend 頁面調整</p>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                調高上限生效後（或若懷疑為系統誤判），可點擊下方「現在重試一次」直接從中斷處測試接續。
              </p>
            </div>
          </div>
        ) : isUnknownQuota ? (
          <div className="flex items-start gap-2.5 text-slate-700 dark:text-slate-200">
            <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">無法確定是哪一種額度，請稍後再試或切換模型</p>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                你可以先點「現在重試一次」測試是否已恢復、切換其他模型，或展開下方「原始錯誤」確認回傳細節。
              </p>
            </div>
          </div>
        ) : isPerMinute ? (
          <div className="flex items-start gap-2.5 text-slate-700 dark:text-slate-200">
            <Clock className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">請求太密集，稍等約 {perMinuteWaitText} 秒會自動重試。</p>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                若稍候仍未通過，可直接點擊「現在重試一次」或切換到其他模型繼續處理。
              </p>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Clock className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1.5">
                <p className="text-xs sm:text-sm text-slate-800 dark:text-slate-100 leading-relaxed">
                  這個模型今天的免費請求次數用完了。每日額度在台灣時間每天 16:00（夏令時間 15:00）重置。你可以切換到其他模型，或到{' '}
                  <a
                    href="https://aistudio.google.com/rate-limit"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-sky-700 dark:text-sky-400 hover:underline"
                  >
                    aistudio.google.com/rate-limit
                  </a>{' '}
                  查看各模型剩餘額度。
                </p>
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  {pauseState.isRecoveryTimeReached ? (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      額度應已恢復，可以點擊「額度恢復後繼續」接續處理
                    </span>
                  ) : pauseState.resumeTimeText ? (
                    <>預計恢復時間：台灣時間 {pauseState.resumeTimeText}（太平洋時間午夜重置）</>
                  ) : (
                    <>預計將於太平洋時間午夜重置每日額度</>
                  )}
                </p>
                {!pauseState.isRecoveryTimeReached && pauseState.resumeTimeText && (
                  <p className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                    距離預計恢復還有：{formatCountdownZh(pauseState.remainingMs)}（系統不會在背景自動開跑，請於恢復後回來點擊繼續）
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 一律顯示可展開的「原始錯誤」區塊 */}
      <details
        data-testid="quota-raw-error-details"
        className="rounded-xl border border-amber-200/90 dark:border-amber-900/60 bg-white/75 dark:bg-slate-900/60 px-4 py-2.5 text-xs group"
      >
        <summary className="flex items-center justify-between gap-2 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer select-none list-none">
          <span>原始錯誤（點擊展開技術資訊：status、quotaId、retryDelay、message）</span>
          <ChevronDown className="w-4 h-4 text-slate-500 transition-transform group-open:rotate-180 shrink-0" />
        </summary>
        <pre
          data-testid="quota-raw-error-content"
          className="mt-2.5 pt-2.5 border-t border-amber-200/70 dark:border-amber-900/50 text-xs font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-all leading-relaxed"
        >
          {rawHintText}
        </pre>
      </details>

      {/* 操作按鈕區 */}
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          disabled={isProcessing}
          onClick={handleContinueClick}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Play className="w-4 h-4" />
          額度恢復後繼續
        </button>

        <button
          type="button"
          disabled={isProcessing}
          onClick={() => {
            setConfirmEarlyResume(false);
            onRetryProbeOnce();
          }}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-slate-800 dark:text-slate-100 transition-colors cursor-pointer whitespace-nowrap"
        >
          <RefreshCw className="w-4 h-4" />
          現在重試一次
        </button>

        <button
          type="button"
          onClick={() => setShowBillingGuide((prev) => !prev)}
          aria-expanded={showBillingGuide}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs sm:text-sm font-medium border border-amber-300 dark:border-amber-700 bg-amber-100/70 dark:bg-amber-900/40 hover:bg-amber-100 dark:hover:bg-amber-900/70 text-amber-950 dark:text-amber-100 transition-colors cursor-pointer whitespace-nowrap"
        >
          <HelpCircle className="w-4 h-4" />
          如何開通付費
        </button>
      </div>

      <p className="text-xs text-slate-600 dark:text-slate-300">
        提示：「現在重試一次」只會先送出 1 筆請求測試額度是否可用；測試成功就會自動接著處理後續未完成的部分。
      </p>

      {/* 尚未到恢復時間就點擊「額度恢復後繼續」的二次確認提示 */}
      {confirmEarlyResume && (
        <div
          role="alert"
          className="rounded-xl border border-amber-400 dark:border-amber-700 bg-white dark:bg-slate-900 p-4 space-y-3 text-xs sm:text-sm"
        >
          <p className="font-semibold text-amber-950 dark:text-amber-200">
            額度可能尚未恢復（預計恢復時間為台灣時間 {pauseState.resumeTimeText}），現在繼續很可能會再次暫停。確定要強制繼續嗎？
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => {
                setConfirmEarlyResume(false);
                onContinueAfterRecovery();
              }}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-amber-600 hover:bg-amber-700 text-white transition-colors cursor-pointer"
            >
              確定強制繼續
            </button>
            <button
              type="button"
              onClick={() => setConfirmEarlyResume(false)}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              再等等
            </button>
          </div>
        </div>
      )}

      {/* 「如何開通付費」就地展開說明 */}
      {showBillingGuide && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 space-y-2.5 text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
          <p className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <CreditCard className="w-4 h-4 text-sky-700 dark:text-sky-400" />
            如何在 Google AI Studio 開通付費方案或調整花費上限
          </p>
          <ol className="list-decimal list-inside space-y-1.5 text-xs sm:text-sm">
            <li>
              前往{' '}
              <a
                href="https://aistudio.google.com/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-sky-700 dark:text-sky-400 hover:underline"
              >
                Google AI Studio
                <ExternalLink className="w-3 h-3" />
              </a>{' '}
              並登入您設定金鑰的 Google 帳號。
            </li>
            <li>
              在左側或選單進入 <strong>API keys</strong> 或 <strong>Projects</strong> 頁面，找到這組金鑰所屬的專案。
            </li>
            <li>
              在專案操作欄點擊 <strong>Set up billing</strong>，依畫面指示連結 Google Cloud 帳單帳戶即可升級為付費方案（大幅提高每日額度）。
            </li>
            <li>
              若您已經是付費方案但遇到「花費上限已達」，請前往左側 <strong>Spend</strong> 頁面檢查當月花費額度上限（Spend Cap），依需要調高或調整後再回來點擊「現在重試一次」。
            </li>
          </ol>
        </div>
      )}

      {/* 換用其他模型：拆為「轉錄模型」與「分析模型」 */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/80 p-4 space-y-4">
        <div className="space-y-1">
          <p className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
            <Sparkles className="w-4 h-4 text-sky-700 dark:text-sky-400" />
            換用其他模型
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            轉錄模型只影響尚未處理的段落；分析模型影響之後的重點、考題與批判性思考
          </p>
        </div>

        {/* 1. 轉錄模型 */}
        <div className="space-y-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor={`transcription-model-switch-${session.id}`}
              className="text-xs font-semibold text-slate-800 dark:text-slate-200"
            >
              轉錄模型（處理尚未完成的逐字稿分段）
            </label>
            <button
              type="button"
              onClick={() => setShowCustomTranscriptionInput((prev) => !prev)}
              className="inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-400 hover:underline cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              新增自訂轉錄模型
            </button>
          </div>

          <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
            <select
              id={`transcription-model-switch-${session.id}`}
              data-testid="transcription-model-select"
              value={currentTranscriptionModel}
              disabled={isProcessing}
              onChange={(e) => onSwitchTranscriptionModel(e.target.value)}
              className="flex-1 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
            >
              {transcriptionOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            <span className="text-xs text-slate-500 dark:text-slate-400 shrink-0">
              目前：<code className="font-mono text-slate-800 dark:text-slate-200">{currentTranscriptionModel}</code>
            </span>
          </div>

          {selectedTranscriptionPreset?.note && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              提醒：{selectedTranscriptionPreset.note}
            </p>
          )}

          {showCustomTranscriptionInput && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                type="text"
                value={customTranscriptionInput}
                onChange={(e) => setCustomTranscriptionInput(e.target.value)}
                placeholder="輸入轉錄模型 ID（自訂，未經驗證）"
                aria-label="自訂轉錄模型名稱"
                className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs sm:text-sm text-slate-900 dark:text-slate-100 font-mono focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
              <button
                type="button"
                onClick={() => handleAddCustomModel('transcription')}
                disabled={!customTranscriptionInput.trim()}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white dark:bg-sky-500 dark:text-slate-950 cursor-pointer"
              >
                加入並套用
              </button>
            </div>
          )}
        </div>

        {/* 2. 分析模型 */}
        <div className="space-y-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor={`analysis-model-switch-${session.id}`}
              className="text-xs font-semibold text-slate-800 dark:text-slate-200"
            >
              分析模型（重點整理、模擬考題、批改與批判性思考）
            </label>
            <button
              type="button"
              onClick={() => setShowCustomAnalysisInput((prev) => !prev)}
              className="inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-400 hover:underline cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              新增自訂分析模型
            </button>
          </div>

          <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
            <select
              id={`analysis-model-switch-${session.id}`}
              data-testid="analysis-model-select"
              value={currentAnalysisModel}
              disabled={isProcessing}
              onChange={(e) => onSwitchAnalysisModel(e.target.value)}
              className="flex-1 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
            >
              {analysisOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            <span className="text-xs text-slate-500 dark:text-slate-400 shrink-0">
              目前：<code className="font-mono text-slate-800 dark:text-slate-200">{currentAnalysisModel}</code>
            </span>
          </div>

          {selectedAnalysisPreset?.note && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              提醒：{selectedAnalysisPreset.note}
            </p>
          )}

          {showCustomAnalysisInput && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                type="text"
                value={customAnalysisInput}
                onChange={(e) => setCustomAnalysisInput(e.target.value)}
                placeholder="輸入分析模型 ID（自訂，未經驗證）"
                aria-label="自訂分析模型名稱"
                className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs sm:text-sm text-slate-900 dark:text-slate-100 font-mono focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
              <button
                type="button"
                onClick={() => handleAddCustomModel('analysis')}
                disabled={!customAnalysisInput.trim()}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white dark:bg-sky-500 dark:text-slate-950 cursor-pointer"
              >
                加入並套用
              </button>
            </div>
          )}
        </div>

        <div className="space-y-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
          <p>自訂模型必須先加進伺服器的 EXTRA_ALLOWED_MODELS 才能使用。</p>
          <p>
            額度通常依模型分開計算，換模型不保證可以繼續；切換後可直接點擊「現在重試一次」測試新模型是否還有額度。
          </p>
        </div>
      </div>
    </section>
  );
}
