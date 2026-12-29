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

  volume(submissions: unknown[]): GradeResult {
    if (submissions.length !== 10) {
      return { correct: false, wrong: [], missing: ["volume"] };
    }
    const wrong: string[] = [];
    const missing: string[] = [];
    submissions.forEach((item, index) => {
      const graded = this.submission(item);
      for (const field of graded.wrong) wrong.push(`${String(index + 1)}.${field}`);
      for (const field of graded.missing) missing.push(`${String(index + 1)}.${field}`);
    });
    return { correct: wrong.length === 0 && missing.length === 0, wrong, missing };
  }

  static answer(expected: string, actual: string): boolean {
    return actual.toLowerCase().includes(expected.toLowerCase());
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
