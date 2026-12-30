import { SettingsSection } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { View } from "react-native";

/**
 * A settings section whose heading, actions, and content stay apart on every host.
 *
 * Paseo's SettingsSection drops the gap under its heading inside a nested card (the mobile plugin
 * page when more than one host is connected), and a text control passed as `trailing` shrinks on
 * native until its label disappears. Actions therefore sit in a wrapping row in the content, and
 * the content keeps its own gap under the heading.
 */
export function Section({
  title,
  info,
  actions,
  children,
  testID,
}: {
  title: string;
  info?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  testID?: string;
}) {
  return (
    <SettingsSection title={title} info={info} testID={testID}>
      <View style={{ gap: 12, marginTop: 8 }}>
        {actions ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>{actions}</View> : null}
        {children}
      </View>
    </SettingsSection>
  );
}
