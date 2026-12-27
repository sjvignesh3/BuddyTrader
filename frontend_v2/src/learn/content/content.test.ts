// Integrity checks on the course content: ids, answers, and that the right
// answer is not parked in one slot.
import { describe, expect, it } from "vitest";
import { LESSONS, PARTS, QUESTIONS } from "./index";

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

  it("gives each part a checkpoint with at least one must-know question", () => {
    for (const p of PARTS) {
      expect(p.checkpoint.questions.length, `part ${p.id}`).toBeGreaterThanOrEqual(6);
      const pool = [...p.checkpoint.questions, ...p.lessons.flatMap((l) => l.quiz)];
      expect(pool.some((q) => q.critical), `part ${p.id}`).toBe(true);
    }
  });
});
