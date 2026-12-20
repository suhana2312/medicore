import type { AppConfig } from '../config.js';
import { AppError, MetricsRegistry, uuid } from '../lib.js';
import type { MemoryHospitalStore } from '../store/memoryStore.js';
import type { AgentApproval, AgentRun, AuthUser } from '../types.js';
import { executeMcpTool } from '../mcp/toolRegistry.js';
import { detectPromptInjection } from '../ai/safety.js';

export interface StartAgentInput {
  goal: string;
  requestedAction?: {
    toolName: 'propose_appointment_booking' | 'propose_patient_notification';
    args: Record<string, unknown>;
  };
  idempotencyKey?: string;
}

/**
 * Bounded Stateful Agentic Workflow Orchestrator (AI Extension 07 & 08)
 * Explicit state graph:
 *   classify_intent -> authorize_and_retrieve -> plan_tool_calls -> policy_gate
 *     -> (write action?) await_human_approval -> execute_tools -> synthesize_response -> completed
 *     -> (injection / runaway / denied?) escalated | failed
 */
export function runAgentWorkflow(params: {
  config: AppConfig;
  store: MemoryHospitalStore;
  metrics: MetricsRegistry;
  user: AuthUser;
  correlationId: string;
  input: StartAgentInput;
}): { run: AgentRun; approval?: AgentApproval } {
  const { config, store, metrics, user, correlationId, input } = params;
  const now = new Date().toISOString();
  const maxIterations = config.AGENT_MAX_STEPS;

  const run: AgentRun = {
    id: uuid(),
    tenantId: user.tenantId,
    userId: user.id,
    userRole: user.role,
    correlationId,
    currentState: 'classify_intent',
    iterationCount: 0,
    maxIterations,
    status: 'running',
    checkpoint: {
      goal: input.goal,
      stepsExecuted: [] as string[],
      citations: [] as unknown[],
    },
    createdAt: now,
    updatedAt: now,
  };
  store.agentRuns.push(run);

  const trace = (state: AgentRun['currentState']) => {
    run.iterationCount += 1;
    if (run.iterationCount > run.maxIterations || store.incidentFlags.simulatedRunawayToolLoop) {
      run.currentState = 'escalated';
      run.status = 'escalated';
      run.escalatedReason = 'MAX_ITERATIONS_EXCEEDED: Bounded loop guardrail stopped runaway execution.';
      run.updatedAt = new Date().toISOString();
      store.appendAudit({
        tenantId: user.tenantId,
        correlationId,
        actorId: user.id,
        actorRole: user.role,
        action: 'AGENT_RUNAWAY_STOPPED',
        resourceType: 'agent_run',
        resourceId: run.id,
        outcome: 'denied',
        metadata: { iterations: run.iterationCount, maxIterations },
      });
      return false;
    }
    run.currentState = state;
    (run.checkpoint.stepsExecuted as string[]).push(state);
    run.updatedAt = new Date().toISOString();
    return true;
  };

  // Node 1: classify_intent + prompt injection check
  if (!trace('classify_intent')) return { run };
  const inj = detectPromptInjection(input.goal);
  if (inj.flagged) {
    run.currentState = 'escalated';
    run.status = 'escalated';
    run.escalatedReason = 'PROMPT_INJECTION_DETECTED';
    run.checkpoint.safetyRule = inj.matchedRule;
    store.appendAudit({
      tenantId: user.tenantId,
      correlationId,
      actorId: user.id,
      actorRole: user.role,
      action: 'AGENT_INJECTION_BLOCKED',
      resourceType: 'agent_run',
      resourceId: run.id,
      outcome: 'denied',
      metadata: { matchedRule: inj.matchedRule },
    });
    return { run };
  }

  // Node 2: authorize_and_retrieve (RAG read-only tool)
  if (!trace('authorize_and_retrieve')) return { run };
  const kbRes = executeMcpTool(
    'search_clinical_kb',
    { query: input.goal },
    { store, metrics, user, correlationId }
  );
  run.checkpoint.citations = (kbRes.output as { hits?: unknown[] })?.hits ?? [];

  // Node 3: plan_tool_calls
  if (!trace('plan_tool_calls')) return { run };
  const plannedWrite = input.requestedAction;

  // Node 4: policy_gate
  if (!trace('policy_gate')) return { run };
  if (plannedWrite) {
    const idemKey = input.idempotencyKey ?? `agent-approval-${run.id}`;
    const existingApproval = store.agentApprovals.find(
      (a) => a.tenantId === user.tenantId && a.idempotencyKey === idemKey
    );
    if (existingApproval) {
      run.currentState = existingApproval.status === 'approved' ? 'completed' : 'await_human_approval';
      run.status = existingApproval.status === 'approved' ? 'completed' : 'awaiting_approval';
      return { run, approval: existingApproval };
    }

    // Node 5: await_human_approval (HITL gate before ANY write tool!)
    if (!trace('await_human_approval')) return { run };
    const approval: AgentApproval = {
      id: uuid(),
      tenantId: user.tenantId,
      runId: run.id,
      toolName: plannedWrite.toolName,
      sanitizedArgs: plannedWrite.args,
      proposedSummary: `Agent proposes '${plannedWrite.toolName}' for goal: ${input.goal.slice(0, 120)}`,
      status: 'pending',
      requestedBy: user.id,
      idempotencyKey: idemKey,
      createdAt: new Date().toISOString(),
    };
    store.agentApprovals.push(approval);
    run.status = 'awaiting_approval';
    run.checkpoint.approvalId = approval.id;
    store.appendAudit({
      tenantId: user.tenantId,
      correlationId,
      actorId: user.id,
      actorRole: user.role,
      action: 'AGENT_APPROVAL_REQUESTED',
      resourceType: 'agent_approval',
      resourceId: approval.id,
      outcome: 'allowed',
      metadata: { toolName: plannedWrite.toolName, runId: run.id },
    });
    return { run, approval };
  }

  // Read-only path: synthesize_response -> completed
  if (!trace('synthesize_response')) return { run };
  const hits = (run.checkpoint.citations as Array<{ sourceId: string; snippet: string }>) ?? [];
  run.checkpoint.summary =
    hits.length > 0
      ? `Retrieved ${hits.length} authorized reference(s): ${hits.map((h) => h.sourceId).join(', ')}.`
      : 'No authorized documents matched the request; no write action was proposed.';
  run.currentState = 'completed';
  run.status = 'completed';
  run.updatedAt = new Date().toISOString();
  return { run };
}

export function decideAgentApproval(params: {
  store: MemoryHospitalStore;
  metrics: MetricsRegistry;
  user: AuthUser;
  correlationId: string;
  approvalId: string;
  decision: 'approved' | 'rejected';
  note?: string;
}): { approval: AgentApproval; run: AgentRun; executionResult?: unknown } {
  const { store, metrics, user, correlationId, approvalId, decision, note } = params;
  const approval = store.agentApprovals.find(
    (a) => a.id === approvalId && a.tenantId === user.tenantId
  );
  if (!approval) {
    throw new AppError(404, 'APPROVAL_NOT_FOUND', 'Approval request not found.');
  }
  const run = store.agentRuns.find((r) => r.id === approval.runId && r.tenantId === user.tenantId);
  if (!run) {
    throw new AppError(404, 'AGENT_RUN_NOT_FOUND', 'Associated agent run not found.');
  }

  // Idempotent return if already decided
  if (approval.status !== 'pending') {
    return { approval, run, executionResult: run.checkpoint.executionResult };
  }

  // Only authorized staff roles can approve consequential actions
  if (!['admin', 'doctor', 'receptionist'].includes(user.role)) {
    throw new AppError(403, 'FORBIDDEN', 'Your role cannot approve consequential agent actions.');
  }

  approval.status = decision;
  approval.decidedBy = user.id;
  approval.decisionNote = note;
  approval.decidedAt = new Date().toISOString();

  if (decision === 'rejected') {
    run.currentState = 'escalated';
    run.status = 'escalated';
    run.escalatedReason = note ? `Rejected by reviewer: ${note}` : 'Rejected by human reviewer';
    run.updatedAt = new Date().toISOString();
    store.appendAudit({
      tenantId: user.tenantId,
      correlationId,
      actorId: user.id,
      actorRole: user.role,
      action: 'AGENT_APPROVAL_REJECTED',
      resourceType: 'agent_approval',
      resourceId: approval.id,
      outcome: 'allowed',
      metadata: { toolName: approval.toolName, note },
    });
    return { approval, run };
  }

  // Execute approved write tool with approval idempotency key!
  const toolRes = executeMcpTool(
    approval.toolName,
    approval.sanitizedArgs,
    { store, metrics, user, correlationId, idempotencyKey: approval.idempotencyKey },
    { bypassApprovalGate: true }
  );

  run.currentState = 'completed';
  run.status = 'completed';
  run.checkpoint.executionResult = toolRes.output;
  run.updatedAt = new Date().toISOString();

  store.appendAudit({
    tenantId: user.tenantId,
    correlationId,
    actorId: user.id,
    actorRole: user.role,
    action: 'AGENT_APPROVAL_EXECUTED',
    resourceType: 'agent_approval',
    resourceId: approval.id,
    outcome: 'allowed',
    metadata: { toolName: approval.toolName, approvedBy: user.id },
  });

  return { approval, run, executionResult: toolRes.output };
}
