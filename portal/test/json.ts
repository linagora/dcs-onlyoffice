// A field of a JSON object, null when the value is no object or lacks it.
export function fieldOf(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && name in value ? (value as Record<string, unknown>)[name] : null; // SAFETY: an object that holds the field
}
