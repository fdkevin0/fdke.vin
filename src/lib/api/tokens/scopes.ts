import { z } from "zod";

export const API_SCOPES = ["api.ping", "api.dlsite.read", "api.exhentai.read", "api.*"] as const;
export const apiScopeSchema = z.enum(API_SCOPES);
export type ApiScope = z.infer<typeof apiScopeSchema>;
