// bao://receipt/<runId> opens a saved run's receipt in Runs.

export interface BaoLink {
  kind: "receipt";
  id: string;
}

export type OpenedView = { kind: "receipt"; id: string; link: string; request: number };

export function parseBaoLink(link: string): BaoLink | null {
  const match = link.trim().match(/^bao:\/\/receipt\/([A-Za-z0-9_-]+)$/);
  return match?.[1] ? { kind: "receipt", id: match[1] } : null;
}

export function receiptLink(id: string): string {
  return `bao://receipt/${id}`;
}
