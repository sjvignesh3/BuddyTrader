// Integrity checks on the course content: ids, answers, and that the right
// answer is not parked in one slot.
import { describe, expect, it } from "vitest";
import { LESSONS, PARTS, QUESTIONS } from "./index";
// The generated data the lessons point into, read as text so the test needs no fetch.
import indexSource from "../../../public/learn/index.json?raw";

interface DataIndex {
  examples: Record<string, { marks?: unknown[]; zones?: Record<string, [number, number]>; ways?: Record<string, number> }>;
  multi: Record<string, unknown> | { id: string }[];
  daily?: string[];
  tables: Record<string, unknown>;
}
const INDEX = JSON.parse(indexSource) as DataIndex;

describe("course content", () => {
  const all = Object.values(QUESTIONS);

  it("has unique lesson ids and question ids", () => {
    expect(new Set(LESSONS.map((l) => l.id)).size).toBe(LESSONS.length);
    const ids: string[] = [];
    for (const p of PARTS) {
      ids.push(...p.checkpoint.questions.map((q) => q.id));
      for (const l of p.lessons) {
        ids.push(...l.quiz.map((q) => q.id));
        for (const b of l.blocks) if (b.t === "quiz") ids.push(b.q.id);
      }
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives every question a valid answer and distinct options", () => {
    for (const q of all) {
      expect(q.options.length, q.id).toBeGreaterThanOrEqual(3);
      expect(q.answer, q.id).toBeGreaterThanOrEqual(0);
      expect(q.answer, q.id).toBeLessThan(q.options.length);
      expect(new Set(q.options).size, q.id).toBe(q.options.length);
      expect(q.why.length, q.id).toBeGreaterThan(10);
    }
  });

  it("names lesson questions after their lesson, so a miss points back to it", () => {
    for (const l of LESSONS) {
      expect(l.quiz.length, l.id).toBeGreaterThanOrEqual(4);
      for (const q of l.quiz) expect(q.id.startsWith(`${l.id}-q`), q.id).toBe(true);
    }
  });

  it("does not let one answer slot dominate", () => {
    const counts = [0, 0, 0, 0, 0];
    for (const q of all) counts[q.answer] = (counts[q.answer] ?? 0) + 1;
    expect(Math.max(...counts) / all.length).toBeLessThan(0.45);
  });

  it("only points at example days, tables and click zones that exist in the built data", () => {
    for (const lesson of LESSONS) {
      for (const b of lesson.blocks) {
        if (b.t === "day") {
          expect(INDEX.examples[b.ex], `${lesson.id} day ${b.ex}`).toBeDefined();
          if (b.opts.ways) expect(INDEX.examples[b.ex]?.ways, `${lesson.id} ways ${b.ex}`).toBeDefined();
        }
        if (b.t === "daily") expect(INDEX.daily ?? [], `${lesson.id} daily ${b.ex}`).toContain(b.ex);
        // Study, pattern and backtest tables are assembled by the page from other keys of the index.
        if (b.t === "data" && !/^(study_|patterns$|backtest_)/.test(b.table)) {
          expect(INDEX.tables[b.table], `${lesson.id} table ${b.table}`).toBeDefined();
        }
        if (b.t !== "mark") continue;
        expect(b.opts.tasks.length, `${lesson.id} mark tasks`).toBeGreaterThan(0);
        if (!b.ex) {
          // A drawn figure carries its zones as price pairs.
          for (const task of b.opts.tasks) expect(Array.isArray(task.zone), `${lesson.id} drawn zone`).toBe(true);
          continue;
        }
        const ex = INDEX.examples[b.ex];
        expect(ex, `${lesson.id} mark ${b.ex}`).toBeDefined();
        if (b.opts.uptoMark !== undefined) {
          expect(ex?.marks?.[b.opts.uptoMark], `${lesson.id} ${b.ex} mark ${b.opts.uptoMark}`).toBeDefined();
        }
        for (const task of b.opts.tasks) {
          if (typeof task.zone === "string") {
            expect(ex?.zones?.[task.zone], `${lesson.id} ${b.ex} zone ${task.zone}`).toBeDefined();
          }
        }
      }
    }
  });

  it("keeps the added parts in their reading order", () => {
    expect(PARTS.map((p) => p.id)).toEqual([1, 11, 2, 3, 4, 5, 6, 12, 13, 18, 15, 7, 16, 8, 14, 9, 17, 10]);
  });

  it("gives each part a checkpoint with at least one must-know question", () => {
    for (const p of PARTS) {
      expect(p.checkpoint.questions.length, `part ${p.id}`).toBeGreaterThanOrEqual(6);
      const pool = [...p.checkpoint.questions, ...p.lessons.flatMap((l) => l.quiz)];
      expect(pool.some((q) => q.critical), `part ${p.id}`).toBe(true);
    }
  });
});
