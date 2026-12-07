import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAnalysisContext,
  buildHealthWarningMessage,
  buildSegmentJobDedupKey,
  buildSegmentPlan,
  calculateQuizStats,
  calculateUploadChunks,
  countCompletedSegments,
  estimatePostAnalysisRemainingSeconds,
  estimateRemainingSeconds,
  formatPostAnalysisEstimateZh,
  formatRemainingTimeZh,
  getAnalysisStaleness,
  gradeObjectiveQuestion,
  groupUtterancesByTopic,
  isAudioDurationMismatch,
  isExpiredByAge,
  mapErrorToPlainChinese,
  mergeSegmentTranscripts,
  normalizeSegmentUtterances,
  secondsToHms,
  splitSegmentIntoSubRanges,
} from './lectureLogic';
import type {
  LectureSession,
  QuizQuestion,
  SegmentTask,
  SummaryData,
  TranscriptUtterance,
} from '../types/lecture';

test('calculateUploadChunks splits large files into safe 8MB chunks', () => {
  const chunkSize = 8 * 1024 * 1024;
  const totalSize = 20 * 1024 * 1024 + 123; // ~20MB
  const chunks = calculateUploadChunks(totalSize, chunkSize);
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks[0], { index: 0, start: 0, end: chunkSize });
  assert.deepEqual(chunks[1], { index: 1, start: chunkSize, end: chunkSize * 2 });
  assert.deepEqual(chunks[2], { index: 2, start: chunkSize * 2, end: totalSize });
});

test('mapErrorToPlainChinese handles HTTP 413 cleanly', () => {
  const err = mapErrorToPlainChinese({
    status: 413,
    message: 'Payload Too Large',
    stage: '上傳音檔',
  });
  assert.equal(err.code, 'PAYLOAD_TOO_LARGE_413');
  assert.ok(err.whatHappened.includes('HTTP 413'));
  assert.ok(err.suggestedAction.includes('8 MB'));
});

test('secondsToHms formats seconds accurately into hh:mm:ss', () => {
  assert.equal(secondsToHms(0), '00:00:00');
  assert.equal(secondsToHms(765), '00:12:45');
  assert.equal(secondsToHms(10865), '03:01:05');
  assert.equal(secondsToHms(-5), '00:00:00');
});

test('buildSegmentPlan creates 10-minute chunks with 15s overlap for 3-hour audio', () => {
  const threeHours = 3 * 3600; // 10800 seconds
  const plan = buildSegmentPlan(threeHours, 600, 15);
  assert.equal(plan.length, 18);
  assert.equal(plan[0].startSeconds, 0);
  assert.equal(plan[0].endSeconds, 600);
  assert.equal(plan[0].fetchStartSeconds, 0);
  assert.equal(plan[0].fetchEndSeconds, 615);

  assert.equal(plan[1].startSeconds, 600);
  assert.equal(plan[1].fetchStartSeconds, 585);
  assert.equal(plan[1].fetchEndSeconds, 1215);

  assert.equal(plan[17].startSeconds, 10200);
  assert.equal(plan[17].endSeconds, 10800);
  assert.equal(plan[17].fetchEndSeconds, 10800);
});

test('splitSegmentIntoSubRanges splits a 10-minute segment into two overlapping 5-minute parts', () => {
  const parts = splitSegmentIntoSubRanges(585, 1215, 10);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].fetchStartSeconds, 585);
  assert.equal(parts[0].fetchEndSeconds, 910);
  assert.equal(parts[1].fetchStartSeconds, 890);
  assert.equal(parts[1].fetchEndSeconds, 1215);
});

test('normalizeSegmentUtterances shifts relative timestamps to absolute timeline and merges overlap duplicates', () => {
  const seg0Utterances = normalizeSegmentUtterances(
    [
      { startSeconds: 10, speaker: '老師', text: '各位同學早安，今天我們談工作記憶。', topic: '課程開場' },
      { startSeconds: 595, speaker: '老師', text: '工作記憶的容量通常只有四個組塊左右。', topic: '工作記憶容量' },
    ],
    0,
    615,
    0,
  );

  const seg1Utterances = normalizeSegmentUtterances(
    [
      // Overlapping duplicate at 585 + 12 = 597s
      { startSeconds: 12, speaker: '老師', text: '工作記憶的容量通常只有四個組塊左右', topic: '工作記憶容量' },
      { startSeconds: 45, speaker: '學生A', text: '老師請問組塊的大小是可以透過練習變大的嗎？', topic: '工作記憶容量' },
    ],
    585,
    1215,
    1,
  );

  const segments: SegmentTask[] = [
    { index: 0, startSeconds: 0, endSeconds: 600, fetchStartSeconds: 0, fetchEndSeconds: 615, status: 'done', utterances: seg0Utterances },
    { index: 1, startSeconds: 600, endSeconds: 1200, fetchStartSeconds: 585, fetchEndSeconds: 1215, status: 'done', utterances: seg1Utterances },
  ];

  const merged = mergeSegmentTranscripts(segments);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].startSeconds, 10);
  assert.equal(merged[1].startSeconds, 595);
  assert.equal(merged[2].startSeconds, 630);
  assert.equal(merged[2].speaker, '學生A');

  const grouped = groupUtterancesByTopic(merged);
  assert.equal(grouped.length, 2);
  assert.equal(grouped[1].topic, '工作記憶容量');
  assert.equal(grouped[1].utterances.length, 2);
});

test('estimateRemainingSeconds returns null before first segment finishes and weights last 3 segments afterwards', () => {
  assert.equal(estimateRemainingSeconds([], 5), null);
  assert.equal(formatRemainingTimeZh(null), '估算中…');

  // Weights: 10000*1 + 20000*2 + 30000*3 = 140000 / 6 = 23333.33ms per segment * 3 remaining = 70s
  const eta = estimateRemainingSeconds([10_000, 20_000, 30_000], 3);
  assert.equal(eta, 70);
  assert.equal(formatRemainingTimeZh(eta), '約 1 分 10 秒');
});

test('quiz grading and concept mastery calculation work accurately', () => {
  const questions: QuizQuestion[] = [
    {
      id: 'q1',
      type: 'single_choice',
      difficulty: '基礎',
      conceptTag: '工作記憶',
      question: '工作記憶的容量限制為何？',
      options: ['A', 'B'],
      correctAnswer: 'A',
      explanation: '解析',
      startSeconds: 100,
    },
    {
      id: 'q2',
      type: 'multiple_choice',
      difficulty: '進階',
      conceptTag: '刻意練習',
      question: '哪些屬於刻意練習的條件？',
      options: ['明確目標', '即時回饋', '盲目重複'],
      correctAnswer: ['明確目標', '即時回饋'],
      explanation: '解析',
      startSeconds: 300,
    },
  ];

  assert.equal(gradeObjectiveQuestion(questions[0], 'A'), true);
  assert.equal(gradeObjectiveQuestion(questions[1], ['即時回饋', '明確目標']), true);
  assert.equal(gradeObjectiveQuestion(questions[1], ['明確目標']), false);

  const stats = calculateQuizStats(questions, {
    q1: { questionId: 'q1', userAnswer: 'A', isCorrect: true, answeredAt: 1 },
    q2: { questionId: 'q2', userAnswer: ['明確目標'], isCorrect: false, answeredAt: 2 },
  });

  assert.equal(stats.answeredCount, 2);
  assert.equal(stats.correctCount, 1);
  assert.equal(stats.accuracyPercent, 50);
  assert.equal(stats.conceptMastery.length, 2);
});

test('mapErrorToPlainChinese produces 3-part readable Traditional Chinese error explanations', () => {
  const err = mapErrorToPlainChinese({
    status: 429,
    message: 'RESOURCE_EXHAUSTED',
    stage: '轉錄',
    segmentRange: '第 4 段（00:30:00–00:40:00）',
  });
  assert.equal(err.code, 'RATE_LIMIT_429');
  assert.ok(err.whatHappened.includes('第 4 段'));
  assert.ok(err.possibleCause.length > 5);
  assert.ok(err.suggestedAction.includes('重試'));
});

test('buildAnalysisContext preserves full short transcripts without truncation and handles null summary', () => {
  const utterances: TranscriptUtterance[] = [
    { id: 'u1', startSeconds: 15, speaker: '老師', text: '開頭講解認知負荷理論。', topic: '開場', segmentIndex: 0 },
    { id: 'u2', startSeconds: 120, speaker: '老師', text: '結尾整理學習遷移的條件。', topic: '結尾', segmentIndex: 0 },
  ];
  const ctx = buildAnalysisContext(utterances, null, 5000);
  assert.ok(ctx.includes('開頭講解認知負荷理論'));
  assert.ok(ctx.includes('結尾整理學習遷移的條件'));
  assert.ok(!ctx.includes('（此處省略）'));
});

test('buildAnalysisContext preserves full summary and samples front, middle, and end with omission markers when exceeding maxChars', () => {
  const utterances: TranscriptUtterance[] = [];
  for (let i = 0; i < 60; i++) {
    const sec = i * 60;
    const tag =
      i === 0
        ? '前端起點關鍵字'
        : i === 20
          ? '中段核心關鍵字'
          : i === 40
            ? '後段收尾關鍵字'
            : `第${i}分鐘講義說明`;
    utterances.push({
      id: `u-${i}`,
      startSeconds: sec,
      speaker: '老師',
      text: `${tag}：這是一段用來驗證長課程分段抽樣機制的模擬授課內容，包含許多細節補充說明與實務案例分享。`,
      topic: `主題${Math.floor(i / 10)}`,
      segmentIndex: Math.floor(i / 10),
    });
  }

  const summary: SummaryData = {
    oneSentenceSummary: '整堂課串聯認知負荷與學習遷移。',
    outline: [{ topic: '大綱條目一', startSeconds: 0, summary: '大綱摘要內容' }],
    keyPoints: [{ point: '核心重點條目一', startSeconds: 600 }],
    glossary: [{ term: '名詞解釋條目', definition: '詳細定義', startSeconds: 1200 }],
    teacherReminders: [{ text: '期末考必考提醒', category: '會考', startSeconds: 3000 }],
    actionItems: [],
    generatedAt: 1,
  };

  const ctx = buildAnalysisContext(utterances, summary, 1200);
  // 保留完整重點整理四個區塊
  assert.ok(ctx.includes('大綱條目一'));
  assert.ok(ctx.includes('核心重點條目一'));
  assert.ok(ctx.includes('名詞解釋條目'));
  assert.ok(ctx.includes('期末考必考提醒'));

  // 涵蓋前、中、後段且標示省略處
  assert.ok(ctx.includes('前端起點關鍵字'));
  assert.ok(ctx.includes('中段核心關鍵字'));
  assert.ok(ctx.includes('後段收尾關鍵字'));
  assert.ok(ctx.includes('（此處省略）'));
});

test('getAnalysisStaleness detects stale analyses, respects quiz attempts, and skips legacy sessions without analysisBasis', () => {
  const twoDoneSegments: SegmentTask[] = [
    { index: 0, startSeconds: 0, endSeconds: 600, fetchStartSeconds: 0, fetchEndSeconds: 615, status: 'done', utterances: [] },
    { index: 1, startSeconds: 600, endSeconds: 1200, fetchStartSeconds: 585, fetchEndSeconds: 1215, status: 'done', utterances: [] },
  ];
  assert.equal(countCompletedSegments(twoDoneSegments), 2);

  const baseSession: Pick<LectureSession, 'segments' | 'summary' | 'quiz' | 'criticalThinking' | 'analysisBasis'> = {
    segments: twoDoneSegments,
    summary: {
      oneSentenceSummary: '總結',
      outline: [],
      keyPoints: [],
      glossary: [],
      teacherReminders: [],
      actionItems: [],
      generatedAt: 1,
    },
    quiz: {
      count: 15,
      difficulty: '進階',
      questions: [],
      flashcards: [],
      attempts: {},
      wrongIds: [],
      generatedAt: 1,
    },
    criticalThinking: {
      assumptions: [],
      counterpoints: [],
      evidenceChecks: [],
      blindSpots: [],
      crossDomainLinks: [],
      socraticQuestions: [],
      honestyDisclaimer: '',
      generatedAt: 1,
    },
    analysisBasis: {
      summaryCompletedSegments: 2,
      quizCompletedSegments: 2,
      criticalThinkingCompletedSegments: 2,
    },
  };

  // 1. 剛產生完且片段數一致 -> 皆不過期
  const fresh = getAnalysisStaleness(baseSession);
  assert.equal(fresh.summaryNeedsRegenerate, false);
  assert.equal(fresh.quizNeedsAutoRegenerate, false);
  assert.equal(fresh.quizShowStaleBanner, false);
  assert.equal(fresh.criticalNeedsRegenerate, false);

  // 2. 補跑完成第 2 段（由 1 變 2），且考題尚未作答 -> 三者皆自動重跑，不顯示提示橫幅
  const staleNoAttempt = getAnalysisStaleness({
    ...baseSession,
    analysisBasis: {
      summaryCompletedSegments: 1,
      quizCompletedSegments: 1,
      criticalThinkingCompletedSegments: 1,
    },
  });
  assert.equal(staleNoAttempt.summaryNeedsRegenerate, true);
  assert.equal(staleNoAttempt.criticalNeedsRegenerate, true);
  assert.equal(staleNoAttempt.quizNeedsAutoRegenerate, true);
  assert.equal(staleNoAttempt.quizShowStaleBanner, false);

  // 3. 補跑完成第 2 段，但考題已有作答紀錄 -> 不自動覆蓋考題，改顯示過期提示橫幅
  const staleWithAttempt = getAnalysisStaleness({
    ...baseSession,
    quiz: {
      ...baseSession.quiz!,
      attempts: {
        q1: { questionId: 'q1', userAnswer: 'A', isCorrect: true, answeredAt: 10 },
      },
    },
    analysisBasis: {
      summaryCompletedSegments: 1,
      quizCompletedSegments: 1,
      criticalThinkingCompletedSegments: 1,
    },
  });
  assert.equal(staleWithAttempt.summaryNeedsRegenerate, true);
  assert.equal(staleWithAttempt.criticalNeedsRegenerate, true);
  assert.equal(staleWithAttempt.quizNeedsAutoRegenerate, false);
  assert.equal(staleWithAttempt.quizShowStaleBanner, true);

  // 4. 舊版紀錄沒有 analysisBasis -> 視為不確定，不自動重跑也不顯示過期橫幅
  const legacySession = getAnalysisStaleness({
    ...baseSession,
    analysisBasis: undefined,
  });
  assert.equal(legacySession.summaryNeedsRegenerate, false);
  assert.equal(legacySession.quizNeedsAutoRegenerate, false);
  assert.equal(legacySession.quizShowStaleBanner, false);
  assert.equal(legacySession.criticalNeedsRegenerate, false);
});

test('isAudioDurationMismatch, buildSegmentJobDedupKey, isExpiredByAge, and SESSION_EXPIRED error mapping behave reliably', () => {
  assert.equal(isAudioDurationMismatch(3600, 3601, 2), false);
  assert.equal(isAudioDurationMismatch(3600, 3602, 2), false);
  assert.equal(isAudioDurationMismatch(3600, 3603, 2), true);
  assert.equal(isAudioDurationMismatch(3600, 3590, 2), true);
  assert.equal(isAudioDurationMismatch(0, 120, 2), false);

  assert.equal(
    buildSegmentJobDedupKey('sess-abc', 585, 1215),
    'sess-abc:585:1215',
  );

  const now = 1_000_000_000;
  const sixHoursMs = 6 * 60 * 60 * 1000;
  assert.equal(isExpiredByAge(now - sixHoursMs + 1000, now, sixHoursMs), false);
  assert.equal(isExpiredByAge(now - sixHoursMs - 1, now, sixHoursMs), true);

  const err = mapErrorToPlainChinese({
    status: 404,
    code: 'SESSION_EXPIRED',
    stage: '第 2 段轉錄',
  });
  assert.equal(err.code, 'SESSION_EXPIRED');
  assert.ok(err.whatHappened.includes('過期'));
  assert.ok(err.suggestedAction.includes('重新上傳'));
});

test('honest ETA handles zero countdown, active segment exceeding average, and post-analysis stage refinement', () => {
  // 1. 倒數歸零仍有工作 -> 顯示「比預期久，仍在處理中…」
  assert.equal(formatRemainingTimeZh(0, true), '比預期久，仍在處理中…');
  assert.equal(formatRemainingTimeZh(0, false), '即將完成');

  // 2. 目前正在處理的段落若已超過平均（例如平均 20 秒，目前已跑 25 秒），該段不再算入整段平均
  // 剩餘 3 段（1 進行中 + 2 等待中）-> 進行中貢獻 0，只剩 2 * 20 = 40 秒
  assert.equal(estimateRemainingSeconds([20_000], 3, 25_000), 40);
  // 若只剩最後 1 段且已超過平均 -> 回傳 0，觸發「比預期久，仍在處理中…」
  assert.equal(estimateRemainingSeconds([20_000], 1, 25_000), 0);
  // 若目前正在處理的段落尚未超過平均（已跑 5 秒）-> 20 - 5 = 15 秒 + 2 * 20 = 55 秒
  assert.equal(estimateRemainingSeconds([20_000], 3, 5_000), 55);

  // 3. 後續階段預估：預設約 3 分鐘，完成階段後用實際耗時修正
  assert.equal(
    formatPostAnalysisEstimateZh(['summary', 'quiz', 'critical'], {}),
    '之後還需要整理重點、出題與批判性思考，預估約 3 分鐘',
  );
  // 重點整理實際花了 30 秒，剩餘出題與批判性思考（2 階段）改以 30 秒/階段估算 -> 60 秒（約 1 分鐘）
  assert.equal(
    estimatePostAnalysisRemainingSeconds(['quiz', 'critical'], { summary: 30_000 }),
    60,
  );
  assert.equal(
    formatPostAnalysisEstimateZh(['quiz', 'critical'], { summary: 30_000 }),
    '之後還需要出題與批判性思考，預估約 1 分鐘',
  );
  // 出題實際花了 50 秒，平均實測 (30 + 50)/2 = 40 秒，最後剩批判性思考 -> 約 40 秒
  assert.equal(
    formatPostAnalysisEstimateZh(['critical'], { summary: 30_000, quiz: 50_000 }),
    '之後還需要批判性思考，預估約 40 秒',
  );
  assert.equal(formatPostAnalysisEstimateZh([], { summary: 30_000 }), null);
});

test('ENOENT / FFMPEG_MISSING error mapping and health warning message work accurately', () => {
  const err = mapErrorToPlainChinese({
    status: 500,
    code: 'FFMPEG_MISSING',
    message: 'spawn ffprobe ENOENT',
    stage: '解析音檔時間長度',
  });
  assert.equal(err.code, 'FFMPEG_MISSING');
  assert.ok(err.whatHappened.includes('缺少音訊處理工具'));
  assert.ok(!err.whatHappened.includes('音檔格式'));

  assert.equal(
    buildHealthWarningMessage({ ffmpeg: true, ffprobe: true, hasApiKey: true }),
    null,
  );
  const warn = buildHealthWarningMessage({ ffmpeg: false, ffprobe: true, hasApiKey: false });
  assert.ok(warn);
  assert.equal(warn.missingItems.length, 2);
  assert.ok(warn.message.includes('ffmpeg'));
  assert.ok(warn.message.includes('GEMINI_API_KEY'));
});
