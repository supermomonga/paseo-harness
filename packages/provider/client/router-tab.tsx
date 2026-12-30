import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsAction, SettingsCard, SettingsRow, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { moveRow } from "../shared/plugin-settings";
import {
  routerApplyRpc,
  routerSettingsRpc,
  routerStatusRpc,
  type RouterConfigView,
  type RouterRouteChoiceView,
  type RouterSettingsView,
  type RouterStatusView,
} from "../shared/router";
import { ROUTER_DEFAULT_THINKING, routeKey, routerIdProblem, routerNameProblem, suggestRouterId, type RouterRoute } from "../shared/router-rules";
import { duplicateRouter, firstReady, routeStateOf, routeUsageText, upsertRouter } from "../shared/router-view";
import { Button, Toggle } from "./controls";
import { Check, Field, IconButton, Line, Panel, Segmented, TextBox } from "./models/kit";
import { Section } from "./section";
import { fontSizes } from "./typography";
import { describeError } from "./value";

const SECTION_INFO =
  "A Model Router is a model you can pick for an agent. It sends each request to the first of its Routes that can serve it: a Route whose quota or credit is used up, or that keeps failing, rests until it recovers, and the next one takes over. Every agent learns that at once. When the Routes above recover, the Router goes back to them.";
const STATUS_REFRESH_MS = 20_000;

type Editing = { kind: "new" } | { kind: "edit"; id: string } | { kind: "duplicate"; id: string };

/** The Model Router tab (ADR 35): the saved Routers, their Routes' state, and the Router editor. */
export function RouterTab({ theme, layout }: PluginSurfaceProps) {
  const read = useRpc(routerSettingsRpc);
  const readStatus = useRpc(routerStatusRpc);
  const apply = useRpc(routerApplyRpc);
  const toast = useToast();
  const [settings, setSettings] = useState<RouterSettingsView | null>(null);
  const [status, setStatus] = useState<RouterStatusView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<RouterConfigView | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setSettings(await read({}));
    } catch (cause) {
      setLoadError(describeError(cause, "dsh could not be asked for its Model Routers."));
    }
  }, [read]);
  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await readStatus({}));
    } catch {
      // The state is a courtesy; the Routers still show.
    }
    setNow(Date.now());
  }, [readStatus]);

  useEffect(() => {
    void load();
    void refreshStatus();
    const timer = setInterval(() => void refreshStatus(), STATUS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [load, refreshStatus]);

  const save = async (routers: RouterConfigView[], done: string): Promise<boolean> => {
    if (settings === null) return false;
    setBusy(true);
    try {
      setSettings(await apply({ routers, version: settings.version }));
      void refreshStatus();
      toast.show(done, { variant: "success" });
      return true;
    } catch (cause) {
      toast.error(describeError(cause, "dsh did not accept the Model Routers."));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (settings === null)
    return (
      <View style={{ paddingBottom: 32 }}>
        <Section title="Model Routers" info={SECTION_INFO}>
          <SettingsCard>
            {loadError ? (
              <SettingsAction label="dsh could not be asked" error={loadError} actionLabel="Retry" onPress={() => void load()} />
            ) : (
              <SettingsRow label="Asking dsh for its Model Routers…" />
            )}
          </SettingsCard>
        </Section>
      </View>
    );

  const known = new Set(settings.routes.map(routeKey));
  const shared = { blocks: status?.blocks ?? [], readings: status?.readings ?? [] };
  const ids = settings.routers.map((router) => router.id);
  const summary = (router: RouterConfigView): string => {
    const on = router.routes.filter((route) => route.enabled).length;
    const ready = firstReady(router, known, shared, now);
    const label = ready ? (settings.routes.find((choice) => routeKey(choice) === routeKey(ready))?.label ?? routeKey(ready)) : undefined;
    const using = status?.inUse[router.id] ?? 0;
    return [
      `router/${router.id}`,
      on === 1 ? "1 Route" : `${on} Routes`,
      on === 0 ? "no Route is on" : label ? `now ${label}` : "every Route is resting",
      ...(router.hideRoutes ? ["Routes hidden from the model picker"] : []),
      ...(using > 0 ? [using === 1 ? "1 agent" : `${using} agents`] : []),
    ].join(" · ");
  };

  const draftOf = (state: Editing): RouterConfigView => {
    if (state.kind === "new") return { id: "", name: "", returnTo: "request", routes: [] };
    const router = settings.routers.find((candidate) => candidate.id === state.id)!;
    return state.kind === "duplicate" ? duplicateRouter(router, ids) : router;
  };

  return (
    <View style={{ gap: layout.compact ? 20 : 28, paddingBottom: 40 }}>
      <Section
        title="Model Routers"
        info={SECTION_INFO}
        actions={<Button label="New Router" tone="accent" theme={theme} disabled={!settings.available || busy} onPress={() => setEditing({ kind: "new" })} />}
      >
        <SettingsCard>
          {!settings.available ? (
            <SettingsRow label="Model Routers are not available" hint="dsh does not load the Bundle's paseo-harness-router plugin in the profile. Reinstall the runtime on the Runtime tab." />
          ) : settings.routers.length === 0 ? (
            <SettingsRow label="No Model Routers yet" hint="Create one, add the Routes it may use in priority order, and pick it as an agent's model." />
          ) : (
            settings.routers.map((router) => (
              <SettingsRow key={router.id} label={router.name} hint={summary(router)}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 6 }}>
                  <Button label="Edit" theme={theme} disabled={busy} onPress={() => setEditing({ kind: "edit", id: router.id })} />
                  <Button label="Duplicate" theme={theme} disabled={busy} onPress={() => setEditing({ kind: "duplicate", id: router.id })} />
                  <Button label="Delete" tone="danger" theme={theme} disabled={busy} onPress={() => setDeleting(router)} />
                </View>
              </SettingsRow>
            ))
          )}
        </SettingsCard>
      </Section>

      {editing !== null ? (
        <Modal title={editing.kind === "edit" ? "Edit Model Router" : "New Model Router"} open onOpenChange={(next) => !next && setEditing(null)}>
          <Modal.Content>
            <RouterEditor
              initial={draftOf(editing)}
              isNew={editing.kind !== "edit"}
              taken={editing.kind === "edit" ? ids.filter((id) => id !== editing.id) : ids}
              choices={settings.routes}
              status={status}
              now={now}
              saving={busy}
              onSave={async (router) => {
                if (await save(upsertRouter(settings.routers, router), `${router.name} saved. Agents that use it follow it from their next request.`)) setEditing(null);
              }}
              onCancel={() => setEditing(null)}
              theme={theme}
            />
          </Modal.Content>
        </Modal>
      ) : null}

      {deleting !== null ? (
        <Modal title={`Delete ${deleting.name}?`} open onOpenChange={(next) => !next && setDeleting(null)}>
          <Modal.Content>
            <View style={{ gap: 12 }}>
              <Line
                text={
                  (status?.inUse[deleting.id] ?? 0) > 0
                    ? `${status!.inUse[deleting.id] === 1 ? "1 agent uses" : `${status!.inUse[deleting.id]} agents use`} this Router. Their next request fails until you choose another model for them.`
                    : "No agent uses this Router."
                }
                tone={(status?.inUse[deleting.id] ?? 0) > 0 ? "notice" : "muted"}
                theme={theme}
              />
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                <Button label="Cancel" theme={theme} disabled={busy} onPress={() => setDeleting(null)} />
                <Button
                  label={busy ? "Deleting…" : "Delete"}
                  tone="danger"
                  theme={theme}
                  disabled={busy}
                  onPress={() =>
                    void save(
                      settings.routers.filter((router) => router.id !== deleting.id),
                      `${deleting.name} deleted.`,
                    ).then((done) => done && setDeleting(null))
                  }
                />
              </View>
            </View>
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}

/** One Router's name, ID, return timing, and Routes. */
function RouterEditor({
  initial,
  isNew,
  taken,
  choices,
  status,
  now,
  saving,
  onSave,
  onCancel,
  theme,
}: {
  initial: RouterConfigView;
  isNew: boolean;
  taken: readonly string[];
  choices: readonly RouterRouteChoiceView[];
  status: RouterStatusView | null;
  now: number;
  saving: boolean;
  onSave: (router: RouterConfigView) => void | Promise<void>;
  onCancel: () => void;
  theme: PluginTheme;
}) {
  const [name, setName] = useState(initial.name);
  const [id, setId] = useState(initial.id);
  const [idTouched, setIdTouched] = useState(!isNew || initial.id !== "");
  const [returnTo, setReturnTo] = useState(initial.returnTo);
  const [hideRoutes, setHideRoutes] = useState(initial.hideRoutes === true);
  const [routes, setRoutes] = useState<RouterRoute[]>(initial.routes);
  const [adding, setAdding] = useState(initial.routes.length === 0);
  const [filter, setFilter] = useState("");
  const [tried, setTried] = useState(false);
  const font = fontSizes(theme);

  const byKey = useMemo(() => new Map(choices.map((choice) => [routeKey(choice), choice])), [choices]);
  const shared = { blocks: status?.blocks ?? [], readings: status?.readings ?? [] };
  const effectiveId = idTouched ? id : suggestRouterId(name);
  const nameProblem = routerNameProblem(name);
  const idProblem = isNew ? routerIdProblem(effectiveId, taken) : undefined;
  const routesProblem = routes.length === 0 ? "Add at least one Route." : routes.every((route) => !route.enabled) ? "Switch on at least one Route." : undefined;
  const invalid = nameProblem !== undefined || idProblem !== undefined || routesProblem !== undefined;

  const update = (index: number, patch: Partial<RouterRoute>) => setRoutes(routes.map((route, at) => (at === index ? { ...route, ...patch } : route)));
  const add = (choice: RouterRouteChoiceView) => {
    setRoutes([...routes, { provider: choice.provider, model: choice.model, enabled: true, effort: ROUTER_DEFAULT_THINKING }]);
    setFilter("");
    setAdding(false);
  };

  const used = new Set(routes.map(routeKey));
  const words = filter.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const candidates = choices
    .filter((choice) => !used.has(routeKey(choice)))
    .filter((choice) => words.every((word) => `${choice.label} ${routeKey(choice)}`.toLowerCase().includes(word)))
    .slice(0, 40);

  const submit = () => {
    setTried(true);
    if (invalid) return;
    void onSave({ id: isNew ? effectiveId : initial.id, name: name.trim(), returnTo, routes, ...(hideRoutes ? { hideRoutes: true } : {}) });
  };

  return (
    <View style={{ gap: 16 }}>
      <Field label="Name" hint="Shown in the model picker as “Name (Router)”." error={tried || name !== "" ? nameProblem : undefined} theme={theme}>
        <TextBox label="Name" value={name} placeholder="DeepSeek V4.1 Flash Router" disabled={saving} invalid={tried && nameProblem !== undefined} onChangeText={setName} theme={theme} />
      </Field>
      <Field
        label="ID"
        hint={isNew ? `The model ID is router/${effectiveId || "<id>"}. It cannot be changed later.` : `The model ID is router/${initial.id}. It cannot be changed.`}
        error={isNew && (tried || idTouched) ? idProblem : undefined}
        theme={theme}
      >
        <TextBox
          label="ID"
          value={effectiveId}
          placeholder="deepseek-flash"
          mono
          disabled={saving || !isNew}
          invalid={isNew && (tried || idTouched) && idProblem !== undefined}
          onChangeText={(value) => {
            setIdTouched(true);
            setId(value);
          }}
          theme={theme}
        />
      </Field>
      <Field label="Go back to a recovered Route" hint="When a Route above the one serving recovers, the agent goes back to it at its next request, or only when its next turn starts." theme={theme}>
        <Segmented
          label="Go back to a recovered Route"
          options={[
            { value: "request", label: "At the next request" },
            { value: "turn", label: "At the next turn" },
          ]}
          value={returnTo}
          disabled={saving}
          onChange={setReturnTo}
          theme={theme}
        />
      </Field>
      <Field
        label="Model picker"
        hint="When checked, the model picker lists this Router but not its Routes on their own. They stay usable in Routers, and an agent already using one keeps it."
        theme={theme}
      >
        <Check label="Hide this Router's Routes from the model picker" checked={hideRoutes} disabled={saving} onToggle={() => setHideRoutes(!hideRoutes)} theme={theme} />
      </Field>

      <Field
        label="Routes, in priority order"
        hint="The reasoning level applies when the agent picks Router Default, or picks a level this Route does not take."
        error={tried ? routesProblem : undefined}
        trailing={adding ? null : <Button label="Add Route" theme={theme} disabled={saving} onPress={() => setAdding(true)} />}
        theme={theme}
      >
        <View style={{ gap: 8 }}>
          {routes.map((route, index) => {
            const choice = byKey.get(routeKey(route));
            const label = choice?.label ?? routeKey(route);
            const state = routeStateOf(route, choice !== undefined, shared, now);
            const usage = routeUsageText(route, shared.readings);
            const efforts = choice?.efforts ?? [];
            const effortKnown = route.effort === ROUTER_DEFAULT_THINKING || efforts.some((effort) => effort.id === route.effort);
            return (
              <Panel key={routeKey(route)} theme={theme}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <Toggle label={`Use ${label}`} value={route.enabled} disabled={saving} onValueChange={(enabled) => update(index, { enabled })} theme={theme} />
                  <View style={{ flex: 1, gap: 1 }}>
                    {/* Two lines, so the provider in parentheses stays visible: it is what tells two Routes of one model apart. */}
                    <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontSize: font.base }}>
                      {index + 1}. {label}
                    </Text>
                    <Line text={state.text} tone={state.tone} theme={theme} />
                    {usage ? <Line text={`Usage: ${usage}`} theme={theme} /> : null}
                  </View>
                  <IconButton icon="ChevronUp" label={`Move ${label} up`} disabled={saving || index === 0} onPress={() => setRoutes(moveRow(routes, index, -1))} theme={theme} />
                  <IconButton icon="ChevronDown" label={`Move ${label} down`} disabled={saving || index === routes.length - 1} onPress={() => setRoutes(moveRow(routes, index, 1))} theme={theme} />
                  <IconButton icon="Trash2" label={`Remove ${label}`} disabled={saving} onPress={() => setRoutes(routes.filter((_, at) => at !== index))} theme={theme} />
                </View>
                {efforts.length > 0 || !effortKnown ? (
                  <Segmented
                    label={`Reasoning level for ${label}`}
                    options={[
                      { value: ROUTER_DEFAULT_THINKING, label: "Model default" },
                      ...efforts.map((effort) => ({ value: effort.id, label: effort.label })),
                      ...(effortKnown ? [] : [{ value: route.effort, label: `${route.effort} (not offered)` }]),
                    ]}
                    value={route.effort}
                    disabled={saving}
                    onChange={(effort) => update(index, { effort })}
                    theme={theme}
                  />
                ) : null}
              </Panel>
            );
          })}

          {adding ? (
            <Panel theme={theme} highlight>
              <TextBox label="Find a Route" value={filter} placeholder="Filter by model or provider" disabled={saving} onChangeText={setFilter} theme={theme} />
              <View style={{ gap: 2 }}>
                {candidates.length === 0 ? (
                  <Line text={choices.length === 0 ? "dsh lists no models. Add a provider on the Models tab first." : "No other Route matches."} theme={theme} />
                ) : (
                  candidates.map((choice) => (
                    <Pressable
                      key={routeKey(choice)}
                      accessibilityRole="button"
                      accessibilityLabel={`Add ${choice.label}`}
                      disabled={saving}
                      onPress={() => add(choice)}
                      style={({ pressed }) => ({ paddingVertical: 6, paddingHorizontal: 8, borderRadius: 6, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}
                    >
                      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font.base }}>
                        {choice.label}
                      </Text>
                      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font.sm }}>
                        {[routeKey(choice), choice.contextWindow ? `${Math.round(choice.contextWindow / 1000)}K context` : undefined, choice.images ? "images" : undefined]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </Pressable>
                  ))
                )}
              </View>
              {routes.length > 0 ? (
                <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                  <Button label="Done" theme={theme} onPress={() => setAdding(false)} />
                </View>
              ) : null}
            </Panel>
          ) : null}
        </View>
      </Field>

      <Line
        text="The Router reports its first switched-on Route's context window and image support. A request too long for another Route, or with images it does not take, skips that Route."
        theme={theme}
      />
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button label="Cancel" theme={theme} disabled={saving} onPress={onCancel} />
        <Button label={saving ? "Saving…" : "Save"} tone="accent" theme={theme} disabled={saving || (tried && invalid)} onPress={submit} />
      </View>
    </View>
  );
}
