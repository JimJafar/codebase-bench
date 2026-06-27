import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText, tool, stepCountIs, jsonSchema } from 'ai';
import { z } from 'zod';

// 1) MCP -> Serena
const client = new Client({ name: 'e0-harness', version: '0.1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:8765/mcp')));
const { tools: serenaTools } = await client.listTools();
console.log('SERENA connected; tools:', serenaTools.length, '| has find_referencing_symbols:', serenaTools.some(t=>t.name==='find_referencing_symbols'));

// 2) model tool-loop sanity (a trivial local tool)
const marvin = createOpenAICompatible({ name:'marvin', baseURL:'http://localhost:8033/v1', apiKey:'sk-local-dummy' });
let called = 0;
const res = await generateText({
  model: marvin('Qwen3.6-27B-Q5-MTP-TP'),
  temperature: 0, seed: 42,
  stopWhen: stepCountIs(4),
  tools: {
    add: tool({ description:'Add two integers', inputSchema: z.object({a:z.number(),b:z.number()}),
      execute: async ({a,b}) => { called++; return { sum: a+b }; } }),
  },
  system: 'You can use tools. Use the add tool to answer.',
  prompt: 'What is 19 + 23? Use the add tool, then state the number.',
});
console.log('MODEL tool-loop: toolCalled=', called, '| steps=', res.steps.length, '| text=', JSON.stringify(res.text.slice(0,120)));
console.log('usage:', JSON.stringify(res.usage));
await client.close();
