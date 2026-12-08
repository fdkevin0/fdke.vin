export const prerender = false;

import type { APIRoute } from "astro";
import { jsonNoStore } from "@/lib/api/http";

export const GET: APIRoute = () => jsonNoStore({ ok: true, pong: true });
