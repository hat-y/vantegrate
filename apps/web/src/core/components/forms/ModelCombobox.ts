// ---------------------------------------------------------------------------
// ModelCombobox.ts — re-export of the comparator's ModelCombobox primitive
// under the canonical forms/ import path.
//
// The comparator's ModelCombobox is a typeahead single-select with ARIA
// combobox/listbox semantics. It is the only in-house combobox primitive in
// this codebase and the LookupField widget (kind: 'lookup' renderer) needs
// it. Re-exporting it from forms/ keeps new form widgets free to import it
// without reaching into the comparator submodule, and keeps the importer
// decoupled from any future comparator refactor.
//
// We do NOT wrap, augment, or re-define the API here. The behaviour is
// owned by the comparator implementation. Adding a re-export shim keeps
// the novel LookupField code path isolated from the comparator surface
// while sharing the implementation.
// ---------------------------------------------------------------------------

export { default } from '@/core/components/sellium/comparator/ModelCombobox';
