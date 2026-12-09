export type QuotaErrorKind = 'per_minute' | 'per_day' | 'spend_cap' | 'unknown_quota';

export interface PlainErrorQuotaInfo {
  kind: QuotaErrorKind;
  retryAfterSeconds?: number;
  resumeAtMs?: number;
  quotaId?: string;
  rawHint?: string;
}

export type ModelPurpose = 'transcription' | 'analysis';

export interface PlainErrorDetail {
  whatHappened: string;
  possibleCause: string;
  suggestedAction: string;
  code: string;
  timestamp: string;
  segmentRange?: string;
  rawMessage?: string;
  quota?: PlainErrorQuotaInfo;
  unsupportedFeature?: string;
  modelResetTarget?: ModelPurpose | 'both';
}

export interface TranscriptUtterance {
  id: string;
  startSeconds: number;
  speaker: string;
  text: string;
  topic: string;
  segmentIndex: number;
}

export type SegmentStatus = 'pending' | 'processing' | 'done' | 'failed';

export interface SegmentTask {
  index: number;
  startSeconds: number;
  endSeconds: number;
  fetchStartSeconds: number;
  fetchEndSeconds: number;
  status: SegmentStatus;
  durationMs?: number;
  modelUsed?: string;
  error?: PlainErrorDetail;
  utterances: TranscriptUtterance[];
}

export interface OutlineItem {
  topic: string;
  startSeconds: number;
  summary: string;
}

export interface KeyPointItem {
  point: string;
  startSeconds: number;
}

export interface GlossaryItem {
  term: string;
  definition: string;
  startSeconds: number;
}

export interface TeacherReminderItem {
  text: string;
  category: string;
  startSeconds: number;
}

export interface ActionItem {
  task: string;
  deadline?: string;
  startSeconds: number;
}

export interface SummaryData {
  oneSentenceSummary: string;
  outline: OutlineItem[];
  keyPoints: KeyPointItem[];
  glossary: GlossaryItem[];
  teacherReminders: TeacherReminderItem[];
  actionItems: ActionItem[];
  generatedAt: number;
}

export type QuestionType =
  | 'single_choice'
  | 'multiple_choice'
  | 'fill_blank'
  | 'short_answer'
  | 'scenario';

export type QuizDifficulty = '基礎' | '進階' | '困難';

export interface QuizQuestion {
  id: string;
  type: QuestionType;
  difficulty: QuizDifficulty;
  conceptTag: string;
  question: string;
  options?: string[];
  correctAnswer: string | string[];
  explanation: string;
  startSeconds: number;
}

export interface QuizAttempt {
  questionId: string;
  userAnswer: string | string[];
  isCorrect: boolean;
  score?: number;
  aiFeedback?: string;
  answeredAt: number;
}

export interface FlashcardItem {
  id: string;
  front: string;
  back: string;
  conceptTag: string;
  startSeconds: number;
}

export interface QuizState {
  count: number;
  difficulty: QuizDifficulty;
  questions: QuizQuestion[];
  flashcards: FlashcardItem[];
  attempts: Record<string, QuizAttempt>;
  wrongIds: string[];
  generatedAt: number;
}

export interface CriticalThinkingData {
  assumptions: {
    statement: string;
    implicitAssumption: string;
    startSeconds: number;
    quote: string;
  }[];
  counterpoints: {
    mainClaim: string;
    counterpoint: string;
    schoolOrAngle: string;
    startSeconds: number;
    quote: string;
    uncertaintyNote?: string;
  }[];
  evidenceChecks: {
    claim: string;
    status: '有實證支持' | '經驗談或主張' | '具爭議需查證';
    note: string;
    startSeconds: number;
    quote: string;
  }[];
  blindSpots: {
    concept: string;
    limitation: string;
    inapplicableContext: string;
    startSeconds: number;
  }[];
  crossDomainLinks: {
    concept: string;
    targetDomain: string;
    realWorldCase: string;
    startSeconds: number;
  }[];
  socraticQuestions: {
    id: string;
    level: '基礎思辨' | '進階推論' | '深層批判';
    question: string;
    hint: string;
    startSeconds: number;
    userResponse?: string;
    aiFeedback?: string;
  }[];
  honestyDisclaimer: string;
  generatedAt: number;
}

export type SessionStatus =
  | 'idle'
  | 'uploading'
  | 'polling'
  | 'transcribing'
  | 'summarizing'
  | 'quizzing'
  | 'critical'
  | 'paused_quota'
  | 'completed'
  | 'partial_failed'
  | 'failed';

export type InterruptedKind = 'transcribing' | 'analysis' | 'upload';

export interface InterruptedInfo {
  kind: InterruptedKind;
  doneCount: number;
  remainingCount: number;
  totalCount: number;
  interruptedAt: number;
  pausedAnalysisStage?: 'summarizing' | 'quizzing' | 'critical';
}

export interface QuotaPauseInfo {
  kind: QuotaErrorKind;
  since: number;
  resumeAtMs?: number;
  reason: string;
  pausedStage?: 'transcribing' | 'summarizing' | 'quizzing' | 'critical';
  error?: PlainErrorDetail;
}

export interface AnalysisBasis {
  summaryCompletedSegments?: number;
  quizCompletedSegments?: number;
  criticalThinkingCompletedSegments?: number;
}

export interface LectureSource {
  type: 'upload' | 'podcast_url' | 'youtube';
  url?: string;
  feedTitle?: string;
  episodeTitle?: string;
  publishedAt?: string;
  videoId?: string;
  channelTitle?: string;
  thumbnailUrl?: string;
  embedDisabled?: boolean;
}

export interface ResolvedEpisode {
  id: string;
  title: string;
  audioUrl: string;
  publishedAt?: string;
  durationSeconds?: number;
  sizeBytes?: number;
  mimeType?: string;
}

export interface ResolvedSourceResult {
  kind: 'direct_audio' | 'rss' | 'apple_podcasts' | 'youtube' | 'unsupported';
  title: string;
  sourceHost: string;
  feedTitle?: string;
  episodes?: ResolvedEpisode[];
  audioUrl?: string;
  durationSeconds?: number;
  sizeBytes?: number;
  mimeType?: string;
  videoId?: string;
  channelTitle?: string;
  thumbnailUrl?: string;
  canonicalUrl?: string;
  unsupportedReason?: string;
  unsupportedSuggestion?: string;
  selectedEpisodeId?: string;
}

export interface LectureSession {
  id: string;
  title: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  durationSeconds: number;
  createdAt: number;
  updatedAt: number;
  serverSessionId?: string;
  source?: LectureSource;
  testModeOnlyFirst5Min?: boolean;
  processingStrategy: string;
  status: SessionStatus;
  stageLabel: string;
  uploadPercent: number;
  segments: SegmentTask[];
  transcript: TranscriptUtterance[];
  summary?: SummaryData;
  quiz?: QuizState;
  criticalThinking?: CriticalThinkingData;
  analysisBasis?: AnalysisBasis;
  quotaPause?: QuotaPauseInfo;
  interruptedInfo?: InterruptedInfo;
  lastPerDayQuotaPause?: {
    since: number;
    resumeAtMs?: number;
  };
  /** @deprecated 已拆分為 transcriptionModelOverride 與 analysisModelOverride，僅保留供舊紀錄自動遷移 */
  modelOverride?: string;
  transcriptionModelOverride?: string;
  analysisModelOverride?: string;
  error?: PlainErrorDetail;
  isDemo?: boolean;
}

export interface TopicGroup {
  topic: string;
  startSeconds: number;
  utterances: TranscriptUtterance[];
}
