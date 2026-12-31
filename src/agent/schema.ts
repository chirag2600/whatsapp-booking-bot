/**
 * A tiny JSON Schema subset, enough to describe tool arguments to the model and to check what the
 * model sends back. Supported: object, string, integer, enum, pattern, maxLength, required,
 * additionalProperties: false. No dependency, and every rule here is something we rely on.
 */
export type Schema =
  | {
      type: 'object';
      properties: Record<string, Schema>;
      required?: string[];
      additionalProperties?: false;
      description?: string;
    }
  | { type: 'string'; enum?: string[]; pattern?: string; maxLength?: number; description?: string }
  | { type: 'integer'; minimum?: number; description?: string };

/** Returns a list of problems, empty when the value matches. Messages are written for the model to read. */
export function validate(schema: Schema, value: unknown, path = 'arguments'): string[] {
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${path} must be a JSON object`];
    const o = value as Record<string, unknown>;
    const errs: string[] = [];
    for (const k of schema.required ?? []) if (o[k] === undefined || o[k] === null) errs.push(`${path}.${k} is required`);
    for (const [k, v] of Object.entries(o)) {
      const sub = schema.properties[k];
      if (!sub) {
        if (schema.additionalProperties === false) errs.push(`${path}.${k} is not a known field`);
        continue;
      }
      if (v === null || v === undefined) continue;
      errs.push(...validate(sub, v, `${path}.${k}`));
    }
    return errs;
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') return [`${path} must be a string`];
    if (schema.enum && !schema.enum.includes(value)) return [`${path} must be one of ${schema.enum.join(', ')}`];
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return [`${path} has the wrong format (${schema.pattern})`];
    if (schema.maxLength && Array.from(value).length > schema.maxLength) return [`${path} is longer than ${schema.maxLength} characters`];
    return [];
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) return [`${path} must be an integer`];
  if (schema.minimum !== undefined && value < schema.minimum) return [`${path} must be at least ${schema.minimum}`];
  return [];
}
