# Probe contracts

M1's probe interface lives in `src/core/types.ts` and is implemented by the scenario-scoped `EventLedger.probe(id)`. M2 uses these probes in the scoped HTTP exchange and stalled upstream fixture. Additional application/framework probes require explicit lifecycle evidence. There is no global interception. A probe represents one operation occurrence; use separate IDs for independent work.
