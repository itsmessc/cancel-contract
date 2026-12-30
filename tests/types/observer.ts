import { watchOperation } from 'cancel-contract';
import type { Probe, OperationObserver, OperationSnapshot } from 'cancel-contract';
declare const probe: Probe;
const observed: OperationSnapshot={state:'running',released:false};
const watcher:OperationObserver=watchOperation(probe,{read:()=>observed});
void watcher;
// @ts-expect-error a status must explicitly state release
watchOperation(probe,{read:()=>({state:'cancelled'})});
