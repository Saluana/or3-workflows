import { expect, it } from 'vitest';
import {
    OpenRouterExecutionAdapter,
    type ExecutionCallbacks,
    type LLMProvider,
    type WorkflowData,
} from '../index';

const callbacks: ExecutionCallbacks = {
    onNodeStart: () => {},
    onNodeFinish: () => {},
    onNodeError: () => {},
    onToken: () => {},
};

const position = { x: 0, y: 0 };

const start = { id: 'start', type: 'start', position, data: { label: 'Start' } };
const agent = (id: string) => ({
    id, type: 'agent', position,
    data: { label: id, prompt: id, model: 'test/' + id },
});

const workflow: WorkflowData = {
    meta: { version: '2.0.0', name: 'loop' },
    nodes: [
        start,
        {
            id: 'loop', type: 'whileLoop', position,
            data: {
                label: 'Loop',
                conditionPrompt: 'Does the document need another revision?',
                conditionModel: 'test/condition',
                maxIterations: 1,
                onMaxIterations: 'continue',
            },
        },
        agent('body'),
    ],
    edges: [
        { id: 'in', source: 'start', target: 'loop' },
        { id: 'body', source: 'loop', target: 'body', sourceHandle: 'body' },
    ],
};

it.each([
    ['do not continue', false, 0],
    ['undone', false, 0],
    ['continue or done', false, 0],
    ['  DONE  ', true, 0],
    ['Continue', true, 1],
] as const)('interprets loop decision "%s" as a complete command', async (decision, valid, count) => {
    let bodyCalls = 0;
    const provider: LLMProvider = {
        async chat(model) {
            if (model === 'test/body') bodyCalls++;
            return { content: decision, finishReason: 'stop' };
        },
        getModelCapabilities: async () => null,
    };
    const result = await new OpenRouterExecutionAdapter(provider, {
        maxRetries: 0,
    }).execute(workflow, { text: 'draft' }, callbacks);

    expect(result.success).toBe(valid);
    if (!valid) expect(result.error?.message).toContain('While loop condition');
    expect(bodyCalls).toBe(count);
});
