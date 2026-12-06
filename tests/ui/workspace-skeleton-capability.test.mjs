import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('imports workspaceSkeleton through the workspace-skeleton-v1 capability', () => {
  const ui = new URL('../../ui/', import.meta.url);
  const capability = 'capability=workspace-skeleton-v1';
  const violations = [];

  for (const file of readdirSync(ui, { recursive: true }).filter(file => file.endsWith('.js')).sort()) {
    const source = readFileSync(new URL(file, ui), 'utf8');
    const module = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);

    for (const statement of module.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const [path, query] = statement.moduleSpecifier.text.split('?');
      if (!path.endsWith('/workspace-kit.js') || query === capability) continue;

      const bindings = statement.importClause?.namedBindings;
      if (!bindings) continue;
      const importsSkeleton = ts.isNamedImports(bindings)
        ? bindings.elements.some(binding => (binding.propertyName ?? binding.name).text === 'workspaceSkeleton')
        : /\bworkspaceSkeleton\b/.test(source);
      if (importsSkeleton) violations.push(`ui/${file}: import from ${path}?${capability}`);
    }
  }

  expect(violations).toEqual([]);
});
