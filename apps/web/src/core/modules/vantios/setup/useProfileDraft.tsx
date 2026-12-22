'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  VantiosFieldDiffDto,
  VantiosProfileContentDto,
  VantiosProfileDto,
  VantiosProfileVersionDto,
  VantiosReviewDto,
} from '@vantegrate/api-types';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import { AdminApiError, PROFILE_KEY, REVIEW_KEY, VERSIONS_KEY, vantiosAdmin } from './adminClient';
import { tone } from './InstructionsBlocks';

const EMPTY_CONTENT: VantiosProfileContentDto = {
  about: '',
  glossary: '',
  businessRules: '',
  tone: tone('cercano'),
  toneNote: '',
  appAddenda: {},
  note: '',
};

const asJson = (content: VantiosProfileContentDto) => JSON.stringify(content);

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * The draft of the client profile: autosave after a pause, the review of what is stored, the
 * history, and publishing or restoring a version.
 */
export function useProfileDraft(profile: VantiosProfileDto, tenantName: string, debounceMs: number) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { showConfirm, dialog } = useConfirm();
  const [published, setPublished] = useState(profile.published);
  const [draft, setDraft] = useState(profile.draft);
  const [content, setContent] = useState<VantiosProfileContentDto>(
    profile.draft?.content ?? profile.published?.content ?? EMPTY_CONTENT,
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [draftDiff, setDraftDiff] = useState<VantiosFieldDiffDto[] | 'loading' | 'error' | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [restoring, setRestoring] = useState<number | null>(null);

  const versions = useQuery({ queryKey: VERSIONS_KEY, queryFn: vantiosAdmin.listVersions, retry: false });

  const contentRef = useRef(content);
  const baselineRef = useRef(asJson(profile.draft?.content ?? profile.published?.content ?? EMPTY_CONTENT));
  const draftRef = useRef(draft);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef<Promise<boolean> | null>(null);

  // The review is of what is stored, so there is one only while there is a draft.
  const reviewQuery = useQuery({
    queryKey: REVIEW_KEY,
    queryFn: () => vantiosAdmin.review(),
    enabled: Boolean(draft),
    retry: false,
    gcTime: 0,
  });
  const review: VantiosReviewDto | null = draft && !reviewQuery.isError ? (reviewQuery.data ?? null) : null;
  const reviewFailed = Boolean(draft) && reviewQuery.isError;
  const refreshReview = useCallback(
    () => queryClient.invalidateQueries({ queryKey: REVIEW_KEY }),
    [queryClient],
  );

  const adopt = useCallback((version: VantiosProfileVersionDto | undefined) => {
    draftRef.current = version;
    setDraft(version);
    if (version) {
      baselineRef.current = asJson(version.content);
      // The page starts from the cached profile: the next visit must start from this draft.
      queryClient.setQueryData<VantiosProfileDto>(PROFILE_KEY, (old) => (old ? { ...old, draft: version } : old));
    }
  }, [queryClient]);

  /** Saves the draft when the text differs from what is stored. Resolves `false` if it failed. */
  const saveNow = useCallback(async (): Promise<boolean> => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (savingRef.current) await savingRef.current;
    const sending = contentRef.current;
    if (asJson(sending) === baselineRef.current) return true;
    const job = (async () => {
      setSaveState('saving');
      try {
        const saved = await vantiosAdmin.putDraft(sending);
        adopt(saved);
        setErrors({});
        setSaveState('saved');
        void refreshReview();
        void queryClient.invalidateQueries({ queryKey: VERSIONS_KEY });
        return true;
      } catch (err) {
        setSaveState('error');
        if (err instanceof AdminApiError) setErrors(err.fieldErrors);
        return false;
      }
    })();
    savingRef.current = job;
    const ok = await job;
    savingRef.current = null;
    return ok;
  }, [adopt, queryClient, refreshReview]);

  const edit = (patch: Partial<VantiosProfileContentDto>, pointer: string) => {
    const next = { ...contentRef.current, ...patch };
    contentRef.current = next;
    setContent(next);
    setDraftDiff(null);
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([p]) => p !== pointer)));
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void saveNow(), debounceMs);
  };

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const reload = async () => {
    const fresh = await vantiosAdmin.getProfile();
    setPublished(fresh.published);
    adopt(fresh.draft);
    queryClient.setQueryData(PROFILE_KEY, fresh);
    await queryClient.invalidateQueries({ queryKey: VERSIONS_KEY });
    return fresh;
  };

  const publish = async () => {
    if (publishing) return;
    if (!(await saveNow())) {
      toast({ title: 'No se pudo guardar el borrador. Revisá los campos marcados.', type: 'error' });
      return;
    }
    const target = draftRef.current;
    if (!target) return;
    const warnings = review?.hasWarnings === true;
    const ok = await showConfirm({
      title: `¿Publicar v${target.version}?`,
      description: `Publicar v${target.version}: cambia cómo responde VantiOS para los usuarios de ${tenantName}.`,
      message: (
        <>
          <p>
            Publicar v{target.version}: cambia cómo responde VantiOS para los usuarios de {tenantName}.
          </p>
          {warnings ? (
            <p className="mt-2 text-status-warning">
              La revisión tiene avisos. Podés publicar igual o corregirlos antes.
            </p>
          ) : null}
          <p className="mt-2 text-text-muted">
            {published ? `Si algo sale mal, volvés a la v${published.version} desde «Versiones».` : null}
          </p>
        </>
      ),
      confirmLabel: `Publicar v${target.version}`,
    });
    if (!ok) return;
    setPublishing(true);
    try {
      const result = await vantiosAdmin.publish();
      await reload();
      queryClient.removeQueries({ queryKey: REVIEW_KEY });
      setSaveState('idle');
      toast({ title: `Publicada la v${result.version}`, type: 'success' });
    } catch (err) {
      toast({
        title: 'No se pudo publicar.',
        description: userMessage(err, 'Revisá tu conexión e intentá de nuevo.'),
        type: 'error',
      });
    } finally {
      setPublishing(false);
    }
  };

  const restore = async (version: number) => {
    setRestoring(version);
    try {
      const restored = await vantiosAdmin.restore(version);
      contentRef.current = restored.content;
      setContent(restored.content);
      setErrors({});
      adopt(restored);
      setDraftDiff(null);
      void refreshReview();
      void queryClient.invalidateQueries({ queryKey: VERSIONS_KEY });
      toast({ title: `Se copió la v${version} al borrador. Revisala y publicala.`, type: 'success' });
    } catch (err) {
      toast({
        title: 'No se pudo volver a esa versión.',
        description: userMessage(err, 'Revisá tu conexión e intentá de nuevo.'),
        type: 'error',
      });
    } finally {
      setRestoring(null);
    }
  };

  const showDraftDiff = async () => {
    setDraftDiff('loading');
    try {
      await saveNow();
      setDraftDiff((await vantiosAdmin.getDraftDiff()).fields);
    } catch {
      setDraftDiff('error');
    }
  };

  return {
    published,
    draft,
    content,
    errors,
    saveState,
    review,
    reviewFailed,
    refreshReview,
    draftDiff,
    publishing,
    restoring,
    versions,
    edit,
    publish,
    restore,
    showDraftDiff,
    dialog,
  };
}
