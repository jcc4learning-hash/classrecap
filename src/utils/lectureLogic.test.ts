import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSegmentPlan,
  calculateQuizStats,
  calculateUploadChunks,
  estimateRemainingSeconds,
  formatRemainingTimeZh,
  gradeObjectiveQuestion,
  groupUtterancesByTopic,
  mapErrorToPlainChinese,
  mergeSegmentTranscripts,
  normalizeSegmentUtterances,
  secondsToHms,
  splitSegmentIntoSubRanges,
} from './lectureLogic';
import type { QuizQuestion, SegmentTask } from '../types/lecture';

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
