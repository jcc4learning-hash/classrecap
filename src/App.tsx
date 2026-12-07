import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Brain,
  FileDown,
  FileText,
  GraduationCap,
  Moon,
  Sun,
  X,
} from 'lucide-react';
import { APP_CONFIG } from './config/models';
import type {
  LectureSession,
  PlainErrorDetail,
  QuizAttempt,
  QuizDifficulty,
  QuizQuestion,
  SegmentTask,
} from './types/lecture';
import {
  estimateRemainingSeconds,
  mapErrorToPlainChinese,
  mergeSegmentTranscripts,
} from './utils/lectureLogic';
import {
  deleteSessionFromDb,
  getAudioBlobFromDb,
  getSessionFromDb,
  listSessionsFromDb,
  saveAudioBlobToDb,
  saveSessionToDb,
} from './utils/indexedDb';
import {
  createDemoLectureSession,
  createSynthesizedDemoAudioBlob,
} from './utils/demoLecture';
import {
  ApiClientError,
  critiqueSocraticApi,
  deleteServerAudioSession,
  generateCriticalThinkingApi,
  generateQuizApi,
  generateSummaryApi,
  gradeShortAnswerApi,
  transcribeSegmentApi,
  uploadAudioWithProgress,
} from './utils/apiClient';
import { AudioPlayerBar } from './components/AudioPlayerBar';
import { UploadAndProgress } from './components/UploadAndProgress';
import { TranscriptTab } from './components/TranscriptTab';
import { SummaryTab } from './components/SummaryTab';
import { QuizTab } from './components/QuizTab';
import { CriticalThinkingTab } from './components/CriticalThinkingTab';
import { PrintableReport, type PdfExportScope } from './components/PrintableReport';

type WorkspaceTab = 'transcript' | 'summary' | 'quiz' | 'critical';
type FontScale = 'sm' | 'md' | 'lg';

const FONT_SCALE_CLASS: Record<FontScale, string> = {
  sm: 'text-sm',
  md: 'text-base',
  lg: 'text-lg',
};

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('lecture_dark_mode') === '1';
    } catch {
      return false;
    }
  });
  const [fontScale, setFontScale] = useState<FontScale>(() => {
    try {
      const saved = localStorage.getItem('lecture_font_scale') as FontScale | null;
      return saved && ['sm', 'md', 'lg'].includes(saved) ? saved : 'md';
    } catch {
      return 'md';
    }
  });

  const [view, setView] = useState<'home' | 'workspace'>('home');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('transcript');

  const [history, setHistory] = useState<LectureSession[]>([]);
  const [activeSession, setActiveSession] = useState<LectureSession | null>(null);
  const [uploadError, setUploadError] = useState<PlainErrorDetail | null>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [etaSeconds, setEtaSeconds] = useState<number | null>(null);

  // 分頁按需生成狀態
  const [isGenSummary, setIsGenSummary] = useState(false);
  const [summaryError, setSummaryError] = useState<PlainErrorDetail | null>(null);
  const [isGenQuiz, setIsGenQuiz] = useState(false);
  const [quizError, setQuizError] = useState<PlainErrorDetail | null>(null);
  const [isGenCritical, setIsGenCritical] = useState(false);
  const [criticalError, setCriticalError] = useState<PlainErrorDetail | null>(null);

  // 匯出 PDF 對話框
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportScope, setExportScope] = useState<PdfExportScope>('all');

  // 共用音訊播放器狀態
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);

  const sessionRef = useRef<LectureSession | null>(null);
  sessionRef.current = activeSession;

  // 套用深色模式
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('lecture_dark_mode', darkMode ? '1' : '0');
    } catch {
      // ignore
    }
  }, [darkMode]);

  useEffect(() => {
    try {
      localStorage.setItem('lecture_font_scale', fontScale);
    } catch {
      // ignore
    }
  }, [fontScale]);

  // 處理期間防止誤關分頁
  useEffect(() => {
    if (!isProcessing) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '錄音分析正在進行中，關閉頁面可能會中斷尚未完成的片段處理。';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isProcessing]);

  // 每秒倒數更新預估剩餘時間
  useEffect(() => {
    if (!isProcessing) return;
    const timer = setInterval(() => {
      setEtaSeconds((prev) => {
        if (prev === null) return null;
        return Math.max(1, prev - 1);
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [isProcessing]);

  const refreshHistory = useCallback(async () => {
    const items = await listSessionsFromDb();
    setHistory(items);
  }, []);

  const attachAudioUrl = useCallback((blob: Blob | undefined) => {
    setAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return blob ? URL.createObjectURL(blob) : null;
    });
    setCurrentTime(0);
    setIsPlaying(false);
  }, []);

  const persistAndSetSession = useCallback(
    async (updated: LectureSession) => {
      const next = { ...updated, updatedAt: Date.now() };
      setActiveSession(next);
      sessionRef.current = next;
      await saveSessionToDb(next);
      await refreshHistory();
    },
    [refreshHistory],
  );

  const handleLoadDemo = useCallback(async () => {
    setUploadError(null);
    const demo = createDemoLectureSession();
    const existing = await getSessionFromDb(demo.id);
    const sessionToOpen = existing || demo;

    let blob = await getAudioBlobFromDb(demo.id);
    if (!blob) {
      blob = createSynthesizedDemoAudioBlob(180);
      await saveAudioBlobToDb(demo.id, blob);
    }
    if (!existing) {
      await saveSessionToDb(demo);
    }

    await refreshHistory();
    setActiveSession(sessionToOpen);
    setAudioDuration(sessionToOpen.durationSeconds);
    attachAudioUrl(blob);
    setActiveTab('transcript');
    setView('workspace');
  }, [attachAudioUrl, refreshHistory]);

  // 初次載入讀取歷史紀錄，若帶 ?autostart=1 自動進入範例工作區
  useEffect(() => {
    refreshHistory();
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      handleLoadDemo();
    }
  }, [refreshHistory, handleLoadDemo]);

  const handleOpenHistory = async (id: string) => {
    setUploadError(null);
    const found = await getSessionFromDb(id);
    if (!found) return;
    const blob = await getAudioBlobFromDb(id);
    setActiveSession(found);
    setAudioDuration(found.durationSeconds);
    attachAudioUrl(blob);
    setActiveTab('transcript');
    setView('workspace');
  };

  const handleDeleteHistory = async (id: string) => {
    await deleteSessionFromDb(id);
    if (activeSession?.id === id) {
      setActiveSession(null);
      attachAudioUrl(undefined);
      setView('home');
    }
    await refreshHistory();
  };

  const handleSeekAndPlay = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, seconds);
    setCurrentTime(Math.max(0, seconds));
    audio.play().catch(() => {});
  }, []);

  const handleTogglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  };

  const handleRateChange = (rate: number) => {
    setPlaybackRate(rate);
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  };

  const handleReattachAudio = async (file: File) => {
    if (!activeSession) return;
    await saveAudioBlobToDb(activeSession.id, file);
    attachAudioUrl(file);
  };

  // 執行指定分段列表的轉錄與後續分析流程
  const runSegmentsAndAnalysis = async (
    initialSession: LectureSession,
    targetIndices: number[],
  ) => {
    setIsProcessing(true);
    let working = { ...initialSession };

    const updateEta = (segs: SegmentTask[]) => {
      const doneDurations = segs
        .filter((s) => s.status === 'done' && typeof s.durationMs === 'number')
        .map((s) => s.durationMs!);
      const remaining = segs.filter(
        (s) => s.status === 'pending' || s.status === 'processing',
      ).length;
      setEtaSeconds(estimateRemainingSeconds(doneDurations, remaining));
    };

    updateEta(working.segments);

    for (const idx of targetIndices) {
      const seg = working.segments[idx];
      const serverSessionId = working.serverSessionId;
      if (!seg || !serverSessionId) continue;

      working = {
        ...working,
        status: 'transcribing',
        stageLabel: `第 ${idx + 1} / ${working.segments.length} 段轉錄中（Files API 輪詢就緒後轉錄）`,
        segments: working.segments.map((s) =>
          s.index === idx ? { ...s, status: 'processing', error: undefined } : s,
        ),
      };
      await persistAndSetSession(working);

      try {
        const res = await transcribeSegmentApi({
          serverSessionId,
          segmentIndex: seg.index,
          fetchStartSeconds: seg.fetchStartSeconds,
          fetchEndSeconds: seg.fetchEndSeconds,
        });

        const updatedSegments: SegmentTask[] = working.segments.map((s) =>
          s.index === idx
            ? {
                ...s,
                status: 'done',
                durationMs: res.durationMs,
                utterances: res.utterances,
                error: undefined,
              }
            : s,
        );

        working = {
          ...working,
          segments: updatedSegments,
          transcript: mergeSegmentTranscripts(updatedSegments),
        };
        await persistAndSetSession(working);
        updateEta(updatedSegments);
      } catch (err) {
        const plain =
          err instanceof ApiClientError
            ? err.plainError
            : mapErrorToPlainChinese({
                message: (err as Error)?.message,
                stage: '轉錄',
                segmentRange: `第 ${idx + 1} 段`,
              });

        const updatedSegments: SegmentTask[] = working.segments.map((s) =>
          s.index === idx ? { ...s, status: 'failed', error: plain } : s,
        );
        working = { ...working, segments: updatedSegments };
        await persistAndSetSession(working);
        updateEta(updatedSegments);
      }
    }

    const hasAnySuccess = working.segments.some((s) => s.status === 'done');
    const hasAnyFailed = working.segments.some((s) => s.status === 'failed');

    if (!hasAnySuccess || working.transcript.length === 0) {
      working = {
        ...working,
        status: 'failed',
        stageLabel: '轉錄未能成功產出內容',
      };
      await persistAndSetSession(working);
      setIsProcessing(false);
      setEtaSeconds(null);
      return;
    }

    // 若全部段落皆成功，清理伺服器端暫存音檔
    if (!hasAnyFailed && working.serverSessionId) {
      deleteServerAudioSession(working.serverSessionId);
      working = { ...working, serverSessionId: undefined };
    }

    // 依序執行：重點整理 → 模擬考題 → 批判性思考
    if (!working.summary) {
      working = { ...working, status: 'summarizing', stageLabel: '正在整理課堂重點與大綱…' };
      await persistAndSetSession(working);
      try {
        const { summary } = await generateSummaryApi(working.transcript, working.title);
        working = { ...working, summary };
        await persistAndSetSession(working);
      } catch (err) {
        if (err instanceof ApiClientError) setSummaryError(err.plainError);
      }
    }

    if (!working.quiz) {
      working = { ...working, status: 'quizzing', stageLabel: '正在生成模擬考題與記憶卡…' };
      await persistAndSetSession(working);
      try {
        const summaryText = working.summary?.oneSentenceSummary;
        const quizRes = await generateQuizApi({
          utterances: working.transcript,
          summaryText,
          title: working.title,
          count: 15,
          difficulty: '進階',
        });
        working = {
          ...working,
          quiz: {
            count: 15,
            difficulty: '進階',
            questions: quizRes.questions,
            flashcards: quizRes.flashcards,
            attempts: {},
            wrongIds: [],
            generatedAt: Date.now(),
          },
        };
        await persistAndSetSession(working);
      } catch (err) {
        if (err instanceof ApiClientError) setQuizError(err.plainError);
      }
    }

    if (!working.criticalThinking) {
      working = { ...working, status: 'critical', stageLabel: '正在產生批判性思考與提問…' };
      await persistAndSetSession(working);
      try {
        const { criticalThinking } = await generateCriticalThinkingApi(
          working.transcript,
          working.title,
        );
        working = { ...working, criticalThinking };
        await persistAndSetSession(working);
      } catch (err) {
        if (err instanceof ApiClientError) setCriticalError(err.plainError);
      }
    }

    working = {
      ...working,
      status: hasAnyFailed ? 'partial_failed' : 'completed',
      stageLabel: hasAnyFailed ? '部分片段失敗（可單獨重跑失敗片段）' : '全部分析完成',
    };
    await persistAndSetSession(working);
    setIsProcessing(false);
    setEtaSeconds(null);
  };

  // 上傳音檔主流程
  const handleSelectFile = async (file: File) => {
    setUploadError(null);
    setSummaryError(null);
    setQuizError(null);
    setCriticalError(null);

    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const allowed = APP_CONFIG.SUPPORTED_EXTENSIONS as readonly string[];
    if (!allowed.includes(ext)) {
      setUploadError(
        mapErrorToPlainChinese({
          status: 400,
          message: 'unsupported audio format',
          stage: '檢查音檔格式',
          fileNameHint: file.name,
        }),
      );
      return;
    }

    const sessionId = `lec-${Date.now()}`;
    const cleanTitle = file.name.replace(/\.[^/.]+$/, '');
    let currentSession: LectureSession = {
      id: sessionId,
      title: cleanTitle,
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || 'audio/mpeg',
      durationSeconds: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      processingStrategy:
        '伺服器端串流切段（每 10 分鐘一段、前後重疊 15 秒）＋ Gemini Files API 狀態輪詢，完成一段即存進 IndexedDB。',
      status: 'uploading',
      stageLabel: '正在上傳音檔至處理伺服器…',
      uploadPercent: 0,
      segments: [],
      transcript: [],
    };

    setIsProcessing(true);
    setEtaSeconds(null);
    setActiveSession(currentSession);
    attachAudioUrl(file);
    await saveAudioBlobToDb(sessionId, file);

    try {
      const uploadRes = await uploadAudioWithProgress(file, (pct) => {
        setActiveSession((prev) =>
          prev && prev.id === sessionId
            ? {
                ...prev,
                uploadPercent: pct,
                stageLabel:
                  pct < 100 ? `上傳音檔中（${pct}%）` : '等待音檔解析與切段就緒…',
              }
            : prev,
        );
      });

      currentSession = {
        ...currentSession,
        serverSessionId: uploadRes.serverSessionId,
        durationSeconds: uploadRes.durationSeconds,
        segments: uploadRes.segments,
        uploadPercent: 100,
        status: 'transcribing',
        stageLabel: '音檔已就緒，開始分段轉錄…',
      };
      setAudioDuration(uploadRes.durationSeconds);
      await persistAndSetSession(currentSession);

      const allIndices = uploadRes.segments.map((s) => s.index);
      await runSegmentsAndAnalysis(currentSession, allIndices);
    } catch (err) {
      const plain =
        err instanceof ApiClientError
          ? err.plainError
          : mapErrorToPlainChinese({
              message: (err as Error)?.message,
              stage: '上傳與解析音檔',
              fileNameHint: file.name,
            });
      setUploadError(plain);
      currentSession = {
        ...currentSession,
        status: 'failed',
        stageLabel: '上傳或解析失敗',
        error: plain,
      };
      await persistAndSetSession(currentSession);
      setIsProcessing(false);
    }
  };

  const handleRetryFailedSegments = async () => {
    if (!activeSession || isProcessing) return;
    const failedIndices = activeSession.segments
      .filter((s) => s.status === 'failed' || s.status === 'pending')
      .map((s) => s.index);
    if (!failedIndices.length) return;

    if (!activeSession.serverSessionId) {
      setUploadError(
        mapErrorToPlainChinese({
          status: 404,
          message: '伺服器暫存音檔已清理，請重新上傳同一音檔以補齊失敗片段。',
          stage: '重試失敗片段',
        }),
      );
      return;
    }

    await runSegmentsAndAnalysis(activeSession, failedIndices);
  };

  // 按需單獨產生重點整理
  const handleGenerateSummary = async () => {
    if (!activeSession || !activeSession.transcript.length) return;
    setIsGenSummary(true);
    setSummaryError(null);
    try {
      const { summary } = await generateSummaryApi(
        activeSession.transcript,
        activeSession.title,
      );
      await persistAndSetSession({ ...activeSession, summary });
    } catch (err) {
      const plain =
        err instanceof ApiClientError
          ? err.plainError
          : mapErrorToPlainChinese({
              message: (err as Error)?.message,
              stage: '產生重點整理',
            });
      setSummaryError(plain);
    } finally {
      setIsGenSummary(false);
    }
  };

  // 按需產生或重出模擬考題
  const handleGenerateQuiz = async (
    count: number,
    difficulty: QuizDifficulty,
    wrongTopics?: string[],
  ) => {
    if (!activeSession || !activeSession.transcript.length) return;
    setIsGenQuiz(true);
    setQuizError(null);
    try {
      const res = await generateQuizApi({
        utterances: activeSession.transcript,
        summaryText: activeSession.summary?.oneSentenceSummary,
        title: activeSession.title,
        count,
        difficulty,
        wrongTopics,
      });
      await persistAndSetSession({
        ...activeSession,
        quiz: {
          count,
          difficulty,
          questions: res.questions,
          flashcards: res.flashcards,
          attempts: {},
          wrongIds: [],
          generatedAt: Date.now(),
        },
      });
    } catch (err) {
      const plain =
        err instanceof ApiClientError
          ? err.plainError
          : mapErrorToPlainChinese({
              message: (err as Error)?.message,
              stage: '產生模擬考題',
            });
      setQuizError(plain);
    } finally {
      setIsGenQuiz(false);
    }
  };

  const handleSaveQuizAttempt = async (attempt: QuizAttempt) => {
    if (!activeSession?.quiz) return;
    const nextAttempts = {
      ...activeSession.quiz.attempts,
      [attempt.questionId]: attempt,
    };
    const nextWrongIds = Object.values(nextAttempts)
      .filter((a) => !a.isCorrect)
      .map((a) => a.questionId);

    await persistAndSetSession({
      ...activeSession,
      quiz: {
        ...activeSession.quiz,
        attempts: nextAttempts,
        wrongIds: nextWrongIds,
      },
    });
  };

  const handleGradeSubjective = async (question: QuizQuestion, userAnswer: string) => {
    const refAns = Array.isArray(question.correctAnswer)
      ? question.correctAnswer.join('；')
      : question.correctAnswer;
    return gradeShortAnswerApi({
      question: question.question,
      referenceAnswer: refAns,
      userAnswer,
      conceptTag: question.conceptTag,
    });
  };

  // 按需產生批判性思考
  const handleGenerateCritical = async () => {
    if (!activeSession || !activeSession.transcript.length) return;
    setIsGenCritical(true);
    setCriticalError(null);
    try {
      const { criticalThinking } = await generateCriticalThinkingApi(
        activeSession.transcript,
        activeSession.title,
      );
      await persistAndSetSession({ ...activeSession, criticalThinking });
    } catch (err) {
      const plain =
        err instanceof ApiClientError
          ? err.plainError
          : mapErrorToPlainChinese({
              message: (err as Error)?.message,
              stage: '產生批判性思考',
            });
      setCriticalError(plain);
    } finally {
      setIsGenCritical(false);
    }
  };

  const handleAskSocraticFeedback = async (questionId: string, userResponse: string) => {
    if (!activeSession?.criticalThinking) return;
    const target = activeSession.criticalThinking.socraticQuestions.find(
      (q) => q.id === questionId,
    );
    if (!target) return;

    const excerpt = activeSession.transcript
      .filter((u) => Math.abs(u.startSeconds - target.startSeconds) <= 120)
      .map((u) => `${u.speaker}：${u.text}`)
      .join('\n');

    const { feedback } = await critiqueSocraticApi({
      question: target.question,
      userResponse,
      transcriptExcerpt: excerpt || activeSession.summary?.oneSentenceSummary || '',
    });

    const updatedQuestions = activeSession.criticalThinking.socraticQuestions.map((sq) =>
      sq.id === questionId ? { ...sq, userResponse, aiFeedback: feedback } : sq,
    );

    await persistAndSetSession({
      ...activeSession,
      criticalThinking: {
        ...activeSession.criticalThinking,
        socraticQuestions: updatedQuestions,
      },
    });
  };

  const triggerPdfExport = (scope: PdfExportScope) => {
    setExportScope(scope);
    setShowExportModal(false);
    setTimeout(() => {
      window.print();
    }, 80);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* 隱藏的真實 audio 元素（跨所有分頁共用） */}
      <audio
        ref={audioRef}
        src={audioUrl || undefined}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setAudioDuration(d);
          e.currentTarget.playbackRate = playbackRate;
        }}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
      />

      {/* 頂部導覽列（嚴守單行三區設計，手機版無溢位裁切） */}
      <header className="no-print border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-3 sm:gap-6">
          {/* Zone 1: Brand Title */}
          <button
            type="button"
            onClick={() => setView('home')}
            className="text-sm sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 cursor-pointer font-editorial"
          >
            課堂錄音智析筆記
          </button>

          {/* Zone 2: Clean Nav & Reading Controls */}
          <nav className="flex items-center gap-3 sm:gap-6 text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300">
            <button
              type="button"
              onClick={() => setView('home')}
              className={`hidden sm:inline-block hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'home' ? 'text-sky-700 dark:text-sky-400 font-semibold' : ''
              }`}
            >
              上傳與紀錄
            </button>

            {activeSession && (
              <button
                type="button"
                onClick={() => setView('workspace')}
                className={`hidden md:inline-block hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  view === 'workspace' ? 'text-sky-700 dark:text-sky-400 font-semibold' : ''
                }`}
              >
                目前筆記
              </button>
            )}

            <div className="hidden sm:flex items-center gap-1 border-l border-slate-200 dark:border-slate-800 pl-4 whitespace-nowrap shrink-0" role="group" aria-label="字體大小">
              <span className="text-xs text-slate-400 mr-1">字級</span>
              {(['sm', 'md', 'lg'] as FontScale[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setFontScale(s)}
                  className={`px-2 py-1 rounded text-xs cursor-pointer transition-colors ${
                    fontScale === s
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {s === 'sm' ? '小' : s === 'md' ? '中' : '大'}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? '切換為淺色模式' : '切換為深色模式'}
              className="inline-flex items-center gap-1.5 p-1.5 sm:p-0 rounded-lg hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              <span className="hidden md:inline">{darkMode ? '淺色' : '深色'}</span>
            </button>
          </nav>

          {/* Zone 3: 1 Primary CTA */}
          <div className="shrink-0">
            {view === 'workspace' && activeSession ? (
              <button
                type="button"
                onClick={() => setShowExportModal(true)}
                className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 sm:py-2 rounded-lg text-xs font-medium bg-sky-700 hover:bg-sky-800 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileDown className="w-3.5 h-3.5" />
                匯出 PDF
              </button>
            ) : (
              <button
                type="button"
                disabled={isProcessing}
                onClick={handleLoadDemo}
                className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 sm:py-2 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-white dark:text-slate-900 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                體驗範例課程
              </button>
            )}
          </div>
        </div>
      </header>

      {/* 主畫面：上傳與歷史紀錄 vs 分析筆記工作區 */}
      {view === 'home' || !activeSession ? (
        <main className={`no-print flex-1 ${FONT_SCALE_CLASS[fontScale]}`}>
          <UploadAndProgress
            activeSession={activeSession}
            history={history}
            etaSeconds={etaSeconds}
            isProcessing={isProcessing}
            uploadError={uploadError}
            onSelectFile={handleSelectFile}
            onLoadDemo={handleLoadDemo}
            onOpenHistory={handleOpenHistory}
            onDeleteHistory={handleDeleteHistory}
            onRetryFailedSegments={handleRetryFailedSegments}
          />
          {activeSession && activeSession.transcript.length > 0 && (
            <div className="max-w-5xl mx-auto px-4 sm:px-6 pb-10">
              <button
                type="button"
                onClick={() => setView('workspace')}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium bg-sky-700 hover:bg-sky-800 text-white dark:bg-sky-500 dark:text-slate-950 transition-colors cursor-pointer"
              >
                前往查看「{activeSession.title}」的筆記與分析 →
              </button>
            </div>
          )}
        </main>
      ) : (
        <div className="no-print flex-1 flex flex-col">
          {/* 固定於頁面上方的共用音檔播放器 */}
          <AudioPlayerBar
            audioRef={audioRef}
            audioUrl={audioUrl}
            title={activeSession.title}
            currentTime={currentTime}
            duration={audioDuration || activeSession.durationSeconds}
            isPlaying={isPlaying}
            playbackRate={playbackRate}
            onTogglePlay={handleTogglePlay}
            onSeek={handleSeekAndPlay}
            onRateChange={handleRateChange}
            onReattachAudio={handleReattachAudio}
          />

          <main className={`flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6 ${FONT_SCALE_CLASS[fontScale]}`}>
            {/* 工作區上方：四個分頁導覽與返回 */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
              <div className="grid grid-cols-2 sm:flex sm:items-center gap-2" role="tablist" aria-label="課程分析分頁">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'transcript'}
                  onClick={() => setActiveTab('transcript')}
                  className={`inline-flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === 'transcript'
                      ? 'bg-sky-700 text-white dark:bg-sky-500 dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-300 bg-white sm:bg-transparent dark:bg-slate-900 sm:dark:bg-transparent border border-slate-200 sm:border-0 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <FileText className="w-4 h-4" />
                  逐字稿
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'summary'}
                  onClick={() => setActiveTab('summary')}
                  className={`inline-flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === 'summary'
                      ? 'bg-sky-700 text-white dark:bg-sky-500 dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-300 bg-white sm:bg-transparent dark:bg-slate-900 sm:dark:bg-transparent border border-slate-200 sm:border-0 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <BookOpen className="w-4 h-4" />
                  重點整理
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'quiz'}
                  onClick={() => setActiveTab('quiz')}
                  className={`inline-flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === 'quiz'
                      ? 'bg-sky-700 text-white dark:bg-sky-500 dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-300 bg-white sm:bg-transparent dark:bg-slate-900 sm:dark:bg-transparent border border-slate-200 sm:border-0 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <GraduationCap className="w-4 h-4" />
                  模擬考題
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'critical'}
                  onClick={() => setActiveTab('critical')}
                  className={`inline-flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === 'critical'
                      ? 'bg-sky-700 text-white dark:bg-sky-500 dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-300 bg-white sm:bg-transparent dark:bg-slate-900 sm:dark:bg-transparent border border-slate-200 sm:border-0 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Brain className="w-4 h-4" />
                  批判性思考
                </button>
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-3 text-xs text-slate-500 dark:text-slate-400">
                <div className="flex sm:hidden items-center gap-1" role="group" aria-label="行動版字體大小">
                  {(['sm', 'md', 'lg'] as FontScale[]).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setFontScale(s)}
                      className={`px-2 py-1 rounded text-xs cursor-pointer ${
                        fontScale === s
                          ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                          : 'bg-slate-100 dark:bg-slate-800'
                      }`}
                    >
                      {s === 'sm' ? '小' : s === 'md' ? '中' : '大'}
                    </button>
                  ))}
                </div>
                {isProcessing && (
                  <span className="font-medium text-sky-700 dark:text-sky-400">
                    背景處理中：{activeSession.stageLabel}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setView('home')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  回上傳與歷史紀錄
                </button>
              </div>
            </div>

            {activeTab === 'transcript' && (
              <TranscriptTab
                utterances={activeSession.transcript}
                currentTime={currentTime}
                onSeekAndPlay={handleSeekAndPlay}
              />
            )}

            {activeTab === 'summary' && (
              <SummaryTab
                title={activeSession.title}
                summary={activeSession.summary}
                isGenerating={isGenSummary}
                error={summaryError}
                onGenerate={handleGenerateSummary}
                onSeekAndPlay={handleSeekAndPlay}
                onExportPdf={() => triggerPdfExport('summary')}
              />
            )}

            {activeTab === 'quiz' && (
              <QuizTab
                quiz={activeSession.quiz}
                isGenerating={isGenQuiz}
                error={quizError}
                onGenerateQuiz={handleGenerateQuiz}
                onSaveAttempt={handleSaveQuizAttempt}
                onGradeSubjective={handleGradeSubjective}
                onSeekAndPlay={handleSeekAndPlay}
              />
            )}

            {activeTab === 'critical' && (
              <CriticalThinkingTab
                criticalThinking={activeSession.criticalThinking}
                isGenerating={isGenCritical}
                error={criticalError}
                onGenerate={handleGenerateCritical}
                onSeekAndPlay={handleSeekAndPlay}
                onAskSocraticFeedback={handleAskSocraticFeedback}
              />
            )}
          </main>
        </div>
      )}

      {/* 匯出 PDF 範圍選擇彈窗 */}
      {showExportModal && activeSession && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="選擇匯出 PDF 內容"
          className="no-print fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                匯出為 PDF 文件
              </h2>
              <button
                type="button"
                aria-label="關閉匯出視窗"
                onClick={() => setShowExportModal(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              請選擇要匯出的內容，系統將開啟瀏覽器列印視窗（請於目的地選擇「另存為 PDF」以保留清晰繁體中文排版）：
            </p>

            <div className="space-y-2">
              {(
                [
                  ['all', '完整學習報告（重點＋考題含答案＋思辨＋逐字稿）'],
                  ['summary', '僅匯出：重點整理'],
                  ['quiz', '僅匯出：模擬考題（含標準答案與解析）'],
                  ['critical', '僅匯出：批判性思考分析'],
                  ['transcript', '僅匯出：完整逐字稿'],
                ] as Array<[PdfExportScope, string]>
              ).map(([scopeKey, label]) => (
                <button
                  key={scopeKey}
                  type="button"
                  onClick={() => triggerPdfExport(scopeKey)}
                  className="w-full text-left px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-sky-600 dark:hover:border-sky-400 hover:bg-sky-50/50 dark:hover:bg-sky-950/30 text-sm font-medium text-slate-800 dark:text-slate-100 transition-colors cursor-pointer"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 專供 PDF 列印輸出的隱藏排版區 */}
      {activeSession && <PrintableReport session={activeSession} scope={exportScope} />}
    </div>
  );
}
