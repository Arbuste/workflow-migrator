const ONRESOLVE_APP_KEY_FRAGMENT = 'com.onresolve';
const SCRIPT_CONTAINER_KEYS = ['actions', 'validators', 'conditions'];

// Une règle ScriptRunner Cloud est identifiable par l'appKey fourni par Jira.
// La vérification est volontairement insensible à la casse afin de tolérer les
// variations historiques de données renvoyées par l'API.
export function isOnresolveRule(rule) {
    const appKey = rule?.parameters?.appKey;
    return typeof appKey === 'string'
        && appKey.toLowerCase().includes(ONRESOLVE_APP_KEY_FRAGMENT);
}

function escapeRegularExpression(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Remplace uniquement un identifiant complet. Cette frontière évite par
// exemple que customfield_100 ne modifie accidentellement customfield_1000.
function replaceFieldId(value, sourceId, targetId) {
    const escapedSourceId = escapeRegularExpression(sourceId);
    const identifierBoundary = '[A-Za-z0-9_]';
    const expression = new RegExp(
        `(^|[^${identifierBoundary.slice(1, -1)}])(${escapedSourceId})(?=$|[^${identifierBoundary.slice(1, -1)}])`,
        'g'
    );

    return value.replace(expression, (match, prefix) => `${prefix}${targetId}`);
}

// Les configurations ScriptRunner peuvent contenir des scripts à plusieurs
// niveaux (objets, tableaux et chaînes JSON). Un parcours récursif garantit
// que chaque mention d'un champ est convertie sans supposer un format précis.
export function replaceFieldReferences(value, fieldMappings) {
    if (typeof value === 'string') {
        return fieldMappings.reduce(
            (result, mapping) => replaceFieldId(result, mapping.sourceId, mapping.targetId),
            value
        );
    }

    if (Array.isArray(value)) {
        return value.map((item) => replaceFieldReferences(item, fieldMappings));
    }

    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [
                key,
                replaceFieldReferences(item, fieldMappings),
            ])
        );
    }

    return value;
}

function containsFieldId(value, fieldId) {
    if (typeof value === 'string') {
        return replaceFieldId(value, fieldId, '__FIELD_REFERENCE__') !== value;
    }
    if (Array.isArray(value)) {
        return value.some((item) => containsFieldId(item, fieldId));
    }
    if (value && typeof value === 'object') {
        return Object.values(value).some((item) => containsFieldId(item, fieldId));
    }
    return false;
}

function transitionMatches(sourceTransition, targetTransition) {
    const sourceId = sourceTransition?.id;
    const targetId = targetTransition?.id;
    if (sourceId !== undefined && targetId !== undefined && String(sourceId) === String(targetId)) {
        return true;
    }

    const sourceName = sourceTransition?.name;
    const targetName = targetTransition?.name;
    return typeof sourceName === 'string'
        && typeof targetName === 'string'
        && sourceName.trim().toLocaleLowerCase() === targetName.trim().toLocaleLowerCase();
}

function getTransitionLabel(transition) {
    return transition?.name || transition?.id || 'transition inconnue';
}

function getOnresolveRules(transition, containerKey) {
    const rules = transition?.[containerKey];
    return Array.isArray(rules) ? rules.filter(isOnresolveRule) : [];
}

function mergeRules(targetRules, sourceRules, fieldMappings) {
    const preservedRules = (Array.isArray(targetRules) ? targetRules : []).filter(
        (rule) => !isOnresolveRule(rule)
    );
    const generatedRules = sourceRules.map((rule) => replaceFieldReferences(rule, fieldMappings));
    return [...preservedRules, ...generatedRules];
}

// Produit une copie du workflow cible. Les règles non-ScriptRunner déjà
// présentes sont conservées et les règles ScriptRunner sont remplacées par
// leurs versions générées depuis la source.
export function generateTargetTransitions(sourceTransitions, targetTransitions, fieldMappings) {
    if (!Array.isArray(sourceTransitions) || !Array.isArray(targetTransitions)) {
        throw new Error('Les transitions source et cible doivent être des tableaux.');
    }

    const usableMappings = (fieldMappings || [])
        .filter((mapping) => mapping?.sourceId && mapping?.targetId)
        .map((mapping) => ({
            sourceId: String(mapping.sourceId),
            targetId: String(mapping.targetId),
        }))
        .sort((left, right) => right.sourceId.length - left.sourceId.length);

    const generatedTransitions = targetTransitions.map((transition) => ({ ...transition }));
    const unmatchedTransitions = [];
    let generatedRuleCount = 0;

    for (const sourceTransition of sourceTransitions) {
        const sourceRules = Object.fromEntries(
            SCRIPT_CONTAINER_KEYS.map((key) => [key, getOnresolveRules(sourceTransition, key)])
        );
        const sourceRuleCount = Object.values(sourceRules).reduce(
            (total, rules) => total + rules.length,
            0
        );

        if (sourceRuleCount === 0) {
            continue;
        }

        const missingFieldIds = (fieldMappings || [])
            .filter((mapping) => mapping?.sourceId && !mapping?.targetId)
            .map((mapping) => String(mapping.sourceId))
            .filter((sourceId) => containsFieldId(sourceRules, sourceId));
        if (missingFieldIds.length > 0) {
            throw new Error(
                `Correspondance cible manquante pour : ${missingFieldIds.join(', ')}.`
            );
        }

        const matchingIndexes = generatedTransitions
            .map((targetTransition, index) => transitionMatches(sourceTransition, targetTransition) ? index : -1)
            .filter((index) => index >= 0);

        if (matchingIndexes.length !== 1) {
            unmatchedTransitions.push(getTransitionLabel(sourceTransition));
            continue;
        }

        const targetIndex = matchingIndexes[0];
        const generatedTransition = { ...generatedTransitions[targetIndex] };
        for (const containerKey of SCRIPT_CONTAINER_KEYS) {
            if (sourceRules[containerKey].length > 0) {
                generatedTransition[containerKey] = mergeRules(
                    generatedTransition[containerKey],
                    sourceRules[containerKey],
                    usableMappings
                );
                generatedRuleCount += sourceRules[containerKey].length;
            }
        }
        generatedTransitions[targetIndex] = generatedTransition;
    }

    if (unmatchedTransitions.length > 0) {
        throw new Error(
            `Impossible d'identifier une transition cible unique pour : ${unmatchedTransitions.join(', ')}.`
        );
    }

    return {
        transitions: generatedTransitions,
        generatedRuleCount,
    };
}
