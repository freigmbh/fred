import type { DiagnosticEvent } from "@fred/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { SandboxError } from "../errors";
import { Diagnostics } from "../diagnostics/recorder";
import { pageBudget, pageOfRows, listDiffsInput, readDiffInput, type DiffCatalog } from "../diffCatalog";
import { listFindingsInput, readFindingInput, type FindingCatalog } from "../findingCatalog";
import { maximumFileBytes } from "./filesystem";
import type { Workspace } from "./workspace";

const readInput = z.object({ path: z.string().min(1), startLine: z.number().int().positive().default(1), maxLines: z.number().int().min(1).max(500).default(200) });
const instructionInput = z.object({ path: z.string().min(1).optional(), cursor: z.number().int().nonnegative().default(0), maxBytes: pageBudget }).strict();
const globInput = z.object({ pattern: z.string().min(1).max(500), limit: z.number().int().min(1).max(1000).default(200) });
const grepInput = z.object({ query: z.string().min(1).max(1000), pattern: z.string().min(1).max(500).default("**/*"), limit: z.number().int().min(1).max(500).default(100) });
const loadInput = z.object({ name: z.string().min(1).max(500) });

// Matches the documented glob subset in bounded time, including hidden files.
const matchesGlob = (file: string, pattern: string) => {
  const tokens = pattern.match(/\*\*\/|\*\*|[\s\S]/g) ?? [];
  let previous = Array.from({ length: file.length + 1 }, (_, index) => index === 0);
  for (const token of tokens) {
    const next = Array<boolean>(file.length + 1).fill(false);
    let prefixMatched = false;
    for (let index = 0; index <= file.length; index++) {
      if (token === "**/") {
        next[index] = previous[index]! || (prefixMatched && file[index - 1] === "/");
        prefixMatched ||= previous[index]!;
      } else if (token === "*" || token === "**") {
        next[index] = previous[index]! || (index > 0 && next[index - 1]! && (token === "**" || file[index - 1] !== "/"));
      } else if (index > 0) {
        next[index] = previous[index - 1]! && (token === "?" ? file[index - 1] !== "/" : file[index - 1] === token);
      }
    }
    previous = next;
  }
  return previous[file.length]!;
};

// How a paged tool continues, said once per tool description so the prompt never repeats it. Catalog rows can span pages.
const paging = "Pass nextCursor back until it is null.";
const rowPaging = `Append each page's text to the last, since a row can span pages. ${paging}`;

// A model-facing tool: its arguments are validated against `inputSchema` before `run` sees them.
const tool = <A>(description: string, inputSchema: z.ZodType<A>, run: (args: A) => Effect.Effect<string, SandboxError>) => ({
  description, inputSchema,
  execute: (input: unknown) => {
    const parsed = inputSchema.safeParse(input);
    return parsed.success ? run(parsed.data) : Effect.fail(new SandboxError({ message: `Invalid tool arguments: ${parsed.error.message}` }));
  },
});

type ToolName = Exclude<NonNullable<DiagnosticEvent["tool"]>, "denied">;

// Builds the model-facing tools for one stage: controlled checkout reads plus paged access to the job's diff catalog and
// this bot's stored findings.
// Their names are the diagnostic tool names, so every call is recorded under its own name and anything else as denied.
export const makeCheckoutTools = ({ filesystem, instructions, skills }: Workspace, diffCatalog: DiffCatalog, findingCatalog: FindingCatalog) => Effect.gen(function* () {
  const diagnostics = yield* Diagnostics;
  const tools = {
    read: tool(`Read numbered lines of a checkout-relative text file at the head. Binary files and files over ${maximumFileBytes / 1024 / 1024} MiB cannot be read.`, readInput, (args) => Effect.gen(function* () {
      const content = yield* filesystem.read(args.path);
      const lines = content.split("\n");
      const selected = lines.slice(args.startLine - 1, args.startLine - 1 + args.maxLines);
      const body = selected.map((line, index) => `${args.startLine + index}: ${line}`).join("\n");
      return `${args.path} (${lines.length} lines)\n${body.slice(0, 100_000)}${body.length > 100_000 ? "\nOutput truncated at 100,000 characters." : ""}`;
    })),
    read_instruction: tool(`Read a deferred instruction or a referenced guide from the pinned target commit by repository-relative path. Omit path to list deferred paths, one JSON string per line. Append each page's text, even mid-line. ${paging}`, instructionInput, ({ path, cursor, maxBytes }) => Effect.gen(function* () {
      const page = pageOfRows(yield* instructions.read(path), cursor, maxBytes);
      if (!page) return yield* new SandboxError({ message: "Invalid instruction cursor. Use the nextCursor returned by read_instruction." });
      return JSON.stringify(page);
    })),
    glob: tool('List checkout files whose whole path matches a glob of *, **, and ?. "**/*.ts" matches at any depth, "*.ts" only at the root.', globInput, (args) => Effect.sync(() => {
      const matching = filesystem.files.filter((file) => matchesGlob(file, args.pattern));
      return JSON.stringify({ files: matching.slice(0, args.limit), total: matching.length, truncated: matching.length > args.limit });
    })),
    grep: tool("Find a literal, case-sensitive string in checkout text files. pattern narrows the files with the glob syntax of glob.", grepInput, (args) => Effect.gen(function* () {
      const matches: { path: string; line: number; text: string }[] = [];
      const skipped: string[] = [];
      let truncated = false;
      for (const file of filesystem.files.filter((file) => matchesGlob(file, args.pattern))) {
        if (truncated) break;
        const content = yield* filesystem.read(file).pipe(Effect.catch(() => { skipped.push(file); return Effect.succeed(null); }));
        if (content === null) continue;
        for (const [index, line] of content.split("\n").entries()) {
          if (!line.includes(args.query)) continue;
          if (matches.length === args.limit) { truncated = true; break; }
          matches.push({ path: file, line: index + 1, text: line.slice(0, 2000) });
        }
      }
      return JSON.stringify({ matches, skippedFiles: skipped, truncated });
    })),
    list_skills: tool("List the repository's skills: name, description, and SKILL.md path.", z.object({}), () => Effect.succeed(JSON.stringify({ skills: skills.entries }))),
    load_skill: tool("Load a repository skill by name or exact SKILL.md path. A missing skill returns a note and is reported to the merge request author; continue without it.", loadInput, (args) => skills.load(args.name)),
    read_diff: { description: `Read one page of a patch by its CHANGED FILES id and range. It is the only source of deleted lines and files. Each line carries its oldLine and newLine file line numbers; line and column are patch offsets for paging. ${paging} A page can end mid-line.`, inputSchema: readDiffInput, execute: diffCatalog.read },
    list_diffs: { description: `Read one page of the CHANGED FILES catalog when the prompt does not inline it. ${rowPaging}`, inputSchema: listDiffsInput, execute: diffCatalog.list },
    list_findings: { description: `Read one page of this bot's stored findings on the merge request, one JSON row each, in every status. ${rowPaging}`, inputSchema: listFindingsInput, execute: findingCatalog.list },
    read_finding: { description: "Read one stored finding in full by its row id: the row plus body, rejectReason, decisionReason, and discussionId.", inputSchema: readFindingInput, execute: findingCatalog.read },
  } satisfies Record<ToolName, { description: string; inputSchema: z.ZodType; execute: (input: unknown) => Effect.Effect<string, SandboxError> }>;
  const isTool = (name: string): name is ToolName => Object.hasOwn(tools, name);
  const definitions = Object.entries(tools).map(([name, { description, inputSchema }]) => ({ name, description, inputSchema }));
  const execute = (name: string, input: unknown) => Effect.suspend(() => {
    const known = isTool(name) ? name : undefined;
    const started = Date.now();
    diagnostics.emit({ kind: "tool_started", tool: known ?? "denied" });
    const run = known ? tools[known].execute(input)
      : Effect.fail(new SandboxError({ message: `Tool "${name}" is not permitted. Available tools: ${Object.keys(tools).join(", ")}.` }));
    return run.pipe(Effect.onExit((exit) => Effect.sync(() => {
      diagnostics.emit({ kind: "tool_completed", tool: known ?? "denied", durationMs: Date.now() - started, outcome: exit._tag === "Success" ? "success" : "failure" });
    })));
  });
  return { definitions, execute };
});

export type CheckoutTools = Effect.Success<ReturnType<typeof makeCheckoutTools>>;
