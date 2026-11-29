import type { PluginClientContext } from "@getpaseo/plugin/client";
import { RuntimeTab } from "./client/runtime";

export default function contribute(client: PluginClientContext): () => void {
  const removers = [
    client.addSettingsScreen({ id: "runtime", title: "Runtime", icon: "HardDriveDownload", Component: RuntimeTab }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
