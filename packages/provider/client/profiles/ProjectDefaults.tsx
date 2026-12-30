import type { ProjectRef } from "@getpaseo/plugin/client";
import { useProject, useProjects, useRpc } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { projectProfileRpc, type ProfileList } from "../../shared/profiles";
import { Section } from "../section";
import { describeError } from "../value";
import { profileOfProject } from "./view";

const INFO =
  "The Harness profile a project's new agents get when nothing else is chosen: in the composer, from the command line, from a schedule, and from another agent. Agents that exist keep theirs. A project without a choice uses default.";

/** The Harness profile new agents of each project get (ADR 65). */
export function ProjectDefaults({ hostId, list }: { hostId: string; list: ProfileList }) {
  const projects = useProjects({ hosts: [hostId], orderBy: "displayName" });
  return (
    <Section title="Default profile by project" info={INFO}>
      <SettingsCard>
        {list.profiles.length < 2 ? (
          <SettingsRow label="Every project uses default" hint="Create another Harness profile to choose one for a project." />
        ) : projects.length === 0 ? (
          <SettingsRow label="No projects yet" hint="Open a project in Paseo to choose its Harness profile." />
        ) : (
          projects.map((project) => <ProjectRow key={project.key} project={project} list={list} />)
        )}
      </SettingsCard>
    </Section>
  );
}

function ProjectRow({ project, list }: { project: ProjectRef; list: ProfileList }) {
  const details = useProject(project);
  const save = useRpc(projectProfileRpc);
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  if (details === null) return null;
  const choose = async (profileId: string) => {
    setSaving(true);
    try {
      await save({ projectId: project.id, profileId });
    } catch (cause) {
      toast.error(describeError(cause, "The project's profile could not be saved."));
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsSelect
      label={details.displayName}
      hint={details.rootPath}
      value={profileOfProject(list, project.id)}
      options={list.profiles.map(({ id, name }) => ({ value: id, label: name }))}
      disabled={saving}
      onValueChange={(value) => void choose(value)}
    />
  );
}
