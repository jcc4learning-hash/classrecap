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
  ModelPurpose,
  PlainErrorDetail,
  QuizAttempt,
  QuizDifficulty,
  QuizQuestion,
  ResolvedEpisode,
  ResolvedSourceResult,
  SegmentTask,
} from './types/lecture';
import {
  addYoutubeDailyUsageSeconds,
  applyQuotaPauseToSegments,
  buildQuotaPauseInfo,
  buildSegmentPlan,
  countCompletedSegments,
  estimatePostAnalysisRemainingSeconds,
  estimateRemainingSeconds,
  formatBytesZh,
  formatPostAnalysisEstimateZh,
  getAnalysisStaleness,
  isAudioDurationMismatch,
  isPausableQuotaCode,
  mapErrorToPlainChinese,
  mergeSegmentTranscripts,
  migrateSessionModelOverrides,
  parseSimulateQuotaParam,
  recoverInterruptedSession,
  secondsToHms,
  type PostAnalysisStage,
  type ServerHealthStatus,
  type SimulateQuotaKind,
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
  downloadRemoteAudioWithProgress,
  fetchServerAudioBlob,
  fetchServerHealthApi,
  generateCriticalThinkingApi,
  generateQuizApi,
  generateSummaryApi,
  gradeShortAnswerApi,
  onAccessChallenge,
  setSimulateQuotaHeader,
  transcribeSegmentApi,
  uploadAudioWithProgress,
  verifyAccessCodeApi,
} from './utils/apiClient';
import {
  HtmlAudioController,
  type PlayerController,
  type YouTubeController,
} from './utils/playerController';
import { AudioPlayerBar } from './components/AudioPlayerBar';
import { YouTubePlayerBar } from './components/YouTubePlayerBar';
import { UploadAndProgress } from './components/UploadAndProgress';
import { TranscriptTab } from './components/TranscriptTab';
import { SummaryTab } from './components/SummaryTab';
import { QuizTab } from './components/QuizTab';
import { CriticalThinkingTab } from './components/CriticalThinkingTab';
import { InterruptedSessionCard } from './components/InterruptedSessionCard';
import { QuotaPauseCard } from './components/QuotaPauseCard';
import { AccessCodeModal } from './components/AccessCodeModal';
import { PrintableReport, type PdfExportScope } from './components/PrintableReport';

type WorkspaceTab = 'transcript' | 'summary' | 'quiz' | 'critical';

export default function App() {

  const [view, setView] = useState<'home' | 'workspace'>('home');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('transcript');

  const [history, setHistory] = useState<LectureSession[]>([]);
  const [activeSession, setActiveSession] = useState<LectureSession | null>(null);
  const [uploadError, setUploadError] = useState<PlainErrorDetail | null>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [testModeOnlyFirst5Min, setTestModeOnlyFirst5Min] = useState(false);
  const [etaSeconds, setEtaSeconds] = useState<number | null>(null);
  const [postAnalysisNote, setPostAnalysisNote] = useState<string | null>(null);
  const [serverHealth, setServerHealth] = useState<ServerHealthStatus | null>(null);
  const [accessRequired, setAccessRequired] = useState(false);
  const [accessLocked, setAccessLocked] = useState(false);
  const [accessError, setAccessError] = useState<PlainErrorDetail | null>(null);
  const [isVerifyingAccess, setIsVerifyingAccess] = useState(false);
  const [activeSessionHasAudioBlob, setActiveSessionHasAudioBlob] = useState(false);
  const [simulateQuotaParam, setSimulateQuotaParam] = useState<SimulateQuotaKind | null>(() =>
    parseSimulateQuotaParam(typeof window !== 'undefined' ? window.location.search : ''),
  );
  const activeSimulateQuota: SimulateQuotaKind | null = serverHealth?.allowSimulateQuota
    ? simulateQuotaParam
    : null;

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

  // 共用音訊／影片播放器狀態（統一透過 PlayerController 介面操作）
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playerControllerRef = useRef<PlayerController | null>(null);
  const ytTimeUnsubRef = useRef<(() => void) | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);

  const sessionRef = useRef<LectureSession | null>(null);
  sessionRef.current = activeSession;
  const activeSegmentStartedAtRef = useRef<number | null>(null);

  const isYoutubeSession = activeSession?.source?.type === 'youtube';
  const externalWatchVideoId =
    isYoutubeSession && activeSession?.source?.embedDisabled
      ? activeSession.source.videoId
      : undefined;

  useEffect(() => {
    setSimulateQuotaHeader(activeSimulateQuota);
  }, [activeSimulateQuota]);

  useEffect(() => {
    let cancelled = false;
    const id = activeSession?.id;
    if (!id) {
      setActiveSessionHasAudioBlob(false);
      return;
    }
    getAudioBlobFromDb(id).then((blob) => {
      if (!cancelled) {
        setActiveSessionHasAudioBlob(Boolean(blob));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeSession?.id]);

  const handleDisableSimulateQuota = () => {
    setSimulateQuotaParam(null);
    setSimulateQuotaHeader(null);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('simulateQuota');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // ignore URL rewrite errors
    }
  };

  // 為音訊與 Podcast 模式建立 HtmlAudioController；切換為 YouTube 時由 YouTubePlayerBar 接管
  useEffect(() => {
    if (isYoutubeSession) {
      return;
    }
    const audioEl = audioRef.current;
    if (!audioEl) return;

    const controller = new HtmlAudioController(audioEl, {
      onPlayStateChange: (playing) => setIsPlaying(playing),
      onDurationChange: (dur) => setAudioDuration(dur),
      onRateChange: (rate) => setPlaybackRate(rate),
    });
    controller.setRate(playbackRate);
    const unsub = controller.onTimeUpdate((sec) => setCurrentTime(sec));
    playerControllerRef.current = controller;

    return () => {
      unsub();
      controller.destroy();
      if (playerControllerRef.current === controller) {
        playerControllerRef.current = null;
      }
    };
  }, [isYoutubeSession, audioUrl]);

  const handleYoutubeControllerReady = useCallback((ytCtrl: YouTubeController | null) => {
    if (ytTimeUnsubRef.current) {
      ytTimeUnsubRef.current();
      ytTimeUnsubRef.current = null;
    }
    if (!ytCtrl) {
      if (playerControllerRef.current && !(playerControllerRef.current instanceof HtmlAudioController)) {
        playerControllerRef.current = null;
      }
      return;
    }
    ytTimeUnsubRef.current = ytCtrl.onTimeUpdate((sec) => setCurrentTime(sec));
    playerControllerRef.current = ytCtrl;
  }, []);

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

  const restoreHistoryOnStartup = useCallback(async () => {
    const items = await listSessionsFromDb();
    let changedAny = false;
    const nextItems: LectureSession[] = [];
    for (const item of items) {
      const migrated = migrateSessionModelOverrides(item);
      const recovered = recoverInterruptedSession(migrated.session, false);
      if (migrated.changed || recovered.changed) {
        changedAny = true;
        await saveSessionToDb(recovered.session);
        nextItems.push(recovered.session);
      } else {
        nextItems.push(item);
      }
    }
    setHistory(changedAny ? await listSessionsFromDb() : nextItems);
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
    const rawSessionToOpen = existing || demo;
    const migrated = migrateSessionModelOverrides(rawSessionToOpen);
    const sessionToOpen = migrated.session;

    let blob = await getAudioBlobFromDb(demo.id);
    if (!blob) {
      blob = createSynthesizedDemoAudioBlob(180);
      await saveAudioBlobToDb(demo.id, blob);
    }
    if (!existing || migrated.changed) {
      await saveSessionToDb(sessionToOpen);
    }

    await refreshHistory();
    setActiveSessionHasAudioBlob(Boolean(blob));
    setActiveSession(sessionToOpen);
    setAudioDuration(sessionToOpen.durationSeconds);
    attachAudioUrl(blob);
    setActiveTab('transcript');
    setView('workspace');
  }, [attachAudioUrl, refreshHistory]);

  // 監聽任何 API 回傳 401 或 accessRequired 狀態，顯示存取密碼輸入視窗
  useEffect(() => {
    return onAccessChallenge((event) => {
      setAccessRequired(true);
      setAccessLocked(Boolean(event.locked));
      setAccessError(event.error ?? null);
    });
  }, []);

  const handleVerifyAccessCode = async (candidateCode: string) => {
    setIsVerifyingAccess(true);
    setAccessError(null);
    try {
      const res = await verifyAccessCodeApi(candidateCode);
      if (res.ok) {
        setAccessRequired(false);
        setAccessLocked(false);
        setAccessError(null);
        setServerHealth(res.health);
      } else {
        setAccessRequired(true);
        setAccessLocked(res.locked);
        setAccessError(res.error);
      }
    } finally {
      setIsVerifyingAccess(false);
    }
  };

  // 初次載入還原歷史紀錄並標記被中斷的課程，同時查詢伺服器環境狀態；若帶 ?autostart=1 自動進入範例工作區
  useEffect(() => {
    void restoreHistoryOnStartup();
    fetchServerHealthApi().then((health) => {
      if (!health) return;
      setServerHealth(health);
      if (health.accessRequired) {
        setAccessRequired(true);
        setAccessLocked(Boolean(health.locked));
      }
    });
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      void handleLoadDemo();
    }
  }, [restoreHistoryOnStartup, handleLoadDemo]);

  const handleOpenHistory = async (id: string) => {
    setUploadError(null);
    const found = await getSessionFromDb(id);
    if (!found) return;
    const isRunningThis = isProcessing && activeSession?.id === id;
    const migrated = migrateSessionModelOverrides(found);
    const recovered = recoverInterruptedSession(migrated.session, isRunningThis);
    const sessionToOpen = recovered.session;
    if (migrated.changed || recovered.changed) {
      await saveSessionToDb(sessionToOpen);
      await refreshHistory();
    }
    const blob = await getAudioBlobFromDb(id);
    setActiveSessionHasAudioBlob(Boolean(blob));
    setActiveSession(sessionToOpen);
    setAudioDuration(sessionToOpen.durationSeconds);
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
    const ctrl = playerControllerRef.current;
    if (!ctrl) return;
    const safe = Math.max(0, seconds);
    ctrl.seek(safe);
    setCurrentTime(safe);
    ctrl.play();
  }, []);

  const handleTogglePlay = useCallback(() => {
    const ctrl = playerControllerRef.current;
    if (!ctrl) return;
    if (isPlaying) {
      ctrl.pause();
    } else {
      ctrl.play();
    }
  }, [isPlaying]);

  const handleRateChange = useCallback((rate: number) => {
    setPlaybackRate(rate);
    playerControllerRef.current?.setRate(rate);
  }, []);

  const handleYoutubeEmbedDisabled = useCallback(() => {
    const current = sessionRef.current;
    if (!current || current.source?.type !== 'youtube' || current.source.embedDisabled) {
      return;
    }
    void persistAndSetSession({
      ...current,
      source: {
        ...current.source,
        embedDisabled: true,
      },
    });
  }, [persistAndSetSession]);

  const handleReattachAudio = async (file: File) => {
    if (!activeSession) return;
    await saveAudioBlobToDb(activeSession.id, file);
    setActiveSessionHasAudioBlob(true);
    attachAudioUrl(file);
    setUploadError(null);
    if (
      activeSession.error?.code === 'AUDIO_BLOB_MISSING' ||
      activeSession.error?.code === 'AUDIO_DURATION_MISMATCH' ||
      activeSession.interruptedInfo?.kind === 'upload' ||
      activeSession.serverSessionId
    ) {
      await persistAndSetSession({
        ...activeSession,
        serverSessionId: undefined,
        error: undefined,
        stageLabel:
          activeSession.interruptedInfo?.kind === 'upload'
            ? '已重新選擇本機音檔，請點擊「重新上傳並繼續」'
            : '已重新掛載本機音檔，可點擊「只重跑失敗片段」繼續處理',
      });
    }
  };

  /**
   * 確保伺服器端有有效的暫存音檔；若 serverSessionId 遺失或過期，
   * 從 IndexedDB 取出原音檔自動重新上傳（或若來源為 Podcast 網址且本機無暫存則自動重新下載），並比對音檔長度（容許誤差 ±2 秒）。
   * 若為 YouTube 來源，完全不需上傳音檔，直接返回原 session。
   */
  const ensureServerAudio = async (
    session: LectureSession,
  ): Promise<LectureSession | null> => {
    if (session.source?.type === 'youtube') {
      return session;
    }

    const blob = await getAudioBlobFromDb(session.id);
    if (!blob) {
      if (session.source?.type === 'podcast_url' && session.source.url) {
        setUploadError(null);
        setActiveSession((prev) =>
          prev && prev.id === session.id
            ? {
                ...prev,
                status: 'uploading',
                uploadPercent: 0,
                error: undefined,
                stageLabel: '伺服器暫存已過期，正在從原始連結重新下載音檔…',
              }
            : prev,
        );
        try {
          const dlRes = await downloadRemoteAudioWithProgress(
            {
              audioUrl: session.source.url,
              fileNameHint: session.fileName,
            },
            (info) => {
              setActiveSession((prev) =>
                prev && prev.id === session.id
                  ? {
                      ...prev,
                      status: 'uploading',
                      uploadPercent: info.percent,
                      stageLabel:
                        info.status === 'probing'
                          ? '正在驗證重新下載的音檔長度…'
                          : `伺服器暫存已過期，正在重新下載音檔（${info.percent}%）`,
                    }
                  : prev,
              );
            },
          );

          if (isAudioDurationMismatch(session.durationSeconds, dlRes.durationSeconds, 2)) {
            deleteServerAudioSession(dlRes.serverSessionId);
            const mismatchErr: PlainErrorDetail = {
              whatHappened: '音檔與原先不同，時間戳可能對不上',
              possibleCause: `原本分析的音檔長度為 ${secondsToHms(session.durationSeconds)}，但這次從原始網址取得的音檔長度為 ${secondsToHms(dlRes.durationSeconds)}，差距超過 2 秒。`,
              suggestedAction: '來源音檔可能已更新剪輯版本，建議重新建立一份分析筆記。',
              code: 'AUDIO_DURATION_MISMATCH',
              timestamp: new Date().toLocaleString('zh-TW', { hour12: false }),
            };
            setUploadError(mismatchErr);
            await persistAndSetSession({
              ...session,
              serverSessionId: undefined,
              status: session.transcript.length > 0 ? 'partial_failed' : 'failed',
              stageLabel: '音檔與原先不同，已停止接續處理',
              error: mismatchErr,
            });
            return null;
          }

          try {
            const cachedBlob = await fetchServerAudioBlob(
              dlRes.serverSessionId,
              dlRes.fileSize,
              dlRes.mimeType,
            );
            await saveAudioBlobToDb(session.id, cachedBlob);
            attachAudioUrl(cachedBlob);
          } catch {
            // IndexedDB 寫入失敗不阻擋轉錄繼續
          }

          const refreshed: LectureSession = {
            ...session,
            serverSessionId: dlRes.serverSessionId,
            uploadPercent: 100,
            status: 'transcribing',
            error: undefined,
            stageLabel: '音檔已重新取得就緒，繼續分段轉錄…',
          };
          await persistAndSetSession(refreshed);
          return refreshed;
        } catch (err) {
          const plain =
            err instanceof ApiClientError
              ? err.plainError
              : mapErrorToPlainChinese({
                  message: (err as Error)?.message,
                  stage: '重新下載遠端音檔',
                  fileNameHint: session.fileName,
                });
          setUploadError(plain);
          await persistAndSetSession({
            ...session,
            serverSessionId: undefined,
            status: session.transcript.length > 0 ? 'partial_failed' : 'failed',
            stageLabel: '重新下載遠端音檔失敗',
            error: plain,
          });
          return null;
        }
      }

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

  const pauseSessionForQuota = useCallback(
    async (
      session: LectureSession,
      plainError: PlainErrorDetail,
      pausedStage: 'transcribing' | 'summarizing' | 'quizzing' | 'critical',
      failedSegmentIndex?: number,
    ) => {
      const quotaPause = buildQuotaPauseInfo(plainError, pausedStage);
      let nextSegments = session.segments;
      let nextTranscript = session.transcript;
      if (pausedStage === 'transcribing' && typeof failedSegmentIndex === 'number') {
        nextSegments = applyQuotaPauseToSegments(session.segments, failedSegmentIndex);
        nextTranscript = mergeSegmentTranscripts(nextSegments);
      }

      const pausedSession: LectureSession = {
        ...session,
        status: 'paused_quota',
        stageLabel: quotaPause.reason,
        segments: nextSegments,
        transcript: nextTranscript,
        quotaPause,
        interruptedInfo: undefined,
        lastPerDayQuotaPause:
          quotaPause.kind === 'per_day'
            ? { since: quotaPause.since, resumeAtMs: quotaPause.resumeAtMs }
            : session.lastPerDayQuotaPause,
        error: undefined,
      };

      activeSegmentStartedAtRef.current = null;
      setEtaSeconds(null);
      setPostAnalysisNote(null);
      setUploadError(null);
      setIsProcessing(false);
      await persistAndSetSession(pausedSession);
    },
    [persistAndSetSession],
  );

  // 執行指定分段列表的轉錄與後續分析流程
  const runSegmentsAndAnalysis = async (
    initialSession: LectureSession,
    targetIndices: number[],
  ) => {
    setIsProcessing(true);
    let working: LectureSession = {
      ...initialSession,
      quotaPause: undefined,
      interruptedInfo: undefined,
      error: undefined,
    };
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

    const isYoutube = working.source?.type === 'youtube';

    for (const idx of targetIndices) {
      const seg = working.segments[idx];
      if (!seg) continue;

      while (true) {
        if (!isYoutube && !working.serverSessionId) {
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

        const serverSessionId = working.serverSessionId;
        working = {
          ...working,
          status: 'transcribing',
          stageLabel: isYoutube
            ? `第 ${idx + 1} / ${working.segments.length} 段 YouTube 影片分段轉錄中…`
            : `第 ${idx + 1} / ${working.segments.length} 段轉錄中（背景執行並每 3 秒更新）`,
          segments: working.segments.map((s) =>
            s.index === idx ? { ...s, status: 'processing', error: undefined } : s,
          ),
        };
        activeSegmentStartedAtRef.current = Date.now();
        await persistAndSetSession(working);

        try {
          const res = await transcribeSegmentApi({
            serverSessionId,
            source: isYoutube ? working.source : undefined,
            segmentIndex: seg.index,
            fetchStartSeconds: seg.fetchStartSeconds,
            fetchEndSeconds: seg.fetchEndSeconds,
            model: working.transcriptionModelOverride,
          });
          activeSegmentStartedAtRef.current = null;

          if (isYoutube) {
            addYoutubeDailyUsageSeconds(Math.max(1, seg.endSeconds - seg.startSeconds));
          }

          const updatedSegments: SegmentTask[] = working.segments.map((s) =>
            s.index === idx
              ? {
                  ...s,
                  status: 'done',
                  durationMs: res.durationMs,
                  modelUsed: res.modelUsed ?? working.transcriptionModelOverride ?? s.modelUsed,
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
            !isYoutube &&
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

          // 遇到「每日額度用完」或「花費上限已達」：不重試、不把後續片段跑過一遍，直接暫停並保留進度
          if (isPausableQuotaCode(plain.code)) {
            await pauseSessionForQuota(working, plain, 'transcribing', idx);
            return;
          }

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
        const { summary } = await generateSummaryApi(
          working.transcript,
          working.title,
          working.analysisModelOverride,
        );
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
        const plain =
          err instanceof ApiClientError
            ? err.plainError
            : mapErrorToPlainChinese({
                message: (err as Error)?.message,
                stage: '產生重點整理',
              });
        if (isPausableQuotaCode(plain.code)) {
          await pauseSessionForQuota(working, plain, 'summarizing');
          return;
        }
        setSummaryError(plain);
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
          model: working.analysisModelOverride,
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
        const plain =
          err instanceof ApiClientError
            ? err.plainError
            : mapErrorToPlainChinese({
                message: (err as Error)?.message,
                stage: '產生模擬考題',
              });
        if (isPausableQuotaCode(plain.code)) {
          await pauseSessionForQuota(working, plain, 'quizzing');
          return;
        }
        setQuizError(plain);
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
          working.analysisModelOverride,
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
        const plain =
          err instanceof ApiClientError
            ? err.plainError
            : mapErrorToPlainChinese({
                message: (err as Error)?.message,
                stage: '產生批判性思考',
              });
        if (isPausableQuotaCode(plain.code)) {
          await pauseSessionForQuota(working, plain, 'critical');
          return;
        }
        setCriticalError(plain);
      }
    }

    working = {
      ...working,
      status: hasAnyFailed ? 'partial_failed' : 'completed',
      stageLabel: hasAnyFailed ? '部分片段失敗（可單獨重跑失敗片段）' : '全部分析完成',
      quotaPause: undefined,
      interruptedInfo: undefined,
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
    setActiveSessionHasAudioBlob(true);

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

      const effectiveSegments = testModeOnlyFirst5Min
        ? buildSegmentPlan(
            Math.min(uploadRes.durationSeconds, APP_CONFIG.TEST_MODE_DURATION_SECONDS),
            APP_CONFIG.SEGMENT_DURATION_SECONDS,
            APP_CONFIG.SEGMENT_OVERLAP_SECONDS,
          )
        : uploadRes.segments;

      currentSession = {
        ...currentSession,
        source: { type: 'upload' },
        testModeOnlyFirst5Min,
        serverSessionId: uploadRes.serverSessionId,
        durationSeconds: uploadRes.durationSeconds,
        segments: effectiveSegments,
        uploadPercent: 100,
        status: 'transcribing',
        stageLabel: '音檔已就緒，開始分段轉錄…',
      };
      setAudioDuration(uploadRes.durationSeconds);
      await persistAndSetSession(currentSession);

      const allIndices = effectiveSegments.map((s) => s.index);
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

  // 從 Podcast RSS / 直接音檔網址下載並分析
  const handleStartRemoteAudio = async (params: {
    resolved: ResolvedSourceResult;
    episode?: ResolvedEpisode;
  }) => {
    const audioUrl = params.episode?.audioUrl || params.resolved.audioUrl;
    if (!audioUrl) return;

    setUploadError(null);
    setSummaryError(null);
    setQuizError(null);
    setCriticalError(null);

    const sessionId = `lec-${Date.now()}`;
    const displayTitle = params.episode?.title || params.resolved.title || '網路音檔';

    let currentSession: LectureSession = {
      id: sessionId,
      title: displayTitle,
      fileName: displayTitle,
      fileSize: params.episode?.sizeBytes || params.resolved.sizeBytes || 0,
      mimeType: params.episode?.mimeType || params.resolved.mimeType || 'audio/mpeg',
      durationSeconds: params.episode?.durationSeconds || params.resolved.durationSeconds || 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      processingStrategy:
        '遠端串流下載至伺服器驗證音訊後，以每 10 分鐘分段轉錄並同步儲存至瀏覽器 IndexedDB。',
      source: {
        type: 'podcast_url',
        url: audioUrl,
        feedTitle: params.resolved.feedTitle,
        episodeTitle: params.episode?.title || params.resolved.title,
        publishedAt: params.episode?.publishedAt,
      },
      testModeOnlyFirst5Min,
      status: 'uploading',
      stageLabel: '正在從網址下載音檔至伺服器…',
      uploadPercent: 0,
      segments: [],
      transcript: [],
    };

    setIsProcessing(true);
    setEtaSeconds(null);
    setActiveSession(currentSession);
    attachAudioUrl(undefined);

    try {
      const dlRes = await downloadRemoteAudioWithProgress(
        { audioUrl, fileNameHint: displayTitle },
        (info) => {
          setActiveSession((prev) =>
            prev && prev.id === sessionId
              ? {
                  ...prev,
                  uploadPercent: info.percent,
                  stageLabel:
                    info.status === 'probing'
                      ? '下載完成，正在驗證音檔格式與總長度…'
                      : info.totalBytes
                        ? `正在下載遠端音檔（${info.percent}% · ${formatBytesZh(info.downloadedBytes)} / ${formatBytesZh(info.totalBytes)}）`
                        : `正在下載遠端音檔（已下載 ${formatBytesZh(info.downloadedBytes)}）`,
                }
              : prev,
          );
        },
      );

      setActiveSession((prev) =>
        prev && prev.id === sessionId
          ? {
              ...prev,
              stageLabel: '正在將音檔快取至瀏覽器供離線回聽…',
            }
          : prev,
      );

      try {
        const audioBlob = await fetchServerAudioBlob(
          dlRes.serverSessionId,
          dlRes.fileSize,
          dlRes.mimeType,
        );
        await saveAudioBlobToDb(sessionId, audioBlob);
        setActiveSessionHasAudioBlob(true);
        attachAudioUrl(audioBlob);
      } catch {
        // 若瀏覽器暫存空間不足，不阻擋伺服器端繼續轉錄
      }

      const effectiveSegments = testModeOnlyFirst5Min
        ? buildSegmentPlan(
            Math.min(dlRes.durationSeconds, APP_CONFIG.TEST_MODE_DURATION_SECONDS),
            APP_CONFIG.SEGMENT_DURATION_SECONDS,
            APP_CONFIG.SEGMENT_OVERLAP_SECONDS,
          )
        : dlRes.segments;

      currentSession = {
        ...currentSession,
        serverSessionId: dlRes.serverSessionId,
        fileSize: dlRes.fileSize,
        mimeType: dlRes.mimeType,
        durationSeconds: dlRes.durationSeconds,
        segments: effectiveSegments,
        uploadPercent: 100,
        status: 'transcribing',
        stageLabel: '遠端音檔已就緒，開始分段轉錄…',
      };
      setAudioDuration(dlRes.durationSeconds);
      await persistAndSetSession(currentSession);

      await runSegmentsAndAnalysis(
        currentSession,
        effectiveSegments.map((s) => s.index),
      );
    } catch (err) {
      const plain =
        err instanceof ApiClientError
          ? err.plainError
          : mapErrorToPlainChinese({
              message: (err as Error)?.message,
              stage: '下載並解析遠端音檔',
              fileNameHint: displayTitle,
            });
      setUploadError(plain);
      currentSession = {
        ...currentSession,
        status: 'failed',
        stageLabel: '遠端音檔下載或解析失敗',
        error: plain,
      };
      await persistAndSetSession(currentSession);
      setIsProcessing(false);
    }
  };

  // YouTube 公開影片分析（不下載影片，直接分段由 Gemini videoMetadata 轉錄）
  const handleStartYoutube = async (params: {
    resolved: ResolvedSourceResult;
    durationSeconds: number;
    embedDisabled?: boolean;
  }) => {
    if (!params.resolved.videoId || !params.resolved.canonicalUrl) return;

    setUploadError(null);
    setSummaryError(null);
    setQuizError(null);
    setCriticalError(null);

    const sessionId = `lec-${Date.now()}`;
    const targetDuration = testModeOnlyFirst5Min
      ? Math.min(params.durationSeconds, APP_CONFIG.TEST_MODE_DURATION_SECONDS)
      : params.durationSeconds;

    const segments = buildSegmentPlan(
      targetDuration,
      APP_CONFIG.SEGMENT_DURATION_SECONDS,
      APP_CONFIG.SEGMENT_OVERLAP_SECONDS,
    );

    const youtubeSession: LectureSession = {
      id: sessionId,
      title: params.resolved.title || 'YouTube 影片',
      fileName: params.resolved.title || `YouTube (${params.resolved.videoId})`,
      fileSize: 0,
      mimeType: 'video/youtube',
      durationSeconds: params.durationSeconds,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      processingStrategy:
        '使用 Gemini 影片分段位置標記（videoMetadata）直接分段分析 YouTube 公開影片，不於本機或伺服器下載影片檔案。',
      source: {
        type: 'youtube',
        url: params.resolved.canonicalUrl,
        videoId: params.resolved.videoId,
        channelTitle: params.resolved.channelTitle,
        episodeTitle: params.resolved.title,
        thumbnailUrl: params.resolved.thumbnailUrl,
        embedDisabled: Boolean(params.embedDisabled),
      },
      testModeOnlyFirst5Min,
      status: 'transcribing',
      stageLabel: '正在準備 YouTube 影片分段轉錄…',
      uploadPercent: 100,
      segments,
      transcript: [],
    };

    attachAudioUrl(undefined);
    setAudioDuration(params.durationSeconds);
    await persistAndSetSession(youtubeSession);
    await runSegmentsAndAnalysis(
      youtubeSession,
      segments.map((s) => s.index),
    );
  };

  const handleRetryFailedSegments = async () => {
    if (!activeSession || isProcessing) return;
    const failedIndices = activeSession.segments
      .filter((s) => s.status === 'failed' || s.status === 'pending' || s.status === 'processing')
      .map((s) => s.index);
    if (!failedIndices.length) return;

    let sessionToRun: LectureSession = {
      ...activeSession,
      interruptedInfo: undefined,
      error: undefined,
    };
    if (sessionToRun.source?.type !== 'youtube' && !sessionToRun.serverSessionId) {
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

  // 換用其他轉錄模型（僅影響後續未處理的段落）
  const handleSwitchTranscriptionModel = async (modelId: string) => {
    const current = sessionRef.current;
    if (!current || isProcessing) return;
    const trimmed = modelId.trim();
    if (!trimmed) return;
    await persistAndSetSession({
      ...current,
      modelOverride: undefined,
      transcriptionModelOverride: trimmed,
    });
  };

  // 換用其他分析模型（僅影響之後的重點整理、考題、批改與批判性思考）
  const handleSwitchAnalysisModel = async (modelId: string) => {
    const current = sessionRef.current;
    if (!current || isProcessing) return;
    const trimmed = modelId.trim();
    if (!trimmed) return;
    await persistAndSetSession({
      ...current,
      modelOverride: undefined,
      analysisModelOverride: trimmed,
    });
  };

  // 當切換的模型不支援特定功能或不在伺服器允許清單時，一鍵改回預設模型
  const handleResetDefaultModel = async (target: ModelPurpose | 'both') => {
    const current = sessionRef.current;
    if (!current || isProcessing) return;

    const resetTrans = target === 'transcription' || target === 'both';
    const resetAnalysis = target === 'analysis' || target === 'both';

    if (resetTrans) {
      setUploadError(null);
    }
    if (resetAnalysis) {
      setSummaryError(null);
      setQuizError(null);
      setCriticalError(null);
    }

    const updatedSegments = resetTrans
      ? current.segments.map((s) =>
          s.status === 'failed' &&
          (s.error?.code === 'MODEL_UNSUPPORTED_FEATURE' ||
            s.error?.code === 'MODEL_NOT_ALLOWED')
            ? { ...s, status: 'failed' as const, error: undefined }
            : s,
        )
      : current.segments;

    await persistAndSetSession({
      ...current,
      modelOverride: undefined,
      transcriptionModelOverride: resetTrans ? undefined : current.transcriptionModelOverride,
      analysisModelOverride: resetAnalysis ? undefined : current.analysisModelOverride,
      error: undefined,
      segments: updatedSegments,
      stageLabel: '已改回預設模型，請點擊按鈕重新執行',
    });
  };

  // 額度恢復後（或中斷復原後）接續處理所有未完成的段落與後續分析
  const handleContinueAfterRecovery = async () => {
    const current = sessionRef.current;
    if (!current || isProcessing) return;

    const pendingIndices = current.segments
      .filter((s) => s.status === 'pending' || s.status === 'failed' || s.status === 'processing')
      .map((s) => s.index);

    let sessionToRun: LectureSession = {
      ...current,
      quotaPause: undefined,
      interruptedInfo: undefined,
      error: undefined,
    };

    if (
      pendingIndices.length > 0 &&
      sessionToRun.source?.type !== 'youtube' &&
      !sessionToRun.serverSessionId
    ) {
      setIsProcessing(true);
      const ensured = await ensureServerAudio(sessionToRun);
      if (!ensured) {
        setIsProcessing(false);
        return;
      }
      sessionToRun = ensured;
    }

    await runSegmentsAndAnalysis(sessionToRun, pendingIndices);
  };

  // 逐字稿全部已完成、但在重點整理／出題／批判性思考中斷時，直接補做後續分析
  const handleContinueInterruptedAnalysis = async () => {
    const current = sessionRef.current;
    if (!current || isProcessing) return;

    await runSegmentsAndAnalysis(
      {
        ...current,
        quotaPause: undefined,
        interruptedInfo: undefined,
        error: undefined,
      },
      [],
    );
  };

  // 在上傳或遠端下載途中被中斷時，重新上傳本機音檔或重新下載遠端連結並從頭切段處理
  const handleRestartInterruptedUpload = async () => {
    const current = sessionRef.current;
    if (!current || isProcessing) return;

    setUploadError(null);
    setSummaryError(null);
    setQuizError(null);
    setCriticalError(null);

    if (current.source?.type === 'podcast_url' && current.source.url) {
      const audioSourceUrl = current.source.url;
      setIsProcessing(true);
      setEtaSeconds(null);
      setActiveSession({
        ...current,
        status: 'uploading',
        uploadPercent: 0,
        interruptedInfo: undefined,
        error: undefined,
        stageLabel: '正在從原連結重新下載音檔至伺服器…',
      });

      try {
        const dlRes = await downloadRemoteAudioWithProgress(
          { audioUrl: audioSourceUrl, fileNameHint: current.fileName || current.title },
          (info) => {
            setActiveSession((prev) =>
              prev && prev.id === current.id
                ? {
                    ...prev,
                    status: 'uploading',
                    uploadPercent: info.percent,
                    stageLabel:
                      info.status === 'probing'
                        ? '下載完成，正在驗證音檔格式與總長度…'
                        : info.totalBytes
                          ? `正在重新下載遠端音檔（${info.percent}% · ${formatBytesZh(info.downloadedBytes)} / ${formatBytesZh(info.totalBytes)}）`
                          : `正在重新下載遠端音檔（已下載 ${formatBytesZh(info.downloadedBytes)}）`,
                  }
                : prev,
            );
          },
        );

        try {
          const audioBlob = await fetchServerAudioBlob(
            dlRes.serverSessionId,
            dlRes.fileSize,
            dlRes.mimeType,
          );
          await saveAudioBlobToDb(current.id, audioBlob);
          setActiveSessionHasAudioBlob(true);
          attachAudioUrl(audioBlob);
        } catch {
          // 瀏覽器快取失敗不阻擋繼續轉錄
        }

        const effectiveSegments =
          current.segments.length > 0 &&
          !isAudioDurationMismatch(current.durationSeconds, dlRes.durationSeconds, 2)
            ? current.segments
            : current.testModeOnlyFirst5Min
              ? buildSegmentPlan(
                  Math.min(dlRes.durationSeconds, APP_CONFIG.TEST_MODE_DURATION_SECONDS),
                  APP_CONFIG.SEGMENT_DURATION_SECONDS,
                  APP_CONFIG.SEGMENT_OVERLAP_SECONDS,
                )
              : dlRes.segments;

        const updatedSession: LectureSession = {
          ...current,
          serverSessionId: dlRes.serverSessionId,
          fileSize: dlRes.fileSize,
          mimeType: dlRes.mimeType,
          durationSeconds: dlRes.durationSeconds,
          segments: effectiveSegments,
          uploadPercent: 100,
          status: 'transcribing',
          interruptedInfo: undefined,
          error: undefined,
          stageLabel: '遠端音檔已重新下載就緒，開始分段轉錄…',
        };
        setAudioDuration(dlRes.durationSeconds);
        await persistAndSetSession(updatedSession);

        const remainingIndices = effectiveSegments
          .filter((s) => s.status !== 'done')
          .map((s) => s.index);
        await runSegmentsAndAnalysis(updatedSession, remainingIndices);
      } catch (err) {
        const plain =
          err instanceof ApiClientError
            ? err.plainError
            : mapErrorToPlainChinese({
                message: (err as Error)?.message,
                stage: '重新下載遠端音檔',
                fileNameHint: current.fileName,
              });
        setUploadError(plain);
        await persistAndSetSession({
          ...current,
          status: 'failed',
          stageLabel: '重新下載遠端音檔失敗',
          error: plain,
        });
        setIsProcessing(false);
      }
      return;
    }

    const blob = await getAudioBlobFromDb(current.id);
    if (!blob) {
      setIsProcessing(true);
      await ensureServerAudio(current);
      setIsProcessing(false);
      return;
    }

    const file =
      blob instanceof File
        ? blob
        : new File([blob], current.fileName || 'lecture-audio.mp3', {
            type: current.mimeType || blob.type || 'audio/mpeg',
          });

    setIsProcessing(true);
    setEtaSeconds(null);
    setActiveSession({
      ...current,
      status: 'uploading',
      uploadPercent: 0,
      interruptedInfo: undefined,
      error: undefined,
      stageLabel: '正在從瀏覽器暫存重新上傳音檔…',
    });

    try {
      const uploadRes = await uploadAudioWithProgress(file, (pct) => {
        setActiveSession((prev) =>
          prev && prev.id === current.id
            ? {
                ...prev,
                status: 'uploading',
                uploadPercent: pct,
                stageLabel:
                  pct < 100 ? `重新上傳音檔中（${pct}%）` : '等待音檔解析與切段就緒…',
              }
            : prev,
        );
      });

      const effectiveSegments =
        current.segments.length > 0 &&
        !isAudioDurationMismatch(current.durationSeconds, uploadRes.durationSeconds, 2)
          ? current.segments
          : current.testModeOnlyFirst5Min
            ? buildSegmentPlan(
                Math.min(uploadRes.durationSeconds, APP_CONFIG.TEST_MODE_DURATION_SECONDS),
                APP_CONFIG.SEGMENT_DURATION_SECONDS,
                APP_CONFIG.SEGMENT_OVERLAP_SECONDS,
              )
            : uploadRes.segments;

      const updatedSession: LectureSession = {
        ...current,
        source: current.source || { type: 'upload' },
        serverSessionId: uploadRes.serverSessionId,
        durationSeconds: uploadRes.durationSeconds,
        segments: effectiveSegments,
        uploadPercent: 100,
        status: 'transcribing',
        interruptedInfo: undefined,
        error: undefined,
        stageLabel: '音檔已重新上傳就緒，開始分段轉錄…',
      };
      setAudioDuration(uploadRes.durationSeconds);
      await persistAndSetSession(updatedSession);

      const remainingIndices = effectiveSegments
        .filter((s) => s.status !== 'done')
        .map((s) => s.index);
      await runSegmentsAndAnalysis(updatedSession, remainingIndices);
    } catch (err) {
      const plain =
        err instanceof ApiClientError
          ? err.plainError
          : mapErrorToPlainChinese({
              message: (err as Error)?.message,
              stage: '重新上傳並解析音檔',
              fileNameHint: current.fileName,
            });
      setUploadError(plain);
      await persistAndSetSession({
        ...current,
        status: 'failed',
        stageLabel: '重新上傳或解析失敗',
        error: plain,
      });
      setIsProcessing(false);
    }
  };

  // 「現在重試一次」：只先送 1 筆探測請求（下一段或目前分析階段），成功才繼續剩餘工作
  const handleRetryProbeOnce = async () => {
    const current = sessionRef.current;
    if (!current || isProcessing) return;

    const pendingIndices = current.segments
      .filter((s) => s.status === 'pending' || s.status === 'failed' || s.status === 'processing')
      .map((s) => s.index);

    // 若已無未完成段落，代表暫停在重點整理／出題／批判性思考階段，直接從下一個待完成分析階段開始探測
    if (pendingIndices.length === 0) {
      await runSegmentsAndAnalysis(
        {
          ...current,
          quotaPause: undefined,
          error: undefined,
        },
        [],
      );
      return;
    }

    const probeIdx = pendingIndices[0];
    const remainingIndices = pendingIndices.slice(1);
    const seg = current.segments[probeIdx];
    if (!seg) return;

    const isYoutube = current.source?.type === 'youtube';
    setIsProcessing(true);
    setEtaSeconds(null);
    setPostAnalysisNote('正在進行單筆額度探測，成功後將自動繼續處理剩餘段落');

    let working: LectureSession = {
      ...current,
      quotaPause: undefined,
      error: undefined,
    };

    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!isYoutube && !working.serverSessionId) {
        const ensured = await ensureServerAudio(working);
        if (!ensured) {
          setIsProcessing(false);
          setPostAnalysisNote(null);
          return;
        }
        working = ensured;
      }

      working = {
        ...working,
        status: 'transcribing',
        stageLabel: `正在探測第 ${probeIdx + 1} 段額度是否恢復…`,
        segments: working.segments.map((s) =>
          s.index === probeIdx ? { ...s, status: 'processing', error: undefined } : s,
        ),
      };
      activeSegmentStartedAtRef.current = Date.now();
      await persistAndSetSession(working);

      try {
        const res = await transcribeSegmentApi({
          serverSessionId: working.serverSessionId,
          source: isYoutube ? working.source : undefined,
          segmentIndex: seg.index,
          fetchStartSeconds: seg.fetchStartSeconds,
          fetchEndSeconds: seg.fetchEndSeconds,
          model: working.transcriptionModelOverride,
        });
        activeSegmentStartedAtRef.current = null;

        if (isYoutube) {
          addYoutubeDailyUsageSeconds(Math.max(1, seg.endSeconds - seg.startSeconds));
        }

        const updatedSegments: SegmentTask[] = working.segments.map((s) =>
          s.index === probeIdx
            ? {
                ...s,
                status: 'done',
                durationMs: res.durationMs,
                modelUsed: res.modelUsed ?? working.transcriptionModelOverride ?? s.modelUsed,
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

        // 探測成功：接著自動跑完剩餘段落與分析
        await runSegmentsAndAnalysis(working, remainingIndices);
        return;
      } catch (err) {
        activeSegmentStartedAtRef.current = null;
        if (
          !isYoutube &&
          attempt === 0 &&
          err instanceof ApiClientError &&
          err.plainError.code === 'SESSION_EXPIRED'
        ) {
          working = { ...working, serverSessionId: undefined };
          continue;
        }

        const plain =
          err instanceof ApiClientError
            ? err.plainError
            : mapErrorToPlainChinese({
                message: (err as Error)?.message,
                stage: '探測額度',
                segmentRange: `第 ${probeIdx + 1} 段`,
              });

        if (isPausableQuotaCode(plain.code)) {
          await pauseSessionForQuota(working, plain, 'transcribing', probeIdx);
          return;
        }

        const updatedSegments: SegmentTask[] = working.segments.map((s) =>
          s.index === probeIdx ? { ...s, status: 'failed', error: plain } : s,
        );
        await persistAndSetSession({
          ...working,
          segments: updatedSegments,
          status: working.transcript.length > 0 ? 'partial_failed' : 'failed',
          stageLabel: `第 ${probeIdx + 1} 段探測重試失敗`,
          error: plain,
        });
        setIsProcessing(false);
        setPostAnalysisNote(null);
        return;
      }
    }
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
        activeSession.analysisModelOverride,
      );
      await persistAndSetSession({
        ...activeSession,
        summary,
        quotaPause: undefined,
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
      if (isPausableQuotaCode(plain.code)) {
        await pauseSessionForQuota(activeSession, plain, 'summarizing');
      } else {
        setSummaryError(plain);
      }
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
        model: activeSession.analysisModelOverride,
      });
      await persistAndSetSession({
        ...activeSession,
        quotaPause: undefined,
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
      if (isPausableQuotaCode(plain.code)) {
        await pauseSessionForQuota(activeSession, plain, 'quizzing');
      } else {
        setQuizError(plain);
      }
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
      model: activeSession?.analysisModelOverride,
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
        activeSession.analysisModelOverride,
      );
      await persistAndSetSession({
        ...activeSession,
        quotaPause: undefined,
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
      if (isPausableQuotaCode(plain.code)) {
        await pauseSessionForQuota(activeSession, plain, 'critical');
      } else {
        setCriticalError(plain);
      }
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
      model: activeSession.analysisModelOverride,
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
      {/* 隱藏的真實 audio 元素（跨所有分頁共用，事件委由 HtmlAudioController 接管） */}
      <audio ref={audioRef} src={!isYoutubeSession ? audioUrl || undefined : undefined} />

      {/* 頂部導覽列（嚴守單行三區設計，手機版無溢位裁切） */}
      <header className="no-print border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-3 sm:gap-6">
          {/* Zone 1: Brand Title */}
          <button
            type="button"
            onClick={() => setView('home')}
            className="text-sm sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 cursor-pointer font-editorial"
          >
            Class Recap
          </button>

          {/* Zone 2: Clean Nav & Reading Controls */}
          <nav className="flex items-center gap-3 sm:gap-6 text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300">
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

          {/* Zone 3: Dev Simulate Quota Indicator + Primary CTA */}
          <div className="flex items-center gap-2 shrink-0">
            {activeSimulateQuota && (
              <button
                type="button"
                onClick={handleDisableSimulateQuota}
                data-testid="simulate-quota-badge"
                aria-label="點擊關閉模擬額度模式"
                title="點擊關閉模擬額度測試"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 dark:bg-amber-950/60 dark:hover:bg-amber-900/70 dark:text-amber-200 dark:border-amber-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>模擬額度：{activeSimulateQuota}</span>
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            {view === 'workspace' && activeSession && (
              <button
                type="button"
                onClick={() => setShowExportModal(true)}
                className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 sm:py-2 rounded-lg text-xs font-medium bg-sky-700 hover:bg-sky-800 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileDown className="w-3.5 h-3.5" />
                匯出 PDF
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
            testModeOnlyFirst5Min={testModeOnlyFirst5Min}
            onToggleTestMode={setTestModeOnlyFirst5Min}
            onSelectFile={handleSelectFile}
            onStartRemoteAudio={handleStartRemoteAudio}
            onStartYoutube={handleStartYoutube}
            onOpenHistory={handleOpenHistory}
            onDeleteHistory={handleDeleteHistory}
            onRetryFailedSegments={handleRetryFailedSegments}
            onReattachAudio={handleReattachAudio}
            hasLocalAudioBlob={activeSessionHasAudioBlob}
            onContinueAfterRecovery={handleContinueAfterRecovery}
            onContinueInterruptedAnalysis={handleContinueInterruptedAnalysis}
            onRestartInterruptedUpload={handleRestartInterruptedUpload}
            onRetryProbeOnce={handleRetryProbeOnce}
            onSwitchTranscriptionModel={handleSwitchTranscriptionModel}
            onSwitchAnalysisModel={handleSwitchAnalysisModel}
            onResetDefaultModel={handleResetDefaultModel}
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
          {/* 固定於頁面上方的共用播放器（依來源類型切換 HTML Audio 或 YouTube IFrame） */}
          {isYoutubeSession && activeSession.source?.videoId ? (
            <YouTubePlayerBar
              videoId={activeSession.source.videoId}
              title={activeSession.title}
              canonicalUrl={activeSession.source.url}
              currentTime={currentTime}
              duration={audioDuration || activeSession.durationSeconds}
              isPlaying={isPlaying}
              playbackRate={playbackRate}
              embedDisabled={activeSession.source.embedDisabled}
              onControllerReady={handleYoutubeControllerReady}
              onPlayStateChange={setIsPlaying}
              onDurationChange={setAudioDuration}
              onRateChangeState={setPlaybackRate}
              onEmbedDisabled={handleYoutubeEmbedDisabled}
              onTogglePlay={handleTogglePlay}
              onSeek={handleSeekAndPlay}
              onRateChange={handleRateChange}
            />
          ) : (
            <AudioPlayerBar
              audioRef={audioRef}
              audioUrl={audioUrl}
              title={activeSession.title}
              source={activeSession.source}
              currentTime={currentTime}
              duration={audioDuration || activeSession.durationSeconds}
              isPlaying={isPlaying}
              playbackRate={playbackRate}
              onTogglePlay={handleTogglePlay}
              onSeek={handleSeekAndPlay}
              onRateChange={handleRateChange}
              onReattachAudio={handleReattachAudio}
            />
          )}

          <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6 text-base">
            {/* 若本課程因額度用完而暫停（含重整頁面或隔天回來載入歷史紀錄），在工作區最上方顯示暫停卡片 */}
            {(activeSession.quotaPause || activeSession.status === 'paused_quota') && !isProcessing && (
              <QuotaPauseCard
                session={activeSession}
                isProcessing={isProcessing}
                onContinueAfterRecovery={handleContinueAfterRecovery}
                onRetryProbeOnce={handleRetryProbeOnce}
                onSwitchTranscriptionModel={handleSwitchTranscriptionModel}
                onSwitchAnalysisModel={handleSwitchAnalysisModel}
              />
            )}

            {/* 若本課程上次在處理／上傳中途被中斷，顯示白話續跑卡片（不自動啟動） */}
            {activeSession.interruptedInfo &&
              !activeSession.quotaPause &&
              activeSession.status !== 'paused_quota' &&
              !isProcessing && (
                <InterruptedSessionCard
                  session={activeSession}
                  hasLocalAudioBlob={activeSessionHasAudioBlob}
                  isProcessing={isProcessing}
                  onContinueProcessing={handleContinueAfterRecovery}
                  onContinueAnalysis={handleContinueInterruptedAnalysis}
                  onRestartInterruptedUpload={handleRestartInterruptedUpload}
                  onReattachAudio={handleReattachAudio}
                />
              )}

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
                sessionMeta={{
                  title: activeSession.title,
                  durationSeconds: activeSession.durationSeconds,
                  source: activeSession.source,
                }}
                externalVideoId={externalWatchVideoId}
                segments={activeSession.segments}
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
                onResetDefaultModel={() => void handleResetDefaultModel('analysis')}
                externalVideoId={externalWatchVideoId}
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
                onResetDefaultModel={() => void handleResetDefaultModel('analysis')}
                externalVideoId={externalWatchVideoId}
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
                onResetDefaultModel={() => void handleResetDefaultModel('analysis')}
                externalVideoId={externalWatchVideoId}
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

      {/* 存取密碼驗證彈窗 */}
      {accessRequired && (
        <AccessCodeModal
          locked={accessLocked}
          error={accessError}
          isVerifying={isVerifyingAccess}
          onSubmit={(code) => void handleVerifyAccessCode(code)}
        />
      )}

      {/* 專供 PDF 列印輸出的隱藏排版區 */}
      {activeSession && <PrintableReport session={activeSession} scope={exportScope} />}
    </div>
  );
}
