import { expect, it } from 'vitest';
import {
    DefaultSubflowRegistry,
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
    data: { label: id, prompt: id, model: 'test/model' },
});

const subflowRegistry = new DefaultSubflowRegistry();
subflowRegistry.register({
    id: 'child',
    name: 'Child',
    inputs: [],
    outputs: [],
    workflow: {
        meta: { version: '2.0.0', name: 'Child' },
        nodes: [start, agent('inside')],
        edges: [{ id: 'in', source: 'start', target: 'inside' }],
    },
});

const parent: WorkflowData = {
    meta: { version: '2.0.0', name: 'Parent' },
    nodes: [
        start,
        {
            id: 'nested', type: 'subflow', position,
            data: { label: 'Nested', subflowId: 'child' },
        },
    ],
    edges: [{ id: 'in', source: 'start', target: 'nested' }],
};

it.each(['store', 'explicit'])('isolates child execution from %s parent resume state', async (mode) => {
    const provider: LLMProvider = {
        chat: async () => ({ content: 'child answer', finishReason: 'stop' }),
        getModelCapabilities: async () => null,
    };
    const store = new InMemoryRunStore();
    const adapter = new OpenRouterExecutionAdapter(provider, {
        subflowRegistry,
        ...(mode === 'store'
            ? { runStore: store, runId: 'parent-run' }
            : {
                  resumeFrom: {
                      startNodeId: 'nested',
                      nodeOutputs: { start: 'hello' },
                      executionOrder: ['start'],
                  },
              }),
    });
    const result = await adapter.execute(parent, { text: 'hello' }, callbacks);

    expect(result.success, result.error?.message).toBe(true);
    expect(result.output).toBe('child answer');
    expect(result.executionOrder).toEqual(['start', 'nested']);
    if (mode === 'store') {
        const events = store.allEvents('parent-run');
        expect(events.filter((e) => e.type === 'run_completed')).toHaveLength(1);
        expect((await store.load('parent-run')).snapshot?.workflowId).toBe('Parent');
    }
});
