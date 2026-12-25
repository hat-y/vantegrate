import Link from 'next/link';
import EmptyState from '@/core/components/ui/EmptyState';
import { inTheBin } from '@/core/lib/registry/newWords';
import RestoreEntityButton from './RestoreEntityButton';

const LINK =
  'inline-flex min-h-11 items-center rounded-md border border-border-subtle bg-surface px-4 text-sm font-semibold text-text-main hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:min-h-9';

export interface DeletedRecordProps {
  objectKey: string;
  slug: string;
  recordId: string;
  name: string;
  /** Lower case, as the schema says it. */
  singular: string;
  plural: string;
}

/** The page of a deleted record, for who may bring it back. Others get «no encontrado». */
export default function DeletedRecord({ objectKey, slug, recordId, name, singular, plural }: DeletedRecordProps) {
  return (
    <div data-testid="record-deleted">
      <EmptyState
        title={inTheBin(singular)}
        description={`«${name}» se eliminó. Restauralo para volver a verlo.`}
        action={
          <div className="flex flex-wrap items-center justify-center gap-2">
            <RestoreEntityButton
              apiName={objectKey} /* arch-guard-exempt: forwards the generic object key, no per-object branching */
              recordId={recordId}
            />
            <Link href={`/sellium/${slug}?bin=1`} className={LINK}>
              Ver la papelera
            </Link>
            <Link href={`/sellium/${slug}`} className={LINK}>
              Volver a {plural}
            </Link>
          </div>
        }
      />
    </div>
  );
}
