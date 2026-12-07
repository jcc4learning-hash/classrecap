export interface PlainErrorDetail {
  whatHappened: string;
  possibleCause: string;
  suggestedAction: string;
  code: string;
  timestamp: string;
  segmentRange?: string;
  rawMessage?: string;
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
  | 'completed'
  | 'partial_failed'
  | 'failed';

export interface AnalysisBasis {
  summaryCompletedSegments?: number;
  quizCompletedSegments?: number;
  criticalThinkingCompletedSegments?: number;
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
  error?: PlainErrorDetail;
  isDemo?: boolean;
}

export interface TopicGroup {
  topic: string;
  startSeconds: number;
  utterances: TranscriptUtterance[];
}
