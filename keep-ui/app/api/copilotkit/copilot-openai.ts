import OpenAI from "openai";
import type { FinalRequestOptions } from "openai/core";

export class CopilotOpenAI extends OpenAI {
  protected override async prepareOptions(options: FinalRequestOptions) {
    await super.prepareOptions(options);
    const body = options.body;

    // CopilotTask sends a single system message (mapped to developer by
    // OpenAIAdapter) and requires a tool call. Some endpoints need a user turn.
    if (
      options.method === "post" &&
      options.path === "/chat/completions" &&
      body !== null &&
      typeof body === "object" &&
      "tool_choice" in body &&
      body.tool_choice === "required" &&
      "tools" in body &&
      Array.isArray(body.tools) &&
      body.tools.length > 0 &&
      "messages" in body &&
      Array.isArray(body.messages) &&
      body.messages.length === 1 &&
      (body.messages[0]?.role === "developer" ||
        body.messages[0]?.role === "system")
    ) {
      options.body = {
        ...body,
        messages: [
          ...body.messages,
          { role: "user", content: "Perform the task described above." },
        ],
      };
    }
  }
}
