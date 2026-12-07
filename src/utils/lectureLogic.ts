import type {
  PlainErrorDetail,
  QuizAttempt,
  QuizQuestion,
  SegmentTask,
  TopicGroup,
  TranscriptUtterance,
} from '../types/lecture';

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
 * 計算預估剩餘秒數：取最近最多 3 段加權平均耗時（權重 1, 2, 3）× 剩餘段數
 * 若尚無任何完成段落，回傳 null（顯示「估算中…」）
 */
export function estimateRemainingSeconds(
  completedDurationsMs: number[],
  remainingCount: number,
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
  return Math.max(1, Math.round((avgMs * remainingCount) / 1000));
}

export function formatRemainingTimeZh(seconds: number | null): string {
  if (seconds === null) return '估算中…';
  if (seconds <= 0) return '即將完成';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins === 0) return `約 ${secs} 秒`;
  return `約 ${mins} 分 ${String(secs).padStart(2, '0')} 秒`;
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

/**
 * 將系統與 API 錯誤轉為一般人看得懂的三段式繁體中文白話說明
 */
export function mapErrorToPlainChinese(input: {
  code?: string;
  status?: number;
  message?: string;
  stage?: string;
  segmentRange?: string;
  fileNameHint?: string;
}): PlainErrorDetail {
  const code = (input.code || (input.status ? `HTTP_${input.status}` : 'UNKNOWN_ERROR')).toUpperCase();
  const msg = input.message || '';
  const lower = msg.toLowerCase();
  const stageText = input.stage || '處理課堂錄音';
  const rangePrefix = input.segmentRange ? `${input.segmentRange} ` : '';
  const timestamp = new Date().toLocaleString('zh-TW', { hour12: false });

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

  if (input.status === 429 || lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return {
      whatHappened: `${rangePrefix}${stageText}時遭到暫時限流（額度或每分鐘請求次數已達上限）`,
      possibleCause: '短時間內送出太多分析請求，或目前的 API 金鑰免費額度已暫時用完。',
      suggestedAction: '請先休息約 1 分鐘後點擊「重試失敗片段」；若經常處理 2 小時以上的錄音，建議在 AI Studio 的 Secrets 設定具備付費額度的 API 金鑰。',
      code: 'RATE_LIMIT_429',
      timestamp,
      segmentRange: input.segmentRange,
      rawMessage: msg,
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

  if (lower.includes('max_tokens') || lower.includes('json') || lower.includes('truncated')) {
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

  if (lower.includes('unsupported') || lower.includes('format') || lower.includes('mime') || lower.includes('ffprobe') || lower.includes('ffmpeg')) {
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
