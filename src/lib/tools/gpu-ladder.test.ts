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
	gpuId: H100.id,
	modelId: "qwen3-32b",
	modelName: "Qwen3-32B",
	engine: "vLLM",
	actualPrefillTps: null,
	actualDecodeSingleTps: 140,
	notes: "",
	...o,
});

describe("parseHuggingFaceModelRef", () => {
	it("extracts org/repo from HuggingFace URLs and raw repo strings", () => {
		expect(
			[
				"https://huggingface.co/Qwen/Qwen3-235B-A22B",
				"https://huggingface.co/deepseek-ai/DeepSeek-V3.1/blob/main/config.json",
				"meta-llama/Llama-4-Scout-17B-16E-Instruct",
				"https://huggingface.co/Qwen/Qwen3-8B.git",
				"huggingface.co/Qwen/Qwen3-8B",
				"www.huggingface.co/Qwen/Qwen3-8B",
				"hf.co/Qwen/Qwen3-8B",
			].map(gl.parseHuggingFaceModelRef),
		).toEqual([
			"Qwen/Qwen3-235B-A22B",
			"deepseek-ai/DeepSeek-V3.1",
			"meta-llama/Llama-4-Scout-17B-16E-Instruct",
			"Qwen/Qwen3-8B",
			"Qwen/Qwen3-8B",
			"Qwen/Qwen3-8B",
			"Qwen/Qwen3-8B",
		]);
	});
	it("rejects invalid URLs, single-segment inputs, and path-traversal segments", () => {
		expect(
			[
				"",
				"llama-70b",
				"https://example.com/Qwen/Qwen3-8B",
				"huggingface.co/Qwen",
				"huggingface.co",
				"../models",
				"Qwen/..",
				".bad/repo",
				"Qwen/a..b",
			].map(gl.parseHuggingFaceModelRef),
		).toEqual(Array(9).fill(null));
	});
});

describe("parseHuggingFaceConfig", () => {
	it("parses standard dense and MoE/MLA configs", () => {
		const dense = gl.parseHuggingFaceConfig("Qwen/Qwen3-8B", {
			hidden_size: 4096,
			num_hidden_layers: 36,
			num_attention_heads: 32,
			num_key_value_heads: 8,
			intermediate_size: 12288,
			vocab_size: 151936,
		});
		expect(dense.totalParamsB).toBeGreaterThan(7.5);
		expect(dense).toMatchObject({
			architecture: "dense",
			activeParamsB: dense.totalParamsB,
			numLayers: 36,
			numKeyValueHeads: 8,
			headDim: 128,
		});

		const moe = gl.parseHuggingFaceConfig(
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
		expect(moe.activeParamsB).toBeGreaterThan(30);
		expect(moe.activeParamsB).toBeLessThan(45);
		expect(moe).toMatchObject({
			architecture: "moe",
			totalParamsB: 671,
			mlaKvElementsPerLayer: 576,
			defaultPrecision: "fp8",
		});
	});
});

describe("evaluateGpuPerformance & evaluateUserSubmission", () => {
	it("detects OOM, computes memory-bound decode TPS, MLA KV cache, and native INT4 peaks", () => {
		const fp16 = workload({ weightPrecision: "fp16", kvPrecision: "fp16" });
		expect(gl.evaluateGpuPerformance(gpu("nvidia-rtx-4090-24gb"), LLAMA70B, fp16)).toMatchObject({
			vramStatus: "oom",
			bottleneck: "oom",
		});

		const res = gl.evaluateGpuPerformance(H100, LLAMA70B, workload());
		expect(res.vramStatus).not.toBe("oom");
		expect(res.bottleneck).toBe("memory_bandwidth");
		expect(res.decodeSingleTps).toBeGreaterThan(42);
		expect(res.decodeSingleTps).toBeLessThan(50);

		expect(gl.getKvCacheBytesPerToken(model("deepseek-r1-671b"), "fp8")).toBe(61 * 576);
		expect(gl.getEffectivePeakTflops(gpu("nvidia-b200-sxm-192gb"), "int4")).toBe(9000);
		expect(gl.getEffectivePeakTflops(H100, "int4")).toBe(989);

		const full = gl.evaluateUserSubmission(res, 10850, 38.4);
		expect(full.tier).toBe("extreme");
		expect(full.mbuPct).toBeGreaterThan(75);
		expect(full.mfuPct).toBeGreaterThan(70);

		const decodeOnly = gl.evaluateUserSubmission(res, null, 38.4);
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
	it("filters GPUs by native precision and resolves direct vs projected benchmarks", () => {
		const v100 = gpu("nvidia-v100-sxm2-32gb");
		const b200 = gpu("nvidia-b200-sxm-192gb");
		expect(
			(["fp32", "fp16", "bf16", "fp8"] as const).map((c) =>
				gl.gpuSupportsHardwarePrecision(v100, c),
			),
		).toEqual([true, true, false, false]);
		expect(gl.getHardwareTflopsByCapability(b200, "fp32")).toBe(75);
		expect(gl.getHardwareTflopsByCapability(b200, "fp8")).toBe(4500);

		const rtx4090 = gpu("nvidia-rtx-4090-24gb");
		const qwen8b = model("qwen3-8b");
		const subs = gl.INITIAL_COMMUNITY_SUBMISSIONS;
		expect(
			gl.resolveActualBenchmarkForGpu(
				H100,
				gl.evaluateGpuPerformance(H100, LLAMA70B, workload()),
				subs,
			),
		).toMatchObject({ isDirectMatch: true, actualDecodeTps: 38.4 });

		const projected = gl.resolveActualBenchmarkForGpu(
			H100,
			gl.evaluateGpuPerformance(H100, qwen8b, workload()),
			subs,
		);
		expect(projected.isDirectMatch).toBe(false);
		expect(projected.actualDecodeTps).toBeGreaterThan(200);

		const fp16 = workload({ weightPrecision: "fp16", kvPrecision: "fp16" });
		const cross = gl.resolveActualBenchmarkForGpu(
			rtx4090,
			gl.evaluateGpuPerformance(rtx4090, qwen8b, fp16),
			subs,
		);
		expect(cross.isDirectMatch).toBe(false);
		expect(cross.mbuPct).toBeLessThan(100);
	});
});

describe("custom model builder, formatters, and safety validators", () => {
	it("formats short names, builds custom specs, resolves submissions, and validates stored entries", () => {
		expect(
			[
				"nvidia-b300-sxm-288gb",
				"apple-m3-ultra-512gb",
				"google-tpu-v6e-32gb",
				"amd-ryzen-ai-max-395-128gb",
			].map((id) => gl.formatGpuShortName(gpu(id))),
		).toEqual([
			"HGX B300 SXM",
			"M3 Ultra (80-core GPU)",
			"Cloud TPU v6e (Trillium)",
			"Ryzen AI Max+ 395 (Strix Halo)",
		]);
		expect(
			["qwen3-32b", "deepseek-r1-671b", "kimi-k2-1t-a32b"].map((id) =>
				gl.formatModelShortName(model(id)),
			),
		).toEqual(["Qwen3-32B", "DeepSeek-V3.1 / R1-0528", "Kimi-K2-Instruct"]);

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

		const crossSize = gl.resolveActualBenchmarkForGpu(
			b300,
			gl.evaluateGpuPerformance(b300, custom8b, workload({ gpuCount: 4, weightPrecision: "int4" })),
			[moeSub],
		);
		expect(crossSize.isDirectMatch).toBe(false);
		expect(crossSize.mbuPct).toBeLessThan(100);

		expect(gl.isSafeHttpUrl("https://huggingface.co/Qwen/Qwen3-8B")).toBe(true);
		expect(gl.isSafeHttpUrl("javascript:alert(1)")).toBe(false);
		expect(
			[
				{ id: "bad", gpuId: H100.id },
				submission({
					totalParamsB: 400,
					activeParamsB: 22.2,
					sourceUrl: "https://example.com/bench",
				}),
				submission({ id: "user-bad-params", totalParamsB: -5, activeParamsB: 22.2 }),
				submission({ id: "user-2", sourceUrl: "javascript:alert(1)" }),
			].map(gl.isValidUserSubmission),
		).toEqual([false, true, false, false]);
	});
});
