// -----------------------------------------------------------------------------
// The course: the ten core parts plus three added ones (11 toolkit, 12 and 13 deep dives), in reading order,
// plus lookups the pages need.
// -----------------------------------------------------------------------------
import type { Lesson, Part, Question } from "../types";
import { part1 } from "./part1";
import { part2 } from "./part2";
import { part3 } from "./part3";
import { part4 } from "./part4";
import { part5 } from "./part5";
import { part6 } from "./part6";
import { part7 } from "./part7";
import { part8 } from "./part8";
import { part9 } from "./part9";
import { part10 } from "./part10";
import { part11 } from "./part11";
import { part12 } from "./part12";
import { part13 } from "./part13";

export const PARTS: Part[] = [part1, part11, part2, part3, part4, part5, part6, part12, part13, part7, part8, part9, part10];

export const LESSONS: Lesson[] = PARTS.flatMap((p) => p.lessons);

const LESSON_POS = new Map(LESSONS.map((l, i) => [l.id, i]));
export const lessonIndex = (id: string): number => LESSON_POS.get(id) ?? -1;

export function partOfLesson(id: string): Part {
  return PARTS.find((p) => p.lessons.some((l) => l.id === id)) ?? part1;
}

/** Every question in the course by id — lesson quizzes, inline checks and checkpoints. */
export const QUESTIONS: Record<string, Question> = {};
for (const part of PARTS) {
  for (const q of part.checkpoint.questions) QUESTIONS[q.id] = q;
  for (const lesson of part.lessons) {
    for (const q of lesson.quiz) QUESTIONS[q.id] = q;
    for (const b of lesson.blocks) if (b.t === "quiz") QUESTIONS[b.q.id] = b.q;
  }
}
