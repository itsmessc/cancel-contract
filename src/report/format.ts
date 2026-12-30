import { findingDescriptions, toReport } from './report.js';
import type { ContractResult, EvidenceEvent, Finding } from '../core/types.js';

function finding(f: Finding): string {
  return [f.code, f.operation === undefined ? '' : 'operation #' + f.operation,
    f.signal ?? '', f.evidenceSeq === undefined ? '' : 'event #' + f.evidenceSeq]
    .filter(Boolean).join(' ') + ': ' + findingDescriptions[f.code];
}
function event(e: EvidenceEvent): string {
  const detail = e.kind === 'action' ? 'action ' + e.action :
    'operation #' + e.operation + ' ' + e.kind + ' ' + e.signal;
  return '  #' + e.seq + ' +' + e.ms.toFixed(3) + 'ms [' + e.phase + '] ' + detail;
}
function time(value: number | null): string { return value === null ? 'not observed' : value.toFixed(3) + 'ms'; }

/** Core results contain only enums, operation ordinals and numeric timestamps. */
export function formatResult(result: ContractResult): string {
  const report = toReport(result);
  const lines = [
    report.status + ' (' + report.action + ', ' + report.withinMs + 'ms observation)',
    'Assessment: ' + report.assessment.status + '; cleanup: ' + report.cleanup,
    'Action: ' + time(report.actionMs),
    'Deadline: ' + time(report.deadlineMs),
    'Observation closed: ' + time(report.observationClosedMs),
  ];
  for (const o of report.operations) lines.push('  operation #' + o.operation + ': ' + o.policy);
  for (const f of report.assessment.findings) lines.push('  ' + finding(f));
  if (report.cleanupFinding) lines.push('  ' + finding(report.cleanupFinding));
  if (report.transport) {
    const t=report.transport;
    lines.push('HTTP/1.1 ' + t.phase + ': client operation #' + t.clientOperation +
      ', status ' + (t.statusCode ?? 'not received') + ', chunks ' + t.chunksSeen);
    const r=t.cleanupResources;
    lines.push('Owned resources after cleanup: servers=' + r.servers + ', sockets=' + r.serverSockets +
      ', exchanges=' + r.exchanges + ', timers=' + r.timers);
  }
  lines.push('Timeline:');
  for (const e of report.timeline) lines.push(event(e));
  return lines.join('\n');
}
export function resultJSON(result: ContractResult): string {
  return JSON.stringify(toReport(result), null, 2);
}
