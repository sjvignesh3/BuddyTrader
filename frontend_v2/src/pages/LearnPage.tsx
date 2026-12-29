// -----------------------------------------------------------------------------
// Learn — the CPR and intraday trading course.
//
// Public like Gold Round-Up (see App.tsx): lessons are static content, the
// example charts are static files under /learn, and progress is kept in this
// browser (lib/learnStore.ts), so nothing here calls the Plutus API. When the
// owner is signed in, learn/sync.ts additionally mirrors progress to the API.
//
// Routes under /learn:
//   (index)        dashboard — progress, next step, due reviews
//   l/:id          a lesson                 check/:part   a part's checkpoint
//   review         spaced-review questions  practice      long / short / wait scenarios
//   replay         candle-by-candle days    journal       paper trading journal
//   tools          calculators
// -----------------------------------------------------------------------------
import { useEffect, useMemo, useState } from "react";
import { Link, NavLink, Navigate, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { LESSONS, PARTS, QUESTIONS, lessonIndex, partOfLesson } from "../learn/content";
import { GLOSSARY, SHEETS } from "../learn/content/reference";
import { partName, type Lesson, type Part, type Question } from "../learn/types";
import { Blocks, Md, Note, QuizCard } from "../components/learn/Blocks";
import { CostCalc, CprCalc, ExpectancyCalc, RoomCalc, SizeCalc } from "../components/learn/Calculators";
import ScenarioTrainer from "../components/learn/ScenarioTrainer";
import ReplayTrainer from "../components/learn/ReplayTrainer";
import PaperJournal from "../components/learn/PaperJournal";
import { FigChart } from "../components/learn/DayChart";
import { useIndex } from "../learn/data";
import { useLearnSync } from "../learn/sync";
import { nowIso, replaceLearn, todayIso, updateLearn, useLearn } from "../lib/learnStore";
import {
  PASS_PCT, attemptVerdict, bestAttempt, checkpointPassed, dueReviewIds, gradeCheckpoint,
  journalStats, lessonsToRevisit, normaliseState, recordAnswer, type CheckpointAttempt,
  type LearnState,
} from "../lib/learnProgress";

// ---- Helpers ----------------------------------------------------------------------

function nextStep(state: LearnState): { to: string; label: string } {
  for (const part of PARTS) {
    const todo = part.lessons.find((l) => !state.lessons[l.id]);
    if (todo) return { to: `/learn/l/${todo.id}`, label: `Lesson ${todo.id} — ${todo.title}` };
    if (!checkpointPassed(state, part.id)) {
      return { to: `/learn/check/${part.id}`, label: `${partName(part)} checkpoint` };
    }
  }
  return { to: "/learn/replay", label: "Replay trainer — keep building your paper record" };
}

function partProgress(state: LearnState, part: Part) {
  const done = part.lessons.filter((l) => state.lessons[l.id]).length;
  return { done, total: part.lessons.length, passed: checkpointPassed(state, part.id),
           best: bestAttempt(state, part.id) };
}

/** Deterministic shuffle so a retry shows a different draw but a refresh does not. */
function seeded<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let s = seed * 9301 + 49297;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4 sm:p-5 ${className}`}>
      {children}
    </section>
  );
}

const btn = "inline-flex items-center justify-center px-4 py-2 rounded-xl text-sm font-semibold transition-colors";
const btnPrimary = `${btn} bg-teal-700 text-white hover:bg-teal-800 shadow-card disabled:opacity-40 disabled:cursor-not-allowed`;
const btnGhost = `${btn} bg-brand-panel ring-1 ring-brand-border hover:bg-brand-soft`;

// ---- Outline (sidebar) -------------------------------------------------------------

function Outline({ onNavigate }: { onNavigate?: () => void }) {
  const state = useLearn();
  const due = dueReviewIds(state, todayIso()).length;
  const item = ({ isActive }: { isActive: boolean }) =>
    `flex items-start gap-2 px-2.5 py-1.5 rounded-lg text-[13px] leading-snug transition-colors ${
      isActive ? "bg-teal-700 text-white" : "text-brand-text hover:bg-brand-soft"}`;
  const tool = (to: string, label: string, badge?: number) => (
    <NavLink to={to} className={item} onClick={onNavigate} end>
      <span className="flex-1">{label}</span>
      {!!badge && <span className="px-1.5 rounded-full bg-amber-500 text-white text-[10px] font-bold">{badge}</span>}
    </NavLink>
  );
  return (
    <nav className="space-y-4">
      <div className="space-y-0.5">
        {tool("/learn", "Overview")}
        {tool("/learn/review", "Review queue", due)}
        {tool("/learn/practice", "Scenario practice")}
        {tool("/learn/replay", "Replay trainer")}
        {tool("/learn/journal", "Paper journal")}
        {tool("/learn/tools", "Calculators")}
        {tool("/learn/reference", "Reference sheets")}
      </div>
      {PARTS.map((part) => {
        const pr = partProgress(state, part);
        return (
          <div key={part.id}>
            <div className="px-2.5 text-[10px] font-bold uppercase tracking-widest text-brand-mute flex justify-between">
              <span>{partName(part)}</span>
              <span>{pr.passed ? "passed" : `${pr.done}/${pr.total}`}</span>
            </div>
            <div className="px-2.5 font-display font-semibold text-sm mb-1">{part.title}</div>
            <div className="space-y-0.5">
              {part.lessons.map((l) => (
                <NavLink key={l.id} to={`/learn/l/${l.id}`} className={item} onClick={onNavigate}>
                  <span className={`shrink-0 w-4 text-center ${state.lessons[l.id] ? "text-teal-500" : "opacity-40"}`}>
                    {state.lessons[l.id] ? "✓" : "○"}
                  </span>
                  <span>{l.id} {l.title}</span>
                </NavLink>
              ))}
              <NavLink to={`/learn/check/${part.id}`} className={item} onClick={onNavigate}>
                <span className={`shrink-0 w-4 text-center ${pr.passed ? "text-teal-500" : "opacity-40"}`}>
                  {pr.passed ? "✓" : "◇"}
                </span>
                <span>Checkpoint{pr.best && !pr.passed ? ` · best ${pr.best.pct}%` : ""}</span>
              </NavLink>
            </div>
          </div>
        );
      })}
    </nav>
  );
}

// ---- Dashboard -----------------------------------------------------------------------

function Dashboard() {
  const state = useLearn();
  const ix = useIndex();
  const next = nextStep(state);
  const doneLessons = LESSONS.filter((l) => state.lessons[l.id]).length;
  const passedParts = PARTS.filter((p) => checkpointPassed(state, p.id)).length;
  const due = dueReviewIds(state, todayIso()).length;
  const scen = Object.values(state.scenarios);
  const stats = journalStats(state.paper);
  const pct = Math.round((doneLessons / LESSONS.length) * 100);
  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-3xl font-bold tracking-tight">
          Learn <span className="text-teal-700">CPR &amp; intraday trading</span>
        </h1>
        <p className="text-sm text-brand-mute mt-1.5 max-w-2xl">
          A complete course for trading Indian stocks intraday with the Central Pivot Range — from how a short works to a
          tested, written trading process. Built for studying outside market hours: every chart is a saved real session
          you can step through candle by candle.
        </p>
      </div>

      <Card>
        <div className="flex flex-wrap items-center gap-4 justify-between">
          <div className="min-w-0">
            <div className="text-[10px] font-bold uppercase tracking-widest text-brand-mute">Your next step</div>
            <div className="font-display font-semibold text-lg mt-0.5">{next.label}</div>
          </div>
          <Link to={next.to} className={btnPrimary}>{doneLessons ? "Continue" : "Start the course"}</Link>
        </div>
        <div className="mt-4 h-2 rounded-full bg-brand-soft ring-1 ring-brand-border overflow-hidden">
          <div className="h-full bg-teal-600 rounded-full" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-3 grid grid-cols-2 sm:grid-cols-5 gap-2 text-sm">
          <Fact label="Lessons done" value={`${doneLessons} / ${LESSONS.length}`} />
          <Fact label="Checkpoints passed" value={`${passedParts} / ${PARTS.length}`} />
          <Fact label="Reviews due" value={String(due)} to="/learn/review" />
          <Fact label="Scenarios decided" value={`${scen.length}${ix.data ? ` / ${ix.data.scenarios.length}` : ""}`} to="/learn/practice" />
          <Fact label="Paper trades closed" value={String(stats.closed)} to="/learn/journal" />
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {PARTS.map((part) => {
          const pr = partProgress(state, part);
          return (
            <Card key={part.id}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-[10px] font-bold uppercase tracking-widest text-brand-mute">{partName(part)}</div>
                  <div className="font-display font-semibold text-lg leading-tight">{part.title}</div>
                </div>
                <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ring-1 ${
                  pr.passed ? "bg-teal-50 text-teal-800 ring-teal-200"
                  : pr.done ? "bg-amber-50 text-amber-800 ring-amber-200"
                  : "bg-brand-soft text-brand-mute ring-brand-border"}`}>
                  {pr.passed ? "Passed" : pr.done ? "In progress" : "Not started"}
                </span>
              </div>
              <p className="mt-1.5 text-sm text-brand-mute leading-relaxed">{part.goal}</p>
              {part.after && <p className="mt-1 text-xs text-brand-mute italic">{part.after}</p>}
              <div className="mt-3 flex flex-wrap gap-1.5">
                {part.lessons.map((l) => (
                  <Link key={l.id} to={`/learn/l/${l.id}`} title={l.title}
                        className={`px-2 py-1 rounded-lg text-xs font-medium ring-1 ${state.lessons[l.id]
                          ? "bg-teal-50 text-teal-800 ring-teal-200"
                          : "bg-brand-soft text-brand-text ring-brand-border hover:ring-teal-600"}`}>
                    {l.id}
                  </Link>
                ))}
                <Link to={`/learn/check/${part.id}`}
                      className={`px-2 py-1 rounded-lg text-xs font-semibold ring-1 ${pr.passed
                        ? "bg-teal-700 text-white ring-teal-700"
                        : "bg-brand-panel text-brand-accent ring-brand-border hover:ring-teal-600"}`}>
                  Checkpoint{pr.best ? ` ${pr.best.pct}%` : ""}
                </Link>
              </div>
            </Card>
          );
        })}
      </div>

      <Card>
        <h2 className="font-display font-semibold text-lg">How this course checks you</h2>
        <ul className="mt-2 ml-5 list-disc text-sm leading-relaxed text-brand-text/90 space-y-1">
          <li>Each lesson ends with questions marked on the spot. A missed question returns in the review queue after 1, 3 and 7 days.</li>
          <li>Each part ends with a checkpoint. You pass at {PASS_PCT}% with no must-know question missed; otherwise it tells you which lessons to revisit and draws new questions next time.</li>
          <li>Scenario practice shows a real chart up to a decision candle and asks long, short or stay out. It is marked against the checklist — never against what the price did next.</li>
          <li>The replay trainer plays a real session one candle at a time and logs your trades to the paper journal, costs included.</li>
          <li>From Part 2, each checkpoint also gives a chart task for TradingView. Send the screenshot in chat for a review of your levels and reasoning.</li>
          <li>Parts 11 to 18 were added after the core ten. They sit in the list where they are best read: the TradingView toolkit after Part 1; the deep dives on fake breakouts, market context, higher timeframes and volatility after Part 6; execution after Part 7; the mistake clinic after Part 8; tax and records after Part 9.</li>
        </ul>
        {ix.data && (
          <p className="mt-3 text-xs text-brand-mute leading-relaxed">
            Real charts and statistics come from {ix.data.source.stocks} large NSE stocks, {ix.data.source.first} to{" "}
            {ix.data.source.last} ({ix.data.source.stock_days.toLocaleString("en-IN")} stock-days of 5-minute candles,
            Yahoo Finance). That is one stretch of one market — evidence to learn from, not proof of anything. This
            course is education, not investment advice.
          </p>
        )}
      </Card>

      <Backup />
    </div>
  );
}

function Fact({ label, value, to }: { label: string; value: string; to?: string }) {
  const body = (
    <div className="rounded-xl bg-brand-soft ring-1 ring-brand-border px-3 py-2 h-full">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-brand-mute">{label}</div>
      <div className="mt-0.5 font-semibold tabular-nums">{value}</div>
    </div>
  );
  return to ? <Link to={to} className="block hover:opacity-80">{body}</Link> : body;
}

function Backup() {
  const state = useLearn();
  const sync = useLearnSync();
  const [msg, setMsg] = useState("");
  const download = () => {
    const blob = new Blob([JSON.stringify(state, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `plutus-learn-progress-${todayIso()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    try {
      replaceLearn(normaliseState(JSON.parse(await file.text())));
      setMsg("Progress restored from the file.");
    } catch {
      setMsg("That file is not a Learn progress backup.");
    }
  };
  return (
    <Card>
      <h2 className="font-display font-semibold text-lg">Your progress and backup</h2>
      <p className="mt-1 text-sm text-brand-mute leading-relaxed">
        Progress, answers and the paper journal are saved in this browser. {sync.message}
      </p>
      <div className="mt-3 flex flex-wrap gap-2 items-center">
        <button type="button" className={btnGhost} onClick={download}>Download a backup</button>
        <label className={`${btnGhost} cursor-pointer`}>
          Restore from a backup
          <input type="file" accept="application/json" className="hidden"
                 onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
        {msg && <span className="text-xs text-brand-mute">{msg}</span>}
      </div>
    </Card>
  );
}

// ---- Lesson --------------------------------------------------------------------------

function LessonView() {
  const { id = "" } = useParams();
  const state = useLearn();
  const navigate = useNavigate();
  const lesson: Lesson | undefined = LESSONS[lessonIndex(id)];
  useEffect(() => { window.scrollTo(0, 0); }, [id]);
  if (!lesson) return <Navigate to="/learn" replace />;
  const part = partOfLesson(id);
  const idx = lessonIndex(id);
  const prev = LESSONS[idx - 1];
  const next = LESSONS[idx + 1];
  const lastInPart = part.lessons[part.lessons.length - 1]?.id === lesson.id;
  const answered = lesson.quiz.filter((q) => state.quiz[q.id]).length;
  const right = lesson.quiz.filter((q) => state.quiz[q.id]?.ok).length;
  const allAnswered = answered === lesson.quiz.length;
  const done = !!state.lessons[lesson.id];
  const complete = () => {
    updateLearn((s) => ({ ...s, lessons: { ...s.lessons, [lesson.id]: s.lessons[lesson.id] ?? nowIso() } }));
    navigate(lastInPart || !next ? `/learn/check/${part.id}` : `/learn/l/${next.id}`);
  };
  return (
    <article>
      <div className="text-[11px] font-bold uppercase tracking-widest text-brand-mute">
        {partName(part)} · {part.title} · Lesson {lesson.id} · about {lesson.minutes} min
      </div>
      <h1 className="font-display text-3xl font-bold tracking-tight mt-1">{lesson.title}</h1>
      <p className="mt-2 text-brand-mute leading-relaxed">{lesson.summary}</p>

      <Blocks blocks={lesson.blocks} />

      <h3 className="font-display font-semibold text-xl mt-10 mb-1">Check yourself</h3>
      <p className="text-sm text-brand-mute">
        Answer all {lesson.quiz.length} to finish the lesson. Marked instantly; misses come back in your review queue.
      </p>
      {lesson.quiz.map((q, i) => <QuizCard key={q.id} q={q} number={i + 1} />)}

      {lesson.homework && (
        <Note kind="tip" title="On a real chart, when you have ten minutes">
          <ul className="ml-5 list-disc space-y-1">
            {lesson.homework.map((x, i) => <li key={i}><Md text={x} /></li>)}
          </ul>
        </Note>
      )}

      <div className="mt-8 rounded-2xl bg-brand-soft ring-1 ring-brand-border p-4 flex flex-wrap items-center gap-3 justify-between">
        <div className="text-sm">
          {allAnswered
            ? <span>Quiz: <span className="font-semibold">{right} of {lesson.quiz.length}</span> right{done ? " · lesson complete" : ""}.</span>
            : <span className="text-brand-mute">Answer the remaining {lesson.quiz.length - answered} question{lesson.quiz.length - answered === 1 ? "" : "s"} to finish.</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          {prev && <Link to={`/learn/l/${prev.id}`} className={btnGhost}>← {prev.id}</Link>}
          <button type="button" className={btnPrimary} disabled={!allAnswered} onClick={complete}>
            {lastInPart ? "Finish and go to the checkpoint" : `Finish and continue to ${next?.id ?? ""}`}
          </button>
        </div>
      </div>
    </article>
  );
}

// ---- Checkpoint ----------------------------------------------------------------------

function CheckpointView() {
  const { part: partParam = "" } = useParams();
  const part = PARTS.find((p) => String(p.id) === partParam);
  const state = useLearn();
  const attempts = part ? state.checkpoints[String(part.id)] ?? [] : [];
  const [round, setRound] = useState(attempts.length);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<CheckpointAttempt | null>(null);
  useEffect(() => { window.scrollTo(0, 0); }, [partParam, result]);

  const questions = useMemo(() => {
    if (!part) return [];
    const fromLessons = part.lessons.flatMap((l, k) => seeded(l.quiz, round * 31 + k).slice(0, 2));
    return seeded([...part.checkpoint.questions, ...fromLessons], round + part.id * 7);
  }, [part, round]);

  if (!part) return <Navigate to="/learn" replace />;
  const lessonsDone = part.lessons.every((l) => state.lessons[l.id]);
  const answered = questions.filter((q) => answers[q.id] !== undefined).length;

  const submit = () => {
    const now = nowIso();
    const attempt = gradeCheckpoint(questions, answers, now);
    updateLearn((s) => {
      const quiz = { ...s.quiz };
      for (const q of questions) quiz[q.id] = recordAnswer(quiz[q.id], answers[q.id] === q.answer, now);
      const key = String(part.id);
      return { ...s, quiz, checkpoints: { ...s.checkpoints, [key]: [...(s.checkpoints[key] ?? []), attempt] } };
    });
    setResult(attempt);
  };
  const retry = () => { setAnswers({}); setResult(null); setRound((r) => r + 1); };

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-widest text-brand-mute">{partName(part)} · checkpoint</div>
      <h1 className="font-display text-3xl font-bold tracking-tight mt-1">{part.title}</h1>
      <p className="mt-2 text-brand-mute leading-relaxed">{part.checkpoint.intro}</p>

      {!lessonsDone && !result && (
        <Note kind="tip" title="Lessons still open in this part">
          You can take the checkpoint now, but it draws on every lesson in Part {part.id}. Unfinished:{" "}
          {part.lessons.filter((l) => !state.lessons[l.id]).map((l) => l.id).join(", ")}.
        </Note>
      )}

      {result ? (
        <CheckpointResult part={part} attempt={result} questions={questions} answers={answers} onRetry={retry} />
      ) : (
        <>
          <p className="mt-4 text-sm text-brand-mute">
            {questions.length} questions. Pass mark {PASS_PCT}%, and no must-know question missed. No feedback until you submit.
          </p>
          {questions.map((q, i) => (
            <CheckQuestion key={q.id} q={q} n={i + 1} picked={answers[q.id]}
                           onPick={(k) => setAnswers((a) => ({ ...a, [q.id]: k }))} />
          ))}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button type="button" className={btnPrimary} disabled={answered < questions.length} onClick={submit}>
              Submit checkpoint
            </button>
            <span className="text-sm text-brand-mute">{answered} of {questions.length} answered</span>
          </div>
        </>
      )}

      {attempts.length > 0 && !result && (
        <p className="mt-6 text-xs text-brand-mute">
          Earlier attempts: {attempts.map((a) => `${a.pct}%${a.passed ? " (passed)" : ""}`).join(" · ")}
        </p>
      )}
    </div>
  );
}

function CheckQuestion({ q, n, picked, onPick }: {
  q: Question; n: number; picked: number | undefined; onPick: (i: number) => void;
}) {
  return (
    <div className="my-4 rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-card p-4">
      <div className="text-[10px] font-bold uppercase tracking-widest text-brand-mute">
        Question {n}{q.critical ? " · must-know" : ""}
      </div>
      <div className="mt-1 font-medium text-sm leading-relaxed"><Md text={q.q} /></div>
      {q.fig && <FigChart spec={q.fig} />}
      <div className="mt-3 grid gap-2">
        {q.options.map((opt, i) => (
          <button key={i} type="button" onClick={() => onPick(i)}
                  className={`text-left px-3 py-2 rounded-xl ring-1 text-sm transition-colors ${picked === i
                    ? "bg-indigo-50 ring-indigo-500 text-indigo-950"
                    : "bg-brand-soft ring-brand-border hover:ring-teal-600 hover:bg-white"}`}>
            <span className="font-semibold mr-2">{String.fromCharCode(65 + i)}.</span><Md text={opt} />
          </button>
        ))}
      </div>
    </div>
  );
}

function CheckpointResult({ part, attempt, questions, answers, onRetry }: {
  part: Part; attempt: CheckpointAttempt; questions: Question[]; answers: Record<string, number>; onRetry: () => void;
}) {
  const verdict = attemptVerdict(attempt);
  const revisit = lessonsToRevisit(attempt.missed, Object.fromEntries(questions.map((q) => [q.id, q.lesson])));
  const [copied, setCopied] = useState(false);
  const nextPart = PARTS[PARTS.indexOf(part) + 1];
  const missed = questions.filter((q) => attempt.missed.includes(q.id));
  const headline = {
    pass: "Passed — move on.",
    critical: "Score is high enough, but a must-know question was missed.",
    revisit: "Close. Revisit the weak lessons, then retry with new questions.",
    redo: "Not yet. Work through this part again before retrying.",
  }[verdict];
  const summary = [
    `Learn checkpoint — ${partName(part)}: ${part.title}`,
    `Score ${attempt.score}/${attempt.total} (${attempt.pct}%) — ${headline}`,
    ...missed.map((q) => `Missed [${q.id}]${q.critical ? " (must-know)" : ""}: ${q.q}\n  I chose: ${q.options[answers[q.id] ?? -1] ?? "—"}\n  Correct: ${q.options[q.answer]}`),
    ...(part.checkpoint.chartTask ? ["", "Chart task attached as a screenshot."] : []),
  ].join("\n");
  const copy = async () => {
    try { await navigator.clipboard.writeText(summary); setCopied(true); } catch { setCopied(false); }
  };
  return (
    <div className="mt-5 space-y-4">
      <Card className={verdict === "pass" ? "ring-teal-300 bg-teal-50" : "ring-amber-300 bg-amber-50"}>
        <div className="text-[10px] font-bold uppercase tracking-widest opacity-70">Result</div>
        <div className="font-display text-2xl font-bold">{attempt.score} of {attempt.total} · {attempt.pct}%</div>
        <div className="mt-1 text-sm font-medium">{headline}</div>
        {revisit.length > 0 && (
          <div className="mt-3 text-sm">
            Revisit:{" "}
            {revisit.map((id, i) => (
              <span key={id}>{i > 0 && ", "}
                <Link to={`/learn/l/${id}`} className="font-semibold text-brand-accent underline underline-offset-2">Lesson {id}</Link>
              </span>
            ))}
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {verdict === "pass" && nextPart && (
            <Link to={`/learn/l/${nextPart.lessons[0]?.id}`} className={btnPrimary}>Start {partName(nextPart)}</Link>
          )}
          {verdict === "pass" && !nextPart && <Link to="/learn/replay" className={btnPrimary}>Go to the replay trainer</Link>}
          <button type="button" className={verdict === "pass" ? btnGhost : btnPrimary} onClick={onRetry}>
            {verdict === "pass" ? "Take it again with new questions" : "Retry with new questions"}
          </button>
          <button type="button" className={btnGhost} onClick={() => void copy()}>
            {copied ? "Copied — paste it in chat" : "Copy results for a review in chat"}
          </button>
        </div>
      </Card>

      {part.checkpoint.chartTask && (
        <Card>
          <h3 className="font-display font-semibold text-lg">Chart task — for review in chat</h3>
          <p className="text-sm text-brand-mute mt-1">
            Do this on TradingView or your broker's chart, on any past session, when you have time. Take the screenshot
            before you look at what happened next, then send it in chat with the copied results.
          </p>
          <ol className="mt-2 ml-5 list-decimal text-sm leading-relaxed space-y-1">
            {part.checkpoint.chartTask.map((x, i) => <li key={i}><Md text={x} /></li>)}
          </ol>
        </Card>
      )}

      {missed.length > 0 && (
        <div>
          <h3 className="font-display font-semibold text-lg">What you missed</h3>
          {missed.map((q) => (
            <div key={q.id} className="my-3 rounded-2xl bg-brand-panel ring-1 ring-brand-border p-4 text-sm leading-relaxed">
              <div className="font-medium"><Md text={q.q} /></div>
              <div className="mt-2 text-rose-800">Your answer: <Md text={q.options[answers[q.id] ?? -1] ?? "—"} /></div>
              <div className="text-teal-800">Correct: <Md text={q.options[q.answer] ?? ""} /></div>
              <div className="mt-2 text-brand-text/90"><Md text={q.why} /></div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Review queue --------------------------------------------------------------------

function ReviewView() {
  const state = useLearn();
  // Freeze the queue for this visit so answered cards do not vanish mid-read.
  const [ids] = useState(() => dueReviewIds(state, todayIso()));
  const due = ids.flatMap((id) => (QUESTIONS[id] ? [QUESTIONS[id]] : []));
  const upcoming = Object.values(state.quiz).filter((r) => r.due !== "" && r.due > todayIso()).length;
  return (
    <div>
      <h1 className="font-display text-3xl font-bold tracking-tight">Review queue</h1>
      <p className="mt-2 text-brand-mute leading-relaxed">
        Questions you missed come back after 1 day, then 3, then 7. Answer one correctly at all three and it retires.
      </p>
      {due.length === 0 ? (
        <Card className="mt-5">
          <div className="font-semibold">Nothing due today.</div>
          <p className="text-sm text-brand-mute mt-1">
            {upcoming ? `${upcoming} question${upcoming === 1 ? " is" : "s are"} scheduled for later days.` : "Miss a question in a lesson or checkpoint and it will show up here tomorrow."}
          </p>
          <Link to="/learn" className={`${btnGhost} mt-3`}>Back to the overview</Link>
        </Card>
      ) : (
        due.map((q, i) => <QuizCard key={q.id} q={q} number={i + 1} />)
      )}
    </div>
  );
}

// ---- Tools ---------------------------------------------------------------------------

function ToolsView() {
  return (
    <div>
      <h1 className="font-display text-3xl font-bold tracking-tight">Calculators</h1>
      <p className="mt-2 text-brand-mute leading-relaxed">
        The arithmetic behind every trade plan: where the levels are, how many shares to take, what the trade costs,
        how much of the day's usual range is left, and what the method earns over many trades.
      </p>
      <CprCalc />
      <SizeCalc />
      <CostCalc />
      <RoomCalc />
      <ExpectancyCalc />
    </div>
  );
}

// ---- Reference sheets ------------------------------------------------------------------

function ReferenceView() {
  const [tab, setTab] = useState<string>(SHEETS[0]!.id);
  const [q, setQ] = useState("");
  const sheet = SHEETS.find((s) => s.id === tab);
  const needle = q.trim().toLowerCase();
  const terms = needle
    ? GLOSSARY.filter(([t, d]) => t.toLowerCase().includes(needle) || d.toLowerCase().includes(needle))
    : GLOSSARY;
  const chip = (id: string, label: string) => (
    <button key={id} type="button" onClick={() => setTab(id)}
            className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-colors ${
              tab === id ? "bg-teal-700 text-white" : "bg-brand-panel ring-1 ring-brand-border hover:bg-brand-soft"}`}>
      {label}
    </button>
  );
  return (
    <div>
      {/* Printing a sheet: drop the app chrome and the course outline. */}
      <style>{"@media print { header, aside, nav { display: none !important; } }"}</style>
      <h1 className="font-display text-3xl font-bold tracking-tight print:hidden">Reference sheets</h1>
      <p className="mt-2 text-brand-mute leading-relaxed print:hidden">
        The course on a few pages, for keeping open while you practise. Each sheet restates its lessons; nothing here is new.
      </p>
      <div className="mt-4 flex flex-wrap gap-2 print:hidden">
        {SHEETS.map((s) => chip(s.id, s.title))}
        {chip("glossary", "Glossary")}
      </div>
      {sheet && (
        <section className="mt-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-2xl font-semibold">{sheet.title}</h2>
              <p className="text-sm text-brand-mute mt-1">{sheet.blurb}</p>
            </div>
            <button type="button" onClick={() => window.print()} className={`${btnGhost} print:hidden`}>Print this sheet</button>
          </div>
          <Blocks blocks={sheet.blocks} />
        </section>
      )}
      {tab === "glossary" && (
        <section className="mt-5">
          <h2 className="font-display text-2xl font-semibold">Glossary</h2>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a term, e.g. VWAP"
                 aria-label="Search the glossary"
                 className="mt-3 w-full rounded-lg bg-brand-panel ring-1 ring-brand-border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-teal-600" />
          <div className="mt-2 text-xs text-brand-mute">{terms.length} of {GLOSSARY.length} terms</div>
          <dl className="mt-3 divide-y divide-brand-border rounded-2xl bg-brand-panel ring-1 ring-brand-border">
            {terms.map(([t, d, lesson]) => (
              <div key={t} className="px-4 py-2.5 sm:grid sm:grid-cols-[13rem_minmax(0,1fr)_auto] sm:gap-4 text-sm">
                <dt className="font-semibold">{t}</dt>
                <dd className="text-brand-text/90 leading-relaxed">{d}</dd>
                <dd className="text-xs text-brand-mute whitespace-nowrap mt-1 sm:mt-0.5">
                  {lesson === "—" ? "" : <Link to={`/learn/l/${lesson}`} className="underline underline-offset-2">Lesson {lesson}</Link>}
                </dd>
              </div>
            ))}
            {terms.length === 0 && <div className="px-4 py-6 text-sm text-brand-mute">No term matches that search.</div>}
          </dl>
        </section>
      )}
    </div>
  );
}

// ---- Shell ---------------------------------------------------------------------------

export default function LearnPage() {
  const [open, setOpen] = useState(false);
  useLearnSync();   // keep the server mirror running on every Learn page, not only the overview
  return (
    <div className="lg:grid lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-8">
      <div className="lg:hidden mb-4 print:hidden">
        <button type="button" onClick={() => setOpen((o) => !o)} className={`${btnGhost} w-full justify-between`}>
          <span>Course outline</span><span className="text-brand-mute">{open ? "Close" : "Open"}</span>
        </button>
        {open && (
          <div className="mt-2 rounded-2xl bg-brand-panel ring-1 ring-brand-border shadow-pop p-3 max-h-[70vh] overflow-y-auto">
            <Outline onNavigate={() => setOpen(false)} />
          </div>
        )}
      </div>
      <aside className="hidden lg:block">
        <div className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto pr-1 pb-6">
          <Outline />
        </div>
      </aside>
      <div className="min-w-0 max-w-3xl">
        <Routes>
          <Route index element={<Dashboard />} />
          <Route path="l/:id" element={<LessonView />} />
          <Route path="check/:part" element={<CheckpointView />} />
          <Route path="review" element={<ReviewView />} />
          <Route path="practice" element={<ScenarioTrainer />} />
          <Route path="replay" element={<ReplayTrainer />} />
          <Route path="journal" element={<PaperJournal />} />
          <Route path="tools" element={<ToolsView />} />
          <Route path="reference" element={<ReferenceView />} />
          <Route path="*" element={<Navigate to="/learn" replace />} />
        </Routes>
      </div>
    </div>
  );
}
