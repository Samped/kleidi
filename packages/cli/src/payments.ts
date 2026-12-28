/** The signer's records, as the dashboard and the website show them. */
/** What the page may know about a payment. Signed entries and purchase challenges are left out. */
export type Row = {
  requestId: string;
  to: string;
  amount: string;
  status: string;
  laneId: number;
  step: number;
  keyHash?: string;
  txHash?: string;
  url?: string;
  kind: "direct" | "purchase" | "x402" | "pool";
  at?: number;
};

export function purchaseUrl(purchase?: string): string | undefined {
  try {
    return purchase ? JSON.parse(purchase).url : undefined;
  } catch {
    return undefined;
  }
}

/** Newest first. Payments from before times were recorded stay in the order they were made. */
export function newestFirst(rows: Row[]) {
  return rows.reverse().sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

export function paymentRows(saved: Record<string, any>): Row[] {
  const records = Object.values(saved);
  // Each payment names the key that follows it, which is how the key it used is known.
  const keys = new Map(records.map((rec) => [`${rec.laneId}:${rec.step + 1}`, rec.nextKeyHash]));
  return newestFirst(
    records.map((rec) => {
      const url = purchaseUrl(rec.purchase);
      return {
        requestId: rec.requestId,
        to: rec.to,
        amount: rec.amount,
        status: rec.status,
        laneId: rec.laneId,
        step: rec.step,
        keyHash: keys.get(`${rec.laneId}:${rec.step}`),
        txHash: rec.txHash,
        url,
        kind: rec.commitmentHex ? "pool" : rec.handedOver ? "x402" : url ? "purchase" : "direct",
        at: rec.confirmedAt ?? rec.createdAt,
      };
    }),
  );
}
