import api, { route } from '@forge/api';

async function getResponseError(response) {
    const body = await response.text();
    return body || `Erreur Jira (${response.status}).`;
}

export async function searchFields() {
    try {
        console.log('je vais chercer les champs sur site b');
        const responseFields = await api.asApp().requestJira(route`/rest/api/3/field`);
        console.log('j\'ai fini de chercher les champs');
        return await responseFields.json();
    } catch (error) {
        console.log(error.message);
    }
}

export async function receiveData(request) {
  try {
    const { method, queryParameters = {} } = request;
    if (!('resourceType' in queryParameters)) {
        return { statusCode: 400, body: JSON.stringify({ error: "Aucune ressource ciblée." }) };
    }
    const resourceType = queryParameters.resourceType[0];

    if (resourceType === 'workflow') {
        if (method !== 'GET') {
            return { statusCode: 405, body: JSON.stringify({ error: "Méthode non autorisée." }) };
        }

        const workflowName = queryParameters.name?.[0];
        if (!workflowName) {
            return { statusCode: 400, body: JSON.stringify({ error: "Le nom du workflow est requis." }) };
        }

        const response = await api.asApp().requestJira(
            route`/rest/api/3/workflows/search?workflowName=${workflowName}&expand=values.transitions&maxResults=2`
        );
        if (!response.ok) {
            return { statusCode: response.status, body: JSON.stringify({ error: await getResponseError(response) }) };
        }

        const data = await response.json();
        const exactMatches = (data.values || []).filter((workflow) => workflow.name === workflowName);
        if (exactMatches.length === 0) {
            return { statusCode: 404, body: JSON.stringify({ error: `Workflow cible introuvable : ${workflowName}.` }) };
        }
        if (exactMatches.length > 1) {
            return { statusCode: 409, body: JSON.stringify({ error: `Plusieurs workflows cibles portent le nom ${workflowName}.` }) };
        }

        const workflow = exactMatches[0];
        return {
            statusCode: 200,
            headers: { 'Content-Type': ['application/json'] },
            body: JSON.stringify({
                id: workflow.id,
                name: workflow.name,
                transitions: workflow.transitions || [],
            }),
        };
    } else if (resourceType === 'field') {
        if (method === 'GET') {
            const fields = await searchFields();
            return { statusCode: 200, body: JSON.stringify(fields) };
        }
    }

    return { statusCode: 404, body: JSON.stringify({ error: "Ressource inconnue." }) };

  } catch (error) {
    console.error("Erreur lors de la réception des données :", error);
    return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
  }
}