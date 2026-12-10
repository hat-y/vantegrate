import { defineConfig, globalIgnores } from "eslint/config";
import localPlugin from "./eslint-plugin-local/index.js";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  // Tight override for test files: recognize the `_`-prefix convention
  // for intentionally-unused args / vars (e.g. Playwright `page` /
  // `context` fixtures in describe/it callbacks, stub callbacks whose
  // signature must match an interface but whose body ignores args).
  // Scoped to test globs only \xe2\x80\x94 production code keeps the strict rule.
  {
    files: [
      "**/__tests__/**",
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.spec.ts",
      "**/*.spec.tsx",
      "**/*.spec.js",
    ],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  // Architecture guard: core must not depend on custom (docs/architecture/02).
  // Covers static imports, re-exports and dynamic import() of `@/custom/**`
  // and relative paths that climb into `src/custom`.
  {
    files: ["src/core/**/*.ts", "src/core/**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"].map(
          (node) => ({
            selector: `${node}[source.value=/^(@\\/custom|(\\.\\.\\/)+custom)(\\/|$)/]`,
            message: "core must not import custom (T14). Move the dependency into core or invert it.",
          }),
        ),
        {
          selector: `CallExpression[callee.object.name="vi"][callee.property.name=/^(mock|doMock)$/][arguments.0.value=/^(@\\/custom|(\\.\\.\\/)+custom)(\\/|$)/]`,
          message: "core must not mock or depend on custom (T14).",
        },
      ],
    },
  },
  // T14 baseline — remove each entry as the file moves.
  {
    files: [
      "src/core/auth/__tests__/requireAppAccess.test.ts",
      "src/core/auth/requireAppAccess.ts",
      "src/core/components/__tests__/AppLauncher.navigation.test.tsx",
      "src/core/components/entity/BulkDelete.actions.ts",
      "src/core/components/entity/ColumnPicker.tsx",
      "src/core/components/entity/ColumnPickerTrigger.tsx",
      "src/core/components/entity/CreateEntityButton.tsx",
      "src/core/components/entity/DeleteEntityButton.actions.ts",
      "src/core/components/entity/EntityDetailContent.tsx",
      "src/core/components/entity/EntityDetailHeader.tsx",
      "src/core/components/entity/EntityDetailLayout.tsx",
      "src/core/components/entity/EntityDetailSidebar.tsx",
      "src/core/components/entity/EntityDetailTabs.tsx",
      "src/core/components/entity/EntityDetailView.tsx",
      "src/core/components/entity/EntityExtension.actions.ts",
      "src/core/components/entity/EntityExtension.tsx",
      "src/core/components/entity/EntityForm.actions.ts",
      "src/core/components/entity/EntityForm.tsx",
      "src/core/components/entity/EntityFormModal.tsx",
      "src/core/components/entity/EntityList.tsx",
      "src/core/components/entity/EntityListBulkTable.tsx",
      "src/core/components/entity/EntityListClient.tsx",
      "src/core/components/entity/EntityListRowActions.tsx",
      "src/core/components/entity/EntityListToolbar.tsx",
      "src/core/components/entity/EntityScreen.tsx",
      "src/core/components/entity/FieldRenderer.tsx",
      "src/core/components/entity/FieldView.tsx",
      "src/core/components/entity/FilterLookup.actions.ts",
      "src/core/components/entity/FilterPanel.tsx",
      "src/core/components/entity/FilterPanelTrigger.tsx",
      "src/core/components/entity/InlineEdit.actions.ts",
      "src/core/components/entity/InlineEditableFieldRow.tsx",
      "src/core/components/entity/OrderItemCreateButton.tsx",
      "src/core/components/entity/PermissionBoundary.tsx",
      "src/core/components/entity/PermissionProvider.tsx",
      "src/core/components/entity/RecycleBin.tsx",
      "src/core/components/entity/RelatedList.tsx",
      "src/core/components/entity/RelatedListCreateButton.tsx",
      "src/core/components/entity/RelatedListsPanel.tsx",
      "src/core/components/entity/RestoreEntityButton.actions.ts",
      "src/core/components/entity/ViewIndicator.tsx",
      "src/core/components/entity/__tests__/ColumnPicker.test.tsx",
      "src/core/components/entity/__tests__/EntityDetailLayout.test.tsx",
      "src/core/components/entity/__tests__/EntityForm.actions.fls.test.ts",
      "src/core/components/entity/__tests__/EntityForm.test.tsx",
      "src/core/components/entity/__tests__/EntityFormModal.test.tsx",
      "src/core/components/entity/__tests__/EntityList.columns.test.tsx",
      "src/core/components/entity/__tests__/EntityList.filterLookup.test.tsx",
      "src/core/components/entity/__tests__/EntityList.hydrate.test.tsx",
      "src/core/components/entity/__tests__/EntityList.sort-error.test.tsx",
      "src/core/components/entity/__tests__/EntityList.test.tsx",
      "src/core/components/entity/__tests__/EntityListRowActions.test.tsx",
      "src/core/components/entity/__tests__/EntityListToolbar.test.tsx",
      "src/core/components/entity/__tests__/EntityScreen.test.tsx",
      "src/core/components/entity/__tests__/FieldRenderer.test.tsx",
      "src/core/components/entity/__tests__/FieldView.test.tsx",
      "src/core/components/entity/__tests__/FilterPanel.lookupOptions.test.tsx",
      "src/core/components/entity/__tests__/FilterPanel.promotedCriteria.test.tsx",
      "src/core/components/entity/__tests__/InlineEdit.actions.test.ts",
      "src/core/components/entity/__tests__/InlineEditableFieldRow.test.tsx",
      "src/core/components/entity/__tests__/PermissionBoundary.test.tsx",
      "src/core/components/entity/__tests__/customObjectsClient.orderCreate.test.ts",
      "src/core/components/forms/FieldWidget.tsx",
      "src/core/components/forms/LookupField.tsx",
      "src/core/components/forms/__tests__/FieldWidget.placeholder.test.tsx",
      "src/core/components/forms/__tests__/FieldWidget.test.tsx",
      "src/core/components/forms/__tests__/LookupField.test.tsx",
      "src/core/lib/registry/__tests__/discoverRelatedLists.test.ts",
      "src/core/lib/registry/__tests__/fieldDefaults.test.ts",
      "src/core/lib/registry/__tests__/picklistLabels.test.ts",
      "src/core/lib/registry/__tests__/recordDisplayLabel.test.ts",
      "src/core/lib/registry/__tests__/relatedListValues.test.ts",
      "src/core/lib/registry/__tests__/sqlOrders.test.ts",
      "src/core/lib/registry/discoverRelatedLists.ts",
      "src/core/lib/registry/entityLabels.ts",
      "src/core/lib/registry/fieldDefaults.ts",
      "src/core/lib/registry/forms/formDataCoercion.ts",
      "src/core/lib/registry/loadRelatedLists.ts",
      "src/core/lib/registry/lookupTarget.ts",
      "src/core/lib/registry/objectLabels.ts",
      "src/core/lib/registry/picklistLabels.ts",
      "src/core/lib/registry/recordDisplayLabel.ts",
      "src/core/lib/registry/relatedListValues.ts",
      "src/core/lib/registry/relatedLists.types.ts",
      "src/core/lib/registry/sqlOrderHelpers.ts",
      "src/core/lib/registry/sqlOrders.ts",
      "src/core/modules/chat/components/AgentPersonalityControl.tsx",
      "src/core/modules/chat/components/AgentPersonalityFields.tsx",
      "src/core/modules/chat/components/ChannelAvatar.tsx",
      "src/core/modules/chat/components/ChannelGlyph.tsx",
      "src/core/modules/chat/components/ChatConsoleThreadView.tsx",
      "src/core/modules/chat/components/ChatDetailsDrawer.tsx",
      "src/core/modules/chat/components/ChatFilterPanelTrigger.tsx",
      "src/core/modules/chat/components/ChatInboxSidebar.tsx",
      "src/core/modules/chat/components/ChatThreadHeader.tsx",
      "src/core/modules/chat/components/__tests__/AgentPersonalityControl.test.tsx",
      "src/core/modules/chat/lib/__tests__/conversationFilterMatch.test.ts",
      "src/core/modules/chat/lib/conversationFilterCatalog.ts",
      "src/core/modules/chat/lib/conversationFilterMatch.ts",
      "src/core/navigation/__tests__/categoriesPermissions.test.ts",
      "src/core/registry/registry.custom.ts",
    ],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    files: ["src/**/*.tsx", "src/**/*.ts"],
    plugins: { local: localPlugin },
    rules: {
      "local/modal-description-required": "error",
    },
  },
]);

export default eslintConfig;
