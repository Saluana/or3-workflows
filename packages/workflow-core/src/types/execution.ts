import type { HITLAdapter, HITLCallback, HITLRequest, HITLResponse } from '../hitl';
import type { CheckpointAdapter } from '../checkpoint';
import type { MemoryAdapter } from '../memory';
import type { Session } from '../session';
import type { SubflowRegistry } from '../subflow';
import type {
    CompactionConfig,
    CompactionResult,
    TokenCounter,
} from '../compaction';
import type {
    Attachment,
    Command,
    ExecutionInput,
    InputModality,
    ModelCapabilities,
    PortDefinition,
    ValidationError,
    ValidationWarning,
    WorkflowData,
    WorkflowEdge,
    WorkflowNode,
} from './base';

// ============================================================================
// Execution State
// ============================================================================

export type WorkflowExecutionState =
    | 'running'
    | 'completed'
    | 'stopped'
    | 'error';

// ============================================================================
// Tool Definition Types
// ============================================================================

/**
 * Parameter schema for a tool function.
 * Follows JSON Schema format for defining parameter types and constraints.
 * Uses a flexible structure to support various parameter definitions.
 */
export interface ToolParameterSchema {
    /** Must be 'object' for function parameters */
    type: 'object';
    /** Property definitions for each parameter */
    properties?: Record<string, Record<string, unknown>>;
    /** List of required parameter names */
    required?: string[];
    /** Whether to allow additional properties not defined in the schema */
    additionalProperties?: boolean;
    /** Allow additional JSON Schema properties */
    [key: string]: unknown;
}

/**
 * Definition of a function that can be called by the LLM.
 * Follows OpenAI's function calling format.
 */
export interface ToolFunctionDefinition {
    /** The name of the function (must be a-z, A-Z, 0-9, underscores, max 64 chars) */
    name: string;
    /** A description of what the function does */
    description?: string;
    /** The parameters the function accepts */
    parameters?: ToolParameterSchema | Record<string, unknown>;
}

/**
 * OpenAI-compatible tool definition.
 * Used by LLM providers to enable function calling capabilities.
 *
 * @example
 * ```typescript
 * const weatherTool: ToolDefinition = {
 *     type: 'function',
 *     function: {
 *         name: 'get_weather',
 *         description: 'Get the current weather for a location',
 *         parameters: {
 *             type: 'object',
 *             properties: {
 *                 location: {
 *                     type: 'string',
 *                     description: 'The city and state, e.g. San Francisco, CA'
 *                 },
 *                 unit: {
 *                     type: 'string',
 *                     enum: ['celsius', 'fahrenheit'],
 *                     description: 'Temperature unit'
 *                 }
 *             },
 *             required: ['location']
 *         }
 *     }
 * };
 * ```
 */
export interface ToolDefinition {
    /** The type of tool - currently only 'function' is supported */
    type: 'function';
    /** The function definition */
    function: ToolFunctionDefinition;
}

/**
 * Tool definition with optional Zod schema + handler for execution.
 */
export interface ExecutableToolDefinition extends ToolDefinition {
    /** Handler function to execute when the tool is called */
    handler?: (args: unknown) => Promise<string> | string;
    /**
     * Optional Zod schema for argument validation (preferred over JSON Schema).
     * When set, args are parsed with this schema before the handler runs.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    zodSchema?: import('zod').ZodType<any>;
}

export type ToolCallStatus = 'active' | 'completed' | 'error';

export interface ToolCallEvent {
    id: string;
    name: string;
    status: ToolCallStatus;
    branchId?: string;
    branchLabel?: string;
    error?: string;
}

export interface ToolCallEventWithNode extends ToolCallEvent {
    nodeId: string;
    nodeLabel?: string;
    nodeType?: string;
}

/**
 * Result of a tool call made by the LLM.
 */
export interface ToolCallResult {
    /** Unique identifier for this tool call */
    id: string;
    /** The type of tool called */
    type: 'function';
    /** The function call details */
    function: {
        /** Name of the function that was called */
        name: string;
        /** JSON string of the arguments passed to the function */
        arguments: string;
    };
}

/**
 * Content part types for multimodal messages (OpenRouter SDK format).
 */
export type ChatMessageContentPart =
    | { type: 'text'; text: string }
    | { type: 'image_url'; imageUrl: { url: string; detail?: 'auto' | 'low' | 'high' } }
    | { type: 'file'; file: { filename: string; fileData: string } };

/**
 * Chat message content - can be a string or array of content parts.
 */
export type ChatMessageContent = string | ChatMessageContentPart[];

/**
 * Chat message for conversation history.
 * Supports multimodal content and the OpenAI/OpenRouter tool-calling protocol
 * (`assistant` + `tool_calls`, then `tool` results with matching `tool_call_id`).
 */
export interface ChatMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: ChatMessageContent;
    /** Present on assistant turns that requested tool calls */
    tool_calls?: ToolCallResult[];
    /** Required on `role: 'tool'` messages — must match a prior tool_calls[].id */
    tool_call_id?: string;
    /** Optional tool name (helpful for some providers) */
    name?: string;
}

/**
 * Interface for an LLM Provider.
 * Abstracts the underlying LLM client (OpenRouter, OpenAI, Anthropic, etc.)
 */
export interface LLMProvider {
    /**
     * Generate a completion for a chat conversation.
     */
    chat(
        model: string,
        messages: ChatMessage[],
        options?: {
            temperature?: number;
            maxTokens?: number;
            /** Tool definitions for function calling */
            tools?: ToolDefinition[];
            /** Whether the model may emit parallel tool calls. */
            parallelToolCalls?: boolean;
            /** Control tool selection behavior */
            toolChoice?:
                | 'auto'
                | 'none'
                | 'required'
                | { type: 'function'; function: { name: string } };
            /**
             * Response format. Prefer `json_schema` for structured outputs when
             * the provider supports it; `json_object` is the loose fallback.
             */
            responseFormat?:
                | { type: 'json_object' | 'text' }
                | {
                      type: 'json_schema';
                      json_schema: {
                          name: string;
                          description?: string;
                          schema: Record<string, unknown>;
                          strict?: boolean;
                      };
                  };
            onToken?: (token: string) => void;
            onReasoning?: (token: string) => void;
            signal?: AbortSignal;
        }
    ): Promise<{
        content: string | null;
        toolCalls?: ToolCallResult[];
        usage?: {
            promptTokens: number;
            completionTokens: number;
            totalTokens: number;
        };
        /** Provider finish reason when available */
        finishReason?:
            | 'stop'
            | 'length'
            | 'tool_calls'
            | 'content_filter'
            | 'error'
            | 'unknown';
    }>;

    /**
     * Get capabilities for a model.
     */
    getModelCapabilities(modelId: string): Promise<ModelCapabilities | null>;
}

/**
 * Result of a node execution.
 */
export interface NodeExecutionResult {
    /** The primary output text of the node (stable string projection for legacy consumers, R4.AC5). */
    output: string;
    /** The IDs of the next nodes to execute */
    nextNodes: string[];
    /**
     * Additive typed value carrying the validated structured JSON value for
     * typed edges (R4.AC5). Legacy consumers that read only `output` are
     * unaffected.
     */
    value?: unknown;
    /** Identifies the schema that validated {@link value}. */
    valueSchema?: { id: string; version: number };
    /** Optional additional outputs (e.g. for debugging or specific UI rendering) */
    metadata?: Record<string, any>;
}

/**
 * Optional context passed to validators.
 * Provides access to registries and config needed for deep validation.
 */
export interface ValidationContext {
    /** Registry for resolving subflow references */
    subflowRegistry?: SubflowRegistry;
    /** Default model to use when node doesn't specify one */
    defaultModel?: string;
    /** Extension registry for port/handle validation */
    extensionRegistry?: Map<string, NodeExtension>;
}

/**
 * Extension definition for a custom node type.
 */
export interface NodeExtension {
    /** Unique type identifier for the node (e.g., 'agent', 'router') */
    name: string;
    /** The type of extension */
    type: 'node';
    /** Label to display in the palette */
    label?: string;
    /** Description to display in the palette */
    description?: string;
    /** Category for grouping in the palette */
    category?: string;
    /** Icon to display (lucide icon name) */
    icon?: string;
    /** Input handles definition */
    inputs: PortDefinition[];
    /** Output handles definition */
    outputs: PortDefinition[];
    /** Default data when creating a new node */
    defaultData: Record<string, any>;

    /** Add custom commands to the editor */
    addCommands?: () => Record<string, Command>;
    /** Lifecycle hook called when extension is registered */
    onCreate?: () => void;
    /** Lifecycle hook called when extension is destroyed */
    onDestroy?: () => void;

    /**
     * Execute the node logic.
     * @param context - The execution context.
     * @param node - The node being executed.
     * @param provider - The LLM provider (optional, for nodes that need LLM).
     */
    execute(
        context: ExecutionContext,
        node: WorkflowNode,
        provider?: LLMProvider
    ): Promise<NodeExecutionResult>;

    /**
     * Validate the node configuration.
     * @param node - The node to validate
     * @param edges - All edges in the workflow
     * @param context - Optional validation context with registries
     */
    validate(
        node: WorkflowNode,
        edges: WorkflowEdge[],
        context?: ValidationContext
    ): (ValidationError | ValidationWarning)[];
}

// ============================================================================
// Execution Types
// ============================================================================

/**
 * Callbacks for workflow execution events.
 *
 * Implement these callbacks to receive real-time updates during workflow execution,
 * including streaming tokens, node lifecycle events, and routing decisions.
 *
 * @example
 * ```typescript
 * const callbacks: ExecutionCallbacks = {
 *   onNodeStart: (nodeId) => console.log(`Node ${nodeId} started`),
 *   onNodeFinish: (nodeId, output) => console.log(`Node ${nodeId} finished: ${output}`),
 *   onNodeError: (nodeId, error) => console.error(`Node ${nodeId} error:`, error),
 *   onToken: (nodeId, token) => process.stdout.write(token),
 *   onRouteSelected: (nodeId, routeId) => console.log(`Router ${nodeId} selected ${routeId}`),
 * };
 * ```
 */
export interface ExecutionCallbacks {
    /**
     * Called when a node begins execution.
     * Use this to update UI state (e.g., show loading indicator).
     * @param nodeId - The ID of the node that started.
     */
    onNodeStart: (nodeId: string, meta?: NodeExecutionMetadata) => void;

    /**
     * Called when a node successfully completes execution.
     * @param nodeId - The ID of the node that finished.
     * @param output - The output produced by the node.
     */
    onNodeFinish: (
        nodeId: string,
        output: string,
        meta?: NodeExecutionMetadata
    ) => void;

    /**
     * Called when a node encounters an error during execution.
     * The workflow will stop after this callback.
     * @param nodeId - The ID of the node that errored.
     * @param error - The error that occurred.
     */
    onNodeError: (
        nodeId: string,
        error: ExecutionErrorPayload,
        meta?: NodeExecutionMetadata
    ) => void;

    /**
     * Called for each streaming token from the LLM.
     * Use this to display real-time text generation.
     * @param nodeId - The ID of the node generating tokens.
     * @param token - The token/chunk of text received.
     */
    onToken: (nodeId: string, token: string) => void;

    /**
     * Called for workflow-level streaming tokens (intended final output).
     * Emitted only for terminal/leaf nodes so UIs can stream the final result box directly.
     */
    onWorkflowToken?: (token: string, meta: WorkflowTokenMetadata) => void;

    /**
     * Called for each reasoning/thinking token from the LLM.
     * Use this to display the model's reasoning process (for models that support it).
     * @param nodeId - The ID of the node generating reasoning.
     * @param token - The reasoning token/chunk of text received.
     */
    onReasoning?: (nodeId: string, token: string) => void;

    /**
     * Called when a router node selects a route.
     * Optional - use this to visualize routing decisions.
     * @param nodeId - The ID of the router node.
     * @param routeId - The ID of the selected route.
     */
    onRouteSelected?: (
        nodeId: string,
        routeId: string,
        meta?: NodeExecutionMetadata
    ) => void;

    /**
     * Called when token usage is estimated for an LLM request.
     * Use this to display token counts and remaining context.
     * @param nodeId - The ID of the node producing the usage.
     * @param usage - Estimated token usage details.
     */
    onTokenUsage?: (nodeId: string, usage: TokenUsageDetails) => void;

    /**
     * Called when context compaction occurs.
     * Optional - use this to log or display compaction events.
     * @param result - Details about the compaction operation.
     */
    onContextCompacted?: (result: CompactionResult) => void;

    /**
     * Called for each streaming token from a parallel branch.
     * Use this to display real-time streaming for individual branches.
     * @param nodeId - The ID of the parallel node.
     * @param branchId - The ID of the branch.
     * @param branchLabel - The display label of the branch.
     * @param token - The token/chunk of text received.
     */
    onBranchToken?: (
        nodeId: string,
        branchId: string,
        branchLabel: string,
        token: string
    ) => void;

    /**
     * Called for each reasoning/thinking token from a parallel branch.
     * Use this to display thinking indicators for individual branches.
     * @param nodeId - The ID of the parallel node.
     * @param branchId - The ID of the branch.
     * @param branchLabel - The display label of the branch.
     * @param token - The reasoning token/chunk of text received.
     */
    onBranchReasoning?: (
        nodeId: string,
        branchId: string,
        branchLabel: string,
        token: string
    ) => void;

    /**
     * Called when a parallel branch starts execution.
     * @param nodeId - The ID of the parallel node.
     * @param branchId - The ID of the branch.
     * @param branchLabel - The display label of the branch.
     */
    onBranchStart?: (
        nodeId: string,
        branchId: string,
        branchLabel: string,
        meta?: NodeExecutionMetadata
    ) => void;

    /**
     * Called when a parallel branch completes execution.
     * @param nodeId - The ID of the parallel node.
     * @param branchId - The ID of the branch.
     * @param branchLabel - The display label of the branch.
     * @param output - The final output of the branch.
     */
    onBranchComplete?: (
        nodeId: string,
        branchId: string,
        branchLabel: string,
        output: string,
        meta?: NodeExecutionMetadata
    ) => void;

    /**
     * Called when a loop node starts a new iteration.
     * Use this to update the UI with the current iteration count.
     * @param nodeId - The ID of the loop node.
     * @param iteration - The current iteration number (1-based).
     * @param maxIterations - The maximum allowed iterations.
     */
    onLoopIteration?: (
        nodeId: string,
        iteration: number,
        maxIterations: number,
        meta?: NodeExecutionMetadata
    ) => void;

    /**
     * Called when the entire workflow completes (success, stopped, or error).
     */
    onComplete?: (payload: WorkflowCompletionPayload) => void;
}

/**
 * Result returned after workflow execution completes.
 *
 * Contains the final output, per-node outputs, timing information,
 * and any errors that occurred.
 *
 * @example
 * ```typescript
 * const result = await adapter.execute(workflow, input, callbacks);
 *
 * if (result.success) {
 *   console.log('Output:', result.output);
 *   console.log('Duration:', result.duration, 'ms');
 *   console.log('Node outputs:', result.nodeOutputs);
 * } else {
 *   console.error('Execution failed:', result.error?.message);
 * }
 * ```
 */
export interface ExecutionResult {
    /** Whether execution completed successfully without errors. */
    success: boolean;

    /** Final output of the workflow (from the last executed node). */
    output: string;

    /** Alias for clarity. */
    finalOutput: string;

    /** The node ID that produced the final output. */
    finalNodeId?: string;

    /** Output from each executed node, keyed by node ID. */
    nodeOutputs: Record<string, string>;

    /** Ordered list of nodes as they finished execution. */
    executionOrder: string[];

    /** Last node that produced output or streamed tokens. */
    lastActiveNodeId?: string;

    /** Error that caused execution to fail (only set if success is false). */
    error?: Error;

    /** Total execution duration in milliseconds. */
    duration: number;

    /** Token usage statistics (if available from the LLM provider). */
    usage?: TokenUsage;

    /** Per-request token usage details (estimated). */
    tokenUsageDetails?: Array<TokenUsageDetails & { nodeId: string }>;

    /** Provider-neutral model attempt records, including actual routing/cost. */
    modelCalls?: import('../gateway').ModelCallRecord[];

    /** Sum of provider-reported model cost. Undefined when no call reports cost. */
    costUsd?: number;

    /** Session messages captured during execution (for resume). */
    sessionMessages?: ChatMessage[];

    /**
     * True when execution paused for durable HITL (not a failure).
     * Check `hitlRequest` / `checkpointId` / `pause` to resume later.
     */
    paused?: boolean;

    /** Checkpoint id when paused (or auto-saved). Alias for pause.resumeToken when HITL. */
    checkpointId?: string;

    /** Pending HITL request when `paused` is true. */
    hitlRequest?: HITLRequest;

    /**
     * Explicit pause reason envelope (preferred over bare `paused` boolean).
     * `resumeToken` is typically the checkpoint id.
     */
    pause?: {
        type: 'hitl' | 'budget' | 'reconciliation' | 'manual' | 'error';
        resumeToken: string;
        reason?: string;
        hitlRequest?: HITLRequest;
    };
}

/**
 * Metadata emitted alongside node lifecycle events.
 */
export interface NodeExecutionMetadata {
    id: string;
    label?: string;
    type?: string;
    path?: string[];
    executionOrder?: string[];
    lastActiveNodeId?: string;
}

/**
 * Structured error payload for UI display.
 */
export interface ExecutionErrorPayload extends Error {
    nodeId: string;
    nodeLabel?: string;
    nodeType: string;
    code: string;
    statusCode?: number;
    stack?: string;
}

/**
 * Workflow-level completion payload.
 */
export interface WorkflowCompletionPayload {
    success: boolean;
    output: string;
    finalOutput: string;
    finalNodeId?: string;
    nodeOutputs: Record<string, string>;
    executionOrder: string[];
    lastActiveNodeId?: string;
    error?: ExecutionErrorPayload;
    usage?: TokenUsage;
    tokenUsageDetails?: Array<TokenUsageDetails & { nodeId: string }>;
    sessionMessages?: ChatMessage[];
}

/**
 * Metadata for workflow-level streaming tokens.
 */
export interface WorkflowTokenMetadata {
    nodeId: string;
    nodeLabel?: string;
    nodeType?: string;
    isFinalNode: boolean;
}

/** Token usage statistics */
export interface TokenUsage {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
}

/** Token usage enriched with model limits */
export interface TokenUsageDetails extends TokenUsage {
    /** Model used for the request */
    model: string;
    /** Maximum context window for the model */
    contextLimit: number;
    /** Compaction threshold in tokens (if enabled) */
    compactionThreshold?: number;
    /** Remaining tokens before compaction would trigger */
    remainingBeforeCompaction?: number;
    /** Remaining tokens before hitting model context limit */
    remainingContext: number;
}

/** Options for execution adapter */
export interface ExecutionOptions {
    /** Global tools available to all agents */
    tools?: ToolDefinition[];
    /** Typed, policy-aware tools available to all agents. */
    workflowTools?: import('../tools').WorkflowTool[];
    /** Local executor policy, independent from model tool-call parallelism. */
    toolExecutionPolicy?: import('../tools').ToolExecutionPolicy;
    /** Approval callback for tools gated by policy. */
    toolApprovalGate?: import('../tools').ToolApprovalGate;
    /** Resolve uncertain side effects discovered while resuming a durable run. */
    toolReconciler?: import('../tools').ToolReconciler;
    /** Whether models may emit parallel tool calls. */
    parallelToolCalls?: boolean;
    /** Optional loop backends keyed by backend id. Native remains the default. */
    agentBackends?: Record<string, import('../agent').AgentLoopBackend>;
    /** Fallback model when node doesn't specify one */
    defaultModel?: string;
    /** Maximum retry attempts for failed API calls */
    maxRetries?: number;
    /** Base delay in ms between retries */
    retryDelayMs?: number;
    /** Safety limit for graph traversal iterations */
    maxIterations?: number;
    /**
     * Maximum executions per individual node (circuit breaker).
     * Prevents infinite loops caused by nodes re-queueing themselves.
     * Default: 100
     */
    maxNodeExecutions?: number;
    /** Global tool call handler */
    onToolCall?: (name: string, args: any) => Promise<string>;
    /** Tool call lifecycle handler with node metadata */
    onToolCallEvent?: (event: ToolCallEventWithNode) => void;
    /** Pluggable long-term memory adapter */
    memory?: MemoryAdapter;
    /** Provide an existing session ID to reuse */
    sessionId?: string;
    /** Custom evaluators available to while loop nodes */
    customEvaluators?: Record<
        string,
        (
            context: {
                currentInput: string;
                session: Session;
                memory: MemoryAdapter;
                outputs: Record<string, string>;
            },
            loopState: {
                iteration: number;
                outputs: string[];
                lastOutput: string | null;
            }
        ) => Promise<boolean> | boolean
    >;
    /**
     * Callback for human-in-the-loop requests.
     * Implement this to show UI for human interaction (modal, Slack, email, etc.).
     * If not provided, HITL will be skipped even for nodes with hitl.enabled = true.
     */
    onHITLRequest?: HITLCallback;
    /**
     * Registry of available subflows for subflow node execution.
     * Required if any subflow nodes exist in the workflow.
     */
    subflowRegistry?: SubflowRegistry;
    /**
     * Maximum nesting depth for subflows (default: 10).
     * Prevents infinite recursion if subflows call each other.
     */
    maxSubflowDepth?: number;
    /**
     * Configuration for automatic context compaction.
     * When enabled, older messages will be summarized or truncated
     * when approaching the model's context limit.
     */
    compaction?: CompactionConfig;
    /**
     * Token counter for measuring context size.
     * Defaults to ApproximateTokenCounter (4 chars ≈ 1 token).
     */
    tokenCounter?: TokenCounter;
    /**
     * Enable debug logging for LLM calls and routing decisions.
     * When false (default), noisy logs are suppressed to reduce console output and PII exposure.
     */
    debug?: boolean;
    /**
     * Run workflow validation before execution (default: true).
     * Set to false to skip preflight validation for performance.
     * Errors are returned via onNodeError callback with code='VALIDATION'.
     */
    preflight?: boolean;
    /**
     * Internal: Current subflow depth, used by subflow execution to track nesting.
     * @internal
     */
    _subflowDepth?: number;
    /**
     * Internal: Path of parent subflow node IDs for scoping execution events.
     * @internal
     */
    _subflowPath?: string[];
    /**
     * Maximum number of tool call iterations for agent nodes (default: 10).
     * Prevents infinite tool-calling loops.
     */
    maxToolIterations?: number;
    /**
     * Default behavior when max tool iterations is reached.
     * - 'warning': Add a warning to output and continue (default)
     * - 'error': Throw an error
     * - 'hitl': Trigger human-in-the-loop for approval to continue
     */
    onMaxToolIterations?: 'warning' | 'error' | 'hitl';

    /** Resume execution from a specific node using prior outputs/session. */
    resumeFrom?: ResumeFromOptions;

    /**
     * Persist execution snapshots for durable resume.
     * When set, checkpoints are written on HITL pause (and after waves when
     * `autoCheckpoint` is enabled).
     */
    checkpointAdapter?: CheckpointAdapter;

    /**
     * Persist pending HITL requests / responses across process restarts.
     * Used with `durableHITL` and/or interactive `onHITLRequest`.
     */
    hitlAdapter?: HITLAdapter;

    /**
     * When true, HITL pauses return a paused ExecutionResult instead of
     * blocking on `onHITLRequest`. Resume with `resumeFrom` +
     * `pendingHITLResponse` (or a response stored in `hitlAdapter`).
     */
    durableHITL?: boolean;

    /**
     * Automatically save a running checkpoint after each DAG wave.
     * Requires `checkpointAdapter`. Default: false.
     */
    autoCheckpoint?: boolean;

    /**
     * Durable run journal for side-effect-safe wave resume (R7).
     * When set, the engine persists pending/scheduled/completed nodes,
     * typed values, transcript, and nested subflow path at every DAG wave.
     */
    runStore?: import('../runstore').RunStore;

    /**
     * Stable run identifier used with `runStore`. Auto-generated when omitted
     * and `runStore` is provided.
     */
    runId?: string;

    /**
     * When true (default if `runStore` is set), persist a RunSnapshot after
     * each successful DAG wave boundary.
     */
    persistWaveSnapshots?: boolean;

    /**
     * Run-level stop / budget policy (max steps, duration, tokens).
     */
    stopPolicy?: import('../stopPolicy').StopPolicy;

    /**
     * Unified typed event stream. Fired in addition to legacy callbacks.
     */
    onEvent?: import('../events').WorkflowEventHandler;

    /**
     * Privacy-redacted v2 event stream with run/sequence/path correlation.
     * Legacy `onEvent` remains unredacted and source-compatible.
     */
    onEventV2?: import('../observability').WorkflowEventV2Handler;

    /** Redaction policy for exported v2 events. Defaults to privacy-safe. */
    eventRedaction?: import('../observability').RedactionOptions;

    /** Optional OpenTelemetry event sink. No SDK is loaded by core. */
    otel?: import('../observability').OtelWorkflowAdapter;

    /**
     * Parent abort signal for nested/subflow adapters.
     * When aborted, the child adapter's controller aborts too.
     * @internal
     */
    _parentSignal?: AbortSignal;

    /**
     * Enable strict Zod validation of node.data (default: false).
     * When true, node data is validated against type-specific schemas.
     * Existing workflows with loosely-typed data may fail validation.
     */
    strictDataValidation?: boolean;
}

/** Resume metadata to continue from a failed node without re-running parents. */
export interface ResumeFromOptions {
    /** Node ID to restart from. */
    startNodeId: string;
    /** Per-node outputs collected so far. */
    nodeOutputs: Record<string, string>;
    /** Per-node typed values collected so far. */
    nodeValues?: Record<string, import('../gateway/types').JsonValue>;
    /** Execution order captured up to the failure point. */
    executionOrder?: string[];
    /** Last active node before failure. */
    lastActiveNodeId?: string;
    /** Session messages accumulated during prior execution. */
    sessionMessages?: ChatMessage[];
    /** Suggested current input (usually last output). */
    resumeInput?: string;
    /** Final node id if known. */
    finalNodeId?: string;
    /**
     * Full pending queue restored from a wave-boundary RunSnapshot (R7.AC2).
     * When set, the executor seeds the BFS queue with these nodes instead of
     * only `startNodeId`, so diamond/parallel pending work resumes identically.
     */
    pendingNodes?: string[];
    /** Nested subflow path restored from a durable snapshot. */
    subflowPath?: string[];
    /** Already-executed node awaiting review, including its chosen route. */
    pendingReview?: {
        nextNodes: string[];
        value?: import('../gateway/types').JsonValue;
    };
    /** Pending HITL request id when resuming a durable pause. */
    pendingHITLRequestId?: string;
    /** HITL response to apply on resume (skips waiting). */
    pendingHITLResponse?: HITLResponse;
}

/** Context passed to node executors during execution */
export interface ExecutionContext {
    /** Input text for the current execution step */
    input: string;
    /**
     * Typed value from the single upstream node, when that node emitted one.
     * `input` remains the stable string projection for backwards compatibility.
     */
    value?: import('../gateway/types').JsonValue;
    /** Conversation history */
    history: ChatMessage[];
    /** Long-term memory adapter (developer-provided or default) */
    memory: MemoryAdapter;
    /** Multimodal attachments for this execution */
    attachments?: Attachment[];
    /** Callback for streaming tokens */
    onToken?: (token: string) => void;
    /** Callback for streaming reasoning/thinking tokens */
    onReasoning?: (token: string) => void;
    /** Outputs from previous nodes, keyed by node ID */
    outputs: Record<string, string>;
    /** Chain of executed node IDs leading to this point */
    nodeChain: string[];
    /** Abort signal for cancellation */
    signal?: AbortSignal;
    /** Get a node by ID to access its metadata/label */
    getNode: (id: string) => WorkflowNode | undefined;
    /** Get outgoing edges from a specific node and handle */
    getOutgoingEdges: (nodeId: string, sourceHandle?: string) => WorkflowEdge[];
    /** Global tool call handler */
    onToolCall?: (name: string, args: any) => Promise<string>;
    /** Tool call lifecycle handler */
    onToolCallEvent?: (event: ToolCallEvent) => void;
    /** Session ID for the current execution */
    sessionId?: string;
    /** Execute a subgraph (e.g., for loops) */
    executeSubgraph?: (
        startNodeId: string,
        input: string,
        options?: { nodeOverrides?: Record<string, any> }
    ) => Promise<{ output: string }>;
    /** Execute a complete workflow (for subflows) */
    executeWorkflow?: (
        workflow: WorkflowData,
        input: ExecutionInput,
        options?: Partial<ExecutionOptions>
    ) => Promise<ExecutionResult>;
    /** Registry for subflows */
    subflowRegistry?: SubflowRegistry;
    /** Custom evaluators for while loops */
    customEvaluators?: Record<
        string,
        (
            context: {
                currentInput: string;
                session: Session;
                memory: MemoryAdapter;
                outputs: Record<string, string>;
            },
            loopState: {
                iteration: number;
                outputs: string[];
                lastOutput: string | null;
            }
        ) => Promise<boolean> | boolean
    >;
    /** Enable debug logging for LLM calls and routing decisions */
    debug?: boolean;
    /** Default model to use when node doesn't specify one */
    defaultModel?: string;
    /** Current subflow nesting depth (for enforcing maxSubflowDepth) */
    subflowDepth?: number;
    /** Maximum subflow nesting depth (from ExecutionOptions) */
    maxSubflowDepth?: number;
    /** Global tools available to all agents (with handlers for execution) */
    tools?: ExecutableToolDefinition[];
    /** Typed, policy-aware tools available to all agents. */
    workflowTools?: import('../tools').WorkflowTool[];
    /** Local executor policy, independent from model tool-call parallelism. */
    toolExecutionPolicy?: import('../tools').ToolExecutionPolicy;
    /** Approval callback for tools gated by policy. */
    toolApprovalGate?: import('../tools').ToolApprovalGate;
    toolReconciler?: import('../tools').ToolReconciler;
    /** Whether models may emit parallel tool calls. */
    parallelToolCalls?: boolean;
    /** Permissions granted to this node (`undefined` preserves legacy access). */
    permissions?: string[];
    /** Provider-neutral gateway used by every native LLM-backed extension. */
    modelGateway?: import('../gateway').ModelGateway;
    /** Explicitly configured agent-loop backends. */
    agentBackends?: Record<string, import('../agent').AgentLoopBackend>;
    /** Allocate a stable per-run model-call identifier. */
    createModelCallId?: (nodeId: string) => string;
    /** Model lifecycle hooks used by the v2 event bridge/run aggregation. */
    onModelCallStart?: (
        callId: string,
        nodeId: string,
        request: import('../gateway').ModelRequest
    ) => void;
    onModelCallFinish?: (
        callId: string,
        nodeId: string,
        request: import('../gateway').ModelRequest,
        result: import('../gateway').ModelCallResult
    ) => void;
    onModelCallError?: (
        callId: string,
        nodeId: string,
        request: import('../gateway').ModelRequest,
        error: Error
    ) => void;
    /** Tool journal lifecycle hooks used by telemetry. */
    onToolIntent?: (intent: import('../tools').ToolIntent) => void;
    onToolApproval?: (event: {
        callId: string;
        toolName: string;
        approved: boolean;
    }) => void;
    onToolReceipt?: (
        receipt: import('../tools').ToolReceipt,
        reused?: boolean
    ) => void;
    /** Durable run identity and receipt store for tool replay safety. */
    runId?: string;
    runStore?: import('../runstore').RunStore;
    /** Maximum tool call iterations (from node or global options) */
    maxToolIterations?: number;
    /** Behavior when max tool iterations is reached */
    onMaxToolIterations?: 'warning' | 'error' | 'hitl';
    /** HITL callback for human-in-the-loop requests */
    onHITLRequest?: (
        request: import('../hitl').HITLRequest
    ) => Promise<import('../hitl').HITLResponse>;
    /** Current workflow name for HITL context */
    workflowName?: string;
    /** Token counter instance for estimating usage */
    tokenCounter?: TokenCounter;
    /** Compaction configuration (if enabled) */
    compaction?: CompactionConfig;
    /** Callback to report token usage for the current node */
    onTokenUsage?: (usage: TokenUsageDetails) => void;
    /** Callback for parallel branch token streaming */
    onBranchToken?: (
        branchId: string,
        branchLabel: string,
        token: string
    ) => void;
    /** Callback for parallel branch reasoning/thinking token streaming */
    onBranchReasoning?: (
        branchId: string,
        branchLabel: string,
        token: string
    ) => void;
    /** Callback when a parallel branch starts */
    onBranchStart?: (branchId: string, branchLabel: string) => void;
    /** Callback when a parallel branch completes */
    onBranchComplete?: (
        branchId: string,
        branchLabel: string,
        output: string
    ) => void;
    /** Callback when a loop iteration starts */
    onLoopIteration?: (iteration: number, maxIterations: number) => void;
    /** Callback for non-fatal warnings (e.g., router fallback) */
    onWarning?: (message: string) => void;
    /**
     * Assert stop/budget policy still allows another LLM step.
     * Throws BudgetExceededError when exhausted.
     */
    assertBudget?: () => void;
    /**
     * Record one LLM chat round (+ optional actual token count) toward stop policy.
     */
    recordLlmStep?: (tokens?: number, costUsd?: number) => void;
}

/** Execution adapter interface */
export interface ExecutionAdapter {
    /** Execute a workflow with the given input */
    execute(
        workflow: WorkflowData,
        input: ExecutionInput,
        callbacks: ExecutionCallbacks
    ): Promise<ExecutionResult>;

    /** Stop the current execution */
    stop(): void;

    /** Check if execution is currently running */
    isRunning(): boolean;

    /** Get model capabilities */
    getModelCapabilities(modelId: string): Promise<ModelCapabilities | null>;

    /** Check if model supports a specific modality */
    supportsModality(
        modelId: string,
        modality: InputModality
    ): Promise<boolean>;
}
