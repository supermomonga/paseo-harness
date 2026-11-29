import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ModelsTab } from "./client/models";
import { RuntimeTab } from "./client/runtime";

export default function contribute(client: PluginClientContext): () => void {
  const removers = [
    client.addSettingsScreen({ id: "runtime", title: "Runtime", icon: "HardDriveDownload", Component: RuntimeTab }),
    client.addSettingsScreen({ id: "models", title: "Models", icon: "KeyRound", Component: ModelsTab }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
