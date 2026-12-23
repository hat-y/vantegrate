import React from 'react';
import { VantiosLogo } from './VantiosLogo';

/**
 * The floating button that opens the chat, with its tip. One markup for the shell, which shows it
 * before the chat is loaded, and for the chat itself, so nothing moves when one replaces the other.
 * It sits outside the chat: the mark is the static one.
 */
export function VantiosFab({
  shortcutLabel,
  inert,
  ...button
}: {
  shortcutLabel: string;
  inert?: boolean;
} & React.ComponentProps<'button'>) {
  return (
    <div className="vantios-fab-wrap" inert={inert}>
      <button
        type="button"
        className="vantios-fab"
        aria-label="Abrir VantiOS"
        aria-keyshortcuts="Meta+J Control+J"
        {...button}
      >
        <VantiosLogo size={44} />
      </button>
      <span className="vantios-fab-tip" aria-hidden="true">
        Preguntale a VantiOS{shortcutLabel ? <kbd className="vantios-kbd">{shortcutLabel}</kbd> : null}
      </span>
    </div>
  );
}
