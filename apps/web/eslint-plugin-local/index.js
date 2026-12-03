// ---------------------------------------------------------------------------
// eslint-plugin-local/index.js — local ESLint plugin (Q4 resolution).
//
// First custom ESLint rule in the project. Enforces the modal-description
// contract per spec §3.4 / design §4.4: every JSX usage of <Modal>,
// <EntityFormModal>, or <ConfirmDialog> must include a `description` prop
// OR carry a `// modal-no-description: <reason>` annotation.
//
// Surface:
//   - rule name: 'modal-description-required' (consumers enable as
//                'local/modal-description-required' per ESLint naming).
// ---------------------------------------------------------------------------

const FORBIDDEN_NAMES = new Set(['Modal', 'EntityFormModal', 'ConfirmDialog']);

const modalDescriptionRequired = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Modal/EntityFormModal/ConfirmDialog JSX usages must include a `description` prop unless the file carries a `// modal-no-description: <reason>` annotation.',
    },
    schema: [],
    messages: {
      missing:
        'Modal-like component <{{name}}> is missing a `description` prop. Add `description="..."` or annotate the file with `// modal-no-description: <reason>`.',
    },
  },

  create(context) {
    const sourceCode = context.sourceCode || context.getSourceCode();

    // Detect an annotation once per file (cheap).
    const fileText = sourceCode.getText();
    const hasFileAnnotation = /modal-no-description\s*:/i.test(fileText);

    function getTagName(node) {
      const name = node.name;
      if (!name) return null;
      if (name.type === 'JSXIdentifier') return name.name;
      if (name.type === 'JSXMemberExpression') {
        // <Foo.Bar> — only treat the leaf for now.
        return name.property && name.property.name;
      }
      return null;
    }

    return {
      JSXOpeningElement(node) {
        const tagName = getTagName(node);
        if (!tagName || !FORBIDDEN_NAMES.has(tagName)) return;

        const hasDescriptionAttr = (node.attributes || []).some(
          (attr) =>
            attr.type === 'JSXAttribute' &&
            attr.name &&
            attr.name.name === 'description',
        );
        if (hasDescriptionAttr) return;
        if (hasFileAnnotation) return;

        context.report({
          node,
          messageId: 'missing',
          data: { name: tagName },
        });
      },
    };
  },
};

const plugin = {
  meta: {
    name: 'eslint-plugin-local',
    version: '0.1.0',
  },
  rules: {
    'modal-description-required': modalDescriptionRequired,
  },
};

export default plugin;