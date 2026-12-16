import { type PluginButtonContentProps, useSubscription } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { agentStatesSubscription, type AgentUiState } from "../shared/agent-ui";
import type { AgentRouterView } from "../shared/router";
import { waitText } from "../shared/router-rules";
import { Line } from "./models/kit";

/** The Router pill: the Route serving the agent now, or that it waits for one. */
export function routerShown(router: AgentRouterView): { title: string; icon: string; label: string } {
  if (router.waitingUntil !== undefined) return { title: `${router.name}: waiting for a Route to recover`, icon: "Hourglass", label: "Router waiting" };
  return {
    title: `${router.name} (Router)`,
    icon: "Route",
    label: router.serving ? router.serving.label : router.name,
  };
}

const ticking = (router: AgentRouterView | null | undefined) =>
  router !== null && router !== undefined && (router.waitingUntil !== undefined || router.routes.some((route) => route.until !== undefined));

/** The body of the Router pill's popover: each Route's state, in priority order. */
export function RouterPopover(props: PluginButtonContentProps) {
  const { theme, layout } = props;
  const agentId = props.context === "agent" ? props.agentId : "";
  const [router, setRouter] = useState<AgentRouterView | null | undefined>();
  const [now, setNow] = useState(() => Date.now());
  const receive = useCallback(
    ({ agents }: { agents: AgentUiState[] }) => setRouter(agents.find((candidate) => candidate.agentId === agentId)?.router ?? null),
    [agentId],
  );
  useSubscription(agentStatesSubscription, {}, receive);
  useEffect(() => {
    if (!ticking(router)) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [router]);

  const frame = { gap: 10, ...(layout.compact ? {} : { width: 360 }) } as const;
  if (!router)
    return (
      <View style={frame}>
        <Line text={router === undefined ? "Reading the Model Router…" : "This agent no longer uses a Model Router."} theme={theme} />
      </View>
    );

  return (
    <View style={frame}>
      <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{router.name}</Text>
      {router.waitingUntil !== undefined ? (
        <Line text={`No Route can serve now. The agent waits about ${waitText(router.waitingUntil - now)} for the first to recover.`} tone="notice" theme={theme} />
      ) : router.serving ? (
        <Line text={`The last request went to ${router.serving.label}.`} theme={theme} />
      ) : (
        <Line text="No request has gone through the Router in this session yet." theme={theme} />
      )}
      <View style={{ gap: 6 }}>
        {router.routes.map((route, index) => {
          const serving = router.serving?.provider === route.provider && router.serving.model === route.model;
          const state =
            route.status === "ready"
              ? { text: serving ? "Serving" : "Ready", tone: "success" as const }
              : route.status === "off"
                ? { text: "Off", tone: "muted" as const }
                : route.status === "unusable"
                  ? { text: route.reason ?? "Not available", tone: "error" as const }
                  : { text: `${route.reason ?? "Resting"}, back in ${waitText((route.until ?? now) - now)}`, tone: "notice" as const };
          return (
            <View key={`${route.provider}/${route.model}`} style={{ gap: 1 }}>
              <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: serving ? "600" : "400" }}>
                {index + 1}. {route.label}
              </Text>
              <Line text={state.text} tone={state.tone} theme={theme} />
            </View>
          );
        })}
      </View>
      <Line text="Edit the Router on the plugin's Model Router tab." theme={theme} />
    </View>
  );
}
