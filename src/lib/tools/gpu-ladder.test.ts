import { assert, describe, expect, it } from "vitest";
import * as gl from "@/lib/tools/gpu-ladder";

const gpu = (id: string) => {
	const g = gl.GPU_CATALOG.find((x) => x.id === id);
	assert(g);
	return g;
};
const model = (id: string) => {
	const m = gl.MODEL_CATALOG.find((x) => x.id === id);
	assert(m);
	return m;
};
const H100 = gpu("nvidia-h100-sxm-80gb");
const LLAMA70B = model("llama-3.3-70b");
const workload = (o?: Partial<gl.WorkloadConfig>): gl.WorkloadConfig => ({
	gpuCount: 1,
	weightPrecision: "fp8",
	kvPrecision: "fp8",
	inputTokens: 2048,
	outputTokens: 512,
	batchSize: 1,
	...o,
});
const submission = (o?: Partial<gl.RealWorldSubmission>): gl.RealWorldSubmission => ({
	...workload({ weightPrecision: "int4" }),
	id: "user-1",
	gpuId: "nvidia-h100-sxm-80gb",
	modelId: "qwen3-32b",
	modelName: "Qwen3-32B",
	engine: "vLLM",
	actualPrefillTps: null,
	actualDecodeSingleTps: 140,
	notes: "",
	...o,
});

describe("parseHuggingFaceModelRef", () => {
	it("extracts org/repo from full HuggingFace URLs and raw repo strings", () => {
		const parse = gl.parseHuggingFaceModelRef;
		expect(parse("https://huggingface.co/Qwen/Qwen3-235B-A22B")).toBe("Qwen/Qwen3-235B-A22B");
		expect(parse("https://huggingface.co/deepseek-ai/DeepSeek-V3.1/blob/main/config.json")).toBe(
			"deepseek-ai/DeepSeek-V3.1",
		);
		expect(parse("meta-llama/Llama-4-Scout-17B-16E-Instruct")).toBe(
			"meta-llama/Llama-4-Scout-17B-16E-Instruct",
		);
		const qwen8b = [
			"https://huggingface.co/Qwen/Qwen3-8B.git",
			"huggingface.co/Qwen/Qwen3-8B",
			"www.huggingface.co/Qwen/Qwen3-8B",
			"hf.co/Qwen/Qwen3-8B",
		];
		expect(qwen8b.map(parse)).toEqual(Array(4).fill("Qwen/Qwen3-8B"));
	});
	it("rejects invalid URLs, single-segment inputs, and path-traversal segments", () => {
		const bad = [
			"",
			"llama-70b",
			"https://example.com/Qwen/Qwen3-8B",
			"huggingface.co/Qwen",
			"huggingface.co",
			"../models",
			"Qwen/..",
			".bad/repo",
			"Qwen/a..b",
		];
		expect(bad.map(gl.parseHuggingFaceModelRef)).toEqual(Array(9).fill(null));
	});
});

describe("parseHuggingFaceConfig", () => {
	it("parses standard dense transformer config.json", () => {
		const spec = gl.parseHuggingFaceConfig("Qwen/Qwen3-8B", {
			hidden_size: 4096,
			num_hidden_layers: 36,
			num_attention_heads: 32,
			num_key_value_heads: 8,
			intermediate_size: 12288,
			vocab_size: 151936,
		});
		expect(spec.totalParamsB).toBeGreaterThan(7.5);
		expect(spec).toMatchObject({
			architecture: "dense",
			activeParamsB: spec.totalParamsB,
			numLayers: 36,
			numKeyValueHeads: 8,
			headDim: 128,
		});
	});
	it("parses MoE and DeepSeek MLA config.json with compressed KV cache", () => {
		const spec = gl.parseHuggingFaceConfig(
			"deepseek-ai/DeepSeek-V3.1",
			{
				hidden_size: 7168,
				num_hidden_layers: 61,
				num_attention_heads: 128,
				num_key_value_heads: 128,
				intermediate_size: 18432,
				moe_intermediate_size: 2048,
				n_routed_experts: 256,
				num_experts_per_tok: 8,
				n_shared_experts: 1,
				first_k_dense_replace: 3,
				kv_lora_rank: 512,
				qk_rope_head_dim: 64,
				vocab_size: 129280,
				quantization_config: { quant_method: "fp8" },
			},
			671_000_000_000,
		);
		expect(spec.activeParamsB).toBeLessThan(45);
		expect(spec.activeParamsB).toBeGreaterThan(30);
		expect(spec).toMatchObject({
			architecture: "moe",
			totalParamsB: 671,
			mlaKvElementsPerLayer: 576,
			defaultPrecision: "fp8",
		});
	});
});

describe("evaluateGpuPerformance", () => {
	it("marks 1x RTX 4090 running Llama-3.3-70B FP16 as OOM", () => {
		const fp16 = workload({ weightPrecision: "fp16", kvPrecision: "fp16" });
		const res = gl.evaluateGpuPerformance(gpu("nvidia-rtx-4090-24gb"), LLAMA70B, fp16);
		expect(res).toMatchObject({ vramStatus: "oom", bottleneck: "oom" });
	});
	it("computes realistic memory-bound decode TPS for 1x H100 80GB on Llama-3.3-70B FP8", () => {
		const res = gl.evaluateGpuPerformance(H100, LLAMA70B, workload());
		expect(res.vramStatus).not.toBe("oom");
		expect(res.bottleneck).toBe("memory_bandwidth");
		expect(res.decodeSingleTps).toBeGreaterThan(42);
		expect(res.decodeSingleTps).toBeLessThan(50);
	});
	it("uses active parameters for MoE decode and MLA compressed KV cache", () => {
		expect(gl.getKvCacheBytesPerToken(model("deepseek-r1-671b"), "fp8")).toBe(61 * 576);
	});
	it("uses native INT4/FP4 peak compute on Blackwell without clamping to FP8", () => {
		expect(gl.getEffectivePeakTflops(gpu("nvidia-b200-sxm-192gb"), "int4")).toBe(9000);
		expect(gl.getEffectivePeakTflops(H100, "int4")).toBe(989);
	});
});

describe("evaluateUserSubmission", () => {
	it("classifies high MBU benchmark and handles null prefill TPS cleanly", () => {
		const theo = gl.evaluateGpuPerformance(H100, LLAMA70B, workload());
		const full = gl.evaluateUserSubmission(theo, 10850, 38.4);
		expect(full.tier).toBe("extreme");
		expect(full.mbuPct).toBeGreaterThan(75);
		expect(full.mfuPct).toBeGreaterThan(70);

		const decodeOnly = gl.evaluateUserSubmission(theo, null, 38.4);
		expect(decodeOnly.mfuPct).toBeNull();
		expect(decodeOnly.mbuPct).toBeGreaterThan(75);
	});
});

describe("inferModelSpecFromRepoId", () => {
	it("infers MoE active/total params, distilled dense repos, family aliases, and safetensors fallback", () => {
		const infer = gl.inferModelSpecFromRepoId;
		expect([
			infer("Qwen/Qwen3-30B-A3B-FP8"),
			infer("meta-llama/Llama-4-Scout-17B-16E-FP8"),
			infer("https://huggingface.co/casperhansen/llama-3.3-70b-instruct-awq"),
			infer("bartowski/DeepSeek-R1-Distill-Qwen-32B-GGUF"),
			infer("deepseek-ai/DeepSeek-R1"),
			infer("CohereLabs/c4ai-command-a-03-2025", 111_000_000_000),
		]).toMatchObject([
			{ architecture: "moe", totalParamsB: 30, activeParamsB: 3, defaultPrecision: "fp8" },
			{ architecture: "moe", totalParamsB: 109, activeParamsB: 17, defaultPrecision: "fp8" },
			{ architecture: "dense", totalParamsB: 70, defaultPrecision: "int4" },
			{ architecture: "dense", totalParamsB: 32, activeParamsB: 32 },
			{ architecture: "moe", totalParamsB: 671 },
			{ architecture: "dense", totalParamsB: 111 },
		]);
	});
});

describe("hardware precision filters & actual benchmark resolution", () => {
	it("filters GPUs by FP32, FP16, BF16, FP8, and INT4 support", () => {
		const v100 = gpu("nvidia-v100-sxm2-32gb");
		const b200 = gpu("nvidia-b200-sxm-192gb");
		const sup = gl.gpuSupportsHardwarePrecision;
		expect((["fp32", "fp16", "bf16", "fp8"] as const).map((c) => sup(v100, c))).toEqual([
			true,
			true,
			false,
			false,
		]);
		expect((["bf16", "fp8"] as const).map((c) => sup(H100, c))).toEqual([true, true]);
		expect(gl.getHardwareTflopsByCapability(b200, "fp32")).toBe(75);
		expect(gl.getHardwareTflopsByCapability(b200, "fp8")).toBe(4500);
	});
	it("requires matching precision and workload for direct benchmark matches and projects otherwise", () => {
		const rtx4090 = gpu("nvidia-rtx-4090-24gb");
		const qwen8b = model("qwen3-8b");
		const resolve = gl.resolveActualBenchmarkForGpu;
		const subs = gl.INITIAL_COMMUNITY_SUBMISSIONS;

		const theo70b = gl.evaluateGpuPerformance(H100, LLAMA70B, workload());
		expect(resolve(H100, theo70b, subs)).toMatchObject({
			isDirectMatch: true,
			actualDecodeTps: 38.4,
		});

		const projected = resolve(H100, gl.evaluateGpuPerformance(H100, qwen8b, workload()), subs);
		expect(projected.isDirectMatch).toBe(false);
		expect(projected.actualDecodeTps).toBeGreaterThan(200);

		const fp16 = workload({ weightPrecision: "fp16", kvPrecision: "fp16" });
		const cross = resolve(rtx4090, gl.evaluateGpuPerformance(rtx4090, qwen8b, fp16), subs);
		expect(cross.isDirectMatch).toBe(false);
		expect(cross.mbuPct).toBeLessThan(100);
	});
});

describe("custom model builder, display formatters, and safety validators", () => {
	it("formats short names and interconnect labels cleanly", () => {
		const tpuV6e = gpu("google-tpu-v6e-32gb");
		const gpuIds = [
			"nvidia-b300-sxm-288gb",
			"apple-m3-ultra-512gb",
			"google-tpu-v6e-32gb",
			"amd-ryzen-ai-max-395-128gb",
		];
		expect(gpuIds.map((id) => gl.formatGpuShortName(gpu(id)))).toEqual([
			"HGX B300 SXM",
			"M3 Ultra (80-core GPU)",
			"Cloud TPU v6e (Trillium)",
			"Ryzen AI Max+ 395 (Strix Halo)",
		]);
		expect(gl.formatInterconnectName(tpuV6e.interconnect)).toBe("ICI");
		expect(gl.formatInterconnectName("infinity_fabric")).toBe("Infinity Fabric");
		const modelIds = ["qwen3-32b", "deepseek-r1-671b", "kimi-k2-1t-a32b"];
		expect(modelIds.map((id) => gl.formatModelShortName(model(id)))).toEqual([
			"Qwen3-32B",
			"DeepSeek-V3.1 / R1-0528",
			"Kimi-K2-Instruct",
		]);
	});
	it("builds clean dense/MoE custom specs and validates URLs and stored submissions", () => {
		const b300 = gpu("nvidia-b300-sxm-288gb");
		expect(gl.buildCustomModelSpec({ totalParamsB: 70, activeParamsB: 70 })).toMatchObject({
			id: "custom:70b",
			name: "Custom 70B",
			architecture: "dense",
			numLayers: 80,
			mlaKvElementsPerLayer: null,
			hfRepoId: "",
		});
		const customMoe = gl.buildCustomModelSpec({ totalParamsB: 400, activeParamsB: 22.2 });
		expect(customMoe).toMatchObject({
			id: "custom:400b-a22.2b",
			name: "Custom 400B-A22.2B",
			architecture: "moe",
		});

		const custom8b = gl.buildCustomModelSpec({ totalParamsB: 8, activeParamsB: 8 });
		const moeSub = submission({
			id: "user-moe-400",
			gpuId: b300.id,
			gpuCount: 4,
			modelId: customMoe.id,
			modelName: customMoe.name,
			totalParamsB: 400,
			activeParamsB: 22.2,
			actualDecodeSingleTps: 1200,
		});
		const hfSub = submission({
			modelId: "hf:coherelabs/c4ai-command-a-03-2025",
			modelName: "c4ai-command-a-03-2025",
			totalParamsB: 111,
			activeParamsB: 111,
			weightPrecision: "fp8",
		});
		expect([
			gl.resolveSubmissionModelSpec(moeSub, custom8b),
			gl.resolveSubmissionModelSpec(hfSub, custom8b),
		]).toMatchObject([
			{ architecture: "moe", totalParamsB: 400, activeParamsB: 22.2 },
			{ totalParamsB: 111, activeParamsB: 111 },
		]);

		const theo = gl.evaluateGpuPerformance(
			b300,
			custom8b,
			workload({ gpuCount: 4, weightPrecision: "int4" }),
		);
		const crossSize = gl.resolveActualBenchmarkForGpu(b300, theo, [moeSub]);
		expect(crossSize.isDirectMatch).toBe(false);
		expect(crossSize.mbuPct).toBeLessThan(100);

		expect(gl.isSafeHttpUrl("https://huggingface.co/Qwen/Qwen3-8B")).toBe(true);
		expect(gl.isSafeHttpUrl("javascript:alert(1)")).toBe(false);
		const cases = [
			{ id: "bad", gpuId: "nvidia-h100-sxm-80gb" },
			submission({
				totalParamsB: 400,
				activeParamsB: 22.2,
				notes: "FP8 KV",
				sourceUrl: "https://example.com/bench",
			}),
			submission({
				id: "user-bad-params",
				modelId: "custom:400b",
				modelName: "Custom 400B",
				totalParamsB: -5,
				activeParamsB: 22.2,
			}),
			submission({ id: "user-2", sourceUrl: "javascript:alert(1)" }),
		];
		expect(cases.map(gl.isValidUserSubmission)).toEqual([false, true, false, false]);
	});
});
