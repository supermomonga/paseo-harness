import type { PluginComposerItemProps, PluginNewWorkspaceItemProps } from "@getpaseo/plugin/client";
import { useComposer, useNewWorkspace } from "@getpaseo/plugin/client";
import { Select } from "@getpaseo/plugin/client/ui";
import { useEffect, useSyncExternalStore } from "react";
import { isHarness } from "../../shared/profile-rules";
import { useProfiles } from "./use-profiles";
import { profileChoicePatch, profileControl } from "./view";

/** The project chosen on each host's New workspace screen, which its composer does not tell. */
const projects = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const setProject = (hostId: string, projectId: string | null) => {
  if (projectId === null) projects.delete(hostId);
  else projects.set(hostId, projectId);
  for (const listener of listeners) listener();
};

/** Draws nothing: it passes the New workspace screen's project to the control below. */
export function NewWorkspaceProject({ host }: PluginNewWorkspaceItemProps) {
  const projectId = useNewWorkspace().project?.id ?? null;
  useEffect(() => {
    setProject(host.id, projectId);
    return () => setProject(host.id, null);
  }, [host.id, projectId]);
  return null;
}

/** The composer's Harness profile control (ADR 65), for this plugin's provider only. */
export function HarnessProfileItem({ host }: PluginComposerItemProps) {
  const { agent } = useComposer();
  return isHarness(agent.provider) ? <HarnessProfileSelect hostId={host.id} /> : null;
}

function HarnessProfileSelect({ hostId }: { hostId: string }) {
  const composer = useComposer();
  const { list } = useProfiles();
  const read = () => projects.get(hostId) ?? null;
  const projectId = useSyncExternalStore(subscribe, read, read);
  if (list === undefined) return null;
  const control = profileControl(list, { context: composer.context, options: composer.agent.options }, projectId);
  return (
    <Select
      title="Harness profile"
      icon="Layers"
      value={control.value}
      options={control.options}
      disabled={control.disabled}
      onValueChange={({ value }) => composer.setOptions(profileChoicePatch(value))}
    />
  );
}
