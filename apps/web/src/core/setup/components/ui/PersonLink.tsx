import React from 'react';
import Link from 'next/link';

/** Search param that selects the person whose detail is open (linkable; back returns to the list). */
export const USER_PARAM = 'usuario';

/** The page of a person in Setup. */
export const userPageHref = (userId: string) => `/setup/administracion/users?${USER_PARAM}=${encodeURIComponent(userId)}`;

const LINK =
  'inline-flex max-w-full items-center rounded underline decoration-border-strong underline-offset-4 hover:decoration-current focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary max-sm:min-h-11 sm:min-h-6';

/** The name of a person as the way to their page. It never triggers the row around it. */
export function PersonLink({
  id,
  name,
  className = 'text-primary',
}: {
  id: string;
  name: string;
  className?: string;
}) {
  return (
    <Link href={userPageHref(id)} title={name} className={`${LINK} ${className}`} onClick={(e) => e.stopPropagation()}>
      <span className="truncate">{name}</span>
    </Link>
  );
}

/** «Ana, Bob y 2 más» with each name shown as a link; past `max` only the first two are named. */
export function PeopleNames({ people, max }: { people: ReadonlyArray<{ id: string; name: string }>; max: number }) {
  const shown = people.length > max ? people.slice(0, 2) : people;
  const rest = people.length - shown.length;
  return (
    <>
      {shown.map((p, i) => (
        <React.Fragment key={p.id}>
          {i === 0 ? '' : i === shown.length - 1 && rest === 0 ? ' y ' : ', '}
          <PersonLink id={p.id} name={p.name} className="text-inherit" />
        </React.Fragment>
      ))}
      {rest > 0 ? ` y ${rest} más` : ''}
    </>
  );
}
