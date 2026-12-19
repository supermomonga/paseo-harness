import type { PluginChatFooterItemProps } from "@getpaseo/plugin/client";
import { useAgent, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { useAgentUiState } from "./agent-state";
import { autoMemoryFooterCard, type AutoMemoryFooterCard } from "./auto-memory-view";
import { Button } from "./controls";
import { fontSizes, leading } from "./typography";

interface AutoMemoryFooterCardProps {
  agentId: string;
  workspaceId: string;
  theme: PluginChatFooterItemProps["theme"];
  card: AutoMemoryFooterCard;
}

function AutoMemoryFooterCardView({ agentId, workspaceId, theme, card }: AutoMemoryFooterCardProps) {
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const font = fontSizes(theme);
  const detailColor =
    card.tone === "error"
      ? theme.colors.statusDanger
      : card.tone === "warning"
        ? theme.colors.statusWarning
        : theme.colors.foregroundMuted;
  return (
    <View
      style={{
        marginTop: 8,
        padding: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: font.base, fontWeight: "600" }}>{card.title}</Text>
        <Text
          accessibilityRole={card.tone === "error" ? "alert" : undefined}
          style={{ color: detailColor, fontSize: font.sm, lineHeight: leading(font.sm) }}
        >
          {card.detail}
        </Text>
      </View>
      <Button
        label="Open Memory"
        theme={theme}
        onPress={() => {
          workspaceLayout.open({ panelId: "memory", params: { agentId } }, { placement: { type: "explorer" } });
        }}
      />
    </View>
  );
}

/**
 * The auto memory status card at the bottom of an agent chat (Paseo 0.20.3+). It appears only
 * while auto-save extraction runs or when the latest extraction failed or was skipped by a conflict,
 * and opens the Memory panel.
 */
export function AutoMemoryFooterItem({ agentId, theme }: PluginChatFooterItemProps) {
  const state = useAgentUiState(agentId);
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const card = autoMemoryFooterCard(state?.memory);
  if (card === undefined || !workspaceId) return null;
  return <AutoMemoryFooterCardView agentId={agentId} workspaceId={workspaceId} theme={theme} card={card} />;
}
