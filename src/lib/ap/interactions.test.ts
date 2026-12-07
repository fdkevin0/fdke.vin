import { describe, expect, it } from "vitest";
import { interactionCountsForNotes } from "@/lib/ap/interactions";
import type { ApEnv } from "@/lib/ap/runtime";

describe("interactionCountsForNotes", () => {
	it("chunks >100 note IDs into <=80 bind-parameter statements", async () => {
		const boundLengths: number[] = [];
		const db = {
			prepare() {
				const statement = {
					args: [] as unknown[],
					bind(...args: unknown[]) {
						statement.args = args;
						return statement;
					},
				};
				return statement;
			},
			async batch(statements: { args: unknown[] }[]) {
				boundLengths.push(...statements.map((stmt) => stmt.args.length));
				return [
					{ results: [{ note_id: "note-0", kind: "like", total: 3 }] },
					{ results: [{ note_id: "note-85", kind: "reply", total: 2 }] },
					{ results: [{ note_id: "note-165", kind: "announce", total: 4 }] },
				];
			},
		};

		const noteIds = Array.from({ length: 170 }, (_, index) => `note-${index}`);
		const counts = await interactionCountsForNotes({ DATABASE: db } as unknown as ApEnv, noteIds);

		expect(boundLengths).toEqual([80, 80, 10]);
		expect(counts.get("note-0")).toEqual({ replies: 0, likes: 3, announces: 0 });
		expect(counts.get("note-85")).toEqual({ replies: 2, likes: 0, announces: 0 });
		expect(counts.get("note-165")).toEqual({ replies: 0, likes: 0, announces: 4 });
	});
});
