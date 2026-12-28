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

it.each([
    ['42', 'valid'],
    ['"wrong type"', 'invalid'],
])('routes %s only to the %s output of schema validation', async (text, target) => {
    const validation: SchemaValidationNodeData = {
        label: 'Validate',
        spec: {
            schemaId: 'quantity',
            schemaVersion: 1,
            jsonSchema: { type: 'number' },
            strict: true,
        },
        onInvalid: 'route',
    };
    const workflow: WorkflowData = {
        meta: { version: '2.0.0', name: 'validation routes' },
        nodes: [
            { id: 'start', type: 'start', position, data: { label: 'Start' } },
            {
                id: 'validate', type: 'schemaValidation', position,
                data: validation,
            },
            ...['valid', 'invalid'].map((id) => ({
                id, type: 'agent', position,
                data: { label: id, model: 'test/model', prompt: id },
            })),
        ],
        edges: [
            { id: 'in', source: 'start', target: 'validate' },
            { id: 'valid', source: 'validate', target: 'valid' },
            {
                id: 'invalid', source: 'validate', target: 'invalid',
                sourceHandle: 'invalid',
            },
        ],
    };
    const provider: LLMProvider = {
        chat: async () => ({ content: 'processed', finishReason: 'stop' }),
        getModelCapabilities: async () => null,
    };
    const result = await new OpenRouterExecutionAdapter(provider).execute(
        workflow, { text }, callbacks
    );

    expect(result.success, result.error?.message).toBe(true);
    expect(result.executionOrder).toEqual(['start', 'validate', target]);
});
