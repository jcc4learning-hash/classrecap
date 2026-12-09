import type { LectureSession } from '../types/lecture';
import { formatLectureSourceLabel, groupUtterancesByTopic, secondsToHms } from '../utils/lectureLogic';

export type PdfExportScope = 'all' | 'transcript' | 'summary' | 'quiz' | 'critical';

interface PrintableReportProps {
  session: LectureSession;
  scope: PdfExportScope;
}

export function PrintableReport({ session, scope }: PrintableReportProps) {
  const showTranscript = scope === 'all' || scope === 'transcript';
  const showSummary = scope === 'all' || scope === 'summary';
  const showQuiz = scope === 'all' || scope === 'quiz';
  const showCritical = scope === 'all' || scope === 'critical';

  const safeTranscript = Array.isArray(session.transcript) ? session.transcript : [];
  const topicGroups = groupUtterancesByTopic(safeTranscript);

  const summary = session.summary;
  const summaryOutline = Array.isArray(summary?.outline) ? summary.outline : [];
  const summaryKeyPoints = Array.isArray(summary?.keyPoints) ? summary.keyPoints : [];
  const summaryGlossary = Array.isArray(summary?.glossary) ? summary.glossary : [];
  const summaryReminders = Array.isArray(summary?.teacherReminders) ? summary.teacherReminders : [];
  const summaryActionItems = Array.isArray(summary?.actionItems) ? summary.actionItems : [];

  const quizQuestions = Array.isArray(session.quiz?.questions) ? session.quiz.questions : [];

  const critical = session.criticalThinking;
  const criticalAssumptions = Array.isArray(critical?.assumptions) ? critical.assumptions : [];
  const criticalCounterpoints = Array.isArray(critical?.counterpoints) ? critical.counterpoints : [];
  const criticalEvidenceChecks = Array.isArray(critical?.evidenceChecks) ? critical.evidenceChecks : [];
  const criticalSocraticQuestions = Array.isArray(critical?.socraticQuestions)
    ? critical.socraticQuestions
    : [];

  return (
    <div className="hidden print:block text-slate-900 space-y-6">
      <header className="border-b-2 border-slate-900 pb-4">
        <h1 className="text-2xl font-bold">{session.title}</h1>
        <p className="text-xs text-slate-600 mt-1">
          來源：{formatLectureSourceLabel(session.source, session.title)} · 檔案／名稱：{session.fileName} · 時長：{secondsToHms(session.durationSeconds)} · 匯出時間：
          {new Date().toLocaleString('zh-TW', { hour12: false })}
        </p>
        {session.source?.url && (
          <p className="text-xs text-slate-600 mt-0.5 break-all">
            原始連結：{session.source.url}
          </p>
        )}
      </header>

      {showSummary && summary && (
        <section className="space-y-4">
          <h2 className="text-xl font-bold border-b border-slate-300 pb-1">重點整理</h2>
          <p className="font-semibold">一句話總結：{summary.oneSentenceSummary || '—'}</p>

          <div>
            <h3 className="font-bold mb-1">本堂課大綱</h3>
            <ul className="list-disc pl-5 space-y-1 text-sm">
              {summaryOutline.map((o, i) => (
                <li key={i}>
                  [{secondsToHms(o.startSeconds)}] <strong>{o.topic}</strong>：{o.summary}
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h3 className="font-bold mb-1">核心重點</h3>
            <ul className="list-disc pl-5 space-y-1 text-sm">
              {summaryKeyPoints.map((k, i) => (
                <li key={i}>
                  [{secondsToHms(k.startSeconds)}] {k.point}
                </li>
              ))}
            </ul>
          </div>

          {summaryGlossary.length > 0 && (
            <div>
              <h3 className="font-bold mb-1">名詞與概念解釋</h3>
              <ul className="list-disc pl-5 space-y-1 text-sm">
                {summaryGlossary.map((g, i) => (
                  <li key={i}>
                    <strong>{g.term}</strong> [{secondsToHms(g.startSeconds)}]：{g.definition}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {summaryReminders.length > 0 && (
            <div>
              <h3 className="font-bold mb-1">老師強調或提醒</h3>
              <ul className="list-disc pl-5 space-y-1 text-sm">
                {summaryReminders.map((r, i) => (
                  <li key={i}>
                    （{r.category}）[{secondsToHms(r.startSeconds)}] {r.text}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {summaryActionItems.length > 0 && (
            <div>
              <h3 className="font-bold mb-1">待辦與作業事項</h3>
              <ul className="list-disc pl-5 space-y-1 text-sm">
                {summaryActionItems.map((a, i) => (
                  <li key={i}>
                    {a.task} {a.deadline ? `（期限：${a.deadline}）` : ''} [{secondsToHms(a.startSeconds)}]
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {showQuiz && session.quiz && quizQuestions.length > 0 && (
        <section className="space-y-4">
          <h2 className="text-xl font-bold border-b border-slate-300 pb-1">
            模擬考題（含標準答案與解析）
          </h2>
          <div className="space-y-4">
            {quizQuestions.map((q, i) => (
              <div key={q.id} className="print-break-inside-avoid border border-slate-300 rounded p-3 text-sm space-y-1">
                <p className="font-bold">
                  {i + 1}. [{q.conceptTag} · {q.difficulty}] {q.question}
                </p>
                {Array.isArray(q.options) && q.options.length > 0 && (
                  <ul className="pl-5 list-alpha space-y-0.5">
                    {q.options.map((opt, oi) => (
                      <li key={oi}>• {opt}</li>
                    ))}
                  </ul>
                )}
                <p>
                  <strong>答案：</strong>
                  {Array.isArray(q.correctAnswer)
                    ? q.correctAnswer.join('、')
                    : q.correctAnswer}
                </p>
                <p>
                  <strong>解析：</strong>
                  {q.explanation} [{secondsToHms(q.startSeconds)}]
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {showCritical && critical && (
        <section className="space-y-4">
          <h2 className="text-xl font-bold border-b border-slate-300 pb-1">批判性思考</h2>
          <p className="text-xs italic">{critical.honestyDisclaimer || ''}</p>

          <div>
            <h3 className="font-bold mb-1">前提假設</h3>
            <ul className="list-disc pl-5 space-y-1 text-sm">
              {criticalAssumptions.map((a, i) => (
                <li key={i}>
                  [{secondsToHms(a.startSeconds)}] <strong>{a.statement}</strong> — {a.implicitAssumption}
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h3 className="font-bold mb-1">反面觀點</h3>
            <ul className="list-disc pl-5 space-y-1 text-sm">
              {criticalCounterpoints.map((c, i) => (
                <li key={i}>
                  [{secondsToHms(c.startSeconds)}] <strong>{c.mainClaim}</strong>（{c.schoolOrAngle}）：{c.counterpoint}
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h3 className="font-bold mb-1">證據檢驗</h3>
            <ul className="list-disc pl-5 space-y-1 text-sm">
              {criticalEvidenceChecks.map((e, i) => (
                <li key={i}>
                  [{e.status}] [{secondsToHms(e.startSeconds)}] {e.claim} — {e.note}
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h3 className="font-bold mb-1">蘇格拉底式提問</h3>
            <ol className="list-decimal pl-5 space-y-2 text-sm">
              {criticalSocraticQuestions.map((s) => (
                <li key={s.id}>
                  <div>
                    [{s.level}] {s.question}
                  </div>
                  {s.userResponse && <div className="mt-0.5">我的思考：{s.userResponse}</div>}
                  {s.aiFeedback && <div className="mt-0.5">AI 回饋：{s.aiFeedback}</div>}
                </li>
              ))}
            </ol>
          </div>
        </section>
      )}

      {showTranscript && topicGroups.length > 0 && (
        <section className="space-y-4">
          <h2 className="text-xl font-bold border-b border-slate-300 pb-1">完整逐字稿</h2>
          {topicGroups.map((g, gi) => (
            <div key={gi} className="space-y-1">
              <h3 className="font-bold text-base mt-3">{g.topic}</h3>
              {(Array.isArray(g.utterances) ? g.utterances : []).map((u) => (
                <p key={u.id} className="text-sm leading-relaxed">
                  <span className="font-mono text-xs mr-1">[{secondsToHms(u.startSeconds)}]</span>
                  <strong>{u.speaker}：</strong>
                  {u.text}
                </p>
              ))}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
