// Friendly aliases for the generated backend schema (src/api/schema.d.ts is generated — do not edit).
import type { components } from "./schema";

type S = components["schemas"];
export type Project = S["Project"];
export type Design = S["Design"];
export type Scenario = S["Scenario"];
export type CellDefinition = S["CellDefinition"];
export type Material = S["Material"];
export type Component = Design["components"][number];
export type CellInstance = S["CellInstance"];
export type EnclosureComponent = S["EnclosureComponent"];
export type CoolingPlateComponent = S["CoolingPlateComponent"];
export type FanComponent = S["FanComponent"];
export type HolderComponent = S["HolderComponent"];
export type SensorComponent = S["SensorComponent"];
export type ParallelGroup = S["ParallelGroup"];
export type ProtocolStep = Scenario["protocol"][number];
export type LeafStep = S["RepeatStep"]["steps"][number];
export type Termination = S["Termination"];
export type PreflightReport = S["PreflightReport"];
export type Issue = S["Issue"];
export type RunInfo = S["RunInfo"];
export type RunRequest = S["RunRequest"];
export type BMSConfig = S["BMSConfig"];
export type Provenance = S["Provenance"];
export type Table2D = S["Table2D"];
export type Table1D = S["Table1D"];
export type ScheduledEvent = S["ScheduledEvent"];
export type ComponentType = Component["type"];
export type Engine = "pack_network" | "pybamm_cell";

export interface ResultMeta {
  engine: Engine;
  engine_version: string;
  status: string;
  message: string;
  model: Record<string, unknown>;
  solver: Record<string, unknown>;
  design_hash: string;
  scenario_hash: string;
  cell_ids: string[];
  group_ids: string[];
  group_cells: string[][];
  node_ids: string[];
  node_kinds: string[];
  node_labels: string[];
  cell_node_index: number[];
  sensor_ids: string[];
  sensor_attached: string[];
  sensor_used_by_bms: boolean[];
  loop_ids: string[];
  fan_ids: string[];
  events: ResultEvent[];
  steps: StepSummary[];
  metrics: Record<string, any>;
  parameter_sources: Record<string, any>;
  assumptions: string[];
  not_modelled: string[];
  warnings: Issue[];
  seed: number | null;
  study_cell_def_id?: string;
  study_cell_name?: string;
  interpolation_note?: string;
  soc_note?: string;
}
export interface ResultEvent { t_s: number; kind: string; severity: "info" | "warning" | "error"; message: string;
  component_ids: string[]; data: Record<string, unknown> }
export interface StepSummary { index: number; step_id: string; kind: string; label?: string; t_start_s: number;
  t_end_s: number; end_reason: string; charge_Ah: number; energy_Wh: number; T_max_K: number }
export interface ResultPayload {
  meta: ResultMeta;
  series: Record<string, (number | null)[]>;
  matrices: Record<string, (number | null)[][]>;
  n_total_samples: number;
  n_sent: number;
  decimated: boolean | null;
  decimation_note: string | null;
  run: RunInfo;
}
