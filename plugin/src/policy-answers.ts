import { withTimeout } from './time.ts';

// How long a reading waits for the policy service's answer to a question.
const POLICY_ANSWER_TIMEOUT_MS = 20_000;

// The policy service's answers, by question, kept once given. A question is
// asked once, however many readings need its answer meanwhile, and asked
// again when the policy service could not answer it, or not in time.
export class PolicyAnswers<Answer> {
  #ask: (question: string) => Promise<Answer>;
  #given = new Map<string, Answer>();
  #asked = new Map<string, Promise<Answer>>();

  constructor(ask: (question: string) => Promise<Answer>) {
    this.#ask = ask;
  }

  // The answer given so far, undefined until the policy service gives it.
  given(question: string): Answer | undefined {
    return this.#given.get(question);
  }

  async of(question: string): Promise<Answer> {
    const given = this.#given.get(question);
    return given === undefined ? (this.#asked.get(question) ?? this.#askOnce(question)) : given;
  }

  async #askOnce(question: string): Promise<Answer> {
    const asked = withTimeout(this.#ask(question), POLICY_ANSWER_TIMEOUT_MS, 'The policy service did not answer in time');
    this.#asked.set(question, asked);
    try {
      const answer = await asked;
      this.#given.set(question, answer);
      return answer;
    } finally {
      this.#asked.delete(question);
    }
  }
}

// Whether a label's attribute values are the envelope attributes, in any
// order. A label that designates no valid label has no attribute values, and
// gives none.
export function givesEnvelopeAttributes(labelAttributes: string[] | null, envelopeAttributes: string[]): boolean {
  if (labelAttributes === null) {
    return false;
  }
  const given = new Set(labelAttributes);
  const expected = new Set(envelopeAttributes);
  return given.size === expected.size && [...given].every((attribute) => expected.has(attribute));
}
