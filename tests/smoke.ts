import { loadConfig } from "../src/config";
import { streamChat } from "../src/api";
import { TOOL_DEFINITIONS } from "../src/tools";

const config = loadConfig();

const result = await streamChat({
  config,
  messages: [
    { role: "system", content: config.systemPrompt },
    { role: "user", content: 'Use the glob tool with pattern "src/*.ts" and then reply with one short sentence.' },
  ],
  tools: TOOL_DEFINITIONS,
  onContent: (chunk) => process.stdout.write(chunk),
  onReasoning: (chunk) => process.stdout.write(`[think] ${chunk}`),
});

console.log("\n--- result ---");
console.log("content:", result.content);
console.log("toolCalls:", JSON.stringify(result.toolCalls, null, 2));
console.log("usage:", result.usage);
