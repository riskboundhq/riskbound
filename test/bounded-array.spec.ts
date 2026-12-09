import { z } from 'zod';
import { boundedArray } from '../src/common/bounded-array';

describe('a list in a request', () => {
  const item = z.object({ type: z.string(), name: z.string() });
  const schema = boundedArray(item, { min: 1, max: 100 });

  it('accepts a list within its limits and returns the items', () => {
    const value = [{ type: 'tool', name: 'refund' }];
    expect(schema.parse(value)).toEqual(value);
  });

  it('reports an item that is wrong, as zod does', () => {
    const result = schema.safeParse([{ type: 'tool' }]);
    expect(result.success).toBe(false);
    expect(result.error!.issues[0]!.path).toEqual([0, 'name']);
  });

  it('refuses a list that is too short, too long or not a list', () => {
    expect(schema.safeParse([]).error!.issues[0]!.message).toBe('At least 1 items');
    expect(schema.safeParse('steps').error!.issues[0]!.message).toBe('Expected a list');
    const long = schema.safeParse(Array(101).fill({ type: 'a', name: 'b' }));
    expect(long.error!.issues.map((i) => i.message)).toEqual(['At most 100 items']);
  });

  it('does not look at the items of a list that is too long', () => {
    // As many junk items as fit in the largest body the API reads. zod's own
    // max() would record half a million failures here.
    const junk = Array(500_000).fill(0);
    const started = performance.now();
    const result = schema.safeParse(junk);
    expect(result.success).toBe(false);
    expect(result.error!.issues).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(50);
  });

  it('keeps a default when the field is left out', () => {
    const body = z.object({ steps: boundedArray(item, { max: 100 }).default([]) });
    expect(body.parse({})).toEqual({ steps: [] });
  });
});
