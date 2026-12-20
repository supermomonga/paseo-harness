import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  MEMORY_TYPES,
  MEMORY_INDEX_MAX_BYTES,
  MEMORY_INDEX_MAX_LINES,
  type MemoryType,
} from "../shared/memory-rules";
import {
  memoryDeleteRpc,
  memoryReadRpc,
  memorySaveRpc,
  memorySettingsRpc,
  memoryViewRpc,
  type MemoryTopicView,
  type MemoryView,
} from "../shared/memory";
import { Badge, Button, Toggle } from "./controls";
import { Field, Line, Segmented, TextBox } from "./models/kit";
import { useAgentPanelTitle } from "./panel-title";
import { fontSizes, leading } from "./typography";
import { describeError } from "./value";

interface Draft {
  mode: "new" | "edit";
  name: string;
  title: string;
  description: string;
  type: MemoryType;
  body: string;
  version: string | null;
}

const TYPE_COLORS: Record<MemoryType, (theme: PluginAgentPanelProps["theme"]) => string> = {
  user: (theme) => theme.colors.accent,
  feedback: (theme) => theme.colors.statusWarning,
  project: (theme) => theme.colors.statusSuccess,
  reference: (theme) => theme.colors.foregroundMuted,
};

function emptyDraft(): Draft {
  return { mode: "new", name: "", title: "", description: "", type: "project", body: "", version: null };
}

function draftFromTopic(topic: MemoryTopicView): Draft {
  return {
    mode: "edit",
    name: topic.name,
    title: topic.title ?? "",
    description: topic.description,
    type: topic.type,
    body: topic.body,
    version: topic.version,
  };
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

/** The Memory panel: inspect and edit this project's auto memory, and toggle the feature. */
export function MemoryPanel({ params, theme, layout, tab, workspaceId }: PluginAgentPanelProps) {
  const agentId = params.agentId;
  useAgentPanelTitle(tab, "Memory", agentId, workspaceId);
  const readView = useRpc(memoryViewRpc);
  const readTopic = useRpc(memoryReadRpc);
  const saveTopic = useRpc(memorySaveRpc);
  const deleteTopic = useRpc(memoryDeleteRpc);
  const saveSettings = useRpc(memorySettingsRpc);
  const [view, setView] = useState<MemoryView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const font = useMemo(() => fontSizes(theme), [theme]);

  const refresh = useCallback(async () => {
    try {
      setView(await readView({ agentId }));
      setError(null);
    } catch (cause) {
      setError(describeError(cause, "Auto memory could not be read for this agent."));
    }
  }, [agentId, readView]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const styles = useMemo(
    () => ({
      root: { flex: 1, backgroundColor: theme.colors.surface0 },
      body: { padding: layout.compact ? 12 : 16, gap: 12 },
      heading: { color: theme.colors.foreground, fontSize: font.lg, fontWeight: "600" as const },
      subheading: { color: theme.colors.foreground, fontSize: font.base, fontWeight: "600" as const },
      muted: { color: theme.colors.foregroundMuted, fontSize: font.sm, lineHeight: leading(font.sm) },
      card: {
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
        padding: 10,
        gap: 8,
      },
      row: {
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
        padding: 10,
        gap: 4,
      },
      code: {
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface0,
        borderRadius: 6,
        padding: 8,
        fontSize: font.code,
        lineHeight: leading(font.code),
      },
      mono: { color: theme.colors.foreground, fontSize: font.code, lineHeight: leading(font.code) },
    }),
    [theme, layout.compact, font],
  );

  const updateSettings = async (changes: { autoMemoryEnabled?: boolean; autoExtractEnabled?: boolean }) => {
    if (view === null) return;
    setBusy(true);
    setNotice(null);
    try {
      setView(
        await saveSettings({
          agentId,
          ...changes,
          expectedRevision: view.settings.revision,
        }),
      );
      setError(null);
    } catch (cause) {
      setError(describeError(cause, "The memory settings could not be saved."));
    } finally {
      setBusy(false);
    }
  };

  const openTopic = async (name: string) => {
    setBusy(true);
    setNotice(null);
    setEditorError(null);
    setConfirmDelete(false);
    try {
      const { topic } = await readTopic({ agentId, name });
      setDraft(draftFromTopic(topic));
    } catch (cause) {
      setEditorError(describeError(cause, "The memory could not be read."));
    } finally {
      setBusy(false);
    }
  };

  const saveDraft = async () => {
    if (draft === null) return;
    setBusy(true);
    setEditorError(null);
    setNotice(null);
    try {
      const title = draft.title.trim();
      const next = await saveTopic({
        agentId,
        name: draft.name.trim(),
        ...(title !== "" ? { title } : {}),
        description: draft.description.trim(),
        type: draft.type,
        body: draft.body,
        expectedVersion: draft.mode === "edit" ? draft.version : null,
      });
      setView(next);
      const saved = next.topics.find((topic) => topic.name === draft.name.trim());
      if (saved !== undefined) {
        setDraft({
          mode: "edit",
          name: saved.name,
          title: saved.title ?? "",
          description: saved.description,
          type: saved.type,
          body: draft.body,
          version: saved.version,
        });
      }
      setNotice(`Saved "${draft.name.trim()}".`);
      setError(null);
    } catch (cause) {
      setEditorError(describeError(cause, "The memory could not be saved."));
    } finally {
      setBusy(false);
    }
  };

  const removeDraft = async () => {
    if (draft === null || draft.mode !== "edit" || draft.version === null) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    setEditorError(null);
    try {
      setView(await deleteTopic({ agentId, name: draft.name, expectedVersion: draft.version }));
      setDraft(null);
      setConfirmDelete(false);
      setNotice(`Deleted "${draft.name}".`);
      setError(null);
    } catch (cause) {
      setEditorError(describeError(cause, "The memory could not be deleted."));
      setConfirmDelete(false);
    } finally {
      setBusy(false);
    }
  };

  const copyPath = async () => {
    if (view === null) return;
    try {
      await copyText(view.memoryPath);
      setNotice("Memory path copied.");
      setError(null);
    } catch (cause) {
      setError(describeError(cause, "The path could not be copied."));
    }
  };

  if (view === null) {
    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.body}>
        <Text style={styles.heading}>Auto memory</Text>
        {error !== null ? (
          <>
            <Text style={{ color: theme.colors.statusDanger, fontSize: font.base }}>{error}</Text>
            <View style={{ flexDirection: "row" }}>
              <Button label="Retry" theme={theme} onPress={() => void refresh()} />
            </View>
          </>
        ) : (
          <Text style={styles.muted}>Loading…</Text>
        )}
      </ScrollView>
    );
  }

  const settings = view.settings;
  const last = view.state.lastExtraction;
  const themeForType = TYPE_COLORS;

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.body}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ ...styles.heading, flex: 1 }}>Auto memory</Text>
        <Button label="Refresh" theme={theme} disabled={busy} onPress={() => void refresh()} />
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text selectable style={{ ...styles.muted, flex: 1 }} numberOfLines={2}>
          {view.memoryPath}
        </Text>
        <Button label="Copy path" theme={theme} onPress={() => void copyPath()} />
      </View>
      <Text style={styles.muted}>
        Stored as plain Markdown files on this computer in the Harness Home. Memory contents are sent to the model when the
        agent uses them and appear in session logs.
      </Text>
      {error !== null ? <Text style={{ color: theme.colors.statusDanger, fontSize: font.base }}>{error}</Text> : null}
      {notice !== null ? <Text style={{ color: theme.colors.statusSuccess, fontSize: font.sm }}>{notice}</Text> : null}
      {settings.warning !== undefined ? <Line text={settings.warning} tone="notice" theme={theme} /> : null}

      <View style={styles.card}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.subheading}>Auto memory</Text>
            <Text style={styles.muted}>
              Let agents read this repository's auto memory and save durable notes. Applies to all paseo-harness agents and
              projects.
            </Text>
          </View>
          <Toggle
            label="Auto memory"
            value={settings.values.autoMemoryEnabled}
            disabled={busy}
            theme={theme}
            onValueChange={(value) => void updateSettings({ autoMemoryEnabled: value })}
          />
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.subheading}>Auto-save memories</Text>
            <Text style={styles.muted}>
              After a completed turn, ask the model to extract durable memories. Off by default; it makes an extra model request
              and uses the session's route and quota. Skipped in Ask and Read Only modes. Applies to all paseo-harness agents
              and projects.
            </Text>
          </View>
          <Toggle
            label="Auto-save memories"
            value={settings.values.autoExtractEnabled}
            disabled={busy}
            theme={theme}
            onValueChange={(value) => void updateSettings({ autoExtractEnabled: value })}
          />
        </View>
      </View>

      <View style={{ gap: 4 }}>
        <Text style={styles.muted}>
          Index: {view.index.lines} / {MEMORY_INDEX_MAX_LINES} lines · {view.index.bytes.toLocaleString()} /{" "}
          {MEMORY_INDEX_MAX_BYTES.toLocaleString()} bytes
        </Text>
        {view.index.truncated ? (
          <Line text="MEMORY.md is over its read limit; only part of it is loaded." tone="notice" theme={theme} />
        ) : null}
        <Text selectable style={styles.code}>
          {view.index.text.trim() === "" ? "(No memories saved yet.)" : view.index.text}
        </Text>
      </View>

      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ ...styles.subheading, flex: 1 }}>Memories ({view.topics.length})</Text>
          <Button
            label="New memory"
            theme={theme}
            disabled={busy}
            onPress={() => {
              setDraft(emptyDraft());
              setEditorError(null);
              setNotice(null);
              setConfirmDelete(false);
            }}
          />
        </View>
        {view.topics.length === 0 ? <Text style={styles.muted}>No memories saved yet.</Text> : null}
        {view.topics.map((topic) => (
          <Pressable
            key={topic.name}
            accessibilityRole="button"
            accessibilityLabel={`Edit memory ${topic.title ?? topic.name}`}
            onPress={() => void openTopic(topic.name)}
            style={({ pressed }) => ({
              ...styles.row,
              opacity: pressed ? 0.75 : 1,
              ...(draft?.name === topic.name ? { borderColor: theme.colors.accent } : {}),
            })}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ ...styles.subheading, flex: 1 }}>{topic.title ?? topic.name}</Text>
              <Badge label={topic.type} color={themeForType[topic.type](theme)} theme={theme} />
            </View>
            <Text style={styles.muted}>{topic.description}</Text>
            <Text style={styles.muted}>
              {topic.name} · {formatWhen(topic.modified)}
            </Text>
          </Pressable>
        ))}
      </View>

      {draft !== null ? (
        <View style={styles.card}>
          <Text style={styles.subheading}>{draft.mode === "new" ? "New memory" : `Edit ${draft.name}`}</Text>
          <Field label="Name" hint="Lowercase letters, digits, and hyphens. This is the file name." theme={theme}>
            <TextBox
              label="Memory name"
              value={draft.name}
              disabled={draft.mode === "edit"}
              placeholder="feedback-testing"
              theme={theme}
              onChangeText={(name) => setDraft({ ...draft, name })}
            />
          </Field>
          <Field label="Title" hint="Short human title shown in the list and index." theme={theme}>
            <TextBox
              label="Memory title"
              value={draft.title}
              theme={theme}
              onChangeText={(title) => setDraft({ ...draft, title })}
            />
          </Field>
          <Field label="Description" hint="One line used as the recall hook in the index." theme={theme}>
            <TextBox
              label="Memory description"
              value={draft.description}
              theme={theme}
              onChangeText={(description) => setDraft({ ...draft, description })}
            />
          </Field>
          <Field label="Type" theme={theme}>
            <Segmented
              label="Memory type"
              value={draft.type}
              options={MEMORY_TYPES.map((type) => ({ value: type, label: type }))}
              theme={theme}
              onChange={(type) => setDraft({ ...draft, type })}
            />
          </Field>
          <Field label="Content" hint="Markdown body. Feedback and project memories usually include **Why:** and **How to apply:** lines." theme={theme}>
            <TextBox
              label="Memory content"
              value={draft.body}
              multiline
              theme={theme}
              onChangeText={(body) => setDraft({ ...draft, body })}
            />
          </Field>
          {editorError !== null ? <Line text={editorError} tone="error" theme={theme} /> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button label="Save" tone="accent" theme={theme} disabled={busy} onPress={() => void saveDraft()} />
            <Button
              label="Cancel"
              theme={theme}
              disabled={busy}
              onPress={() => {
                setDraft(null);
                setEditorError(null);
                setConfirmDelete(false);
              }}
            />
            {draft.mode === "edit" ? (
              <Button
                label={confirmDelete ? "Confirm delete" : "Delete"}
                tone="danger"
                theme={theme}
                disabled={busy}
                onPress={() => void removeDraft()}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      <View style={{ gap: 4 }}>
        <Text style={styles.subheading}>Background extraction</Text>
        {last === null ? (
          <Text style={styles.muted}>No extraction has run yet.</Text>
        ) : (
          <>
            <Text selectable style={styles.muted}>
              {last.outcome} · {formatWhen(last.at)}
              {last.message !== undefined ? ` · ${last.message}` : ""}
              {last.saved !== undefined && last.saved.length > 0 ? ` · saved: ${last.saved.join(", ")}` : ""}
            </Text>
            <Text selectable style={styles.muted}>
              {last.attempts !== undefined ? `attempts: ${last.attempts}` : "attempts: —"}
              {last.finish !== undefined ? ` · finish: ${last.finish}` : ""}
              {last.usage !== undefined
                ? ` · ${last.usage.inputTokens} in / ${last.usage.outputTokens} out tokens`
                : ""}
              {last.usage?.reasoningTokens !== undefined
                ? ` · ${last.usage.reasoningTokens} reasoning tokens`
                : ""}
              {last.droppedTurns !== undefined
                ? ` · discarded turns ${last.droppedTurns.from}–${last.droppedTurns.to}`
                : ""}
            </Text>
          </>
        )}
      </View>
    </ScrollView>
  );
}
