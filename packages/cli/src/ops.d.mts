export function addLane(laneId?: number, budget?: bigint): Promise<unknown>;
/** Add a lane for another computer. Resolves with the file that connects it. */
export function connectComputer(budget: bigint): Promise<object>;
export function connectionFile(laneId: number): object;
export function computers(): number[];
export function guardianRecover(): Promise<unknown>;
export function conflictFreeze(): Promise<unknown>;
export function ownerFreeze(): Promise<unknown>;
export function ownerUnfreeze(): Promise<unknown>;
export function cancelRecovery(): Promise<unknown>;
export function setPolicy(opts: {
  maxPayment: bigint;
  dailyLimit: bigint;
  recipients: string[];
}): Promise<unknown>;
export function proposeRecovery(): Promise<unknown>;
