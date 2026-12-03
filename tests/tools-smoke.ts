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

console.log("--- list ---");
console.log(await runTool("list_dir", JSON.stringify({ path: "." }), config, cwd));

console.log("--- pwsh ---");
console.log(await runTool("shell", JSON.stringify({ command: "$PSVersionTable.PSVersion.ToString()", shell: "pwsh" }), config, cwd));
