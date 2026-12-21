# Synthetic WebSocket Simulator

The simulator emits the same versioned `hello`, `telemetry`, `heartbeat`, and
`end` messages consumed by the in-browser streaming adapter. It supports
multiple deterministic sources and nine declared communication fault scenarios.
All generated data is synthetic and unclassified.

Each heartbeat reports how many messages its source has lost to the simulator's queue since the run began. The workbench adds these per-source losses to its own receive-queue drops. In the in-browser demo, it observes the producer queue directly.

If the simulator is unavailable through every reconnection attempt, the workbench displays **Reconnect limit reached**. Start the simulator and choose **Connect local simulator** again for a fresh retry budget.

Run it after project dependencies are installed:

```powershell
pnpm simulator
```

Example with reproducible communications faults:

```powershell
pnpm simulator -- --seed 2021 --sources 3 --faults latency,jitter,dropped-packet,duplicate,reorder,stale-heartbeat,disconnect,queue-pressure
```

The `ws` runtime package and its TypeScript declarations are expected to be
provided by the root project. Run `pnpm simulator -- --help` for all options.
