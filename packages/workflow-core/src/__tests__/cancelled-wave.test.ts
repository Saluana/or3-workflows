import { expect, it } from 'vitest';
import {
    InMemoryRunStore,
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
    meta: { version: '2.0.0', name: 'single' },
    nodes: [start, agent('last')],
    edges: [{ id: 'in', source: 'start', target: 'last' }],
};

it('discards a late final response when a provider ignores stop', async () => {
    const store = new InMemoryRunStore();
    let started!: () => void;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { started = resolve; });
    const response = new Promise<void>((resolve) => { release = resolve; });
    const provider: LLMProvider = {
        async chat() {
            started();
            await response;
            return { content: 'late reply', finishReason: 'stop' };
        },
        getModelCapabilities: async () => null,
    };
    const adapter = new OpenRouterExecutionAdapter(provider, {
        runStore: store, runId: 'cancel',
    });
    const finished: string[] = [];
    const running = adapter.execute(workflow, { text: 'go' }, {
        ...callbacks,
        onNodeFinish: (id) => finished.push(id),
    });
    await pending;
    adapter.stop();
    release();
    const result = await running;

    expect(result.success).toBe(false);
    expect(result.error?.message).toContain('cancelled');
    expect(result.nodeOutputs.last).toBeUndefined();
    expect(finished).toEqual(['start']);
    expect((await store.load('cancel')).snapshot?.status).not.toBe('completed');
});
