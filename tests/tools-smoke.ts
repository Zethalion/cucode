import { loadConfig } from "../src/config";
import { runTool } from "../src/tools";

const config = loadConfig();
const cwd = process.cwd();

console.log("--- shell ---");
console.log(await runTool("shell", JSON.stringify({ command: "echo hi from shell; pwd; echo $BASH_VERSION" }), config, cwd));

console.log("--- write ---");
console.log(await runTool("write_file", JSON.stringify({ path: "tmp_test.txt", content: "hello\n" }), config, cwd));

console.log("--- read ---");
console.log(await runTool("read_file", JSON.stringify({ path: "tmp_test.txt" }), config, cwd));

console.log("--- edit ---");
console.log(await runTool("edit_file", JSON.stringify({ path: "tmp_test.txt", old_string: "hello", new_string: "hello edited" }), config, cwd));

console.log("--- read edited ---");
console.log(await runTool("read_file", JSON.stringify({ path: "tmp_test.txt" }), config, cwd));

console.log("--- glob ---");
console.log(await runTool("glob", JSON.stringify({ pattern: "src/*.ts" }), config, cwd));

console.log("--- grep ---");
console.log(await runTool("grep", JSON.stringify({ pattern: "export function", path: "src", glob: "*.ts", max_results: 5 }), config, cwd));

console.log("--- glob ---");
console.log(await runTool("glob", JSON.stringify({ pattern: "src/config.ts" }), config, cwd));

console.log("--- pwsh ---");
console.log(await runTool("shell", JSON.stringify({ command: "$PSVersionTable.PSVersion.ToString()", shell: "pwsh" }), config, cwd));

console.log("--- outside workspace guard ---");
try {
  console.log(await runTool("read_file", JSON.stringify({ path: "../package.json" }), config, cwd));
} catch (error) {
  console.log("blocked:", (error as Error).message);
}
