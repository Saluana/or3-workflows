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
    meta: { version: '2.0.0', name: 'fanout' },
    nodes: [start, agent('a'), agent('b')],
    edges: [
        { id: 'a', source: 'start', target: 'a' },
        { id: 'b', source: 'start', target: 'b' },
    ],
};

it.each([1, 2])('limits concurrent model starts to %i steps', async (maxSteps) => {
    let calls = 0;
    const provider: LLMProvider = {
        async chat() {
            calls++;
            await Promise.resolve();
            return { content: 'done', finishReason: 'stop' };
        },
        getModelCapabilities: async () => null,
    };
    const adapter = new OpenRouterExecutionAdapter(provider, {
        stopPolicy: { maxSteps },
    });
    const result = await adapter.execute(workflow, { text: 'go' }, callbacks);

    expect(calls).toBe(maxSteps);
    expect(result.success).toBe(maxSteps === 2);
    if (maxSteps === 1) expect(result.pause?.type).toBe('budget');
});

it('releases the reservation after a failed call so a retry can run', async () => {
    let calls = 0;
    const provider: LLMProvider = {
        async chat() {
            if (++calls === 1) throw new Error('temporary failure');
            return { content: 'retried', finishReason: 'stop' };
        },
        getModelCapabilities: async () => null,
    };
    const adapter = new OpenRouterExecutionAdapter(provider, {
        stopPolicy: { maxSteps: 1 },
        maxRetries: 1,
        retryDelayMs: 1,
    });
    const result = await adapter.execute(
        { ...workflow, nodes: [start, agent('a')], edges: [workflow.edges[0]!] },
        { text: 'go' }, callbacks
    );
    expect(result.output).toBe('retried');
});
