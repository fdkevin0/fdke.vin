import dataRaw from "@/lib/tools/gpu-ladder-data.tsv?raw";
import { parseHttpUrl } from "@/utils/url";

export type GpuVendor = "NVIDIA" | "AMD" | "Apple" | "Huawei" | "Intel" | "Google";
export type InterconnectType =
	"nvlink" | "ici" | "infinity_fabric" | "unified" | "hccs" | "xe_link" | "roce" | "pcie";
export type Precision = "fp16" | "fp8" | "int8" | "int4";
export type HardwarePrecision = "fp32" | "fp16" | "bf16" | "fp8" | "int8" | "int4";
export type LadderSortMetric =
	"decodeSingleTps" | "actualDecodeTps" | "prefillTps" | "memBandwidthGbs" | "computeTflops";
export type InfraOptimizationTier =
	"speculative_boost" | "extreme" | "production" | "suboptimal" | "bottlenecked";

export interface GpuSpec {
	id: string;
	name: string;
	vendor: GpuVendor;
	architecture: string;
	releaseYear: number;
	vramGb: number;
	memBandwidthGbs: number;
	fp32Tflops: number;
	fp16Tflops: number;
	bf16Tflops: number | null;
	fp8Tflops: number | null;
	int8Tflops: number;
	int4Tflops: number | null;
	interconnect: InterconnectType;
	interconnectBandwidthGbs: number;
	tdpWatts: number;
	sourceName: string;
	sourceUrl: string;
	calibrationNote: string;
}
export interface LlmModelSpec {
	id: string;
	name: string;
	hfRepoId: string;
	architecture: "dense" | "moe";
	totalParamsB: number;
	activeParamsB: number;
	numLayers: number;
	hiddenSize: number;
	numKeyValueHeads: number;
	headDim: number;
	mlaKvElementsPerLayer?: number | null | undefined;
	defaultPrecision?: Precision | undefined;
}
export interface WorkloadConfig {
	gpuCount: number;
	weightPrecision: Precision;
	kvPrecision: Precision;
	inputTokens: number;
	outputTokens: number;
	batchSize: number;
}
export interface RealWorldSubmission extends WorkloadConfig {
	id: string;
	gpuId: string;
	modelId: string;
	modelName: string;
	totalParamsB?: number | undefined;
	activeParamsB?: number | undefined;
	engine: string;
	actualPrefillTps: number | null;
	actualDecodeSingleTps: number;
	notes: string;
	sourceUrl?: string | undefined;
}
export type DataSourceReference = (typeof DATA_SOURCES_REGISTRY)[number];
export type TheoreticalEvaluation = ReturnType<typeof evaluateGpuPerformance>;
export type InfraEfficiencyReport = ReturnType<typeof evaluateUserSubmission>;
export type ResolvedActualBenchmark = ReturnType<typeof resolveActualBenchmarkForGpu>;

export const PRECISION_BYTES: Record<Precision, number> = {
	fp16: 2,
	fp8: 1,
	int8: 1.05,
	int4: 0.56,
};

type N = number;
type Opt = number | null;

// Parse sectioned headered TSV once at module init; preserves exact catalog objects.
const NUM_COLS = new Set([
	"releaseYear",
	"vramGb",
	"memBandwidthGbs",
	"fp32Tflops",
	"fp16Tflops",
	"int8Tflops",
	"interconnectBandwidthGbs",
	"tdpWatts",
	"totalParamsB",
	"activeParamsB",
	"numLayers",
	"hiddenSize",
	"numKeyValueHeads",
	"headDim",
	"gpuCount",
	"actualDecodeSingleTps",
]);
const OPT_NUM_COLS = new Set(["bf16Tflops", "fp8Tflops", "int4Tflops", "actualPrefillTps"]);
const OMIT_EMPTY_NUM = new Set(["mlaKvElementsPerLayer"]);
const OMIT_EMPTY_STR = new Set(["defaultPrecision", "sourceUrl"]);

const parsed: Record<string, Record<string, unknown>[]> = {};
let cur: { name: string; cols: string[] } | null = null;
for (const line of dataRaw.trim().split(/\r?\n/u)) {
	const cells = line.split("\t");
	if (line.startsWith("#")) {
		cur = { name: (cells[0] ?? "").slice(1), cols: cells.slice(1) };
		parsed[cur.name] = [];
	} else if (cur) {
		const row: Record<string, unknown> = {};
		cur.cols.forEach((col, i) => {
			const v = cells[i] ?? "";
			if (NUM_COLS.has(col)) row[col] = Number(v);
			else if (OPT_NUM_COLS.has(col)) row[col] = v ? Number(v) : null;
			else if (OMIT_EMPTY_NUM.has(col)) {
				if (v) row[col] = Number(v);
			} else if (OMIT_EMPTY_STR.has(col)) {
				if (v) row[col] = v;
			} else row[col] = v;
		});
		parsed[cur.name]?.push(row);
	}
}

export const DATA_SOURCES_REGISTRY = (parsed.sources ?? []) as {
	name: string;
	url: string;
	license: string;
	description: string;
}[];
export const GPU_CATALOG = (parsed.gpus ?? []) as unknown as GpuSpec[];
export const MODEL_CATALOG = (parsed.models ?? []) as unknown as LlmModelSpec[];
const MODEL_NAME_BY_ID = new Map(MODEL_CATALOG.map((m) => [m.id, m.name]));
export const INITIAL_COMMUNITY_SUBMISSIONS: RealWorldSubmission[] = (
	(parsed.submissions ?? []) as unknown as RealWorldSubmission[]
).map((r) => ({
	...r,
	modelName: MODEL_NAME_BY_ID.get(r.modelId) ?? r.modelId,
	inputTokens: 2048,
	outputTokens: 512,
	batchSize: 1,
}));

const round = (n: N, d = 1) => Number(n.toFixed(d));
const posNum = (v: unknown) => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) && n > 0 ? n : null;
};
const makeSpec = (
	base: Pick<
		LlmModelSpec,
		| "id"
		| "name"
		| "hfRepoId"
		| "architecture"
		| "totalParamsB"
		| "activeParamsB"
		| "numLayers"
		| "hiddenSize"
	> &
		Partial<
			Pick<
				LlmModelSpec,
				"numKeyValueHeads" | "headDim" | "mlaKvElementsPerLayer" | "defaultPrecision"
			>
		>,
): LlmModelSpec => ({ numKeyValueHeads: 8, headDim: 128, ...base });
const estLayers = (p: N, xl: N) =>
	p >= 300 ? xl : p >= 65 ? 80 : p >= 25 ? 64 : p >= 12 ? 48 : 32;
const estHidden = (p: N, xl?: N) => (xl && p >= 300 ? xl : p >= 65 ? 8192 : p >= 25 ? 5120 : 4096);

export function parseHuggingFaceModelRef(input: string): string | null {
	const t = input.trim();
	if (!t) return null;
	const norm = /^(?:www\.)?(?:huggingface|hf)\.co(?:\/|$)/iu.test(t) ? `https://${t}` : t;
	let path = norm;
	if (/^https?:\/\//u.test(norm)) {
		try {
			const { hostname, pathname } = new URL(norm);
			if (!/^(?:www\.)?(?:huggingface|hf)\.co$/u.test(hostname.toLowerCase())) return null;
			path = pathname.replace(/^\/+/u, "");
		} catch {
			return null;
		}
	}
	const [org, repo] = path.split("/").filter(Boolean);
	const ok = (s?: string): s is string =>
		Boolean(s && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(s) && !s.includes(".."));
	const clean = ok(org) && ok(repo) ? repo.replace(/\.git$/iu, "") : "";
	return clean ? `${org}/${clean}` : null;
}

export function parseHuggingFaceConfig(
	repoId: string,
	raw: Record<string, unknown>,
	sfTotal?: N | null,
): LlmModelSpec {
	const { text_config: tc, quantization_config: qc } = raw;
	const c = (tc && typeof tc === "object" ? tc : raw) as Record<string, unknown>;
	const pos = (v: unknown, fb: N) => posNum(v) ?? fb;
	const h = pos(c.hidden_size ?? c.n_embd, 4096);
	const L = pos(c.num_hidden_layers ?? c.n_layer ?? c.num_layers, 32);
	const heads = pos(c.num_attention_heads ?? c.n_head, 32);
	const kv = pos(c.num_key_value_heads ?? c.num_kv_heads ?? c.multi_query_group_num, heads);
	const hd = pos(c.head_dim, Math.round(h / heads));
	const inter = pos(c.intermediate_size ?? c.ffn_hidden_size, h * 4);
	const nExp = pos(c.n_routed_experts ?? c.num_local_experts ?? c.num_experts, 1);
	const actExp = pos(c.num_experts_per_tok ?? c.num_selected_experts ?? c.top_k, 1);
	const shExp = pos(c.n_shared_experts ?? c.num_shared_experts, 0);
	const isMoe = nExp > 1;
	const moeL = isMoe ? Math.max(0, L - pos(c.first_k_dense_replace, 0)) : 0;

	const base =
		2 * pos(c.vocab_size, 128256) * h + L * 2 * h * (heads + kv) * hd + (L - moeL) * 3 * h * inter;
	const expMlp = 3 * h * pos(c.moe_intermediate_size, inter);
	const estTot = base + moeL * (nExp + shExp) * expMlp;
	const estAct = base + moeL * (actExp + shExp) * expMlp;
	const totalB = Math.max(0.1, round((sfTotal && sfTotal > 1e6 ? sfTotal : estTot) / 1e9, 2));
	const activeB = Math.max(
		0.1,
		isMoe ? round(totalB * (estTot > 0 ? Math.min(1, estAct / estTot) : 1), 2) : totalB,
	);
	const kvLora = posNum(c.kv_lora_rank);
	let defaultPrecision: Precision | undefined;
	if (qc && typeof qc === "object") {
		const q = qc as Record<string, unknown>;
		const bits = posNum(q.bits ?? q.w_bit);
		const qm = typeof q.quant_method === "string" ? q.quant_method.toLowerCase() : "";
		if (bits === 4 || /(?:awq|gptq|mxfp4)/u.test(qm)) defaultPrecision = "int4";
		else if (bits === 8 || qm.includes("fp8"))
			defaultPrecision = qm.includes("fp8") ? "fp8" : "int8";
	}
	return makeSpec({
		id: `hf:${repoId.toLowerCase()}`,
		name: repoId.split("/")[1] || repoId,
		hfRepoId: repoId,
		architecture: isMoe ? "moe" : "dense",
		totalParamsB: totalB,
		activeParamsB: activeB,
		numLayers: L,
		hiddenSize: h,
		numKeyValueHeads: kv,
		headDim: hd,
		mlaKvElementsPerLayer: kvLora ? kvLora + pos(c.qk_rope_head_dim, 64) : null,
		defaultPrecision,
	});
}

export function buildCustomModelSpec(o: {
	id?: string | undefined;
	name?: string | undefined;
	hfRepoId?: string | undefined;
	totalParamsB: N;
	activeParamsB: N;
	defaultPrecision?: Precision | undefined;
}): LlmModelSpec {
	const t = Math.max(0.1, round(o.totalParamsB, 2));
	const a = Math.min(t, Math.max(0.1, round(o.activeParamsB, 2)));
	const isMoe = a < t * 0.95;
	return makeSpec({
		id: o.id ?? (isMoe ? `custom:${t}b-a${a}b` : `custom:${t}b`),
		name: o.name?.trim() || (isMoe ? `Custom ${t}B-A${a}B` : `Custom ${t}B`),
		hfRepoId: o.hfRepoId ? (parseHuggingFaceModelRef(o.hfRepoId) ?? "") : "",
		architecture: isMoe ? "moe" : "dense",
		totalParamsB: t,
		activeParamsB: a,
		numLayers: estLayers(t, 96),
		hiddenSize: estHidden(a),
		mlaKvElementsPerLayer: null,
		defaultPrecision: o.defaultPrecision,
	});
}

const QUANT_PATTERNS: readonly [RegExp, Precision][] = [
	[/(?:awq|gptq|int4|w4a16|q4_k|4bit|mxfp4|nvfp4)/iu, "int4"],
	[/(?:fp8|w8a8)/iu, "fp8"],
	[/(?:int8|q8_0|8bit)/iu, "int8"],
];
export function inferModelSpecFromRepoId(repoId: string, sfTotal?: N | null): LlmModelSpec | null {
	const norm = parseHuggingFaceModelRef(repoId) ?? repoId.trim();
	if (!norm) return null;
	const lower = norm.toLowerCase();
	const exact = MODEL_CATALOG.find((x) => x.hfRepoId.toLowerCase() === lower);
	if (exact) return { ...exact };

	const defaultPrecision = QUANT_PATTERNS.find(([re]) => re.test(lower))?.[1];
	const name = norm.split("/")[1] || norm;
	const id = `hf:${lower}`;
	const mk = (t: N, a: N, L: N, h: N, arch: "dense" | "moe" = "moe", kv?: N) =>
		makeSpec({
			id,
			name,
			hfRepoId: norm,
			architecture: arch,
			totalParamsB: t,
			activeParamsB: a,
			numLayers: L,
			hiddenSize: h,
			...(kv !== undefined ? { numKeyValueHeads: kv } : {}),
			defaultPrecision,
		});

	const m1 = name.match(/(\d+(?:\.\d+)?)b[-_ ]a(\d+(?:\.\d+)?)b/iu);
	if (m1) {
		const t = Number(m1[1]);
		return mk(t, Number(m1[2]), t > 100 ? 94 : 48, t > 100 ? 4096 : 2048, "moe", 4);
	}
	const m2 = name.match(/(\d+(?:\.\d+)?)b[-_ ](\d+)e/iu);
	if (m2) return mk(Number(m2[2]) >= 64 ? 400 : 109, Number(m2[1]), 48, 5120);
	const m3 = name.match(/(\d+)x(\d+(?:\.\d+)?)b/iu);
	if (m3) {
		const [n, e] = [Number(m3[1]), Number(m3[2])];
		return mk(round(n * e * 0.82), round(2 * e * 0.92), e >= 20 ? 56 : 32, e >= 20 ? 6144 : 4096);
	}
	const m4 = name.match(/(?:^|[-_ ])(\d+(?:\.\d+)?)b(?:$|[-_ .])/iu);
	if (m4) {
		const p = Number(m4[1]);
		return mk(p, p, estLayers(p, 126), estHidden(p, 16384), "dense");
	}
	const aid = lower.includes("distill")
		? null
		: /deepseek-(?:r1|v3)/u.test(lower)
			? "deepseek-r1-671b"
			: lower.includes("kimi-k2")
				? "kimi-k2-1t-a32b"
				: null;
	const hit = aid && MODEL_CATALOG.find((x) => x.id === aid);
	if (hit)
		return {
			...hit,
			id,
			name,
			hfRepoId: norm,
			defaultPrecision: defaultPrecision ?? hit.defaultPrecision,
		};
	if (sfTotal && sfTotal > 1e6) {
		const p = Math.max(0.1, round(sfTotal / 1e9, 2));
		return buildCustomModelSpec({
			id,
			name,
			hfRepoId: norm,
			totalParamsB: p,
			activeParamsB: p,
			defaultPrecision,
		});
	}
	return null;
}

export const getEffectivePeakTflops = (g: GpuSpec, p: Precision): N =>
	g[`${p}Tflops`] ?? g.fp16Tflops;
export const gpuSupportsHardwarePrecision = (g: GpuSpec, c: HardwarePrecision | "all"): boolean =>
	c === "all" || (g[`${c}Tflops`] ?? 0) > 0;
export const getHardwareTflopsByCapability = (g: GpuSpec, c: HardwarePrecision | "all"): N =>
	g[`${c === "all" ? "fp16" : c}Tflops`] ?? 0;

const INTERCONNECTS: Record<InterconnectType, readonly [string, N, N, N]> = {
	nvlink: ["NVLink", 0.93, 0.91, 8],
	ici: ["ICI", 0.93, 0.91, 8],
	infinity_fabric: ["Infinity Fabric", 0.93, 0.91, 8],
	unified: ["Unified", 0.98, 0.98, 2],
	hccs: ["HCCS", 0.89, 0.86, 15],
	xe_link: ["Xe Link", 0.89, 0.86, 15],
	roce: ["RoCEv2", 0.89, 0.86, 15],
	pcie: ["PCIe", 0.82, 0.78, 38],
};
export function getMultiGpuScaling(ic: InterconnectType, n: N) {
	if (n <= 1) return { computeEfficiency: 1, bandwidthEfficiency: 1, allReduceLatencyUs: 0 };
	const [, c, b, lat] = INTERCONNECTS[ic];
	if (ic === "unified")
		return { computeEfficiency: c, bandwidthEfficiency: b, allReduceLatencyUs: lat };
	const hops = Math.log2(Math.max(1, n));
	return {
		computeEfficiency: round(c ** hops, 4),
		bandwidthEfficiency: round(b ** hops, 4),
		allReduceLatencyUs: lat * hops,
	};
}
export const formatInterconnectName = (ic: InterconnectType): string => INTERCONNECTS[ic][0];
export function getKvCacheBytesPerToken(m: LlmModelSpec, kvPrecision: Precision): N {
	const bytes = PRECISION_BYTES[kvPrecision];
	return m.mlaKvElementsPerLayer && m.mlaKvElementsPerLayer > 0
		? m.numLayers * m.mlaKvElementsPerLayer * bytes
		: 2 * m.numLayers * m.numKeyValueHeads * m.headDim * bytes;
}

export function evaluateGpuPerformance(gpu: GpuSpec, model: LlmModelSpec, w: WorkloadConfig) {
	const c = (x: N) => Math.max(1, Math.floor(x));
	const [gpuCount, inputTokens] = [c(w.gpuCount), c(w.inputTokens)];
	const [outputTokens, batchSize] = [c(w.outputTokens), c(w.batchSize)];
	const { activeParamsB, numLayers, hiddenSize } = model;
	const wBytes = PRECISION_BYTES[w.weightPrecision];
	const weightsVramGb = model.totalParamsB * wBytes;
	const kvBpt = getKvCacheBytesPerToken(model, w.kvPrecision);
	const kvCacheVramGb = (batchSize * (inputTokens + outputTokens) * kvBpt) / 1e9;
	const overheadVramGb = 1.2 * gpuCount + weightsVramGb * 0.06;
	const totalVramGb = weightsVramGb + kvCacheVramGb + overheadVramGb;
	const availableVramGb = gpu.vramGb * gpuCount;
	const vramPct = (totalVramGb / availableVramGb) * 100;
	const vramStatus: "comfortable" | "tight" | "oom" =
		vramPct > 100 ? "oom" : vramPct > 85 ? "tight" : "comfortable";

	const effectiveTflopsPerGpu = getEffectivePeakTflops(gpu, w.weightPrecision);
	const sc = getMultiGpuScaling(gpu.interconnect, gpuCount);
	const prefillFlopsPerToken = 2 * activeParamsB * 1e9 + 4 * numLayers * hiddenSize * inputTokens;
	const totalFlops = gpuCount * effectiveTflopsPerGpu * 1e12 * sc.computeEfficiency;
	const prefillTps = totalFlops / prefillFlopsPerToken;
	const commMs = (numLayers * sc.allReduceLatencyUs) / 1000;
	const ttftMs = ((batchSize * inputTokens) / prefillTps) * 1000 + commMs;

	const avgSeq = inputTokens + outputTokens / 2;
	const decodeBytesPerStep = activeParamsB * 1e9 * wBytes + batchSize * avgSeq * kvBpt;
	const bwSec = gpuCount * gpu.memBandwidthGbs * 1e9 * sc.bandwidthEfficiency;
	const memSec = decodeBytesPerStep / bwSec + commMs / 1000;
	const decodeFlops = batchSize * (2 * activeParamsB * 1e9 + 4 * numLayers * hiddenSize * avgSeq);
	const compSec = decodeFlops / totalFlops;
	const stepSec = Math.max(memSec, compSec);
	const bottleneck: "memory_bandwidth" | "compute" | "oom" =
		vramStatus === "oom" ? "oom" : compSec > memSec ? "compute" : "memory_bandwidth";

	return {
		gpu,
		gpuCount,
		model,
		workload: { ...w, gpuCount, inputTokens, outputTokens, batchSize },
		weightsVramGb: round(weightsVramGb, 2),
		kvCacheVramGb: round(kvCacheVramGb, 2),
		overheadVramGb: round(overheadVramGb, 2),
		totalVramGb: round(totalVramGb, 2),
		availableVramGb,
		vramUtilizationPct: round(vramPct),
		vramStatus,
		effectiveTflopsPerGpu,
		multiGpuComputeEfficiency: sc.computeEfficiency,
		multiGpuBandwidthEfficiency: sc.bandwidthEfficiency,
		prefillFlopsPerToken,
		prefillTps: round(prefillTps),
		ttftMs: round(ttftMs),
		decodeBytesPerStep,
		decodeSingleTps: round(1 / stepSec),
		tpotMs: round(stepSec * 1000, 2),
		endToEndLatencySec: round(ttftMs / 1000 + outputTokens * stepSec, 2),
		ridgePointOpsPerByte: round((effectiveTflopsPerGpu * 1e12) / (gpu.memBandwidthGbs * 1e9)),
		decodeArithmeticIntensity: round(decodeFlops / decodeBytesPerStep, 2),
		bottleneck,
	};
}

const EFFICIENCY_TIERS: readonly [N, InfraOptimizationTier, string][] = [
	[75, "extreme", "Near hardware ceiling"],
	[55, "production", "Production-tuned"],
	[35, "suboptimal", "Headroom available"],
];
export function evaluateUserSubmission(t: TheoreticalEvaluation, prefill: Opt, decode: N) {
	const mbuPct = round(
		((decode * t.decodeBytesPerStep) / (t.gpuCount * t.gpu.memBandwidthGbs * 1e9)) * 100,
	);
	const mfuPct =
		prefill != null && prefill > 0
			? round(
					((prefill * t.prefillFlopsPerToken) / (t.gpuCount * t.effectiveTflopsPerGpu * 1e12)) *
						100,
				)
			: null;
	const decodeCeilingPct = round((decode / Math.max(0.1, t.decodeSingleTps)) * 100);
	const [, tier, tierLabel] =
		mbuPct > 100 || decodeCeilingPct > 105
			? ([0, "speculative_boost", "Speculative boost (>100% ceiling)"] as const)
			: (EFFICIENCY_TIERS.find(([min]) => decodeCeilingPct >= min) ??
				([0, "bottlenecked", "Host or interconnect bound"] as const));
	return { mbuPct, mfuPct, decodeCeilingPct, tier, tierLabel };
}

type SubmissionModelHint = Pick<
	RealWorldSubmission,
	"modelId" | "modelName" | "totalParamsB" | "activeParamsB" | "weightPrecision"
>;
export function resolveSubmissionModelSpec(
	s: SubmissionModelHint,
	active?: LlmModelSpec,
): LlmModelSpec | null {
	const found = MODEL_CATALOG.find((m) => m.id === s.modelId);
	if (found) return found;
	if (active?.id === s.modelId) return active;
	if (s.totalParamsB != null && s.activeParamsB != null) {
		return buildCustomModelSpec({
			id: s.modelId,
			name: s.modelName,
			totalParamsB: s.totalParamsB,
			activeParamsB: s.activeParamsB,
			defaultPrecision: s.weightPrecision,
		});
	}
	return inferModelSpecFromRepoId(s.modelId.startsWith("hf:") ? s.modelId.slice(3) : s.modelName);
}

export function resolveActualBenchmarkForGpu(
	gpu: GpuSpec,
	t: TheoreticalEvaluation,
	subs: RealWorldSubmission[],
): { actualDecodeTps: number | null; mbuPct: number | null; isDirectMatch: boolean } {
	const gpuSubs = subs.filter((s) => s.gpuId === gpu.id);
	const ref = gpuSubs[0];
	if (!ref || t.vramStatus === "oom")
		return { actualDecodeTps: null, mbuPct: null, isDirectMatch: false };
	const w = t.workload;
	const exact = gpuSubs.find(
		(s) =>
			s.modelId === t.model.id &&
			s.gpuCount === t.gpuCount &&
			s.weightPrecision === w.weightPrecision &&
			s.batchSize === w.batchSize &&
			s.inputTokens === w.inputTokens &&
			s.outputTokens === w.outputTokens,
	);
	if (exact) {
		const actualDecodeTps = exact.actualDecodeSingleTps;
		const mbuPct = evaluateUserSubmission(t, exact.actualPrefillTps, actualDecodeTps).mbuPct;
		return { actualDecodeTps, mbuPct, isDirectMatch: true };
	}
	const refTheo = evaluateGpuPerformance(
		gpu,
		resolveSubmissionModelSpec(ref, t.model) ?? t.model,
		ref,
	);
	const ratio = Math.min(
		0.92,
		Math.max(
			0.45,
			evaluateUserSubmission(refTheo, ref.actualPrefillTps, ref.actualDecodeSingleTps)
				.decodeCeilingPct / 100,
		),
	);
	const actualDecodeTps = round(t.decodeSingleTps * ratio);
	return {
		actualDecodeTps,
		mbuPct: evaluateUserSubmission(t, null, actualDecodeTps).mbuPct,
		isDirectMatch: false,
	};
}

export const isSafeHttpUrl = (value: string): boolean => parseHttpUrl(value) !== null;
const VALID_PRECISIONS = new Set<string>(["fp16", "fp8", "int8", "int4"]);
export function isValidUserSubmission(value: unknown): value is RealWorldSubmission {
	if (!value || typeof value !== "object") return false;
	const v = value as Record<string, unknown>;
	const s = (x: unknown) => typeof x === "string" && x.trim().length > 0;
	const p = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x > 0;
	const q = (x: unknown) => typeof x === "string" && VALID_PRECISIONS.has(x);
	return (
		[v.id, v.gpuId, v.modelId, v.modelName, v.engine].every(s) &&
		[v.gpuCount, v.inputTokens, v.outputTokens, v.batchSize, v.actualDecodeSingleTps].every(p) &&
		q(v.weightPrecision) &&
		q(v.kvPrecision) &&
		(v.totalParamsB === undefined || p(v.totalParamsB)) &&
		(v.activeParamsB === undefined || p(v.activeParamsB)) &&
		(v.actualPrefillTps === null || p(v.actualPrefillTps)) &&
		typeof v.notes === "string" &&
		(v.sourceUrl === undefined || (typeof v.sourceUrl === "string" && isSafeHttpUrl(v.sourceUrl)))
	);
}
export const formatGpuShortName = (g: GpuSpec): string =>
	g.name
		.replace(new RegExp(`^${g.vendor}\\s+`, "iu"), "")
		.replace(/\s*\b\d+\s*GB\b/giu, "")
		.replace(/\(\s+|\s+\)/gu, (m) => m.trim())
		.replace(/\s{2,}/gu, " ")
		.trim();
export const formatModelShortName = (m: Pick<LlmModelSpec, "name">): string =>
	m.name.replace(/\s*\([^)]*\)\s*$/u, "").trim();
