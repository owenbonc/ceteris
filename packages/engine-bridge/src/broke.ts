// How a message broke its schema, for the console: the message's own fields and types, never a value or a name from the data (section 8).
import type { z } from 'zod';

type Schema = z.core.$ZodType;

/** The objects, lists and records a value under this schema can be, past what only wraps or offers them. */
function shapes(schema: Schema): z.core.$ZodTypes[] {
  const known = schema as z.core.$ZodTypes;
  const { def } = known._zod;
  if (def.type === 'union') return def.options.flatMap(shapes);
  if (def.type === 'pipe') return shapes(def.in);
  return 'innerType' in def ? shapes(def.innerType) : [known];
}

function told(issues: readonly z.core.$ZodIssue[], schemas: Schema[], above: string[]): string[] {
  return issues.flatMap((issue) => {
    let at = schemas.flatMap(shapes);
    const path = [...above];
    for (const segment of issue.path) {
      const inside = at.flatMap(({ _zod: { def } }): Schema[] => {
        if (def.type === 'object') return Object.hasOwn(def.shape, segment) ? [def.shape[String(segment)] as Schema] : [];
        if (def.type === 'record') return [def.valueType];
        if (def.type === 'array') return [def.element];
        return def.type === 'tuple' ? def.items.slice(Number(segment), Number(segment) + 1) : [];
      });
      // A record's keys are the data's own names, and a CSV without a header row names its columns by its first values.
      const field = at.some(({ _zod: { def } }) => def.type === 'object' && Object.hasOwn(def.shape, segment));
      path.push(field || typeof segment === 'number' ? String(segment) : '*');
      at = inside.flatMap(shapes);
    }
    const nested = issue.code === 'invalid_union' ? issue.errors.flatMap((errors) => told(errors, at, path)) : [];
    if (nested.length > 0) return nested;
    return [`${issue.code} at ${path.join('.') || 'the message'}${issue.code === 'invalid_type' ? `, expected ${issue.expected}` : ''}`];
  });
}

export const broke = (schema: Schema, error: z.ZodError): string => told(error.issues, [schema], []).join('\n');
