import "openai/shims/node";
import type OpenAI from "openai";
import { CopilotOpenAI } from "../copilot-openai";

const task: OpenAI.Chat.ChatCompletionCreateParamsStreaming = {
  model: "test-model",
  stream: true,
  messages: [{ role: "developer", content: "Summarize the incident." }],
  tools: [{ type: "function", function: { name: "setSummary" } }],
  tool_choice: "required",
};

async function sentBody(body: OpenAI.Chat.ChatCompletionCreateParamsStreaming) {
  const fetch = jest.fn().mockResolvedValue({ ok: true, headers: new Map() });
  const client = new CopilotOpenAI({
    apiKey: "test",
    dangerouslyAllowBrowser: true,
    fetch,
  });
  await client.chat.completions.create(body).asResponse();
  return JSON.parse(fetch.mock.calls[0][1].body);
}

it.each(["developer", "system"] as const)(
  "adds a user turn without changing the %s instruction or required tool call",
  async (role) => {
    const body = { ...task, messages: [{ role, content: "Summarize this." }] };
    expect(await sentBody(body)).toEqual({
      ...body,
      messages: [
        ...body.messages,
        { role: "user", content: expect.stringMatching(/\S/) },
      ],
    });
  }
);

it("leaves a conversation with a user turn unchanged", async () => {
  const chat = {
    ...task,
    messages: [...task.messages, { role: "user" as const, content: "Hello" }],
  };
  expect(await sentBody(chat)).toEqual(chat);
});

it("preserves the tool call and its result on a follow-up request", async () => {
  const followUp: OpenAI.Chat.ChatCompletionCreateParamsStreaming = {
    ...task,
    messages: [
      ...task.messages,
      { role: "user", content: "Summarize this incident." },
      {
        role: "assistant",
        tool_calls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "setSummary", arguments: "{}" },
          },
        ],
      },
      { role: "tool", tool_call_id: "call-1", content: "Summary saved." },
    ],
  };
  expect(await sentBody(followUp)).toEqual(followUp);
});

it("leaves an instruction-only request without required tool use unchanged", async () => {
  const other = { ...task, tool_choice: "auto" as const };
  expect(await sentBody(other)).toEqual(other);
});
