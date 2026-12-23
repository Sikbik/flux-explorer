// Repository hygiene for a public project: no em dashes in our prose or interface copy, and no
// absolute home-directory paths that would leak a developer's machine.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.(ts|tsx|mjs|js|css|html|md|yml|yaml|json|rt|antt|bzl|bazel|sh|toml|txt)$|Dockerfile$/.test(f))
  .filter((f) => !/(^|\/)(package-lock\.json|fixtures|public\/data|crates\/.*\/data)(\/|$)/.test(f))
  // Git still lists a file that was deleted without a commit.
  .filter((f) => existsSync(`${root}/${f}`));

const emDash = String.fromCodePoint(0x2014);
const problems = [];
for (const file of files) {
  const lines = readFileSync(`${root}/${file}`, "utf8").split("\n");
  lines.forEach((line, i) => {
    if (line.includes(emDash)) problems.push(`${file}:${i + 1}: em dash`);
    if (/\/(home|Users)\/[a-z0-9_.-]+\//i.test(line)) problems.push(`${file}:${i + 1}: local home path`);
  });
}
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`text check: ${files.length} files clean`);
