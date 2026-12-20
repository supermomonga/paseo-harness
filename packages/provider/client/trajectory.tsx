import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginAgentPanelProps, useAgent, useRpc } from "@getpaseo/plugin/client";
import { copyText, ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import {
  trajectoryDetailRpc,
  trajectoryListRpc,
  type TrajectoryDetailView,
  type TrajectoryList,
  type TrajectoryRowView,
} from "../shared/agent-ui";
import { formatTokensPerSecond } from "../shared/format";
import { Badge, Button, formatDuration, formatTokens } from "./controls";
import { useAgentPanelTitle } from "./panel-title";
import { fontSizes, leading } from "./typography";
import { describeError } from "./value";

const REFRESH_MS = 3000;
const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" });

function kindColor(kind: TrajectoryRowView["kind"], theme: PluginTheme): string {
  switch (kind) {
    case "message":
      return theme.colors.accent;
    case "tool":
      return theme.colors.statusSuccess;
    case "user":
      return theme.colors.foreground;
    case "compacted":
      return theme.colors.statusWarning;
    default:
      return theme.colors.foregroundMuted;
  }
}

const KIND_LABEL: Record<TrajectoryRowView["kind"], string> = {
  system: "system",
  user: "user",
  context: "context",
  message: "model",
  tool: "tool",
  compacted: "compact",
};

interface TurnGroup {
  turn: number | undefined;
  rows: TrajectoryRowView[];
  start: number;
  span: number;
}

/** Rows grouped by turn, with each turn's time span for the waterfall bars. */
function groupByTurn(rows: readonly TrajectoryRowView[]): TurnGroup[] {
  const groups: TurnGroup[] = [];
  for (const row of rows) {
    let group = groups[groups.length - 1];
    if (group === undefined || group.turn !== row.turn) groups.push((group = { turn: row.turn, rows: [], start: row.start, span: 0 }));
    group.rows.push(row);
  }
  for (const group of groups) {
    group.start = Math.min(...group.rows.map((row) => row.start));
    const end = Math.max(...group.rows.map((row) => row.start + (row.durationMs ?? 0)));
    group.span = Math.max(1, end - group.start);
  }
  return groups;
}

const pct = (value: number) => `${Math.max(0, Math.min(100, value))}%` as const;

function Bar({ row, group, theme }: { row: TrajectoryRowView; group: TurnGroup; theme: PluginTheme }) {
  if (row.durationMs === undefined || row.durationMs === 0) return null;
  const left = ((row.start - group.start) / group.span) * 100;
  const width = Math.max((row.durationMs / group.span) * 100, 0.8);
  return (
    <View style={{ height: 4, borderRadius: 2, backgroundColor: theme.colors.surface2 }}>
      <View
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          borderRadius: 2,
          left: pct(left),
          width: pct(Math.min(width, 100 - left)),
          backgroundColor: kindColor(row.kind, theme),
          opacity: row.ttftMs !== undefined ? 0.9 : 0.7,
        }}
      />
    </View>
  );
}

function Detail({ agentId, seq, theme }: { agentId: string; seq: number; theme: PluginTheme }) {
  const read = useRpc(trajectoryDetailRpc);
  const [detail, setDetail] = useState<TrajectoryDetailView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [raw, setRaw] = useState(false);
  useEffect(() => {
    let stopped = false;
    read({ agentId, seq }).then(
      (value) => !stopped && setDetail(value),
      (cause: unknown) => !stopped && setError(describeError(cause, "The details could not be read.")),
    );
    return () => {
      stopped = true;
    };
  }, [agentId, seq, read]);
  const font = useMemo(() => fontSizes(theme), [theme]);
  const muted = { color: theme.colors.foregroundMuted, fontSize: font.sm } as const;
  if (error) return <Text style={{ color: theme.colors.statusDanger, fontSize: font.sm }}>{error}</Text>;
  if (!detail) return <Text style={muted}>Loading…</Text>;
  const text = (value: string) => (
    <Text selectable style={{ color: theme.colors.foreground, fontFamily: MONO, fontSize: font.code, lineHeight: leading(font.code) }}>
      {value}
    </Text>
  );
  return (
    <View style={{ gap: 8, paddingTop: 4 }}>
      {(raw ? [{ label: "Raw events", text: detail.raw }] : detail.sections).map((section, index) => (
        <View key={index} style={{ gap: 2 }}>
          <Text style={{ ...muted, fontWeight: "600" }}>{section.label}</Text>
          <View style={{ backgroundColor: theme.colors.surface0, borderRadius: 4, padding: 6 }}>{text(section.text)}</View>
        </View>
      ))}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button label={raw ? "Readable" : "Raw events"} theme={theme} onPress={() => setRaw(!raw)} />
        <Button label="Copy" theme={theme} onPress={() => void copyText(raw ? detail.raw : detail.sections.map((s) => `${s.label}\n${s.text}`).join("\n\n"))} />
      </View>
    </View>
  );
}

function Row({
  row,
  group,
  open,
  onToggle,
  agentId,
  theme,
}: {
  row: TrajectoryRowView;
  group: TurnGroup;
  open: boolean;
  onToggle: () => void;
  agentId: string;
  theme: PluginTheme;
}) {
  const meta = [
    row.durationMs !== undefined ? formatDuration(row.durationMs) : undefined,
    row.ttftMs !== undefined ? `TTFT ${formatDuration(row.ttftMs)}` : undefined,
    row.usage ? `${formatTokens(row.usage.input)} in · ${formatTokens(row.usage.output)} out${row.usage.cached ? ` · ${formatTokens(row.usage.cached)} cached` : ""}` : undefined,
  ].filter(Boolean);
  const font = fontSizes(theme);
  return (
    <View style={{ borderRadius: 6, borderWidth: 1, borderColor: open ? theme.colors.accent : theme.colors.border, backgroundColor: theme.colors.surface1 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${KIND_LABEL[row.kind]} ${row.label}`} accessibilityState={{ expanded: open }} onPress={onToggle} style={{ padding: 8, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Badge label={KIND_LABEL[row.kind]} color={kindColor(row.kind, theme)} theme={theme} />
          <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font.base }}>
            {row.label}
          </Text>
          {row.status === "failed" || row.status === "interrupted" || row.status === "running" ? (
            <Text style={{ color: row.status === "running" ? theme.colors.accent : theme.colors.statusDanger, fontSize: font.sm }}>{row.status}</Text>
          ) : null}
        </View>
        {row.preview ? (
          <Text numberOfLines={open ? undefined : 2} style={{ color: theme.colors.foregroundMuted, fontSize: font.sm, lineHeight: leading(font.sm) }}>
            {row.preview}
          </Text>
        ) : null}
        {meta.length > 0 ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font.sm, fontVariant: ["tabular-nums"] }}>{meta.join(" · ")}</Text> : null}
        <Bar row={row} group={group} theme={theme} />
      </Pressable>
      {open ? (
        <View style={{ paddingHorizontal: 8, paddingBottom: 8 }}>
          <Detail agentId={agentId} seq={row.seq} theme={theme} />
        </View>
      ) : null}
    </View>
  );
}

/** dsh's trajectory view for a paseo-harness agent: every prompt, model request, and tool call, timed. */
export function TrajectoryPanel({ params, theme, layout, tab, workspaceId }: PluginAgentPanelProps) {
  const agentId = params.agentId;
  useAgentPanelTitle(tab, "Trajectory", agentId, workspaceId);
  const status = useAgent(agentId, (agent) => agent.status);
  const list = useRpc(trajectoryListRpc);
  const [data, setData] = useState<TrajectoryList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [hideContext, setHideContext] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setData(await list({ agentId }));
      setError(null);
    } catch (cause) {
      setError(describeError(cause, "The trajectory could not be read."));
    }
  }, [agentId, list]);

  useEffect(() => {
    void refresh();
  }, [refresh, status]);
  useEffect(() => {
    if (status !== "running") return;
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [status, refresh]);

  const groups = useMemo(() => {
    const rows = (data?.rows ?? []).filter((row) => !hideContext || (row.kind !== "system" && row.kind !== "context"));
    return groupByTurn(rows);
  }, [data, hideContext]);
  const font = useMemo(() => fontSizes(theme), [theme]);

  const styles = useMemo(
    () => ({
      root: { flex: 1, backgroundColor: theme.colors.surface0 },
      body: { padding: layout.compact ? 12 : 16, gap: 10 },
      heading: { color: theme.colors.foreground, fontSize: font.lg, fontWeight: "600" as const },
      muted: { color: theme.colors.foregroundMuted, fontSize: font.sm, lineHeight: leading(font.sm) },
    }),
    [theme, layout.compact, font],
  );

  const summary = data?.summary;
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.body}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ ...styles.heading, flex: 1 }}>Trajectory</Text>
        <Button label={hideContext ? "Show context" : "Hide context"} theme={theme} onPress={() => setHideContext(!hideContext)} />
        <Button label="Refresh" theme={theme} onPress={() => void refresh()} />
      </View>
      {summary ? (
        <Text style={{ ...styles.muted, fontVariant: ["tabular-nums"] }}>
          {[
            `${summary.turns} turns`,
            `${summary.steps} steps`,
            `${formatTokens(summary.inputTokens)} in`,
            `${formatTokens(summary.outputTokens)} out`,
            summary.inputTokens > 0 ? `cache ${Math.round((summary.cachedTokens / summary.inputTokens) * 100)}%` : undefined,
            `model ${formatDuration(summary.modelMs)}`,
            `tools ${formatDuration(summary.toolMs)}`,
            summary.tokensPerSecond !== undefined ? `${formatTokensPerSecond(summary.tokensPerSecond)} Tokens/s` : undefined,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      ) : null}
      {error ? <Text style={{ color: theme.colors.statusDanger, fontSize: font.base }}>{error}</Text> : null}
      {!data && !error ? <Text style={styles.muted}>Loading…</Text> : null}
      {data && data.rows.length === 0 ? <Text style={styles.muted}>Nothing has happened in this session yet.</Text> : null}
      {groups.map((group, index) => (
        <View key={`${group.turn ?? "pre"}:${index}`} style={{ gap: 6 }}>
          <Text style={{ ...styles.muted, fontWeight: "600" }}>
            {group.turn !== undefined ? `Turn ${group.turn}` : "Session"} · {formatDuration(group.span)}
          </Text>
          {group.rows.map((row) => (
            <Row key={row.seq} row={row} group={group} open={open === row.seq} onToggle={() => setOpen(open === row.seq ? null : row.seq)} agentId={agentId} theme={theme} />
          ))}
        </View>
      ))}
    </ScrollView>
  );
}
