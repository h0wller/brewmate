import fixtures from './fixtures.json' with { type: 'json' };
import registry from './registry.json' with { type: 'json' };
import { evaluateSyntheticKnowledgeFixture, validateKnowledgeRegistry } from './knowledgeCore.ts';
export { fixtures };
export function fixtureReport() { validateKnowledgeRegistry(registry); const results = fixtures.cases.map(item => { const { message: _message, ...decision } = evaluateSyntheticKnowledgeFixture(item.input, item.trustedAdapter); if (JSON.stringify(decision) !== JSON.stringify(item.expect))
    throw new Error(`fixture ${item.name}: ${JSON.stringify(decision)} != ${JSON.stringify(item.expect)}`); return { case: item.name, ...decision }; }); const invalidResults = fixtures.invalidCases.map(item => { let rejected = false; try {
    evaluateSyntheticKnowledgeFixture(item.input, item.trustedAdapter);
}
catch (error) {
    rejected = error instanceof Error && error.message.includes(item.expectError);
} if (!rejected)
    throw new Error(`malformed fixture not rejected as expected: ${item.name}`); return { case: item.name, rejected: true }; }); for (const r of registry.rules) {
    if (!results.some(x => x.case === r.benchmark && x.ruleId === r.id))
        throw new Error(`rule benchmark unwitnessed ${r.id}`);
} return { registryVersion: registry.registryVersion, rules: registry.rules.length, validPassed: results.length, malformedRejected: invalidResults.length, results, invalidResults }; }
