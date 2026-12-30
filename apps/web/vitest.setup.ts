/**
 * How long `findBy*` and `waitFor` wait. Their default second is not enough on a busy CI runner:
 * a screen that is merely slow failed as if it were broken. A test that passes takes the same.
 */
if (typeof document !== 'undefined') {
  const { configure } = await import('@testing-library/dom');
  configure({ asyncUtilTimeout: 5000 });
}
export {};
