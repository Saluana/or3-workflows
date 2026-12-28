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

it.each([true, false])('counts output synthesis once (provider usage = %s)', async (reported) => {
    const workflow: WorkflowData = {
        meta: { version: '2.0.0', name: 'summary' },
        nodes: [
            { id: 'start', type: 'start', position, data: { label: 'Start' } },
            {
                id: 'summary', type: 'output', position,
                data: {
                    label: 'Summary', format: 'text', mode: 'synthesis',
                    synthesis: { model: 'test/model', prompt: 'Summarize' },
                },
            },
        ],
        edges: [{ id: 'in', source: 'start', target: 'summary' }],
    };
    const usage = { promptTokens: 20, completionTokens: 7, totalTokens: 27 };
    const provider: LLMProvider = {
        chat: async () => ({
            content: 'summary',
            finishReason: 'stop',
            usage: reported ? usage : undefined,
        }),
        getModelCapabilities: async () => null,
    };
    const nodes: string[] = [];
    const result = await new OpenRouterExecutionAdapter(provider).execute(
        workflow,
        { text: 'draft' },
        { ...callbacks, onTokenUsage: (id) => nodes.push(id) }
    );

    expect(result.success, result.error?.message).toBe(true);
    expect(nodes).toEqual(['summary']);
    expect(result.tokenUsageDetails).toHaveLength(1);
    expect(result.tokenUsageDetails?.[0]?.nodeId).toBe('summary');
    if (reported) expect(result.usage).toEqual(usage);
    else expect(result.usage?.totalTokens).toBeGreaterThan(0);
});
