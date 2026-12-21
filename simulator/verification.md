# Verify a synthetic WebSocket run

Use two PowerShell terminals in the repository root with Node 22 and the project
dependencies installed. Run this on a trusted machine. The simulator opens a
listening port, so keep it off public networks.

## Capture a complete run

Start the server in terminal A. The first client starts the simulation.

```powershell
node --import tsx simulator/server.ts --port 18421 --sources 2 --samples 10 --interval-ms 25 --seed 7
```

After the listening message appears, run this in terminal B to save a temporary
JSON capture. The client uses the project's existing WebSocket dependency.

```powershell
$capture = @'
import { WebSocket } from 'ws';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

const socket = new WebSocket('ws://127.0.0.1:18421');
const messages = [];
const timer = setTimeout(() => socket.terminate(), 10000);
socket.on('message', data => messages.push(JSON.parse(data.toString())));
socket.on('close', code => {
  clearTimeout(timer);
  if (code !== 1000 || !messages.length) throw new Error('Incomplete capture, close code ' + code);
  const path = join(tmpdir(), 'flight-' + randomUUID() + '.json');
  writeFileSync(path, JSON.stringify(messages));
  console.log(path);
});
'@
$path = $capture | node --input-type=module
if ($LASTEXITCODE -ne 0) { throw 'Capture failed' }
$messages = Get-Content -Raw -LiteralPath $path | ConvertFrom-Json
$messages | Group-Object sourceId, type | Select-Object Name, Count
```

Each of `sim-01` and `sim-02` should produce one hello, ten telemetry messages,
one heartbeat and one end. Each source starts at sequence 0 and ends at 12.
The heartbeat and end both refer to the time of the last sample.

Press Ctrl+C in terminal A after each capture. The server stays open after a
normal close and a second client cannot restart a finished run. If the client
times out, restart the server and connect only the capture client.

## Compare repeated runs

Keep terminal B open. Restart the same command in terminal A, then compare
the telemetry in terminal B. Exclude heartbeat uptime because it measures
elapsed wall time and can vary between runs.

```powershell
$secondPath = $capture | node --input-type=module
if ($LASTEXITCODE -ne 0) { throw 'Second capture failed' }
$second = Get-Content -Raw -LiteralPath $secondPath | ConvertFrom-Json
function Get-SyntheticTelemetry($run) {
    $run | Where-Object type -eq telemetry | ConvertTo-Json -Depth 5 -Compress
}
(Get-SyntheticTelemetry $messages) -ceq (Get-SyntheticTelemetry $second)
```

Expect `True`. For a negative control, restart with `--seed 8` in place of
`--seed 7` and repeat this comparison against the first capture. Expect
`False` because the measurements include seeded noise. Keep the source count
and order fixed when comparing seeds.

## Diagnose a schema mismatch

Restart terminal A with the schema fault alone. Keep the two-source setup
because this fault targets the first two message positions in the stream.

```powershell
node --import tsx simulator/server.ts --port 18421 --sources 2 --samples 10 --interval-ms 25 --seed 7 --faults schema-mismatch
```

In terminal B, compare the new handshakes with the original capture.

```powershell
$faultPath = $capture | node --input-type=module
if ($LASTEXITCODE -ne 0) { throw 'Fault capture failed' }
$faultRun = Get-Content -Raw -LiteralPath $faultPath | ConvertFrom-Json
($messages + $faultRun) | Where-Object type -eq hello |
    Select-Object sourceId, protocolVersion, schemaVersion
```

Both sources still use protocol `1.0.0`. The advertised schema changes from
`telemetry.synthetic.v1` to `unsupported.synthetic.v999`. A successful WebSocket
connection and a readable envelope alone cannot establish schema compatibility.
Stop the simulator with Ctrl+C and omit `--faults` to restore the original setup.
