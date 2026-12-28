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

it.each([
    ['input', 'submit', { answer: 'human' }, '{"answer":"human"}'],
    ['approval', 'approve', 'corrected', 'corrected'],
    ['approval', 'approve', '', 'empty input'],
    ['input', 'skip', undefined, 'upstream'],
    ['review', 'approve', undefined, 'draft'],
] as const)(
    'uses the resolved input and human response for %s / %s (%j)',
    async (mode, action, data, expected) => {
        const workflow: WorkflowData = {
            meta: { version: '2.0.0', name: 'input' },
            nodes: [
                start,
                agent('prepare'),
                {
                    ...agent('checked'),
                    data: {
                        ...agent('checked').data,
                        hitl: { enabled: true, mode },
                    },
                },
            ],
            edges: [
                { id: 'first', source: 'start', target: 'prepare' },
                { id: 'second', source: 'prepare', target: 'checked' },
            ],
        };
        const provider: LLMProvider = {
            async chat(model, messages) {
                const content = model === 'test/prepare'
                    ? 'upstream'
                    : mode === 'review'
                      ? 'draft'
                      : String(messages[messages.length - 1]?.content) || 'empty input';
                return { content, finishReason: 'stop' };
            },
            getModelCapabilities: async () => null,
        };
        let seen: string | undefined;
        let workflowName: string | undefined;
        const adapter = new OpenRouterExecutionAdapter(provider, {
            onHITLRequest: async (request) => {
                seen = request.context.input;
                workflowName = request.context.workflowName;
                return {
                    requestId: request.id,
                    action, data,
                    respondedAt: new Date().toISOString(),
                };
            },
        });

        const result = await adapter.execute(workflow, { text: 'original' }, callbacks);
        expect(result.success, result.error?.message).toBe(true);
        expect(result.output).toBe(expected);
        expect(seen).toBe('upstream');
        expect(workflowName).toBe(workflow.meta.name);
    }
);
