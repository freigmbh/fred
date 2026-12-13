// The scoped size labels, smallest first. `below` is the exclusive upper bound of changed code lines for the bucket.
export const sizeLabels = [
  { name: "fred-size::XS", below: 10, color: "#8b949e", description: "Fewer than 10 changed lines of code. FRED leaves out tests, docs, lockfiles, and generated files." },
  { name: "fred-size::S", below: 30, color: "#d4a72c", description: "10 to 29 changed lines of code. FRED leaves out tests, docs, lockfiles, and generated files." },
  { name: "fred-size::M", below: 100, color: "#e8912d", description: "30 to 99 changed lines of code. FRED leaves out tests, docs, lockfiles, and generated files." },
  { name: "fred-size::L", below: 500, color: "#e16f24", description: "100 to 499 changed lines of code. FRED leaves out tests, docs, lockfiles, and generated files." },
  { name: "fred-size::XL", below: 1000, color: "#cf222e", description: "500 to 999 changed lines of code. FRED leaves out tests, docs, lockfiles, and generated files." },
  { name: "fred-size::XXL", below: Infinity, color: "#82071e", description: "1000 or more changed lines of code. FRED leaves out tests, docs, lockfiles, and generated files." },
] as const;

export type SizeLabel = (typeof sizeLabels)[number]["name"];

const codeExtensions = new Set([
  "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "vue", "svelte", "astro",
  "py", "go", "rs", "java", "kt", "kts", "scala", "groovy", "gradle", "cs", "fs", "vb", "php", "rb", "swift", "m", "mm",
  "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "dart", "lua", "pl", "r", "jl", "ex", "exs", "erl", "hs", "clj", "elm",
  "sql", "sh", "bash", "zsh", "ps1", "css", "scss", "sass", "less", "html", "htm",
  "json", "jsonc", "json5", "yml", "yaml", "toml", "ini", "properties", "xml", "tf", "tfvars", "hcl", "nix", "proto", "graphql", "gql", "cmake", "mk", "dockerfile",
]);
const codeFileNames = /^(Dockerfile|Containerfile)(\..+)?$|^(Makefile|Jenkinsfile|Gemfile|Rakefile|Vagrantfile)$/;
// Lockfiles whose extension would otherwise count as code.
const lockfiles = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "packages.lock.json", ".terraform.lock.hcl", "conda-lock.yml"]);
// Directories of tests, docs, and generated or vendored code, anywhere in the path.
const skippedDirectories = new Set(["test", "tests", "__tests__", "spec", "e2e", "__snapshots__", "fixtures", "docs", "_generated", "__generated__", "generated", "dist", "node_modules", "vendor", ".yarn"]);
const testFileNames = /\.(test|spec)\.|_spec\.|_test\.go$|^test_.*\.py$/;
const generatedFileNames = /\.(gen|generated|min)\.[^.]+$|\.pb\.go$|_pb2\.py$|^\.pnp\./;

// True when a changed file counts toward the MR's size: code or configuration, and not a lockfile, test, doc, or generated file.
export function countsAsCode(path: string) {
  const segments = path.split("/");
  const name = segments.pop() ?? "";
  const dot = name.lastIndexOf(".");
  const code = codeFileNames.test(name) || (dot > 0 && codeExtensions.has(name.slice(dot + 1).toLowerCase()));
  return code && !lockfiles.has(name) && !testFileNames.test(name) && !generatedFileNames.test(name)
    && !segments.some((segment) => skippedDirectories.has(segment));
}

// The size label of an MR from GitLab's per-file line counts: added plus deleted lines of the files that count as code.
export function sizeLabelOf(stats: readonly { path: string; additions: number; deletions: number }[]): SizeLabel {
  const lines = stats.filter((stat) => countsAsCode(stat.path)).reduce((sum, stat) => sum + stat.additions + stat.deletions, 0);
  return sizeLabels.find((label) => lines < label.below)?.name ?? "fred-size::XXL";
}
