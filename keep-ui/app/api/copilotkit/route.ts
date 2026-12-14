import {
  CopilotRuntime,
  OpenAIAdapter,
  copilotRuntimeNextJSAppRouterEndpoint,
} from "@copilotkit/runtime";
import { OpenAIError } from "openai";
import { NextRequest } from "next/server";
import { CopilotOpenAI } from "./copilot-openai";

export const POST = async (req: NextRequest) => {
  function initializeCopilotRuntime() {
    try {
      const openai = new CopilotOpenAI({
        organization: process.env.OPEN_AI_ORGANIZATION_ID,
        apiKey: process.env.OPEN_AI_API_KEY,
      });
      const serviceAdapter = new OpenAIAdapter({
        openai,
        ...(process.env.OPENAI_MODEL_NAME
          ? { model: process.env.OPENAI_MODEL_NAME }
          : {}),
      });
      const runtime = new CopilotRuntime();
      return { runtime, serviceAdapter };
    } catch (error) {
      if (error instanceof OpenAIError) {
        console.log("Error connecting to OpenAI", error);
      } else {
        console.error("Error initializing Copilot Runtime", error);
      }
      return null;
    }
  }

  const runtimeOptions = initializeCopilotRuntime();

  if (!runtimeOptions) {
    return new Response("Error initializing Copilot Runtime", { status: 500 });
  }
  const { handleRequest } = copilotRuntimeNextJSAppRouterEndpoint({
    runtime: runtimeOptions.runtime,
    serviceAdapter: runtimeOptions.serviceAdapter,
    endpoint: "/api/copilotkit",
  });

  return handleRequest(req);
};
