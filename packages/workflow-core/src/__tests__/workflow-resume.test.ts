import { expect, it } from 'vitest';
import {
    buildWaveSnapshot,
    InMemoryCheckpointAdapter,
    InMemoryRunStore,
    CheckpointRunStoreAdapter,
    checkpointToResumeFrom,
    snapshotToResumeFrom,
    OpenRouterExecutionAdapter,
    type ExecutionCallbacks,
    type LLMProvider,
    type WorkflowData,
    type SchemaValidationNodeData,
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

it('retries the blocked wave instead of the previous paid step after a budget pause', async () => {
    const checkpoints = new InMemoryCheckpointAdapter();
    const store = new InMemoryRunStore();
    const calls: string[] = [];
    const paused = await new OpenRouterExecutionAdapter(recordingProvider(calls), {
        stopPolicy: { maxSteps: 1 },
        checkpointAdapter: checkpoints,
        runStore: store, runId: 'budget',
    }).execute(chain, { text: 'go' }, callbacks);

    expect(paused.pause?.type).toBe('budget');
    const checkpoint = await checkpoints.load(paused.checkpointId!);
    const resumed = await new OpenRouterExecutionAdapter(recordingProvider(calls), {
        resumeFrom: checkpointToResumeFrom(checkpoint!),
        stopPolicy: { maxSteps: 1 },
    }).execute(chain, { text: 'go' }, callbacks);

    expect(calls).toEqual(['test/prepare', 'test/finish']);
    expect(resumed.success).toBe(true);
    expect((await store.load('budget')).snapshot?.pendingNodes).toEqual(['finish']);
});

it('keeps pending work when a new checkpoint bridge loads a running snapshot', async () => {
    const checkpoints = new InMemoryCheckpointAdapter();
    const snapshot = buildWaveSnapshot({
        runId: 'bridge', pendingNodes: ['finish'], completedNodes: ['start', 'prepare'],
        nodeOutputs: { start: 'go', prepare: 'saved' }, transcript: [],
    }, 0);
    await new CheckpointRunStoreAdapter(checkpoints).saveSnapshot(snapshot, 0);
    const calls: string[] = [];
    const result = await new OpenRouterExecutionAdapter(recordingProvider(calls), {
        runStore: new CheckpointRunStoreAdapter(checkpoints), runId: 'bridge',
    }).execute(chain, { text: 'go' }, callbacks);

    expect(calls).toEqual(['test/finish']);
    expect(result.output).toBe('test/finish:saved');
});

it('retains typed strings across automatic checkpoint resume', async () => {
    const nodes = ['source', 'target'].map((id) => {
        const data: SchemaValidationNodeData = {
            label: id,
            spec: {
                schemaId: id, schemaVersion: 1,
                jsonSchema: { type: 'string' }, strict: true,
            },
        };
        return { id, type: 'schemaValidation', position, data };
    });
    const workflow: WorkflowData = {
        meta: chain.meta,
        nodes: [start, ...nodes],
        edges: [
            { id: 'input', source: 'start', target: 'source' },
            { id: 'output', source: 'source', target: 'target' },
        ],
    };
    const checkpoints = new InMemoryCheckpointAdapter();
    const first = new OpenRouterExecutionAdapter(recordingProvider([]), {
        autoCheckpoint: true, checkpointAdapter: checkpoints, maxRetries: 0,
    });
    const input = { text: '"sample"' };
    const original = await first.execute(workflow, input, callbacks);
    expect(original.output).toBe('sample');
    const checkpoint = (await checkpoints.list()).find(
        (item) => item.lastActiveNodeId === 'source'
    )!;
    const resumed = await new OpenRouterExecutionAdapter(recordingProvider([]), {
        resumeFrom: checkpointToResumeFrom(checkpoint), maxRetries: 0,
    }).execute(workflow, input, callbacks);

    expect(resumed.success, resumed.error?.message).toBe(true);
    expect(resumed.output).toBe(original.output);
});

it('continues from the reviewed output without regenerating it', async () => {
    const workflow = structuredClone(chain);
    workflow.nodes[1]!.data = {
        ...agent('prepare').data,
        hitl: { enabled: true, mode: 'review' },
    };
    const checkpoints = new InMemoryCheckpointAdapter();
    const calls: string[] = [];
    const options = { durableHITL: true, checkpointAdapter: checkpoints };
    const paused = await new OpenRouterExecutionAdapter(
        recordingProvider(calls), options
    ).execute(workflow, { text: 'go' }, callbacks);
    const checkpoint = await checkpoints.load(paused.checkpointId!);
    const reviewed = paused.hitlRequest!.context.output;
    expect(reviewed).toBe('test/prepare:go');

    const resumed = await new OpenRouterExecutionAdapter(recordingProvider(calls), {
        ...options,
        resumeFrom: checkpointToResumeFrom(checkpoint!, {
            requestId: paused.hitlRequest!.id, action: 'approve',
            respondedAt: new Date().toISOString(),
        }),
    }).execute(workflow, { text: 'go' }, callbacks);

    expect(calls).toEqual(['test/prepare', 'test/finish']);
    expect(resumed.output).toBe('test/finish:' + reviewed);
    expect(resumed.executionOrder).toEqual(['start', 'prepare', 'finish']);
});
