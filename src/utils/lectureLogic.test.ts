import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAnalysisContext,
  buildHealthWarningMessage,
  buildQuotaPauseInfo,
  buildSegmentJobDedupKey,
  buildSegmentPlan,
  buildYoutubeWatchAtUrl,
  calculateQuizStats,
  calculateUploadChunks,
  classifyQuotaError,
  classifySourceUrl,
  computeYoutubeQuotaSummary,
  countCompletedSegments,
  detectAbsoluteYoutubeTimestamps,
  detectInterruptedSession,
  detectUnsupportedModelFeature,
  estimatePostAnalysisRemainingSeconds,
  estimateRemainingSeconds,
  evaluateQuotaPauseState,
  executeSegmentQueue,
  formatPostAnalysisEstimateZh,
  formatRemainingTimeZh,
  formatTaiwanDateTimeZh,
  formatTranscriptMarkdown,
  formatTranscriptSrt,
  formatTranscriptTxt,
  getAnalysisStaleness,
  getNextPacificMidnightMs,
  getTaiwanDateKey,
  gradeObjectiveQuestion,
  groupUtterancesByTopic,
  isAudioDurationMismatch,
  isBlockedHostname,
  isExpiredByAge,
  isPausableQuotaCode,
  isPrivateOrReservedIp,
  mapErrorToPlainChinese,
  mergeSegmentTranscripts,
  migrateSessionModelOverrides,
  normalizeSegmentUtterances,
  normalizeYoutubeSegmentUtterances,
  parseAllowedModelsList,
  parseItunesDuration,
  parsePodcastRssXml,
  parseSimulateQuotaParam,
  parseYoutubeUrl,
  recoverInterruptedSession,
  resolveAllowedModel,
  secondsToHms,
  shouldWarnBeforeQuotaResume,
  splitSegmentIntoSubRanges,
} from './lectureLogic';
import { MODEL_PRESETS } from '../config/models';
import {
  HtmlAudioController,
  YouTubeController,
  type AudioElementLike,
  type YouTubePlayerLike,
} from './playerController';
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
  assert.equal(err.code, 'QUOTA_UNKNOWN');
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

test('classifySourceUrl and parseYoutubeUrl identify direct audio, Apple Podcasts, YouTube single videos, and reject playlists/channels/Spotify/private IPs', () => {
  const direct = classifySourceUrl('https://cdn.example.edu/lectures/week1.mp3?token=1');
  assert.equal(direct.kind, 'direct_audio');

  const apple = classifySourceUrl('https://podcasts.apple.com/tw/podcast/sample-show/id123456789?i=100060000');
  assert.equal(apple.kind, 'apple_podcasts');
  if (apple.kind === 'apple_podcasts') {
    assert.equal(apple.podcastId, '123456789');
    assert.equal(apple.episodeId, '100060000');
  }

  const spotify = classifySourceUrl('https://open.spotify.com/episode/5abc');
  assert.equal(spotify.kind, 'unsupported');

  const ytWatch = parseYoutubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s');
  assert.equal(ytWatch.ok, true);
  if (ytWatch.ok) {
    assert.equal(ytWatch.videoId, 'dQw4w9WgXcQ');
    assert.equal(ytWatch.canonicalUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  }

  const ytShort = parseYoutubeUrl('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(ytShort.ok, true);
  const ytLive = parseYoutubeUrl('https://www.youtube.com/live/dQw4w9WgXcQ?si=xyz');
  assert.equal(ytLive.ok, true);
  const ytShorts = parseYoutubeUrl('https://youtube.com/shorts/dQw4w9WgXcQ');
  assert.equal(ytShorts.ok, true);

  const ytPlaylist = classifySourceUrl('https://www.youtube.com/playlist?list=PL123456');
  assert.equal(ytPlaylist.kind, 'unsupported');
  if (ytPlaylist.kind === 'unsupported') {
    assert.equal(ytPlaylist.reason, '請貼單一影片連結');
  }

  const ytChannel = classifySourceUrl('https://www.youtube.com/@SomeChannel');
  assert.equal(ytChannel.kind, 'unsupported');
  if (ytChannel.kind === 'unsupported') {
    assert.equal(ytChannel.reason, '請貼單一影片連結');
  }

  assert.equal(classifySourceUrl('ftp://example.com/a.mp3').kind, 'invalid_url');
  assert.equal(classifySourceUrl('http://127.0.0.1/audio.mp3').kind, 'blocked_private');
  assert.equal(classifySourceUrl('http://169.254.169.254/latest/meta-data/').kind, 'blocked_private');
  assert.equal(buildYoutubeWatchAtUrl('dQw4w9WgXcQ', 125.9), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=125s');
});

test('isPrivateOrReservedIp blocks IPv4 private/reserved, IPv6 loopback/ULA/link-local, IPv4-mapped IPv6, and allows public IPs', () => {
  const blocked = [
    '127.0.0.1',
    '10.0.0.5',
    '172.16.4.2',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456:789a::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
  ];
  for (const ip of blocked) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Expected ${ip} to be blocked`);
  }

  assert.equal(isBlockedHostname('localhost'), true);
  assert.equal(isBlockedHostname('metadata.google.internal'), true);

  const allowed = ['8.8.8.8', '1.1.1.1', '142.250.190.46', '2606:4700:4700::1111'];
  for (const ip of allowed) {
    assert.equal(isPrivateOrReservedIp(ip), false, `Expected ${ip} to be allowed`);
  }
});

test('parseItunesDuration and parsePodcastRssXml handle formats, CDATA, XML entities, and missing enclosures', () => {
  assert.equal(parseItunesDuration('1:02:03'), 3723);
  assert.equal(parseItunesDuration('3723'), 3723);
  assert.equal(parseItunesDuration('62:03'), 3723);
  assert.equal(parseItunesDuration('bad'), undefined);

  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
    <channel>
      <title><![CDATA[台灣科學Podcast]]></title>
      <item>
        <title>EP1 &amp; 導論</title>
        <pubDate>Mon, 01 Dec 2025 10:00:00 GMT</pubDate>
        <itunes:duration>1:02:03</itunes:duration>
        <enclosure url="https://cdn.example.com/ep1.mp3" length="12345678" type="audio/mpeg" />
      </item>
      <item>
        <title>EP2 無音訊附件</title>
      </item>
      <item>
        <title>EP3 相對路徑</title>
        <itunes:duration>62:03</itunes:duration>
        <enclosure url="/audio/ep3.m4a" type="audio/mp4" />
      </item>
    </channel>
  </rss>`;

  const parsed = parsePodcastRssXml(sampleXml, 'https://podcast.example.com/feed.xml');
  assert.equal(parsed.feedTitle, '台灣科學Podcast');
  assert.equal(parsed.episodes.length, 2);
  assert.equal(parsed.episodes[0].title, 'EP1 & 導論');
  assert.equal(parsed.episodes[0].durationSeconds, 3723);
  assert.equal(parsed.episodes[0].sizeBytes, 12345678);
  assert.equal(parsed.episodes[1].audioUrl, 'https://podcast.example.com/audio/ep3.m4a');
  assert.equal(parsed.episodes[1].durationSeconds, 3723);

  assert.throws(
    () => parsePodcastRssXml('<rss><channel><title>Empty</title></channel></rss>', 'https://example.com/rss'),
    /NO_AUDIO_ENCLOSURE/,
  );
  assert.throws(
    () => parsePodcastRssXml('<html><body>Login</body></html>', 'https://example.com'),
    /RSS_PARSE_ERROR/,
  );
});

test('YouTube timestamp safeguard distinguishes absolute vs relative model timestamps', () => {
  // 段落在 600–1200 秒，若模型誤回傳 605, 720, 1180 -> 判斷為絕對時間並扣除 600
  assert.equal(detectAbsoluteYoutubeTimestamps([605, 720, 1180], 585, 1215), true);
  // 若模型正確回傳相對時間 5, 120, 580 -> 不扣減，直接加上 fetchStartSeconds
  assert.equal(detectAbsoluteYoutubeTimestamps([5, 120, 580], 585, 1215), false);

  const absNormalized = normalizeYoutubeSegmentUtterances(
    [
      { startSeconds: 610, speaker: '講者', topic: '中段', text: '絕對時間第一句' },
      { startSeconds: 900, speaker: '講者', topic: '中段', text: '絕對時間第二句' },
    ],
    585,
    1215,
    1,
  );
  assert.equal(absNormalized[0].startSeconds, 610);
  assert.equal(absNormalized[1].startSeconds, 900);

  const relNormalized = normalizeYoutubeSegmentUtterances(
    [
      { startSeconds: 25, speaker: '講者', topic: '中段', text: '相對時間第一句' },
      { startSeconds: 315, speaker: '講者', topic: '中段', text: '相對時間第二句' },
    ],
    585,
    1215,
    1,
  );
  assert.equal(relNormalized[0].startSeconds, 610);
  assert.equal(relNormalized[1].startSeconds, 900);
});

test('Taiwan quota date key resets at Asia/Taipei 00:00 and transcript exports include source URL', () => {
  // 2026-01-10 15:59 UTC = 2026-01-10 23:59 台灣時間
  const beforeMidnightTw = Date.UTC(2026, 0, 10, 15, 59, 0);
  // 2026-01-10 16:01 UTC = 2026-01-11 00:01 台灣時間
  const afterMidnightTw = Date.UTC(2026, 0, 10, 16, 1, 0);
  assert.equal(getTaiwanDateKey(beforeMidnightTw), '2026-01-10');
  assert.equal(getTaiwanDateKey(afterMidnightTw), '2026-01-11');

  const quota = computeYoutubeQuotaSummary(7 * 3600, 5400);
  assert.equal(quota.exceedsAfterVideo, true);
  assert.equal(quota.videoDurationText, '1 小時 30 分');

  const sampleSession: Pick<LectureSession, 'title' | 'durationSeconds' | 'source' | 'transcript'> = {
    title: '深度學習公開課',
    durationSeconds: 120,
    source: {
      type: 'youtube',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      videoId: 'dQw4w9WgXcQ',
      channelTitle: 'AI 學院',
      episodeTitle: '深度學習公開課',
    },
    transcript: [
      { id: 'u1', segmentIndex: 0, startSeconds: 12, speaker: '講者', topic: '開場', text: '歡迎來到課程' },
    ],
  };

  assert.ok(formatTranscriptTxt(sampleSession).includes('https://www.youtube.com/watch?v=dQw4w9WgXcQ'));
  assert.ok(formatTranscriptMarkdown(sampleSession).includes('https://www.youtube.com/watch?v=dQw4w9WgXcQ'));
  const srt = formatTranscriptSrt(sampleSession);
  assert.ok(srt.includes('https://www.youtube.com/watch?v=dQw4w9WgXcQ'));
  assert.ok(srt.includes('00:00:12,000 -->'));
});

test('HtmlAudioController and YouTubeController implement PlayerController seek and onTimeUpdate', async () => {
  // 1. HtmlAudioController with fake AudioElementLike
  const listeners = new Map<string, Set<() => void>>();
  const fakeAudio: AudioElementLike = {
    currentTime: 0,
    playbackRate: 1,
    duration: 300,
    paused: true,
    play() {
      this.paused = false;
      listeners.get('play')?.forEach((fn) => fn());
    },
    pause() {
      this.paused = true;
      listeners.get('pause')?.forEach((fn) => fn());
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };

  const audioCtrl = new HtmlAudioController(fakeAudio);
  const audioUpdates: number[] = [];
  const unsubAudio = audioCtrl.onTimeUpdate((s) => audioUpdates.push(s));
  audioCtrl.seek(45);
  assert.equal(fakeAudio.currentTime, 45);
  assert.equal(audioCtrl.getCurrentTime(), 45);
  fakeAudio.currentTime = 52;
  listeners.get('timeupdate')?.forEach((fn) => fn());
  assert.deepEqual(audioUpdates, [45, 52]);
  unsubAudio();
  audioCtrl.destroy();

  // 2. YouTubeController with fake YT Player + polling
  let ytTime = 0;
  let seekedTo = -1;
  let rateSet = 1;
  const fakeYt: YouTubePlayerLike = {
    seekTo(sec) {
      seekedTo = sec;
      ytTime = sec;
    },
    playVideo() {},
    pauseVideo() {},
    getCurrentTime() {
      return ytTime;
    },
    setPlaybackRate(r) {
      rateSet = r;
    },
    getAvailablePlaybackRates() {
      return [0.5, 1, 1.5, 2];
    },
    getDuration() {
      return 1800;
    },
  };

  const ytCtrl = new YouTubeController(fakeYt, { pollIntervalMs: 50 });
  const ytUpdates: number[] = [];
  const unsubYt = ytCtrl.onTimeUpdate((s) => ytUpdates.push(s));
  ytCtrl.seek(120);
  assert.equal(seekedTo, 120);
  assert.equal(ytCtrl.getCurrentTime(), 120);
  ytCtrl.setRate(1.5);
  assert.equal(rateSet, 1.5);

  ytTime = 123;
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(ytUpdates.includes(120));
  assert.ok(ytUpdates.includes(123));
  unsubYt();
  ytCtrl.destroy();
});

test('classifyQuotaError classifies QuotaFailure, RetryInfo, plain text, spend cap, and unknown 429 fixtures accurately', () => {
  // 1. QuotaFailure.violations[].quotaId (per_day)
  const errPerDay = {
    status: 429,
    message: 'Quota exceeded for quota metric Generate Requests Per Day',
    details: [
      {
        '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
        violations: [
          {
            quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
            quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
          },
        ],
      },
    ],
  };
  const c1 = classifyQuotaError(errPerDay);
  assert.ok(c1);
  assert.equal(c1.kind, 'per_day');
  assert.equal(c1.quotaId, 'GenerateRequestsPerDayPerProjectPerModel-FreeTier');

  // 2. RetryInfo.retryDelay: '37s' (< 120s -> per_minute)
  const errRetryInfo = {
    status: 429,
    message: 'RESOURCE_EXHAUSTED',
    details: [
      {
        '@type': 'type.googleapis.com/google.rpc.RetryInfo',
        retryDelay: '37s',
      },
    ],
  };
  const c2 = classifyQuotaError(errRetryInfo);
  assert.ok(c2);
  assert.equal(c2.kind, 'per_minute');
  assert.equal(c2.retryAfterSeconds, 37);

  // 3. Plain text message without details (per_minute)
  const errPlainPerMinute = {
    status: 429,
    message: 'Rate limit exceeded: too many tokens per minute (TPM).',
  };
  const c3 = classifyQuotaError(errPlainPerMinute);
  assert.ok(c3);
  assert.equal(c3.kind, 'per_minute');

  // 4. Spend cap message (spend_cap)
  const errSpendCap = {
    status: 429,
    message: 'Project billing spend cap has been reached. Please adjust your budget.',
  };
  const c4 = classifyQuotaError(errSpendCap);
  assert.ok(c4);
  assert.equal(c4.kind, 'spend_cap');

  // 5. Unknown 429 with no kind clues (unknown_quota)
  const errUnknown429 = {
    status: 429,
    message: 'RESOURCE_EXHAUSTED',
  };
  const c5 = classifyQuotaError(errUnknown429);
  assert.ok(c5);
  assert.equal(c5.kind, 'unknown_quota');

  // Non-quota 500 error -> null
  assert.equal(classifyQuotaError({ status: 500, message: 'Internal Server Error' }), null);
});

test('getNextPacificMidnightMs converts DST winter (PST -> 16:00) and summer (PDT -> 15:00) to Taiwan time accurately', () => {
  // Winter (2026-12-08 10:00 UTC = 2026-12-08 02:00 PST in LA):
  // Next Pacific midnight is 2026-12-09 00:00 PST = 2026-12-09 08:00 UTC = 2026-12-09 16:00 Asia/Taipei
  const winterUtc = Date.UTC(2026, 11, 8, 10, 0, 0);
  const nextWinterMidnight = getNextPacificMidnightMs(winterUtc);
  assert.equal(formatTaiwanDateTimeZh(nextWinterMidnight), '2026/12/09 16:00');

  // Summer (2026-07-01 10:00 UTC = 2026-07-01 03:00 PDT in LA):
  // Next Pacific midnight is 2026-07-02 00:00 PDT = 2026-07-02 07:00 UTC = 2026-07-02 15:00 Asia/Taipei
  const summerUtc = Date.UTC(2026, 6, 1, 10, 0, 0);
  const nextSummerMidnight = getNextPacificMidnightMs(summerUtc);
  assert.equal(formatTaiwanDateTimeZh(nextSummerMidnight), '2026/07/02 15:00');

  // Boundary crossing right around LA midnight on 2026-12-08:
  // 2026-12-08 07:59:00 UTC = 2026-12-07 23:59 PST -> next midnight is 2026-12-08 00:00 PST (= 2026/12/08 16:00 TW)
  const beforeLaMidnight = Date.UTC(2026, 11, 8, 7, 59, 0);
  assert.equal(formatTaiwanDateTimeZh(getNextPacificMidnightMs(beforeLaMidnight)), '2026/12/08 16:00');

  // 2026-12-08 08:01:00 UTC = 2026-12-08 00:01 PST -> next midnight is 2026-12-09 00:00 PST (= 2026/12/09 16:00 TW)
  const afterLaMidnight = Date.UTC(2026, 11, 8, 8, 1, 0);
  assert.equal(formatTaiwanDateTimeZh(getNextPacificMidnightMs(afterLaMidnight)), '2026/12/09 16:00');
});

test('executeSegmentQueue halts immediately on QUOTA_PER_DAY, preserves done segments, and keeps failing/later segments pending', async () => {
  const segments = buildSegmentPlan(3600, 600, 15); // 6 segments (0..5)
  assert.equal(segments.length, 6);

  const calledIndices: number[] = [];
  const result = await executeSegmentQueue(
    segments,
    [0, 1, 2, 3, 4, 5],
    {
      async transcribeSegment(seg) {
        calledIndices.push(seg.index);
        if (seg.index === 3) {
          throw new Error('DAILY_QUOTA_HIT');
        }
        return {
          durationMs: 1200,
          modelUsed: 'gemini-4-hydrogen',
          utterances: [
            {
              id: `u-${seg.index}`,
              startSeconds: seg.startSeconds + 10,
              speaker: '老師',
              text: `第 ${seg.index + 1} 段逐字稿內容`,
              topic: '主題',
              segmentIndex: seg.index,
            },
          ],
        };
      },
    },
    (err, idx) => {
      if ((err as Error).message === 'DAILY_QUOTA_HIT') {
        return mapErrorToPlainChinese({
          status: 429,
          code: 'QUOTA_PER_DAY',
          message: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
          stage: '轉錄',
          segmentRange: `第 ${idx + 1} 段`,
        });
      }
      return mapErrorToPlainChinese({ message: (err as Error).message });
    },
  );

  // 只呼叫到第 4 段（index 3），第 5、6 段絕不被呼叫
  assert.deepEqual(calledIndices, [0, 1, 2, 3]);
  assert.ok(result.pausedQuota);
  assert.equal(result.pausedQuota.kind, 'per_day');
  assert.equal(result.pausedQuota.failedSegmentIndex, 3);

  // 前 3 段為 done，第 4 段與之後全部保持 pending（而非 failed）
  assert.equal(result.segments[0].status, 'done');
  assert.equal(result.segments[1].status, 'done');
  assert.equal(result.segments[2].status, 'done');
  assert.equal(result.segments[3].status, 'pending');
  assert.equal(result.segments[4].status, 'pending');
  assert.equal(result.segments[5].status, 'pending');
  assert.equal(result.transcript.length, 3);
});

test('evaluateQuotaPauseState and shouldWarnBeforeQuotaResume handle pre-recovery warning and post-recovery resumption', () => {
  const pausedAt = Date.UTC(2026, 11, 8, 10, 0, 0);
  const plainPerDay = mapErrorToPlainChinese({
    status: 429,
    code: 'QUOTA_PER_DAY',
    message: 'PerDay quota exhausted',
    nowMs: pausedAt,
  });
  const pauseInfo = buildQuotaPauseInfo(plainPerDay, 'transcribing', pausedAt);
  assert.equal(pauseInfo.kind, 'per_day');
  assert.ok(typeof pauseInfo.resumeAtMs === 'number');

  // 恢復時間前 1 小時：不可無警告繼續，應顯示事前提醒
  const beforeRecovery = pauseInfo.resumeAtMs! - 3600_000;
  const evalBefore = evaluateQuotaPauseState(pauseInfo, beforeRecovery);
  assert.equal(evalBefore.isPaused, true);
  assert.equal(evalBefore.isRecoveryTimeReached, false);
  assert.equal(evalBefore.canResumeWithoutWarning, false);

  const preflightBefore = shouldWarnBeforeQuotaResume(
    {
      quotaPause: pauseInfo,
      lastPerDayQuotaPause: { since: pauseInfo.since, resumeAtMs: pauseInfo.resumeAtMs },
    },
    beforeRecovery,
  );
  assert.equal(preflightBefore.shouldWarn, true);

  // 跨過恢復時間後（隔天）：顯示額度應已恢復，且不再顯示事前提醒
  const afterRecovery = pauseInfo.resumeAtMs! + 60_000;
  const evalAfter = evaluateQuotaPauseState(pauseInfo, afterRecovery);
  assert.equal(evalAfter.isPaused, true);
  assert.equal(evalAfter.isRecoveryTimeReached, true);
  assert.equal(evalAfter.canResumeWithoutWarning, true);

  const preflightAfter = shouldWarnBeforeQuotaResume(
    {
      quotaPause: pauseInfo,
      lastPerDayQuotaPause: { since: pauseInfo.since, resumeAtMs: pauseInfo.resumeAtMs },
    },
    afterRecovery,
  );
  assert.equal(preflightAfter.shouldWarn, false);
});

test('detectInterruptedSession identifies processing/pending transcribing, post-analysis, and upload interruptions while excluding terminal/paused/active runs', () => {
  const baseSegments: SegmentTask[] = [
    { index: 0, startSeconds: 0, endSeconds: 600, fetchStartSeconds: 0, fetchEndSeconds: 615, status: 'done', utterances: [] },
    { index: 1, startSeconds: 600, endSeconds: 1200, fetchStartSeconds: 585, fetchEndSeconds: 1215, status: 'processing', utterances: [] },
    { index: 2, startSeconds: 1200, endSeconds: 1800, fetchStartSeconds: 1185, fetchEndSeconds: 1800, status: 'pending', utterances: [] },
  ];

  const makeSession = (
    overrides: Partial<LectureSession>,
  ): LectureSession => ({
    id: 'lec-int-1',
    title: '測試中斷課程',
    fileName: 'test.mp3',
    fileSize: 1024,
    mimeType: 'audio/mpeg',
    durationSeconds: 1800,
    createdAt: 1,
    updatedAt: 1,
    processingStrategy: 'test',
    status: 'transcribing',
    stageLabel: '轉錄中',
    uploadPercent: 100,
    segments: baseSegments,
    transcript: [],
    ...overrides,
  });

  // 1. 有片段處於 processing -> kind: 'transcribing'
  const r1 = detectInterruptedSession(makeSession({}), false);
  assert.equal(r1.interrupted, true);
  if (r1.interrupted) {
    assert.equal(r1.kind, 'transcribing');
    assert.equal(r1.doneCount, 1);
    assert.equal(r1.remainingCount, 2);
  }

  // 2. status 為 transcribing、無 processing 但仍有 pending -> kind: 'transcribing'
  const r2 = detectInterruptedSession(
    makeSession({
      segments: [
        { ...baseSegments[0], status: 'done' },
        { ...baseSegments[1], status: 'pending' },
        { ...baseSegments[2], status: 'pending' },
      ],
    }),
    false,
  );
  assert.equal(r2.interrupted, true);
  if (r2.interrupted) {
    assert.equal(r2.kind, 'transcribing');
    assert.equal(r2.doneCount, 1);
    assert.equal(r2.remainingCount, 2);
  }

  // 3. 所有片段皆 done，但 status 在 summarizing / quizzing / critical -> kind: 'analysis'
  for (const st of ['summarizing', 'quizzing', 'critical'] as const) {
    const r3 = detectInterruptedSession(
      makeSession({
        status: st,
        segments: baseSegments.map((s) => ({ ...s, status: 'done' })),
      }),
      false,
    );
    assert.equal(r3.interrupted, true);
    if (r3.interrupted) {
      assert.equal(r3.kind, 'analysis');
      assert.equal(r3.pausedAnalysisStage, st);
      assert.equal(r3.doneCount, 3);
      assert.equal(r3.remainingCount, 0);
    }
  }

  // 4. status 為 uploading / polling -> kind: 'upload'
  for (const st of ['uploading', 'polling'] as const) {
    const r4 = detectInterruptedSession(
      makeSession({ status: st, segments: [] }),
      false,
    );
    assert.equal(r4.interrupted, true);
    if (r4.interrupted) {
      assert.equal(r4.kind, 'upload');
    }
  }

  // 5. paused_quota, completed, failed, partial_failed 與 isProcessingNow=true 不算被中斷
  for (const st of ['paused_quota', 'completed', 'failed', 'partial_failed'] as const) {
    const res = detectInterruptedSession(makeSession({ status: st }), false);
    assert.equal(res.interrupted, false);
  }
  assert.equal(detectInterruptedSession(makeSession({}), true).interrupted, false);
});

test('recoverInterruptedSession resets processing segments to pending and updates status/stageLabel', () => {
  const session: LectureSession = {
    id: 'lec-rec-1',
    title: '中斷還原測試',
    fileName: 'rec.mp3',
    fileSize: 2048,
    mimeType: 'audio/mpeg',
    durationSeconds: 1800,
    createdAt: 1,
    updatedAt: 1,
    processingStrategy: 'test',
    status: 'transcribing',
    stageLabel: '第 2 / 3 段轉錄中',
    uploadPercent: 100,
    segments: [
      { index: 0, startSeconds: 0, endSeconds: 600, fetchStartSeconds: 0, fetchEndSeconds: 615, status: 'done', utterances: [] },
      { index: 1, startSeconds: 600, endSeconds: 1200, fetchStartSeconds: 585, fetchEndSeconds: 1215, status: 'processing', utterances: [] },
      { index: 2, startSeconds: 1200, endSeconds: 1800, fetchStartSeconds: 1185, fetchEndSeconds: 1800, status: 'pending', utterances: [] },
    ],
    transcript: [],
  };

  const recovered = recoverInterruptedSession(session, false, 999999);
  assert.equal(recovered.changed, true);
  assert.equal(recovered.session.status, 'partial_failed');
  assert.equal(recovered.session.stageLabel, '上次處理被中斷（可能是關閉了頁面或電腦睡眠）');
  assert.equal(recovered.session.segments[0].status, 'done');
  assert.equal(recovered.session.segments[1].status, 'pending');
  assert.equal(recovered.session.segments[2].status, 'pending');
  assert.equal(recovered.session.interruptedInfo?.kind, 'transcribing');
  assert.equal(recovered.session.interruptedInfo?.doneCount, 1);
  assert.equal(recovered.session.interruptedInfo?.remainingCount, 2);
  assert.equal(recovered.session.interruptedInfo?.interruptedAt, 999999);

  // 已還原過（status = partial_failed）再次檢查時不會重複變更
  const secondPass = recoverInterruptedSession(recovered.session, false);
  assert.equal(secondPass.changed, false);
});

test('parseSimulateQuotaParam accepts valid simulateQuota query values and ignores invalid ones', () => {
  assert.equal(parseSimulateQuotaParam('?simulateQuota=per_day'), 'per_day');
  assert.equal(parseSimulateQuotaParam('?foo=1&simulateQuota=per_minute'), 'per_minute');
  assert.equal(parseSimulateQuotaParam('?simulateQuota=SPEND_CAP'), 'spend_cap');
  assert.equal(parseSimulateQuotaParam('?simulateQuota=unknown'), 'unknown');
  assert.equal(parseSimulateQuotaParam('?simulateQuota=bogus'), null);
  assert.equal(parseSimulateQuotaParam(''), null);
});

test('MODEL_PRESETS excludes gemini-3.5-transcribe and includes capability metadata on retained presets', () => {
  const ids = MODEL_PRESETS.map((p) => p.id);
  assert.equal(ids.includes('gemini-3.5-transcribe'), false);
  assert.equal(ids.includes('gemini-4-hydrogen'), true);
  assert.equal(ids.includes('gemini-3.1-flash-lite'), true);

  for (const preset of MODEL_PRESETS) {
    assert.ok(preset.supports);
    assert.equal(typeof preset.supports.audioFile, 'boolean');
    assert.equal(typeof preset.supports.youtube, 'boolean');
    assert.equal(typeof preset.supports.structuredJson, 'boolean');
    assert.equal(typeof preset.supports.thinking, 'boolean');
    assert.equal(typeof preset.supports.textAnalysis, 'boolean');
    assert.ok(preset.usableFor.length > 0);
  }
});

test('migrateSessionModelOverrides migrates legacy modelOverride and discards gemini-3.5-transcribe', () => {
  const makeBase = (overrides: Partial<LectureSession>): LectureSession => ({
    id: 'lec-mig-1',
    title: '模型遷移測試',
    fileName: 'test.mp3',
    fileSize: 1024,
    mimeType: 'audio/mpeg',
    durationSeconds: 600,
    createdAt: 1,
    updatedAt: 1,
    processingStrategy: 'test',
    status: 'paused_quota',
    stageLabel: '已暫停',
    uploadPercent: 100,
    segments: [],
    transcript: [],
    ...overrides,
  });

  // 1. 舊紀錄 modelOverride = gemini-3.1-flash-lite -> 同時填入 transcriptionModelOverride 與 analysisModelOverride，並清空 modelOverride
  const m1 = migrateSessionModelOverrides(
    makeBase({ modelOverride: 'gemini-3.1-flash-lite' }),
  );
  assert.equal(m1.changed, true);
  assert.equal(m1.session.modelOverride, undefined);
  assert.equal(m1.session.transcriptionModelOverride, 'gemini-3.1-flash-lite');
  assert.equal(m1.session.analysisModelOverride, 'gemini-3.1-flash-lite');

  // 2. 舊紀錄 modelOverride = gemini-3.5-transcribe -> 直接丟棄，改為預設 (undefined)
  const m2 = migrateSessionModelOverrides(
    makeBase({ modelOverride: 'gemini-3.5-transcribe' }),
  );
  assert.equal(m2.changed, true);
  assert.equal(m2.session.modelOverride, undefined);
  assert.equal(m2.session.transcriptionModelOverride, undefined);
  assert.equal(m2.session.analysisModelOverride, undefined);

  // 3. 即使已分別設定但其中一個誤選 gemini-3.5-transcribe 也會被丟棄，另一個保留
  const m3 = migrateSessionModelOverrides(
    makeBase({
      transcriptionModelOverride: 'gemini-3.5-transcribe',
      analysisModelOverride: 'gemini-3.1-flash-lite',
    }),
  );
  assert.equal(m3.changed, true);
  assert.equal(m3.session.transcriptionModelOverride, undefined);
  assert.equal(m3.session.analysisModelOverride, 'gemini-3.1-flash-lite');

  // 4. 已經乾淨的新紀錄不應再次觸發變更
  const m4 = migrateSessionModelOverrides(m1.session);
  assert.equal(m4.changed, false);
});

test('parseAllowedModelsList and resolveAllowedModel enforce MODEL_PRESETS + EXTRA_ALLOWED_MODELS whitelist', () => {
  const extra = 'gemini-3.1-pro-preview, models/custom-lab-model-v2';
  const whitelist = parseAllowedModelsList(extra);
  assert.equal(whitelist.has('gemini-4-hydrogen'), true);
  assert.equal(whitelist.has('gemini-3.1-flash-lite'), true);
  assert.equal(whitelist.has('gemini-3.1-pro-preview'), true);
  assert.equal(whitelist.has('custom-lab-model-v2'), true);
  assert.equal(whitelist.has('gemini-3.5-transcribe'), false);

  // 未傳入或空字串 -> 使用預設值
  assert.deepEqual(resolveAllowedModel(undefined, 'gemini-4-hydrogen', extra), {
    ok: true,
    model: 'gemini-4-hydrogen',
  });
  assert.deepEqual(resolveAllowedModel('   ', 'gemini-4-hydrogen', extra), {
    ok: true,
    model: 'gemini-4-hydrogen',
  });

  // 在白名單內的內建或 EXTRA 模型皆可通過
  assert.deepEqual(resolveAllowedModel('gemini-3.1-flash-lite', 'gemini-4-hydrogen', extra), {
    ok: true,
    model: 'gemini-3.1-flash-lite',
  });
  assert.deepEqual(resolveAllowedModel('models/custom-lab-model-v2', 'gemini-4-hydrogen', extra), {
    ok: true,
    model: 'custom-lab-model-v2',
  });

  // 不在清單內的模型（含已移除的 gemini-3.5-transcribe 與未核准字串）一律拒絕
  assert.deepEqual(resolveAllowedModel('gemini-3.5-transcribe', 'gemini-4-hydrogen', extra), {
    ok: false,
    requestedModel: 'gemini-3.5-transcribe',
  });
  assert.deepEqual(resolveAllowedModel('gpt-4o-mini', 'gemini-4-hydrogen', extra), {
    ok: false,
    requestedModel: 'gpt-4o-mini',
  });
  assert.deepEqual(resolveAllowedModel('../bad-path', 'gemini-4-hydrogen', extra), {
    ok: false,
    requestedModel: '../bad-path',
  });
});

test('detectUnsupportedModelFeature and mapErrorToPlainChinese produce clear Traditional Chinese guidance for model errors', () => {
  assert.equal(
    detectUnsupportedModelFeature('ThinkingConfig is not supported for this model.', 400),
    '思考模式（thinking）',
  );
  assert.equal(
    detectUnsupportedModelFeature('response_schema / JSON mode is not supported by this model', 400),
    'JSON 結構化輸出',
  );
  assert.equal(
    detectUnsupportedModelFeature('Video fileUri input is not enabled for this model', 400),
    '這種輸入格式（音訊或影片）',
  );

  const unsupportedThinking = mapErrorToPlainChinese({
    status: 400,
    message: 'ThinkingConfig is not supported for this model.',
    stage: '產生重點整理',
  });
  assert.equal(unsupportedThinking.code, 'MODEL_UNSUPPORTED_FEATURE');
  assert.ok(
    unsupportedThinking.whatHappened.includes('這個模型不支援 思考模式（thinking），請改回預設模型'),
  );

  const notAllowed = mapErrorToPlainChinese({
    status: 400,
    code: 'MODEL_NOT_ALLOWED',
    message: '這個模型不在允許清單內',
    stage: '轉錄',
  });
  assert.equal(notAllowed.code, 'MODEL_NOT_ALLOWED');
  assert.ok(notAllowed.whatHappened.includes('這個模型不在允許清單內'));
});

test('mapErrorToPlainChinese explains access code errors in plain Traditional Chinese without misreporting as GEMINI_API_KEY errors', () => {
  const required = mapErrorToPlainChinese({
    status: 401,
    code: 'ACCESS_CODE_REQUIRED',
    stage: '驗證伺服器存取密碼',
  });
  assert.equal(required.code, 'ACCESS_CODE_REQUIRED');
  assert.ok(required.whatHappened.includes('存取密碼'));
  assert.equal(required.whatHappened.includes('Gemini'), false);

  const invalid = mapErrorToPlainChinese({
    status: 401,
    code: 'ACCESS_CODE_INVALID',
    remainingAttempts: 7,
    stage: '驗證伺服器存取密碼',
  });
  assert.equal(invalid.code, 'ACCESS_CODE_INVALID');
  assert.ok(invalid.whatHappened.includes('存取密碼不正確'));
  assert.ok(invalid.whatHappened.includes('7 次'));

  const locked = mapErrorToPlainChinese({
    status: 429,
    code: 'ACCESS_LOCKED',
    retryAfterSeconds: 900,
    stage: '驗證伺服器存取密碼',
  });
  assert.equal(locked.code, 'ACCESS_LOCKED');
  assert.ok(locked.whatHappened.includes('15 分鐘'));
  assert.equal(locked.quota, undefined);

  assert.equal(
    buildHealthWarningMessage({
      ffmpeg: false,
      ffprobe: false,
      hasApiKey: false,
      accessRequired: true,
    }),
    null,
  );
});

test('classifyQuotaError avoids spend_cap false positives on billing/plan/budget/cap words and follows strict 1a->1b->1c->1d order', () => {
  // 1. Gemini 一般 429 含 "billing" 與 "plan" -> 絕不可判為 spend_cap
  const billingPlan429 = classifyQuotaError({
    status: 429,
    message: 'You exceeded your current quota, please check your plan and billing details.',
  });
  assert.ok(billingPlan429);
  assert.notEqual(billingPlan429.kind, 'spend_cap');
  assert.equal(billingPlan429.kind, 'unknown_quota');

  // 單獨出現 cap / budget / billing / plan 也絕不可判成 spend_cap
  for (const word of ['billing', 'cap', 'budget', 'plan']) {
    const singleWord429 = classifyQuotaError({
      status: 429,
      message: `Quota exceeded (${word} check required)`,
    });
    assert.ok(singleWord429);
    assert.notEqual(singleWord429.kind, 'spend_cap');
  }

  // 2. quotaId "GenerateRequestsPerDayPerProjectPerModel-FreeTier" -> per_day（即便訊息含 billing）
  const qPerDay = classifyQuotaError({
    status: 429,
    message: 'You exceeded your current quota, please check your plan and billing details.',
    details: [
      {
        '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
        violations: [
          {
            quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
            quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
          },
        ],
      },
    ],
  });
  assert.ok(qPerDay);
  assert.equal(qPerDay.kind, 'per_day');

  // 3. quotaId "GenerateContentInputTokensPerModelPerMinute-FreeTier" 或 "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" -> per_minute
  for (const id of [
    'GenerateContentInputTokensPerModelPerMinute-FreeTier',
    'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
  ]) {
    const qPerMin = classifyQuotaError({
      status: 429,
      message: 'You exceeded your current quota, please check your plan and billing details.',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: [{ quotaId: id }],
        },
      ],
    });
    assert.ok(qPerMin);
    assert.equal(qPerMin.kind, 'per_minute');
    assert.equal(qPerMin.quotaId, id);
  }

  // 4. 訊息含 "monthly spending cap exceeded" -> spend_cap
  const qSpendCap = classifyQuotaError({
    status: 429,
    message: 'RESOURCE_EXHAUSTED: monthly spending cap exceeded',
  });
  assert.ok(qSpendCap);
  assert.equal(qSpendCap.kind, 'spend_cap');

  // 5. 只有 status 429 沒其他資訊 -> unknown_quota
  const qOnly429 = classifyQuotaError({ status: 429 });
  assert.ok(qOnly429);
  assert.equal(qOnly429.kind, 'unknown_quota');
  assert.ok(qOnly429.rawHint.includes('status: 429'));

  // 6. retryDelay "30s" 且無 quotaId -> per_minute
  const qRetry30 = classifyQuotaError({
    status: 429,
    message: 'You exceeded your current quota, please check your plan and billing details.',
    details: [
      {
        '@type': 'type.googleapis.com/google.rpc.RetryInfo',
        retryDelay: '30s',
      },
    ],
  });
  assert.ok(qRetry30);
  assert.equal(qRetry30.kind, 'per_minute');
  assert.equal(qRetry30.retryAfterSeconds, 30);

  // retryDelay 120s -> per_minute; 121s -> unknown_quota
  assert.equal(
    classifyQuotaError({
      status: 429,
      details: [{ retryDelay: '120s' }],
    })?.kind,
    'per_minute',
  );
  assert.equal(
    classifyQuotaError({
      status: 429,
      details: [{ retryDelay: '121s' }],
    })?.kind,
    'unknown_quota',
  );
});

test('isPausableQuotaCode, buildQuotaPauseInfo, and mapErrorToPlainChinese support updated quota messages and unknown_quota pausing', () => {
  assert.equal(isPausableQuotaCode('QUOTA_PER_DAY'), true);
  assert.equal(isPausableQuotaCode('QUOTA_SPEND_CAP'), true);
  assert.equal(isPausableQuotaCode('QUOTA_UNKNOWN'), true);
  assert.equal(isPausableQuotaCode('QUOTA_PER_MINUTE'), false);

  const perDayErr = mapErrorToPlainChinese({
    status: 429,
    code: 'QUOTA_PER_DAY',
    message: 'PerDay quota exhausted',
  });
  assert.ok(perDayErr.possibleCause.includes('aistudio.google.com/rate-limit'));
  assert.ok(perDayErr.possibleCause.includes('台灣時間每天 16:00（夏令時間 15:00）重置'));
  assert.ok(perDayErr.quota?.rawHint?.includes('status: 429'));

  const perMinuteErr = mapErrorToPlainChinese({
    status: 429,
    details: [{ retryDelay: '30s' }],
  });
  assert.equal(perMinuteErr.code, 'QUOTA_PER_MINUTE');
  assert.ok(perMinuteErr.whatHappened.includes('請求太密集，稍等約 30 秒會自動重試。'));

  const spendCapErr = mapErrorToPlainChinese({
    status: 429,
    message: 'monthly spending cap exceeded',
  });
  assert.equal(spendCapErr.code, 'QUOTA_SPEND_CAP');
  assert.ok(spendCapErr.whatHappened.includes('已達你在 Google AI Studio 設定的花費上限，請到 Spend 頁面調整'));

  const unknownErr = mapErrorToPlainChinese({
    status: 429,
    message: 'You exceeded your current quota, please check your plan and billing details.',
  });
  assert.equal(unknownErr.code, 'QUOTA_UNKNOWN');
  assert.ok(unknownErr.whatHappened.includes('無法確定是哪一種額度，請稍後再試或切換模型'));

  const pauseInfo = buildQuotaPauseInfo(unknownErr, 'transcribing', 1_700_000_000_000);
  assert.equal(pauseInfo.kind, 'unknown_quota');
  assert.equal(pauseInfo.resumeAtMs, undefined);
});

