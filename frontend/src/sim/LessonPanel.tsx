/** Guided lessons: the list, and the card that stays at the top of the panel while you work on one. */
import { useState } from "react";
import { Modal } from "./DevExtras";
import { LESSONS, type Attempt, type Lesson } from "./lessons";

export function LessonsButton({ done, onOpen }: { done: string[]; onOpen: () => void }) {
  return (
    <button type="button" className="glossbtn lessonsbtn" onClick={onOpen}>
      Lessons <span title="Lessons completed">{done.length}/{LESSONS.length}</span>
    </button>
  );
}

export function LessonMenu({ done, onStart, onClose }: { done: string[]; onStart: (l: Lesson) => void; onClose: () => void }) {
  const next = LESSONS.find((l) => !done.includes(l.id));
  return (
    <Modal title="Guided lessons" onClose={onClose}>
      <p className="dev__note">
        Each lesson sets up a real problem. You solve it with the Developer controls, then answer one question about why it worked.
        New to RAG? Walk through the 11 steps once first.
      </p>
      <ol className="lab">
        {LESSONS.map((l, i) => (
          <li key={l.id}>
            <button type="button" className={`lab__item lesson__item${done.includes(l.id) ? " is-done" : ""}`} onClick={() => onStart(l)}>
              <b>
                {done.includes(l.id) ? "✓" : `${i + 1}.`} {l.title}
                {l === next && <em>{done.length ? "Next" : "Start here"}</em>}
              </b>
              <span>{l.learn}</span>
            </button>
          </li>
        ))}
      </ol>
    </Modal>
  );
}

export interface ActiveLesson {
  lesson: Lesson;
  phase: "loading" | "ready" | "error";
  attempts: Attempt[];
}

export function LessonCard(props: {
  active: ActiveLesson;
  busy: boolean;
  /** open the step and tab with the controls this lesson needs */
  onControl: () => void;
  onRun: (q: string) => void;
  onDone: () => void;
  onNext?: () => void;
  onRetry: () => void;
  onExit: () => void;
}) {
  const { active, busy, onControl, onRun, onDone, onNext, onRetry, onExit } = props;
  const { lesson: l, phase, attempts } = active;
  const [hint, setHint] = useState(false);
  const [pick, setPick] = useState<number>();
  const last = attempts[attempts.length - 1];
  const met = l.goals.map((g) => g.met(attempts));
  const solved = met.every(Boolean);
  const chosen = pick != null ? l.quiz.options[pick] : undefined;
  const finished = solved && !!chosen?.right;

  return (
    <section className="lesson" aria-label={`Lesson: ${l.title}`}>
      <header className="lesson__head">
        <span className="lesson__badge">Lesson {LESSONS.indexOf(l) + 1} of {LESSONS.length}</span>
        <b>{l.title}</b>
        <button type="button" className="lesson__link" onClick={onExit}>Exit lesson</button>
      </header>
      {phase === "loading" && <p role="status">Setting up: loading {l.doc} and asking “{l.question}”…</p>}
      {phase === "error" && (
        <p role="alert">
          The setup run failed. Check that all services are ready (top right), then{" "}
          <button type="button" className="lesson__link lesson__link--inline" onClick={onRetry}>try again</button>.
        </p>
      )}
      {phase === "ready" && (
        <>
          {!solved && <p>{l.problem}</p>}
          <ul className="lesson__goals">
            {l.goals.map((g, i) => (
              <li key={g.text} className={met[i] ? "is-met" : ""}>
                <i aria-hidden="true">{met[i] ? "✓" : i + 1}</i>
                <span>{g.text}<span className="sr-only">{met[i] ? " (done)" : " (not done yet)"}</span></span>
              </li>
            ))}
          </ul>
          {last && !finished && <p className="lesson__status" role="status"><b>Latest run:</b> {busy ? "running…" : l.status(last)}</p>}
          {!solved && (
            <>
              <div className="lesson__actions">
                <button type="button" className={`btn${l.runs.length ? "" : " btn--primary"}`} onClick={onControl}>{l.control.label}</button>
                {l.runs.map((q) => (
                  <button key={q} type="button" className="btn btn--primary" disabled={busy} title={`Asks “${q}” with your current settings`} onClick={() => onRun(q)}>
                    {l.runs.length > 1 ? `Run “${q}”` : "Run with my settings"}
                  </button>
                ))}
                <button type="button" className="lesson__link" aria-expanded={hint} onClick={() => setHint(!hint)}>{hint ? "Hide hint" : "Hint"}</button>
              </div>
              {hint && <p className="lesson__hint">{l.hint}</p>}
            </>
          )}
          {solved && (
            <div className="lesson__quiz" role="group" aria-label="Check your understanding">
              <b>{l.quiz.q}</b>
              {l.quiz.options.map((o, i) => (
                <button
                  key={o.text}
                  type="button"
                  className={pick === i ? (o.right ? "is-right" : "is-wrong") : ""}
                  aria-pressed={pick === i}
                  disabled={finished}
                  onClick={() => {
                    setPick(i);
                    if (o.right) onDone();
                  }}
                >
                  {o.text}
                </button>
              ))}
              {chosen && <p role="status"><b>{chosen.right ? "Right." : "Not quite."}</b> {chosen.why}{!chosen.right && " Try another answer."}</p>}
            </div>
          )}
          {finished && (
            <>
              <p><b>Remember:</b> {l.takeaway}</p>
              <div className="lesson__actions">
                {onNext && <button type="button" className="btn btn--primary" onClick={onNext}>Next lesson →</button>}
                <button type="button" className={`btn${onNext ? "" : " btn--primary"}`} onClick={onExit}>Finish</button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
