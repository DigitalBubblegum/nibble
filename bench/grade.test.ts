import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Grade } from "./grade.ts";
import { Tasks } from "./tasks.ts";

async function json(name: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(`./recorded/${name}`, import.meta.url), "utf8")) as unknown;
}

test("job-form is graded field by field against the invented applicant", async () => {
  const catalog = Tasks.catalog();
  const grade = new Grade(catalog.expected("job-form"));
  const ok = grade.submission(await json("job-form-ok.json"));
  assert.equal(ok.correct, true);
  assert.deepEqual(ok.wrong, []);

  const bad = grade.submission(await json("job-form-wrong.json"));
  assert.equal(bad.correct, false);
  assert.deepEqual(bad.wrong, ["email"]);
});

test("a missing submission is incorrect and lists every expected field", () => {
  const graded = new Grade(Tasks.catalog().expected("job-form")).submission(undefined);
  assert.equal(graded.correct, false);
  assert.ok(graded.missing.includes("email"));
  assert.ok(graded.missing.includes("first_name"));
});

test("read tasks grade the recorded answer, including a failed run", () => {
  const catalog = Tasks.catalog();
  assert.equal(Grade.answer(catalog.expectedAnswer("article"), "Sample Bay range is 11.7 metres."), true);
  assert.equal(Grade.answer(catalog.expectedAnswer("article"), "I could not find it."), false);
  assert.equal(
    Grade.answer(catalog.expectedAnswer("spa"), "The deepest harbour is Fixture Point, at 31 metres."),
    true,
  );
});

test("volume grading requires a matching submission for each of the ten variants", async () => {
  const one = (await json("job-form-ok.json")) as { fields: Record<string, string[]> };
  const variant = (n: number) => ({ form: `job-form/${String(n)}`, fields: one.fields });
  const ten = Array.from({ length: 10 }, (_, index) => variant(index + 1));
  const grade = new Grade(Tasks.catalog().expected("job-form"));
  assert.equal(grade.volume(ten).correct, true);
  assert.equal(grade.volume(ten.slice(0, 9)).correct, false);
  assert.deepEqual(grade.volume(ten.slice(0, 9)).missing, ["job-form/10"]);
  // Ten submissions of one variant do not count as ten variants.
  assert.equal(grade.volume(Array.from({ length: 10 }, () => variant(1))).correct, false);
  // A resubmission of one variant is fine: the last one is graded.
  const wrongFirst = { form: "job-form/3", fields: { ...one.fields, email: ["wrong@example.test"] } };
  assert.equal(grade.volume([wrongFirst, ...ten]).correct, true);
  assert.equal(grade.volume([...ten, wrongFirst]).correct, false);
});

test("read answers match whole numbers and every expected fact", () => {
  const catalog = Tasks.catalog();
  assert.equal(Grade.answer(["4.2"], "The range is 14.2 metres."), false);
  assert.equal(Grade.answer(["11.7"], "It is 11.75 metres."), false);
  assert.equal(Grade.answer(["11.7"], "It is 11.7."), true);
  assert.equal(Grade.answer(catalog.expectedAnswer("spa"), "The deepest is 31 metres."), false);
  assert.equal(Grade.answer(catalog.expectedAnswer("spa"), "Fixture Point, 31 m"), true);
});
