/**
 * Leaving the page asks first while something is uploading. Outside React: the upload goes on when
 * the component that started it is gone.
 */

let held = 0;

const warn = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = '';
};

/** Returns the release. */
export function holdPage(): () => void {
  if (held++ === 0) window.addEventListener('beforeunload', warn);
  return () => {
    if (--held === 0) window.removeEventListener('beforeunload', warn);
  };
}
