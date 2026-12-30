import type { PluginTheme } from "@getpaseo/plugin";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { Check, Field, Line, TextBox } from "../models/kit";
import { fontSizes } from "../typography";
import { DialogActions } from "./ProfileSettings";
import type { OperationControl } from "./use-operation";
import { addInput, isPackage } from "./view";

/** Finds what an address holds, and adds the dsh plugins and Skills the user picks (ADR 66). */
export function AddDialog({ scope, name, control, onClose, theme }: { scope: string; name: string; control: OperationControl; onClose: () => void; theme: PluginTheme }) {
  const [address, setAddress] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const { operation, running, start, cancel, dismiss } = control;
  const inspection = operation?.input.kind === "inspect" ? operation : null;
  const candidates = inspection?.state === "done" ? inspection.candidates : undefined;
  const font = fontSizes(theme);

  // An address of one package leaves nothing to choose, so it goes on by itself.
  const direct = candidates !== undefined && isPackage(candidates);
  useEffect(() => {
    if (!direct || candidates === undefined) return;
    onClose();
    void start(addInput(scope, candidates, new Set()));
  }, [direct, candidates, onClose, scope, start]);

  const close = () => {
    if (inspection !== null) {
      cancel();
      dismiss();
    }
    onClose();
  };
  const find = () => {
    setChosen(new Set());
    void start({ kind: "inspect", scope, address: address.trim() });
  };
  const toggle = (key: string) => setChosen((current) => new Set(current.has(key) ? [...current].filter((other) => other !== key) : [...current, key]));
  const heading = (text: string) => <Text style={{ color: theme.colors.foreground, fontSize: font.base, fontWeight: "600" }}>{text}</Text>;

  if (candidates === undefined || direct)
    return (
      <View style={{ gap: 14 }}>
        <Field
          label="Address"
          hint="An npm package such as name@1.2.0, a repository such as owner/repo or its URL, a tarball's URL, or a folder on this computer. A repository or folder may also hold Skills."
          theme={theme}
        >
          <TextBox label="Address" value={address} placeholder="owner/repo" disabled={running} onChangeText={setAddress} onSubmit={() => address.trim() !== "" && !running && find()} theme={theme} />
        </Field>
        <Line text="A dsh plugin runs inside dsh with your account's rights. Add only plugins you trust." tone="notice" theme={theme} />
        {inspection?.state === "running" ? <Line text={`${inspection.step}…`} theme={theme} /> : null}
        <DialogActions error={inspection?.state === "failed" ? (inspection.message ?? "The address could not be read.") : null} action="Find" busy={running && "Reading…"} disabled={address.trim() === ""} onCancel={close} onAction={find} theme={theme} />
        {running ? <Line text="You can close this dialog; that stops the search." theme={theme} /> : null}
      </View>
    );

  const input = addInput(scope, candidates, chosen);
  const count = input.plugins.length + input.skills.length;
  return (
    <View style={{ gap: 14 }}>
      <Line text={candidates.source} theme={theme} />
      {candidates.plugins.length === 0 && candidates.skills.length === 0 ? <Line text="There is no dsh plugin and no Skill here." tone="notice" theme={theme} /> : null}
      {candidates.plugins.length > 0 ? (
        <View style={{ gap: 4 }}>
          {heading("dsh plugins")}
          {candidates.plugins.map((plugin) => (
            <Check
              key={plugin.name}
              label={plugin.version ? `${plugin.name} ${plugin.version}` : plugin.name}
              description={plugin.description}
              prose
              checked={chosen.has(`plugin:${plugin.name}`)}
              onToggle={() => toggle(`plugin:${plugin.name}`)}
              theme={theme}
            />
          ))}
        </View>
      ) : null}
      {candidates.skills.length > 0 ? (
        <View style={{ gap: 4 }}>
          {heading("Skills")}
          {candidates.skills.map((skill) => (
            <Check key={skill.name} label={skill.name} description={skill.description} prose checked={chosen.has(`skill:${skill.name}`)} onToggle={() => toggle(`skill:${skill.name}`)} theme={theme} />
          ))}
        </View>
      ) : null}
      <DialogActions
        error={null}
        action={count === 0 ? `Add to ${name}` : `Add ${count} to ${name}`}
        busy={false}
        disabled={count === 0}
        onCancel={close}
        onAction={() => {
          onClose();
          void start(input);
        }}
        theme={theme}
      />
    </View>
  );
}
