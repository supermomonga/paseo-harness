import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsRow, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { View } from "react-native";
import { GLOBAL_SCOPE } from "../../shared/profile-rules";
import type { OperationQuestion, ProfileOperation, Updates } from "../../shared/profiles";
import { Button } from "../controls";
import { Line, Segmented } from "../models/kit";
import { AddDialog } from "./AddDialog";
import { GlobalSettings } from "./GlobalSettings";
import { PluginsSection, VersionWarning } from "./PluginsSection";
import { DialogActions, NewProfile, ProfileSettings } from "./ProfileSettings";
import { ProjectDefaults } from "./ProjectDefaults";
import { SkillsSection } from "./SkillsSection";
import { useOperation, type OperationControl } from "./use-operation";
import { useProfiles } from "./use-profiles";
import { answered, scopeName, withoutUpdates } from "./view";

const INFO =
  "A Harness profile is a set of dsh plugins, Skills, instructions, and environment variables an agent runs with. You choose one in the composer when you create an agent, and the agent keeps it. Every profile starts from Global.";

/** Global and the Harness profiles: what each adds to dsh, and which one a project's agents get (ADR 65). */
export function ProfilesTab({ theme, layout, host }: PluginSurfaceProps) {
  const { list, error } = useProfiles();
  const toast = useToast();
  const [selected, setSelected] = useState<string>(GLOBAL_SCOPE);
  const [creating, setCreating] = useState(false);
  const [adding, setAdding] = useState(false);
  const [revision, setRevision] = useState(0);
  const [updates, setUpdates] = useState<{ scope: string; found: Updates } | undefined>(undefined);
  const control = useOperation(
    useCallback(
      (ended: ProfileOperation) => {
        const { input, state, message } = ended;
        if (input.kind === "check" && ended.updates) setUpdates({ scope: input.scope, found: ended.updates });
        if (input.kind === "inspect" || input.kind === "check") return;
        // A change that failed or stopped may still have done part of its work.
        setRevision((current) => current + 1);
        if (state !== "done") return;
        setUpdates((current) => current && { ...current, found: withoutUpdates(current.found, input) });
        toast.show(message ?? "Done.", { variant: "success" });
      },
      [toast],
    ),
  );
  const closeAdd = useCallback(() => setAdding(false), []);

  if (list === undefined)
    return (
      <SettingsSection title="Harness profiles">
        <SettingsCard>
          <SettingsRow label={error ? "The Harness profiles could not be read" : "Reading the Harness profiles…"} error={error ?? null} />
        </SettingsCard>
      </SettingsSection>
    );

  // Another window may delete the selected profile.
  const scope = list.profiles.some((profile) => profile.id === selected) ? selected : GLOBAL_SCOPE;
  const name = scopeName(list, scope);
  const found = updates?.scope === scope ? updates.found : undefined;
  return (
    <View style={{ gap: layout.compact ? 20 : 28, paddingBottom: 40 }}>
      <SettingsSection title="Harness profiles" info={INFO} trailing={<Button label="New profile" theme={theme} onPress={() => setCreating(true)} />}>
        <Segmented
          label="Harness profile to edit"
          options={[{ value: GLOBAL_SCOPE, label: "Global" }, ...list.profiles.map(({ id, name: label }) => ({ value: id, label }))]}
          value={scope}
          onChange={setSelected}
          theme={theme}
        />
        <Line text={scope === GLOBAL_SCOPE ? "What you set here reaches every Harness profile." : `What you set here is for agents with the ${name} profile only, on top of Global.`} theme={theme} />
      </SettingsSection>
      <OperationStatus control={control} updates={found} theme={theme} />
      {scope === GLOBAL_SCOPE ? <GlobalSettings theme={theme} /> : <ProfileSettings key={scope} id={scope} onSelect={setSelected} theme={theme} />}
      <PluginsSection key={`plugins:${scope}`} scope={scope} name={name} control={control} updates={found} revision={revision} onAdd={() => setAdding(true)} theme={theme} />
      <SkillsSection key={`skills:${scope}`} scope={scope} control={control} updates={found} revision={revision} onAdd={() => setAdding(true)} theme={theme} />
      <ProjectDefaults hostId={host.id} list={list} />

      {creating ? (
        <Modal title="New Harness profile" open onOpenChange={setCreating}>
          <Modal.Content>
            <NewProfile
              onCreated={(id) => {
                setCreating(false);
                setSelected(id);
              }}
              onCancel={() => setCreating(false)}
              theme={theme}
            />
          </Modal.Content>
        </Modal>
      ) : null}
      {adding ? (
        <Modal
          title={`Add to ${name}`}
          open
          onOpenChange={(open) => {
            if (open) return;
            if (control.operation?.input.kind === "inspect") {
              control.cancel();
              control.dismiss();
            }
            setAdding(false);
          }}
        >
          <Modal.Content>
            <AddDialog scope={scope} name={name} control={control} onClose={closeAdd} theme={theme} />
          </Modal.Content>
        </Modal>
      ) : null}
      {control.operation?.state === "question" && control.operation.question ? <QuestionDialog control={control} question={control.operation.question} theme={theme} /> : null}
    </View>
  );
}

/** What the running change does now, or why the last one failed. The Add dialog shows its own search. */
function OperationStatus({ control, updates, theme }: { control: OperationControl; updates: Updates | undefined; theme: PluginTheme }) {
  const { operation, running, cancel, dismiss } = control;
  const nothing = operation?.input.kind === "check" && operation.state === "done" && updates !== undefined && updates.plugins.length === 0 && updates.skills.length === 0;
  const problems = operation?.input.kind === "check" && operation.state === "done" ? (updates?.problems ?? []) : [];
  if (operation === null || operation.input.kind === "inspect" || operation.state === "question") return null;
  if (!running && operation.state !== "failed" && !nothing && problems.length === 0) return null;
  return (
    <SettingsCard>
      <SettingsRow
        label={running ? `${operation.step}…` : operation.state === "failed" ? "The change did not finish" : nothing ? "Everything is up to date" : "Some updates could not be looked up"}
        {...(running ? { hint: "You can leave this screen; it goes on." } : {})}
        error={operation.state === "failed" ? (operation.message ?? "The change failed.") : problems.length > 0 ? problems.join("\n") : null}
      >
        <Button label={running ? "Cancel" : "Dismiss"} theme={theme} onPress={running ? cancel : dismiss} />
      </SettingsRow>
    </SettingsCard>
  );
}

const QUESTIONS: Record<OperationQuestion["kind"], { title: string; action: string }> = {
  builds: { title: "Run the install scripts?", action: "Run them and add it" },
  versions: { title: "Run it on this dsh version?", action: "Run it anyway" },
  move: { title: "Move it to Global?", action: "Move to Global" },
};

/** Asks what a stopped change needs to know, and starts it again with the answer. */
function QuestionDialog({ control, question, theme }: { control: OperationControl; question: OperationQuestion; theme: PluginTheme }) {
  const { operation, start, dismiss } = control;
  const { title, action } = QUESTIONS[question.kind];
  return (
    <Modal title={title} open onOpenChange={(open) => !open && dismiss()}>
      <Modal.Content>
        <View style={{ gap: 14 }}>
          {question.kind === "versions" ? (
            <VersionWarning versions={question.versions} theme={theme} />
          ) : question.kind === "builds" ? (
            <>
              <Line text={`Installing ${question.plugin} runs scripts of these packages:`} theme={theme} />
              {question.packages.map((name) => (
                <Line key={name} text={`• ${name}`} theme={theme} />
              ))}
              <Line text="The scripts run on this computer with your account's rights, before the plugin is used. Allow them only if you trust these packages. Without them nothing is added." tone="notice" theme={theme} />
            </>
          ) : (
            <Line text={`${question.plugin} is in ${question.profiles.join(", ")}. In Global it reaches every profile, so it is taken out of ${question.profiles.length === 1 ? "that profile" : "those profiles"}, with the settings it has there.`} theme={theme} />
          )}
          <DialogActions error={null} action={action} busy={false} onCancel={dismiss} onAction={() => operation && void start(answered(operation.input, question))} theme={theme} />
        </View>
      </Modal.Content>
    </Modal>
  );
}
