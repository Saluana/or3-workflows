import { expect, it } from 'vitest';
import {
    OpenRouterExecutionAdapter,
    type ExecutionCallbacks,
    type LLMProvider,
    type SchemaValidationNodeData,
    type WorkflowData,
} from '../index';

const callbacks: ExecutionCallbacks = {
    onNodeStart: () => {},
    onNodeFinish: () => {},
    onNodeError: () => {},
    onToken: () => {},
};

const position = { x: 0, y: 0 };

function validator(id: string, schema: Record<string, unknown>) {
    const data: SchemaValidationNodeData = {
        label: id,
        spec: { schemaId: id, schemaVersion: 1, jsonSchema: schema, strict: true },
    };
    return { id, type: 'schemaValidation', position, data };
}

const provider: LLMProvider = {
    chat: async () => { throw new Error('Unexpected model call'); },
    getModelCapabilities: async () => null,
};

it.each([
    { mode: 'json', key: 'answer' },
    { mode: 'template', template: '{"answer":"{{source}}"}' },
    { mode: 'pick' },
])('validates the result of a $mode mapping on a typed edge', async (inputMapping) => {
    const wrapped = inputMapping.mode !== 'pick';
    const workflow: WorkflowData = {
        meta: { version: '2.0.0', name: 'typed edges' },
        nodes: [
            { id: 'start', type: 'start', position, data: { label: 'Start' } },
            validator('source', { type: 'string' }),
            validator('target', wrapped ? {
                type: 'object',
                properties: { answer: { type: 'string' } },
                required: ['answer'],
            } : { type: 'string' }),
        ],
        edges: [
            { id: 'in', source: 'start', target: 'source' },
            { id: 'map', source: 'source', target: 'target', data: { inputMapping } },
        ],
    };
    const result = await new OpenRouterExecutionAdapter(provider, {
        maxRetries: 0,
    }).execute(workflow, { text: '"sample"' }, callbacks);

    expect(result.success, result.error?.message).toBe(true);
    expect(result.output).toBe(wrapped ? '{"answer":"sample"}' : 'sample');
});
