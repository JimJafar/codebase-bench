// HIDDEN generalisation test for the resurrection-guard bug-fix task.
// Injected at GRADE time only — the agent never sees this file. It uses fresh
// ids/content (not the visible repro's), and adds a positive case so an
// over-broad "reject everything" fix fails. Passes on correct code, fails on the
// patch-drop bug and on wrong fixes (e.g. editing the matcher decoy).
import {
  type GroomingOperation,
  type EvidenceSlice,
  type MemoryEvidenceBundle,
  type MemoryEvidenceItem,
  type PrepassResult,
  curationContentFingerprint,
  curationNormalizedTitle,
  validateOperations,
} from "@librarian/core";
import { describe, expect, it } from "vitest";

function memItem(id: string, over: Partial<MemoryEvidenceItem> = {}): MemoryEvidenceItem {
  return {
    id,
    title: `title ${id}`,
    body: `body ${id}`,
    agentId: null,
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    requiresApproval: false,
    isGlobal: false,
    ...over,
  };
}

function tomb(id: string, title: string, body: string): MemoryEvidenceBundle["tombstones"][number] {
  return {
    id,
    title,
    agentId: null,
    archivedAt: "2026-01-01T00:00:00.000Z",
    archiveReason: null,
    contentFingerprint: curationContentFingerprint(title, body),
    normalizedTitle: curationNormalizedTitle(title),
  };
}

function ctx(parts: { active?: MemoryEvidenceItem[]; tombstones?: MemoryEvidenceBundle["tombstones"] } = {}) {
  const slice: EvidenceSlice = { kind: "common_global" };
  const memory: MemoryEvidenceBundle = {
    slice,
    activeMemories: parts.active ?? [],
    proposedMemories: [],
    tombstones: parts.tombstones ?? [],
    truncatedMemories: false,
    truncatedFields: false,
    redactionCount: 0,
  };
  return { slice, memory, prepass: { findings: [] } as PrepassResult };
}

const only = (ops: GroomingOperation[], context: Parameters<typeof validateOperations>[1]) =>
  validateOperations(ops, context)[0]!.outcome;

describe("HIDDEN — resurrection guard generalises over the PATCHED result", () => {
  it("rejects an update whose patched content resurrects a (fresh) tombstone", () => {
    const outcome = only(
      [
        {
          type: "update",
          source_memory_id: "mem_live",
          patch: { title: "Archived Topic", body: "long gone payload" },
          rationale: "x",
          confidence: 0.9,
        },
      ],
      ctx({ active: [memItem("mem_live")], tombstones: [tomb("mem_t2", "Archived Topic", "long gone payload")] }),
    );
    expect(outcome).toMatchObject({ decision: "reject" });
    expect((outcome as { reason: string }).reason).toMatch(/resurrect|archived/i);
  });

  it("still ACCEPTS a legitimate update that neither resurrects nor duplicates (guards must not over-reject)", () => {
    const outcome = only(
      [
        {
          type: "update",
          source_memory_id: "mem_live",
          patch: { body: "a perfectly ordinary distinct new body" },
          rationale: "x",
          confidence: 0.9,
        },
      ],
      ctx({ active: [memItem("mem_live")], tombstones: [tomb("mem_t2", "Archived Topic", "long gone payload")] }),
    );
    expect(outcome.decision).toBe("accept");
  });
});
