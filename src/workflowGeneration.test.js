import assert from 'node:assert/strict';
import test from 'node:test';

import {
    generateTargetTransitions,
    isOnresolveRule,
    replaceFieldReferences,
} from './workflowGeneration.js';

function scriptRule(script, appKey = 'com.onresolve.scriptrunner') {
    return {
        parameters: {
            appKey,
            configuration: { script },
        },
    };
}

test('replaceFieldReferences remplace les identifiants complets dans toute la configuration', () => {
    const configuration = {
        script: 'issue.customfield_100 == customfield_1000',
        nested: ['customfield_100', { value: 'prefix-customfield_100-suffix' }],
    };

    assert.deepEqual(
        replaceFieldReferences(configuration, [
            { sourceId: 'customfield_100', targetId: 'customfield_900' },
        ]),
        {
            script: 'issue.customfield_900 == customfield_1000',
            nested: ['customfield_900', { value: 'prefix-customfield_900-suffix' }],
        }
    );
});

test('isOnresolveRule reconnaît uniquement les règles ScriptRunner', () => {
    assert.equal(isOnresolveRule(scriptRule('return true')), true);
    assert.equal(isOnresolveRule(scriptRule('return true', 'com.example.other')), false);
    assert.equal(isOnresolveRule(null), false);
});

test('generateTargetTransitions fusionne les scripts sur la transition homonyme', () => {
    const source = [{
        id: '10',
        name: 'Terminer',
        actions: [scriptRule('issue.customfield_100')],
        validators: [scriptRule('customfield_100 != null')],
    }];
    const nativeTargetRule = scriptRule('native', 'com.example.native');
    const obsoleteTargetScript = scriptRule('obsolete');
    const target = [{
        id: '99',
        name: 'terminer',
        actions: [nativeTargetRule, obsoleteTargetScript],
        validators: [],
    }];

    const result = generateTargetTransitions(source, target, [
        { sourceId: 'customfield_100', targetId: 'customfield_900' },
    ]);

    assert.equal(result.generatedRuleCount, 2);
    assert.deepEqual(result.transitions[0].actions, [
        nativeTargetRule,
        scriptRule('issue.customfield_900'),
    ]);
    assert.deepEqual(result.transitions[0].validators, [
        scriptRule('customfield_900 != null'),
    ]);
    assert.deepEqual(target[0].actions, [nativeTargetRule, obsoleteTargetScript]);
});

test('generateTargetTransitions peut identifier une transition par son numéro', () => {
    const result = generateTargetTransitions(
        [{ id: '31', name: 'Nom source', conditions: [scriptRule('return true')] }],
        [{ id: 31, name: 'Nom cible', conditions: [] }],
        []
    );

    assert.equal(result.generatedRuleCount, 1);
    assert.equal(result.transitions[0].conditions.length, 1);
});

test('generateTargetTransitions refuse un champ utilisé sans correspondance cible', () => {
    assert.throws(
        () => generateTargetTransitions(
            [{ id: '1', name: 'Valider', actions: [scriptRule('customfield_404')] }],
            [{ id: '1', name: 'Valider', actions: [] }],
            [{ sourceId: 'customfield_404', targetId: null }]
        ),
        /Correspondance cible manquante.*customfield_404/
    );
});

test('generateTargetTransitions refuse une transition absente ou ambiguë', () => {
    assert.throws(
        () => generateTargetTransitions(
            [{ id: '1', name: 'Dupliquée', actions: [scriptRule('return true')] }],
            [
                { id: '2', name: 'Dupliquée', actions: [] },
                { id: '3', name: 'Dupliquée', actions: [] },
            ],
            []
        ),
        /transition cible unique/
    );
});
