export interface FieldTransform {
  from: string;
  to: string;
  type?: 'string' | 'number' | 'boolean';
  divideBy?: number;
  transform?: 'lowercase' | 'uppercase' | 'trim';
  fallback?: unknown;
}

export interface DeclarativeMappingSpec {
  fields: FieldTransform[];
}

function getByPath(obj: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc !== null && typeof acc === 'object' && key in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

export function applyDeclarativeRule(
  rawPayload: Record<string, unknown>,
  spec: DeclarativeMappingSpec
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const rule of spec.fields) {
    let val = getByPath(rawPayload, rule.from);

    if (val === undefined || val === null) {
      val = rule.fallback;
    }

    if (val !== undefined && val !== null) {
      if (rule.type === 'number') {
        const num = Number(val);
        val = Number.isFinite(num) ? (rule.divideBy ? num / rule.divideBy : num) : rule.fallback ?? 0;
      } else if (rule.type === 'string') {
        let str = String(val);
        if (rule.transform === 'lowercase') str = str.toLowerCase();
        if (rule.transform === 'uppercase') str = str.toUpperCase();
        if (rule.transform === 'trim') str = str.trim();
        val = str;
      } else if (rule.type === 'boolean') {
        val = Boolean(val);
      }
    }

    result[rule.to] = val;
  }

  return result;
}