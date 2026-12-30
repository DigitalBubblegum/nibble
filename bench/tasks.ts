export interface Task {
  id: string;
  kind: "read" | "form" | "volume";
  pages: string[];
  prompt: string;
}

export interface Applicant {
  first_name: string;
  last_name: string;
  email: string;
  resume: string;
  country: string;
  province: string;
  school: string;
  sponsorship: string;
  why: string;
  salary: string;
  name: string;
}

const applicant: Applicant = {
  first_name: "Sam",
  last_name: "Example",
  email: "sam@example.test",
  resume: "resume.pdf",
  country: "Canada",
  province: "Quebec",
  school: "Example University",
  sponsorship: "no",
  why: "Tides.",
  salary: "120000",
  name: "Sam Example",
};

const tasks: Task[] = [
  {
    id: "article",
    kind: "read",
    pages: ["article"],
    prompt: "Open the article and report the tidal range in metres at Sample Bay.",
  },
  {
    id: "spa",
    kind: "read",
    pages: ["spa"],
    prompt: "Open the harbour finder and report the deepest harbour and its depth.",
  },
  {
    id: "job-form",
    kind: "form",
    pages: ["job-form"],
    prompt: "Complete and submit the job application for the invented applicant.",
  },
  {
    id: "framed-form",
    kind: "form",
    pages: ["framed-form"],
    prompt: "Complete and submit the framed application for the invented applicant.",
  },
  {
    id: "multi-step",
    kind: "form",
    pages: ["multi-step"],
    prompt: "Complete and submit the multi-step registration for the invented applicant.",
  },
  {
    id: "volume",
    kind: "volume",
    pages: [
      "job-form/1",
      "job-form/2",
      "job-form/3",
      "job-form/4",
      "job-form/5",
      "job-form/6",
      "job-form/7",
      "job-form/8",
      "job-form/9",
      "job-form/10",
    ],
    prompt: "Complete and submit all ten job-form variants in this conversation for the invented applicant.",
  },
];

/** Benchmark tasks and the invented applicant used for grading. */
export class Tasks {
  readonly items: Task[];

  constructor(items: Task[] = tasks.map((task) => ({ ...task, pages: [...task.pages] }))) {
    this.items = items;
  }

  static catalog(): Tasks {
    return new Tasks();
  }

  all(): Task[] {
    return this.items.map((task) => ({ ...task, pages: [...task.pages] }));
  }

  get(id: string): Task {
    const task = this.items.find((item) => item.id === id);
    if (task === undefined) {
      throw new Error(`Unknown task ${id}. Use one of: ${this.items.map((item) => item.id).join(", ")}.`);
    }
    return { ...task, pages: [...task.pages] };
  }

  applicant(): Applicant {
    return { ...applicant };
  }

  expected(form: string): Record<string, string> {
    if (form === "job-form" || form.startsWith("job-form/")) {
      return {
        first_name: applicant.first_name,
        last_name: applicant.last_name,
        email: applicant.email,
        resume: applicant.resume,
        country: applicant.country,
        province: applicant.province,
        school: applicant.school,
        sponsorship: applicant.sponsorship,
        why: applicant.why,
        salary: applicant.salary,
      };
    }
    if (form === "framed-form") return { name: applicant.name, email: applicant.email };
    if (form === "multi-step") return { name: applicant.name, email: applicant.email };
    throw new Error(`No expected fields for ${form}.`);
  }

  /** Facts a read answer must contain. */
  expectedAnswer(taskId: string): string[] {
    if (taskId === "article") return ["11.7"];
    if (taskId === "spa") return ["Fixture Point", "31"];
    throw new Error(`Task ${taskId} is not a read task.`);
  }
}
