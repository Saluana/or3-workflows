import { expect, it } from 'vitest';
import {
    DefaultSubflowRegistry,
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

it.each([false, true])('handles child failure with error branch = %s', async (handled) => {
    const parent: WorkflowData = {
        meta: { version: '2.0.0', name: 'Parent' },
        nodes: [
            start,
            {
                id: 'nested', type: 'subflow', position,
                data: { label: 'Nested', subflowId: 'child' },
            },
            agent('success'),
        ],
        edges: [
            { id: 'in', source: 'start', target: 'nested' },
            { id: 'out', source: 'nested', target: 'success' },
        ],
    };
    if (handled) {
        parent.nodes.push(agent('recovery'));
        parent.edges.push({
            id: 'err', source: 'nested', sourceHandle: 'error', target: 'recovery',
        });
    }
    let calls = 0;
    const provider: LLMProvider = {
        async chat() {
            if (++calls === 1) throw new Error('child failed');
            return { content: 'recovered', finishReason: 'stop' };
        },
        getModelCapabilities: async () => null,
    };
    const adapter = new OpenRouterExecutionAdapter(provider, {
        subflowRegistry,
        maxRetries: 0,
    });
    const result = await adapter.execute(parent, { text: 'hello' }, callbacks);

    expect(result.executionOrder).not.toContain('success');
    expect(result.success).toBe(handled);
    if (handled) {
        expect(result.executionOrder).toContain('recovery');
        expect(result.nodeOutputs?.nested).toContain('child failed');
    } else {
        expect(result.error?.message).toContain('child failed');
    }
});
