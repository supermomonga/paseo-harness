import { useSubscription } from "@getpaseo/plugin/client";
import { useCallback, useState } from "react";
import { profilesSubscription, type ProfileList } from "../../shared/profiles";

/** The Harness profiles and the projects' defaults, kept up to date; undefined before the first answer. */
export function useProfiles(): { list: ProfileList | undefined; error: string | undefined } {
  const [list, setList] = useState<ProfileList | undefined>(undefined);
  const receive = useCallback((next: ProfileList) => setList(next), []);
  const state = useSubscription(profilesSubscription, {}, receive);
  return { list, error: state.status === "error" ? state.error.message : undefined };
}
