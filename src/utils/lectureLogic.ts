import type {
  InterruptedInfo,
  InterruptedKind,
  LectureSession,
  LectureSource,
  PlainErrorDetail,
  PlainErrorQuotaInfo,
  QuotaErrorKind,
  QuotaPauseInfo,
  QuizAttempt,
  QuizQuestion,
  ResolvedEpisode,
  SegmentTask,
  SummaryData,
  TopicGroup,
  TranscriptUtterance,
} from '../types/lecture';
import {
  APP_CONFIG,
  DEPRECATED_REMOVED_MODELS,
  MODEL_PRESETS,
} from '../config/models';

/**
 * 將秒數（數字）格式化為 hh:mm:ss（顯示時使用，內部儲存一律保持秒數）
 */
export function secondsToHms(rawSeconds: number): string {
  if (!Number.isFinite(rawSeconds) || rawSeconds < 0) {
    return '00:00:00';
  }
  const total = Math.floor(rawSeconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return [hours, minutes, seconds]
    .map((v) => String(v).padStart(2, '0'))
    .join(':');
}

/**
 * 計算分塊上傳計畫（每塊預設 8MB，安全避開雲端 32MB 單次請求限制）
 */
export function calculateUploadChunks(
  fileSize: number,
  chunkBytes = 8 * 1024 * 1024,
): Array<{ index: number; start: number; end: number }> {
  if (fileSize <= 0) return [];
  const chunks: Array<{ index: number; start: number; end: number }> = [];
  let index = 0;
  for (let start = 0; start < fileSize; start += chunkBytes) {
    const end = Math.min(fileSize, start + chunkBytes);
    chunks.push({ index, start, end });
    index += 1;
  }
  return chunks;
}

/**
 * 比對重新上傳音檔與原紀錄音檔長度是否差距超過容許秒數（預設 2 秒）
 */
export function isAudioDurationMismatch(
  originalSeconds: number,
  newSeconds: number,
  toleranceSeconds = 2,
): boolean {
  if (
    !Number.isFinite(originalSeconds) ||
    originalSeconds <= 0 ||
    !Number.isFinite(newSeconds) ||
    newSeconds <= 0
  ) {
    return false;
  }
  return Math.abs(newSeconds - originalSeconds) > toleranceSeconds;
}

/**
 * 產生同一個 serverSessionId 與片段範圍的去重工作鍵值
 */
export function buildSegmentJobDedupKey(
  serverSessionId: string,
  fetchStartSeconds: number,
  fetchEndSeconds: number,
): string {
  return `${serverSessionId}:${Math.round(fetchStartSeconds)}:${Math.round(fetchEndSeconds)}`;
}

/**
 * 判斷暫存項目或已完成工作是否超過保留時間
 */
export function isExpiredByAge(
  timestampMs: number,
  nowMs: number,
  ttlMs: number,
): boolean {
  return nowMs - timestampMs > ttlMs;
}

/**
 * 依據總秒數建立分段計畫（預設每 10 分鐘一段，前後重疊 15 秒）
 */
export function buildSegmentPlan(
  totalSeconds: number,
  segmentSeconds = 600,
  overlapSeconds = 15,
): SegmentTask[] {
  const safeTotal = Math.max(1, Math.ceil(totalSeconds));
  const tasks: SegmentTask[] = [];
  let index = 0;

  for (let start = 0; start < safeTotal; start += segmentSeconds) {
    const end = Math.min(safeTotal, start + segmentSeconds);
    const fetchStart = Math.max(0, start - overlapSeconds);
    const fetchEnd = Math.min(safeTotal, end + overlapSeconds);

    tasks.push({
      index,
      startSeconds: start,
      endSeconds: end,
      fetchStartSeconds: fetchStart,
      fetchEndSeconds: fetchEnd,
      status: 'pending',
      utterances: [],
    });
    index += 1;

    if (end >= safeTotal) break;
  }

  return tasks;
}

/**
 * 若單一片段因回傳過長（MAX_TOKENS）或 JSON 損壞失敗，切半成更小的子片段重試
 */
export function splitSegmentIntoSubRanges(
  fetchStartSeconds: number,
  fetchEndSeconds: number,
  overlapSeconds = 10,
): Array<{ fetchStartSeconds: number; fetchEndSeconds: number }> {
  const span = fetchEndSeconds - fetchStartSeconds;
  if (span <= 120) {
    return [{ fetchStartSeconds, fetchEndSeconds }];
  }
  const mid = Math.floor((fetchStartSeconds + fetchEndSeconds) / 2);
  return [
    {
      fetchStartSeconds,
      fetchEndSeconds: Math.min(fetchEndSeconds, mid + overlapSeconds),
    },
    {
      fetchStartSeconds: Math.max(fetchStartSeconds, mid - overlapSeconds),
      fetchEndSeconds,
    },
  ];
}

export interface RawModelUtterance {
  startSeconds: number;
  speaker: string;
  text: string;
  topic: string;
}

/**
 * 將模型回傳的片段內相對秒數轉換為整份錄音的絕對秒數
 */
export function normalizeSegmentUtterances(
  rawItems: RawModelUtterance[],
  segmentFetchStartSeconds: number,
  segmentFetchEndSeconds: number,
  segmentIndex: number,
): TranscriptUtterance[] {
  const maxRel = Math.max(1, segmentFetchEndSeconds - segmentFetchStartSeconds);
  return rawItems
    .filter((item) => item && typeof item.text === 'string' && item.text.trim().length > 0)
    .map((item, idx) => {
      const rel = Number.isFinite(item.startSeconds) ? Math.max(0, item.startSeconds) : 0;
      const clampedRel = Math.min(rel, maxRel);
      const absSeconds = Math.round(segmentFetchStartSeconds + clampedRel);
      return {
        id: `seg-${segmentIndex}-${idx}-${absSeconds}`,
        startSeconds: absSeconds,
        speaker: (item.speaker || '未辨識').trim() || '未辨識',
        text: item.text.trim(),
        topic: (item.topic || '課程內容').trim() || '課程內容',
        segmentIndex,
      };
    });
}

function getBigrams(str: string): Set<string> {
  const cleaned = str.replace(/[\s，。！？、：「」『』（）(),.!?]/g, '');
  const set = new Set<string>();
  for (let i = 0; i < cleaned.length - 1; i++) {
    set.add(cleaned.slice(i, i + 2));
  }
  if (set.size === 0 && cleaned.length > 0) {
    set.add(cleaned);
  }
  return set;
}

export function textSimilarity(a: string, b: string): number {
  const cleanA = a.replace(/[\s，。！？、：「」『』（）(),.!?]/g, '');
  const cleanB = b.replace(/[\s，。！？、：「」『』（）(),.!?]/g, '');
  if (!cleanA || !cleanB) return 0;
  if (cleanA === cleanB) return 1;
  if (cleanA.length >= 6 && cleanB.length >= 6) {
    if (cleanA.includes(cleanB) || cleanB.includes(cleanA)) {
      return 0.85;
    }
  }
  const setA = getBigrams(cleanA);
  const setB = getBigrams(cleanB);
  let intersection = 0;
  for (const bg of setA) {
    if (setB.has(bg)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * 合併各段轉錄結果並去除重疊區間（前後 15 秒）內的重複內容
 */
export function mergeSegmentTranscripts(segments: SegmentTask[]): TranscriptUtterance[] {
  const sortedSegs = [...segments].sort((a, b) => a.index - b.index);
  const combined: TranscriptUtterance[] = [];

  for (const seg of sortedSegs) {
    if (seg.status !== 'done' || !seg.utterances.length) continue;

    for (const utt of seg.utterances) {
      // 若處於前一段的重疊緩衝區，檢查是否與已收錄的近期發言重複
      const isDuplicate = combined.some((existing) => {
        const timeDiff = Math.abs(existing.startSeconds - utt.startSeconds);
        if (timeDiff > 22) return false;
        const sim = textSimilarity(existing.text, utt.text);
        return sim >= 0.6;
      });

      if (!isDuplicate) {
        combined.push(utt);
      }
    }
  }

  return combined.sort((a, b) => a.startSeconds - b.startSeconds);
}

/**
 * 依段落主題將連續逐字稿分組，方便閱讀與自動捲動高亮
 */
export function groupUtterancesByTopic(utterances: TranscriptUtterance[]): TopicGroup[] {
  if (!Array.isArray(utterances)) return [];
  const groups: TopicGroup[] = [];
  for (const u of utterances) {
    const last = groups[groups.length - 1];
    if (last && last.topic === u.topic) {
      last.utterances.push(u);
    } else {
      groups.push({
        topic: u.topic,
        startSeconds: u.startSeconds,
        utterances: [u],
      });
    }
  }
  return groups;
}

/**
 * 計算預估剩餘秒數：取最近最多 3 段加權平均耗時（權重 1, 2, 3）
 * - 若尚無任何完成段落，回傳 null（顯示「估算中…」）。
 * - 若傳入目前正在處理段落的已耗時間（currentSegmentElapsedMs），
 *   當已耗時間超過平均時，該段不再算入整段平均時間（剩餘貢獻為 0）。
 */
export function estimateRemainingSeconds(
  completedDurationsMs: number[],
  remainingCount: number,
  currentSegmentElapsedMs = 0,
): number | null {
  if (remainingCount <= 0) return 0;
  if (!completedDurationsMs.length) return null;

  const recent = completedDurationsMs.slice(-3);
  let weightedSum = 0;
  let totalWeight = 0;

  recent.forEach((durMs, idx) => {
    const weight = idx + 1; // 最近一段權重最高
    weightedSum += durMs * weight;
    totalWeight += weight;
  });

  const avgMs = weightedSum / totalWeight;
  const elapsed = Math.max(0, currentSegmentElapsedMs);
  const currentSegRemainingMs = Math.max(0, avgMs - elapsed);
  const queuedRemainingMs = Math.max(0, remainingCount - 1) * avgMs;
  const totalMs = currentSegRemainingMs + queuedRemainingMs;

  if (totalMs <= 0) return 0;
  return Math.max(1, Math.round(totalMs / 1000));
}

export function formatRemainingTimeZh(
  seconds: number | null,
  hasRemainingWork = true,
): string {
  if (seconds === null) return '估算中…';
  if (seconds <= 0) {
    return hasRemainingWork ? '比預期久，仍在處理中…' : '即將完成';
  }
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins === 0) return `約 ${secs} 秒`;
  return `約 ${mins} 分 ${String(secs).padStart(2, '0')} 秒`;
}

export type PostAnalysisStage = 'summary' | 'quiz' | 'critical';

const POST_ANALYSIS_STAGE_LABELS: Record<PostAnalysisStage, string> = {
  summary: '整理重點',
  quiz: '出題',
  critical: '批判性思考',
};

/**
 * 依尚未執行的後續分析階段與已完成階段的實際耗時，估算仍需秒數（每階段預設 60 秒）
 */
export function estimatePostAnalysisRemainingSeconds(
  pendingStages: PostAnalysisStage[],
  actualDurationsMs: Partial<Record<PostAnalysisStage, number>>,
  defaultPerStageSeconds = 60,
): number {
  if (!pendingStages.length) return 0;
  const observedMs = Object.values(actualDurationsMs).filter(
    (ms): ms is number => typeof ms === 'number' && Number.isFinite(ms) && ms > 0,
  );
  const perStageSeconds =
    observedMs.length > 0
      ? Math.max(
          1,
          Math.round(
            observedMs.reduce((sum, ms) => sum + ms, 0) / observedMs.length / 1000,
          ),
        )
      : defaultPerStageSeconds;
  return pendingStages.length * perStageSeconds;
}

export function formatPostAnalysisEstimateZh(
  pendingStages: PostAnalysisStage[],
  actualDurationsMs: Partial<Record<PostAnalysisStage, number>>,
  defaultPerStageSeconds = 60,
): string | null {
  if (!pendingStages.length) return null;
  const totalSec = estimatePostAnalysisRemainingSeconds(
    pendingStages,
    actualDurationsMs,
    defaultPerStageSeconds,
  );
  const names = pendingStages.map((s) => POST_ANALYSIS_STAGE_LABELS[s]);
  const joinedNames =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join('、')}與${names[names.length - 1]}`;

  let durationText: string;
  if (totalSec < 60) {
    durationText = `約 ${totalSec} 秒`;
  } else if (totalSec % 60 === 0) {
    durationText = `約 ${totalSec / 60} 分鐘`;
  } else {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    durationText = `約 ${mins} 分 ${String(secs).padStart(2, '0')} 秒`;
  }

  return `之後還需要${joinedNames}，預估${durationText}`;
}

export interface ServerHealthStatus {
  ffmpeg: boolean;
  ffprobe: boolean;
  hasApiKey: boolean;
  allowSimulateQuota?: boolean;
  accessRequired?: boolean;
  locked?: boolean;
  retryAfterSeconds?: number;
}

/**
 * 檢查伺服器健康狀態，回傳給首頁的白話警告訊息；全部正常或尚未通過密碼驗證時回傳 null
 */
export function buildHealthWarningMessage(
  health: ServerHealthStatus | null | undefined,
): { missingItems: string[]; message: string } | null {
  if (!health) return null;
  if (health.accessRequired) return null;
  const missingItems: string[] = [];
  if (!health.ffmpeg) missingItems.push('音訊切段工具（ffmpeg）');
  if (!health.ffprobe) missingItems.push('音訊長度解析工具（ffprobe）');
  if (!health.hasApiKey) missingItems.push('Gemini API 金鑰（GEMINI_API_KEY）');

  if (!missingItems.length) return null;

  const missingText = missingItems.join('、');
  const impact =
    !health.ffmpeg || !health.ffprobe
      ? '這將導致系統無法解析音檔長度或切段處理音檔，上傳後會立即失敗。'
      : '這將導致系統無法呼叫 AI 模型轉錄與分析音檔。';
  const guidance = !health.hasApiKey
    ? '請至 AI Studio 左側「Settings > Secrets」設定 GEMINI_API_KEY；若缺少音訊工具，請檢查伺服器 ffmpeg／ffmpeg-static 環境並重新啟動。'
    : '請檢查伺服器系統 ffmpeg／ffprobe 或內建套件安裝狀態後重新啟動伺服器。';

  return {
    missingItems,
    message: `伺服器目前缺少：${missingText}。${impact}${guidance}`,
  };
}

/**
 * 計算模擬考題作答統計與各概念標籤掌握度
 */
export function calculateQuizStats(
  questions: QuizQuestion[],
  attempts: Record<string, QuizAttempt>,
): {
  totalQuestions: number;
  answeredCount: number;
  correctCount: number;
  accuracyPercent: number;
  conceptMastery: Array<{
    conceptTag: string;
    answered: number;
    correct: number;
    totalInQuiz: number;
    accuracyPercent: number;
  }>;
} {
  const totalQuestions = questions.length;
  let answeredCount = 0;
  let correctCount = 0;

  const tagMap = new Map<
    string,
    { answered: number; correct: number; totalInQuiz: number }
  >();

  for (const q of questions) {
    const tag = q.conceptTag || '綜合觀念';
    const entry = tagMap.get(tag) ?? { answered: 0, correct: 0, totalInQuiz: 0 };
    entry.totalInQuiz += 1;

    const attempt = attempts[q.id];
    if (attempt) {
      answeredCount += 1;
      entry.answered += 1;
      if (attempt.isCorrect) {
        correctCount += 1;
        entry.correct += 1;
      }
    }
    tagMap.set(tag, entry);
  }

  const accuracyPercent =
    answeredCount > 0 ? Math.round((correctCount / answeredCount) * 100) : 0;

  const conceptMastery = Array.from(tagMap.entries()).map(([conceptTag, data]) => ({
    conceptTag,
    answered: data.answered,
    correct: data.correct,
    totalInQuiz: data.totalInQuiz,
    accuracyPercent:
      data.answered > 0 ? Math.round((data.correct / data.answered) * 100) : 0,
  }));

  return {
    totalQuestions,
    answeredCount,
    correctCount,
    accuracyPercent,
    conceptMastery,
  };
}

/**
 * 將逐字稿陣列格式化為帶時間與說話者的純文字
 */
export function formatTranscriptForAnalysis(utterances: TranscriptUtterance[]): string {
  return utterances
    .map(
      (u) =>
        `[${Math.floor(u.startSeconds)}s | ${secondsToHms(u.startSeconds)}] (${u.topic}) ${u.speaker}：${u.text}`,
    )
    .join('\n');
}

/**
 * 將重點整理物件格式化為完整文字（大綱、核心重點、名詞解釋、老師提醒）
 */
export function formatSummaryForAnalysis(
  summary: SummaryData | null | undefined,
): string {
  if (!summary) return '';
  const parts: string[] = [];

  if (summary.oneSentenceSummary) {
    parts.push(`一句話總結：${summary.oneSentenceSummary}`);
  }

  if (summary.outline?.length) {
    parts.push(
      '【本堂課大綱】\n' +
        summary.outline
          .map((o) => `- [${secondsToHms(o.startSeconds)}] ${o.topic}：${o.summary}`)
          .join('\n'),
    );
  }

  if (summary.keyPoints?.length) {
    parts.push(
      '【核心重點】\n' +
        summary.keyPoints
          .map((k) => `- [${secondsToHms(k.startSeconds)}] ${k.point}`)
          .join('\n'),
    );
  }

  if (summary.glossary?.length) {
    parts.push(
      '【名詞解釋】\n' +
        summary.glossary
          .map((g) => `- ${g.term} [${secondsToHms(g.startSeconds)}]：${g.definition}`)
          .join('\n'),
    );
  }

  if (summary.teacherReminders?.length) {
    parts.push(
      '【老師強調提醒】\n' +
        summary.teacherReminders
          .map((r) => `- （${r.category}）[${secondsToHms(r.startSeconds)}] ${r.text}`)
          .join('\n'),
    );
  }

  return parts.join('\n\n');
}

/**
 * 建置供「模擬考題」與「批判性思考」使用的課程語境：
 * - 逐字稿格式化後若不超過 maxChars，完整使用不截斷。
 * - 若超過 maxChars，保留完整重點整理（大綱、核心重點、名詞解釋、老師提醒），
 *   並把整堂課依時間均分成多個區段，各區段取開頭一部分依時間組合，區段間標示「（此處省略）」。
 */
export function buildAnalysisContext(
  utterances: TranscriptUtterance[],
  summary: SummaryData | null | undefined,
  maxChars: number,
): string {
  const sorted = [...utterances].sort((a, b) => a.startSeconds - b.startSeconds);
  const fullTranscript = formatTranscriptForAnalysis(sorted);
  const summaryText = formatSummaryForAnalysis(summary);
  const summaryBlock = summaryText ? `【課堂重點整理】\n${summaryText}\n\n` : '';

  if (fullTranscript.length <= maxChars) {
    return `${summaryBlock}【完整課堂逐字稿】\n${fullTranscript}`.trim();
  }

  const separator = '\n（此處省略）\n';
  const header = '【課堂逐字稿（依時間分段抽樣，完整涵蓋前、中、後段）】\n';
  const remainingBudget = Math.max(
    300,
    maxChars - summaryBlock.length - header.length,
  );

  // 依時間均分為多個區段（至少 3 段以涵蓋前、中、後）
  const minSec = sorted[0]?.startSeconds ?? 0;
  const maxSec = sorted[sorted.length - 1]?.startSeconds ?? 0;
  const timeSpan = maxSec - minSec;
  const bucketCount = Math.min(
    10,
    Math.max(3, Math.ceil(fullTranscript.length / 25_000)),
  );

  const buckets: TranscriptUtterance[][] = Array.from({ length: bucketCount }, () => []);

  if (timeSpan > 0) {
    const bucketWidth = timeSpan / bucketCount;
    for (const u of sorted) {
      const rawIdx = Math.floor((u.startSeconds - minSec) / bucketWidth);
      const idx = Math.min(bucketCount - 1, Math.max(0, rawIdx));
      buckets[idx].push(u);
    }
  } else {
    const perSlice = Math.max(1, Math.ceil(sorted.length / bucketCount));
    for (let i = 0; i < sorted.length; i++) {
      const idx = Math.min(bucketCount - 1, Math.floor(i / perSlice));
      buckets[idx].push(sorted[i]);
    }
  }

  const nonEmptyBuckets = buckets.filter((b) => b.length > 0);
  const sepOverhead = Math.max(0, nonEmptyBuckets.length - 1) * separator.length;
  const perBucketMax = Math.max(
    80,
    Math.floor((remainingBudget - sepOverhead) / Math.max(1, nonEmptyBuckets.length)),
  );

  const sampledBlocks: string[] = [];
  let hadOmission = false;

  for (const bucket of nonEmptyBuckets) {
    const lines: string[] = [];
    let len = 0;
    let omittedInBucket = false;

    for (const u of bucket) {
      const line = `[${Math.floor(u.startSeconds)}s | ${secondsToHms(u.startSeconds)}] (${u.topic}) ${u.speaker}：${u.text}`;
      const nextLen = len + (lines.length > 0 ? 1 : 0) + line.length;
      if (nextLen <= perBucketMax) {
        lines.push(line);
        len = nextLen;
      } else if (lines.length === 0) {
        lines.push(line.slice(0, perBucketMax));
        omittedInBucket = true;
        break;
      } else {
        omittedInBucket = true;
        break;
      }
    }

    if (omittedInBucket) {
      hadOmission = true;
    }
    sampledBlocks.push(lines.join('\n'));
  }

  const joinedSamples =
    sampledBlocks.length > 1
      ? sampledBlocks.join(separator)
      : hadOmission
        ? `${sampledBlocks[0] || ''}${separator}`
        : sampledBlocks[0] || '';

  return `${summaryBlock}${header}${joinedSamples}`.trim();
}

export function countCompletedSegments(segments: SegmentTask[]): number {
  return segments.filter((s) => s.status === 'done').length;
}

export interface AnalysisStalenessResult {
  completedSegments: number;
  summaryNeedsRegenerate: boolean;
  quizNeedsAutoRegenerate: boolean;
  quizShowStaleBanner: boolean;
  criticalNeedsRegenerate: boolean;
}

/**
 * 判斷三項分析結果是否已過期：
 * - 若舊版資料沒有 analysisBasis，視為「不確定」，回傳不自動重跑、不標示過期。
 * - 若某項尚未產生，需要自動產生。
 * - 若 analysisBasis 紀錄的完成片段數 < 目前已完成片段數，則視為過期：
 *   - 重點整理、批判性思考：自動重跑。
 *   - 模擬考題：若尚未作答則自動重跑；若已有作答紀錄則保留舊題並顯示過期提示。
 */
export function getAnalysisStaleness(
  session: Pick<
    LectureSession,
    'segments' | 'summary' | 'quiz' | 'criticalThinking' | 'analysisBasis'
  >,
): AnalysisStalenessResult {
  const completedSegments = countCompletedSegments(session.segments);
  const basis = session.analysisBasis;

  const isStale = (basisCount: number | undefined, exists: boolean): boolean => {
    if (!exists) return false;
    if (typeof basisCount !== 'number') return false;
    return basisCount < completedSegments;
  };

  const summaryNeedsRegenerate =
    !session.summary || isStale(basis?.summaryCompletedSegments, true);

  const criticalNeedsRegenerate =
    !session.criticalThinking ||
    isStale(basis?.criticalThinkingCompletedSegments, true);

  const quizExists = Boolean(session.quiz);
  const quizIsStale = isStale(basis?.quizCompletedSegments, quizExists);
  const hasQuizAttempts = Boolean(
    session.quiz && Object.keys(session.quiz.attempts || {}).length > 0,
  );

  const quizNeedsAutoRegenerate =
    !quizExists || (quizIsStale && !hasQuizAttempts);
  const quizShowStaleBanner = quizExists && quizIsStale && hasQuizAttempts;

  return {
    completedSegments,
    summaryNeedsRegenerate,
    quizNeedsAutoRegenerate,
    quizShowStaleBanner,
    criticalNeedsRegenerate,
  };
}

/**
 * 檢驗客觀題（單選、複選、填充）是否答對
 */
export function gradeObjectiveQuestion(
  question: QuizQuestion,
  userAnswer: string | string[],
): boolean {
  if (question.type === 'multiple_choice') {
    const expected = Array.isArray(question.correctAnswer)
      ? [...question.correctAnswer].map((s) => s.trim()).sort()
      : [String(question.correctAnswer).trim()];
    const actual = Array.isArray(userAnswer)
      ? [...userAnswer].map((s) => s.trim()).sort()
      : [String(userAnswer).trim()];
    if (expected.length !== actual.length) return false;
    return expected.every((val, i) => val === actual[i]);
  }

  const expectedStr = Array.isArray(question.correctAnswer)
    ? question.correctAnswer.join(' / ')
    : String(question.correctAnswer);
  const actualStr = Array.isArray(userAnswer)
    ? userAnswer.join(' / ')
    : String(userAnswer);

  return (
    expectedStr.trim().toLowerCase() === actualStr.trim().toLowerCase()
  );
}

export interface QuotaClassification {
  kind: QuotaErrorKind;
  retryAfterSeconds?: number;
  quotaId?: string;
  rawHint: string;
}

export function quotaKindToErrorCode(kind: QuotaErrorKind): string {
  switch (kind) {
    case 'per_minute':
      return 'QUOTA_PER_MINUTE';
    case 'per_day':
      return 'QUOTA_PER_DAY';
    case 'spend_cap':
      return 'QUOTA_SPEND_CAP';
    default:
      return 'QUOTA_UNKNOWN';
  }
}

export function isPausableQuotaCode(code?: string): boolean {
  return (
    code === 'QUOTA_PER_DAY' ||
    code === 'QUOTA_SPEND_CAP' ||
    code === 'QUOTA_UNKNOWN'
  );
}

export function parseRetryDelaySeconds(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.ceil(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const minSecMatch = trimmed.match(/^(?:(\d+)m)?\s*(\d+(?:\.\d+)?)s$/i);
    if (minSecMatch) {
      const mins = minSecMatch[1] ? Number(minSecMatch[1]) : 0;
      const secs = Number(minSecMatch[2]);
      const total = mins * 60 + secs;
      return Number.isFinite(total) && total > 0 ? Math.ceil(total) : undefined;
    }
    const plainNum = Number(trimmed);
    if (Number.isFinite(plainNum) && plainNum > 0) {
      return Math.ceil(plainNum);
    }
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as { seconds?: unknown; nanos?: unknown };
    const secs = Number(obj.seconds ?? 0);
    const nanos = Number(obj.nanos ?? 0);
    if (Number.isFinite(secs) && secs >= 0) {
      const total = secs + (Number.isFinite(nanos) ? nanos / 1e9 : 0);
      return total > 0 ? Math.ceil(total) : undefined;
    }
  }
  return undefined;
}

function tryExtractEmbeddedJson(msg: string): Record<string, unknown> | null {
  const firstBrace = msg.indexOf('{');
  const lastBrace = msg.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;
  try {
    const parsed = JSON.parse(msg.slice(firstBrace, lastBrace + 1));
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed json fragments
  }
  return null;
}

export interface ExtractedQuotaClues {
  statusNumber?: number;
  statusString?: string;
  explicitCode?: string;
  message: string;
  details: unknown[];
  quotaIds: string[];
  quotaMetrics: string[];
  retryAfterSeconds?: number;
  combinedText: string;
  rawStructure: {
    status?: number | string;
    code?: number | string;
    message: string;
    details: unknown[];
    quotaIds: string[];
    retryAfterSeconds?: number;
  };
}

export function extractQuotaClues(err: unknown): ExtractedQuotaClues {
  const obj = (err && typeof err === 'object' ? err : {}) as Record<string, unknown>;
  const nestedError =
    obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : undefined;
  const responseData =
    obj.response && typeof obj.response === 'object'
      ? ((obj.response as Record<string, unknown>).data as Record<string, unknown> | undefined)
      : undefined;
  const responseError =
    responseData?.error && typeof responseData.error === 'object'
      ? (responseData.error as Record<string, unknown>)
      : responseData;

  const baseMessage = String(
    obj.message || nestedError?.message || responseError?.message || (typeof err === 'string' ? err : ''),
  );
  const embedded = baseMessage ? tryExtractEmbeddedJson(baseMessage) : null;
  const embeddedError =
    embedded?.error && typeof embedded.error === 'object'
      ? (embedded.error as Record<string, unknown>)
      : embedded;

  const candidates = [obj, nestedError, responseError, embeddedError].filter(
    (c): c is Record<string, unknown> => Boolean(c),
  );

  let statusNumber: number | undefined;
  let statusString: string | undefined;
  let explicitCode: string | undefined;
  const messages: string[] = [];
  const details: unknown[] = [];

  for (const c of candidates) {
    if (typeof c.status === 'number' && !statusNumber) statusNumber = c.status;
    if (typeof c.code === 'number' && !statusNumber) statusNumber = c.code;
    if (typeof c.status === 'string' && !statusString) statusString = c.status;
    if (typeof c.code === 'string' && !explicitCode) explicitCode = c.code;
    if (typeof c.message === 'string' && c.message.trim()) messages.push(c.message.trim());
    if (Array.isArray(c.details)) details.push(...c.details);
  }

  const quotaIds: string[] = [];
  const quotaMetrics: string[] = [];
  const detailTextParts: string[] = [];
  let retryAfterSeconds: number | undefined;

  for (const c of candidates) {
    if (c.retryAfterSeconds !== undefined && retryAfterSeconds === undefined) {
      retryAfterSeconds = parseRetryDelaySeconds(c.retryAfterSeconds);
    }
    if (c.retryDelay !== undefined && retryAfterSeconds === undefined) {
      retryAfterSeconds = parseRetryDelaySeconds(c.retryDelay);
    }
    if (c.quotaId && typeof c.quotaId === 'string') {
      quotaIds.push(c.quotaId);
    }
    if (c.quotaMetric && typeof c.quotaMetric === 'string') {
      quotaMetrics.push(c.quotaMetric);
      detailTextParts.push(c.quotaMetric);
    }
    if (Array.isArray(c.violations)) {
      for (const v of c.violations) {
        if (v && typeof v === 'object') {
          const vo = v as Record<string, unknown>;
          if (typeof vo.quotaId === 'string') quotaIds.push(vo.quotaId);
          if (typeof vo.quotaMetric === 'string') {
            quotaMetrics.push(vo.quotaMetric);
            detailTextParts.push(vo.quotaMetric);
          }
          if (typeof vo.description === 'string') detailTextParts.push(vo.description);
        }
      }
    }
  }

  for (const d of details) {
    if (!d || typeof d !== 'object') continue;
    const dObj = d as Record<string, unknown>;
    const typeStr = String(dObj['@type'] || dObj.type || '');
    if (typeStr) detailTextParts.push(typeStr);

    if (dObj.retryDelay !== undefined && retryAfterSeconds === undefined) {
      retryAfterSeconds = parseRetryDelaySeconds(dObj.retryDelay);
    }
    if (typeof dObj.reason === 'string') detailTextParts.push(dObj.reason);
    if (typeof dObj.domain === 'string') detailTextParts.push(dObj.domain);
    if (typeof dObj.quotaId === 'string') quotaIds.push(dObj.quotaId);
    if (typeof dObj.quotaMetric === 'string') {
      quotaMetrics.push(dObj.quotaMetric);
      detailTextParts.push(dObj.quotaMetric);
    }

    if (Array.isArray(dObj.violations)) {
      for (const v of dObj.violations) {
        if (!v || typeof v !== 'object') continue;
        const vo = v as Record<string, unknown>;
        if (typeof vo.quotaId === 'string') quotaIds.push(vo.quotaId);
        if (typeof vo.quotaMetric === 'string') {
          quotaMetrics.push(vo.quotaMetric);
          detailTextParts.push(vo.quotaMetric);
        }
        if (typeof vo.description === 'string') detailTextParts.push(vo.description);
        if (typeof vo.subject === 'string') detailTextParts.push(vo.subject);
      }
    }
  }

  const dedupQuotaIds = Array.from(new Set(quotaIds.filter(Boolean)));
  const dedupQuotaMetrics = Array.from(new Set(quotaMetrics.filter(Boolean)));
  const message = messages[0] || baseMessage || '';
  const combinedText = [
    statusString || '',
    explicitCode || '',
    ...messages,
    ...dedupQuotaIds,
    ...detailTextParts,
  ]
    .filter(Boolean)
    .join(' | ');

  return {
    statusNumber,
    statusString,
    explicitCode,
    message,
    details,
    quotaIds: dedupQuotaIds,
    quotaMetrics: dedupQuotaMetrics,
    retryAfterSeconds,
    combinedText,
    rawStructure: {
      status: statusNumber ?? statusString,
      code: explicitCode,
      message,
      details,
      quotaIds: dedupQuotaIds,
      retryAfterSeconds,
    },
  };
}

/**
 * 將 Gemini API 429 / RESOURCE_EXHAUSTED 錯誤物件依嚴格優先序分類：
 * 1a. 結構化資訊（QuotaFailure.violations[].quotaId / quotaMetric 與 error.message 中的 quotaId 字串）
 * 1b. 明確花費上限片語（spend cap / spending cap / spending limit / monthly spend / budget cap / spend_cap / QUOTA_SPEND_CAP），
 *     絕不因單獨出現 billing / cap / budget / plan 誤判為 spend_cap
 * 1c. 文字線索（per day / daily / RPD → per_day；per minute / RPM / TPM 或 retryDelay 1～120 秒 → per_minute）
 * 1d. 都不符合 → unknown_quota
 * 非額度相關錯誤回傳 null。
 */
export function classifyQuotaError(err: unknown): QuotaClassification | null {
  const clues = extractQuotaClues(err);
  const lower = clues.combinedText.toLowerCase();
  const codeUpper = (clues.explicitCode || '').toUpperCase();
  const statusUpper = (clues.statusString || '').toUpperCase();

  const looksLikeQuota =
    clues.statusNumber === 429 ||
    statusUpper === 'RESOURCE_EXHAUSTED' ||
    codeUpper.startsWith('QUOTA_') ||
    codeUpper === 'RATE_LIMIT_429' ||
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('ratelimit') ||
    /spend\s*cap|spending\s*cap|spending\s*limit|monthly\s*spend|budget\s*cap|spend_cap/i.test(
      clues.combinedText,
    );

  if (!looksLikeQuota) {
    return null;
  }

  const quotaId = clues.quotaIds[0];
  const quotaTarget = [quotaId || '', clues.combinedText].join(' | ');
  const structuredTarget = [...clues.quotaIds, ...clues.quotaMetrics, clues.message].join(' | ');

  const rawHint = [
    `status: ${clues.statusNumber ?? clues.statusString ?? '未知'}`,
    `quotaId: ${clues.quotaIds.length ? clues.quotaIds.join(', ') : '無'}`,
    `retryDelay: ${clues.retryAfterSeconds !== undefined ? `${clues.retryAfterSeconds}s` : '無'}`,
    `message: ${clues.message || '（無錯誤訊息）'}`,
  ]
    .join('\n')
    .slice(0, 1500);

  // 1a. 先看結構化資訊：violations[].quotaId / quotaMetric 及 error.message 中的 quotaId 字串
  if (/perday(?:perproject|permodel)?/i.test(structuredTarget)) {
    return {
      kind: 'per_day',
      retryAfterSeconds: clues.retryAfterSeconds,
      quotaId,
      rawHint,
    };
  }

  if (/perminute(?:perproject|permodel)?|tokensperminute/i.test(structuredTarget)) {
    return {
      kind: 'per_minute',
      retryAfterSeconds: clues.retryAfterSeconds,
      quotaId,
      rawHint,
    };
  }

  // 1b. 其次才看明確花費上限片語（只接受完整片語或 QUOTA_SPEND_CAP，不因單獨出現 billing/cap/budget/plan 誤判）
  if (
    codeUpper === 'QUOTA_SPEND_CAP' ||
    /\b(spend cap|spending cap|spending limit|monthly spend|budget cap)\b/i.test(quotaTarget) ||
    /spend_cap/i.test(quotaTarget)
  ) {
    return {
      kind: 'spend_cap',
      retryAfterSeconds: clues.retryAfterSeconds,
      quotaId,
      rawHint,
    };
  }

  // 1c. 其次看文字：per day / daily / RPD → per_day；per minute / RPM / TPM 或 retryDelay 1～120 秒 → per_minute
  if (
    codeUpper === 'QUOTA_PER_DAY' ||
    /\bper\s+day\b|\bdaily\b|\brpd\b/i.test(quotaTarget)
  ) {
    return {
      kind: 'per_day',
      retryAfterSeconds: clues.retryAfterSeconds,
      quotaId,
      rawHint,
    };
  }

  if (
    codeUpper === 'QUOTA_PER_MINUTE' ||
    /\bper\s+minute\b|\brpm\b|\btpm\b/i.test(quotaTarget) ||
    (typeof clues.retryAfterSeconds === 'number' &&
      clues.retryAfterSeconds >= 1 &&
      clues.retryAfterSeconds <= 120)
  ) {
    return {
      kind: 'per_minute',
      retryAfterSeconds: clues.retryAfterSeconds,
      quotaId,
      rawHint,
    };
  }

  // 1d. 都不符合 → unknown_quota
  return {
    kind: 'unknown_quota',
    retryAfterSeconds: clues.retryAfterSeconds,
    quotaId,
    rawHint,
  };
}

function getZonedDateTimeParts(timeZone: string, ms: number): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(new Date(ms));
  const lookup = (type: string): number => {
    const val = parts.find((p) => p.type === type)?.value;
    return Number.parseInt(val || '0', 10);
  };
  return {
    year: lookup('year'),
    month: lookup('month'),
    day: lookup('day'),
    hour: lookup('hour'),
    minute: lookup('minute'),
    second: lookup('second'),
  };
}

function getTimeZoneOffsetMs(timeZone: string, utcMs: number): number {
  const p = getZonedDateTimeParts(timeZone, utcMs);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - utcMs;
}

/**
 * 使用 Intl.DateTimeFormat（timeZone: 'America/Los_Angeles'）精確計算「下一個太平洋時間午夜 00:00:00」的 UTC 毫秒時間戳。
 * 自動處理美國夏令時間（PDT -> 台灣 15:00）與冬令時間（PST -> 台灣 16:00），絕不寫死固定時差。
 */
export function getNextPacificMidnightMs(nowMs = Date.now()): number {
  const laNow = getZonedDateTimeParts('America/Los_Angeles', nowMs);
  // 以 UTC 日曆進位計算洛杉磯的「明天 00:00:00」本地壁鐘時間
  const targetWallClockAsUtc = Date.UTC(laNow.year, laNow.month - 1, laNow.day + 1, 0, 0, 0);

  // 迭代反推該本地壁鐘時間在 America/Los_Angeles 對應的真實 UTC 時間戳
  let guessUtc = targetWallClockAsUtc + 8 * 3600 * 1000;
  for (let i = 0; i < 3; i++) {
    const offset = getTimeZoneOffsetMs('America/Los_Angeles', guessUtc);
    guessUtc = targetWallClockAsUtc - offset;
  }
  return guessUtc;
}

export function formatTaiwanDateTimeZh(ms: number): string {
  const p = getZonedDateTimeParts('Asia/Taipei', ms);
  return `${p.year}/${String(p.month).padStart(2, '0')}/${String(p.day).padStart(2, '0')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function formatCountdownZh(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) {
    return `${hours} 小時 ${String(minutes).padStart(2, '0')} 分 ${String(seconds).padStart(2, '0')} 秒`;
  }
  if (minutes > 0) {
    return `${minutes} 分 ${String(seconds).padStart(2, '0')} 秒`;
  }
  return `${seconds} 秒`;
}

export function buildQuotaPauseInfo(
  plainError: PlainErrorDetail,
  pausedStage: QuotaPauseInfo['pausedStage'] = 'transcribing',
  nowMs = Date.now(),
): QuotaPauseInfo {
  const kind: QuotaErrorKind =
    plainError.quota?.kind ||
    (plainError.code === 'QUOTA_SPEND_CAP'
      ? 'spend_cap'
      : plainError.code === 'QUOTA_UNKNOWN'
        ? 'unknown_quota'
        : plainError.code === 'QUOTA_PER_MINUTE'
          ? 'per_minute'
          : 'per_day');
  const resumeAtMs =
    kind === 'per_day'
      ? plainError.quota?.resumeAtMs ?? getNextPacificMidnightMs(nowMs)
      : undefined;

  const reason =
    kind === 'spend_cap'
      ? '已達花費上限，已暫停處理'
      : kind === 'unknown_quota'
        ? '無法確定額度限制類型，已暫停處理'
        : kind === 'per_minute'
          ? '請求太密集，已暫停處理'
          : '今日免費額度已用完，已暫停處理';

  return {
    kind,
    since: nowMs,
    resumeAtMs,
    reason,
    pausedStage,
    error: plainError,
  };
}

export function applyQuotaPauseToSegments(
  segments: SegmentTask[],
  failedSegmentIndex: number,
): SegmentTask[] {
  return segments.map((s) => {
    if (s.status === 'done') return s;
    if (s.index >= failedSegmentIndex || s.status === 'processing') {
      return {
        ...s,
        status: 'pending',
        error: undefined,
      };
    }
    return s;
  });
}

export function evaluateQuotaPauseState(
  quotaPause: QuotaPauseInfo | undefined,
  nowMs = Date.now(),
): {
  isPaused: boolean;
  canResumeWithoutWarning: boolean;
  isRecoveryTimeReached: boolean;
  remainingMs: number;
  resumeTimeText: string | null;
} {
  if (!quotaPause) {
    return {
      isPaused: false,
      canResumeWithoutWarning: true,
      isRecoveryTimeReached: false,
      remainingMs: 0,
      resumeTimeText: null,
    };
  }
  if (typeof quotaPause.resumeAtMs !== 'number') {
    return {
      isPaused: true,
      canResumeWithoutWarning: true,
      isRecoveryTimeReached: false,
      remainingMs: 0,
      resumeTimeText: null,
    };
  }
  const remainingMs = Math.max(0, quotaPause.resumeAtMs - nowMs);
  const isRecoveryTimeReached = nowMs >= quotaPause.resumeAtMs;
  return {
    isPaused: true,
    canResumeWithoutWarning: isRecoveryTimeReached,
    isRecoveryTimeReached,
    remainingMs,
    resumeTimeText: formatTaiwanDateTimeZh(quotaPause.resumeAtMs),
  };
}

export function shouldWarnBeforeQuotaResume(
  session:
    | Pick<LectureSession, 'quotaPause' | 'lastPerDayQuotaPause'>
    | null
    | undefined,
  nowMs = Date.now(),
): { shouldWarn: boolean; resumeAtMs?: number; message?: string } {
  if (!session) return { shouldWarn: false };

  const activePause =
    session.quotaPause?.kind === 'per_day' ? session.quotaPause : undefined;
  const candidate = activePause || session.lastPerDayQuotaPause;

  if (!candidate) return { shouldWarn: false };
  const within24h = nowMs - candidate.since < 24 * 60 * 60 * 1000;
  const resumeAtMs = candidate.resumeAtMs;
  if (within24h && typeof resumeAtMs === 'number' && nowMs < resumeAtMs) {
    return {
      shouldWarn: true,
      resumeAtMs,
      message: '今天的額度可能已用完，現在開始很可能會立刻暫停',
    };
  }
  return { shouldWarn: false };
}

export interface ExecuteSegmentQueueCallbacks {
  onSegmentProcessing?: (segmentIndex: number, segments: SegmentTask[]) => Promise<void> | void;
  transcribeSegment: (seg: SegmentTask) => Promise<{
    utterances: TranscriptUtterance[];
    durationMs: number;
    modelUsed?: string;
  }>;
  onSegmentDone?: (
    segmentIndex: number,
    segments: SegmentTask[],
    transcript: TranscriptUtterance[],
  ) => Promise<void> | void;
  onSegmentFailed?: (
    segmentIndex: number,
    segments: SegmentTask[],
    error: PlainErrorDetail,
  ) => Promise<void> | void;
}

export interface ExecuteSegmentQueueResult {
  segments: SegmentTask[];
  transcript: TranscriptUtterance[];
  pausedQuota?: {
    kind: QuotaErrorKind;
    error: PlainErrorDetail;
    failedSegmentIndex: number;
  };
}

/**
 * 純粹且可單元測試的分段轉錄佇列執行器：
 * 遇到 QUOTA_PER_DAY 或 QUOTA_SPEND_CAP 時立刻停止後續片段，將本段與後續尚未處理片段標為 pending，完整保留已完成片段與逐字稿。
 */
export async function executeSegmentQueue(
  initialSegments: SegmentTask[],
  targetIndices: number[],
  callbacks: ExecuteSegmentQueueCallbacks,
  toPlainError: (err: unknown, segmentIndex: number) => PlainErrorDetail = (err, idx) =>
    mapErrorToPlainChinese({
      message: (err as Error)?.message,
      stage: '轉錄',
      segmentRange: `第 ${idx + 1} 段`,
    }),
): Promise<ExecuteSegmentQueueResult> {
  let workingSegments = initialSegments.map((s) => ({ ...s }));

  for (const idx of targetIndices) {
    const seg = workingSegments.find((s) => s.index === idx);
    if (!seg) continue;

    workingSegments = workingSegments.map((s) =>
      s.index === idx ? { ...s, status: 'processing', error: undefined } : s,
    );
    await callbacks.onSegmentProcessing?.(idx, workingSegments);

    try {
      const res = await callbacks.transcribeSegment(seg);
      workingSegments = workingSegments.map((s) =>
        s.index === idx
          ? {
              ...s,
              status: 'done',
              durationMs: res.durationMs,
              modelUsed: res.modelUsed ?? s.modelUsed,
              utterances: res.utterances,
              error: undefined,
            }
          : s,
      );
      const merged = mergeSegmentTranscripts(workingSegments);
      await callbacks.onSegmentDone?.(idx, workingSegments, merged);
    } catch (err) {
      const plain = toPlainError(err, idx);
      if (isPausableQuotaCode(plain.code)) {
        workingSegments = applyQuotaPauseToSegments(workingSegments, idx);
        return {
          segments: workingSegments,
          transcript: mergeSegmentTranscripts(workingSegments),
          pausedQuota: {
            kind: plain.quota?.kind || (plain.code === 'QUOTA_SPEND_CAP' ? 'spend_cap' : 'per_day'),
            error: plain,
            failedSegmentIndex: idx,
          },
        };
      }

      workingSegments = workingSegments.map((s) =>
        s.index === idx ? { ...s, status: 'failed', error: plain } : s,
      );
      await callbacks.onSegmentFailed?.(idx, workingSegments, plain);
    }
  }

  return {
    segments: workingSegments,
    transcript: mergeSegmentTranscripts(workingSegments),
  };
}

/**
 * 將系統與 API 錯誤轉為一般人看得懂的三段式繁體中文白話說明
 */
export function mapErrorToPlainChinese(input: {
  code?: string;
  status?: number;
  message?: string;
  details?: unknown;
  quotaClassification?: QuotaClassification | null;
  stage?: string;
  segmentRange?: string;
  fileNameHint?: string;
  nowMs?: number;
  remainingAttempts?: number;
  retryAfterSeconds?: number;
}): PlainErrorDetail {
  const nowMs = input.nowMs ?? Date.now();
  const code = (input.code || (input.status ? `HTTP_${input.status}` : 'UNKNOWN_ERROR')).toUpperCase();
  const msg = input.message || '';
  const lower = msg.toLowerCase();
  const stageText = input.stage || '處理課堂錄音';
  const rangePrefix = input.segmentRange ? `${input.segmentRange} ` : '';
  const timestamp = new Date(nowMs).toLocaleString('zh-TW', { hour12: false });

  if (code === 'SESSION_EXPIRED') {
    return {
      whatHappened: `${rangePrefix}${stageText}時，伺服器暫存音檔或工作紀錄已過期`,
      possibleCause: '伺服器在重新啟動或暫存超過保留時間後，已清除記憶體中的音檔與工作紀錄。',
      suggestedAction: '系統會自動嘗試從瀏覽器暫存重新上傳原音檔並接續處理；若仍無法繼續，請重新掛載或選擇原先同一個音檔。',
      code: 'SESSION_EXPIRED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'INVALID_URL') {
    return {
      whatHappened: '輸入的網址格式不正確或通訊協定不支援',
      possibleCause: '網址可能少貼了開頭的 https://、包含多餘空白，或使用了非公開網頁的協定（例如 file://）。',
      suggestedAction: '請確認貼上的是完整的 http:// 或 https:// 公開網址後，再按一次「解析連結」。',
      code: 'INVALID_URL',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'BLOCKED_PRIVATE_IP') {
    return {
      whatHappened: '基於連線安全保護，系統已擋下這個位址',
      possibleCause: '這個網址（或重新導向後的目的地）指向本機、內部網路或保留位址，不允許伺服器代為存取。',
      suggestedAction: '請改貼公開網際網路上的 Podcast RSS、Apple Podcasts 連結或公開音檔網址。',
      code: 'BLOCKED_PRIVATE_IP',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'AUTH_REQUIRED') {
    return {
      whatHappened: '這個連結需要登入或沒有公開存取權限',
      possibleCause: '遠端伺服器回傳 HTTP 401／403，代表內容可能屬於付費訂閱、私有分享連結或設有防爬蟲保護。',
      suggestedAction: '請改用公開可讀取的 RSS 連結或直接音檔網址；若是您有權限取得音檔的課程，請先下載到電腦後改用「上傳檔案」。',
      code: 'AUTH_REQUIRED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'REMOTE_FILE_TOO_LARGE') {
    return {
      whatHappened: '遠端音檔大小超過單檔上限（1 GB）',
      possibleCause: '這個音檔體積過大，超過伺服器目前設定的 1 GB 安全下載上限。',
      suggestedAction: '建議先將音檔下載至本機並壓縮轉存為標準 mp3 格式，再改用「上傳檔案」處理。',
      code: 'REMOTE_FILE_TOO_LARGE',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'DOWNLOAD_STALLED' || code === 'DOWNLOAD_INTERRUPTED') {
    return {
      whatHappened: '遠端音檔下載中斷，未能完整取得檔案',
      possibleCause:
        code === 'DOWNLOAD_STALLED'
          ? '遠端伺服器超過 60 秒沒有傳送任何新資料，或總下載時間超過 20 分鐘上限。'
          : '來源網站連線不穩、中途斷線，或遠端伺服器提早關閉傳輸連線。',
      suggestedAction: '請稍候再重新按一次「開始分析」；若來源持續不穩，也可先用瀏覽器下載至電腦再改用「上傳檔案」。',
      code,
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'RSS_PARSE_ERROR') {
    return {
      whatHappened: '無法看懂這個網址回傳的 RSS 格式內容',
      possibleCause: '這個網址回傳的可能是普通網頁（HTML）、需要登入的頁面，或格式不完整的 XML 文件。',
      suggestedAction: '請確認複製的是 Podcast 的專屬 RSS Feed 網址（而非一般介紹網頁），或直接貼上 .mp3／.m4a 音檔網址。',
      code: 'RSS_PARSE_ERROR',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'NO_AUDIO_ENCLOSURE') {
    return {
      whatHappened: '這個 RSS 清單裡找不到可下載的音訊附件',
      possibleCause: '這個 RSS 來源可能是純文字部落格訂閱，或單集項目中缺少音檔附件標籤（<enclosure>）。',
      suggestedAction: '請確認貼上的是 Podcast 音訊專用的 RSS 連結，或改用單集的直接音檔網址。',
      code: 'NO_AUDIO_ENCLOSURE',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'NOT_AUDIO_FILE') {
    return {
      whatHappened: '下載的內容不是有效的音訊或影片檔案',
      possibleCause: '該網址可能實際導向網頁、文字檔或受 DRM 保護／已損壞的檔案，無法通過音訊串流驗證。',
      suggestedAction: '請確認網址是否指向真實的音訊檔案（如 .mp3、.m4a），或改用其他公開單集來源。',
      code: 'NOT_AUDIO_FILE',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'UNREACHABLE_URL') {
    return {
      whatHappened: '無法連線到這個網址或找不到對應的資源',
      possibleCause: '網址拼寫有誤、該網站目前暫時離線、DNS 無法解析，或檔案已被原網站移除。',
      suggestedAction: '請先在瀏覽器分頁確認該網址可正常開啟與播放，檢查無誤後再試一次。',
      code: 'UNREACHABLE_URL',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'UNSUPPORTED_SOURCE_PLATFORM') {
    return {
      whatHappened: msg || '這個網站或平台目前不支援直接解析',
      possibleCause: '該平台採用版權保護、登入牆或尚未開放於此版本支援。',
      suggestedAction: '若有公開的 Podcast RSS 連結或直接音檔網址，請改貼那些連結；或下載音檔後使用「上傳檔案」。',
      code: 'UNSUPPORTED_SOURCE_PLATFORM',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'YOUTUBE_UNAVAILABLE') {
    return {
      whatHappened: 'Gemini 無法讀取這支影片，目前只支援公開影片',
      possibleCause:
        '這支 YouTube 影片可能為私人、不公開、已刪除、設有年齡限制，或是尚未結束的直播／首播。',
      suggestedAction:
        '建議改用其他公開影片來源，或自行取得有權使用的音檔後改用「上傳檔案」。',
      code: 'YOUTUBE_UNAVAILABLE',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'YOUTUBE_RESTRICTED') {
    return {
      whatHappened: '這支 YouTube 影片因地區或版權限制無法讀取',
      possibleCause:
        '影片擁有者設定了國家／地區播放封鎖、版權方限制，或禁止雲端服務直接分析這支影片。',
      suggestedAction:
        '請改用未受地區與版權限制的公開連結，或改以「上傳檔案」處理已取得授權的音檔。',
      code: 'YOUTUBE_RESTRICTED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'YOUTUBE_PLAYLIST_NOT_SUPPORTED') {
    return {
      whatHappened: '請貼單一影片連結',
      possibleCause: '您貼上的可能是 YouTube 播放清單或頻道首頁網址，系統一次只能分析單一支影片。',
      suggestedAction: '請點進要分析的單支影片後，複製網址列上的單一影片連結再貼上。',
      code: 'YOUTUBE_PLAYLIST_NOT_SUPPORTED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (input.status === 413 || lower.includes('413') || lower.includes('payload too large')) {
    return {
      whatHappened: `${rangePrefix}${stageText}時，單次傳送的檔案大小超過雲端閘道器限制（HTTP 413）`,
      possibleCause: '單檔體積過大，若一次整檔傳送會觸發雲端伺服器 32 MB 單次請求上限。',
      suggestedAction: '系統已升級為 8 MB 自動分塊上傳；請重新整理頁面並再次選擇音檔上傳即可。',
      code: 'PAYLOAD_TOO_LARGE_413',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (code === 'ACCESS_LOCKED') {
    const mins = input.retryAfterSeconds
      ? Math.max(1, Math.ceil(input.retryAfterSeconds / 60))
      : 15;
    return {
      whatHappened: `存取密碼連續輸入錯誤次數過多，目前 IP 已被暫時鎖定（約需等待 ${mins} 分鐘）`,
      possibleCause: '同一個網路位址連續輸錯存取密碼達 10 次，系統自動啟動 15 分鐘保護鎖定以防止暴力猜測。',
      suggestedAction: `請等待約 ${mins} 分鐘鎖定解除後再重新輸入正確的存取密碼；若您忘記密碼，請向伺服器管理者確認 APP_ACCESS_CODE 設定。`,
      code: 'ACCESS_LOCKED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg || `retryAfterSeconds=${input.retryAfterSeconds ?? 900}`,
    };
  }

  if (code === 'ACCESS_CODE_INVALID') {
    const remainHint =
      typeof input.remainingAttempts === 'number'
        ? `（還可再試 ${input.remainingAttempts} 次，若連續錯誤 10 次將鎖定 15 分鐘）`
        : '';
    return {
      whatHappened: `存取密碼不正確，無法通過伺服器驗證${remainHint}`,
      possibleCause: '輸入的密碼與伺服器設定的存取密碼不一致，或不小心多複製了空白字元／大小寫打錯。',
      suggestedAction: '請確認大小寫後重新輸入存取密碼；若不確定密碼，請詢問提供此服務的管理者。',
      code: 'ACCESS_CODE_INVALID',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg || 'ACCESS_CODE_INVALID',
    };
  }

  if (code === 'ACCESS_CODE_REQUIRED') {
    return {
      whatHappened: '此伺服器需要輸入存取密碼才能使用',
      possibleCause: '管理者已在伺服器設定存取保護密碼（APP_ACCESS_CODE），尚未驗證前所有分析功能都會暫時擋下。',
      suggestedAction: '請在「請輸入存取密碼」視窗輸入正確密碼後送出，密碼僅會保存在目前瀏覽器分頁中。',
      code: 'ACCESS_CODE_REQUIRED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg || 'ACCESS_CODE_REQUIRED',
    };
  }

  if (
    code === 'QUOTA_PER_MINUTE' ||
    code === 'QUOTA_PER_DAY' ||
    code === 'QUOTA_SPEND_CAP' ||
    code === 'QUOTA_UNKNOWN' ||
    input.status === 429 ||
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota')
  ) {
    const classified =
      input.quotaClassification ||
      classifyQuotaError({
        status: input.status,
        code: input.code,
        message: msg,
        details: input.details,
      }) || {
        kind: 'unknown_quota' as QuotaErrorKind,
        rawHint: msg,
      };

    const quotaCode = quotaKindToErrorCode(classified.kind);
    const preservedRaw = msg || classified.rawHint;

    if (classified.kind === 'per_minute') {
      const nText = classified.retryAfterSeconds
        ? String(classified.retryAfterSeconds)
        : '數十';
      return {
        whatHappened: `${rangePrefix}${stageText}時：請求太密集，稍等約 ${nText} 秒會自動重試。`,
        possibleCause: '同一分鐘內送出了過多請求或 token 量（RPM／TPM）超過限制。',
        suggestedAction: `請求太密集，稍等約 ${nText} 秒會自動重試；若數次重試後仍失敗，請稍等 1 分鐘再點重試。`,
        code: 'QUOTA_PER_MINUTE',
        timestamp,
        segmentRange: input.segmentRange,
        rawMessage: preservedRaw,
        quota: {
          kind: 'per_minute',
          retryAfterSeconds: classified.retryAfterSeconds,
          quotaId: classified.quotaId,
          rawHint: classified.rawHint,
        },
      };
    }

    if (classified.kind === 'per_day') {
      const resumeAtMs = getNextPacificMidnightMs(nowMs);
      const resumeTaipeiStr = formatTaiwanDateTimeZh(resumeAtMs);
      return {
        whatHappened: `${rangePrefix}${stageText}時，這個模型今天的免費請求次數用完了`,
        possibleCause:
          '這個模型今天的免費請求次數用完了。每日額度在台灣時間每天 16:00（夏令時間 15:00）重置。你可以切換到其他模型，或到 aistudio.google.com/rate-limit 查看各模型剩餘額度。',
        suggestedAction: `下次預計重置時間為台灣時間 ${resumeTaipeiStr}；你可以切換到其他模型、到 aistudio.google.com/rate-limit 查看各模型剩餘額度，或點擊「現在重試一次」測試。`,
        code: 'QUOTA_PER_DAY',
        timestamp,
        segmentRange: input.segmentRange,
        rawMessage: preservedRaw,
        quota: {
          kind: 'per_day',
          retryAfterSeconds: classified.retryAfterSeconds,
          resumeAtMs,
          quotaId: classified.quotaId,
          rawHint: classified.rawHint,
        },
      };
    }

    if (classified.kind === 'spend_cap') {
      return {
        whatHappened: `${rangePrefix}${stageText}時，已達你在 Google AI Studio 設定的花費上限，請到 Spend 頁面調整`,
        possibleCause:
          '已達你在 Google AI Studio 設定的花費上限，請到 Spend 頁面調整（Google AI Studio Spend Cap／帳單上限）。',
        suggestedAction:
          '請到 Google AI Studio 的 Spend 頁面調整花費上限後，回來點擊「現在重試一次」繼續；若懷疑是誤判，也可先點擊「現在重試一次」確認。',
        code: 'QUOTA_SPEND_CAP',
        timestamp,
        segmentRange: input.segmentRange,
        rawMessage: preservedRaw,
        quota: {
          kind: 'spend_cap',
          retryAfterSeconds: classified.retryAfterSeconds,
          quotaId: classified.quotaId,
          rawHint: classified.rawHint,
        },
      };
    }

    return {
      whatHappened: `${rangePrefix}${stageText}時遇到額度限制（429），無法確定是哪一種額度，請稍後再試或切換模型`,
      possibleCause:
        'API 回傳了 429 或 RESOURCE_EXHAUSTED，但回傳內容缺少明確線索，無法確定是每分鐘限流、每日免費次數用完或帳戶限制。',
      suggestedAction:
        '無法確定是哪一種額度，請稍後再試或切換模型；你也可以點擊「現在重試一次」或「複製錯誤詳情」保存原始資訊檢查。',
      code: quotaCode,
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: preservedRaw,
      quota: {
        kind: 'unknown_quota',
        retryAfterSeconds: classified.retryAfterSeconds,
        quotaId: classified.quotaId,
        rawHint: classified.rawHint,
      },
    };
  }

  if (
    input.status === 401 ||
    input.status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key') ||
    lower.includes('permission_denied') ||
    lower.includes('missing gemini_api_key')
  ) {
    return {
      whatHappened: `${rangePrefix}${stageText}失敗，無法通過 Gemini 服務驗證`,
      possibleCause: '尚未在 AI Studio 的 Secrets 面板設定有效的 GEMINI_API_KEY，或該金鑰已被停用、權限不足。',
      suggestedAction: '請打開 AI Studio 左側的「Settings > Secrets」，確認 GEMINI_API_KEY 已正確填寫且有效，再重新整理頁面後點擊重試。',
      code: 'API_KEY_INVALID',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (lower.includes('timeout') || lower.includes('aborted') || input.status === 504 || input.status === 408) {
    return {
      whatHappened: `${rangePrefix}${stageText}等待時間過長而自動中止`,
      possibleCause: '該段音訊內容較密集、伺服器暫時忙碌，或目前網路連線速度較慢。',
      suggestedAction: '請確認網路連線正常後，直接點擊「重試失敗片段」，已完成的段落會保留在瀏覽器中不會重跑。',
      code: 'REQUEST_TIMEOUT',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (lower.includes('max_tokens') || lower.includes('truncated')) {
    return {
      whatHappened: `${rangePrefix}${stageText}時，AI 回傳的文字量超過單次上限而被截斷`,
      possibleCause: '這段 10 分鐘錄音的講話語速非常快、字數過多，導致單次結構化輸出不完整。',
      suggestedAction: '系統會自動將這段再細分成更短的 5 分鐘片段重試；若仍失敗，請點擊「重試失敗片段」或將音檔轉成標準 mp3 後再試。',
      code: 'OUTPUT_TRUNCATED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (lower.includes('safety') || lower.includes('blocked') || lower.includes('prohibited')) {
    return {
      whatHappened: `${rangePrefix}${stageText}時內容被模型的安全過濾機制擋下`,
      possibleCause: '課堂討論內容可能包含敏感詞彙（例如醫學、法律、歷史或社會衝突案例），誤觸安全偵測。',
      suggestedAction: '系統已自動切換為較寬鬆的學術轉錄提示詞重試；若仍被擋下，可先保留其餘已完成段落繼續產生重點整理。',
      code: 'SAFETY_BLOCKED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (
    code === 'FFMPEG_MISSING' ||
    lower.includes('ffmpeg_missing') ||
    lower.includes('enoent')
  ) {
    return {
      whatHappened: `${rangePrefix}${stageText}失敗：伺服器缺少音訊處理工具（ffmpeg／ffprobe）`,
      possibleCause:
        '伺服器找不到可執行的 ffmpeg 或 ffprobe 程式（系統錯誤 ENOENT），因此無法讀取或切割音檔。',
      suggestedAction:
        '請確認伺服器已安裝系統 ffmpeg／ffprobe，或檢查 ffmpeg-static 與 ffprobe-static 套件是否完整後重新啟動伺服器。',
      code: 'FFMPEG_MISSING',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (
    code === 'MODEL_NOT_ALLOWED' ||
    lower.includes('model_not_allowed') ||
    msg.includes('這個模型不在允許清單內')
  ) {
    return {
      whatHappened: `${rangePrefix}${stageText}無法執行：這個模型不在允許清單內`,
      possibleCause:
        '伺服器只允許使用預設清單內的模型，或是管理員已在環境設定（EXTRA_ALLOWED_MODELS）核准的自訂模型。',
      suggestedAction:
        '請點擊下方的「改回預設模型」按鈕恢復預設模型，或先在伺服器的 EXTRA_ALLOWED_MODELS 加入此模型名稱並重啟後再試。',
      code: 'MODEL_NOT_ALLOWED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (lower.includes('unsupported audio format') || lower.includes('ffprobe') || lower.includes('ffmpeg')) {
    return {
      whatHappened: `音檔格式無法讀取或轉換（${input.fileNameHint || '上傳檔案'}）`,
      possibleCause: '檔案副檔名雖正確，但內部編碼損壞、為受 DRM 保護的音訊，或並非支援的 mp3／m4a／wav／aac／ogg／flac 格式。',
      suggestedAction: '請使用常見轉檔工具將錄音重新輸出為標準 mp3（單聲道或立體聲皆可）後重新上傳。',
      code: 'UNSUPPORTED_AUDIO_FORMAT',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  const unsupportedFeature =
    code === 'MODEL_UNSUPPORTED_FEATURE'
      ? '目前所需的功能'
      : detectUnsupportedModelFeature(msg, input.status);
  if (unsupportedFeature) {
    return {
      whatHappened: `${rangePrefix}${stageText}失敗：這個模型不支援 ${unsupportedFeature}，請改回預設模型`,
      possibleCause: `目前選用的替代或自訂模型不具備「${unsupportedFeature}」能力，或此模型名稱無法搭配本功能所需的參數或輸入方式。`,
      suggestedAction: `請點擊下方的「改回預設模型」按鈕恢復系統預設模型（${APP_CONFIG.TRANSCRIPTION_MODEL}），再重新執行即可繼續。`,
      code: 'MODEL_UNSUPPORTED_FEATURE',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
      unsupportedFeature,
    };
  }

  if (lower.includes('json')) {
    return {
      whatHappened: `${rangePrefix}${stageText}時，AI 回傳的文字格式不完整或被截斷`,
      possibleCause: '單次輸出的文字量過多或回傳結尾不完整，導致結構化資料解析失敗。',
      suggestedAction: '請點擊「重試失敗片段」；若連續發生，建議改回預設模型或將該段再細分重試。',
      code: 'OUTPUT_TRUNCATED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (lower.includes('unsupported') || lower.includes('format') || lower.includes('mime')) {
    return {
      whatHappened: `音檔格式無法讀取或轉換（${input.fileNameHint || '上傳檔案'}）`,
      possibleCause: '檔案副檔名雖正確，但內部編碼損壞、為受 DRM 保護的音訊，或並非支援的 mp3／m4a／wav／aac／ogg／flac 格式。',
      suggestedAction: '請使用常見轉檔工具將錄音重新輸出為標準 mp3（單聲道或立體聲皆可）後重新上傳。',
      code: 'UNSUPPORTED_AUDIO_FORMAT',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (lower.includes('failed') && lower.includes('file')) {
    return {
      whatHappened: `${rangePrefix}Gemini 檔案處理中心回報檔案無法就緒（狀態：FAILED）`,
      possibleCause: '音檔封裝格式異常或雲端暫存解析失敗。',
      suggestedAction: '建議點擊「重試失敗片段」，或將檔案重新轉檔為 mp3 後再次上傳。',
      code: 'FILES_API_FAILED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  if (lower.includes('network') || lower.includes('fetch') || lower.includes('econnreset')) {
    return {
      whatHappened: `${rangePrefix}${stageText}時連線中斷`,
      possibleCause: '電腦或手機網路暫時不穩、切換了 Wi-Fi，或開發伺服器剛重新啟動。',
      suggestedAction: '請確認網路恢復連線後，點擊「重試失敗片段」，先前已成功的片段都會安全保留。',
      code: 'NETWORK_INTERRUPTED',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
    };
  }

  return {
    whatHappened: `${rangePrefix}${stageText}發生預期外的狀況`,
    possibleCause: msg ? `系統回報訊息：${msg.slice(0, 120)}` : '暫時性的伺服器或模型連線異常。',
    suggestedAction: '請先點擊「重試失敗片段」；若連續失敗，請點選「複製錯誤詳情」保存資訊以便檢查。',
    code,
    timestamp,
    segmentRange: input.segmentRange,
    rawMessage: msg,
  };
}

const AUDIO_EXT_SET = new Set(['mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac']);

export function isSafeHttpUrl(rawUrl?: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function formatBytesZh(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return '未知大小';
  }
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

export function formatLectureSourceLabel(
  source?: LectureSource,
  fallbackTitle?: string,
): string {
  if (!source || source.type === 'upload') return '本機上傳';
  if (source.type === 'youtube') {
    const channel = source.channelTitle?.trim();
    const title = source.episodeTitle?.trim() || fallbackTitle?.trim() || 'YouTube 影片';
    return channel ? `YouTube：${channel} – ${title}` : `YouTube：${title}`;
  }
  if (source.feedTitle && source.episodeTitle) {
    return `Podcast：${source.feedTitle} – ${source.episodeTitle}`;
  }
  if (source.episodeTitle) {
    return `Podcast：${source.episodeTitle}`;
  }
  if (source.feedTitle) {
    return `Podcast：${source.feedTitle}`;
  }
  return '網路音檔連結';
}

const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

export type ParsedYoutubeUrl =
  | {
      ok: true;
      videoId: string;
      canonicalUrl: string;
      sourceHost: string;
    }
  | {
      ok: false;
      isPlaylistOrChannel: boolean;
      reason: string;
      sourceHost: string;
    };

/**
 * 解析並嚴格驗證 YouTube 單一影片網址（支援 watch?v=、youtu.be/、/live/、/shorts/），拒絕播放清單與頻道網址
 */
export function parseYoutubeUrl(rawUrl: string): ParsedYoutubeUrl {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      isPlaylistOrChannel: false,
      reason: '網址格式不正確。',
      sourceHost: '',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      isPlaylistOrChannel: false,
      reason: '只支援 http 或 https 網址。',
      sourceHost: parsed.hostname.toLowerCase(),
    };
  }

  const host = parsed.hostname.toLowerCase();
  const isYoutubeHost =
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtu.be';

  if (!isYoutubeHost) {
    return {
      ok: false,
      isPlaylistOrChannel: false,
      reason: '不是 YouTube 網址。',
      sourceHost: host,
    };
  }

  const pathname = parsed.pathname;

  // 播放清單與頻道網址：明確提醒「請貼單一影片連結」
  if (
    pathname === '/playlist' ||
    pathname.startsWith('/playlist/') ||
    pathname.startsWith('/@') ||
    pathname.startsWith('/channel/') ||
    pathname.startsWith('/c/') ||
    pathname.startsWith('/user/') ||
    pathname.startsWith('/feed/')
  ) {
    return {
      ok: false,
      isPlaylistOrChannel: true,
      reason: '請貼單一影片連結',
      sourceHost: host,
    };
  }

  let candidateId: string | null = null;

  if (host === 'youtu.be') {
    const seg = pathname.split('/').filter(Boolean)[0] || '';
    candidateId = seg;
  } else if (pathname === '/watch') {
    const v = parsed.searchParams.get('v');
    if (!v && parsed.searchParams.has('list')) {
      return {
        ok: false,
        isPlaylistOrChannel: true,
        reason: '請貼單一影片連結',
        sourceHost: host,
      };
    }
    candidateId = v;
  } else if (pathname.startsWith('/live/')) {
    candidateId = pathname.slice('/live/'.length).split('/')[0] || null;
  } else if (pathname.startsWith('/shorts/')) {
    candidateId = pathname.slice('/shorts/'.length).split('/')[0] || null;
  }

  if (!candidateId || !YOUTUBE_ID_REGEX.test(candidateId)) {
    return {
      ok: false,
      isPlaylistOrChannel: parsed.searchParams.has('list'),
      reason: parsed.searchParams.has('list')
        ? '請貼單一影片連結'
        : '找不到有效的 YouTube 影片 ID，請確認網址格式（watch?v=、youtu.be/、/live/ 或 /shorts/）。',
      sourceHost: host,
    };
  }

  return {
    ok: true,
    videoId: candidateId,
    canonicalUrl: `https://www.youtube.com/watch?v=${candidateId}`,
    sourceHost: host,
  };
}

export function buildYoutubeWatchAtUrl(videoId: string, seconds: number): string {
  if (!YOUTUBE_ID_REGEX.test(videoId)) return 'https://www.youtube.com';
  const safeSec = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `https://www.youtube.com/watch?v=${videoId}&t=${safeSec}s`;
}

function parseIpv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const val = Number(part);
    if (val < 0 || val > 255) return null;
    num = (num << 8) | val;
  }
  return num >>> 0;
}

function isPrivateOrReservedIpv4Int(n: number): boolean {
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;
  const c = (n >>> 8) & 0xff;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

function parseIpv6Hextets(raw: string): number[] | null {
  let clean = raw.trim().toLowerCase();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx >= 0) {
    clean = clean.slice(0, zoneIdx);
  }
  if (!clean.includes(':')) return null;

  // 若尾端為 IPv4 嵌合形式（如 ::ffff:127.0.0.1），先轉為兩個 16-bit hextets
  const lastColon = clean.lastIndexOf(':');
  const tail = clean.slice(lastColon + 1);
  if (tail.includes('.')) {
    const ipv4Int = parseIpv4ToInt(tail);
    if (ipv4Int === null) return null;
    const hi = ((ipv4Int >>> 16) & 0xffff).toString(16);
    const lo = (ipv4Int & 0xffff).toString(16);
    clean = `${clean.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblParts = clean.split('::');
  if (dblParts.length > 2) return null;

  const parseSide = (s: string): number[] | null => {
    if (!s) return [];
    const items = s.split(':');
    const nums: number[] = [];
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/.test(item)) return null;
      nums.push(Number.parseInt(item, 16));
    }
    return nums;
  };

  if (dblParts.length === 1) {
    const groups = parseSide(dblParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(dblParts[0]);
  const right = parseSide(dblParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/**
 * 判斷 IPv4 或 IPv6（含 IPv4-mapped IPv6）是否屬於本機、內網或保留位址
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, '');
  const ipv4Int = parseIpv4ToInt(clean);
  if (ipv4Int !== null) {
    return isPrivateOrReservedIpv4Int(ipv4Int);
  }

  const hextets = parseIpv6Hextets(clean);
  if (!hextets) return false;

  const allZeroExceptLast = hextets.slice(0, 7).every((h) => h === 0);
  // :: (unspecified) 或 ::1 (loopback)
  if (allZeroExceptLast && (hextets[7] === 0 || hextets[7] === 1)) {
    return true;
  }
  // ::ffff:0:0/96 (IPv4-mapped) 或 ::/96 (IPv4-compatible)
  if (
    hextets.slice(0, 5).every((h) => h === 0) &&
    (hextets[5] === 0xffff || hextets[5] === 0)
  ) {
    const embeddedV4 = ((hextets[6] << 16) | hextets[7]) >>> 0;
    return isPrivateOrReservedIpv4Int(embeddedV4);
  }
  // NAT64 64:ff9b::/96 或 64:ff9b:1::/48
  if (hextets[0] === 0x0064 && hextets[1] === 0xff9b) {
    if (hextets[2] === 1) return true;
    if (hextets[2] === 0 && hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0) {
      const embeddedV4 = ((hextets[6] << 16) | hextets[7]) >>> 0;
      return isPrivateOrReservedIpv4Int(embeddedV4);
    }
  }
  // 100::/64 discard prefix
  if (
    hextets[0] === 0x0100 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0
  ) {
    return true;
  }
  // 2001:db8::/32 documentation
  if (hextets[0] === 0x2001 && hextets[1] === 0x0db8) {
    return true;
  }
  // fc00::/7 Unique Local Address (fc00:: ~ fdff::)
  if ((hextets[0] & 0xfe00) === 0xfc00) {
    return true;
  }
  // fe80::/10 Link-Local
  if ((hextets[0] & 0xffc0) === 0xfe80) {
    return true;
  }
  // fec0::/10 deprecated site-local
  if ((hextets[0] & 0xffc0) === 0xfec0) {
    return true;
  }
  // ff00::/8 multicast
  if ((hextets[0] & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

export function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'ip6-localhost' ||
    lower === 'ip6-loopback' ||
    lower === 'metadata.google.internal' ||
    lower === 'metadata'
  ) {
    return true;
  }
  return isPrivateOrReservedIp(lower);
}

export type SourceUrlClassification =
  | {
      kind: 'invalid_url';
      reason: string;
    }
  | {
      kind: 'blocked_private';
      reason: string;
    }
  | {
      kind: 'unsupported';
      title: string;
      reason: string;
      suggestion: string;
      sourceHost: string;
    }
  | {
      kind: 'youtube';
      normalizedUrl: string;
      sourceHost: string;
      videoId: string;
    }
  | {
      kind: 'apple_podcasts';
      normalizedUrl: string;
      sourceHost: string;
      podcastId?: string;
      episodeId?: string;
    }
  | {
      kind: 'direct_audio';
      normalizedUrl: string;
      sourceHost: string;
      extension: string;
    }
  | {
      kind: 'rss_or_probe';
      normalizedUrl: string;
      sourceHost: string;
    };

/**
 * 依據網址結構判斷來源類型（YouTube 單一影片、直接音檔、Apple Podcasts、RSS 候選、不支援平台或被擋下的內網）
 */
export function classifySourceUrl(rawUrl: string): SourceUrlClassification {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { kind: 'invalid_url', reason: '請先貼上要解析的網址。' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { kind: 'invalid_url', reason: '網址格式無效，請確認是否包含完整的 http:// 或 https://。' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { kind: 'invalid_url', reason: '只支援 http:// 或 https:// 公開網址。' };
  }

  const host = parsed.hostname.toLowerCase();
  if (isBlockedHostname(host)) {
    return {
      kind: 'blocked_private',
      reason: '此網址指向本機或內部保留網路位址，基於安全考量已封鎖。',
    };
  }

  if (host === 'open.spotify.com' || host === 'spotify.com' || host.endsWith('.spotify.com')) {
    return {
      kind: 'unsupported',
      title: 'Spotify 節目連結',
      sourceHost: host,
      reason: 'Spotify 節目有版權保護，無法直接讀取音訊內容。',
      suggestion: '若有該節目的公開 Podcast RSS 連結，請改貼 RSS 網址，或到節目官網尋找 RSS Feed。',
    };
  }

  if (
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtu.be'
  ) {
    const yt = parseYoutubeUrl(trimmed);
    if (yt.ok) {
      return {
        kind: 'youtube',
        normalizedUrl: yt.canonicalUrl,
        sourceHost: yt.sourceHost,
        videoId: yt.videoId,
      };
    }
    return {
      kind: 'unsupported',
      title: yt.isPlaylistOrChannel ? '不支援的 YouTube 清單或頻道網址' : '無法辨識的 YouTube 連結',
      sourceHost: host,
      reason: yt.reason,
      suggestion: '請打開單一支公開 YouTube 影片，複製瀏覽器網址列的單一影片連結（例如 youtube.com/watch?v=... 或 youtu.be/...）。',
    };
  }

  if (host === 'podcasts.apple.com') {
    const idMatch = parsed.pathname.match(/\/id(\d+)/);
    const episodeId = parsed.searchParams.get('i') || undefined;
    return {
      kind: 'apple_podcasts',
      normalizedUrl: parsed.toString(),
      sourceHost: host,
      podcastId: idMatch?.[1],
      episodeId,
    };
  }

  if (host === 'music.apple.com' || host === 'podcasts.google.com' || host.endsWith('.kkbox.com') || host === 'kkbox.com') {
    return {
      kind: 'unsupported',
      title: '受限制的串流平台連結',
      sourceHost: host,
      reason: '此串流平台未提供公開音檔直連或需登入驗證，無法直接讀取音訊。',
      suggestion: '若有公開的 Podcast RSS 連結或 Apple Podcasts（podcasts.apple.com）連結，請改貼該網址。',
    };
  }

  const extMatch = parsed.pathname.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  const ext = extMatch?.[1] || '';
  if (AUDIO_EXT_SET.has(ext)) {
    return {
      kind: 'direct_audio',
      normalizedUrl: parsed.toString(),
      sourceHost: host,
      extension: ext,
    };
  }

  return {
    kind: 'rss_or_probe',
    normalizedUrl: parsed.toString(),
    sourceHost: host,
  };
}

/**
 * 將 itunes:duration（支援 "1:02:03"、"3723"、"62:03"）轉為秒數
 */
export function parseItunesDuration(raw: string | number | undefined): number | undefined {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : undefined;
  }
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const sec = Math.round(Number.parseFloat(trimmed));
    return Number.isFinite(sec) && sec > 0 ? sec : undefined;
  }

  if (trimmed.includes(':')) {
    const parts = trimmed.split(':').map((p) => p.trim());
    if (parts.length < 2 || parts.length > 3) return undefined;
    const nums = parts.map((p) => (/^\d+(\.\d+)?$/.test(p) ? Number.parseFloat(p) : Number.NaN));
    if (nums.some((n) => !Number.isFinite(n) || n < 0)) return undefined;
    if (nums.length === 3) {
      return Math.round(nums[0] * 3600 + nums[1] * 60 + nums[2]);
    }
    // 2 parts: mm:ss（含超過 60 分鐘的寫法如 62:03 -> 3723）
    return Math.round(nums[0] * 60 + nums[1]);
  }

  return undefined;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/<[^>]+>/g, '')
    .trim();
}

function extractFirstTagText(xmlFragment: string, tagNames: string[]): string | undefined {
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = xmlFragment.match(
      new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i'),
    );
    if (match?.[1]) {
      const cleaned = decodeXmlEntities(match[1]);
      if (cleaned) return cleaned;
    }
  }
  return undefined;
}

function parseTagAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRegex.exec(attrString)) !== null) {
    attrs[m[1].toLowerCase()] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

/**
 * 解析 Podcast RSS XML，回傳頻道名稱與最多 30 集含音訊附件的單集清單
 */
export function parsePodcastRssXml(
  xmlText: string,
  sourceUrl: string,
  maxEpisodes = 30,
): { feedTitle: string; episodes: ResolvedEpisode[] } {
  const trimmed = xmlText.trim();
  const looksLikeRss =
    /<rss[\s>]/i.test(trimmed) ||
    /<channel[\s>]/i.test(trimmed) ||
    /<feed[\s>]/i.test(trimmed);
  if (!looksLikeRss) {
    const err = new Error('RSS_PARSE_ERROR: Invalid RSS or Atom XML structure') as Error & {
      code?: string;
      status?: number;
    };
    err.code = 'RSS_PARSE_ERROR';
    err.status = 400;
    throw err;
  }

  const firstItemIdx = trimmed.search(/<item[\s>]/i);
  const channelHeader = firstItemIdx >= 0 ? trimmed.slice(0, firstItemIdx) : trimmed;
  const feedTitle = extractFirstTagText(channelHeader, ['title']) || 'Podcast 節目';

  const itemMatches = trimmed.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) || [];
  const episodes: ResolvedEpisode[] = [];

  for (let i = 0; i < itemMatches.length; i++) {
    const itemXml = itemMatches[i];
    const encMatch = itemXml.match(/<enclosure\b([^>]*)\/?>/i);
    if (!encMatch) continue;

    const attrs = parseTagAttributes(encMatch[1]);
    const rawEncUrl = attrs.url;
    if (!rawEncUrl) continue;

    let resolvedAudioUrl: string;
    try {
      const u = new URL(rawEncUrl, sourceUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      resolvedAudioUrl = u.toString();
    } catch {
      continue;
    }

    const mimeType = attrs.type || undefined;
    if (mimeType && !mimeType.toLowerCase().startsWith('audio/') && !mimeType.toLowerCase().startsWith('video/') && !mimeType.toLowerCase().includes('ogg')) {
      // 某些 RSS 會錯標為 application/octet-stream，若副檔名為音訊仍保留
      const pathLower = resolvedAudioUrl.toLowerCase();
      if (!/\.(mp3|m4a|wav|aac|ogg|flac|mp4)(\?|$)/i.test(pathLower)) {
        continue;
      }
    }

    const title = extractFirstTagText(itemXml, ['itunes:title', 'title']) || `第 ${i + 1} 集`;
    const publishedAtRaw = extractFirstTagText(itemXml, ['pubDate', 'dc:date', 'published']);
    const durationRaw = extractFirstTagText(itemXml, ['itunes:duration', 'duration']);
    const durationSeconds = parseItunesDuration(durationRaw);
    const lengthNum = attrs.length ? Number.parseInt(attrs.length, 10) : Number.NaN;
    const sizeBytes = Number.isFinite(lengthNum) && lengthNum > 0 ? lengthNum : undefined;
    const guid = extractFirstTagText(itemXml, ['guid']) || `${i}-${resolvedAudioUrl}`;

    episodes.push({
      id: guid,
      title,
      audioUrl: resolvedAudioUrl,
      publishedAt: publishedAtRaw,
      durationSeconds,
      sizeBytes,
      mimeType,
    });

    if (episodes.length >= maxEpisodes) break;
  }

  if (episodes.length === 0) {
    const err = new Error('NO_AUDIO_ENCLOSURE: No audio enclosure found in RSS feed') as Error & {
      code?: string;
      status?: number;
    };
    err.code = 'NO_AUDIO_ENCLOSURE';
    err.status = 400;
    throw err;
  }

  return { feedTitle, episodes };
}

/**
 * YouTube 時間戳防呆判斷：
 * 模型有時會回傳整支影片的絕對時間（而非從片段開頭 0 秒算起）。
 * 若這一段所有句子的 startSeconds 均落在 [fetchStartSeconds - 30, fetchEndSeconds + 30]，
 * 視為絕對時間並回傳 true（僅當 fetchStartSeconds > 0 時有意義）。
 */
export function detectAbsoluteYoutubeTimestamps(
  rawStartSecondsList: number[],
  fetchStartSeconds: number,
  fetchEndSeconds: number,
  toleranceSeconds = 30,
): boolean {
  if (fetchStartSeconds <= 0 || rawStartSecondsList.length === 0) {
    return false;
  }
  const minBound = Math.max(0, fetchStartSeconds - toleranceSeconds);
  const maxBound = fetchEndSeconds + toleranceSeconds;
  return rawStartSecondsList.every(
    (s) => Number.isFinite(s) && s >= minBound && s <= maxBound,
  );
}

/**
 * 將 YouTube 分段逐字稿轉為整支影片的絕對時間：
 * 自動偵測模型回傳的是絕對時間還是相對時間，再套用統一的位移與區間裁切。
 */
export function normalizeYoutubeSegmentUtterances(
  rawItems: RawModelUtterance[],
  segmentFetchStartSeconds: number,
  segmentFetchEndSeconds: number,
  segmentIndex: number,
  toleranceSeconds = 30,
): TranscriptUtterance[] {
  const validStarts = rawItems
    .filter((item) => item && typeof item.text === 'string' && item.text.trim().length > 0)
    .map((item) => (Number.isFinite(item.startSeconds) ? Math.max(0, item.startSeconds) : 0));

  const isAbsolute = detectAbsoluteYoutubeTimestamps(
    validStarts,
    segmentFetchStartSeconds,
    segmentFetchEndSeconds,
    toleranceSeconds,
  );

  const adjustedItems = isAbsolute
    ? rawItems.map((item) => ({
        ...item,
        startSeconds: Math.max(0, (item.startSeconds || 0) - segmentFetchStartSeconds),
      }))
    : rawItems;

  return normalizeSegmentUtterances(
    adjustedItems,
    segmentFetchStartSeconds,
    segmentFetchEndSeconds,
    segmentIndex,
  );
}

export const YOUTUBE_DAILY_QUOTA_STORAGE_KEY = 'class_recap_yt_daily_usage_v1';

export function getTaiwanDateKey(nowMs = Date.now()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(nowMs));
  } catch {
    const taiwan = new Date(nowMs + 8 * 3600 * 1000);
    return taiwan.toISOString().slice(0, 10);
  }
}

export function formatHoursMinutesZh(seconds: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const totalMinutes = Math.floor(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) {
    return `${hours} 小時 ${minutes} 分`;
  }
  if (minutes > 0) {
    return `${minutes} 分鐘`;
  }
  return safe > 0 ? '不到 1 分鐘' : '0 分鐘';
}

export function computeYoutubeQuotaSummary(
  usedTodaySeconds: number,
  videoSeconds: number,
  dailyLimitSeconds = 8 * 3600,
) {
  const safeUsed = Math.max(0, usedTodaySeconds);
  const safeVideo = Math.max(0, videoSeconds);
  const remainingBeforeSeconds = Math.max(0, dailyLimitSeconds - safeUsed);
  const projectedTotalSeconds = safeUsed + safeVideo;
  return {
    usedTodaySeconds: safeUsed,
    remainingBeforeSeconds,
    projectedTotalSeconds,
    exceedsAfterVideo: projectedTotalSeconds > dailyLimitSeconds,
    alreadyExceeded: safeUsed >= dailyLimitSeconds,
    videoDurationText: formatHoursMinutesZh(safeVideo),
    usedText: formatHoursMinutesZh(safeUsed),
    remainingText: formatHoursMinutesZh(remainingBeforeSeconds),
  };
}

export function readYoutubeDailyUsageSeconds(nowMs = Date.now()): number {
  if (typeof localStorage === 'undefined') return 0;
  try {
    const raw = localStorage.getItem(YOUTUBE_DAILY_QUOTA_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { date?: string; seconds?: number };
    if (parsed.date !== getTaiwanDateKey(nowMs)) return 0;
    return typeof parsed.seconds === 'number' && parsed.seconds > 0 ? parsed.seconds : 0;
  } catch {
    return 0;
  }
}

export function addYoutubeDailyUsageSeconds(deltaSeconds: number, nowMs = Date.now()): number {
  if (typeof localStorage === 'undefined') return 0;
  const current = readYoutubeDailyUsageSeconds(nowMs);
  const next = current + Math.max(0, Math.round(deltaSeconds));
  try {
    localStorage.setItem(
      YOUTUBE_DAILY_QUOTA_STORAGE_KEY,
      JSON.stringify({ date: getTaiwanDateKey(nowMs), seconds: next }),
    );
  } catch {
    // ignore storage errors
  }
  return next;
}

function secondsToSrtTime(rawSeconds: number): string {
  const safe = Math.max(0, Number.isFinite(rawSeconds) ? rawSeconds : 0);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return `${secondsToHms(Math.floor(safe))},${String(ms).padStart(3, '0')}`;
}

export function formatTranscriptTxt(
  session: Pick<LectureSession, 'title' | 'durationSeconds' | 'source' | 'transcript'>,
): string {
  const lines: string[] = [
    `標題：${session.title}`,
    `來源：${formatLectureSourceLabel(session.source, session.title)}`,
  ];
  if (session.source?.url) {
    lines.push(`原始連結：${session.source.url}`);
  }
  lines.push(`時長：${secondsToHms(session.durationSeconds)}`, '');

  const groups = groupUtterancesByTopic(session.transcript);
  for (const g of groups) {
    lines.push(`【${g.topic}】`);
    for (const u of g.utterances) {
      lines.push(`[${secondsToHms(u.startSeconds)}] ${u.speaker}：${u.text}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim() + '\n';
}

export function formatTranscriptMarkdown(
  session: Pick<LectureSession, 'title' | 'durationSeconds' | 'source' | 'transcript'>,
): string {
  const lines: string[] = [
    `# ${session.title}`,
    '',
    `- **來源**：${formatLectureSourceLabel(session.source, session.title)}`,
  ];
  if (session.source?.url) {
    lines.push(`- **原始連結**：${session.source.url}`);
  }
  lines.push(`- **總時長**：${secondsToHms(session.durationSeconds)}`, '');

  const groups = groupUtterancesByTopic(session.transcript);
  for (const g of groups) {
    lines.push(`## ${g.topic}（${secondsToHms(g.startSeconds)} 起）`, '');
    for (const u of g.utterances) {
      lines.push(`- **[${secondsToHms(u.startSeconds)}] ${u.speaker}**：${u.text}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim() + '\n';
}

export function formatTranscriptSrt(
  session: Pick<LectureSession, 'title' | 'durationSeconds' | 'source' | 'transcript'>,
): string {
  const headerLines = [
    `# 標題：${session.title}`,
    `# 來源：${formatLectureSourceLabel(session.source, session.title)}`,
  ];
  if (session.source?.url) {
    headerLines.push(`# 原始連結：${session.source.url}`);
  }

  const utterances = [...session.transcript].sort((a, b) => a.startSeconds - b.startSeconds);
  const blocks: string[] = [];

  for (let i = 0; i < utterances.length; i++) {
    const cur = utterances[i];
    const next = utterances[i + 1];
    const startSec = Math.max(0, cur.startSeconds);
    const endSec = next
      ? Math.max(startSec + 1, Math.min(next.startSeconds, startSec + 12))
      : Math.max(startSec + 3, Math.min(session.durationSeconds || startSec + 5, startSec + 8));

    blocks.push(
      `${i + 1}\n${secondsToSrtTime(startSec)} --> ${secondsToSrtTime(endSec)}\n${cur.speaker}：${cur.text}`,
    );
  }

  return `${headerLines.join('\n')}\n\n${blocks.join('\n\n')}\n`;
}

export type InterruptedDetectionResult =
  | { interrupted: false }
  | {
      interrupted: true;
      kind: InterruptedKind;
      doneCount: number;
      remainingCount: number;
      totalCount: number;
      pausedAnalysisStage?: 'summarizing' | 'quizzing' | 'critical';
    };

/**
 * 偵測儲存在 IndexedDB 的紀錄是否在上次處理途中被中斷（關閉分頁、重整、電腦睡眠等）。
 * 注意：paused_quota、completed、failed、partial_failed 以及正在處理中（isProcessingNow）皆不算被中斷。
 */
export function detectInterruptedSession(
  session: LectureSession | null | undefined,
  isProcessingNow: boolean,
): InterruptedDetectionResult {
  if (!session || isProcessingNow) {
    return { interrupted: false };
  }

  if (
    session.status === 'paused_quota' ||
    session.status === 'completed' ||
    session.status === 'failed' ||
    session.status === 'partial_failed'
  ) {
    return { interrupted: false };
  }

  const segments = session.segments || [];
  const totalCount = segments.length;
  const doneCount = countCompletedSegments(segments);
  const remainingCount = Math.max(0, totalCount - doneCount);

  if (session.status === 'uploading' || session.status === 'polling') {
    return {
      interrupted: true,
      kind: 'upload',
      doneCount,
      remainingCount,
      totalCount,
    };
  }

  if (segments.some((s) => s.status === 'processing')) {
    return {
      interrupted: true,
      kind: 'transcribing',
      doneCount,
      remainingCount,
      totalCount,
    };
  }

  if (session.status === 'transcribing' && segments.some((s) => s.status === 'pending')) {
    return {
      interrupted: true,
      kind: 'transcribing',
      doneCount,
      remainingCount,
      totalCount,
    };
  }

  if (
    totalCount > 0 &&
    segments.every((s) => s.status === 'done') &&
    (session.status === 'summarizing' ||
      session.status === 'quizzing' ||
      session.status === 'critical')
  ) {
    return {
      interrupted: true,
      kind: 'analysis',
      doneCount,
      remainingCount: 0,
      totalCount,
      pausedAnalysisStage: session.status,
    };
  }

  return { interrupted: false };
}

/**
 * 將偵測為「上次處理被中斷」的紀錄正規化還原：
 * 把殘留的 processing 片段改回 pending，狀態設為 partial_failed，寫入 interruptedInfo 供 UI 顯示續跑入口。
 */
export function recoverInterruptedSession(
  session: LectureSession,
  isProcessingNow: boolean,
  nowMs = Date.now(),
): {
  changed: boolean;
  session: LectureSession;
  detection: InterruptedDetectionResult;
} {
  const detection = detectInterruptedSession(session, isProcessingNow);
  if (!detection.interrupted) {
    return { changed: false, session, detection };
  }

  const recoveredSegments: SegmentTask[] = (session.segments || []).map((seg) =>
    seg.status === 'processing'
      ? { ...seg, status: 'pending', error: undefined }
      : seg,
  );

  const interruptedInfo: InterruptedInfo = {
    kind: detection.kind,
    doneCount: detection.doneCount,
    remainingCount: detection.remainingCount,
    totalCount: detection.totalCount,
    interruptedAt: nowMs,
    pausedAnalysisStage: detection.pausedAnalysisStage,
  };

  return {
    changed: true,
    detection,
    session: {
      ...session,
      segments: recoveredSegments,
      status: 'partial_failed',
      stageLabel: '上次處理被中斷（可能是關閉了頁面或電腦睡眠）',
      interruptedInfo,
    },
  };
}

export type SimulateQuotaKind = 'per_minute' | 'per_day' | 'spend_cap' | 'unknown';

const VALID_SIMULATE_QUOTA_KINDS = new Set<SimulateQuotaKind>([
  'per_minute',
  'per_day',
  'spend_cap',
  'unknown',
]);

export function parseSimulateQuotaParam(search: string): SimulateQuotaKind | null {
  if (!search) return null;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const raw = params.get('simulateQuota')?.trim().toLowerCase();
    if (!raw) return null;
    return VALID_SIMULATE_QUOTA_KINDS.has(raw as SimulateQuotaKind)
      ? (raw as SimulateQuotaKind)
      : null;
  } catch {
    return null;
  }
}

function normalizeModelId(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().replace(/^models\//i, '');
  return trimmed || undefined;
}

/**
 * 遷移舊版 LectureSession.modelOverride 為 transcriptionModelOverride 與 analysisModelOverride；
 * 若舊值為已移除的模型（如 gemini-3.5-transcribe）則丟棄並改回預設模型。
 */
export function migrateSessionModelOverrides(session: LectureSession): {
  changed: boolean;
  session: LectureSession;
} {
  const rawLegacy = normalizeModelId(session.modelOverride);
  const rawTrans = normalizeModelId(session.transcriptionModelOverride);
  const rawAnalysis = normalizeModelId(session.analysisModelOverride);

  const safeTrans =
    rawTrans && !DEPRECATED_REMOVED_MODELS.has(rawTrans) ? rawTrans : undefined;
  const safeAnalysis =
    rawAnalysis && !DEPRECATED_REMOVED_MODELS.has(rawAnalysis) ? rawAnalysis : undefined;

  let nextTrans = safeTrans;
  let nextAnalysis = safeAnalysis;

  if (rawLegacy && !DEPRECATED_REMOVED_MODELS.has(rawLegacy)) {
    if (!nextTrans) nextTrans = rawLegacy;
    if (!nextAnalysis) nextAnalysis = rawLegacy;
  }

  const changed =
    session.modelOverride !== undefined ||
    nextTrans !== session.transcriptionModelOverride ||
    nextAnalysis !== session.analysisModelOverride;

  if (!changed) {
    return { changed: false, session };
  }

  return {
    changed: true,
    session: {
      ...session,
      modelOverride: undefined,
      transcriptionModelOverride: nextTrans,
      analysisModelOverride: nextAnalysis,
    },
  };
}

/**
 * 組合伺服器端允許使用的模型白名單（預設模型清單 + EXTRA_ALLOWED_MODELS 環境變數）
 */
export function parseAllowedModelsList(extraAllowedRaw?: string): Set<string> {
  const allowed = new Set<string>([
    APP_CONFIG.TRANSCRIPTION_MODEL,
    APP_CONFIG.SUMMARY_MODEL,
    APP_CONFIG.QUIZ_MODEL,
    APP_CONFIG.CRITICAL_THINKING_MODEL,
    ...MODEL_PRESETS.map((p) => p.id),
  ]);

  if (typeof extraAllowedRaw === 'string' && extraAllowedRaw.trim()) {
    for (const part of extraAllowedRaw.split(',')) {
      const cleaned = normalizeModelId(part);
      if (cleaned && /^[a-zA-Z0-9._-]{3,80}$/.test(cleaned)) {
        allowed.add(cleaned);
      }
    }
  }

  return allowed;
}

/**
 * 檢查並解析請求指定模型是否在伺服器允許白名單內。
 * 未傳入（undefined / 空字串）時直接回傳預設模型 fallback。
 */
export function resolveAllowedModel(
  rawModel: unknown,
  fallback: string,
  extraAllowedRaw?: string,
): { ok: true; model: string } | { ok: false; requestedModel: string } {
  if (rawModel === undefined || rawModel === null) {
    return { ok: true, model: fallback };
  }
  if (typeof rawModel !== 'string') {
    return { ok: false, requestedModel: String(rawModel) };
  }
  const cleaned = normalizeModelId(rawModel);
  if (!cleaned) {
    return { ok: true, model: fallback };
  }
  if (!/^[a-zA-Z0-9._-]{3,80}$/.test(cleaned)) {
    return { ok: false, requestedModel: cleaned };
  }
  const whitelist = parseAllowedModelsList(extraAllowedRaw);
  if (!whitelist.has(cleaned)) {
    return { ok: false, requestedModel: cleaned };
  }
  return { ok: true, model: cleaned };
}

/**
 * 偵測 Gemini API 回傳的「模型不支援特定功能／輸入類型」錯誤，轉成明確功能名稱。
 */
export function detectUnsupportedModelFeature(
  rawMessage: string,
  status?: number,
): string | null {
  const msg = (rawMessage || '').trim();
  if (!msg) return null;
  const lower = msg.toLowerCase();

  // 排除本機音檔格式／ffmpeg／額度／連線錯誤
  if (
    lower.includes('ffprobe') ||
    lower.includes('ffmpeg') ||
    lower.includes('unsupported audio format') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('429')
  ) {
    return null;
  }

  const hasUnsupportedSignal =
    lower.includes('not supported') ||
    lower.includes('does not support') ||
    lower.includes('is not enabled') ||
    lower.includes('unsupported') ||
    lower.includes('not found for api version') ||
    (lower.includes('models/') && lower.includes('not found'));

  if (!hasUnsupportedSignal && status !== 400 && status !== 404) {
    return null;
  }

  if (
    (lower.includes('thinking') ||
      lower.includes('thinking_config') ||
      lower.includes('thinkingconfig') ||
      lower.includes('thinking_level') ||
      lower.includes('thinkinglevel') ||
      lower.includes('thinking_budget')) &&
    (hasUnsupportedSignal || lower.includes('invalid') || status === 400)
  ) {
    return '思考模式（thinking）';
  }

  if (
    (lower.includes('response_schema') ||
      lower.includes('responseschema') ||
      lower.includes('response_mime_type') ||
      lower.includes('responsemimetype') ||
      lower.includes('structured output') ||
      lower.includes('json schema') ||
      lower.includes('json mode')) &&
    (hasUnsupportedSignal || lower.includes('invalid') || status === 400)
  ) {
    return 'JSON 結構化輸出';
  }

  if (
    (lower.includes('youtube') ||
      lower.includes('video') ||
      lower.includes('audio') ||
      lower.includes('modality') ||
      lower.includes('file_data') ||
      lower.includes('fileuri') ||
      lower.includes('mime_type') ||
      lower.includes('mime type')) &&
    hasUnsupportedSignal
  ) {
    return '這種輸入格式（音訊或影片）';
  }

  if (
    lower.includes('not supported for generatecontent') ||
    (lower.includes('model') &&
      (lower.includes('not found') ||
        lower.includes('not supported') ||
        lower.includes('does not exist') ||
        lower.includes('unsupported')))
  ) {
    return '目前的處理請求或此模型名稱';
  }

  return null;
}



