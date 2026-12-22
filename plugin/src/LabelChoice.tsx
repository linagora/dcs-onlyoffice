import type { ComponentChildren, JSX } from 'preact';
import { useState } from 'preact/hooks';
import { usePageId } from './ids.ts';
import type { LabelSteps } from './label-steps.ts';
import { LabelMarking } from './LabelMarking.tsx';
import { language, messages } from './messages.ts';
import { type ClassificationChoice, type LabelStep, type Reason, type Refusal, type TagSetChoice, UNKNOWN_MARKING } from './policy.ts';

// Beyond this many values, a tag set shows in a box that scrolls, with a
// field to search it.
const VALUES_SHOWN_AT_ONCE = 10;

// A sentence names this many values at most.
const VALUES_NAMED = 6;

export interface LabelChoiceProps {
  // What the label is for.
  title: string;
  steps: LabelSteps;
}

// A label chosen step by step: its classification in a menu, then its
// categories in boxes, by tag set. A value that the policy forbids beside the
// other choices shows greyed, with the rule it breaks; one that the person may
// never give there does not show. The label that the choices form comes last,
// before anything is written.
export function LabelChoice({ title, steps }: LabelChoiceProps): JSX.Element {
  const { step, choose } = steps;
  return (
    <fieldset class="label-choice">
      <legend>{title}</legend>
      {steps.failure !== null && (
        <p class="error" data-testid="label-choices-failure">
          {steps.failure}
        </p>
      )}
      {step !== null && (
        <>
          {step.raisingOnly && (
            <p class="hint" data-testid="raising-only">
              {messages.raisingOnly}
            </p>
          )}
          <ClassificationMenu
            chosen={step.choices.classification}
            classifications={step.classifications}
            onChoose={(classification) => {
              choose({ classification });
            }}
          />
          {step.tagSets.map((tagSet) => (
            <TagSetValues
              key={tagSet.name}
              tagSet={tagSet}
              picked={step.choices.categories.find((category) => category.tagSet === tagSet.name)?.values ?? []}
              onChoose={(values) => {
                choose({ tagSet: tagSet.name, values });
              }}
            />
          ))}
          {steps.dropped.length > 0 && (
            <p class="warning" role="status" data-testid="choices-left-out">
              {messages.noLongerPossible(listed(steps.dropped))}
            </p>
          )}
          {step.missing.map((missing) => {
            const text = reasonText(missing, missingValues(missing));
            return (
              <p key={text} class="hint" data-testid="label-missing">
                {text}
              </p>
            );
          })}
          <span class="caption">{messages.resultingLabel}</span>
          <p class="marking" aria-live="polite">
            <LabelMarking marking={steps.label?.marking ?? (steps.settled ? { text: messages.noLabelYet, color: null } : UNKNOWN_MARKING)} testId="resulting-label" />
          </p>
        </>
      )}
    </fieldset>
  );
}

interface ClassificationMenuProps {
  chosen: string | null;
  classifications: readonly ClassificationChoice[];
  onChoose: (name: string) => void;
}

function ClassificationMenu({ chosen, classifications, onChoose }: ClassificationMenuProps): JSX.Element {
  const rules = usePageId();
  const lines = refusalLines(classifications);
  return (
    <>
      <label class="field">
        <span>{messages.classification}</span>
        <select
          value={chosen ?? ''}
          aria-describedby={lines.length === 0 ? undefined : rules}
          onChange={(event) => {
            onChoose(event.currentTarget.value);
          }}
        >
          {chosen === null && (
            <option value="" disabled>
              {messages.chooseClassification}
            </option>
          )}
          {classifications.map(({ name, marking, refusal }) => (
            <option key={name} value={name} disabled={refusal !== null}>
              {marking}
            </option>
          ))}
        </select>
      </label>
      {lines.length > 0 && (
        <div id={rules}>
          {lines.map(({ text }) => (
            <RuleLine key={text}>{text}</RuleLine>
          ))}
        </div>
      )}
    </>
  );
}

interface TagSetValuesProps {
  tagSet: TagSetChoice;
  // The values the person chose themselves, without those the label must hold.
  picked: readonly string[];
  onChoose: (values: string[]) => void;
}

function TagSetValues({ tagSet, picked, onChoose }: TagSetValuesProps): JSX.Element {
  const id = usePageId();
  const chosen = tagSet.categories.filter((category) => category.chosen);
  const [search, setSearch] = useState('');
  // The values chosen when the list was last searched come first: none moves
  // from under the pointer as it is chosen.
  const [first, setFirst] = useState<ReadonlySet<string>>(() => new Set(chosen.map(({ name }) => name)));
  const searched = tagSet.categories.length > VALUES_SHOWN_AT_ONCE;
  const found = searched ? tagSet.categories.filter(({ marking }) => comparable(marking).includes(comparable(search))) : tagSet.categories;
  const shown = searched ? [...found.filter(({ name }) => first.has(name)), ...found.filter(({ name }) => !first.has(name))] : found;
  const lines = [
    ...ruleLines(
      chosen.map(({ name, marking, fixed }) => ({ name, marking, rule: fixed })),
      reasonText,
    ),
    ...refusalLines(tagSet.categories),
  ];
  return (
    <fieldset class="tag-set">
      <legend>{tagSet.name}</legend>
      {searched && (
        <input
          type="search"
          class="value-search"
          aria-label={messages.searchIn(tagSet.name)}
          placeholder={messages.searchIn(tagSet.name)}
          value={search}
          onInput={(event) => {
            setSearch(event.currentTarget.value);
            setFirst(new Set(chosen.map(({ name }) => name)));
          }}
        />
      )}
      <div class={searched ? 'value-list' : undefined}>
        {tagSet.single && tagSet.mayBeEmpty && (
          <label class="label-option">
            <input
              type="radio"
              name={id}
              checked={chosen.length === 0}
              onChange={() => {
                onChoose([]);
              }}
            />
            <span>{messages.noValue}</span>
          </label>
        )}
        {shown.map((category) => {
          const line = lines.findIndex(({ names }) => names.includes(category.name));
          return (
            <label key={category.name} class={category.refusal === null ? 'label-option' : 'label-option refused'}>
              <input
                type={tagSet.single ? 'radio' : 'checkbox'}
                name={id}
                checked={category.chosen}
                disabled={category.fixed !== null || category.refusal !== null}
                aria-describedby={line === -1 ? undefined : `${id}-${line}`}
                onChange={(event) => {
                  const others = tagSet.single ? [] : picked.filter((name) => name !== category.name);
                  onChoose(event.currentTarget.checked ? [...others, category.name] : others);
                }}
              />
              <span>{category.marking}</span>
            </label>
          );
        })}
        {shown.length === 0 && <p class="hint">{messages.noValueFound}</p>}
      </div>
      {lines.map(({ text }, index) => (
        <RuleLine key={text} id={`${id}-${index}`}>
          {text}
        </RuleLine>
      ))}
    </fieldset>
  );
}

function RuleLine({ id, children }: { id?: string; children: ComponentChildren }): JSX.Element {
  return (
    <p id={id} class="hint" data-testid="label-rule">
      {children}
    </p>
  );
}

// A rule of the policy and the values it applies to, by name.
interface RuleLineView {
  text: string;
  names: string[];
}

// The rules that the values given come with, each said once for all of its
// values.
function ruleLines<Rule>(values: readonly { name: string; marking: string; rule: Rule | null }[], textOf: (rule: Rule, values: string) => string): RuleLineView[] {
  const byRule = new Map<string, { rule: Rule; names: string[]; markings: string[] }>();
  for (const { name, marking, rule } of values) {
    if (rule !== null) {
      const key = JSON.stringify(rule);
      const { names, markings } = byRule.get(key) ?? { names: [], markings: [] };
      byRule.set(key, { rule, names: [...names, name], markings: [...markings, marking] });
    }
  }
  return [...byRule.values()].map(({ rule, names, markings }) => ({ text: textOf(rule, listed(markings)), names }));
}

function refusalLines(values: readonly { name: string; marking: string; refusal: Refusal | null }[]): RuleLineView[] {
  return ruleLines(
    values.map(({ name, marking, refusal }) => ({ name, marking, rule: refusal })),
    refusalText,
  );
}

function refusalText(refusal: Refusal, values: string): string {
  switch (refusal.rule) {
    case 'obsolete':
      return messages.noLongerUsed(values);
    case 'as-it-is':
      return messages.onlyAsItIs(values);
    case 'no-label':
      return messages.notAllowedWithOthers(values);
    case 'not-at':
      return messages.notAllowedAt(refusal.classification, values);
    case 'only-at':
      return messages.onlyAllowedAt(refusal.classification, values);
    case 'not-with':
      return messages.notAllowedWith(either(refusal.values), values);
    case 'at-most':
      return messages.atMost(refusal.count, values);
  }
}

function reasonText(reason: Reason, values: string): string {
  switch (reason.rule) {
    case 'required':
    // The current label stays as it is, whole, or loses the value that `by`
    // names.
    case 'as-it-is':
      return reason.by === null ? messages.requiredByPolicy(values) : messages.requiredBy(reason.by, values);
    case 'kept':
      return messages.requiredNotToLower(values);
    case 'mission':
      return messages.requiredByMission(values);
    case 'clearance':
      return messages.requiredByClearance(values);
    case 'at-least':
      return messages.atLeast(reason.count, reason.by, values);
  }
}

// The values that a line on what the label still lacks names: those it has to
// hold one of, in words, or, for a tag set's minimum, those that count.
function missingValues(missing: LabelStep['missing'][number]): string {
  const { tagSet, values } = missing;
  return values.length > VALUES_NAMED && tagSet !== null && missing.rule !== 'at-least' ? messages.aValueOf(tagSet) : either(values);
}

function either(values: readonly string[]): string {
  return values.length > VALUES_NAMED ? listed(values) : new Intl.ListFormat(language, { type: 'disjunction' }).format(values);
}

function listed(values: readonly string[]): string {
  const named = values.slice(0, VALUES_NAMED).join(', ');
  return values.length > VALUES_NAMED ? messages.andOthers(named, values.length - VALUES_NAMED) : named;
}

// Text as a search compares it: without its accents, in lower case.
function comparable(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}
