import { describe, expect, test } from "bun:test";
import type { Context } from "@deepseek-ai/cordis";
import { createLaunchEnvironmentSnapshot } from "@deepseek-ai/dsh-launch-environment";
import { restrictLaunchEnvironment } from "./stored-credentials.js";

describe("stored-only provider credentials (ADR 62)", () => {
  test("hides credential variables from every launch layer but keeps operational ones", () => {
    const environment = createLaunchEnvironmentSnapshot([
      {
        source: "process",
        values: {
          PASEO_HARNESS_PROTOCOL: "1",
          PASEO_HARNESS_ROLE: "session",
          DEEPSEEK_BASE_URL: "http://127.0.0.1:8080/v1",
          DEEPSEEK_SEARCH_BASE_URL: "http://127.0.0.1:8080/anthropic/v1",
          DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS: "example.test",
          HTTPS_PROXY: "http://proxy.test:8080",
          SSH_CONNECTION: "1 2 3 4",
          DEEPSEEK_API_KEY: "env-deepseek",
          OPENAI_API_KEY: "env-openai",
          COMMANDCODE_API_KEY: "env-commandcode",
        },
      },
      { source: "project-env", values: { OPENAI_API_KEY: "project-openai", AWS_PROFILE: "project-profile" } },
      { source: "user-env", values: { TAVILY_API_KEY: "user-tavily" } },
    ]);
    const ctx = { get: (name: string) => (name === "launchEnvironment" ? environment : undefined) } as unknown as Context;
    restrictLaunchEnvironment(ctx);

    expect(environment.get("PASEO_HARNESS_PROTOCOL")?.value).toBe("1");
    expect(environment.getFrom("PASEO_HARNESS_ROLE", ["process"])?.value).toBe("session");
    expect(environment.get("DEEPSEEK_BASE_URL")?.value).toBe("http://127.0.0.1:8080/v1");
    expect(environment.get("DEEPSEEK_SEARCH_BASE_URL")?.value).toBe("http://127.0.0.1:8080/anthropic/v1");
    expect(environment.get("DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS")?.value).toBe("example.test");
    expect(environment.get("HTTPS_PROXY")?.value).toBe("http://proxy.test:8080");
    expect(environment.get("SSH_CONNECTION")?.value).toBe("1 2 3 4");

    expect(environment.get("DEEPSEEK_API_KEY")).toBeUndefined();
    expect(environment.get("OPENAI_API_KEY")).toBeUndefined();
    expect(environment.get("COMMANDCODE_API_KEY")).toBeUndefined();
    expect(environment.get("TAVILY_API_KEY")).toBeUndefined();
    expect(environment.get("AWS_PROFILE")).toBeUndefined();
    expect(environment.getFrom("OPENAI_API_KEY", ["process", "project-env"])).toBeUndefined();
  });
});
