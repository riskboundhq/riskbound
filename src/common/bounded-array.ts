import { z } from 'zod';

// A list in a request, with its length checked before any item is looked at.
//
// zod's own `.max()` is not enough. It reports a list that is too long and
// then validates every item anyway, keeping a record of each one that fails.
// A request the size the API accepts can carry half a million junk items,
// which costs the one API process a pause and a lot of memory
// (GHSA-mrhx-c7xc-m3w5, docs/image-scan.md). Here a list that is too long
// is refused on its length alone.
export function boundedArray<T extends z.ZodTypeAny>(
  item: T,
  limits: { max: number; min?: number },
) {
  const { max, min = 0 } = limits;
  return z
    .custom<unknown[]>((value) => Array.isArray(value), { message: 'Expected a list' })
    .refine((value) => value.length <= max, { message: `At most ${max} items` })
    .refine((value) => value.length >= min, { message: `At least ${min} items` })
    .pipe(z.array(item));
}
