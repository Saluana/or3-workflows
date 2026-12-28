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
                customEvaluator: 'qualityCheck',
                maxIterations: 3,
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

it.each([false, true])('requires the named loop evaluator (registered = %s)', async (registered) => {
    let bodyCalls = 0;
    const provider: LLMProvider = {
        async chat() {
            bodyCalls++;
            return { content: 'revised', finishReason: 'stop' };
        },
        getModelCapabilities: async () => null,
    };
    const adapter = new OpenRouterExecutionAdapter(provider, {
        customEvaluators: registered
            ? { qualityCheck: (_context, state) => state.iteration === 0 }
            : {},
        maxRetries: 0,
    });
    const result = await adapter.execute(workflow, { text: 'draft' }, callbacks);

    expect(bodyCalls).toBe(registered ? 1 : 0);
    expect(result.success).toBe(registered);
    if (registered) expect(result.output).toBe('revised');
    else expect(result.error?.message).toContain('qualityCheck');
});
