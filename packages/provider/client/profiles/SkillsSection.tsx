import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { skillsRpc, skillUseRpc, type SkillState, type Updates } from "../../shared/profiles";
import { Button, Toggle } from "../controls";
import { Line, TextBox } from "../models/kit";
import { Section } from "../section";
import { describeError } from "../value";
import type { OperationControl } from "./use-operation";
import { searchSkills, skillHint } from "./view";

const INFO =
  "The Skills agents of this profile can use. Installed ones are kept once in the Harness Home and linked where they are on, so an update reaches every profile that uses them. Skills you already have, such as the ones in ~/.agents/skills, are listed too.";
const SEARCH_FROM = 8;

/** Which Skills Global or one Harness profile uses (ADR 66). */
export function SkillsSection({ scope, control, updates, revision, onAdd, theme }: { scope: string; control: OperationControl; updates: Updates | undefined; revision: number; onAdd: () => void; theme: PluginTheme }) {
  const read = useRpc(skillsRpc);
  const use = useRpc(skillUseRpc);
  const toast = useToast();
  const [skills, setSkills] = useState<SkillState[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [switching, setSwitching] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setSkills((await read({})).skills);
    } catch (cause) {
      setLoadError(describeError(cause, "The Skills could not be read."));
    }
  }, [read]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  const { running, start } = control;
  const toggle = async (skill: SkillState, used: boolean) => {
    setSwitching(skill.name);
    try {
      setSkills((await use({ scope, name: skill.name, used })).skills);
    } catch (cause) {
      toast.error(describeError(cause, "The Skill could not be switched."));
    } finally {
      setSwitching(null);
    }
  };
  const outdated = (updates?.skills ?? []).filter((name) => skills?.some((skill) => skill.name === name));
  const shown = searchSkills(skills ?? [], search);

  return (
    <Section
      title="Skills"
      info={INFO}
      actions={
        <>
          {outdated.length > 0 ? <Button label={`Update ${outdated.length}`} tone="accent" theme={theme} disabled={running} onPress={() => void start({ kind: "update-skills", names: outdated })} /> : null}
          <Button label="Add…" theme={theme} disabled={running} onPress={onAdd} />
        </>
      }
    >
      {(skills?.length ?? 0) >= SEARCH_FROM ? <TextBox label="Search the Skills" value={search} placeholder="Search the Skills" onChangeText={setSearch} theme={theme} /> : null}
      <SettingsCard>
        {skills === null ? (
          loadError ? (
            <SettingsAction label="The Skills could not be read" error={loadError} actionLabel="Retry" onPress={() => void load()} />
          ) : (
            <SettingsRow label="Reading the Skills…" />
          )
        ) : shown.length === 0 ? (
          <SettingsRow label={skills.length === 0 ? "No Skills yet" : "No Skill matches"} hint={skills.length === 0 ? "Add them from a Git repository or a folder on this computer." : `${skills.length} Skills are here.`} />
        ) : (
          shown.map((skill) => (
            <SettingsRow key={skill.name} label={skill.name} hint={skillHint(skill, scope)}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
                {outdated.includes(skill.name) ? <Button label="Update" theme={theme} disabled={running} onPress={() => void start({ kind: "update-skills", names: [skill.name] })} /> : null}
                {skill.origin === "store" || skill.origin === "local" ? (
                  <Button
                    label={removing === skill.name ? "Remove everywhere" : "Remove"}
                    tone="danger"
                    theme={theme}
                    disabled={running}
                    onPress={() => {
                      if (removing !== skill.name) return setRemoving(skill.name);
                      setRemoving(null);
                      void start({ kind: "remove-skill", name: skill.name });
                    }}
                  />
                ) : null}
                <Toggle label={skill.name} value={skill.used.includes(scope)} disabled={switching !== null || running} onValueChange={(used) => void toggle(skill, used)} theme={theme} />
              </View>
            </SettingsRow>
          ))
        )}
      </SettingsCard>
      {skills !== null && loadError ? <Line text={loadError} tone="error" theme={theme} /> : null}
    </Section>
  );
}
