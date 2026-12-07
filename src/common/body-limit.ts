// The largest JSON request the API reads. The default of 100 KB is too
// small for a batch of trace steps that carry text. main.ts and the test
// harness both use this, so tests see the limit production has.
export const JSON_BODY_LIMIT = '1mb';
