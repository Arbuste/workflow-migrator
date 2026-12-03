import {
    getFieldMappingsForGeneration,
    getWorkflowsByIds,
    getWorkflowsFromDb,
    saveGeneratedTargetWorkflow,
} from './database';
import { callDistantSite, getActiveConnection } from './utilities';
import { generateTargetTransitions, isOnresolveRule } from './workflowGeneration';

export function hasOnresolveElement(workflow) {
    const transitions = Array.isArray(workflow?.transitions) ? workflow.transitions : [];

    // Jira expose les post-fonctions dans actions, et les autres scripts dans
    // validators ou conditions selon le type de règle configuré.
    return transitions.some((transition) => ['actions', 'validators', 'conditions']
        .some((containerKey) => (transition[containerKey] || []).some(isOnresolveRule)));
}

function buildTargetWorkflowUrl(connectionUrl, workflowName) {
    const url = new URL(connectionUrl);
    url.searchParams.set('resourceType', 'workflow');
    url.searchParams.set('name', workflowName);
    return url.toString();
}

async function getTargetWorkflow(connectionUrl, workflowName) {
    const response = await callDistantSite(
        buildTargetWorkflowUrl(connectionUrl, workflowName),
        'GET'
    );
    const responseBody = await response.text();

    if (!response.ok) {
        let message = responseBody;
        try {
            message = JSON.parse(responseBody).error || responseBody;
        } catch (error) {
            // Le corps peut être du texte brut ; il reste alors le meilleur diagnostic disponible.
        }
        throw new Error(message || `Le site cible a répondu avec le statut ${response.status}.`);
    }

    return JSON.parse(responseBody);
}

export async function generateTargetWorkflows({ payload }) {
    const workflowIds = payload?.workflowIds;
    if (!Array.isArray(workflowIds) || workflowIds.length === 0) {
        throw new Error('Sélectionnez au moins un workflow à générer.');
    }

    const connectionUrl = await getActiveConnection();
    if (!connectionUrl) {
        throw new Error("Aucun site cible n'est configuré comme actif.");
    }

    const [sourceWorkflows, fieldMappings] = await Promise.all([
        getWorkflowsByIds([...new Set(workflowIds.map(String))]),
        getFieldMappingsForGeneration(),
    ]);

    if (sourceWorkflows.length !== new Set(workflowIds.map(String)).size) {
        throw new Error('Un ou plusieurs workflows sélectionnés sont introuvables.');
    }

    const generated = [];
    const failures = [];

    // Chaque workflow est isolé : une cible absente ne doit pas empêcher la
    // génération des autres workflows sélectionnés.
    for (const sourceWorkflow of sourceWorkflows) {
        try {
            const targetWorkflow = await getTargetWorkflow(
                connectionUrl,
                sourceWorkflow.workflow_name
            );
            const sourceTransitions = JSON.parse(sourceWorkflow.workflow_transitions_source);
            const generation = generateTargetTransitions(
                sourceTransitions,
                targetWorkflow.transitions,
                fieldMappings
            );

            await saveGeneratedTargetWorkflow(
                sourceWorkflow.workflow_id_a,
                targetWorkflow.id,
                generation.transitions
            );
            generated.push({
                id: sourceWorkflow.workflow_id_a,
                name: sourceWorkflow.workflow_name,
                generatedRuleCount: generation.generatedRuleCount,
            });
        } catch (error) {
            console.error(`Échec de génération pour ${sourceWorkflow.workflow_name}`, error);
            failures.push({
                id: sourceWorkflow.workflow_id_a,
                name: sourceWorkflow.workflow_name,
                error: error.message,
            });
        }
    }

    return { generated, failures };
}

export async function getWorkflows() {
    try {
      return await getWorkflowsFromDb();
    } catch (error) {
        console.error("Erreur lors de la récupération des workflows", error);
        throw new Error("Impossible de récupérer les workflows.");
    }
}