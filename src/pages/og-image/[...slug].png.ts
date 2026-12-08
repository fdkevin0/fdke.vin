import { readFileSync } from "node:fs";
import path from "node:path";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import type { APIContext, InferGetStaticPropsType } from "astro";
import satori, { type SatoriOptions } from "satori";
import { html } from "satori-html";
import { getAllPosts } from "@/data/post";
import { siteConfig } from "@/site.config";
import { getFormattedDate } from "@/utils/date";

const font = (file: string, weight: 400 | 700) => ({
	data: readFileSync(path.resolve("./src/assets", file)),
	name: "Roboto Mono",
	style: "normal" as const,
	weight,
});

const ogOptions: SatoriOptions = {
	width: 1200,
	height: 630,
	fonts: [font("roboto-mono-regular.ttf", 400), font("roboto-mono-700.ttf", 700)],
};

const iconDataUri = `data:image/png;base64,${readFileSync(path.resolve("./public/icons/icon-120.png")).toString("base64")}`;
const wasmReady = initWasm(
	readFileSync(path.resolve("./node_modules/@resvg/resvg-wasm/index_bg.wasm")),
);

const markup = (title: string, pubDate: string) =>
	html`<div tw="flex flex-col w-full h-full bg-[#1d1f21] text-[#c9cacc]">
		<div tw="flex flex-col flex-1 w-full p-10 justify-center">
			<p tw="text-2xl mb-6">${pubDate}</p>
			<h1 tw="text-6xl font-bold leading-snug text-white">${title}</h1>
		</div>
		<div tw="flex items-center justify-between w-full p-10 border-t border-[#2bbc89] text-xl">
			<div tw="flex items-center">
				<img src="${iconDataUri}" tw="w-[60px] h-[60px]" />
				<p tw="ml-3 font-semibold">${siteConfig.title}</p>
			</div>
			<p>by ${siteConfig.author}</p>
		</div>
	</div>`;

type Props = InferGetStaticPropsType<typeof getStaticPaths>;

export async function GET(context: APIContext) {
	await wasmReady;
	const { pubDate, title } = context.props as Props;
	const postDate = getFormattedDate(pubDate, { month: "long", weekday: "long" });
	const svg = await satori(markup(title, postDate), ogOptions);
	const pngBytes = new Resvg(svg).render().asPng();
	return new Response(pngBytes as unknown as BodyInit, {
		headers: {
			"Cache-Control": "public, max-age=31536000, immutable",
			"Content-Type": "image/png",
		},
	});
}

export async function getStaticPaths() {
	const posts = await getAllPosts();
	return posts
		.filter(({ data }) => !data.ogImage)
		.map((post) => ({
			params: { slug: post.id },
			props: { pubDate: post.data.updatedDate ?? post.data.publishDate, title: post.data.title },
		}));
}
