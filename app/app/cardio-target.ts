import type { MetricTarget } from "@/lib/training/context-models";

export function hasNumericTarget(target: MetricTarget) {
  return Number.isFinite(target.range?.min) && Number.isFinite(target.range?.max);
}
