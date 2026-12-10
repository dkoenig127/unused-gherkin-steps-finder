import fs from 'node:fs';
import path from 'node:path';

import fg from 'fast-glob';
import ts from 'typescript';

import {
  AstBuilder,
  GherkinClassicTokenMatcher,
  Parser,
} from '@cucumber/gherkin';

import { IdGenerator } from '@cucumber/messages';

import {
  CucumberExpression,
  ParameterType,
  ParameterTypeRegistry,
} from '@cucumber/cucumber-expressions';

// ============================================================
// Configuration
// ============================================================

const CONFIG = {
  featurePatterns: ['**/*.feature'],

  stepPatterns: [
    '**/*.steps.ts',
    '**/*.step.ts',
    '**/step-definitions/**/*.ts',
    '**/steps/**/*.ts',
  ],

  ignore: [
    '**/node_modules/**',
    '**/dist/**',
    '**/build/**',
    '**/coverage/**',
    '**/*.d.ts',
  ],

  failOnUnused: process.argv.includes('--fail-on-unused'),
};

// Register custom Cucumber parameter types here.
// Use the same names and regular expressions as in your project.
//
// Example:
// const CUSTOM_PARAMETERS = [
//   { name: 'color', regexp: 'red|green|blue' },
// ];

const CUSTOM_PARAMETERS: Array<{
  name: string;
  regexp: string;
}> = [];

// ============================================================
// Types
// ============================================================

type StepDefinition = {
  keyword: string;
  expression: string;
  file: string;
  line: number;
};

type FeatureStep = {
  text: string;
};

type ScanResult = {
  definitions: StepDefinition[];
  dynamicDefinitions: string[];
};

// ============================================================
// Helpers
// ============================================================

function location(file: string, line: number): string {
  return `${file}:${line}`;
}

function createRegistry(): ParameterTypeRegistry {
  const registry = new ParameterTypeRegistry();

  for (const parameter of CUSTOM_PARAMETERS) {
    registry.defineParameterType(
      new ParameterType(
        parameter.name,
        parameter.regexp,
        String,
        (value: string) => value,
        false,
        false,
      ),
    );
  }

  return registry;
}

// ============================================================
// Read feature files
// ============================================================

function expandText(
  text: string,
  values: Record<string, string>,
): string {
  return text.replace(
    /<([^>]+)>/g,
    (original, key: string) => values[key] ?? original,
  );
}

function readFeatureSteps(file: string): FeatureStep[] {
  const source = fs.readFileSync(file, 'utf8');

  const parser = new Parser(
    new AstBuilder(IdGenerator.incrementing()),
    new GherkinClassicTokenMatcher(),
  );

  const document = parser.parse(source);
  const result: FeatureStep[] = [];

  const feature = document.feature;

  if (!feature) {
    return result;
  }

  // The Gherkin AST contains both scenarios and backgrounds.
  // Scenario outlines are expanded using their example rows.

  function visitChildren(
    children: typeof feature.children,
  ): void {
    for (const child of children) {
      if (child.background) {
        for (const step of child.background.steps) {
          result.push({ text: step.text });
        }
      }

      if (child.scenario) {
        const scenario = child.scenario;

        if (scenario.examples.length === 0) {
          for (const step of scenario.steps) {
            result.push({ text: step.text });
          }

          continue;
        }

        for (const examples of scenario.examples) {
          const headers =
            examples.tableHeader?.cells.map(
              cell => cell.value,
            ) ?? [];

          for (const row of examples.tableBody) {
            const values: Record<string, string> = {};

            headers.forEach((header, index) => {
              values[header] =
                row.cells[index]?.value ?? '';
            });

            for (const step of scenario.steps) {
              result.push({
                text: expandText(step.text, values),
              });
            }
          }
        }
      }

      if (child.rule) {
        visitChildren(child.rule.children);
      }
    }
  }

  visitChildren(feature.children);

  return result;
}

// ============================================================
// Read TypeScript step definitions
// ============================================================

function readStepDefinitions(file: string): ScanResult {
  const source = fs.readFileSync(file, 'utf8');

  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  const definitions: StepDefinition[] = [];
  const dynamicDefinitions: string[] = [];

  function visit(node: ts.Node): void {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ['Given', 'When', 'Then'].includes(
        node.expression.text,
      )
    ) {
      const keyword = node.expression.text;
      const firstArgument = node.arguments[0];

      const line =
        sourceFile.getLineAndCharacterOfPosition(
          node.getStart(sourceFile),
        ).line + 1;

      if (
        firstArgument &&
        (ts.isStringLiteral(firstArgument) ||
          ts.isNoSubstitutionTemplateLiteral(firstArgument))
      ) {
        definitions.push({
          keyword,
          expression: firstArgument.text,
          file,
          line,
        });
      } else {
        dynamicDefinitions.push(location(file, line));
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  return { definitions, dynamicDefinitions };
}

// ============================================================
// Match Cucumber Expressions
// ============================================================

function matches(
  expression: string,
  stepText: string,
  registry: ParameterTypeRegistry,
): boolean {
  const cucumberExpression = new CucumberExpression(
    expression,
    registry,
  );

  return cucumberExpression.match(stepText) !== null;
}

// ============================================================
// Main
// ============================================================

async function main(): Promise<void> {
  const featureFiles = await fg(CONFIG.featurePatterns, {
    ignore: CONFIG.ignore,
    onlyFiles: true,
    unique: true,
  });

  const stepFiles = await fg(CONFIG.stepPatterns, {
    ignore: CONFIG.ignore,
    onlyFiles: true,
    unique: true,
  });

  if (featureFiles.length === 0) {
    throw new Error('Keine .feature-Dateien gefunden.');
  }

  if (stepFiles.length === 0) {
    throw new Error('Keine Step-Definitions gefunden.');
  }

  console.log('\nChecking unused Cucumber steps...\n');

  const featureSteps: FeatureStep[] = [];

  for (const file of featureFiles) {
    featureSteps.push(...readFeatureSteps(file));
  }

  const definitions: StepDefinition[] = [];
  const warnings: string[] = [];

  for (const file of stepFiles) {
    const result = readStepDefinitions(file);

    definitions.push(...result.definitions);

    for (const dynamic of result.dynamicDefinitions) {
      warnings.push(
        `Dynamische Step-Definition: ${dynamic}`,
      );
    }
  }

  const registry = createRegistry();

  const unused: StepDefinition[] = [];
  let matchedCount = 0;

  for (const definition of definitions) {
    let used = false;
    let uncertain = false;

    for (const step of featureSteps) {
      try {
        if (
          matches(
            definition.expression,
            step.text,
            registry,
          )
        ) {
          used = true;
          break;
        }
      } catch {
        uncertain = true;
        break;
      }
    }

    if (uncertain) {
      warnings.push(
        `Expression nicht prüfbar: ` +
        `${location(definition.file, definition.line)} ` +
        `"${definition.expression}"`,
      );
      continue;
    }

    if (used) {
      matchedCount++;
    } else {
      unused.push(definition);
    }
  }

  // ==========================================================
  // Report
  // ==========================================================

  console.log(`Feature files:     ${featureFiles.length}`);
  console.log(`Step files:        ${stepFiles.length}`);
  console.log(`Feature steps:     ${featureSteps.length}`);
  console.log(`Step definitions:  ${definitions.length}`);
  console.log(`Used definitions:  ${matchedCount}`);
  console.log(`Unused definitions:${unused.length}`);

  if (unused.length > 0) {
    console.log('\nUnused step definitions:\n');

    for (const definition of unused) {
      console.log(
        `${location(definition.file, definition.line)}`,
      );

      console.log(
        `  ${definition.keyword}("${definition.expression}")`,
      );

      console.log();
    }
  } else {
    console.log('\nNo unused step definitions found.');
  }

  if (warnings.length > 0) {
    console.log('\nWarnings:\n');

    for (const warning of warnings) {
      console.warn(`  ${warning}`);
    }
  }

  if (CONFIG.failOnUnused && unused.length > 0) {
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 2;
});
