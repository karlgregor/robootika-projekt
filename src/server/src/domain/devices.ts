import type { Settings } from "../control.js";
import type { IntentDecision } from "./commands.js";

function outputCommand(settings: Settings, pin: number, on: boolean): string {
  const devices = settings.devices.filter((d) => d.enabled);
  const mask = devices.reduce((bits, d) => bits | (1 << d.pin), 0);
  const low = devices.reduce(
    (bits, d) => bits | (d.activeLow ? 1 << d.pin : 0),
    0,
  );
  return `OUTPUT ${mask} ${low} ${pin} ${on ? 1 : 0}`;
}

// Freeze the wiring with the execution. AI output never supplies pins or levels.
export function hardwareCommand(
  decision: IntentDecision,
  settings: Settings,
): string | undefined {
  if (
    decision.kind !== "DEVICE_COMMAND" ||
    !decision.command.startsWith("DEVICE:")
  )
    return undefined;
  const [, id, action] = decision.command.split(":");
  const device = settings.devices.find((d) => d.id === id && d.enabled);
  if (!device || (action !== "ON" && action !== "OFF")) return undefined;
  return outputCommand(settings, device.pin, action === "ON");
}

export function configurationCommand(settings: Settings): string {
  // Pin zero is a configuration-only operation, never an output pin.
  return outputCommand(settings, 0, false);
}
