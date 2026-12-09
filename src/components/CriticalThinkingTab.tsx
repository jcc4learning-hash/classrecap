import { useState } from 'react';
import {
  Compass,
  GitBranch,
  HelpCircle,
  Loader2,
  MessageSquareWarning,
  RefreshCw,
  Scale,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { CriticalThinkingData, PlainErrorDetail } from '../types/lecture';
import { ErrorCard } from './ErrorCard';
import { TimestampAction } from './TimestampAction';

interface CriticalThinkingTabProps {
  criticalThinking?: CriticalThinkingData;
  isGenerating: boolean;
  error: PlainErrorDetail | null;
  onGenerate: () => void;
  onSeekAndPlay: (seconds: number) => void;
  onAskSocraticFeedback: (questionId: string, userResponse: string) => Promise<void>;
  onResetDefaultModel?: () => void;
  externalVideoId?: string;
}

export function CriticalThinkingTab({
  criticalThinking,
  isGenerating,
  error,
  onGenerate,
  onSeekAndPlay,
  onAskSocraticFeedback,
  onResetDefaultModel,
  externalVideoId,
}: CriticalThinkingTabProps) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loadingQuestionId, setLoadingQuestionId] = useState<string | null>(null);
  const [socraticError, setSocraticError] = useState<PlainErrorDetail | null>(null);

  const handleRequestFeedback = async (qId: string, savedText?: string) => {
    const text = (drafts[qId] ?? savedText ?? '').trim();
    if (!text) return;
    setLoadingQuestionId(qId);
    setSocraticError(null);
    try {
      await onAskSocraticFeedback(qId, text);
    } catch (err) {
      const plain = (err as { plainError?: PlainErrorDetail })?.plainError;
      if (plain) setSocraticError(plain);
    } finally {
      setLoadingQuestionId(null);
    }
  };

  if (error && !criticalThinking) {
    return (
      <ErrorCard
        error={error}
        onRetry={onGenerate}
        retryLabel="重新產生批判性思考"
        onResetDefaultModel={onResetDefaultModel}
      />
    );
  }

  if (isGenerating && !criticalThinking) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-3">
        <Loader2 className="w-7 h-7 animate-spin text-sky-700 dark:text-sky-400 mx-auto" />
        <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
          正在拆解課堂論點的前提假設、反面觀點、證據強度與蘇格拉底式提問…
        </p>
      </div>
    );
  }

  if (!criticalThinking) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          尚未產生本堂課的批判性思考分析。點擊下方按鈕即可深入檢視老師論點的假設與盲點。
        </p>
        <button
          type="button"
          onClick={onGenerate}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-sky-700 hover:bg-sky-800 text-white dark:bg-sky-500 dark:text-slate-950 transition-colors cursor-pointer"
        >
          <Sparkles className="w-4 h-4" />
          產生批判性思考分析
        </button>
      </div>
    );
  }

  const assumptions = Array.isArray(criticalThinking?.assumptions) ? criticalThinking.assumptions : [];
  const counterpoints = Array.isArray(criticalThinking?.counterpoints) ? criticalThinking.counterpoints : [];
  const evidenceChecks = Array.isArray(criticalThinking?.evidenceChecks) ? criticalThinking.evidenceChecks : [];
  const blindSpots = Array.isArray(criticalThinking?.blindSpots) ? criticalThinking.blindSpots : [];
  const crossDomainLinks = Array.isArray(criticalThinking?.crossDomainLinks) ? criticalThinking.crossDomainLinks : [];
  const socraticQuestions = Array.isArray(criticalThinking?.socraticQuestions) ? criticalThinking.socraticQuestions : [];

  return (
    <div className="space-y-8">
      {/* 誠實原則聲明與重新產生按鈕 */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900 p-5">
        <div className="space-y-1 flex-1 min-w-[260px]">
          <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            AI 思辨與誠實檢驗原則
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            {criticalThinking.honestyDisclaimer}
          </p>
        </div>

        <button
          type="button"
          disabled={isGenerating}
          onClick={onGenerate}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
        >
          {isGenerating ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" />
          )}
          重新深度分析
        </button>
      </div>

      {error && (
        <ErrorCard
          error={error}
          onRetry={onGenerate}
          onResetDefaultModel={onResetDefaultModel}
        />
      )}

      {/* 1. 前提假設 */}
      <section className="space-y-4">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
          <HelpCircle className="w-5 h-5 text-sky-700 dark:text-sky-400" />
          這個說法的前提假設是什麼？
        </h2>
        <div className="space-y-4">
          {assumptions.map((item, idx) => (
            <article
              key={idx}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {item.statement}
                </h3>
                <TimestampAction
                  seconds={item.startSeconds}
                  externalVideoId={externalVideoId}
                  onSeekAndPlay={onSeekAndPlay}
                  className="px-2 py-0.5 rounded font-mono text-xs tabular-nums bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 cursor-pointer shrink-0"
                />
              </div>
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                <strong>隱含前提：</strong>
                {item.implicitAssumption}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                錄音原話引述：「{item.quote}」
              </p>
            </article>
          ))}
        </div>
      </section>

      {/* 2. 反面觀點 */}
      <section className="space-y-4">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
          <Scale className="w-5 h-5 text-sky-700 dark:text-sky-400" />
          反面觀點與不同學派看法
        </h2>
        <div className="space-y-4">
          {counterpoints.map((item, idx) => (
            <article
              key={idx}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <span className="text-xs font-medium text-sky-700 dark:text-sky-400">
                    {item.schoolOrAngle}
                  </span>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    針對論點：{item.mainClaim}
                  </h3>
                </div>
                <TimestampAction
                  seconds={item.startSeconds}
                  externalVideoId={externalVideoId}
                  onSeekAndPlay={onSeekAndPlay}
                  className="px-2 py-0.5 rounded font-mono text-xs tabular-nums bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 cursor-pointer shrink-0"
                />
              </div>
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                {item.counterpoint}
              </p>
              {item.uncertaintyNote && (
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  不確定性說明：{item.uncertaintyNote}
                </p>
              )}
              <p className="text-xs text-slate-500 dark:text-slate-400">
                錄音原話引述：「{item.quote}」
              </p>
            </article>
          ))}
        </div>
      </section>

      {/* 3. 證據檢驗 */}
      <section className="space-y-4">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
          <MessageSquareWarning className="w-5 h-5 text-sky-700 dark:text-sky-400" />
          證據檢驗
        </h2>
        <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          {evidenceChecks.map((ev, idx) => (
            <div key={idx} className="p-5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-xs font-semibold ${
                      ev.status === '有實證支持'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : ev.status === '具爭議需查證'
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    [{ev.status}]
                  </span>
                  <h3 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100">
                    {ev.claim}
                  </h3>
                </div>
                <TimestampAction
                  seconds={ev.startSeconds}
                  externalVideoId={externalVideoId}
                  onSeekAndPlay={onSeekAndPlay}
                  className="px-2 py-0.5 rounded font-mono text-xs tabular-nums bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 cursor-pointer shrink-0"
                />
              </div>
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                {ev.note}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                錄音原話引述：「{ev.quote}」
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* 4. 盲點與限制 + 5. 跨領域連結 */}
      <div className="grid md:grid-cols-2 gap-6">
        <section className="space-y-4">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-sky-700 dark:text-sky-400" />
            盲點與限制
          </h2>
          <div className="space-y-3">
            {blindSpots.map((b, idx) => (
              <div
                key={idx}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {b.concept}
                  </h3>
                  <TimestampAction
                    seconds={b.startSeconds}
                    externalVideoId={externalVideoId}
                    onSeekAndPlay={onSeekAndPlay}
                    className="px-2 py-0.5 rounded font-mono text-xs tabular-nums bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 cursor-pointer"
                  />
                </div>
                <p className="text-sm text-slate-700 dark:text-slate-300">{b.limitation}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  不適用情境：{b.inapplicableContext}
                </p>
              </div>
            ))}
          </div>
        </section>

        <section className="space-y-4">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <GitBranch className="w-5 h-5 text-sky-700 dark:text-sky-400" />
            跨領域連結
          </h2>
          <div className="space-y-3">
            {crossDomainLinks.map((c, idx) => (
              <div
                key={idx}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {c.concept} → {c.targetDomain}
                  </h3>
                  <TimestampAction
                    seconds={c.startSeconds}
                    externalVideoId={externalVideoId}
                    onSeekAndPlay={onSeekAndPlay}
                    className="px-2 py-0.5 rounded font-mono text-xs tabular-nums bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 cursor-pointer"
                  />
                </div>
                <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                  {c.realWorldCase}
                </p>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* 6. 蘇格拉底式提問 */}
      <section className="space-y-4">
        <div className="space-y-1">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Compass className="w-5 h-5 text-sky-700 dark:text-sky-400" />
            蘇格拉底式提問（由淺入深）
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            寫下你的思考後點擊「請 AI 回饋」，系統會嚴謹指出你論述中的邏輯漏洞或可補強之處，不會無條件附和。
          </p>
        </div>

        {socraticError && (
          <ErrorCard
            error={socraticError}
            onResetDefaultModel={
              onResetDefaultModel
                ? () => {
                    setSocraticError(null);
                    onResetDefaultModel();
                  }
                : undefined
            }
          />
        )}

        <div className="space-y-5">
          {socraticQuestions.map((sq, idx) => {
            const val = drafts[sq.id] ?? sq.userResponse ?? '';
            const isWorking = loadingQuestionId === sq.id;
            return (
              <article
                key={sq.id}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span>
                    問題 {idx + 1} · {sq.level}
                  </span>
                  <TimestampAction
                    seconds={sq.startSeconds}
                    externalVideoId={externalVideoId}
                    onSeekAndPlay={onSeekAndPlay}
                    className="px-2 py-0.5 rounded font-mono tabular-nums bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 cursor-pointer"
                  />
                </div>

                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-relaxed">
                  {sq.question}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  思考方向提示：{sq.hint}
                </p>

                <textarea
                  rows={3}
                  aria-label={`蘇格拉底問題 ${idx + 1} 思考輸入框`}
                  placeholder="寫下你的觀點、推論與例子…"
                  value={val}
                  onChange={(e) =>
                    setDrafts((prev) => ({ ...prev, [sq.id]: e.target.value }))
                  }
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
                />

                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    disabled={isWorking || !val.trim()}
                    onClick={() => handleRequestFeedback(sq.id, sq.userResponse)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-sky-700 hover:bg-sky-800 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {isWorking && <Loader2 className="w-4 h-4 animate-spin" />}
                    請 AI 回饋
                  </button>
                </div>

                {sq.aiFeedback && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-4 space-y-1.5 text-sm leading-relaxed">
                    <p className="font-semibold text-slate-900 dark:text-slate-100">
                      AI 邏輯檢驗與追問回饋：
                    </p>
                    <p className="text-slate-700 dark:text-slate-300 whitespace-pre-line">
                      {sq.aiFeedback}
                    </p>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
