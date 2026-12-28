import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginAgentPanelProps, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { agentStatesSubscription, jobKillRpc, jobOutputRpc, type JobSummaryView } from "../shared/agent-ui";
import { Badge, Button, formatDuration } from "./controls";
import { useAgentPanelTitle } from "./panel-title";
import { fontSizes, leading } from "./typography";
import { describeError } from "./value";

const OUTPUT_CHARS = 200_000;
const POLL_MS = 1000;
const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" });

export const jobRunning = (job: JobSummaryView) => job.status === "running" || job.status === "stopping";

function statusColor(job: JobSummaryView, theme: PluginTheme): string {
  switch (job.status) {
    case "running":
    case "stopping":
      return theme.colors.accent;
    case "completed":
      return theme.colors.statusSuccess;
    case "killed":
      return theme.colors.statusWarning;
    case "failed":
      return theme.colors.statusDanger;
  }
}

/** The output of one job, read from its start and followed while it runs. */
function JobOutput({ agentId, job, theme }: { agentId: string; job: JobSummaryView; theme: PluginTheme }) {
  const read = useRpc(jobOutputRpc);
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const cursor = useRef<number | undefined>(undefined);
  const running = jobRunning(job);

  useEffect(() => {
    cursor.current = undefined;
    setText("");
    setNote(null);
  }, [job.id]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await read({ agentId, jobId: job.id, ...(cursor.current !== undefined ? { from: cursor.current } : {}) });
        if (stopped) return;
        cursor.current = result.next;
        const added = result.chunks.map((chunk) => `${chunk.gapBefore ? "\n… (output dropped)\n" : ""}${chunk.text}`).join("");
        if (added) setText((previous) => (previous + added).slice(-OUTPUT_CHARS));
        setNote(result.lossy ? "Older output was dropped." : null);
        if (jobRunning(result.job)) timer = setTimeout(() => void poll(), POLL_MS);
      } catch (cause) {
        if (!stopped) setNote(describeError(cause, "The output could not be read."));
      }
    };
    void poll();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [agentId, job.id, running, read]);
  const font = useMemo(() => fontSizes(theme), [theme]);

  return (
    <View style={{ gap: 6 }}>
      {note ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font.sm }}>{note}</Text> : null}
      <View style={{ backgroundColor: theme.colors.surface1, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 6, padding: 8 }}>
        <Text selectable style={{ color: theme.colors.foreground, fontFamily: MONO, fontSize: font.code, lineHeight: leading(font.code) }}>
          {text || (running ? "No output yet." : "No output.")}
        </Text>
      </View>
    </View>
  );
}

function JobRow({
  job,
  selected,
  onSelect,
  theme,
  now,
}: {
  job: JobSummaryView;
  selected: boolean;
  onSelect: () => void;
  theme: PluginTheme;
  now: number;
}) {
  const elapsed = (job.finishedAt ?? now) - job.startedAt;
  const font = fontSizes(theme);
  const heading = job.description?.trim() || job.label;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${heading}, ${job.status}`}
      accessibilityState={{ selected }}
      onPress={onSelect}
      style={{
        gap: 4,
        padding: 8,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: selected ? theme.colors.accent : theme.colors.border,
        backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Badge label={job.status} color={statusColor(job, theme)} theme={theme} />
        <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font.sm, fontVariant: ["tabular-nums"] }}>
          {job.kind} · {formatDuration(Math.max(0, elapsed))}
        </Text>
      </View>
      <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontFamily: MONO, fontSize: font.code, lineHeight: leading(font.code) }}>
        {heading}
      </Text>
      {job.progress || job.detail ? (
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font.sm }}>
          {job.progress ?? job.detail}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** The background jobs of a paseo-harness agent, with their output and a stop button. */
export function JobsPanel({ params, theme, layout, tab, workspaceId }: PluginAgentPanelProps) {
  const agentId = params.agentId;
  useAgentPanelTitle(tab, "Background jobs", agentId, workspaceId);
  const [jobs, setJobs] = useState<JobSummaryView[] | undefined>();
  const [live, setLive] = useState(false);
  const receive = useCallback(
    ({ agents }: { agents: { agentId: string; jobs: JobSummaryView[]; live: boolean }[] }) => {
      const state = agents.find((candidate) => candidate.agentId === agentId);
      setJobs(state?.jobs ?? []);
      setLive(state?.live ?? false);
    },
    [agentId],
  );
  const subscription = useSubscription(agentStatesSubscription, {}, receive);
  const kill = useRpc(jobKillRpc);
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const ordered = useMemo(() => [...(jobs ?? [])].sort((a, b) => b.startedAt - a.startedAt), [jobs]);
  const job = ordered.find((candidate) => candidate.id === selected) ?? ordered[0];
  const anyRunning = ordered.some(jobRunning);
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anyRunning]);
  useEffect(() => setConfirmStop(false), [job?.id]);
  const font = useMemo(() => fontSizes(theme), [theme]);

  const styles = useMemo(
    () => ({
      root: { flex: 1, backgroundColor: theme.colors.surface0 },
      body: { padding: layout.compact ? 12 : 16, gap: 10 },
      heading: { color: theme.colors.foreground, fontSize: font.lg, fontWeight: "600" as const },
      muted: { color: theme.colors.foregroundMuted, fontSize: font.base, lineHeight: leading(font.base) },
    }),
    [theme, layout.compact, font],
  );

  const stop = async () => {
    if (!job) return;
    if (!confirmStop) return setConfirmStop(true);
    setConfirmStop(false);
    try {
      await kill({ agentId, jobId: job.id });
      setError(null);
    } catch (cause) {
      setError(describeError(cause, "The job could not be stopped."));
    }
  };

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.body}>
      <Text style={styles.heading}>Background jobs</Text>
      {jobs === undefined ? (
        <Text style={styles.muted}>{subscription.status === "error" ? "The jobs could not be read." : "Loading…"}</Text>
      ) : ordered.length === 0 ? (
        <Text style={styles.muted}>{live ? "This agent has no background jobs." : "This agent is not running, so it has no background jobs."}</Text>
      ) : (
        <>
          <View style={{ gap: 6 }}>
            {ordered.map((candidate) => (
              <JobRow key={candidate.id} job={candidate} selected={candidate.id === job?.id} onSelect={() => setSelected(candidate.id)} theme={theme} now={now} />
            ))}
          </View>
          {job ? (
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={{ ...styles.heading, flex: 1, fontSize: font.base }}>Output</Text>
                {jobRunning(job) ? (
                  <Button label={confirmStop ? "Stop this job?" : "Stop"} tone="danger" theme={theme} disabled={job.status === "stopping"} onPress={() => void stop()} />
                ) : null}
              </View>
              {error ? <Text style={{ color: theme.colors.statusDanger, fontSize: font.base }}>{error}</Text> : null}
              {live ? <JobOutput agentId={agentId} job={job} theme={theme} /> : null}
            </View>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}
