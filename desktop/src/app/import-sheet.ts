// The questions a bao://import link asks before it saves a workflow, and the saved copy's marks.

export interface ImportQuestion {
  name: string;
  type: string;
  label: string;
  required: boolean;
  choices?: string[];
  prompt: string;
  hint: string;
  example?: string;
}

interface InputRow {
  name: string;
  type: string;
  label?: string;
  required?: boolean;
  default?: string;
  supply?: "saved" | "must";
  choices?: string[];
  askOnImport?: boolean;
  example?: string;
  ownerSaved?: true;
}

export function importQuestions(document: unknown): ImportQuestion[] {
  const inputs = (document as { inputs?: InputRow[] }).inputs ?? [];
  return inputs.filter((input) => input.askOnImport === true).map((input) => {
    const onDevice = input.type === "secret" || input.type === "file";
    const example = onDevice ? undefined : input.example || input.default;
    return {
      name: input.name,
      type: input.type,
      label: input.label || input.name,
      required: !onDevice && input.required !== false,
      choices: input.choices,
      prompt: input.label || input.name,
      hint: example ? `For example, ${example}.` : "The sharer asked for this.",
      example,
    };
  });
}

export function missingAnswers(questions: ImportQuestion[], answers: Record<string, unknown>): string[] {
  return questions
    .filter((question) => question.required && !String(answers[question.name] ?? "").trim())
    .map((question) => question.name);
}

export function applyImportAnswers(document: unknown, answers: Record<string, unknown>): unknown {
  const questions = importQuestions(document);
  const missing = missingAnswers(questions, answers);
  if (missing.length) throw new Error(`answer ${missing.join(", ")}`);
  const doc = structuredClone(document) as { inputs?: InputRow[] };
  for (const input of doc.inputs ?? []) {
    if (input.type === "file") {
      delete input.default;
      input.supply = "must";
      continue;
    }
    const answer = answers[input.name];
    if (typeof answer === "string" && answer.trim()) {
      input.default = input.type === "secret" ? answer : answer.trim();
      input.supply = "saved";
    }
  }
  return doc;
}

/** Mark a saved copy as someone else's, and mark answers the owner typed as his. */
export function markImported(document: unknown, answers: Record<string, unknown> = {}): unknown {
  const doc = structuredClone(document) as { imported?: true; inputs?: InputRow[] };
  doc.imported = true;
  for (const input of doc.inputs ?? []) {
    delete input.ownerSaved;
    const answer = answers[input.name];
    if (typeof answer === "string" && answer.trim() && input.default && input.type !== "file") input.ownerSaved = true;
  }
  return doc;
}
