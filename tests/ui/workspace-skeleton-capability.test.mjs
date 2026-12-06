import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('imports workspaceSkeleton through the workspace-skeleton-v1 capability', () => {
  const ui = new URL('../../ui/', import.meta.url);
  const capability = 'capability=workspace-skeleton-v1';
  const violations = [];
  const files = readdirSync(ui, { recursive: true }).filter(file => file.endsWith('.js')).sort();

  for (const file of files) {
    const source = readFileSync(new URL(file, ui), 'utf8');
    const module = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);

    for (const statement of module.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const specifier = statement.moduleSpecifier.text;
      const [path] = specifier.split(/[?#]/);
      if (!path.endsWith('/workspace-kit.js') || specifier === `${path}?${capability}`) continue;

      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      if (bindings.elements.some(binding => (binding.propertyName ?? binding.name).text === 'workspaceSkeleton')) {
        violations.push(`ui/${file}: import workspaceSkeleton from ${path}?${capability}`);
      }
    }
  }

  expect(violations).toEqual([]);
});
