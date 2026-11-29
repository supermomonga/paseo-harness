import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginButtonContentProps, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { agentStatesSubscription, goalActionRpc, type GoalStateView } from "../shared/agent-ui";
import { Button } from "./controls";
import { describeError } from "./value";

export function goalPhaseLabel(goal: GoalStateView): string {
  switch (goal.phase) {
    case "active":
      return goal.activation === "armed" ? "Working on the goal" : "Goal waiting to resume";
    case "paused":
      return "Goal paused";
    case "blocked":
      return "Goal blocked";
    case "complete":
      return "Goal complete";
  }
}

export function goalIcon(goal: GoalStateView): string {
  switch (goal.phase) {
    case "active":
      return goal.activation === "armed" ? "Goal" : "CirclePause";
    case "paused":
      return "CirclePause";
    case "blocked":
      return "CircleAlert";
    case "complete":
      return "CircleCheckBig";
  }
}

function phaseColor(goal: GoalStateView, theme: PluginTheme): string {
  switch (goal.phase) {
    case "complete":
      return theme.colors.statusSuccess;
    case "blocked":
      return theme.colors.statusDanger;
    case "paused":
      return theme.colors.statusWarning;
    case "active":
      return goal.activation === "armed" ? theme.colors.foreground : theme.colors.statusWarning;
  }
}

const resumable = (goal: GoalStateView) =>
  goal.phase === "paused" || goal.phase === "blocked" || (goal.phase === "active" && goal.activation === "disarmed");

/** The body of the Goal pill's popover: the objective, its progress, and dsh's goal actions. */
export function GoalPopover(props: PluginButtonContentProps) {
  const { theme, layout } = props;
  const agentId = props.context === "agent" ? props.agentId : "";
  const [read, setRead] = useState<{ goal: GoalStateView | null; live: boolean } | undefined>();
  const receive = useCallback(
    ({ agents }: { agents: { agentId: string; goal: GoalStateView | null; live: boolean }[] }) => {
      const state = agents.find((candidate) => candidate.agentId === agentId);
      setRead({ goal: state?.goal ?? null, live: state?.live ?? false });
    },
    [agentId],
  );
  const subscription = useSubscription(agentStatesSubscription, {}, receive);
  const act = useRpc(goalActionRpc);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const run = useCallback(
    async (input: Parameters<typeof act>[0]) => {
      setBusy(true);
      setError(null);
      try {
        await act(input);
        setEditing(null);
        setConfirmClear(false);
      } catch (cause) {
        setError(describeError(cause, "The goal could not be changed."));
      } finally {
        setBusy(false);
      }
    },
    [act],
  );

  const muted = { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 } as const;
  const frame = { gap: 12, ...(layout.compact ? {} : { width: 340 }) } as const;
  const goal = read?.goal ?? null;
  if (!goal)
    return (
      <View style={frame}>
        <Text style={muted}>
          {read === undefined ? (subscription.status === "error" ? "The goal could not be read." : "Loading…") : "This agent has no goal. Send /goal <objective> to set one."}
        </Text>
      </View>
    );

  const live = read?.live ?? false;
  return (
    <View style={frame}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ flex: 1, color: phaseColor(goal, theme), fontSize: 14, lineHeight: 20, fontWeight: "600" }}>{goalPhaseLabel(goal)}</Text>
        <Text style={{ ...muted, fontVariant: ["tabular-nums"] }}>
          Round {goal.roundsStarted}/{goal.maxGoalRounds}
        </Text>
      </View>
      {editing === null ? (
        <Text selectable style={{ color: theme.colors.foreground, fontSize: 14, lineHeight: 20 }}>
          {goal.objective}
        </Text>
      ) : (
        <TextInput
          value={editing}
          onChangeText={setEditing}
          multiline
          accessibilityLabel="Goal objective"
          style={{
            minHeight: 80,
            color: theme.colors.foreground,
            backgroundColor: theme.colors.surface2,
            borderColor: theme.colors.border,
            borderWidth: 1,
            borderRadius: 6,
            padding: 8,
            fontSize: 14,
            textAlignVertical: "top",
          }}
        />
      )}
      {goal.blockedReason ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 13, lineHeight: 20 }}>
          {goal.blockedReason.message} ({goal.blockedReason.code})
        </Text>
      ) : null}
      {!live ? <Text style={muted}>The agent is not running. Send it a message to change the goal.</Text> : null}
      {error ? <Text style={{ color: theme.colors.statusDanger, fontSize: 13, lineHeight: 20 }}>{error}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {editing !== null ? (
          <>
            <Button
              label="Save"
              tone="accent"
              theme={theme}
              disabled={busy || editing.trim() === ""}
              onPress={() => void run({ agentId, action: "edit", objective: editing.trim() })}
            />
            <Button label="Cancel" theme={theme} disabled={busy} onPress={() => setEditing(null)} />
          </>
        ) : (
          <>
            {goal.phase === "active" && goal.activation === "armed" ? (
              <Button label="Pause" theme={theme} disabled={busy || !live} onPress={() => void run({ agentId, action: "pause" })} />
            ) : null}
            {resumable(goal) ? (
              <Button label="Resume" tone="accent" theme={theme} disabled={busy || !live} onPress={() => void run({ agentId, action: "resume" })} />
            ) : null}
            {goal.phase !== "complete" ? (
              <>
                <Button label="Mark complete" theme={theme} disabled={busy || !live} onPress={() => void run({ agentId, action: "complete" })} />
                <Button label="Edit" theme={theme} disabled={busy || !live} onPress={() => setEditing(goal.objective)} />
              </>
            ) : null}
            <Button
              label={confirmClear ? "Clear the goal?" : "Clear"}
              tone="danger"
              theme={theme}
              disabled={busy || !live}
              onPress={() => (confirmClear ? void run({ agentId, action: "clear" }) : setConfirmClear(true))}
            />
          </>
        )}
      </View>
    </View>
  );
}
