import { expect, it } from 'vitest';
import {
    buildWaveSnapshot,
    InMemoryCheckpointAdapter,
    checkpointToResumeFrom,
    snapshotToResumeFrom,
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

const chain: WorkflowData = {
    meta: { version: '2.0.0', name: 'resume' },
    nodes: [start, agent('prepare'), agent('finish')],
    edges: [
        { id: 'first', source: 'start', target: 'prepare' },
        { id: 'next', source: 'prepare', target: 'finish' },
    ],
};

function recordingProvider(calls: string[]): LLMProvider {
    return {
        async chat(model, messages) {
            calls.push(model);
            const input = messages[messages.length - 1]?.content;
            return { content: model + ':' + input, finishReason: 'stop' };
        },
        getModelCapabilities: async () => null,
    };
}

it('preserves the final result when a snapshot has no pending work', async () => {
    const snapshot = buildWaveSnapshot({
        runId: 'completed', status: 'completed',
        pendingNodes: [], completedNodes: ['start', 'prepare', 'finish'],
        nodeOutputs: { start: 'go', prepare: 'draft', finish: 'answer' },
        transcript: [],
    }, 3);
    const calls: string[] = [];
    const adapter = new OpenRouterExecutionAdapter(recordingProvider(calls), {
        resumeFrom: snapshotToResumeFrom(snapshot),
    });
    const result = await adapter.execute(chain, { text: 'go' }, callbacks);

    expect(result.output).toBe('answer');
    expect(result.finalNodeId).toBe('finish');
    expect(result.executionOrder).toEqual(snapshot.completedNodes);
    expect(calls).toEqual([]);
});

it('waits for dependencies when a restored queue begins with a deferred join', async () => {
    const workflow: WorkflowData = {
        ...chain,
        nodes: [...chain.nodes, agent('side'), agent('late')],
        edges: [
            ...chain.edges,
            { id: 'branch', source: 'start', target: 'side' },
            { id: 'slow', source: 'side', target: 'late' },
            { id: 'join', source: 'late', target: 'finish' },
        ],
    };
    const snapshot = buildWaveSnapshot({
        runId: 'uneven',
        pendingNodes: ['finish', 'late'],
        completedNodes: ['start', 'prepare', 'side'],
        nodeOutputs: { start: 'go', prepare: 'draft', side: 'extra' },
        transcript: [],
    }, 2);
    const calls: string[] = [];
    const result = await new OpenRouterExecutionAdapter(recordingProvider(calls), {
        resumeFrom: snapshotToResumeFrom(snapshot),
    }).execute(workflow, { text: 'go' }, callbacks);

    expect(calls).toEqual(['test/late', 'test/finish']);
    expect(result.output).toBe('test/finish:draft\n\ntest/late:extra');
});

it('resumes both pending branches without repeating a completed producer', async () => {
    const workflow: WorkflowData = {
        ...chain,
        nodes: [...chain.nodes, agent('other')],
        edges: [...chain.edges, { id: 'branch', source: 'prepare', target: 'other' }],
    };
    const checkpoints = new InMemoryCheckpointAdapter();
    const first = new OpenRouterExecutionAdapter(recordingProvider([]), {
        autoCheckpoint: true, checkpointAdapter: checkpoints,
    });
    await first.execute(workflow, { text: 'go' }, callbacks);
    const checkpoint = (await checkpoints.list()).find(
        (item) => item.lastActiveNodeId === 'prepare'
    )!;
    const calls: string[] = [];
    const resumed = await new OpenRouterExecutionAdapter(recordingProvider(calls), {
        resumeFrom: checkpointToResumeFrom(checkpoint),
    }).execute(workflow, { text: 'go' }, callbacks);

    expect(calls).toEqual(['test/finish', 'test/other']);
    expect(resumed.executionOrder).toEqual(['start', 'prepare', 'finish', 'other']);
});
