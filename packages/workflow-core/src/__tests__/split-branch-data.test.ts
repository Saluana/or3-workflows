import { expect, it } from 'vitest';
import {
    InMemoryCheckpointAdapter,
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

const branches = ['left', 'right'].map((id) => ({
    id, label: id, prompt: id, model: 'test/' + id,
}));

const workflow: WorkflowData = {
    meta: { version: '2.0.0', name: 'split' },
    nodes: [
        { id: 'start', type: 'start', position, data: { label: 'Start' } },
        {
            id: 'split', type: 'parallel', position,
            data: { label: 'Split', mergeEnabled: false, branches },
        },
        ...['a', 'b', 'both'].map((id) => ({
            id, type: 'agent', position,
            data: { label: id, model: 'test/echo', prompt: 'echo' },
        })),
    ],
    edges: [
        { id: 'in', source: 'start', target: 'split' },
        { id: 'a', source: 'split', sourceHandle: 'left', target: 'a' },
        { id: 'b', source: 'split', sourceHandle: 'right', target: 'b' },
        { id: 'first', source: 'split', sourceHandle: 'right', target: 'both' },
        { id: 'second', source: 'split', sourceHandle: 'left', target: 'both' },
    ],
};

const provider: LLMProvider = {
    async chat(model, messages) {
        const content = model === 'test/echo'
            ? String(messages[messages.length - 1]?.content)
            : model;
        return { content, finishReason: 'stop' };
    },
    getModelCapabilities: async () => null,
};

it('passes only the connected parallel outputs in inbound edge order', async () => {
    const result = await new OpenRouterExecutionAdapter(provider).execute(
        workflow, { text: 'go' }, callbacks
    );
    expect(result.success, result.error?.message).toBe(true);
    expect(result.nodeOutputs.a).toBe('test/left');
    expect(result.nodeOutputs.b).toBe('test/right');
    expect(result.nodeOutputs.both).toBe('test/right\n\ntest/left');
});

it('preserves split values when resuming after the parallel wave', async () => {
    const checkpointAdapter = new InMemoryCheckpointAdapter();
    await new OpenRouterExecutionAdapter(provider, {
        checkpointAdapter,
        autoCheckpoint: true,
    }).execute(workflow, { text: 'go' }, callbacks);
    const checkpoint = (await checkpointAdapter.list()).find(
        (item) => item.lastActiveNodeId === 'split'
    )!;
    expect(checkpoint.nodeOutputs['split:right']).toBe('test/right');

    const resumed = await new OpenRouterExecutionAdapter(provider, {
        resumeFrom: {
            startNodeId: 'b',
            nodeOutputs: checkpoint.nodeOutputs,
            executionOrder: checkpoint.executionOrder,
        },
    }).execute(workflow, { text: 'go' }, callbacks);
    expect(resumed.nodeOutputs.b).toBe('test/right');
});
