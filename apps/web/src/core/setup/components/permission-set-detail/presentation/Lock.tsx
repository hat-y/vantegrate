import React from 'react';

/** A disabled `<fieldset>`: every control inside is read-only, the picker outside still works. */
export function Lock({ locked, children }: { locked: boolean; children: React.ReactNode }) {
  if (!locked) return <>{children}</>;
  return (
    <fieldset disabled className="m-0 min-w-0 border-0 p-0">
      {children}
    </fieldset>
  );
}
