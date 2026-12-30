import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { profileOperationCancelRpc, profileOperationRpc, profileOperationStartRpc, type ProfileOperation, type ProfileOperationInput } from "../../shared/profiles";
import { describeError } from "../value";

const POLL_MS = 700;

export interface OperationControl {
  /** The change that runs or ended while this screen is open. */
  readonly operation: ProfileOperation | null;
  readonly running: boolean;
  start(input: ProfileOperationInput): Promise<boolean>;
  cancel(): void;
  /** Takes the ended change off the screen. */
  dismiss(): void;
}

/**
 * The one change to dsh plugins and Skills that can run (ADR 66). It runs in the daemon, so the
 * screen asks for its state, and finds a change that was started before it opened.
 */
export function useOperation(onEnd: (operation: ProfileOperation) => void): OperationControl {
  const read = useRpc(profileOperationRpc);
  const begin = useRpc(profileOperationStartRpc);
  const stop = useRpc(profileOperationCancelRpc);
  const toast = useToast();
  const [operation, setOperation] = useState<ProfileOperation | null>(null);
  const running = operation?.state === "running";
  const ended = useRef(onEnd);
  ended.current = onEnd;

  // What ended before the screen opened is old news; only a change that still runs is picked up.
  useEffect(() => {
    void read({}).then(
      ({ operation: current }) => current?.state === "running" && setOperation(current),
      () => {},
    );
  }, [read]);

  const id = operation?.id;
  useEffect(() => {
    if (!running) return;
    let live = true;
    const timer = setInterval(() => {
      void read({}).then(
        ({ operation: current }) => {
          if (!live || current === null || current.id !== id) return;
          setOperation(current);
          if (current.state !== "running") {
            live = false;
            ended.current(current);
          }
        },
        () => {},
      );
    }, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [running, id, read]);

  const start = useCallback(
    async (input: ProfileOperationInput) => {
      try {
        const started = await begin(input);
        setOperation({ id: started.id, input, step: "Starting", state: "running" });
        return true;
      } catch (cause) {
        toast.error(describeError(cause, "The change could not be started."));
        return false;
      }
    },
    [begin, toast],
  );
  const cancel = useCallback(() => {
    if (id !== undefined) void stop({ id }).catch((cause: unknown) => toast.error(describeError(cause, "The change could not be cancelled.")));
  }, [id, stop, toast]);
  const dismiss = useCallback(() => setOperation((current) => (current?.state === "running" ? current : null)), []);
  return { operation, running, start, cancel, dismiss };
}
