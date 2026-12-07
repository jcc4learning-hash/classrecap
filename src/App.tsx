import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Brain,
  FileDown,
  FileText,
  GraduationCap,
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
  countCompletedSegments,
  estimatePostAnalysisRemainingSeconds,
  estimateRemainingSeconds,
  formatPostAnalysisEstimateZh,
  getAnalysisStaleness,
  isAudioDurationMismatch,
  mapErrorToPlainChinese,
  mergeSegmentTranscripts,
  secondsToHms,
  type PostAnalysisStage,
  type ServerHealthStatus,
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
  fetchServerHealthApi,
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

export default function App() {

  const [view, setView] = useState<'home' | 'workspace'>('home');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('transcript');

  const [history, setHistory] = useState<LectureSession[]>([]);
  const [activeSession, setActiveSession] = useState<LectureSession | null>(null);
  const [uploadError, setUploadError] = useState<PlainErrorDetail | null>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [etaSeconds, setEtaSeconds] = useState<number | null>(null);
  const [postAnalysisNote, setPostAnalysisNote] = useState<string | null>(null);
  const [serverHealth, setServerHealth] = useState<ServerHealthStatus | null>(null);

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
  const activeSegmentStartedAtRef = useRef<number | null>(null);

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

  // 每秒倒數更新預估剩餘時間（進行中段落若已超時不重算整段平均；歸零時顯示「比預期久，仍在處理中…」）
  useEffect(() => {
    if (!isProcessing) return;
    const timer = setInterval(() => {
      const current = sessionRef.current;
      if (current?.status === 'transcribing' && activeSegmentStartedAtRef.current !== null) {
        const doneDurations = current.segments
          .filter((s) => s.status === 'done' && typeof s.durationMs === 'number')
          .map((s) => s.durationMs!);
        const remaining = current.segments.filter(
          (s) => s.status === 'pending' || s.status === 'processing',
        ).length;
        const elapsedMs = Date.now() - activeSegmentStartedAtRef.current;
        setEtaSeconds(estimateRemainingSeconds(doneDurations, remaining, elapsedMs));
        return;
      }
      setEtaSeconds((prev) => {
        if (prev === null) return null;
        return Math.max(0, prev - 1);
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

  // 初次載入讀取歷史紀錄與伺服器環境健康狀態，若帶 ?autostart=1 自動進入範例工作區
  useEffect(() => {
    refreshHistory();
    fetchServerHealthApi().then((health) => {
      if (health) setServerHealth(health);
    });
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
    setUploadError(null);
    if (
      activeSession.error?.code === 'AUDIO_BLOB_MISSING' ||
      activeSession.error?.code === 'AUDIO_DURATION_MISMATCH' ||
      activeSession.serverSessionId
    ) {
      await persistAndSetSession({
        ...activeSession,
        serverSessionId: undefined,
        error: undefined,
        stageLabel: '已重新掛載本機音檔，可點擊「只重跑失敗片段」繼續處理',
      });
    }
  };

  /**
   * 確保伺服器端有有效的暫存音檔；若 serverSessionId 遺失或過期，
   * 從 IndexedDB 取出原音檔自動重新上傳並比對音檔長度（容許誤差 ±2 秒）。
   */
  const ensureServerAudio = async (
    session: LectureSession,
  ): Promise<LectureSession | null> => {
    const blob = await getAudioBlobFromDb(session.id);
    if (!blob) {
      const missingErr: PlainErrorDetail = {
        whatHappened: '找不到瀏覽器暫存的原始音檔，無法自動重新上傳至伺服器',
        possibleCause:
          '瀏覽器本機暫存可能曾被清除，或此筆歷史紀錄當時未保留原始音訊檔案。',
        suggestedAction:
          '請點擊下方的「重新選擇原音檔以接續處理」（或前往「目前筆記」上方音檔播放器點擊「重新掛載本機音檔」），選擇原先同一個音檔後即可繼續重跑失敗片段。',
        code: 'AUDIO_BLOB_MISSING',
        timestamp: new Date().toLocaleString('zh-TW', { hour12: false }),
      };
      setUploadError(missingErr);
      const resetSegments: SegmentTask[] = session.segments.map((s) =>
        s.status === 'processing' ? { ...s, status: 'failed', error: missingErr } : s,
      );
      await persistAndSetSession({
        ...session,
        serverSessionId: undefined,
        segments: resetSegments,
        status: session.transcript.length > 0 ? 'partial_failed' : 'failed',
        stageLabel: '找不到本機音檔，請重新選擇原音檔以接續處理',
        error: missingErr,
      });
      return null;
    }

    const file =
      blob instanceof File
        ? blob
        : new File([blob], session.fileName || 'lecture-audio.mp3', {
            type: session.mimeType || blob.type || 'audio/mpeg',
          });

    setUploadError(null);
    setActiveSession((prev) =>
      prev && prev.id === session.id
        ? {
            ...prev,
            status: 'uploading',
            uploadPercent: 0,
            error: undefined,
            stageLabel: '伺服器暫存已過期，正在自動重新上傳音檔（0%）',
          }
        : prev,
    );

    try {
      const uploadRes = await uploadAudioWithProgress(file, (pct) => {
        setActiveSession((prev) =>
          prev && prev.id === session.id
            ? {
                ...prev,
                status: 'uploading',
                uploadPercent: pct,
                stageLabel:
                  pct < 100
                    ? `伺服器暫存已過期，正在自動重新上傳音檔（${pct}%）`
                    : '伺服器暫存已過期，正在重新解析音檔就緒…',
              }
            : prev,
        );
      });

      if (isAudioDurationMismatch(session.durationSeconds, uploadRes.durationSeconds, 2)) {
        deleteServerAudioSession(uploadRes.serverSessionId);
        const mismatchErr: PlainErrorDetail = {
          whatHappened: '音檔與原先不同，時間戳可能對不上',
          possibleCause: `原本分析的音檔長度為 ${secondsToHms(session.durationSeconds)}，但這次重新上傳的音檔長度為 ${secondsToHms(uploadRes.durationSeconds)}，差距超過 2 秒，代表可能誤選了不同錄音或經剪輯過的版本。`,
          suggestedAction:
            '系統已停止接續處理，請重新選擇並掛載原先那一份完整的上課錄音檔後再重試。',
          code: 'AUDIO_DURATION_MISMATCH',
          timestamp: new Date().toLocaleString('zh-TW', { hour12: false }),
        };
        setUploadError(mismatchErr);
        const resetSegments: SegmentTask[] = session.segments.map((s) =>
          s.status === 'processing' ? { ...s, status: 'failed', error: mismatchErr } : s,
        );
        await persistAndSetSession({
          ...session,
          serverSessionId: undefined,
          segments: resetSegments,
          status: session.transcript.length > 0 ? 'partial_failed' : 'failed',
          stageLabel: '音檔與原先不同，已停止接續處理',
          error: mismatchErr,
        });
        return null;
      }

      const refreshed: LectureSession = {
        ...session,
        serverSessionId: uploadRes.serverSessionId,
        uploadPercent: 100,
        status: 'transcribing',
        error: undefined,
        stageLabel: '音檔已重新上傳就緒，繼續分段轉錄…',
      };
      await persistAndSetSession(refreshed);
      return refreshed;
    } catch (err) {
      const plain =
        err instanceof ApiClientError
          ? err.plainError
          : mapErrorToPlainChinese({
              message: (err as Error)?.message,
              stage: '自動重新上傳音檔',
              fileNameHint: session.fileName,
            });
      setUploadError(plain);
      const resetSegments: SegmentTask[] = session.segments.map((s) =>
        s.status === 'processing' ? { ...s, status: 'failed', error: plain } : s,
      );
      await persistAndSetSession({
        ...session,
        serverSessionId: undefined,
        segments: resetSegments,
        status: session.transcript.length > 0 ? 'partial_failed' : 'failed',
        stageLabel: '自動重新上傳音檔失敗',
        error: plain,
      });
      return null;
    }
  };

  // 執行指定分段列表的轉錄與後續分析流程
  const runSegmentsAndAnalysis = async (
    initialSession: LectureSession,
    targetIndices: number[],
  ) => {
    setIsProcessing(true);
    let working = { ...initialSession };
    let autoReuploadCount = 0;
    const actualPostDurationsMs: Partial<Record<PostAnalysisStage, number>> = {};

    const getPlannedPostStages = (sess: LectureSession): PostAnalysisStage[] => {
      const expectedCompleted =
        countCompletedSegments(sess.segments) +
        sess.segments.filter((s) => s.status === 'pending' || s.status === 'processing').length;
      const stages: PostAnalysisStage[] = [];
      if (
        !sess.summary ||
        (typeof sess.analysisBasis?.summaryCompletedSegments === 'number' &&
          sess.analysisBasis.summaryCompletedSegments < expectedCompleted)
      ) {
        stages.push('summary');
      }
      if (
        !sess.quiz ||
        (typeof sess.analysisBasis?.quizCompletedSegments === 'number' &&
          sess.analysisBasis.quizCompletedSegments < expectedCompleted &&
          Object.keys(sess.quiz.attempts || {}).length === 0)
      ) {
        stages.push('quiz');
      }
      if (
        !sess.criticalThinking ||
        (typeof sess.analysisBasis?.criticalThinkingCompletedSegments === 'number' &&
          sess.analysisBasis.criticalThinkingCompletedSegments < expectedCompleted)
      ) {
        stages.push('critical');
      }
      return stages;
    };

    const updateEta = (segs: SegmentTask[], elapsedMs = 0) => {
      const doneDurations = segs
        .filter((s) => s.status === 'done' && typeof s.durationMs === 'number')
        .map((s) => s.durationMs!);
      const remaining = segs.filter(
        (s) => s.status === 'pending' || s.status === 'processing',
      ).length;
      setEtaSeconds(estimateRemainingSeconds(doneDurations, remaining, elapsedMs));
    };

    updateEta(working.segments);
    setPostAnalysisNote(
      formatPostAnalysisEstimateZh(getPlannedPostStages(working), actualPostDurationsMs),
    );

    for (const idx of targetIndices) {
      const seg = working.segments[idx];
      if (!seg) continue;

      while (true) {
        if (!working.serverSessionId) {
          if (autoReuploadCount >= APP_CONFIG.MAX_AUTO_REUPLOADS) {
            const expiredErr = mapErrorToPlainChinese({
              status: 404,
              code: 'SESSION_EXPIRED',
              stage: '轉錄',
              segmentRange: `第 ${idx + 1} 段`,
            });
            const updatedSegments: SegmentTask[] = working.segments.map((s) =>
              s.index === idx ? { ...s, status: 'failed', error: expiredErr } : s,
            );
            working = { ...working, segments: updatedSegments };
            await persistAndSetSession(working);
            updateEta(updatedSegments);
            break;
          }
          autoReuploadCount += 1;
          const reuploaded = await ensureServerAudio(working);
          if (!reuploaded) {
            activeSegmentStartedAtRef.current = null;
            setIsProcessing(false);
            setEtaSeconds(null);
            setPostAnalysisNote(null);
            return;
          }
          working = reuploaded;
        }

        const serverSessionId = working.serverSessionId!;
        working = {
          ...working,
          status: 'transcribing',
          stageLabel: `第 ${idx + 1} / ${working.segments.length} 段轉錄中（背景執行並每 3 秒更新）`,
          segments: working.segments.map((s) =>
            s.index === idx ? { ...s, status: 'processing', error: undefined } : s,
          ),
        };
        activeSegmentStartedAtRef.current = Date.now();
        await persistAndSetSession(working);

        try {
          const res = await transcribeSegmentApi({
            serverSessionId,
            segmentIndex: seg.index,
            fetchStartSeconds: seg.fetchStartSeconds,
            fetchEndSeconds: seg.fetchEndSeconds,
          });
          activeSegmentStartedAtRef.current = null;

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
          break;
        } catch (err) {
          activeSegmentStartedAtRef.current = null;
          if (
            err instanceof ApiClientError &&
            err.plainError.code === 'SESSION_EXPIRED' &&
            autoReuploadCount < APP_CONFIG.MAX_AUTO_REUPLOADS
          ) {
            autoReuploadCount += 1;
            const reuploaded = await ensureServerAudio({
              ...working,
              serverSessionId: undefined,
            });
            if (!reuploaded) {
              setIsProcessing(false);
              setEtaSeconds(null);
              setPostAnalysisNote(null);
              return;
            }
            working = reuploaded;
            continue;
          }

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
          break;
        }
      }
    }

    activeSegmentStartedAtRef.current = null;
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
      setPostAnalysisNote(null);
      return;
    }

    // 若全部段落皆成功，清理伺服器端暫存音檔
    if (!hasAnyFailed && working.serverSessionId) {
      deleteServerAudioSession(working.serverSessionId);
      working = { ...working, serverSessionId: undefined };
    }

    // 依序執行或重跑過期的分析：重點整理 → 模擬考題 → 批判性思考
    const staleness = getAnalysisStaleness(working);

    if (staleness.summaryNeedsRegenerate) {
      const afterSummary: PostAnalysisStage[] = [
        ...(staleness.quizNeedsAutoRegenerate ? (['quiz'] as const) : []),
        ...(staleness.criticalNeedsRegenerate ? (['critical'] as const) : []),
      ];
      setEtaSeconds(estimatePostAnalysisRemainingSeconds(['summary'], actualPostDurationsMs));
      setPostAnalysisNote(formatPostAnalysisEstimateZh(afterSummary, actualPostDurationsMs));
      working = { ...working, status: 'summarizing', stageLabel: '正在整理課堂重點與大綱…' };
      await persistAndSetSession(working);
      const stageStart = Date.now();
      try {
        const { summary } = await generateSummaryApi(working.transcript, working.title);
        actualPostDurationsMs.summary = Date.now() - stageStart;
        working = {
          ...working,
          summary,
          analysisBasis: {
            ...working.analysisBasis,
            summaryCompletedSegments: staleness.completedSegments,
          },
        };
        await persistAndSetSession(working);
      } catch (err) {
        if (err instanceof ApiClientError) setSummaryError(err.plainError);
      }
    }

    if (staleness.quizNeedsAutoRegenerate) {
      const afterQuiz: PostAnalysisStage[] = staleness.criticalNeedsRegenerate
        ? ['critical']
        : [];
      setEtaSeconds(estimatePostAnalysisRemainingSeconds(['quiz'], actualPostDurationsMs));
      setPostAnalysisNote(formatPostAnalysisEstimateZh(afterQuiz, actualPostDurationsMs));
      working = { ...working, status: 'quizzing', stageLabel: '正在生成模擬考題與記憶卡…' };
      await persistAndSetSession(working);
      const targetCount = working.quiz?.count || 15;
      const targetDifficulty = working.quiz?.difficulty || '進階';
      const stageStart = Date.now();
      try {
        const quizRes = await generateQuizApi({
          utterances: working.transcript,
          summary: working.summary ?? null,
          title: working.title,
          count: targetCount,
          difficulty: targetDifficulty,
        });
        actualPostDurationsMs.quiz = Date.now() - stageStart;
        working = {
          ...working,
          quiz: {
            count: targetCount,
            difficulty: targetDifficulty,
            questions: quizRes.questions,
            flashcards: quizRes.flashcards,
            attempts: {},
            wrongIds: [],
            generatedAt: Date.now(),
          },
          analysisBasis: {
            ...working.analysisBasis,
            quizCompletedSegments: staleness.completedSegments,
          },
        };
        await persistAndSetSession(working);
      } catch (err) {
        if (err instanceof ApiClientError) setQuizError(err.plainError);
      }
    }

    if (staleness.criticalNeedsRegenerate) {
      setEtaSeconds(estimatePostAnalysisRemainingSeconds(['critical'], actualPostDurationsMs));
      setPostAnalysisNote(null);
      working = { ...working, status: 'critical', stageLabel: '正在產生批判性思考與提問…' };
      await persistAndSetSession(working);
      const stageStart = Date.now();
      try {
        const { criticalThinking } = await generateCriticalThinkingApi(
          working.transcript,
          working.title,
          working.summary ?? null,
        );
        actualPostDurationsMs.critical = Date.now() - stageStart;
        working = {
          ...working,
          criticalThinking,
          analysisBasis: {
            ...working.analysisBasis,
            criticalThinkingCompletedSegments: staleness.completedSegments,
          },
        };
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
    setPostAnalysisNote(null);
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

    let sessionToRun = activeSession;
    if (!sessionToRun.serverSessionId) {
      setIsProcessing(true);
      const ensured = await ensureServerAudio(sessionToRun);
      if (!ensured) {
        setIsProcessing(false);
        return;
      }
      sessionToRun = ensured;
    }

    await runSegmentsAndAnalysis(sessionToRun, failedIndices);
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
      await persistAndSetSession({
        ...activeSession,
        summary,
        analysisBasis: {
          ...activeSession.analysisBasis,
          summaryCompletedSegments: countCompletedSegments(activeSession.segments),
        },
      });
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
        summary: activeSession.summary ?? null,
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
        analysisBasis: {
          ...activeSession.analysisBasis,
          quizCompletedSegments: countCompletedSegments(activeSession.segments),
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
        activeSession.summary ?? null,
      );
      await persistAndSetSession({
        ...activeSession,
        criticalThinking,
        analysisBasis: {
          ...activeSession.analysisBasis,
          criticalThinkingCompletedSegments: countCompletedSegments(activeSession.segments),
        },
      });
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
        <main className="no-print flex-1 text-base">
          <UploadAndProgress
            activeSession={activeSession}
            history={history}
            etaSeconds={etaSeconds}
            postAnalysisNote={postAnalysisNote}
            serverHealth={serverHealth}
            isProcessing={isProcessing}
            uploadError={uploadError}
            onSelectFile={handleSelectFile}
            onLoadDemo={handleLoadDemo}
            onOpenHistory={handleOpenHistory}
            onDeleteHistory={handleDeleteHistory}
            onRetryFailedSegments={handleRetryFailedSegments}
            onReattachAudio={handleReattachAudio}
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

          <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6 text-base">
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
                isQuizStale={getAnalysisStaleness(activeSession).quizShowStaleBanner}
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
