/** What apps/api/src/testing/e2e-stack.ts prints. */
export interface Stack {
  apiUrl: string;
  /** An API key of the owner's workspace, as a script would hold. */
  apiKey: string;
  authDatabaseUrl: string;
  dashboardPrivateKey: string;
  controlUrl: string;
  receiverUrl: string;
  seed: {
    hostile: string;
    replayOne: { destinationId: string; deliveryId: string };
    stale: { destinationId: string; deliveryId: string };
    bulk: { destinationId: string; deliveryIds: string[] };
    toPause: { destinationId: string };
    routed: { routeId: string };
  };
}
