import { redirect } from 'next/navigation';

/** The fake dashboard is gone; old bookmarks of /dashboard go to the landing route. */
export default function LegacyDashboardRedirect(): never {
  redirect('/inicio');
}
