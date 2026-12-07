#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ORCH_DIR="$ROOT_DIR/packages/orchestrator"
AGENT_DIR="$ROOT_DIR/packages/agent"

ORCH_PID=""
AGENT_PIDS=()

cleanup() {
  echo ""
  echo "Shutting down PiPan..."
  for pid in "${AGENT_PIDS[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  kill "$ORCH_PID" 2>/dev/null || true
  wait 2>/dev/null || true
  echo "PiPan stopped."
}
trap cleanup EXIT INT TERM

echo "=== PiPan ==="
echo "Starting orchestrator..."
(cd "$ORCH_DIR" && node dist/index.js) &
ORCH_PID=$!

# Wait for orchestrator to be ready
for i in $(seq 1 30); do
  if curl -s http://localhost:4000/api/agents >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

echo "Orchestrator running (PID $ORCH_PID)"

echo "Starting agent pi-001..."
(cd "$AGENT_DIR" && ORCHESTRATOR_URL=http://localhost:4000 WS_URL=ws://localhost:4000 AGENT_NAME=pi-001 ACP_PORT=4001 node dist/index.js) &
AGENT_PIDS+=($!)

echo "Starting agent pi-002..."
(cd "$AGENT_DIR" && ORCHESTRATOR_URL=http://localhost:4000 WS_URL=ws://localhost:4000 AGENT_NAME=pi-002 ACP_PORT=4002 node dist/index.js) &
AGENT_PIDS+=($!)

echo ""
echo "=== PiPan is up ==="
echo "Orchestrator API: http://localhost:4000"
echo "  Agents:         http://localhost:4000/api/agents"
echo "  Tasks:          http://localhost:4000/api/tasks"
echo "  Memory:         http://localhost:4000/api/memory"
echo "  Improvements:   http://localhost:4000/api/improvements/<agentId>"
echo ""
echo "Agent pi-001 ACP: http://localhost:4001/acp/rpc"
echo "Agent pi-002 ACP: http://localhost:4002/acp/rpc"
echo ""
echo "Example:"
echo "  curl -X POST http://localhost:4000/api/tasks -H 'Content-Type: application/json' \\"
echo "    -d '{\"type\":\"bash\",\"payload\":{\"command\":\"uname -a\"}}'"
echo ""
echo "Press Ctrl+C to stop all services."

# Wait forever until interrupted
wait
