import { redirect } from 'next/navigation';

/** The pilot page was replaced by the Mesa de entrada; old links land there. */
export default function ArconteProcessRoute() {
  redirect('/arconte/mesa-de-entrada');
}
