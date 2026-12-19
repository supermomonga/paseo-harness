import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
  intervalMinutes,
  MAX_INTERVAL_MINUTES,
  MIN_INTERVAL_MINUTES,
  QUOTA_PROVIDERS,
  quotaRefreshRpc,
  quotaSettings,
  type QuotaReadingView,
} from "../../shared/quota";
import { Button } from "../controls";
import { fontSizes } from "../typography";
import { describeError } from "../value";
import { Field, Line, TextBox, toneColor } from "./kit";

export function ago(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

const resetTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * A provider's subscription usage in its edit dialog: each limit with its reset time, when it was
 * read, a refresh button, and how often it is polled while no session reads it (ADR 18).
 */
export function QuotaPanel({
  provider,
  reading,
  onReading,
  theme,
}: {
  provider: string;
  reading: QuotaReadingView | undefined;
  onReading: (reading: QuotaReadingView) => void;
  theme: PluginTheme;
}) {
  const refresh = useRpc(quotaRefreshRpc);
  const settings = useSettings(quotaSettings);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [, setNow] = useState(0);
  const font = fontSizes(theme);
  const label = QUOTA_PROVIDERS[provider]?.label ?? provider;
  const defaultMinutes = QUOTA_PROVIDERS[provider]?.defaultIntervalMinutes ?? 10;
  const intervals = settings.status === "ready" ? settings.values.intervals : undefined;
  const minutes = intervalMinutes(intervals, provider);

  // "Updated N min ago" moves on by itself.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const run = async () => {
    setRefreshing(true);
    setError(null);
    try {
      onReading(await refresh({ provider }));
    } catch (cause) {
      setError(describeError(cause, "The usage could not be read."));
    } finally {
      setRefreshing(false);
    }
  };

  const text = draft ?? (intervals?.[provider] !== undefined ? String(intervals[provider]) : "");
  const parsed = text.trim() === "" ? undefined : Number(text.trim());
  const invalid = parsed !== undefined && !(Number.isInteger(parsed) && parsed >= MIN_INTERVAL_MINUTES && parsed <= MAX_INTERVAL_MINUTES);
  const saveInterval = async () => {
    if (settings.status !== "ready" || invalid || draft === null) return;
    const next = { ...settings.values.intervals };
    if (parsed === undefined) delete next[provider];
    else next[provider] = parsed;
    if (await settings.save({ ...settings.values, intervals: next }, settings.revision)) setDraft(null);
  };

  const result = reading?.result;
  return (
    <Field
      label="Usage limits"
      info={`paseo-harness reads ${label}'s usage API with the key dsh stores: a few seconds after each response while a session uses ${label}, and otherwise when the polling interval has passed since the last reading.`}
      theme={theme}
    >
      <View style={{ gap: 8 }}>
        {result?.status === "available" && (result.planLabel || result.balances?.length) ? (
          <Text style={{ color: theme.colors.foreground, fontSize: font.base }}>
            {[
              result.planLabel ? `${result.planLabel} plan` : undefined,
              ...(result.balances ?? []).map((balance) => (balance.unit === "usd" ? `${balance.label}: $${balance.remaining.toFixed(2)} left` : `${balance.label}: ${balance.remaining} left`)),
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        ) : null}
        {result?.status === "available"
          ? result.windows.map((window) => {
              const tone = window.limited || window.usedPct >= 100 ? "error" : window.usedPct >= 80 ? "notice" : "success";
              return (
                <View key={window.id} style={{ gap: 3 }}>
                  <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                    <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: font.base }}>{window.label}</Text>
                    <Text style={{ color: toneColor(theme, tone), fontSize: font.base, fontVariant: ["tabular-nums"] }}>
                      {Math.round(window.usedPct)}% used{window.limited ? " · limited" : ""}
                    </Text>
                  </View>
                  <View style={{ height: 4, borderRadius: 2, backgroundColor: theme.colors.surface2 }}>
                    <View style={{ height: 4, borderRadius: 2, width: `${Math.min(100, Math.max(1, window.usedPct))}%`, backgroundColor: toneColor(theme, tone) }} />
                  </View>
                  {window.resetsAt ? <Line text={`Resets ${resetTime(window.resetsAt)}`} theme={theme} /> : null}
                </View>
              );
            })
          : null}
        {result?.status === "not-configured" ? <Line text="Enter an API key to read the usage." theme={theme} /> : null}
        {result?.status === "rejected" ? <Line text={`${label} refused the key: ${result.message}`} tone="error" theme={theme} /> : null}
        {result?.status === "error" ? <Line text={`The usage could not be read: ${result.message}`} tone="error" theme={theme} /> : null}
        {reading === undefined ? <Line text="Not read yet." theme={theme} /> : null}
        {error ? <Line text={error} tone="error" theme={theme} /> : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font.sm }}>{reading ? `Updated ${ago(reading.observedAt)}` : ""}</Text>
          <Button label={refreshing ? "Reading…" : "Refresh now"} theme={theme} disabled={refreshing} onPress={() => void run()} />
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: font.base }}>Poll every</Text>
          <View style={{ width: 72 }}>
            <TextBox
              label="Polling interval in minutes"
              value={text}
              placeholder={String(defaultMinutes)}
              numeric="integer"
              invalid={invalid}
              disabled={settings.status !== "ready" || settings.saving}
              onChangeText={setDraft}
              onBlur={() => void saveInterval()}
              onSubmit={() => void saveInterval()}
              theme={theme}
            />
          </View>
          <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: font.base }}>minutes</Text>
        </View>
        <Line
          text={
            invalid
              ? `Enter a whole number from ${MIN_INTERVAL_MINUTES} to ${MAX_INTERVAL_MINUTES}.`
              : settings.saveError
                ? settings.saveError
                : `Leave empty for the default (${defaultMinutes} minutes). Now every ${minutes} minutes while no session reads it.`
          }
          tone={invalid || settings.saveError ? "error" : "muted"}
          theme={theme}
        />
      </View>
    </Field>
  );
}
