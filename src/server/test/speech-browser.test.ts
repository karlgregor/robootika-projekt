import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
function browser(fetcher: typeof fetch) {
  const elements = new Map<string, any>();
  function element(id: string): any {
    if (!elements.has(id)) elements.set(id, {
      events: {} as Record<string, (...args: any[]) => any>, hidden: false, disabled: false,
      textContent: "", value: "test", checked: true,
      firstChild: { textContent: "" }, classList: { add() {}, remove() {} },
      addEventListener(name: string, listener: (...args: any[]) => any) { this.events[name] = listener; },
      querySelector() { return { textContent: "" }; },
      removeAttribute(name: string) { delete this[name]; },
      pause: vi.fn(), load: vi.fn(), play: vi.fn().mockRejectedValue(new Error("Autoplay blocked")),
    });
    return elements.get(id);
  }
  const urls = { createObjectURL: vi.fn().mockReturnValue("blob:test-audio"), revokeObjectURL: vi.fn() };
  const context = vm.createContext({
    document: { querySelector: element, querySelectorAll: () => [] },
    window: { addEventListener() {}, location: { assign: vi.fn() } },
    navigator: {}, fetch: fetcher, URL: urls, Response, AbortController, FormData, Blob,
    setTimeout, clearTimeout, setInterval, clearInterval,
  });
  vm.runInContext(source, context);
  return { element, urls, submit: () => element("#text-form").events.submit({ preventDefault() {} }) };
}
const reply = (id: string) => Response.json({ kind: "ANSWER", command: "NONE", transcript: "test", replyText: "Hello", execution: { id, task: "display", status: "succeeded", message: "Displayed" } });

describe("phone speech playback", () => {
  it("keeps native playback available after autoplay rejection, and stops before microphone use", async () => {
    const fetcher = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/health") return Response.json({ status: "ok" });
      if (url.includes("/speech")) return new Response("mp3", { headers: { "content-type": "audio/mpeg" } });
      return reply("first");
    });
    const page = browser(fetcher);
    await page.submit();
    await vi.waitFor(() => expect(page.element("#speech-status").textContent).toContain("Tap play"));
    expect(page.element("#reply-audio").hidden).toBe(false);
    expect(page.element("#play-reply").disabled).toBe(false);
    const speechCall = fetcher.mock.calls.find(([url]) => String(url).includes("/speech"))!;
    expect(JSON.parse(speechCall[1].body)).toEqual({});
    expect(page.element("#reply-audio").playbackRate).toBe(1.15);
    expect(page.element("#reply-audio").preservesPitch).toBe(true);
    await page.element("#record-button").events.click();
    expect(page.element("#reply-audio").pause).toHaveBeenCalled();
    expect(page.urls.revokeObjectURL).toHaveBeenCalledWith("blob:test-audio");
  });
  it("discards late audio from a previous request rather than speaking it over a newer answer", async () => {
    let resolveOld!: (response: Response) => void;
    let requests = 0;
    const fetcher = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/health") return Response.json({ status: "ok" });
      if (url.includes("/first/speech")) return new Promise<Response>((resolve) => { resolveOld = resolve; });
      if (url.includes("/second/speech")) return new Response("new mp3");
      return reply(++requests === 1 ? "first" : "second");
    });
    const page = browser(fetcher);
    await page.submit();
    await vi.waitFor(() => expect(resolveOld).toBeDefined());
    await page.submit();
    await vi.waitFor(() => expect(page.urls.createObjectURL).toHaveBeenCalledTimes(1));
    resolveOld(new Response("stale mp3"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(page.urls.createObjectURL).toHaveBeenCalledTimes(1);
    expect(page.element("#reply-audio").src).toBe("blob:test-audio");
  });
  it("checks execution every half second and speaks only after device confirmation", async () => {
    vi.useFakeTimers();
    let polls = 0;
    const fetcher = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/health") return Response.json({ status: "ok" });
      if (url.includes("/speech")) return new Response("mp3");
      if (url === "/api/v1/executions/command") return Response.json({ id: "command", task: "command", status: ++polls === 1 ? "executing" : "succeeded", message: "Device result" });
      return Response.json({ kind: "DEVICE_COMMAND", command: "LIGHT_ON", transcript: "Turn on the light", replyText: "Turning on the light.", execution: { id: "command", task: "command", status: "queued", message: "Waiting" } });
    });
    try {
      const page = browser(fetcher);
      const submission = page.submit();
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher.mock.calls.some(([url]) => String(url).includes("/speech"))).toBe(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(polls).toBe(1);
      expect(fetcher.mock.calls.some(([url]) => String(url).includes("/speech"))).toBe(false);
      await vi.advanceTimersByTimeAsync(500);
      await submission;
      expect(polls).toBe(2);
      expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/speech"))).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
});
