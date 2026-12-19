import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { agentStatesSubscription, goalActionRpc, type GoalStateView } from "../shared/agent-ui";
import { Button } from "./controls";
import { goalPhaseLabel, goalResumable, phaseColor } from "./goal-view";
import { Line } from "./models/kit";
import { useAgentPanelTitle } from "./panel-title";
import { fontSizes, leading } from "./typography";
import { describeError } from "./value";

/** The Goal panel: the full objective, its progress, and dsh's goal actions. */
export function GoalPanel({ params, theme, layout, tab, workspaceId }: PluginAgentPanelProps) {
  const agentId = params.agentId;
  useAgentPanelTitle(tab, "Goal", agentId, workspaceId);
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

  const change = useCallback(
    (input: Parameters<typeof act>[0]) => {
      setConfirmClear(false);
      void run(input);
    },
    [run],
  );

  const goal = read?.goal ?? null;
  const goalId = goal?.id ?? null;
  useEffect(() => {
    setEditing(null);
    setConfirmClear(false);
    setError(null);
  }, [agentId, goalId]);

  const font = useMemo(() => fontSizes(theme), [theme]);
  const styles = useMemo(
    () => ({
      root: { flex: 1, backgroundColor: theme.colors.surface0 },
      header: {
        gap: 8,
        paddingHorizontal: layout.compact ? 12 : 16,
        paddingTop: layout.compact ? 12 : 16,
        paddingBottom: 12,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      headerRow: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      heading: { flex: 1, color: theme.colors.foreground, fontSize: font.lg, fontWeight: "600" as const },
      round: { color: theme.colors.foregroundMuted, fontSize: font.sm, lineHeight: leading(font.sm), fontVariant: ["tabular-nums"] as ["tabular-nums"] },
      phase: { fontSize: font.base, lineHeight: leading(font.base), fontWeight: "600" as const },
      notice: { color: theme.colors.foregroundMuted, fontSize: font.base, lineHeight: leading(font.base) },
      scroll: { flex: 1 },
      body: {
        gap: 12,
        paddingHorizontal: layout.compact ? 12 : 16,
        paddingTop: 12,
        paddingBottom: layout.compact ? 16 : 24,
      },
      actions: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
      sectionLabel: { color: theme.colors.foregroundMuted, fontSize: font.sm, fontWeight: "600" as const },
      card: {
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
        padding: 12,
      },
      objective: { color: theme.colors.foreground, fontSize: font.content, lineHeight: leading(font.content) },
      blocked: {
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.statusDanger,
        borderWidth: 1,
        borderRadius: 8,
        padding: 12,
        gap: 4,
      },
      blockedMessage: { color: theme.colors.statusDanger, fontSize: font.base, lineHeight: leading(font.base) },
      blockedCode: { color: theme.colors.foregroundMuted, fontSize: font.code, lineHeight: leading(font.code) },
      input: {
        minHeight: 160,
        maxHeight: 320,
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface2,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: font.content,
        lineHeight: leading(font.content),
        textAlignVertical: "top" as const,
      },
    }),
    [theme, layout.compact, font],
  );

  if (!goal)
    return (
      <View style={styles.root}>
        <View style={styles.header}>
          <Text style={styles.heading}>Goal</Text>
        </View>
        <ScrollView style={styles.scroll} contentContainerStyle={styles.body}>
          <Text style={styles.notice}>
            {read === undefined
              ? subscription.status === "error"
                ? "The goal could not be read."
                : "Loading…"
              : "This agent has no goal. Send /goal <objective> to set one."}
          </Text>
        </ScrollView>
      </View>
    );

  const live = read?.live ?? false;
  const unavailable = busy || !live;
  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <Text style={styles.heading}>Goal</Text>
          <Text style={styles.round}>
            Round {goal.roundsStarted}/{goal.maxGoalRounds}
          </Text>
        </View>
        <Text style={{ ...styles.phase, color: phaseColor(goal, theme) }}>{goalPhaseLabel(goal)}</Text>
        {!live ? <Text style={styles.notice}>The agent is not running. Send it a message to change the goal.</Text> : null}
        {error ? <Line text={error} tone="error" theme={theme} /> : null}
        <View style={styles.actions}>
          {editing !== null ? (
            <>
              <Button
                label="Save"
                tone="accent"
                theme={theme}
                disabled={unavailable || editing.trim() === ""}
                onPress={() => change({ agentId, action: "edit", objective: editing.trim() })}
              />
              <Button
                label="Cancel"
                theme={theme}
                disabled={busy}
                onPress={() => {
                  setEditing(null);
                  setConfirmClear(false);
                  setError(null);
                }}
              />
            </>
          ) : (
            <>
              {goal.phase === "active" && goal.activation === "armed" ? (
                <Button label="Pause" theme={theme} disabled={unavailable} onPress={() => change({ agentId, action: "pause" })} />
              ) : null}
              {goalResumable(goal) ? (
                <Button label="Resume" tone="accent" theme={theme} disabled={unavailable} onPress={() => change({ agentId, action: "resume" })} />
              ) : null}
              {goal.phase !== "complete" ? (
                <>
                  <Button
                    label="Mark complete"
                    theme={theme}
                    disabled={unavailable}
                    onPress={() => change({ agentId, action: "complete" })}
                  />
                  <Button
                    label="Edit"
                    theme={theme}
                    disabled={unavailable}
                    onPress={() => {
                      setError(null);
                      setConfirmClear(false);
                      setEditing(goal.objective);
                    }}
                  />
                </>
              ) : null}
              <Button
                label={confirmClear ? "Clear the goal?" : "Clear"}
                tone="danger"
                theme={theme}
                disabled={unavailable}
                onPress={() => (confirmClear ? change({ agentId, action: "clear" }) : setConfirmClear(true))}
              />
            </>
          )}
        </View>
      </View>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {goal.blockedReason ? (
          <View style={styles.blocked}>
            <Text accessibilityRole="alert" selectable style={styles.blockedMessage}>
              {goal.blockedReason.message}
            </Text>
            <Text selectable style={styles.blockedCode}>
              {goal.blockedReason.code}
            </Text>
          </View>
        ) : null}
        <View style={{ gap: 6 }}>
          <Text style={styles.sectionLabel}>Objective</Text>
          {editing === null ? (
            <View style={styles.card}>
              <Text selectable style={styles.objective}>
                {goal.objective}
              </Text>
            </View>
          ) : (
            <TextInput
              value={editing}
              onChangeText={setEditing}
              multiline
              editable={!busy}
              accessibilityLabel="Goal objective"
              style={styles.input}
            />
          )}
        </View>
      </ScrollView>
    </View>
  );
}
