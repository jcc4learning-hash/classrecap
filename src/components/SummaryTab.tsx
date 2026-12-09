import { useState } from 'react';
import {
  BookOpen,
  Check,
  CheckSquare,
  Copy,
  FileDown,
  Lightbulb,
  Loader2,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type { PlainErrorDetail, SummaryData } from '../types/lecture';
import { secondsToHms } from '../utils/lectureLogic';
import { ErrorCard } from './ErrorCard';
import { TimestampAction } from './TimestampAction';

interface SummaryTabProps {
  title: string;
  summary?: SummaryData;
  isGenerating: boolean;
  error: PlainErrorDetail | null;
  onGenerate: () => void;
  onSeekAndPlay: (seconds: number) => void;
  onExportPdf: () => void;
  onResetDefaultModel?: () => void;
  externalVideoId?: string;
}

export function SummaryTab({
  title,
  summary,
  isGenerating,
  error,
  onGenerate,
  onSeekAndPlay,
  onExportPdf,
  onResetDefaultModel,
  externalVideoId,
}: SummaryTabProps) {
  const [copied, setCopied] = useState(false);

  const outline = Array.isArray(summary?.outline) ? summary.outline : [];
  const keyPoints = Array.isArray(summary?.keyPoints) ? summary.keyPoints : [];
  const glossary = Array.isArray(summary?.glossary) ? summary.glossary : [];
  const teacherReminders = Array.isArray(summary?.teacherReminders) ? summary.teacherReminders : [];
  const actionItems = Array.isArray(summary?.actionItems) ? summary.actionItems : [];

  const handleCopy = async () => {
    if (!summary) return;
    const text = [
      `# ${title} — 課堂重點整理`,
      '',
      `## 一句話總結本堂課`,
      summary.oneSentenceSummary || '',
      '',
      `## 本堂課大綱`,
      ...outline.map(
        (o) => `- [${secondsToHms(o.startSeconds)}] ${o.topic}：${o.summary}`,
      ),
      '',
      `## 核心重點`,
      ...keyPoints.map(
        (k, i) => `${i + 1}. [${secondsToHms(k.startSeconds)}] ${k.point}`,
      ),
      '',
      `## 名詞與概念解釋`,
      ...glossary.map(
        (g) => `- **${g.term}** [${secondsToHms(g.startSeconds)}]：${g.definition}`,
      ),
      '',
      `## 老師強調或提醒事項`,
      ...teacherReminders.map(
        (r) => `- （${r.category}）[${secondsToHms(r.startSeconds)}] ${r.text}`,
      ),
      '',
      `## 待辦與作業事項`,
      ...actionItems.map(
        (a) =>
          `- ${a.task}${a.deadline ? `（期限：${a.deadline}）` : ''} [${secondsToHms(a.startSeconds)}]`,
      ),
    ].join('\n');

    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  if (error && !summary) {
    return (
      <ErrorCard
        error={error}
        onRetry={onGenerate}
        retryLabel="重新產生重點整理"
        onResetDefaultModel={onResetDefaultModel}
      />
    );
  }

  if (isGenerating && !summary) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-3">
        <Loader2 className="w-7 h-7 animate-spin text-sky-700 dark:text-sky-400 mx-auto" />
        <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
          正在依據完整逐字稿整理重點大綱、名詞解釋與老師提醒…
        </p>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          若逐字稿篇幅較長，系統會自動採用分段摘要再合併的兩階段方式確保不遺漏細節。
        </p>
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          尚未產生本堂課的重點整理（僅在需要時才呼叫模型，以節省額度）。
        </p>
        <button
          type="button"
          onClick={onGenerate}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-sky-700 hover:bg-sky-800 text-white dark:bg-sky-500 dark:text-slate-950 transition-colors cursor-pointer"
        >
          <Sparkles className="w-4 h-4" />
          立即產生重點整理
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* 操作工具列 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-500 dark:text-slate-400">
          已快取於本機瀏覽器 · 點擊任一時間戳可直接回聽原話
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? '已複製重點' : '一鍵複製'}
          </button>

          <button
            type="button"
            onClick={onExportPdf}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
          >
            <FileDown className="w-3.5 h-3.5" />
            下載為 PDF
          </button>

          <button
            type="button"
            disabled={isGenerating}
            onClick={onGenerate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            {isGenerating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            重新整理
          </button>
        </div>
      </div>

      {error && (
        <ErrorCard
          error={error}
          onRetry={onGenerate}
          retryLabel="重試產生重點整理"
          onResetDefaultModel={onResetDefaultModel}
        />
      )}

      {/* 一句話總結 */}
      <section className="rounded-2xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/60 dark:bg-sky-950/30 p-6 space-y-2">
        <h2 className="text-sm font-semibold text-sky-900 dark:text-sky-300">
          一句話總結本堂課
        </h2>
        <p className="text-base sm:text-lg font-medium text-slate-900 dark:text-slate-50 leading-relaxed">
          {summary.oneSentenceSummary}
        </p>
      </section>

      {/* 本堂課大綱 */}
      <section className="space-y-4">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
          <BookOpen className="w-5 h-5 text-sky-700 dark:text-sky-400" />
          本堂課大綱
        </h2>
        <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          {outline.map((item, idx) => (
            <div key={idx} className="p-4 sm:p-5 flex items-start gap-3">
              <TimestampAction
                seconds={item.startSeconds}
                externalVideoId={externalVideoId}
                onSeekAndPlay={onSeekAndPlay}
                className="mt-0.5 px-2 py-0.5 rounded font-mono text-xs tabular-nums bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 transition-colors cursor-pointer shrink-0"
              />
              <div className="space-y-1">
                <h3 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100">
                  {idx + 1}. {item.topic}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {item.summary}
                </p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 核心重點 */}
      <section className="space-y-4">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
          <Lightbulb className="w-5 h-5 text-sky-700 dark:text-sky-400" />
          核心重點
        </h2>
        <ul className="space-y-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          {keyPoints.map((kp, idx) => (
            <li key={idx} className="flex items-start gap-3 leading-relaxed">
              <TimestampAction
                seconds={kp.startSeconds}
                externalVideoId={externalVideoId}
                onSeekAndPlay={onSeekAndPlay}
                className="mt-0.5 px-2 py-0.5 rounded font-mono text-xs tabular-nums bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 transition-colors cursor-pointer shrink-0"
              />
              <span className="text-slate-800 dark:text-slate-200">{kp.point}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* 名詞與概念解釋 */}
      {glossary.length > 0 && (
        <section className="space-y-4">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            名詞與概念解釋
          </h2>
          <div className="grid sm:grid-cols-2 gap-4">
            {glossary.map((g, idx) => (
              <div
                key={idx}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {g.term}
                  </h3>
                  <TimestampAction
                    seconds={g.startSeconds}
                    externalVideoId={externalVideoId}
                    onSeekAndPlay={onSeekAndPlay}
                    className="px-2 py-0.5 rounded font-mono text-xs tabular-nums bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 cursor-pointer shrink-0"
                  />
                </div>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {g.definition}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 老師強調與待辦作業雙欄 */}
      <div className="grid md:grid-cols-2 gap-6">
        <section className="rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-5 space-y-3">
          <h2 className="text-base font-bold text-amber-950 dark:text-amber-200">
            老師強調或提醒事項
          </h2>
          {teacherReminders.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              本堂課未偵測到特別標註的考點或提醒。
            </p>
          ) : (
            <ul className="space-y-2.5 text-sm">
              {teacherReminders.map((r, idx) => (
                <li key={idx} className="flex items-start gap-2.5 leading-relaxed">
                  <TimestampAction
                    seconds={r.startSeconds}
                    externalVideoId={externalVideoId}
                    onSeekAndPlay={onSeekAndPlay}
                    className="mt-0.5 px-1.5 py-0.5 rounded font-mono text-xs tabular-nums bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 cursor-pointer shrink-0"
                  />
                  <div>
                    <span className="font-semibold text-amber-900 dark:text-amber-300 mr-1.5">
                      {r.category} ·
                    </span>
                    <span className="text-slate-800 dark:text-slate-200">{r.text}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <CheckSquare className="w-4 h-4 text-sky-700 dark:text-sky-400" />
            待辦與作業事項
          </h2>
          {actionItems.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              本堂課未提到具體作業或待辦事項。
            </p>
          ) : (
            <ul className="space-y-2.5 text-sm">
              {actionItems.map((a, idx) => (
                <li key={idx} className="flex items-start gap-2.5 leading-relaxed">
                  <TimestampAction
                    seconds={a.startSeconds}
                    externalVideoId={externalVideoId}
                    onSeekAndPlay={onSeekAndPlay}
                    className="mt-0.5 px-1.5 py-0.5 rounded font-mono text-xs tabular-nums bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 cursor-pointer shrink-0"
                  />
                  <div>
                    <p className="text-slate-800 dark:text-slate-200">{a.task}</p>
                    {a.deadline && (
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        期限：{a.deadline}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
