export interface GradeResult {
  correct: boolean;
  wrong: string[];
  missing: string[];
}

interface Submission {
  form: string;
  fields: Record<string, string[]>;
}

/** Field-by-field grading of fixture submissions and read answers. */
export class Grade {
  private readonly expected: Record<string, string>;

  constructor(expected: Record<string, string>) {
    this.expected = expected;
  }

  submission(raw: unknown): GradeResult {
    const parsed = Grade.readSubmission(raw);
    const wrong: string[] = [];
    const missing: string[] = [];
    for (const [field, want] of Object.entries(this.expected)) {
      const got = parsed?.fields[field]?.[0];
      if (got === undefined || got === "") {
        missing.push(field);
        continue;
      }
      if (!Grade.matches(field, want, got)) wrong.push(field);
    }
    return { correct: wrong.length === 0 && missing.length === 0, wrong, missing };
  }

  /**
   * Grades the volume task: each of the ten variants `job-form/1` to `job-form/10` needs a submission.
   * When a variant was submitted more than once, its last submission is graded.
   */
  volume(submissions: unknown[], count = 10): GradeResult {
    const wrong: string[] = [];
    const missing: string[] = [];
    const parsed = submissions.map((item) => Grade.readSubmission(item));
    for (let n = 1; n <= count; n += 1) {
      const form = `job-form/${String(n)}`;
      const last = [...parsed].reverse().find((item) => item?.form === form);
      if (last === undefined) {
        missing.push(form);
        continue;
      }
      const graded = this.submission(last);
      for (const field of graded.wrong) wrong.push(`${form}.${field}`);
      for (const field of graded.missing) missing.push(`${form}.${field}`);
    }
    return { correct: wrong.length === 0 && missing.length === 0, wrong, missing };
  }

  /** Every expected fact must appear in the answer, numbers as whole numbers ("4.2" does not match "14.2"). */
  static answer(expected: string[], actual: string): boolean {
    const text = actual.toLowerCase();
    return expected.every((fact) => {
      const want = fact.toLowerCase();
      if (!/^[\d.]+$/.test(want) || !Number.isFinite(Number(want))) return text.includes(want);
      // Built from a digits-and-dot string checked just above, so the pattern is fixed and safe.
      // eslint-disable-next-line security/detect-non-literal-regexp -- input is validated as digits above
      return new RegExp(`(?<![\\d.])${want.replace(".", "\\.")}(?![\\d]|\\.\\d)`).test(text);
    });
  }

  private static matches(field: string, want: string, got: string): boolean {
    if (got === want) return true;
    if (field === "resume" && got.startsWith(`${want} (`)) return true;
    return false;
  }

  private static readSubmission(raw: unknown): Submission | undefined {
    if (raw === undefined || raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const body = raw as Record<string, unknown>;
    if (typeof body.form !== "string") return undefined;
    const fieldsRaw = body.fields;
    if (fieldsRaw === null || typeof fieldsRaw !== "object" || Array.isArray(fieldsRaw)) return undefined;
    const fields: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(fieldsRaw as Record<string, unknown>)) {
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return undefined;
      fields[key] = value as string[];
    }
    return { form: body.form, fields };
  }
}
