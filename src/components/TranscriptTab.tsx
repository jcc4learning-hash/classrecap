import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Search, X } from 'lucide-react';
import type { LectureSession, SegmentTask, TranscriptUtterance } from '../types/lecture';
import {
  formatLectureSourceLabel,
  formatTranscriptMarkdown,
  formatTranscriptSrt,
  formatTranscriptTxt,
  groupUtterancesByTopic,
  isSafeHttpUrl,
  secondsToHms,
} from '../utils/lectureLogic';
import { TimestampAction } from './TimestampAction';

interface TranscriptTabProps {
  utterances: TranscriptUtterance[];
  currentTime: number;
  onSeekAndPlay: (seconds: number) => void;
  sessionMeta?: Pick<LectureSession, 'title' | 'durationSeconds' | 'source'>;
  externalVideoId?: string;
  segments?: SegmentTask[];
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function HighlightText({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;
  const regex = new RegExp(`(${escapeRegExp(query.trim())})`, 'gi');
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <mark
            key={idx}
            className="bg-amber-200 dark:bg-amber-700/70 text-slate-950 dark:text-white rounded px-0.5"
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        ),
      )}
    </>
  );
}

function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function TranscriptTab({
  utterances,
  currentTime,
  onSeekAndPlay,
  sessionMeta,
  externalVideoId,
  segments,
}: TranscriptTabProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);

  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const segmentModelMap = useMemo(() => {
    const map = new Map<number, string>();
    if (!segments) return map;
    for (const seg of segments) {
      if (seg.modelUsed) {
        map.set(seg.index, seg.modelUsed);
      }
    }
    return map;
  }, [segments]);

  const filteredUtterances = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return utterances;
    return utterances.filter(
      (u) =>
        u.text.toLowerCase().includes(q) ||
        u.speaker.toLowerCase().includes(q) ||
        u.topic.toLowerCase().includes(q),
    );
  }, [utterances, searchQuery]);

  const topicGroups = useMemo(
    () => groupUtterancesByTopic(filteredUtterances),
    [filteredUtterances],
  );

  // 找出目前播放時間對應的段落（startSeconds <= currentTime 的最後一筆）
  const activeUtteranceId = useMemo(() => {
    if (!utterances.length) return null;
    let activeId: string | null = null;
    for (const u of utterances) {
      if (u.startSeconds <= currentTime + 0.5) {
        activeId = u.id;
      } else {
        break;
      }
    }
    return activeId;
  }, [utterances, currentTime]);

  useEffect(() => {
    if (!autoScroll || !activeUtteranceId || searchQuery.trim()) return;
    const el = itemRefs.current[activeUtteranceId];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeUtteranceId, autoScroll, searchQuery]);

  const handleCopyAll = async () => {
    const groups = groupUtterancesByTopic(utterances);
    const plain = groups
      .map(
        (g) =>
          `## ${g.topic}\n` +
          g.utterances
            .map((u) => `[${secondsToHms(u.startSeconds)}] ${u.speaker}：${u.text}`)
            .join('\n'),
      )
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(plain);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleExportFormat = (fmt: 'txt' | 'md' | 'srt') => {
    const meta = sessionMeta || {
      title: '課堂筆記',
      durationSeconds: utterances[utterances.length - 1]?.startSeconds || 0,
      source: undefined,
    };
    const baseName = (meta.title || 'transcript').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'transcript';
    const payload = { ...meta, transcript: utterances };
    if (fmt === 'txt') {
      downloadTextFile(`${baseName}.txt`, formatTranscriptTxt(payload), 'text/plain');
    } else if (fmt === 'md') {
      downloadTextFile(`${baseName}.md`, formatTranscriptMarkdown(payload), 'text/markdown');
    } else {
      downloadTextFile(`${baseName}.srt`, formatTranscriptSrt(payload), 'application/x-subrip');
    }
  };

  if (!utterances.length) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500 dark:text-slate-400">
        逐字稿尚未產生完成，請稍候片段轉錄結果寫入。
      </div>
    );
  }

  const sourceLabel = sessionMeta
    ? formatLectureSourceLabel(sessionMeta.source, sessionMeta.title)
    : null;
  const safeSourceUrl =
    sessionMeta?.source?.url && isSafeHttpUrl(sessionMeta.source.url)
      ? sessionMeta.source.url
      : null;

  return (
    <div className="space-y-6">
      {sourceLabel && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
          <span>
            <strong className="text-slate-800 dark:text-slate-100">內容來源：</strong>
            {sourceLabel}
          </span>
          {safeSourceUrl && (
            <a
              href={safeSourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-400 hover:underline font-medium break-all"
            >
              前往原始連結
              <ExternalLink className="w-3 h-3 shrink-0" />
            </a>
          )}
        </div>
      )}

      {/* 工具列：搜尋框、自動捲動開關、匯出與一鍵複製 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            aria-label="搜尋逐字稿關鍵字"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜尋逐字稿關鍵字、說話者或段落主題…"
            className="w-full pl-9 pr-8 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="清除搜尋關鍵字"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3 shrink-0">
          {searchQuery.trim() && (
            <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              找到 {filteredUtterances.length} 句相符
            </span>
          )}

          <label className="inline-flex items-center gap-2 text-xs sm:text-sm text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="w-4 h-4 rounded accent-sky-700 dark:accent-sky-400 cursor-pointer"
            />
            跟隨播放自動捲動
          </label>

          <button
            type="button"
            onClick={() => handleExportFormat('txt')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            .txt
          </button>

          <button
            type="button"
            onClick={() => handleExportFormat('md')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Markdown
          </button>

          <button
            type="button"
            onClick={() => handleExportFormat('srt')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            .srt
          </button>

          <button
            type="button"
            onClick={handleCopyAll}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? '已複製逐字稿' : '複製逐字稿'}
          </button>
        </div>
      </div>

      {/* 依段落主題與說話者分行顯示 */}
      {topicGroups.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
          找不到包含「{searchQuery}」的逐字稿內容。
        </div>
      ) : (
        <div className="space-y-8">
          {topicGroups.map((group, gIdx) => {
            const modelsInGroup = Array.from(
              new Set(
                group.utterances
                  .map((u) => segmentModelMap.get(u.segmentIndex))
                  .filter((m): m is string => Boolean(m)),
              ),
            );
            return (
            <section
              key={`${group.topic}-${gIdx}`}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
            >
              <header className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  <HighlightText text={group.topic} query={searchQuery} />
                </h3>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {modelsInGroup.length > 0 && (
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      使用模型：{modelsInGroup.join(' / ')}
                    </span>
                  )}
                  <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {secondsToHms(group.startSeconds)} 起
                  </span>
                </div>
              </header>

              <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {group.utterances.map((utt) => {
                  const isActive = utt.id === activeUtteranceId;
                  const segModel = segmentModelMap.get(utt.segmentIndex);
                  return (
                    <div
                      key={utt.id}
                      ref={(el) => {
                        itemRefs.current[utt.id] = el;
                      }}
                      className={`px-5 py-3.5 transition-colors ${
                        isActive
                          ? 'bg-sky-50/90 dark:bg-sky-950/40 ring-1 ring-inset ring-sky-300 dark:ring-sky-700'
                          : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/30'
                      }`}
                    >
                      <div className="flex items-start gap-3 leading-relaxed">
                        <div className="flex flex-col items-start gap-1 shrink-0">
                          <TimestampAction
                            seconds={utt.startSeconds}
                            externalVideoId={externalVideoId}
                            onSeekAndPlay={onSeekAndPlay}
                            ariaLabel={`從 ${secondsToHms(utt.startSeconds)} 播放 ${utt.speaker} 的發言`}
                            className={`mt-0.5 px-2 py-0.5 rounded font-mono text-xs tabular-nums shrink-0 transition-colors cursor-pointer ${
                              isActive
                                ? 'bg-sky-700 text-white dark:bg-sky-500 dark:text-slate-950 font-semibold'
                                : 'bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60'
                            }`}
                          />
                          {segModel && (
                            <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                              第 {utt.segmentIndex + 1} 段 · {segModel}
                            </span>
                          )}
                        </div>

                        <p className="flex-1 text-slate-800 dark:text-slate-200">
                          <span
                            className={`font-semibold mr-1.5 ${
                              utt.speaker === '老師'
                                ? 'text-sky-800 dark:text-sky-300'
                                : utt.speaker === '未辨識'
                                  ? 'text-slate-500 dark:text-slate-400'
                                  : 'text-emerald-800 dark:text-emerald-300'
                            }`}
                          >
                            <HighlightText text={utt.speaker} query={searchQuery} />：
                          </span>
                          <span>
                            <HighlightText text={utt.text} query={searchQuery} />
                          </span>
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
