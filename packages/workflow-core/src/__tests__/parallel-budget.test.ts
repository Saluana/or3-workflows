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

const workflow: WorkflowData = {
    meta: { version: '2.0.0', name: 'parallel' },
    nodes: [
        { id: 'start', type: 'start', position, data: { label: 'Start' } },
        {
            id: 'parallel', type: 'parallel', position,
            data: {
                label: 'Parallel',
                branches: ['left', 'right'].map((id) => ({
                    id, label: id, model: 'test/' + id,
                })),
            },
        },
    ],
    edges: [{ id: 'in', source: 'start', target: 'parallel' }],
};

it.each([{ maxSteps: 0 }, { maxTokens: 2 }])(
    'pauses the workflow when a parallel branch hits %j',
    async (stopPolicy) => {
        const provider: LLMProvider = {
            chat: async () => ({
                content: 'ok',
                finishReason: 'stop',
                usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
            }),
            getModelCapabilities: async () => null,
        };
        const adapter = new OpenRouterExecutionAdapter(provider, { stopPolicy });
        const result = await adapter.execute(workflow, { text: 'go' }, callbacks);

        expect(result.success).toBe(false);
        expect(result.pause?.type).toBe('budget');
        expect(result.executionOrder).toEqual(['start']);
    }
);

it('still collects partial output for an ordinary branch failure', async () => {
    const provider: LLMProvider = {
        async chat(model) {
            if (model === 'test/right') throw new Error('unavailable');
            return { content: 'left result', finishReason: 'stop' };
        },
        getModelCapabilities: async () => null,
    };
    const result = await new OpenRouterExecutionAdapter(provider).execute(
        workflow, { text: 'go' }, callbacks
    );

    expect(result.success, result.error?.message).toBe(true);
    expect(result.output).toContain('left result');
    expect(result.output).toContain('unavailable');
});
