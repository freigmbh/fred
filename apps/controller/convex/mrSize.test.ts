import { describe, expect, it } from "vitest";
import { countsAsCode, sizeLabelOf } from "./mrSize";

describe("countsAsCode", () => {
  it.each([
    "apps/ui/src/main.tsx", "worker/run.py", "Dockerfile", "docker/Dockerfile.dev", ".gitlab-ci.yml", "package.json",
    "infra/main.tf", "db/migrations/001_init.sql", "styles/app.scss", "Makefile",
  ])("counts %s", (path) => expect(countsAsCode(path)).toBe(true));

  it.each([
    "README.md", "notes.txt", "docs/reference.html", "public/logo.png", "pnpm-lock.yaml", "package-lock.json", "yarn.lock",
    "src/app.test.ts", "src/app.spec.tsx", "src/__tests__/app.ts", "pkg/server_test.go", "tests/test_api.py",
    "src/test/java/AppTest.java", "src/__snapshots__/app.ts.snap", "fixtures/review.json",
    "convex/_generated/api.d.ts", "src/routeTree.gen.ts", "assets/app.min.js", "vendor/lib/index.js", "dist/main.js",
    "spec/models/user_spec.rb", "e2e/login.ts", "infra/.terraform.lock.hcl", "env/conda-lock.yml", ".pnp.cjs", ".yarn/releases/yarn-4.5.0.cjs",
  ])("leaves out %s", (path) => expect(countsAsCode(path)).toBe(false));
});

describe("sizeLabelOf", () => {
  const lines = (count: number) => [{ path: "src/app.ts", additions: count - Math.floor(count / 2), deletions: Math.floor(count / 2) }];

  it.each([[0, "XS"], [9, "XS"], [10, "S"], [29, "S"], [30, "M"], [99, "M"], [100, "L"], [499, "L"], [500, "XL"], [999, "XL"], [1000, "XXL"]])(
    "labels %i changed lines of code %s", (count, size) => expect(sizeLabelOf(lines(count))).toBe(`fred-size::${size}`));

  it("adds added and deleted lines of code files only", () => {
    expect(sizeLabelOf([
      { path: "src/a.ts", additions: 6, deletions: 5 },
      { path: "src/a.test.ts", additions: 500, deletions: 0 },
      { path: "README.md", additions: 300, deletions: 200 },
      { path: "pnpm-lock.yaml", additions: 4000, deletions: 3000 },
    ])).toBe("fred-size::S");
  });
});
