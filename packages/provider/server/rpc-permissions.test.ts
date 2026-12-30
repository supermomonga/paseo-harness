import { describe, expect, test } from "bun:test";
import {
  agentStatesSubscription,
  goalActionRpc,
  jobKillRpc,
  jobOutputRpc,
  trajectoryDetailRpc,
  trajectoryListRpc,
} from "../shared/agent-ui.js";
import { globalInstructionsApplyRpc, globalInstructionsRpc } from "../shared/instructions.js";
import {
  memoryDeleteRpc,
  memoryGlobalSettingsApplyRpc,
  memoryGlobalSettingsRpc,
  memoryReadRpc,
  memorySaveRpc,
  memorySettingsRpc,
  memoryViewRpc,
} from "../shared/memory.js";
import { modelsApplyRpc, modelsDiscoverRpc, modelsViewRpc, routeModelsRpc } from "../shared/models.js";
import {
  goalSettingsApplyRpc,
  goalSettingsRpc,
  pluginSettingsApplyRpc,
  pluginSettingsRpc,
  systemPromptApplyRpc,
  webSettingsApplyRpc,
} from "../shared/plugin-settings.js";
import { quotaListRpc, quotaRefreshRpc } from "../shared/quota.js";
import { routerApplyRpc, routerSettingsRpc, routerStatusRpc } from "../shared/router.js";
import { runtimeInstallRpc, runtimeRemoveRpc, runtimeStatusRpc } from "../shared/runtime.js";

const expected = [
  [agentStatesSubscription, "workspace.read"],
  [goalActionRpc, "workspace.write"],
  [jobOutputRpc, "workspace.read"],
  [jobKillRpc, "workspace.write"],
  [trajectoryListRpc, "workspace.read"],
  [trajectoryDetailRpc, "workspace.read"],
  [memoryViewRpc, "workspace.read"],
  [memoryReadRpc, "workspace.read"],
  [memorySaveRpc, "workspace.write"],
  [memoryDeleteRpc, "workspace.write"],
  [memorySettingsRpc, "workspace.write"],
  [memoryGlobalSettingsRpc, "daemon.read"],
  [memoryGlobalSettingsApplyRpc, "daemon.manage"],
  [modelsViewRpc, "daemon.read"],
  [modelsApplyRpc, "daemon.manage"],
  [modelsDiscoverRpc, "daemon.manage"],
  [routeModelsRpc, "daemon.manage"],
  [goalSettingsRpc, "daemon.read"],
  [goalSettingsApplyRpc, "daemon.manage"],
  [pluginSettingsRpc, "daemon.read"],
  [pluginSettingsApplyRpc, "daemon.manage"],
  [webSettingsApplyRpc, "daemon.manage"],
  [systemPromptApplyRpc, "daemon.manage"],
  [quotaListRpc, "daemon.read"],
  [quotaRefreshRpc, "daemon.read"],
  [runtimeStatusRpc, "daemon.read"],
  [runtimeInstallRpc, "daemon.manage"],
  [runtimeRemoveRpc, "daemon.manage"],
  [routerSettingsRpc, "daemon.read"],
  [routerApplyRpc, "daemon.manage"],
  [routerStatusRpc, "daemon.read"],
  [globalInstructionsRpc, "daemon.read"],
  [globalInstructionsApplyRpc, "daemon.manage"],
] as const;

describe("plugin RPC permissions", () => {
  test("every RPC and subscription declares its Paseo daemon permission", () => {
    for (const [contract, permission] of expected) {
      expect(contract.permissions, contract.name).toBe(permission);
    }
  });
});
