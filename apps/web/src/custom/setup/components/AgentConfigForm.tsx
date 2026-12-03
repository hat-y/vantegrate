'use client';

import React, { useState } from 'react';
import Link from 'next/link';

export interface AgentConfigFormProps {
  /**
   * Stub data for the visual slice. Replaced by a real fetch when the
   * agents backend exists. The shape mirrors what a real
   * agent-config endpoint will return: id, display name, system prompt.
   */
  agents: ReadonlyArray<{
    ID: string;
    NAME: string;
    PROMPT: string;
  }>;
}

/**
 * Agentes → Configuración de Agentes detail form.
 *
 * Visual-only stub for the first slice. State is local; the Save
 * button flips a success flag for a few seconds so the user can see
 * the affordance, but it does not hit the network yet. The real
 * implementation will wire this to a PATCH endpoint once the agents
 * backend exists.
 */
export function AgentConfigForm({ agents }: AgentConfigFormProps) {
  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const agent of agents) {
      initial[agent.ID] = agent.PROMPT;
    }
    return initial;
  });
  const [savedIds, setSavedIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );

  const handleSave = (id: string): void => {
    // Visual slice only — no API call. Real wiring lands with the
    // agents-config backend. We flip a "saved" flag for 2.5s so the
    // user sees the affordance without a network round-trip.
    setSavedIds((current) => {
      const next = new Set(current);
      next.add(id);
      return next;
    });
    window.setTimeout(() => {
      setSavedIds((current) => {
        if (!current.has(id)) return current;
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }, 2500);
  };

  return (
    <div className="space-y-6">
      <header>
        <nav className="text-xs text-text-muted mb-2" aria-label="Migas">
          <Link href="/setup" className="hover:text-primary">
            Configuración
          </Link>
          <span className="mx-1.5">/</span>
          <Link href="/setup/agentes" className="hover:text-primary">
            Agentes
          </Link>
          <span className="mx-1.5">/</span>
          <span className="text-text-main font-semibold">
            Configuración General
          </span>
        </nav>
        <h1 className="font-display text-2xl font-bold text-text-main">
          Configuración General
        </h1>
        <p className="mt-1 text-sm text-text-muted">
          Edita el prompt del sistema y los parámetros de los agentes
          de IA de tu organización.
        </p>
      </header>

      <ul className="space-y-4">
        {agents.map((agent) => {
          const draft = drafts[agent.ID] ?? agent.PROMPT;
          const dirty = draft !== agent.PROMPT;
          const isSaved = savedIds.has(agent.ID);

          return (
            <li
              key={agent.ID}
              className="bg-surface border border-border-subtle rounded-xl shadow-card p-5"
            >
              <div className="flex items-start justify-between gap-3 mb-3">
                <div>
                  <h2 className="text-sm font-semibold text-text-main">
                    {agent.NAME}
                  </h2>
                  <p className="text-[11px] font-mono text-text-muted mt-0.5">
                    {agent.ID}
                  </p>
                </div>
                {isSaved ? (
                  <span className="text-[11px] font-semibold rounded-full bg-primary-soft text-primary px-2 py-0.5">
                    Guardado
                  </span>
                ) : null}
              </div>

              <label
                htmlFor={`prompt-${agent.ID}`}
                className="block text-xs font-semibold text-text-main mb-1"
              >
                Prompt del sistema
              </label>
              <textarea
                id={`prompt-${agent.ID}`}
                value={draft}
                onChange={(e) =>
                  setDrafts((current) => ({
                    ...current,
                    [agent.ID]: e.target.value,
                  }))
                }
                rows={8}
                className="w-full text-sm font-mono leading-relaxed rounded-lg border border-border-subtle bg-surface-alt p-3 text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary resize-y"
                placeholder="Sos un agente de Vantegrate. Respondé siempre en español neutro…"
              />
              <p className="mt-1.5 text-[11px] text-text-muted">
                Este prompt se antepone a cada conversación del agente.
              </p>

              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setDrafts((current) => ({
                      ...current,
                      [agent.ID]: agent.PROMPT,
                    }))
                  }
                  disabled={!dirty}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-subtle bg-surface text-text-main hover:bg-surface-alt disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Descartar
                </button>
                <button
                  type="button"
                  onClick={() => handleSave(agent.ID)}
                  disabled={!dirty}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-primary text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
                >
                  Guardar
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
