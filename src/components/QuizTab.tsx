import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Layers,
  Loader2,
  RefreshCw,
  RotateCw,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  PlainErrorDetail,
  QuizAttempt,
  QuizDifficulty,
  QuizQuestion,
  QuizState,
} from '../types/lecture';
import {
  calculateQuizStats,
  gradeObjectiveQuestion,
  secondsToHms,
} from '../utils/lectureLogic';
import { ErrorCard } from './ErrorCard';
import { TimestampAction } from './TimestampAction';

const QUESTION_TYPE_LABELS: Record<QuizQuestion['type'], string> = {
  single_choice: '單選題',
  multiple_choice: '複選題',
  fill_blank: '填充題',
  short_answer: '簡答題',
  scenario: '情境應用題',
};

interface QuizTabProps {
  quiz?: QuizState;
  isQuizStale?: boolean;
  isGenerating: boolean;
  error: PlainErrorDetail | null;
  onGenerateQuiz: (count: number, difficulty: QuizDifficulty, wrongTopics?: string[]) => void;
  onSaveAttempt: (attempt: QuizAttempt) => void;
  onGradeSubjective: (
    question: QuizQuestion,
    userAnswer: string,
  ) => Promise<{ score: number; isCorrect: boolean; feedback: string }>;
  onSeekAndPlay: (seconds: number) => void;
  onResetDefaultModel?: () => void;
  externalVideoId?: string;
}

export function QuizTab({
  quiz,
  isQuizStale = false,
  isGenerating,
  error,
  onGenerateQuiz,
  onSaveAttempt,
  onGradeSubjective,
  onSeekAndPlay,
  onResetDefaultModel,
  externalVideoId,
}: QuizTabProps) {
  const [count, setCount] = useState<number>(
    quiz?.count && [10, 15, 20, 30].includes(quiz.count) ? quiz.count : 15,
  );
  const [difficulty, setDifficulty] = useState<QuizDifficulty>(quiz?.difficulty || '進階');
  const [mode, setMode] = useState<'all' | 'wrong' | 'flashcards'>('all');
  const [draftAnswers, setDraftAnswers] = useState<Record<string, string | string[]>>({});
  const [gradingId, setGradingId] = useState<string | null>(null);
  const [gradeError, setGradeError] = useState<PlainErrorDetail | null>(null);

  // 記憶卡狀態
  const [cardIndex, setCardIndex] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);

  const questions = quiz?.questions ?? [];
  const attempts = quiz?.attempts ?? {};
  const wrongIds = quiz?.wrongIds ?? [];
  const flashcards = quiz?.flashcards ?? [];

  const stats = useMemo(
    () => calculateQuizStats(questions, attempts),
    [questions, attempts],
  );

  const displayedQuestions = useMemo(() => {
    if (mode === 'wrong') {
      return questions.filter((q) => wrongIds.includes(q.id));
    }
    return questions;
  }, [mode, questions, wrongIds]);

  const wrongConceptTags = useMemo(() => {
    const tags = questions
      .filter((q) => wrongIds.includes(q.id))
      .map((q) => q.conceptTag);
    return Array.from(new Set(tags));
  }, [questions, wrongIds]);

  const handleToggleMultiChoice = (qId: string, option: string) => {
    const current = Array.isArray(draftAnswers[qId]) ? (draftAnswers[qId] as string[]) : [];
    const next = current.includes(option)
      ? current.filter((x) => x !== option)
      : [...current, option];
    setDraftAnswers((prev) => ({ ...prev, [qId]: next }));
  };

  const handleSubmitQuestion = async (q: QuizQuestion) => {
    const draft = draftAnswers[q.id];
    if (
      draft === undefined ||
      (typeof draft === 'string' && !draft.trim()) ||
      (Array.isArray(draft) && draft.length === 0)
    ) {
      return;
    }

    if (q.type === 'short_answer' || q.type === 'scenario') {
      setGradingId(q.id);
      setGradeError(null);
      try {
        const result = await onGradeSubjective(q, String(draft));
        onSaveAttempt({
          questionId: q.id,
          userAnswer: String(draft),
          isCorrect: result.isCorrect,
          score: result.score,
          aiFeedback: result.feedback,
          answeredAt: Date.now(),
        });
      } catch (err) {
        const plain = (err as { plainError?: PlainErrorDetail })?.plainError;
        if (plain) setGradeError(plain);
      } finally {
        setGradingId(null);
      }
      return;
    }

    const isCorrect = gradeObjectiveQuestion(q, draft);
    onSaveAttempt({
      questionId: q.id,
      userAnswer: draft,
      isCorrect,
      answeredAt: Date.now(),
    });
  };

  if (error && !quiz) {
    return (
      <ErrorCard
        error={error}
        onRetry={() => onGenerateQuiz(count, difficulty)}
        retryLabel="重新產生模擬考題"
        onResetDefaultModel={onResetDefaultModel}
      />
    );
  }

  return (
    <div className="space-y-6">
      {isQuizStale && quiz && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 flex flex-wrap items-center gap-2 text-xs sm:text-sm text-amber-950 dark:text-amber-200"
        >
          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <span>逐字稿已補上新的片段，目前的考題是舊版本。</span>
          <button
            type="button"
            disabled={isGenerating}
            onClick={() => onGenerateQuiz(count, difficulty)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            {isGenerating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            重新出題
          </button>
          <span className="text-amber-800 dark:text-amber-300">
            （會清除目前作答紀錄）
          </span>
        </div>
      )}

      {/* 題數、難易度與模式控制列 */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="測驗模式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'all'}
              onClick={() => setMode('all')}
              className={`px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'all'
                  ? 'bg-sky-700 text-white dark:bg-sky-500 dark:text-slate-950'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              全部題目（{questions.length}）
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'wrong'}
              onClick={() => setMode('wrong')}
              className={`px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'wrong'
                  ? 'bg-sky-700 text-white dark:bg-sky-500 dark:text-slate-950'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              錯題本（{wrongIds.length}）
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'flashcards'}
              onClick={() => {
                setMode('flashcards');
                setCardIndex(0);
                setIsFlipped(false);
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'flashcards'
                  ? 'bg-sky-700 text-white dark:bg-sky-500 dark:text-slate-950'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              記憶卡模式（{flashcards.length}）
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <label className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
              題數
              <select
                value={count}
                onChange={(e) => setCount(Number(e.target.value))}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
              >
                {[10, 15, 20, 30].map((n) => (
                  <option key={n} value={n}>
                    {n} 題
                  </option>
                ))}
              </select>
            </label>

            <label className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
              難度
              <select
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as QuizDifficulty)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="基礎">基礎</option>
                <option value="進階">進階</option>
                <option value="困難">困難</option>
              </select>
            </label>

            <button
              type="button"
              disabled={isGenerating}
              onClick={() => onGenerateQuiz(count, difficulty)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              {isGenerating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              {quiz ? '重新出題' : '產生考題'}
            </button>
          </div>
        </div>

        {/* 作答統計與各概念標籤掌握度 */}
        {questions.length > 0 && (
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4 text-xs sm:text-sm tabular-nums">
              <span className="text-slate-600 dark:text-slate-300">
                已作答：<strong className="text-slate-900 dark:text-white">{stats.answeredCount} / {stats.totalQuestions}</strong>
              </span>
              <span className="text-slate-600 dark:text-slate-300">
                正確率：<strong className="text-sky-700 dark:text-sky-400">{stats.accuracyPercent}%</strong>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              {stats.conceptMastery.slice(0, 4).map((m) => (
                <span key={m.conceptTag}>
                  {m.conceptTag}：{m.answered > 0 ? `${m.accuracyPercent}%` : '未作答'}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {error && (
        <ErrorCard
          error={error}
          onRetry={() => onGenerateQuiz(count, difficulty)}
          onResetDefaultModel={onResetDefaultModel}
        />
      )}
      {gradeError && (
        <ErrorCard
          error={gradeError}
          onResetDefaultModel={
            onResetDefaultModel
              ? () => {
                  setGradeError(null);
                  onResetDefaultModel();
                }
              : undefined
          }
        />
      )}

      {isGenerating && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-3">
          <Loader2 className="w-7 h-7 animate-spin text-sky-700 dark:text-sky-400 mx-auto" />
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            正在針對老師強調的重點與艱深概念命題（{count} 題・{difficulty}）…
          </p>
        </div>
      )}

      {!isGenerating && !quiz && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            選擇上方的題數與難度後，點擊即可生成包含單選、複選、填充、簡答、情境應用題與記憶卡的專屬測驗。
          </p>
          <button
            type="button"
            onClick={() => onGenerateQuiz(count, difficulty)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-sky-700 hover:bg-sky-800 text-white dark:bg-sky-500 dark:text-slate-950 transition-colors cursor-pointer"
          >
            <Sparkles className="w-4 h-4" />
            立即產生模擬考題
          </button>
        </div>
      )}

      {/* 記憶卡模式 */}
      {!isGenerating && quiz && mode === 'flashcards' && (
        <div className="max-w-2xl mx-auto space-y-5">
          {flashcards.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500">
              尚未產生記憶卡，請點擊上方「重新出題」。
            </div>
          ) : (
            (() => {
              const card = flashcards[Math.min(cardIndex, flashcards.length - 1)];
              return (
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    <span>
                      記憶卡 {cardIndex + 1} / {flashcards.length} · {card.conceptTag}
                    </span>
                    <TimestampAction
                      seconds={card.startSeconds}
                      externalVideoId={externalVideoId}
                      onSeekAndPlay={onSeekAndPlay}
                      label={`[${secondsToHms(card.startSeconds)}] 回聽原段`}
                      className="px-2 py-0.5 rounded font-mono bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 cursor-pointer"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => setIsFlipped((f) => !f)}
                    className="w-full min-h-[240px] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-8 text-center flex flex-col items-center justify-center gap-4 hover:border-sky-400 dark:hover:border-sky-600 transition-colors cursor-pointer"
                  >
                    <span className="text-xs font-medium text-sky-700 dark:text-sky-400">
                      {isFlipped ? '背面答案（點擊翻回問題）' : '正面問題（點擊翻開答案）'}
                    </span>
                    <p className="text-lg sm:text-xl font-semibold text-slate-900 dark:text-slate-100 leading-relaxed max-w-xl">
                      {isFlipped ? card.back : card.front}
                    </p>
                  </button>

                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      disabled={cardIndex === 0}
                      onClick={() => {
                        setCardIndex((i) => Math.max(0, i - 1));
                        setIsFlipped(false);
                      }}
                      className="inline-flex items-center gap-1 px-4 py-2 rounded-lg text-sm font-medium border border-slate-300 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <ChevronLeft className="w-4 h-4" />
                      上一張
                    </button>

                    <button
                      type="button"
                      onClick={() => setIsFlipped((f) => !f)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium text-sky-700 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
                    >
                      <RotateCw className="w-4 h-4" />
                      翻轉記憶卡
                    </button>

                    <button
                      type="button"
                      disabled={cardIndex >= flashcards.length - 1}
                      onClick={() => {
                        setCardIndex((i) => Math.min(flashcards.length - 1, i + 1));
                        setIsFlipped(false);
                      }}
                      className="inline-flex items-center gap-1 px-4 py-2 rounded-lg text-sm font-medium border border-slate-300 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      下一張
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })()
          )}
        </div>
      )}

      {/* 錯題重練提示欄 */}
      {!isGenerating && quiz && mode === 'wrong' && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-4">
          <div className="text-sm text-slate-800 dark:text-slate-200">
            {wrongIds.length === 0
              ? '目前錯題本是空的！先完成題目，答錯的題目會自動收錄於此。'
              : `錯題本共有 ${wrongIds.length} 題，涵蓋概念：${wrongConceptTags.join('、')}`}
          </div>
          {wrongIds.length > 0 && (
            <button
              type="button"
              disabled={isGenerating}
              onClick={() => onGenerateQuiz(Math.max(5, Math.min(count, 10)), difficulty, wrongConceptTags)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-amber-600 hover:bg-amber-700 text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              產生「類似但換個情境」的新題目
            </button>
          )}
        </div>
      )}

      {/* 題目清單（全部題目或錯題本） */}
      {!isGenerating && quiz && mode !== 'flashcards' && (
        <div className="space-y-5">
          {displayedQuestions.map((q, idx) => {
            const attempt = attempts[q.id];
            const draft = draftAnswers[q.id];
            const isSub = q.type === 'short_answer' || q.type === 'scenario';

            return (
              <article
                key={q.id}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      第 {idx + 1} 題
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{QUESTION_TYPE_LABELS[q.type]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{q.difficulty}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-sky-700 dark:text-sky-400 font-medium">
                      {q.conceptTag}
                    </span>
                  </div>

                  <TimestampAction
                    seconds={q.startSeconds}
                    externalVideoId={externalVideoId}
                    onSeekAndPlay={onSeekAndPlay}
                    label={`[${secondsToHms(q.startSeconds)}] 回聽原段`}
                    className="px-2 py-0.5 rounded font-mono tabular-nums bg-slate-100 dark:bg-slate-800 text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 cursor-pointer"
                  />
                </div>

                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-relaxed">
                  {q.question}
                </h3>

                {/* 作答區 */}
                {q.type === 'single_choice' && q.options && (
                  <div className="space-y-2">
                    {q.options.map((opt) => {
                      const selected = (attempt ? attempt.userAnswer : draft) === opt;
                      return (
                        <label
                          key={opt}
                          className={`flex items-start gap-3 rounded-xl border p-3 text-sm cursor-pointer transition-colors ${
                            selected
                              ? 'border-sky-600 bg-sky-50/70 dark:border-sky-400 dark:bg-sky-950/30'
                              : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          <input
                            type="radio"
                            name={`q-${q.id}`}
                            checked={selected}
                            onChange={() =>
                              setDraftAnswers((prev) => ({ ...prev, [q.id]: opt }))
                            }
                            className="mt-1 accent-sky-700 dark:accent-sky-400"
                          />
                          <span className="text-slate-800 dark:text-slate-200">{opt}</span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {q.type === 'multiple_choice' && q.options && (
                  <div className="space-y-2">
                    {q.options.map((opt) => {
                      const list = Array.isArray(draft)
                        ? draft
                        : Array.isArray(attempt?.userAnswer)
                          ? attempt.userAnswer
                          : [];
                      const checked = list.includes(opt);
                      return (
                        <label
                          key={opt}
                          className={`flex items-start gap-3 rounded-xl border p-3 text-sm cursor-pointer transition-colors ${
                            checked
                              ? 'border-sky-600 bg-sky-50/70 dark:border-sky-400 dark:bg-sky-950/30'
                              : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => handleToggleMultiChoice(q.id, opt)}
                            className="mt-1 accent-sky-700 dark:accent-sky-400"
                          />
                          <span className="text-slate-800 dark:text-slate-200">{opt}</span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {q.type === 'fill_blank' && (
                  <input
                    type="text"
                    placeholder="請輸入填充答案…"
                    value={
                      typeof draft === 'string'
                        ? draft
                        : typeof attempt?.userAnswer === 'string'
                          ? attempt.userAnswer
                          : ''
                    }
                    onChange={(e) =>
                      setDraftAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
                  />
                )}

                {isSub && (
                  <textarea
                    rows={3}
                    placeholder="請寫下你的作答，送出後由 AI 依標準答案批改並給予回饋…"
                    value={
                      typeof draft === 'string'
                        ? draft
                        : typeof attempt?.userAnswer === 'string'
                          ? attempt.userAnswer
                          : ''
                    }
                    onChange={(e) =>
                      setDraftAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
                  />
                )}

                {/* 送出作答按鈕 */}
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={gradingId === q.id}
                    onClick={() => handleSubmitQuestion(q)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-sky-700 hover:bg-sky-800 text-white dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {gradingId === q.id && <Loader2 className="w-4 h-4 animate-spin" />}
                    {isSub ? '送出請 AI 批改' : attempt ? '重新作答核對' : '送出答案'}
                  </button>
                </div>

                {/* 作答結果與解析（先作答才顯示） */}
                {attempt && (
                  <div
                    className={`rounded-xl border p-4 space-y-2 text-sm ${
                      attempt.isCorrect
                        ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/30'
                        : 'border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/30'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-semibold">
                      {attempt.isCorrect ? (
                        <>
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                          <span className="text-emerald-900 dark:text-emerald-200">
                            {typeof attempt.score === 'number'
                              ? `通過（AI 評分：${attempt.score} 分）`
                              : '答對了！'}
                          </span>
                        </>
                      ) : (
                        <>
                          <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                          <span className="text-rose-900 dark:text-rose-200">
                            {typeof attempt.score === 'number'
                              ? `待加強（AI 評分：${attempt.score} 分，已自動加入錯題本）`
                              : '答錯了（已自動加入錯題本）'}
                          </span>
                        </>
                      )}
                    </div>

                    {attempt.aiFeedback && (
                      <p className="text-slate-800 dark:text-slate-200 leading-relaxed">
                        <strong>AI 批改回饋：</strong>
                        {attempt.aiFeedback}
                      </p>
                    )}

                    <p className="text-slate-800 dark:text-slate-200 leading-relaxed">
                      <strong>標準答案：</strong>
                      {Array.isArray(q.correctAnswer)
                        ? q.correctAnswer.join('、')
                        : q.correctAnswer}
                    </p>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                      <strong>詳細解析：</strong>
                      {q.explanation}
                    </p>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
