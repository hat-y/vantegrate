// @vitest-environment jsdom
// sellium-records T15: Escape or a click outside a create window of Setup asks before what was
// typed is lost; with nothing typed it just closes.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { NewRuleWindow } from '../chatFolders/RuleWindow';
import { NewFolderWindow } from '../chatFolders/FolderWindows';
import { CreateMailboxModal } from '../emailMailboxes/CreateMailboxModal';
import { CredentialModal } from '../externalCredentials/CredentialModal';
import { NewUserModal } from '../NewUserModal';
import { GroupFormModal } from '../permission-set-groups/GroupFormModal';
import { ClonePermissionSetModal } from '../permission-sets/ClonePermissionSetModal';

const onClose = vi.fn();
beforeEach(() => {
  onClose.mockReset();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { headers: { 'Content-Type': 'application/json' } })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const nothing = () => {};
const WINDOWS: Array<[string, React.ReactElement, string | RegExp]> = [
  ['Nuevo conjunto', <ClonePermissionSetModal key="s" open onClose={onClose} onCreated={nothing} />, 'Nombre'],
  ['Nuevo grupo', <GroupFormModal key="g" takenKeys={[]} onClose={onClose} onCreated={nothing} />, 'Nombre'],
  ['Nuevo usuario', <NewUserModal key="u" open onClose={onClose} onInvited={nothing} onSavedWithoutEmail={nothing} />, 'Nombre y apellido'],
  ['Nueva casilla', <CreateMailboxModal key="m" onClose={onClose} onCreated={nothing} />, 'Nombre'],
  ['Nueva credencial', <CredentialModal key="c" editing={null} taken={[]} defaultToCustom onClose={onClose} onSaved={nothing} />, 'Nombre'],
  ['Agregar carpeta', <NewFolderWindow key="f" pending={false} onClose={onClose} onCreate={nothing} />, 'Nombre'],
  ['Agregar regla', <NewRuleWindow key="r" folders={[]} pending={false} onClose={onClose} onCreate={nothing} />, 'Nombre de la regla'],
];

const open = (window: React.ReactElement) => renderWithQuery(<ToastProvider>{window}</ToastProvider>);
const escape = () => fireEvent.keyDown(document, { key: 'Escape' });
const outside = () => fireEvent.click(screen.getByTestId('modal-shell-root'));

describe.each(WINDOWS)('«%s»', (title, window, label) => {
  const field = () => screen.getByLabelText(label) as HTMLInputElement;

  it('closes straight away with nothing typed', () => {
    open(window);
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([['Escape', escape], ['a click outside', outside]])('asks on %s with something typed, and keeps it', (_how, close) => {
    open(window);
    fireEvent.change(field(), { target: { value: 'Algo escrito' } });
    close();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Descartar cambios' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Seguir editando' }));
    expect(screen.getByRole('dialog', { name: title })).toBeTruthy();
    expect(field().value).toBe('Algo escrito');
    close();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
