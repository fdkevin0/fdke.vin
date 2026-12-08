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

export interface DataSourceReference {
	name: string;
	url: string;
	license: string;
	description: string;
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
	/** Compressed KV elements per token per layer (e.g. 576 for DeepSeek/Kimi MLA). Null for standard MHA/GQA. */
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
export interface TheoreticalEvaluation {
	gpu: GpuSpec;
	gpuCount: number;
	model: LlmModelSpec;
	workload: WorkloadConfig;
	weightsVramGb: number;
	kvCacheVramGb: number;
	overheadVramGb: number;
	totalVramGb: number;
	availableVramGb: number;
	vramUtilizationPct: number;
	vramStatus: "comfortable" | "tight" | "oom";
	effectiveTflopsPerGpu: number;
	multiGpuComputeEfficiency: number;
	multiGpuBandwidthEfficiency: number;
	prefillFlopsPerToken: number;
	prefillTps: number;
	ttftMs: number;
	decodeBytesPerStep: number;
	decodeSingleTps: number;
	tpotMs: number;
	endToEndLatencySec: number;
	ridgePointOpsPerByte: number;
	decodeArithmeticIntensity: number;
	bottleneck: "memory_bandwidth" | "compute" | "oom";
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

export interface InfraEfficiencyReport {
	mbuPct: number;
	mfuPct: number | null;
	decodeCeilingPct: number;
	tier: InfraOptimizationTier;
	tierLabel: string;
}
export interface ResolvedActualBenchmark {
	actualDecodeTps: number | null;
	mbuPct: number | null;
	isDirectMatch: boolean;
}

export const PRECISION_BYTES: Record<Precision, number> = {
	fp16: 2,
	fp8: 1,
	int8: 1.05,
	int4: 0.56,
};

const INTEL = "https://www.intel.com/content/";
const SRC = {
	epoch: "https://epoch.ai/data/machine-learning-hardware",
	blackwell: "https://resources.nvidia.com/en-us-blackwell-architecture",
	tpu: "https://www.techpowerup.com/gpu-specs/",
	inferenceMax: "https://inferencex.semianalysis.com/",
	llama4167: "https://github.com/ggml-org/llama.cpp/discussions/4167",
	llama10879: "https://github.com/ggml-org/llama.cpp/discussions/10879",
	a100: "https://www.nvidia.com/content/dam/en-zz/Solutions/Data-Center/a100/pdf/nvidia-a100-datasheet-nvidia-us-2188504-web.pdf",
	v100: "https://images.nvidia.com/content/volta-architecture/pdf/volta-architecture-whitepaper.pdf",
	mi350: "https://www.amd.com/en/products/accelerators/instinct.html",
	mi325x: "https://www.amd.com/en/products/accelerators/instinct/mi300/mi325x.html",
	cdna3:
		"https://www.amd.com/content/dam/amd/en/documents/instinct-tech-docs/white-papers/amd-cdna-3-white-paper.pdf",
	gaudi3: `${INTEL}dam/www/central-libraries/us/en/documents/2024-04/gaudi-3-ai-accelerator-white-paper.pdf`,
	gaudi2: "https://www.databricks.com/blog/llm-training-and-inference-intel-gaudi2-ai-accelerators",
	arcB60: `${INTEL}www/us/en/products/sku/243916/intel-arc-pro-b60-graphics/specifications.html`,
	arcB580: `${INTEL}www/us/en/products/sku/241598/intel-arc-b580-graphics/specifications.html`,
	vllm: "https://docs.vllm.ai/en/stable/benchmarking/dashboard/",
	gptOss: "https://huggingface.co/openai/gpt-oss-120b",
} as const;

export const DATA_SOURCES_REGISTRY: DataSourceReference[] = (
	[
		[
			["Epoch AI Machine Learning Hardware Dataset (ml_hardware.csv)", "CC-BY 4.0"],
			SRC.epoch,
			"Primary dataset for AI accelerators, separating vector FP32/FP16 from Tensor-FP16/BF16, INT8, INT4, HBM bandwidth, intranode interconnect bandwidth, and official datasheet links.",
		],
		[
			["dbgpu / TechPowerUp GPU Specs Database", "MIT / Public Specs"],
			"https://github.com/painebenjamin/dbgpu",
			"Consumer and workstation GPU memory bus widths, GDDR6X/GDDR7 memory bandwidth, die sizes, and TDP specifications.",
		],
		[
			["NVIDIA / AMD / Intel / Apple Official Architecture Whitepapers", "Vendor Datasheets"],
			SRC.blackwell,
			"Ground-truth calibration layer stripping 2:4 structured sparsity (50% dense ratio) and normalizing FP16 with FP32 accumulate.",
		],
		[
			["SemiAnalysis InferenceMAX & vLLM Performance Dashboard", "Open Benchmark"],
			SRC.inferenceMax,
			"Continuous datacenter inference benchmarks across B200, H200, H100, MI325X, and MI300X running vLLM, SGLang, and TensorRT-LLM.",
		],
		[
			["ggml-org/llama.cpp Official Hardware Benchmark Discussions (#4167 / #10879)", "MIT"],
			SRC.llama4167,
			"Standardized llama-bench pp512 (Prefill) and tg128 (Decode) measurements across Apple Silicon M1–M4 and consumer GeForce/Radeon GPUs.",
		],
	] as const
).map(([[name, license], url, description]) => ({ name, url, license, description }));

type N = number;
type Opt = number | null;
// [year, vendor, vram, bw, fp32, fp16, fp8, int4, ic, icBw, tdp, bf16Override?, int8Override?]
type GpuNums = [N, GpuVendor, N, N, N, N, Opt, Opt, InterconnectType, N, N, Opt?, N?];
const gpu = (
	idRow: [string, string, string],
	s: GpuNums,
	src: [string, string],
	calibrationNote: string,
): GpuSpec => ({
	id: idRow[0],
	name: idRow[1],
	vendor: s[1],
	architecture: idRow[2],
	releaseYear: s[0],
	vramGb: s[2],
	memBandwidthGbs: s[3],
	fp32Tflops: s[4],
	fp16Tflops: s[5],
	bf16Tflops: s.length > 11 ? (s[11] ?? null) : s[5],
	fp8Tflops: s[6],
	int8Tflops: s[12] ?? s[6] ?? s[5] * 2,
	int4Tflops: s[7],
	interconnect: s[8],
	interconnectBandwidthGbs: s[9],
	tdpWatts: s[10],
	sourceName: src[0],
	sourceUrl: src[1],
	calibrationNote,
});

export const GPU_CATALOG: GpuSpec[] = [
	gpu(
		["nvidia-b300-sxm-288gb", "NVIDIA HGX B300 SXM 288GB", "Blackwell Ultra"],
		[2025, "NVIDIA", 288, 8000, 75, 2250, 4500, 13500, "nvlink", 1800, 1200],
		["NVIDIA Blackwell Ultra Datasheet + Epoch AI", SRC.epoch],
		"Dense Tensor Core TFLOPS (excludes 2:4 sparsity); 12-Hi HBM3e 288GB",
	),
	gpu(
		["nvidia-b200-sxm-192gb", "NVIDIA HGX B200 SXM 192GB", "Blackwell"],
		[2024, "NVIDIA", 192, 8000, 75, 2250, 4500, 9000, "nvlink", 1800, 1000],
		["NVIDIA Blackwell Architecture Technical Brief", SRC.blackwell],
		"Dense Tensor Core TFLOPS (excludes 2:4 sparsity); NVFP4 at 9000 TFLOPS dense",
	),
	gpu(
		["nvidia-h200-sxm-141gb", "NVIDIA HGX H200 SXM 141GB", "Hopper"],
		[2024, "NVIDIA", 141, 4800, 67, 989, 1979, null, "nvlink", 900, 700],
		["NVIDIA H200 Tensor Core GPU Datasheet", "https://www.nvidia.com/en-us/data-center/h200/"],
		"Dense Tensor Core TFLOPS (1979 FP16 sparse halved to 989 dense)",
	),
	gpu(
		["nvidia-h100-sxm-80gb", "NVIDIA HGX H100 SXM5 80GB", "Hopper"],
		[2022, "NVIDIA", 80, 3350, 67, 989, 1979, null, "nvlink", 900, 700],
		["NVIDIA H100 Datasheet + Epoch AI", "https://resources.nvidia.com/en-us-tensor-core"],
		"Dense Tensor Core TFLOPS (excludes 2:4 sparsity); HBM3 3.35 TB/s",
	),
	gpu(
		["nvidia-h100-pcie-80gb", "NVIDIA H100 PCIe 80GB", "Hopper"],
		[2022, "NVIDIA", 80, 2000, 51, 756, 1513, null, "pcie", 128, 350],
		["NVIDIA H100 PCIe Product Brief + Epoch AI", SRC.epoch],
		"Dense Tensor Core TFLOPS; PCIe Gen5 x16 (128 GB/s bidirectional)",
	),
	gpu(
		["nvidia-h20-96gb", "NVIDIA HGX H20 SXM 96GB", "Hopper"],
		[2024, "NVIDIA", 96, 4000, 44, 148, 296, null, "nvlink", 900, 500],
		["Epoch AI ML Hardware Dataset + SemiAnalysis", SRC.epoch],
		"High-bandwidth HBM3 (4.0 TB/s) with export-capped Tensor Core compute",
	),
	gpu(
		["nvidia-rtx-pro-6000-blackwell-96gb", "NVIDIA RTX PRO 6000 Blackwell 96GB", "Blackwell"],
		[2025, "NVIDIA", 96, 1792, 126, 504, 1008, 2016, "pcie", 128, 600],
		["NVIDIA RTX PRO 6000 Blackwell Datasheet", SRC.tpu],
		"96GB GDDR7 ECC workstation card; Dense Tensor Core TFLOPS",
	),
	gpu(
		["nvidia-l40s-48gb", "NVIDIA L40S 48GB", "Ada Lovelace"],
		[2023, "NVIDIA", 48, 864, 91.6, 362, 733, 1466, "pcie", 64, 350],
		["NVIDIA L40S Datasheet + Epoch AI", "https://www.nvidia.com/en-us/data-center/l40s/"],
		"Dense Tensor Core TFLOPS (733 FP16 sparse halved to 362 dense)",
	),
	gpu(
		["nvidia-a100-sxm-80gb", "NVIDIA A100 SXM4 80GB", "Ampere"],
		[2020, "NVIDIA", 80, 2039, 19.5, 312, null, 1248, "nvlink", 600, 400],
		["NVIDIA A100 Tensor Core GPU Datasheet", SRC.a100],
		"Dense Tensor Core TFLOPS; Ampere lacks native FP8 Tensor Cores",
	),
	gpu(
		["nvidia-a100-pcie-80gb", "NVIDIA A100 PCIe 80GB", "Ampere"],
		[2020, "NVIDIA", 80, 1935, 19.5, 312, null, 1248, "pcie", 64, 300],
		["NVIDIA A100 PCIe Datasheet + Epoch AI", SRC.epoch],
		"Dense Tensor Core TFLOPS; PCIe Gen4 x16 interconnect",
	),
	gpu(
		["nvidia-v100-sxm2-32gb", "NVIDIA Tesla V100 SXM2 32GB", "Volta"],
		[2018, "NVIDIA", 32, 900, 15.7, 125, null, null, "nvlink", 300, 300, null, 62],
		["NVIDIA V100 Architecture Whitepaper", SRC.v100],
		"1st-Gen Tensor Cores (FP16 only; no native BF16, FP8, or INT4 Tensor Core)",
	),
	gpu(
		["nvidia-t4-16gb", "NVIDIA Tesla T4 16GB", "Turing"],
		[2018, "NVIDIA", 16, 320, 8.1, 65, null, 260, "pcie", 32, 70, null],
		["NVIDIA T4 Tensor Core Datasheet", SRC.epoch],
		"Turing 2nd-Gen Tensor Cores (FP16 / INT8 / INT4; no BF16 or FP8)",
	),
	gpu(
		["nvidia-rtx-5090-32gb", "NVIDIA GeForce RTX 5090 32GB", "Blackwell"],
		[2025, "NVIDIA", 32, 1792, 104.8, 419, 838, 1676, "pcie", 128, 575],
		["NVIDIA GeForce RTX 5090 Whitepaper + TechPowerUp", `${SRC.tpu}geforce-rtx-5090.c4216`],
		"Dense Tensor Core TFLOPS (FP16 accumulate); 512-bit GDDR7 at 28 Gbps",
	),
	gpu(
		["nvidia-rtx-5080-16gb", "NVIDIA GeForce RTX 5080 16GB", "Blackwell"],
		[2025, "NVIDIA", 16, 960, 56.3, 225, 450, 900, "pcie", 128, 360],
		["NVIDIA Blackwell Consumer Whitepaper + TechPowerUp", `${SRC.tpu}geforce-rtx-5080.c4217`],
		"Dense Tensor Core TFLOPS; 256-bit GDDR7 at 30 Gbps (960 GB/s)",
	),
	gpu(
		["nvidia-rtx-4090-24gb", "NVIDIA GeForce RTX 4090 24GB", "Ada Lovelace"],
		[2022, "NVIDIA", 24, 1008, 82.6, 330, 660, 1320, "pcie", 64, 450],
		["NVIDIA Ada GPU Architecture Whitepaper + TechPowerUp", `${SRC.tpu}geforce-rtx-4090.c3889`],
		"Dense Tensor Core TFLOPS (330 TFLOPS FP16 accumulate; 165.2 w/ FP32 acc)",
	),
	gpu(
		["nvidia-rtx-4080-super-16gb", "NVIDIA GeForce RTX 4080 SUPER 16GB", "Ada Lovelace"],
		[2024, "NVIDIA", 16, 736, 52.2, 209, 418, 836, "pcie", 64, 320],
		["TechPowerUp GPU Database (dbgpu)", `${SRC.tpu}geforce-rtx-4080-super.c4182`],
		"Dense 4th-Gen Tensor Core TFLOPS; 256-bit GDDR6X (736 GB/s)",
	),
	gpu(
		["nvidia-rtx-3090-24gb", "NVIDIA GeForce RTX 3090 24GB", "Ampere"],
		[2020, "NVIDIA", 24, 936, 35.6, 142, null, 568, "pcie", 64, 350],
		["NVIDIA Ampere GA102 Whitepaper + TechPowerUp", `${SRC.tpu}geforce-rtx-3090.c3622`],
		"Dense 3rd-Gen Tensor Core TFLOPS (142 FP16 acc; 71 w/ FP32 acc); no FP8",
	),
	gpu(
		["nvidia-rtx-3060-12gb", "NVIDIA GeForce RTX 3060 12GB", "Ampere"],
		[2021, "NVIDIA", 12, 360, 12.7, 51, null, 204, "pcie", 64, 170],
		["TechPowerUp GPU Database (dbgpu)", `${SRC.tpu}geforce-rtx-3060-12-gb.c3682`],
		"Entry 12GB local LLM baseline; 192-bit GDDR6 (360 GB/s)",
	),
	gpu(
		["amd-mi355x-288gb", "AMD Instinct MI355X 288GB", "CDNA 4"],
		[2025, "AMD", 288, 8000, 157, 2500, 5000, 10000, "infinity_fabric", 1075, 1400],
		["AMD Instinct MI350 Series Datasheet + Epoch AI", SRC.mi350],
		"CDNA 4 Dense Matrix Core TFLOPS; native FP4/FP6/FP8 + 8 TB/s HBM3e",
	),
	gpu(
		["amd-mi325x-256gb", "AMD Instinct MI325X 256GB", "CDNA 3"],
		[2024, "AMD", 256, 6000, 163, 1307, 2614, null, "infinity_fabric", 896, 1000],
		["AMD Instinct MI325X Datasheet + Epoch AI", SRC.mi325x],
		"Dense Matrix Core TFLOPS (2614 sparse FP16 halved to 1307 dense)",
	),
	gpu(
		["amd-mi300x-192gb", "AMD Instinct MI300X 192GB", "CDNA 3"],
		[2023, "AMD", 192, 5300, 163, 1307, 2614, null, "infinity_fabric", 896, 750],
		["AMD CDNA 3 Whitepaper + SemiAnalysis InferenceMAX", SRC.cdna3],
		"Dense Matrix Core TFLOPS; 8-stack HBM3 192GB at 5.3 TB/s",
	),
	gpu(
		["amd-mi250x-128gb", "AMD Instinct MI250X 128GB", "CDNA 2"],
		[2021, "AMD", 128, 3277, 95.7, 383, null, null, "infinity_fabric", 800, 560, 383, 383],
		["AMD Instinct MI250X Datasheet + Epoch AI", SRC.epoch],
		"Dual-GCD OAM module (2x 64GB HBM2e); no native FP8 Matrix Cores",
	),
	gpu(
		["amd-rx-7900-xtx-24gb", "AMD Radeon RX 7900 XTX 24GB", "RDNA 3"],
		[2022, "AMD", 24, 960, 61.4, 123, null, null, "pcie", 64, 355],
		["TechPowerUp GPU Database + ROCm Benchmarks", `${SRC.tpu}radeon-rx-7900-xtx.c3941`],
		"WMMA RDNA 3 AI Accelerators; 384-bit GDDR6 (960 GB/s)",
	),
	gpu(
		["amd-ryzen-ai-max-395-128gb", "AMD Ryzen AI Max+ 395 (Strix Halo 128GB)", "RDNA 3.5 Unified"],
		[2025, "AMD", 128, 256, 29.8, 59.6, null, 119, "unified", 256, 120, 59.6, 119],
		["AMD Ryzen AI Max Series Specs + llama.cpp #10879", SRC.llama10879],
		"256-bit LPDDR5X-8000 unified memory (up to 96–112GB allocatable to GPU)",
	),
	gpu(
		["apple-m3-ultra-512gb", "Apple M3 Ultra 512GB (80-core GPU)", "Apple Silicon M3"],
		[2025, "Apple", 512, 819, 54.2, 108, null, 216, "unified", 2500, 160],
		["Apple M3 Ultra Spec Sheet + llama.cpp #4167", SRC.llama4167],
		"819.2 GB/s Unified Memory; runs 671B 4-bit MoE in a single desktop node",
	),
	gpu(
		["apple-m4-max-128gb", "Apple M4 Max 128GB (40-core GPU)", "Apple Silicon M4"],
		[2024, "Apple", 128, 546, 32.6, 65, null, 130, "unified", 1000, 120],
		["Apple M4 Max Technical Specs + llama.cpp #4167", SRC.llama4167],
		"546 GB/s LPDDR5X-8533 Unified Memory",
	),
	gpu(
		["apple-m2-ultra-192gb", "Apple M2 Ultra 192GB (76-core GPU)", "Apple Silicon M2"],
		[2023, "Apple", 192, 800, 27.2, 54.4, null, 108.8, "unified", 2500, 150],
		["Apple M2 Ultra Spec Sheet + llama.cpp #4167", SRC.llama4167],
		"800 GB/s Unified Memory across UltraFusion interconnect",
	),
	gpu(
		["apple-m4-pro-64gb", "Apple M4 Pro 64GB (20-core GPU)", "Apple Silicon M4"],
		[2024, "Apple", 64, 273, 16.3, 32.6, null, 65.2, "unified", 500, 70],
		["Apple M4 Pro Spec Sheet + llama.cpp #4167", SRC.llama4167],
		"273 GB/s Unified Memory; popular compact Mac mini / MacBook Pro config",
	),
	gpu(
		["huawei-ascend-910c-128gb", "Huawei Ascend 910C 128GB", "DaVinci Dual-Die"],
		[2025, "Huawei", 128, 3200, 150, 640, null, null, "hccs", 784, 650],
		["Epoch AI ML Hardware Dataset", SRC.epoch],
		"Dual-die DaVinci Cube architecture; 128GB HBM2e at 3.2 TB/s",
	),
	gpu(
		["huawei-ascend-910b-64gb", "Huawei Ascend 910B 64GB", "DaVinci"],
		[2023, "Huawei", 64, 1800, 80, 320, null, null, "hccs", 392, 350],
		["Epoch AI ML Hardware Dataset", SRC.epoch],
		"DaVinci Cube FP16/BF16 320 TFLOPS, INT8 640 TOPS; HCCS mesh",
	),
	gpu(
		["intel-gaudi-3-128gb", "Intel Gaudi 3 OAM 128GB", "Gaudi 3"],
		[2024, "Intel", 128, 3700, 67, 1835, 1835, null, "roce", 600, 900],
		["Intel Gaudi 3 AI Accelerator Whitepaper", SRC.gaudi3],
		"8 MMEs + 64 TPCs; 1835 TFLOPS dense BF16/FP8 with 24x 200GbE RoCEv2 on-die",
	),
	gpu(
		["intel-max-1550-128gb", "Intel Data Center GPU Max 1550 128GB", "Xe-HPC (Ponte Vecchio)"],
		[2023, "Intel", 128, 3277, 52, 839, null, null, "xe_link", 640, 600, 839, 1679],
		["Intel Data Center GPU Max Series Specification + Epoch AI", SRC.epoch],
		"128 Xe-HPC cores with XMX engines; 839 TFLOPS BF16/FP16 and 3.28 TB/s HBM2e across 2 tiles",
	),
	gpu(
		["intel-gaudi-2-96gb", "Intel Gaudi 2 OAM 96GB", "Gaudi 2"],
		[2022, "Intel", 96, 2450, 45, 432, 865, null, "roce", 300, 600],
		["Intel Gaudi 2 Whitepaper + Databricks Benchmarks", SRC.gaudi2],
		"2 MMEs + 24 TPCs; 432 TFLOPS dense BF16/FP16 and 865 TFLOPS FP8 with 96GB HBM2e (2.45 TB/s)",
	),
	gpu(
		["intel-arc-pro-b60-24gb", "Intel Arc Pro B60 24GB", "Xe2 Battlemage Workstation"],
		[2025, "Intel", 24, 456, 12.3, 98.5, null, 394, "pcie", 64, 200],
		["Intel Arc Pro B60 Official Specifications", SRC.arcB60],
		"160 Xe2 XMX AI Engines (197 INT8 TOPS / 98.5 FP16 TFLOPS); 24GB GDDR6 workstation card for local LLMs",
	),
	gpu(
		["intel-arc-a770-16gb", "Intel Arc A770 Limited Edition 16GB", "Xe-HPG Alchemist"],
		[2022, "Intel", 16, 560, 19.7, 157, null, 628, "pcie", 64, 225],
		["Intel Arc A770 16GB Spec Sheet + TechPowerUp", `${SRC.tpu}arc-a770-16-gb.c3914`],
		"512 XMX AI Engines across 32 Xe-cores; standout 560 GB/s memory bandwidth on a 256-bit GDDR6 bus",
	),
	gpu(
		["intel-arc-b580-12gb", "Intel Arc B580 12GB", "Xe2 Battlemage"],
		[2024, "Intel", 12, 456, 13.7, 117, null, 466, "pcie", 64, 190, 117, 233],
		["Intel Arc B580 Official Specifications + TechPowerUp", SRC.arcB580],
		"160 Xe2 XMX AI Engines @ 2.67 GHz (233 INT8 TOPS); 456 GB/s memory bandwidth at 192-bit GDDR6",
	),
	gpu(
		["google-tpu-v6e-32gb", "Google Cloud TPU v6e (Trillium) 32GB", "Trillium (TPU v6e)"],
		[2024, "Google", 32, 1600, 45, 918, null, null, "ici", 800, 300],
		["Google Cloud TPU v6e Documentation + Epoch AI", "https://cloud.google.com/tpu/docs/v6e"],
		"918 BF16 TFLOPS / 1836 INT8 TOPS MXU; 1600 GB/s HBM per chip",
	),
];

type ModelRow = [string, N, N, N, N, N?, N?, (Opt | undefined)?, Precision?];
const m = (d: ModelRow, meta: [string, string]): LlmModelSpec => ({
	id: d[0],
	name: meta[0],
	hfRepoId: meta[1],
	architecture: d[2] < d[1] ? "moe" : "dense",
	totalParamsB: d[1],
	activeParamsB: d[2],
	numLayers: d[3],
	hiddenSize: d[4],
	numKeyValueHeads: d[5] ?? 8,
	headDim: d[6] ?? 128,
	...(d[7] !== undefined ? { mlaKvElementsPerLayer: d[7] } : {}),
	...(d[8] !== undefined ? { defaultPrecision: d[8] } : {}),
});

export const MODEL_CATALOG: LlmModelSpec[] = [
	m(["qwen3-32b", 32.8, 32.8, 64, 5120], ["Qwen3-32B (Dense)", "Qwen/Qwen3-32B"]),
	m(
		["qwen3-30b-a3b", 30.5, 3.3, 48, 2048, 4],
		["Qwen3-30B-A3B (MoE)", "Qwen/Qwen3-30B-A3B-Instruct-2507"],
	),
	m(["qwen3-8b", 8.2, 8.2, 36, 4096], ["Qwen3-8B (Dense)", "Qwen/Qwen3-8B"]),
	m(
		["gpt-oss-20b", 20.9, 3.6, 24, 2880, 8, 96, undefined, "int4"],
		["OpenAI gpt-oss-20b (MoE)", "openai/gpt-oss-20b"],
	),
	m(
		["gpt-oss-120b", 117, 5.1, 36, 4096, 8, 128, undefined, "int4"],
		["OpenAI gpt-oss-120b (MoE)", "openai/gpt-oss-120b"],
	),
	m(["gemma-3-27b", 27.4, 27.4, 62, 5376, 16], ["Gemma-3-27B-IT (Dense)", "google/gemma-3-27b-it"]),
	m(
		["llama-3.3-70b", 70.55, 70.55, 80, 8192],
		["Llama-3.3-70B-Instruct (Dense)", "meta-llama/Llama-3.3-70B-Instruct"],
	),
	m(
		["llama-4-scout-109b-a17b", 109, 17, 48, 5120],
		["Llama-4-Scout-17B-16E (109B MoE)", "meta-llama/Llama-4-Scout-17B-16E-Instruct"],
	),
	m(
		["llama-4-maverick-400b-a17b", 400, 17, 48, 5120],
		["Llama-4-Maverick-17B-128E (400B MoE)", "meta-llama/Llama-4-Maverick-17B-128E-Instruct"],
	),
	m(
		["glm-4.5-air-106b-a12b", 106, 12, 46, 4096],
		["GLM-4.5-Air (106B-A12B MoE)", "zai-org/GLM-4.5-Air"],
	),
	m(
		["qwen3-235b-a22b", 235.1, 22.2, 94, 4096, 4],
		["Qwen3-235B-A22B (MoE)", "Qwen/Qwen3-235B-A22B"],
	),
	m(["glm-4.5-355b-a32b", 355, 32, 92, 5120], ["GLM-4.5 (355B-A32B MoE)", "zai-org/GLM-4.5"]),
	m(
		["deepseek-r1-671b", 671, 37, 61, 7168, 128, 128, 576, "fp8"],
		["DeepSeek-V3.1 / R1-0528 (671B-A37B MLA)", "deepseek-ai/DeepSeek-V3.1"],
	),
	m(
		["kimi-k2-1t-a32b", 1000, 32, 61, 7168, 64, 128, 576, "fp8"],
		["Kimi-K2-Instruct (1T-A32B MLA)", "moonshotai/Kimi-K2-Instruct-0905"],
	),
];

const MODEL_NAME_BY_ID = new Map(MODEL_CATALOG.map((m) => [m.id, m.name]));
const sub = (
	ids: [string, string, string, string?],
	run: [Precision, Precision, Opt, N, string, N?],
	notes: string,
): RealWorldSubmission => ({
	id: ids[0],
	gpuId: ids[1],
	gpuCount: run[5] ?? 1,
	modelId: ids[2],
	modelName: MODEL_NAME_BY_ID.get(ids[2]) ?? ids[2],
	weightPrecision: run[0],
	kvPrecision: run[1],
	engine: run[4],
	inputTokens: 2048,
	outputTokens: 512,
	batchSize: 1,
	actualPrefillTps: run[2],
	actualDecodeSingleTps: run[3],
	notes,
	...(ids[3] !== undefined ? { sourceUrl: ids[3] } : {}),
});

export const INITIAL_COMMUNITY_SUBMISSIONS: RealWorldSubmission[] = [
	sub(
		["sub-b200-llama70b-fp8", "nvidia-b200-sxm-192gb", "llama-3.3-70b", SRC.inferenceMax],
		["fp8", "fp8", 24600, 93.5, "TensorRT-LLM 0.18 (Blackwell FP8 + Custom GEMM)"],
		"8 TB/s HBM3e hits 83% MBU on single-stream FP8 decode (InferenceMAX reference)",
	),
	sub(
		["sub-h200-llama70b-fp8", "nvidia-h200-sxm-141gb", "llama-3.3-70b", SRC.inferenceMax],
		["fp8", "fp8", 11200, 55.8, "SGLang 0.4.4 (FP8 + FlashAttention-3)"],
		"4.8 TB/s HBM3e fits full 70B + 64K KV on 1x GPU",
	),
	sub(
		["sub-h100-llama70b-fp8", "nvidia-h100-sxm-80gb", "llama-3.3-70b", SRC.vllm],
		["fp8", "fp8", 10850, 38.4, "TensorRT-LLM 0.17 (FP8 + FlashAttention-3)"],
		"FP8 W8A8 with FP8 KV cache, custom CUDA graphs enabled",
	),
	sub(
		["sub-h100-gpt-oss-120b", "nvidia-h100-sxm-80gb", "gpt-oss-120b", SRC.gptOss],
		["int4", "fp8", 29500, 420.0, "vLLM 0.8.1 (MXFP4 Marlin MoE + FlashInfer)"],
		"5.1B active parameters in MXFP4 fits on 1x 80GB H100 with blazing decode speed",
	),
	sub(
		["sub-h20-deepseek-r1-fp8", "nvidia-h20-96gb", "deepseek-r1-671b"],
		["fp8", "fp8", 18200, 49.2, "SGLang 0.4.4 (FlashMLA + DeepEP)", 8],
		"Single-node 8x H20 with NVLink + FlashMLA kernel",
	),
	sub(
		["sub-a100-llama70b-int4", "nvidia-a100-sxm-80gb", "llama-3.3-70b"],
		["int4", "fp16", 3420, 39.8, "vLLM 0.8.0 (AWQ Marlin W4A16)"],
		"Marlin W4A16 kernel achieves ~78% MBU on Ampere HBM2e",
	),
	sub(
		["sub-5090-qwen3-32b-int4", "nvidia-rtx-5090-32gb", "qwen3-32b"],
		["int4", "fp8", 9850, 74.6, "vLLM 0.8.1 (AWQ Marlin + FP8 KV)"],
		"GDDR7 1792 GB/s runs Qwen3-32B 4-bit comfortably on a single consumer GPU",
	),
	sub(
		["sub-4090-qwen3-8b-int4", "nvidia-rtx-4090-24gb", "qwen3-8b"],
		["int4", "fp16", 15800, 164.0, "vLLM 0.8.0 (AWQ Marlin Kernel)"],
		"Marlin INT4 kernel hits >80% effective memory bandwidth on Ada AD102",
	),
	sub(
		["sub-4090-qwen3-30b-a3b-int4", "nvidia-rtx-4090-24gb", "qwen3-30b-a3b", SRC.llama10879],
		["int4", "fp8", 18400, 245.0, "llama.cpp b5420 (Q4_K_M + FlashAttention)"],
		"30.5B total weights fit in 24GB VRAM at Q4 while only reading 3.3B active per token",
	),
	sub(
		["sub-4090x4-llama70b-int4", "nvidia-rtx-4090-24gb", "llama-3.3-70b"],
		["int4", "fp16", 5200, 41.0, "vLLM (TP=4 over PCIe 4.0 x16 without P2P)", 4],
		"PCIe all-reduce latency limits TP=4 scaling; P2P driver patch can improve +28%",
	),
	sub(
		["sub-3090-qwen3-8b-int4", "nvidia-rtx-3090-24gb", "qwen3-8b"],
		["int4", "fp16", 6600, 141.5, "ExLlamaV2 0.2.6 (EXL2 4.5bpw)"],
		"Highly tuned EXL2 kernel on GA102 GDDR6X (936 GB/s)",
	),
	sub(
		["sub-mi300x-llama70b-fp8", "amd-mi300x-192gb", "llama-3.3-70b", SRC.inferenceMax],
		["fp8", "fp8", 12100, 53.2, "vLLM 0.8.0 + ROCm 6.3 (AITER FlashAttention)"],
		"5.3 TB/s HBM3 with AMD AITER kernel tuning (InferenceMAX verified)",
	),
	sub(
		["sub-m3ultra-deepseek-int4", "apple-m3-ultra-512gb", "deepseek-r1-671b", SRC.llama4167],
		["int4", "fp16", 420, 29.5, "mlx-lm 0.22 (4-bit AWQ Metal)"],
		"512GB unified memory runs full 671B MoE on a single desktop at 160W",
	),
	sub(
		["sub-m4max-qwen3-30b-a3b-int4", "apple-m4-max-128gb", "qwen3-30b-a3b", SRC.llama4167],
		["int4", "fp16", 1950, 158.0, "mlx-lm 0.22 (4-bit DWQ)"],
		"546 GB/s unified memory streams 3.3B active parameters effortlessly",
	),
	sub(
		["sub-910b-qwen3-235b-int8", "huawei-ascend-910b-64gb", "qwen3-235b-a22b"],
		["int8", "fp16", 6800, 78.5, "MindIE 1.0.RC3 (ATB HCCS TP=4)", 4],
		"HCCS interconnect with Ascend Transformer Boost (ATB) fused MoE operators",
	),
	sub(
		["sub-gaudi3-llama70b-fp8", "intel-gaudi-3-128gb", "llama-3.3-70b", SRC.gaudi3],
		["fp8", "fp8", 9400, 41.5, "vLLM 0.8.0 Gaudi (Habana HPU FusedSDPA + FP8)"],
		"3.7 TB/s HBM2e + 8 MMEs on single OAM card running FP8 W8A8",
	),
	sub(
		["sub-arc-pro-b60-qwen3-30b-a3b-int4", "intel-arc-pro-b60-24gb", "qwen3-30b-a3b"],
		["int4", "fp8", 2150, 66.0, "llama.cpp SYCL / Vulkan (Q4_K_M + Xe2 XMX)"],
		"24GB GDDR6 fits full 30B-A3B Q4_K_M + 32K context on a single 200W Battlemage Pro card",
	),
	sub(
		["sub-arc-a770-qwen3-8b-int4", "intel-arc-a770-16gb", "qwen3-8b"],
		["int4", "fp16", 1850, 68.5, "llama.cpp SYCL (oneAPI IPEX-LLM Q4_K_M)"],
		"560 GB/s 256-bit GDDR6 bus delivers high MBU for 16GB budget card with SYCL XMX kernels",
	),
	sub(
		["sub-arc-b580-qwen3-8b-int4", "intel-arc-b580-12gb", "qwen3-8b"],
		["int4", "fp16", 1920, 58.2, "llama.cpp SYCL (Xe2 XMX Q4_K_M)"],
		"192-bit GDDR6 (456 GB/s) on Xe2 Battlemage consumer GPU",
	),
];

const round = (n: number, d = 1) => Number(n.toFixed(d));
const posNum = (v: unknown) => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) && n > 0 ? n : null;
};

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
	const mla = kvLora ? kvLora + pos(c.qk_rope_head_dim, 64) : null;

	let prec: Precision | undefined;
	if (qc && typeof qc === "object") {
		const q = qc as Record<string, unknown>;
		const bits = posNum(q.bits ?? q.w_bit);
		const m = typeof q.quant_method === "string" ? q.quant_method.toLowerCase() : "";
		if (bits === 4 || /(?:awq|gptq|mxfp4)/u.test(m)) prec = "int4";
		else if (bits === 8 || m.includes("fp8")) prec = m.includes("fp8") ? "fp8" : "int8";
	}
	const row: ModelRow = [`hf:${repoId.toLowerCase()}`, totalB, activeB, L, h, kv, hd, mla];
	const spec = m(row, [repoId.split("/")[1] || repoId, repoId]);
	return { ...spec, architecture: isMoe ? "moe" : "dense", defaultPrecision: prec };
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
	const row: ModelRow = [
		o.id ?? (isMoe ? `custom:${t}b-a${a}b` : `custom:${t}b`),
		t,
		a,
		t >= 300 ? 96 : t >= 65 ? 80 : t >= 25 ? 64 : t >= 12 ? 48 : 32,
		a >= 65 ? 8192 : a >= 25 ? 5120 : 4096,
		8,
		128,
		null,
	];
	const name = o.name?.trim() || (isMoe ? `Custom ${t}B-A${a}B` : `Custom ${t}B`);
	const repo = o.hfRepoId ? (parseHuggingFaceModelRef(o.hfRepoId) ?? "") : "";
	const spec = m(row, [name, repo]);
	return { ...spec, architecture: isMoe ? "moe" : "dense", defaultPrecision: o.defaultPrecision };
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

	const prec = QUANT_PATTERNS.find(([re]) => re.test(lower))?.[1];
	const name = norm.split("/")[1] || norm;
	const id = `hf:${lower}`;
	const mk = (row: [N, N, N, N, N?], arch: "dense" | "moe" = "moe"): LlmModelSpec => ({
		...m([id, ...row], [name, norm]),
		architecture: arch,
		defaultPrecision: prec,
	});

	const m1 = name.match(/(\d+(?:\.\d+)?)b[-_ ]a(\d+(?:\.\d+)?)b/iu);
	if (m1) {
		const t = Number(m1[1]);
		return mk([t, Number(m1[2]), t > 100 ? 94 : 48, t > 100 ? 4096 : 2048, 4]);
	}
	const m2 = name.match(/(\d+(?:\.\d+)?)b[-_ ](\d+)e/iu);
	if (m2) return mk([Number(m2[2]) >= 64 ? 400 : 109, Number(m2[1]), 48, 5120]);
	const m3 = name.match(/(\d+)x(\d+(?:\.\d+)?)b/iu);
	if (m3) {
		const [n, e] = [Number(m3[1]), Number(m3[2])];
		return mk([round(n * e * 0.82), round(2 * e * 0.92), e >= 20 ? 56 : 32, e >= 20 ? 6144 : 4096]);
	}
	const m4 = name.match(/(?:^|[-_ ])(\d+(?:\.\d+)?)b(?:$|[-_ .])/iu);
	if (m4) {
		const p = Number(m4[1]);
		const L = p >= 300 ? 126 : p >= 65 ? 80 : p >= 25 ? 64 : p >= 12 ? 48 : 32;
		const h = p >= 300 ? 16384 : p >= 65 ? 8192 : p >= 25 ? 5120 : 4096;
		return mk([p, p, L, h], "dense");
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
		return { ...hit, id, name, hfRepoId: norm, defaultPrecision: prec ?? hit.defaultPrecision };
	if (sfTotal && sfTotal > 1e6) {
		const p = Math.max(0.1, round(sfTotal / 1e9, 2));
		const o = {
			id,
			name,
			hfRepoId: norm,
			totalParamsB: p,
			activeParamsB: p,
			defaultPrecision: prec,
		};
		return buildCustomModelSpec(o);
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

export function evaluateGpuPerformance(
	gpu: GpuSpec,
	model: LlmModelSpec,
	w: WorkloadConfig,
): TheoreticalEvaluation {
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
	const vramStatus = vramPct > 100 ? "oom" : vramPct > 85 ? "tight" : "comfortable";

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
		bottleneck: vramStatus === "oom" ? "oom" : compSec > memSec ? "compute" : "memory_bandwidth",
	};
}

const EFFICIENCY_TIERS: readonly [N, InfraOptimizationTier, string][] = [
	[75, "extreme", "Near hardware ceiling"],
	[55, "production", "Production-tuned"],
	[35, "suboptimal", "Headroom available"],
];
export function evaluateUserSubmission(
	t: TheoreticalEvaluation,
	prefill: Opt,
	decode: N,
): InfraEfficiencyReport {
	const rawBw = t.gpuCount * t.gpu.memBandwidthGbs * 1e9;
	const rawFlops = t.gpuCount * t.effectiveTflopsPerGpu * 1e12;
	const mbuPct = round(((decode * t.decodeBytesPerStep) / rawBw) * 100);
	const mfuPct =
		prefill != null && prefill > 0
			? round(((prefill * t.prefillFlopsPerToken) / rawFlops) * 100)
			: null;
	const decodeCeilingPct = round((decode / Math.max(0.1, t.decodeSingleTps)) * 100);
	const fallback = [0, "bottlenecked", "Host or interconnect bound"] as const;
	const [, tier, tierLabel] =
		mbuPct > 100 || decodeCeilingPct > 105
			? ([0, "speculative_boost", "Speculative boost (>100% ceiling)"] as const)
			: (EFFICIENCY_TIERS.find(([min]) => decodeCeilingPct >= min) ?? fallback);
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
		const { modelId: id, modelName: name, totalParamsB, activeParamsB, weightPrecision: p } = s;
		return buildCustomModelSpec({ id, name, totalParamsB, activeParamsB, defaultPrecision: p });
	}
	return inferModelSpecFromRepoId(s.modelId.startsWith("hf:") ? s.modelId.slice(3) : s.modelName);
}

export function resolveActualBenchmarkForGpu(
	gpu: GpuSpec,
	t: TheoreticalEvaluation,
	subs: RealWorldSubmission[],
): ResolvedActualBenchmark {
	const gpuSubs = subs.filter((s) => s.gpuId === gpu.id);
	const ref = gpuSubs[0];
	if (!ref || t.vramStatus === "oom")
		return { actualDecodeTps: null, mbuPct: null, isDirectMatch: false };
	const evalSub = (ev: TheoreticalEvaluation, s: RealWorldSubmission) =>
		evaluateUserSubmission(ev, s.actualPrefillTps, s.actualDecodeSingleTps);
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
		return { actualDecodeTps, mbuPct: evalSub(t, exact).mbuPct, isDirectMatch: true };
	}
	const refTheo = evaluateGpuPerformance(
		gpu,
		resolveSubmissionModelSpec(ref, t.model) ?? t.model,
		ref,
	);
	const ratio = Math.min(0.92, Math.max(0.45, evalSub(refTheo, ref).decodeCeilingPct / 100));
	const actualDecodeTps = round(t.decodeSingleTps * ratio);
	return {
		actualDecodeTps,
		mbuPct: evaluateUserSubmission(t, null, actualDecodeTps).mbuPct,
		isDirectMatch: false,
	};
}

export function isSafeHttpUrl(value: string): boolean {
	try {
		const { protocol } = new URL(value);
		return protocol === "https:" || protocol === "http:";
	} catch {
		return false;
	}
}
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
