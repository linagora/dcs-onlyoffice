import { useEffect, useRef, useState } from 'preact/hooks';
import { sameJson } from './json.ts';
import { describeError, logProblem } from './log.ts';
import { messages } from './messages.ts';
import { fetchLabelDecisions, fetchLabelStep, type LabelQuestion, type LabelStep, type LabelView, type NamedChoices } from './policy.ts';
import { REFRESH_INTERVAL_MS, withTimeout } from './time.ts';

// A label chosen step by step (ADR 0023): for the choices so far, the policy
// service says what may still be chosen and which label they form. The panel
// holds none of the policy's rules.

const ANSWER_TIMEOUT_MS = 20_000;

// What the person picks: a classification, or all the values of a tag set
// that they choose themselves.
export type LabelPick = { classification: string } | { tagSet: string; values: string[] };

export interface LabelSteps {
  // The policy service's last answer, with what was picked since; null until
  // it answers first.
  step: LabelStep | null;
  // Whether the policy service has answered the last pick.
  settled: boolean;
  // The label the choices form, null while they form none, or while the
  // policy service has yet to say which.
  label: LabelView | null;
  // The markings of the choices left out since the last pick, as no longer
  // possible.
  dropped: string[];
  // Why the choices could not be read.
  failure: string | null;
  // How many times the person's clearance stopped allowing the label formed.
  withdrawals: number;
  choose: (pick: LabelPick) => void;
}

type Choice = Omit<LabelSteps, 'label' | 'choose'>;

// The choice of a label, which starts again when the question changes. The
// person's last pick shows at once, and the policy service is asked for the
// step again at intervals, so that a change of the person's clearance applies
// without a pick. `first` is the first step, for a caller that asked for it.
export function useLabelSteps(question: LabelQuestion | null, first: LabelStep | null = null): LabelSteps {
  const [choice, setChoice] = useState<Choice>(() => startOf(first));
  // The choice as an answer finds it when it comes.
  const latest = useRef(choice);
  const update = (changed: Partial<Choice>): void => {
    latest.current = { ...latest.current, ...changed };
    setChoice(latest.current);
  };
  const ask = useRef<(choices: NamedChoices | null, reread: boolean) => void>(() => {});
  // The question, compared by value.
  const asked = question === null ? null : JSON.stringify(question);
  const startedFor = useRef(first === null ? null : asked);

  useEffect(() => {
    if (question === null) {
      return;
    }
    // Only the answer to the last request counts.
    let last = 0;
    let waiting = false;
    ask.current = (choices, reread) => {
      last += 1;
      const request = last;
      waiting = true;
      const read = async (): Promise<void> => {
        const step = await withTimeout(fetchLabelStep(question, choices), ANSWER_TIMEOUT_MS, 'The policy service did not answer in time');
        const { step: previous, settled } = latest.current;
        const unchanged = reread && settled && sameJson(step, previous);
        // The label formed before, when it goes for another reason than the
        // person's pick alone: they may still read it all the same, as when a
        // classification leaves out a category, or a larger clearance no
        // longer makes a choice for them.
        const gone = (reread || step.dropped.length > 0) && step.label?.code !== previous?.label?.code ? (previous?.label ?? null) : null;
        const withdrawn = gone !== null && !(await mayRead(gone));
        if (request !== last) {
          return;
        }
        waiting = false;
        if (!unchanged) {
          const { dropped, withdrawals } = latest.current;
          update({
            step,
            settled: true,
            dropped: reread && step.dropped.length === 0 ? dropped : step.dropped,
            failure: null,
            withdrawals: withdrawn ? withdrawals + 1 : withdrawals,
          });
        }
      };
      read().catch((error: unknown) => {
        logProblem('Reading the label choices', error);
        if (request === last) {
          waiting = false;
          // A reread that fails changes nothing.
          if (!reread) {
            update({ failure: messages.labelChoicesFailed(describeError(error)) });
          }
        }
      });
    };
    if (startedFor.current !== asked) {
      startedFor.current = asked;
      update(startOf(null));
      ask.current(null, false);
    }
    const timer = setInterval(() => {
      if (!waiting) {
        ask.current(latest.current.step?.choices ?? null, true);
      }
    }, REFRESH_INTERVAL_MS);
    return () => {
      last += 1;
      clearInterval(timer);
    };
  }, [asked]);

  const choose = (pick: LabelPick): void => {
    const { step } = latest.current;
    if (step !== null) {
      const picked = withPick(step, pick);
      update({ step: picked, settled: false, dropped: [], failure: null });
      ask.current(picked.choices, false);
    }
  };
  return { ...choice, label: choice.settled ? (choice.step?.label ?? null) : null, choose };
}

// Which of those labels the person may give in answer to the question: each
// one that its own classification and categories form, chosen step by step.
export function useGivableLabels(question: LabelQuestion | null, labels: readonly LabelView[]): readonly LabelView[] {
  const [givable, setGivable] = useState<readonly LabelView[]>([]);
  // The question and the labels, compared by value.
  const asked = question === null || labels.length === 0 ? null : JSON.stringify([question, labels.map(({ code }) => code)]);
  useEffect(() => {
    if (question === null || asked === null) {
      return;
    }
    let cancelled = false;
    const reread = async (): Promise<void> => {
      const steps = await Promise.all(labels.map(async (label) => fetchLabelStep(question, partsOf(label))));
      const given = labels.filter((label, index) => steps[index]?.label?.code === label.code);
      if (!cancelled) {
        setGivable((previous) => (sameJson(previous, given) ? previous : given));
      }
    };
    const rereadInBackground = (): void => {
      reread().catch((error: unknown) => {
        logProblem('Reading which labels may be given', error);
      });
    };
    rereadInBackground();
    const timer = setInterval(rereadInBackground, REFRESH_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [asked]);
  return givable;
}

function startOf(step: LabelStep | null): Choice {
  return { step, settled: step !== null, dropped: [], failure: null, withdrawals: 0 };
}

async function mayRead(label: LabelView): Promise<boolean> {
  const [decision] = await fetchLabelDecisions([label.code]);
  return decision?.granted === true;
}

function partsOf(label: LabelView): NamedChoices {
  return { classification: label.classification, categories: label.categories.map(({ tagSet, values }) => ({ tagSet, values })) };
}

// A step as the person sees it from their pick to the policy service's
// answer: only what they picked changes.
function withPick(step: LabelStep, pick: LabelPick): LabelStep {
  if ('classification' in pick) {
    return { ...step, choices: { ...step.choices, classification: pick.classification } };
  }
  const others = step.choices.categories.filter(({ tagSet }) => tagSet !== pick.tagSet);
  return {
    ...step,
    choices: { ...step.choices, categories: pick.values.length === 0 ? others : [...others, pick] },
    tagSets: step.tagSets.map((tagSet) =>
      tagSet.name === pick.tagSet
        ? { ...tagSet, categories: tagSet.categories.map((category) => ({ ...category, chosen: category.fixed !== null || pick.values.includes(category.name) })) }
        : tagSet,
    ),
  };
}
