Das script durchsucht .feature-Dateien und ermittelt, welche Step-Definitionen nicht mehr verwendet werden.

Die Analyse berücksichtigt:

Given, When und Then
Cucumber Expressions wie {int}, {string} und {word}
Scenario Outline mit Examples
Background und Rule
Mehrzeilige TypeScript-Step-Definitionen
Dateinamen und Zeilennummern für IntelliJ
Einen optionalen CI-Modus

Wichtig: Bei dynamischen Expressions oder unbekannten benutzerdefinierten Parametertypen meldet das Skript eine Warnung, statt möglicherweise verwendete Steps fälschlicherweise als unbenutzt einzustufen.

## Installation

Führe im Projektverzeichnis aus:
npm install --save-dev \
  typescript \
  tsx \
  fast-glob \
  @cucumber/gherkin \
  @cucumber/messages \
  @cucumber/cucumber-expressions

## Integration in package.json

{
  "scripts": {
    "check:unused-steps": "tsx scripts/check-unused-steps.ts",
    "check:unused-steps:ci": "tsx scripts/check-unused-steps.ts --fail-on-unused"
  }
}

## Ausführung 

npm run check:unused-steps
Beispielausgabe
Checking unused Cucumber steps...
 
Feature files:     42
Step files:        18
Feature steps:     315
Step definitions:  87
Used definitions:  82
Unused definitions:5
 
Unused step definitions:
 
tests/steps/login.steps.ts:24
  Given("the user is logged out")
 
tests/steps/customer.steps.ts:67
  When("the customer is deleted")

## CI-Integration

## Exit-Codes:

Code	Bedeutung
0	Keine unbenutzten Steps gefunden
1	Unbenutzte Steps gefunden
2	Fehler bei der Analyse
