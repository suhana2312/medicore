/**
 * MediCore MCP-Compatible Adapter (JSON-RPC 2.0 over stdio)
 * Exposes the exact same allowlisted read/write tools with RBAC, schema validation,
 * audit logging, and human-in-the-loop approval enforcement as the REST API.
 */
import readline from 'node:readline';
import { MetricsRegistry } from '../lib.js';
import { executeMcpTool, MCP_TOOLS } from './toolRegistry.js';
import { IDS, MemoryHospitalStore } from '../store/memoryStore.js';

const store = new MemoryHospitalStore();
const metrics = new MetricsRegistry();

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });

rl.on('line', (line) => {
  try {
    const req = JSON.parse(line) as { id?: string | number; method: string; params?: Record<string, unknown> };
    if (req.method === 'tools/list') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { tools: MCP_TOOLS } }) + '\n');
      return;
    }
    if (req.method === 'tools/call') {
      const name = String(req.params?.name ?? '');
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      const out = executeMcpTool(name, args, {
        store,
        metrics,
        user: {
          id: IDS.USER_DR_PATEL,
          tenantId: IDS.TENANT_MAIN,
          email: 'dr.patel@medicore.demo',
          fullName: 'Dr. Aarav Patel',
          role: 'doctor',
          departmentId: IDS.DEPT_CARD,
        },
        correlationId: `mcp-stdio-${req.id ?? Date.now()}`,
      });
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: out }) + '\n');
      return;
    }
    process.stdout.write(
      JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'Method not found' } }) + '\n'
    );
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32000, message: err instanceof Error ? err.message : 'MCP invocation error' },
      }) + '\n'
    );
  }
});
