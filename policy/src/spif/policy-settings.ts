import { readField, unknownArray } from '../guards.ts';
import type { LabelRequest } from '../labels.ts';
import type { NationalContext, RollupIndicator } from './model.ts';

// What a deployment gives beside a SPIF that it loads as issued (ADR 0020):
// the attribute namespace of the policy and its rollup indicator, which the
// platform's extensions of a SPIF give otherwise, the category of its
// national context (ADR 0022) and its default label (ADR 0023), spelt as
// given. The settings name their policy, so that they cannot apply to
// another.
export interface PolicySettings {
  policy: { name: string; oid: string };
  attributeNamespace: string | null;
  rollupIndicator: RollupIndicator | null;
  nationalContext: NationalContext | null;
  defaultLabel: LabelRequest | null;
}

// The settings of a SPIF sit beside it, in the file of its name with .json in
// place of .xml.
export function settingsFileOf(spifFile: string): string {
  return spifFile.replace(/\.xml$/, '.json');
}

// The settings a file gives; throws on settings that do not read as such.
export function readPolicySettings(text: string): PolicySettings {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      throw new Error('the settings are not JSON', { cause: error });
    }
    throw error;
  }
  const policy = readField(document, 'policy');
  const name = readField(policy, 'name');
  const oid = readField(policy, 'oid');
  if (typeof name !== 'string' || typeof oid !== 'string') {
    throw new Error('the settings must name their policy, as { "policy": { "name": …, "oid": … } }');
  }
  return {
    policy: { name, oid },
    attributeNamespace: optionalText(document, 'attributeNamespace'),
    rollupIndicator: optionalCategoryName(readField(document, 'rollupIndicator'), 'the rollup indicator'),
    nationalContext: optionalCategoryName(readField(document, 'nationalContext'), 'the national context'),
    defaultLabel: readDefaultLabel(readField(document, 'defaultLabel')),
  };
}

// The default label, which the settings give by its classification and its
// categories, each with its tag set; without any, the classification alone.
function readDefaultLabel(value: unknown): LabelRequest | null {
  if (value === null) {
    return null;
  }
  const classification = readField(value, 'classification');
  const listed = readField(value, 'categories');
  const categories = listed === null ? [] : unknownArray(listed);
  if (typeof classification !== 'string' || categories === null) {
    throw new Error('the default label must name its classification, and list its categories, as { "classification": …, "categories": [{ "tagSet": …, "category": … }] }');
  }
  return {
    classification,
    categories: categories.map((given) => {
      const { tagSet, category } = readCategoryName(given, 'a category of the default label');
      return { tagSet, values: [category] };
    }),
  };
}

function optionalCategoryName(value: unknown, what: string): { tagSet: string; category: string } | null {
  return value === null ? null : readCategoryName(value, what);
}

// A category the settings name by its tag set, as `what`.
function readCategoryName(value: unknown, what: string): { tagSet: string; category: string } {
  const tagSet = readField(value, 'tagSet');
  const category = readField(value, 'category');
  if (typeof tagSet !== 'string' || typeof category !== 'string') {
    throw new Error(`${what} must name its tag set and its category, as { "tagSet": …, "category": … }`);
  }
  return { tagSet, category };
}

function optionalText(document: unknown, name: string): string | null {
  const value = readField(document, name);
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error(`the settings' ${name} must be text`);
  }
  return value;
}
