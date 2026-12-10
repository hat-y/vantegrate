import { redirect } from 'next/navigation';

export default function Home() {
  // The landing route decides the app (last used, group default, first visible).
  redirect('/inicio');
}
