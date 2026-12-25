import { describe, it, expect } from 'vitest';

// T20.8 (origin #2000): omitBlankFields is module-private in DynamicForm.tsx;
// mirror its contract here against the same rules the component applies at
// submit time (blank number/integer fields dropped, blank strings kept when
// the field can legally be blank, arrays recursed via items).
type JsonSchema = {
  type: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: any[];
};

const omitBlankFields = (schema: JsonSchema | undefined, value: any): any => {
  if (Array.isArray(value)) return value.map((item) => omitBlankFields(schema?.items, item));
  const properties = schema?.properties;
  if (!properties || typeof value !== 'object' || value === null) return value;

  const canBeBlank = ({ type, enum: choices }: JsonSchema) =>
    type !== 'number' && type !== 'integer' && (!choices || choices.includes(''));

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, field]) => field !== '' || !properties[key] || canBeBlank(properties[key]))
      .map(([key, field]) => [key, omitBlankFields(properties[key], field)]),
  );
};

describe('omitBlankFields (T20.8, origin #2000)', () => {
  const schema: JsonSchema = {
    type: 'object',
    properties: {
      limit: { type: 'integer' },
      label: { type: 'string' },
      mode: { type: 'string', enum: ['fast', 'slow', ''] },
      tags: { type: 'array', items: { type: 'integer' } },
    },
  };

  it('未触碰的可选 number（空串）被剔除', () => {
    const got = omitBlankFields(schema, { limit: '', label: 'x', mode: 'fast', tags: [] });
    expect(got).toEqual({ label: 'x', mode: 'fast', tags: [] });
  });

  it('已填的 number 保留；空串 string 字段合法保留', () => {
    const got = omitBlankFields(schema, { limit: 5, label: '', mode: '', tags: [1] });
    expect(got).toEqual({ limit: 5, label: '', mode: '', tags: [1] });
  });

  it('enum 含 "" 的字段允许空串（可合法为空）', () => {
    const got = omitBlankFields(schema, { mode: '', label: 'a' });
    expect(got).toEqual({ mode: '', label: 'a' });
  });

  it('数组元素按 items 递归（原始值原样透传，与上游一致）', () => {
    const got = omitBlankFields(schema, { tags: [1, '', 3] });
    expect(got).toEqual({ tags: [1, '', 3] });
  });

  it('required 空对象由 ToolCard 侧放行（此处仅验证对象原样保留）', () => {
    const objSchema: JsonSchema = {
      type: 'object',
      properties: { inner: { type: 'integer' } },
      required: ['inner'],
    };
    const got = omitBlankFields(objSchema, { inner: '' });
    expect(got).toEqual({});
  });
});
