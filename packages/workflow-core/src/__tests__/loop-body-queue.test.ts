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

const loop = {
    id: 'loop', type: 'whileLoop', position,
    data: {
        label: 'Loop', loopMode: 'fixed' as const,
        conditionPrompt: '', maxIterations: 1, onMaxIterations: 'continue' as const,
    },
};
const edge = (source: string, target: string, sourceHandle?: string) => ({
    id: source + '-' + target, source, target, sourceHandle,
});

async function runBody(nodes: WorkflowData['nodes'], edges: WorkflowData['edges']) {
    const seen: string[] = [];
    const provider: LLMProvider = {
        async chat(model) {
            seen.push(model);
            return { content: model === 'test/router' ? '1' : model, finishReason: 'stop' };
        },
        getModelCapabilities: async () => null,
    };
    const workflow: WorkflowData = {
        meta: { version: '2.0.0', name: 'loop body' },
        nodes: [start, loop, ...nodes],
        edges: [edge('start', 'loop'), edge('loop', 'body', 'body'), ...edges],
    };
    const result = await new OpenRouterExecutionAdapter(provider, {
        maxRetries: 0,
    }).execute(workflow, { text: 'go' }, callbacks);
    expect(result.success, result.error?.message).toBe(true);
    return seen;
}

it('finishes each scheduled leaf of a loop body', async () => {
    const calls = await runBody(
        [agent('body'), agent('a'), agent('b')],
        [edge('body', 'a'), edge('body', 'b')]
    );
    expect(calls).toEqual(['test/body', 'test/a', 'test/b']);
});

it('waits for a queued prerequisite of an uneven loop body join', async () => {
    const calls = await runBody(
        [agent('body'), agent('a'), agent('b'), agent('c'), agent('join')],
        [
            edge('body', 'a'), edge('body', 'b'), edge('a', 'join'),
            edge('b', 'c'), edge('c', 'join'),
        ]
    );
    expect(calls).toEqual(['test/body', 'test/a', 'test/b', 'test/c', 'test/join']);
});

it('does not run a discarded route as a missing join prerequisite', async () => {
    const calls = await runBody(
        [
            {
                id: 'body', type: 'router', position,
                data: {
                    label: 'Route', model: 'test/router',
                    routes: [{ id: 'left', label: 'Left' }, { id: 'right', label: 'Right' }],
                },
            },
            agent('a'), agent('b'), agent('join'),
        ],
        [
            edge('body', 'a', 'left'), edge('body', 'b', 'right'),
            edge('a', 'join'), edge('b', 'join'),
        ]
    );
    expect(calls).toEqual(['test/router', 'test/a', 'test/join']);
});
