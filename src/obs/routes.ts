import type { AdditionalRoute } from "../server/http";
import { type MetricsOptions, createMetricsHandler } from "./metrics";

export function createObservabilityRoutes(options: MetricsOptions): AdditionalRoute[] {
  return [
    {
      method: "GET",
      path: "/metrics",
      handler: createMetricsHandler(options),
    },
  ];
}
